import { AutomationError } from './errors.js'
import { requireFlag, type AutomationFlags } from './flags.js'
import type {
  LearnedObservation,
  LearnedWorkflow,
  MemoryQuery,
  MemoryRecord,
  MemoryScope,
  MemoryStore,
  RememberInput,
  WorkflowDefinition,
} from './types.js'
import { normalizeWorkflow } from './registry.js'
import { isRecord, newId, sha256Hex, stableStringify } from './util.js'

const SCOPES: readonly MemoryScope[] = ['bot', 'workflow', 'agent', 'account']
const KEY_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,199}$/
const MAX_TAGS = 20
const MAX_TAG_LENGTH = 100
const MAX_TTL_MS = 365 * 24 * 60 * 60_000
const MAX_RESULTS = 500
const SECRET_KEY_PATTERN = /(secret|token|password|passwd|api[_-]?key|authorization|cookie|credential)/i

function invalid(message: string): never {
  throw new AutomationError('invalid_definition', message)
}

function recordKey(accountId: string, scope: MemoryScope, scopeId: string, key: string): string {
  return `${accountId}\u0000${scope}\u0000${scopeId}\u0000${key}`
}

function expired(record: MemoryRecord, now: number): boolean {
  return record.expiresAt !== undefined && record.expiresAt <= now
}

/** Default in-memory store. S7 can supply a SQLite-backed implementation. */
export class InMemoryMemoryStore implements MemoryStore {
  private readonly records = new Map<string, MemoryRecord>()
  private readonly now: () => number

  constructor(options: { readonly now?: () => number } = {}) {
    this.now = options.now ?? Date.now
  }

  async put(record: MemoryRecord): Promise<void> {
    this.records.set(recordKey(record.accountId, record.scope, record.scopeId ?? '', record.key), record)
  }

  async get(
    accountId: string,
    scope: MemoryScope,
    key: string,
    scopeId?: string,
  ): Promise<MemoryRecord | null> {
    const record = this.records.get(recordKey(accountId, scope, scopeId ?? '', key))
    if (!record) return null
    if (expired(record, this.now())) return null
    return record
  }

  async query(query: MemoryQuery): Promise<readonly MemoryRecord[]> {
    const now = this.now()
    const limit = Math.min(Math.max(query.limit ?? 50, 1), MAX_RESULTS)
    const text = query.text?.toLowerCase()
    const matches: MemoryRecord[] = []
    for (const record of this.records.values()) {
      if (record.accountId !== query.accountId) continue
      if (query.scope !== undefined && record.scope !== query.scope) continue
      if (query.scopeId !== undefined && record.scopeId !== query.scopeId) continue
      if (query.key !== undefined && record.key !== query.key) continue
      if (query.includeExpired !== true && expired(record, now)) continue
      if (query.tags !== undefined && !query.tags.every((tag) => record.tags.includes(tag))) continue
      if (text !== undefined) {
        const haystack = `${record.key} ${record.tags.join(' ')} ${stableStringify(record.value)}`.toLowerCase()
        if (!haystack.includes(text)) continue
      }
      matches.push(record)
    }
    // eslint-disable-next-line unicorn/no-array-sort -- the configured lib target predates Array#toSorted.
    return matches.sort((left, right) => right.updatedAt - left.updatedAt).slice(0, limit)
  }

  async delete(accountId: string, scope: MemoryScope, key: string, scopeId?: string): Promise<boolean> {
    return this.records.delete(recordKey(accountId, scope, scopeId ?? '', key))
  }

  async clear(accountId: string): Promise<number> {
    let removed = 0
    for (const [key, record] of this.records) {
      if (record.accountId !== accountId) continue
      this.records.delete(key)
      removed += 1
    }
    return removed
  }
}

/** M1: memory and recall. Off unless the `memory` flag is enabled. */
export class MemoryService {
  private readonly store: MemoryStore
  private readonly flags: AutomationFlags
  private readonly now: () => number

  constructor(options: { readonly store: MemoryStore; readonly flags: AutomationFlags; readonly now?: () => number }) {
    this.store = options.store
    this.flags = options.flags
    this.now = options.now ?? Date.now
  }

  async remember(input: RememberInput): Promise<MemoryRecord> {
    requireFlag(this.flags, 'memory')
    if (!SCOPES.includes(input.scope)) invalid('memory.scope is not supported')
    if (!KEY_PATTERN.test(input.key)) invalid('memory.key is invalid')
    if (input.scopeId !== undefined && (input.scopeId.length === 0 || input.scopeId.length > 128)) {
      invalid('memory.scopeId must be 1-128 characters')
    }
    const tags = input.tags ?? []
    if (tags.length > MAX_TAGS) invalid(`memory has more than ${MAX_TAGS} tags`)
    for (const tag of tags) {
      if (tag.trim() === '' || tag.length > MAX_TAG_LENGTH) invalid('memory tag is invalid')
    }
    try {
      stableStringify(input.value)
    } catch {
      invalid('memory.value must be JSON-serialisable')
    }
    if (input.ttlMs !== undefined && (input.ttlMs < 1_000 || input.ttlMs > MAX_TTL_MS)) {
      invalid('memory.ttlMs must be between 1000 and one year')
    }
    const now = this.now()
    const existing = await this.store.get(input.accountId, input.scope, input.key, input.scopeId)
    const record: MemoryRecord = {
      id: existing?.id ?? newId('mem'),
      accountId: input.accountId,
      scope: input.scope,
      ...(input.scopeId === undefined ? {} : { scopeId: input.scopeId }),
      key: input.key,
      value: input.value,
      tags: Object.freeze([...tags]),
      ...(input.source === undefined ? {} : { source: input.source }),
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
      ...(input.ttlMs === undefined ? {} : { expiresAt: now + input.ttlMs }),
    }
    await this.store.put(record)
    return record
  }

  async recall(query: MemoryQuery): Promise<readonly MemoryRecord[]> {
    requireFlag(this.flags, 'memory')
    return this.store.query(query)
  }

  async get(accountId: string, scope: MemoryScope, key: string, scopeId?: string): Promise<MemoryRecord | null> {
    requireFlag(this.flags, 'memory')
    return this.store.get(accountId, scope, key, scopeId)
  }

  async forget(accountId: string, scope: MemoryScope, key: string, scopeId?: string): Promise<boolean> {
    requireFlag(this.flags, 'memory')
    return this.store.delete(accountId, scope, key, scopeId)
  }

  async list(accountId: string): Promise<readonly MemoryRecord[]> {
    requireFlag(this.flags, 'memory')
    return this.store.query({ accountId, limit: MAX_RESULTS })
  }
}

// ---------------------------------------------------------------------------
// M1: learned workflows
// ---------------------------------------------------------------------------

function sanitise(input: unknown): unknown {
  if (Array.isArray(input)) return input.map(sanitise)
  if (!isRecord(input)) return input
  const clean: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(input)) {
    clean[key] = SECRET_KEY_PATTERN.test(key) ? '[redacted]' : sanitise(value)
  }
  return clean
}

function proposalFor(observation: LearnedObservation, signature: string, now: number): WorkflowDefinition | null {
  const actions = observation.outcomes.filter(
    (outcome) => outcome.ok && outcome.actionType === 'call_tool' && outcome.tool !== undefined,
  )
  if (actions.length < 2) return null
  const steps = actions.map((outcome) => ({
    kind: 'action' as const,
    action: {
      type: 'call_tool' as const,
      tool: outcome.tool ?? '',
      input: sanitise(outcome.input ?? {}),
    },
  }))
  return normalizeWorkflow(
    {
      id: `learned_${signature.slice(0, 24)}`,
      name: `Learned: ${observation.workflow.name}`,
      accountId: observation.accountId,
      description: `Proposed from a successful ${observation.workflow.name} run. Enable it after reviewing the tool inputs.`,
      enabled: false,
      runner: observation.workflow.runner,
      maxSteps: steps.length + 5,
      steps,
      variables: observation.workflow.variables ?? {},
    },
    now,
  )
}

/**
 * Turns repeated, successful runs into a disabled workflow proposal. Only
 * `call_tool` steps are captured, and credential-shaped input keys are redacted
 * before anything is written to memory.
 */
export class LearnedWorkflowStore {
  private readonly learned = new Map<string, LearnedWorkflow>()
  private readonly flags: AutomationFlags
  private readonly now: () => number

  constructor(options: { readonly flags: AutomationFlags; readonly now?: () => number }) {
    this.flags = options.flags
    this.now = options.now ?? Date.now
  }

  async observe(observation: LearnedObservation): Promise<LearnedWorkflow | null> {
    requireFlag(this.flags, 'learnedWorkflows')
    if (observation.outcomes.length === 0) return null
    if (observation.outcomes.some((outcome) => !outcome.ok)) return null
    const signature = await sha256Hex(
      stableStringify({
        workflowId: observation.workflow.id,
        outcomes: observation.outcomes.map((outcome) => [
          outcome.actionType,
          outcome.tool ?? '',
          sanitise(outcome.input ?? {}),
        ]),
      }),
    )
    const key = `${observation.accountId}\u0000${signature}`
    const now = this.now()
    const existing = this.learned.get(key)
    if (existing) {
      const updated: LearnedWorkflow = {
        ...existing,
        successCount: existing.successCount + 1,
        lastRunAt: now,
      }
      this.learned.set(key, updated)
      return updated
    }
    const proposal = proposalFor(observation, signature, now)
    if (!proposal) return null
    const record: LearnedWorkflow = {
      id: `lw_${signature.slice(0, 24)}`,
      accountId: observation.accountId,
      sourceWorkflowId: observation.workflow.id,
      name: proposal.name,
      signature,
      successCount: 1,
      lastRunAt: now,
      proposal,
    }
    this.learned.set(key, record)
    return record
  }

  list(accountId: string): LearnedWorkflow[] {
    requireFlag(this.flags, 'learnedWorkflows')
    return [...this.learned.values()].filter((record) => record.accountId === accountId)
  }

  get(accountId: string, id: string): LearnedWorkflow | null {
    requireFlag(this.flags, 'learnedWorkflows')
    return [...this.learned.values()].find((record) => record.accountId === accountId && record.id === id) ?? null
  }
}
