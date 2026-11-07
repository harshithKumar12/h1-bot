import { useState } from 'react'
import type { PermissionLevel } from '@h1bot/contracts'
import { PERMISSION_LABELS, modelLabel, type BotRecord } from '../../data/types'
import { Dialog } from '../ui/Dialog'
import { Icon } from '../ui/Icon'

export interface TaskDraft {
  readonly botId: string
  readonly goal: string
  readonly permissionLevel: PermissionLevel
}

export interface Props {
  readonly bots: readonly BotRecord[]
  readonly defaultBotId: string | null
  readonly locked: boolean
  readonly lockedReason: string | null
  readonly readOnlyBotIds: ReadonlySet<string>
  readonly onStart: (draft: TaskDraft) => Promise<boolean>
  readonly onNewBot: () => void
  readonly onManagePlan: () => void
  readonly onClose: () => void
}

export function NewTaskDialog({
  bots,
  defaultBotId,
  locked,
  lockedReason,
  readOnlyBotIds,
  onStart,
  onNewBot,
  onManagePlan,
  onClose,
}: Props) {
  const usable = bots.filter((entry) => !readOnlyBotIds.has(entry.id))
  const initial =
    bots.find((entry) => entry.id === defaultBotId && !readOnlyBotIds.has(entry.id)) ??
    usable[0] ??
    bots[0]
  const [botId, setBotId] = useState(initial?.id ?? '')
  const [goal, setGoal] = useState('')
  const [permission, setPermission] = useState<PermissionLevel>(initial?.permissionLevel ?? 'workspace_write')
  const [busy, setBusy] = useState(false)

  const bot = bots.find((entry) => entry.id === botId) ?? initial
  const botReadOnly = bot !== undefined && readOnlyBotIds.has(bot.id)
  const canStart = !locked && !botReadOnly && !busy && goal.trim() !== '' && bot !== undefined

  if (bots.length === 0) {
    return (
      <Dialog
        title="New task"
        onClose={onClose}
        size="sm"
        footer={
          <button type="button" className="btn btn--ghost" onClick={onClose}>
            Cancel
          </button>
        }
      >
        <p className="form__text">Create a bot first. A bot holds the workspace, permissions and model for its tasks.</p>
        <button type="button" className="btn btn--white btn--wide" onClick={onNewBot}>
          <Icon name="plus" size={16} />
          Create a bot
        </button>
      </Dialog>
    )
  }

  return (
    <Dialog
      title="New task"
      onClose={onClose}
      size="md"
      footer={
        <>
          <button type="button" className="btn btn--ghost" onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className="btn btn--white"
            disabled={!canStart}
            onClick={() => {
              if (bot === undefined) return
              setBusy(true)
              void onStart({ botId: bot.id, goal: goal.trim(), permissionLevel: permission }).finally(() =>
                setBusy(false),
              )
            }}
          >
            {busy ? 'Starting...' : 'Start task'}
          </button>
        </>
      }
    >
      <div className="form">
        {locked ? (
          <div className="form__notice form__notice--danger">
            <Icon name="lock" size={16} />
            <div>
              <p>{lockedReason}</p>
              <button type="button" className="link-btn" onClick={onManagePlan}>
                Manage plan
              </button>
            </div>
          </div>
        ) : null}

        {!locked && botReadOnly ? (
          <div className="form__notice form__notice--danger">
            <Icon name="lock" size={16} />
            <div>
              <p>
                This bot is read-only on the Free allowance. Pick a bot inside the allowance, or
                manage the plan to make it active again.
              </p>
              <button type="button" className="link-btn" onClick={onManagePlan}>
                Manage plan
              </button>
            </div>
          </div>
        ) : null}

        <label className="field">
          <span className="field__label">Bot</span>
          <select
            value={botId}
            onChange={(event) => {
              setBotId(event.target.value)
              const next = bots.find((entry) => entry.id === event.target.value)
              if (next !== undefined) setPermission(next.permissionLevel)
            }}
          >
            {bots.map((entry) => (
              <option key={entry.id} value={entry.id} disabled={readOnlyBotIds.has(entry.id)}>
                {entry.name}
                {readOnlyBotIds.has(entry.id) ? ' (read-only)' : ''}
              </option>
            ))}
          </select>
        </label>

        <label className="field">
          <span className="field__label">Goal</span>
          <textarea
            rows={4}
            value={goal}
            onChange={(event) => setGoal(event.target.value)}
            placeholder="What should this bot finish?"
            autoFocus
          />
        </label>

        <div className="field-row">
          <label className="field field--grow">
            <span className="field__label">Workspace</span>
            <p className="field__readonly mono">{bot?.workspaceDir ?? 'No workspace'}</p>
          </label>
          <label className="field">
            <span className="field__label">Permission</span>
            <select
              value={permission}
              onChange={(event) => setPermission(event.target.value as PermissionLevel)}
            >
              <option value="read_only">{PERMISSION_LABELS.read_only}</option>
              <option value="workspace_write">{PERMISSION_LABELS.workspace_write}</option>
              <option value="restricted_shell">{PERMISSION_LABELS.restricted_shell}</option>
            </select>
          </label>
        </div>

        <p className="form__text">
          <Icon name="key" size={14} /> {modelLabel(bot?.model ?? { provider: 'deepseek', model: 'deepseek-v4.1-flash' })}
        </p>
      </div>
    </Dialog>
  )
}
