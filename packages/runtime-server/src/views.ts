import type { Bot, RuntimeTask, StepRecord, TaskProgress, TodoItem } from '@h1bot/runtime'

/** Wire shapes shared by the local server and the desktop bridge. */

export interface AccountView {
  readonly email: string
  readonly name: string
  readonly initials: string
  readonly computers: number
}

export type BotStatus = 'running' | 'needs_you' | 'paused' | 'idle'
export type AvatarTint = 'sky' | 'pink' | 'mint' | 'amber'

export interface BotView {
  readonly id: string
  readonly name: string
  readonly initials: string
  readonly tint: AvatarTint
  readonly status: BotStatus
  readonly lastActivity: string
  readonly lastActivityAt: number
  readonly unread: number
  readonly workspaceDir: string
  readonly permissionLevel: Bot['permissionLevel']
  readonly model: Bot['model']
  readonly standingInstructions: string
  readonly taskId?: string
}

export interface TaskSummary {
  readonly id: string
  readonly botId: string
  readonly goal: string
  readonly state: RuntimeTask['state']
  readonly workspaceDir: string
  readonly permissionLevel: RuntimeTask['permissionLevel']
  readonly model: RuntimeTask['model']
  readonly attempts: number
  readonly maxAttempts: number
  readonly createdAt: number
  readonly updatedAt: number
  readonly todos: readonly TodoItem[]
  readonly totalTodos: number
  readonly doneTodos: number
  readonly lastCheckpointId?: string
  readonly lastError?: { readonly kind: string; readonly code?: string; readonly message: string }
  readonly instructions?: string
  readonly lease?: RuntimeTask['lease']
}

export interface TaskDetail extends TaskSummary {
  readonly progress: TaskProgress
  readonly steps: readonly StepRecord[]
  readonly checkpoints: readonly { readonly id: string; readonly label?: string; readonly createdAt: number }[]
  readonly approvals: readonly {
    readonly id: string
    readonly requestId: string
    readonly toolCall: { readonly name: string; readonly input: unknown }
    readonly reason: string
    readonly outcome?: string
    readonly createdAt: number
    readonly resolvedAt?: number
  }[]
}

export interface ServerInfo {
  readonly version: string
  readonly pid: number
  readonly port: number
  readonly host: string
  readonly startedAt: number
  readonly uptimeMs: number
  readonly dbPath: string
}

export interface LinkView {
  readonly website: string
  readonly pricing: string
  readonly download: string
  readonly account: string
  readonly computers: string
  readonly pairing: string
}

export interface DiagnosticsReport {
  readonly generatedAt: number
  readonly server: ServerInfo & {
    readonly instanceLock: { readonly locked: boolean; readonly stale: boolean; readonly pid: number | null }
  }
  readonly runtime: {
    readonly dbPath: string
    readonly migrations: readonly string[]
    readonly verify: { readonly ok: boolean; readonly problems: readonly string[] }
    readonly bots: number
    readonly tasks: Readonly<Record<string, number>>
    readonly events: number
  }
  readonly entitlement: {
    readonly plan: string | null
    readonly status: string | null
    readonly fetchedAt: number | null
    readonly online: boolean
    readonly stale: boolean
    readonly error: { readonly code: string; readonly message: string } | null
  }
  readonly guard: Readonly<Record<string, unknown>>
  readonly recovery: {
    readonly reclaimed: readonly string[]
    readonly resumable: readonly string[]
    readonly waitingApproval: readonly string[]
  }
  /** Classified failures from the event log; never a stack trace or a secret. */
  readonly errors: readonly {
    readonly taskId: string
    readonly botId: string
    readonly seq: number
    readonly ts: number
    readonly kind: string
    readonly code?: string
    readonly message: string
  }[]
}

export interface DiagnosticsExport {
  readonly report: DiagnosticsReport
  readonly bots: readonly BotView[]
  readonly tasks: readonly TaskSummary[]
  readonly events: Readonly<Record<string, readonly unknown[]>>
  /** Names only; values never leave the credential store. */
  readonly secretNames: readonly string[]
}

const TINTS: readonly AvatarTint[] = ['sky', 'pink', 'mint', 'amber']

export function initialsOf(name: string): string {
  const words = name.trim().split(/\s+/).filter((word) => word !== '')
  if (words.length === 0) return '?'
  if (words.length === 1) return (words[0] ?? '').slice(0, 2).toUpperCase()
  return `${(words[0] ?? '').charAt(0)}${(words[words.length - 1] ?? '').charAt(0)}`.toUpperCase()
}

export function tintFor(id: string): AvatarTint {
  let hash = 0
  for (let index = 0; index < id.length; index += 1) hash = (hash * 31 + id.charCodeAt(index)) >>> 0
  return TINTS[hash % TINTS.length] ?? 'sky'
}

export function doneTodos(todos: readonly TodoItem[]): number {
  return todos.filter((todo) => todo.status === 'done' || todo.status === 'skipped').length
}

export function toTaskSummary(task: RuntimeTask): TaskSummary {
  return {
    id: task.id,
    botId: task.botId,
    goal: task.goal,
    state: task.state,
    workspaceDir: task.workspaceDir,
    permissionLevel: task.permissionLevel,
    model: task.model,
    attempts: task.attempts,
    maxAttempts: task.maxAttempts,
    createdAt: task.createdAt,
    updatedAt: task.updatedAt,
    todos: task.todos,
    totalTodos: task.todos.length,
    doneTodos: doneTodos(task.todos),
    ...(task.lastCheckpointId === undefined ? {} : { lastCheckpointId: task.lastCheckpointId }),
    ...(task.lastError === undefined ? {} : { lastError: task.lastError }),
    ...(task.instructions === undefined ? {} : { instructions: task.instructions }),
    ...(task.lease === undefined ? {} : { lease: task.lease }),
  }
}

function statusFor(task: RuntimeTask | undefined): BotStatus {
  if (task === undefined) return 'idle'
  switch (task.state) {
    case 'running':
    case 'queued':
      return 'running'
    case 'waiting_approval':
      return 'needs_you'
    case 'paused':
      return 'paused'
    case 'failed':
      return 'needs_you'
    default:
      return 'idle'
  }
}

function activityFor(task: RuntimeTask | undefined): string {
  if (task === undefined) return 'No task yet'
  switch (task.state) {
    case 'waiting_approval':
      return 'Waiting for your approval'
    case 'running':
      return task.todos.find((todo) => todo.status === 'in_progress')?.title ?? 'Working'
    case 'queued':
      return 'Queued'
    case 'paused':
      return 'Paused'
    case 'failed':
      return task.lastError?.message ?? 'Stopped with an error'
    case 'cancelled':
      return 'Cancelled'
    case 'done':
      return 'Finished'
  }
}

/**
 * A bot plus its most recent task, shaped for the S3 renderer. Status and last
 * activity are derived from durable state, so a restart shows the truth.
 */
export function toBotView(bot: Bot, tasks: readonly RuntimeTask[], workspaceDir: string): BotView {
  const own = tasks.filter((task) => task.botId === bot.id)
  const latest = own.reduce<RuntimeTask | undefined>(
    (newest, task) => (newest === undefined || task.updatedAt > newest.updatedAt ? task : newest),
    undefined,
  )
  const active = own
    .filter((task) => task.state === 'running' || task.state === 'queued' || task.state === 'waiting_approval')
    .reduce<RuntimeTask | undefined>(
      (newest, task) => (newest === undefined || task.updatedAt > newest.updatedAt ? task : newest),
      undefined,
    )
  const current = active ?? latest
  return {
    id: bot.id,
    name: bot.name,
    initials: initialsOf(bot.name),
    tint: tintFor(bot.id),
    status: statusFor(current),
    lastActivity: activityFor(current),
    lastActivityAt: current?.updatedAt ?? bot.updatedAt,
    unread: current?.state === 'waiting_approval' ? 1 : 0,
    workspaceDir,
    permissionLevel: bot.permissionLevel,
    model: bot.model,
    standingInstructions: bot.instructions ?? '',
    ...(current === undefined ? {} : { taskId: current.id }),
  }
}

export function toAccountView(
  account: { readonly email: string; readonly name: string } | null,
  devices: number,
): AccountView {
  const email = account?.email ?? ''
  const name = account?.name ?? ''
  return {
    email,
    name,
    initials: name === '' ? initialsOf(email.split('@')[0] ?? '') : initialsOf(name),
    computers: devices,
  }
}
