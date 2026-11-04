import type { BotStatus } from '../../data/types'
import type { TaskState } from '@h1bot/contracts'
import { Icon, type IconName } from './Icon'

interface Meta {
  readonly label: string
  readonly icon: IconName
  readonly tone: string
}

const BOT_STATUS: Readonly<Record<BotStatus, Meta>> = {
  running: { label: 'Running', icon: 'play', tone: 'running' },
  needs_you: { label: 'Needs you', icon: 'alert', tone: 'needs-you' },
  paused: { label: 'Paused', icon: 'pause', tone: 'cancelled' },
  idle: { label: 'Idle', icon: 'clock', tone: 'cancelled' },
}

const TASK_STATE: Readonly<Record<TaskState, Meta>> = {
  queued: { label: 'Queued', icon: 'clock', tone: 'cancelled' },
  running: { label: 'Running', icon: 'play', tone: 'running' },
  waiting_approval: { label: 'Waiting for approval', icon: 'alert', tone: 'needs-you' },
  paused: { label: 'Paused', icon: 'pause', tone: 'cancelled' },
  failed: { label: 'Failed', icon: 'alert', tone: 'failed' },
  cancelled: { label: 'Cancelled', icon: 'close', tone: 'cancelled' },
  done: { label: 'Done', icon: 'check', tone: 'completed' },
}

export interface Props {
  readonly status: BotStatus | TaskState
  readonly label?: string
}

export function StatusPill({ status, label }: Props) {
  const meta = (status in BOT_STATUS ? BOT_STATUS[status as BotStatus] : TASK_STATE[status as TaskState]) ?? {
    label: status,
    icon: 'clock' as const,
    tone: 'cancelled',
  }
  return (
    <span className={`status-pill status-pill--${meta.tone}`}>
      <Icon name={meta.icon} size={14} />
      <span>{label ?? meta.label}</span>
    </span>
  )
}
