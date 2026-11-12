import path from 'node:path'
import type { ApprovalId, PermissionContext, PermissionDecision, ToolCall } from '@h1bot/contracts'
import { SafetyError, isSafetyError, safeErrorMessage } from '../errors.js'
import { PermissionEngine, type PermissionGrant } from '../permissions/engine.js'
import { readShellArgv } from '../permissions/shell-commands.js'
import { Redactor } from '../redaction/redactor.js'
import type { ToolAuditEntry, ToolCategory, ToolProfile } from '../types.js'
import { BoundedWorkspace } from '../workspace/bounded-workspace.js'
import { WorkspaceJournal } from '../workspace/journal.js'
import { runShellCommand, resolveShellCwd, type ShellRunResult } from './shell-runner.js'
import { describeInstallSafety, hardenPackageInstall } from './install-safety.js'
import {
  readBoolean,
  readOptionalNumber,
  readOptionalString,
  readString,
  validateToolInput,
} from './tool-input.js'

export interface SafeExecutorOptions {
  readonly engine: PermissionEngine
  readonly redactor?: Redactor
  /** Injected workspace (tests); otherwise one is created per workspaceDir. */
  readonly workspace?: BoundedWorkspace
  readonly workspaceFactory?: (root: string, platform: string) => BoundedWorkspace
  readonly journal?: WorkspaceJournal
  readonly now?: () => number
  readonly onAudit?: (entry: ToolAuditEntry) => void
  readonly platform?: string
  readonly maxOutputBytes?: number
}

export interface ExecuteOptions {
  /** An approval the UI already collected. Consumed exactly once. */
  readonly approvalId?: ApprovalId
  readonly timeoutMs?: number
  readonly signal?: AbortSignal
}

export interface ToolExecutionResult {
  readonly ok: boolean
  readonly tool: string
  readonly decision: PermissionDecision
  readonly approvalId?: ApprovalId
  readonly output?: unknown
  readonly error?: string
  readonly errorCode?: string
  readonly durationMs: number
  readonly snapshotId?: string
}

const MAX_SEARCH_RESULTS = 1000
const MAX_SEARCH_BYTES = 4 * 1024 * 1024
const MAX_SEARCH_DEPTH = 16
const MAX_SEARCH_FILES = 2000

interface SearchHit {
  readonly path: string
  readonly line: number
  readonly text: string
}

/**
 * Safe tool execution (checklist P5) behind the permission engine (P6).
 *
 * `execute` is the only entry point a caller should use: it authorizes, proves
 * the grant once, validates the input strictly, snapshots what it is about to
 * change, runs the bounded operation, redacts the result and writes a redacted
 * audit entry. A refusal throws a typed error and still writes the audit entry.
 */
export class SafeExecutor {
  readonly engine: PermissionEngine
  readonly redactor: Redactor
  private readonly workspaceOverride?: BoundedWorkspace
  private readonly workspaceFactory: (root: string, platform: string) => BoundedWorkspace
  private readonly journalOverride?: WorkspaceJournal
  private readonly now: () => number
  private readonly onAudit?: (entry: ToolAuditEntry) => void
  private readonly platform: string
  private readonly maxOutputBytes: number
  private readonly workspaces = new Map<string, BoundedWorkspace>()
  private readonly journals = new Map<string, WorkspaceJournal>()

  constructor(options: SafeExecutorOptions) {
    this.engine = options.engine
    this.redactor = options.redactor ?? options.engine.redactor
    this.platform = options.platform ?? process.platform
    this.workspaceOverride = options.workspace
    this.journalOverride =
      options.journal ??
      (options.workspace ? new WorkspaceJournal({ workspace: options.workspace }) : undefined)
    this.workspaceFactory =
      options.workspaceFactory ??
      ((root) => new BoundedWorkspace({ root, platform: this.platform }))
    this.now = options.now ?? (() => Date.now())
    this.onAudit = options.onAudit
    this.maxOutputBytes = options.maxOutputBytes ?? 256 * 1024
  }

  workspaceFor(root: string): BoundedWorkspace {
    if (this.workspaceOverride) return this.workspaceOverride
    const existing = this.workspaces.get(root)
    if (existing) return existing
    const created = this.workspaceFactory(root, this.platform)
    this.workspaces.set(root, created)
    return created
  }

  journalFor(root: string): WorkspaceJournal {
    if (this.journalOverride) return this.journalOverride
    const existing = this.journals.get(root)
    if (existing) return existing
    const created = new WorkspaceJournal({ workspace: this.workspaceFor(root) })
    this.journals.set(root, created)
    return created
  }

  /**
   * Authorize and run one tool call. Never returns a value on refusal: the
   * caller sees a `SafetyError` (fatal) or `ApprovalRequiredError` (needs a
   * human decision), both of which carry a stable `safetyCode`.
   */
  async execute(
    context: PermissionContext,
    call: ToolCall,
    options: ExecuteOptions = {},
  ): Promise<ToolExecutionResult> {
    const started = this.now()
    const evaluation = this.engine.evaluate(context, call)
    let grant: PermissionGrant | undefined
    let snapshotId: string | undefined

    try {
      grant = await this.engine.authorize(context, call, {
        ...(options.approvalId !== undefined ? { approvalId: options.approvalId } : {}),
        ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
      })
      // Consume immediately: the window between authorize and run must be tiny,
      // and a second run with the same grant is refused.
      this.engine.consumeGrant(grant)

      if (evaluation.decision !== 'allow' && evaluation.decision !== 'ask') {
        throw new SafetyError('permission_denied', 'This action is not allowed.', {
          reasons: evaluation.reasons,
        })
      }

      const input = validateToolInput(call.name, call.input)
      const workspace = this.workspaceFor(grant.context.workspaceDir)
      const journal = this.journalFor(grant.context.workspaceDir)
      const outcome = await this.dispatch(call.name, input, grant.context, workspace, journal, options)
      snapshotId = outcome.snapshotId
      const result: ToolExecutionResult = {
        ok: true,
        tool: call.name,
        decision: evaluation.decision,
        ...(grant.approvalId !== undefined ? { approvalId: grant.approvalId } : {}),
        output: this.redactor.redact(outcome.output),
        durationMs: this.now() - started,
        ...(snapshotId !== undefined ? { snapshotId } : {}),
      }
      this.audit(context, call.name, evaluation, grant.approvalId, true, undefined, result.durationMs)
      return result
    } catch (error) {
      const code = isSafetyError(error) ? error.safetyCode : errorCodeOf(error)
      this.audit(context, call.name, evaluation, grant?.approvalId, false, code, this.now() - started)
      if (isSafetyError(error) || error instanceof Error) throw error
      throw new SafetyError('io_error', 'The tool call failed.')
    }
  }

  /** Put a snapshot back. Wiring this to checkpoints is S4's job (R10). */
  async revert(context: PermissionContext, snapshotId: string): Promise<unknown> {
    const normalized = this.engine.normalizeContext(context)
    return this.journalFor(normalized.workspaceDir).revert(snapshotId)
  }

  private async dispatch(
    tool: string,
    input: Readonly<Record<string, unknown>>,
    context: PermissionContext,
    workspace: BoundedWorkspace,
    journal: WorkspaceJournal,
    options: ExecuteOptions,
  ): Promise<{ output: unknown; snapshotId?: string }> {
    switch (tool) {
      case 'read_file': {
        const encoding = readOptionalString(input, 'encoding')
        const result = await workspace.readFile(
          readString(input, 'path'),
          encoding === 'base64' ? { encoding: 'base64' as const } : {},
        )
        return { output: result }
      }
      case 'list_dir': {
        return { output: await workspace.listDir(readOptionalString(input, 'path') ?? '.') }
      }
      case 'stat_file': {
        return { output: await workspace.stat(readString(input, 'path')) }
      }
      case 'search_text': {
        return { output: await this.searchText(workspace, input) }
      }
      case 'write_file': {
        const target = readString(input, 'path')
        const snapshot = await journal.snapshot([target])
        const content = readString(input, 'content', '')
        const encoding = readOptionalString(input, 'encoding')
        const result = await workspace.writeFile(target, content, {
          ...(encoding === 'base64' ? { encoding: 'base64' as const } : {}),
          createParents: readBoolean(input, 'createParents'),
          overwrite: readBoolean(input, 'overwrite', true),
        })
        return { output: result, snapshotId: snapshot.id }
      }
      case 'mkdir': {
        const target = readString(input, 'path')
        const snapshot = await journal.snapshot([target])
        const result = await workspace.mkdir(target, { recursive: readBoolean(input, 'recursive') })
        return { output: result, snapshotId: snapshot.id }
      }
      case 'move_file': {
        const from = readString(input, 'from')
        const to = readString(input, 'to')
        const snapshot = await journal.snapshot([from, to])
        const result = await workspace.move(from, to, {
          overwrite: readBoolean(input, 'overwrite'),
        })
        return { output: result, snapshotId: snapshot.id }
      }
      case 'delete_file': {
        const target = readString(input, 'path')
        const snapshot = await journal.snapshot([target])
        const result = await workspace.remove(target, {
          recursive: readBoolean(input, 'recursive'),
        })
        return { output: result, snapshotId: snapshot.id }
      }
      case 'shell': {
        const argv = readShellArgv(input)
        if (!argv.ok) {
          throw new SafetyError(
            argv.code === 'shell_metacharacter_rejected'
              ? 'shell_metacharacter_rejected'
              : 'invalid_tool_input',
            argv.message,
          )
        }
        // L11: the harness, not the caller, proves install scripts are off. This
        // runs after the decision so the approval fingerprint and risk tier stay
        // exactly what a human saw; only capabilities are removed.
        const install = hardenPackageInstall(argv.argv)
        if (install.kind === 'rejected') {
          throw new SafetyError('shell_command_not_allowed', install.message, {
            reason: install.reason,
          })
        }
        const cwd = resolveShellCwd(context.workspaceDir, readOptionalString(input, 'cwd'), this.platform)
        const outcome = await runShellCommand({
          argv: install.argv,
          cwd,
          timeoutMs: readOptionalNumber(input, 'timeoutMs'),
          maxOutputBytes: this.maxOutputBytes,
          platform: this.platform,
          ...(install.kind === 'hardened' ? { env: install.env } : {}),
          ...(options.signal ? { signal: options.signal } : {}),
        })
        return {
          output: {
            ...this.shellOutput(outcome),
            ...(install.kind === 'hardened' ? { install: describeInstallSafety(install) } : {}),
          },
        }
      }
      default:
        throw new SafetyError('tool_not_supported', 'That tool has no safe local implementation.')
    }
  }

  private shellOutput(result: ShellRunResult): Record<string, unknown> {
    return {
      code: result.code,
      stdout: this.redactor.redactText(result.stdout),
      stderr: this.redactor.redactText(result.stderr),
      timedOut: result.timedOut,
      aborted: result.aborted,
      truncated: result.truncated,
      durationMs: result.durationMs,
    }
  }

  /**
   * Literal text search inside the workspace. Bounded on depth, file count,
   * bytes and results so a hostile tree cannot stall or exhaust the process.
   */
  private async searchText(
    workspace: BoundedWorkspace,
    input: Readonly<Record<string, unknown>>,
  ): Promise<Record<string, unknown>> {
    const query = readString(input, 'query')
    const start = readOptionalString(input, 'path') ?? '.'
    const caseSensitive = readBoolean(input, 'caseSensitive')
    const glob = readOptionalString(input, 'glob')
    const maxResults = Math.min(readOptionalNumber(input, 'maxResults') ?? 200, MAX_SEARCH_RESULTS)
    const needle = caseSensitive ? query : query.toLowerCase()
    const hits: SearchHit[] = []
    let scanned = 0
    let bytes = 0
    let truncated = false

    const walk = async (candidate: string, depth: number): Promise<void> => {
      if (truncated) return
      if (depth > MAX_SEARCH_DEPTH) {
        truncated = true
        return
      }
      const listing = await workspace.listDir(candidate)
      for (const entry of listing.entries) {
        if (truncated) return
        if (entry.type === 'symlink') continue
        const child = path.join(listing.path, entry.name)
        if (entry.type === 'directory') {
          await walk(child, depth + 1)
          continue
        }
        if (entry.type !== 'file') continue
        if (glob !== undefined && !matchesGlob(entry.name, glob, caseSensitive)) continue
        scanned += 1
        if (scanned > MAX_SEARCH_FILES) {
          truncated = true
          return
        }
        if (entry.size > MAX_SEARCH_BYTES || bytes + entry.size > MAX_SEARCH_BYTES) {
          truncated = true
          continue
        }
        let file
        try {
          file = await workspace.readFile(child)
        } catch {
          // A file that vanished or is unreadable is skipped, not fatal.
          continue
        }
        bytes += file.bytes
        const lines = file.content.split(/\r?\n/)
        for (let index = 0; index < lines.length; index += 1) {
          const line = lines[index] ?? ''
          const haystack = caseSensitive ? line : line.toLowerCase()
          if (!haystack.includes(needle)) continue
          hits.push({
            path: file.relativePath,
            line: index + 1,
            text: this.redactor.redactText(line.slice(0, 400)),
          })
          if (hits.length >= maxResults) {
            truncated = true
            return
          }
        }
      }
    }

    await walk(workspace.resolve(start), 0)
    return { query, hits, scanned, truncated }
  }

  private audit(
    context: PermissionContext,
    tool: string,
    evaluation: { decision: PermissionDecision; category: ToolCategory; risk: string; reasons: readonly string[]; profile: ToolProfile | null },
    approvalId: ApprovalId | undefined,
    ok: boolean,
    errorCode: string | undefined,
    durationMs: number,
  ): void {
    if (!this.onAudit) return
    const entry: ToolAuditEntry = Object.freeze({
      at: this.now(),
      taskId: context.taskId,
      botId: context.botId,
      tool,
      category: evaluation.category,
      decision: evaluation.decision,
      reasons: evaluation.reasons,
      ...(approvalId !== undefined ? { approvalId } : {}),
      ok,
      ...(errorCode !== undefined ? { errorCode } : {}),
      durationMs,
    })
    try {
      this.onAudit(entry)
    } catch {
      // Audit consumers must never break execution.
    }
  }
}

function errorCodeOf(error: unknown): string {
  if (typeof error === 'object' && error !== null) {
    const candidate = error as { safetyCode?: unknown; code?: unknown }
    if (typeof candidate.safetyCode === 'string') return candidate.safetyCode
    if (typeof candidate.code === 'string') return candidate.code
  }
  return 'unknown_error'
}

function matchesGlob(name: string, glob: string, caseSensitive: boolean): boolean {
  const escaped = glob.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.')
  const pattern = new RegExp(`^${escaped}$`, caseSensitive ? '' : 'i')
  return pattern.test(name)
}

export { safeErrorMessage }
