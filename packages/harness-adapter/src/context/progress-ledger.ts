import type { ProgressArtifact, RunId, TaskId } from '@h1bot/contracts'

/**
 * The compaction guard and the every-turn read (HX9).
 *
 * The durable progress artifact is read at the start of every turn, merged with
 * whatever the model produced, version-bumped and written back. Compaction may
 * replace the message history, but it must never drop the plan or a todo: the
 * digest produced here has an explicit marker line and `guardCompaction` rejects
 * any replacement that lost an open or done todo.
 */
export const PROGRESS_DIGEST_MARKER = '===== H1BOT DURABLE PROGRESS - MUST SURVIVE COMPACTION ====='

export interface ProgressUpdate {
  readonly plan?: readonly string[]
  readonly openTodos?: readonly string[]
  readonly doneTodos?: readonly string[]
  readonly summary?: string
}

export interface ProgressTurnInput {
  readonly runId: RunId
  readonly taskId: TaskId
  /** What the model proposed this turn; every list is merged, never replaced. */
  readonly update?: ProgressUpdate
}

export interface ProgressTurnResult {
  /** The progress to use for the next turn. */
  readonly artifact: ProgressArtifact
  /** What was stored before this turn (null on the first turn). */
  readonly previous: ProgressArtifact | null
  /** False when the store refused the write because it holds a newer version. */
  readonly written: boolean
  /** Present when the write did not land. */
  readonly reason?: string
}

/**
 * Structural view of the port the ledger needs. `ProgressPort` satisfies it,
 * and so does a store whose `write` returns a typed stale result.
 */
export interface ProgressLedgerPort {
  read(runId: RunId): Promise<ProgressArtifact | null>
  write(artifact: ProgressArtifact): Promise<unknown>
}

export interface CompactionGuardResult {
  /** True when the replacement retained every open and done todo. */
  readonly ok: boolean
  /** The text to use: the replacement when ok, otherwise the safe digest. */
  readonly compacted: string
  /** The progress to keep using; on failure this is the original artifact. */
  readonly artifact: ProgressArtifact
  /** Todos missing from a rejected replacement. */
  readonly missing: readonly string[]
  /** Present only when ok is false. */
  readonly reason?: string
}

function appendList(lines: string[], items: readonly string[]): void {
  if (items.length === 0) {
    lines.push('  (none)')
    return
  }
  for (const item of items) lines.push(`  - ${item}`)
}

/**
 * The durable text that must survive compaction: plan, open todos, done todos,
 * summary — in that order, under the explicit marker line.
 */
export function compactionDigest(artifact: ProgressArtifact): string {
  const lines: string[] = [PROGRESS_DIGEST_MARKER, 'PLAN:']
  appendList(lines, artifact.plan)
  lines.push('OPEN TODOS:')
  appendList(lines, artifact.openTodos)
  lines.push('DONE TODOS:')
  appendList(lines, artifact.doneTodos)
  lines.push('SUMMARY:')
  lines.push(artifact.summary?.trim() ? artifact.summary.trim() : '(none)')
  return lines.join('\n')
}

/**
 * HX9 guarantee: accept a compacted prompt only when it still contains every
 * open and every done todo. Otherwise hand back the original artifact and a
 * digest built from it, with the reason so the caller can log the refusal.
 */
export function guardCompaction(
  artifact: ProgressArtifact,
  replacement: string,
): CompactionGuardResult {
  const required = [...new Set([...artifact.openTodos, ...artifact.doneTodos])]
  const missing = required.filter((todo) => !replacement.includes(todo))
  if (missing.length === 0) {
    return { ok: true, compacted: replacement, artifact, missing: [] }
  }
  return {
    ok: false,
    compacted: compactionDigest(artifact),
    artifact,
    missing,
    reason: `Compaction dropped ${missing.length} required progress item(s): ${missing.join(', ')}`,
  }
}

function mergedList(base: readonly string[], extra: readonly string[] | undefined): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  for (const item of [...base, ...(extra ?? [])]) {
    const text = item.trim()
    if (text === '' || seen.has(text)) continue
    seen.add(text)
    out.push(text)
  }
  return out
}

function staleReason(value: unknown): string | null {
  if (value === null || typeof value !== 'object') return null
  const record = value as { ok?: unknown; reason?: unknown }
  if (record.ok !== false) return null
  return typeof record.reason === 'string' ? record.reason : 'stale'
}

export interface ProgressLedgerOptions {
  readonly now?: () => number
}

export class ProgressLedger {
  private readonly now: () => number

  constructor(
    private readonly port: ProgressLedgerPort,
    options: ProgressLedgerOptions = {},
  ) {
    this.now = options.now ?? Date.now
  }

  /**
   * One turn: read the stored artifact, merge the model's plan/todos, bump the
   * version exactly once and write it back. A refused (stale) write does not
   * throw; the stored artifact wins so newer progress is never lost.
   */
  async turn(input: ProgressTurnInput): Promise<ProgressTurnResult> {
    const previous = await this.port.read(input.runId)
    const artifact = this.merge(previous, input)
    let outcome: unknown
    try {
      outcome = await this.port.write(artifact)
    } catch (error) {
      outcome = { ok: false, reason: error instanceof Error ? error.message : String(error) }
    }
    const refused = staleReason(outcome)
    if (refused === null) {
      return { artifact, previous, written: true }
    }
    const stored = await this.port.read(input.runId).catch(() => null)
    return {
      artifact: stored ?? previous ?? artifact,
      previous,
      written: false,
      reason: refused,
    }
  }

  private merge(previous: ProgressArtifact | null, input: ProgressTurnInput): ProgressArtifact {
    const update = input.update
    const doneTodos = mergedList(previous?.doneTodos ?? [], update?.doneTodos)
    const done = new Set(doneTodos)
    const openTodos = mergedList(previous?.openTodos ?? [], update?.openTodos).filter(
      (todo) => !done.has(todo),
    )
    const summary = update?.summary ?? previous?.summary
    return {
      runId: input.runId,
      taskId: previous?.taskId ?? input.taskId,
      plan: mergedList(previous?.plan ?? [], update?.plan),
      openTodos,
      doneTodos,
      ...(summary === undefined ? {} : { summary }),
      updatedAt: this.now(),
      version: (previous?.version ?? 0) + 1,
    }
  }
}
