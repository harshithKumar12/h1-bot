import { useState } from 'react'
import type { ModelRef, PermissionLevel } from '@h1bot/contracts'
import { PERMISSION_LABELS, DEFAULT_MODEL, modelLabel, type BotRecord } from '../../data/types'
import { Dialog } from '../ui/Dialog'
import { Icon } from '../ui/Icon'

export interface BotDraft {
  readonly name: string
  readonly standingInstructions: string
  readonly workspaceDir: string
  readonly permissionLevel: PermissionLevel
}

export interface Props {
  readonly mode: 'create' | 'edit'
  readonly bot?: BotRecord
  /** The model a new bot inherits from Settings; shown read-only. */
  readonly model?: ModelRef | null
  readonly botsUsed: number
  readonly botLimit: number
  readonly defaultPermission: PermissionLevel
  readonly locked: boolean
  readonly lockedReason: string | null
  readonly onSubmit: (draft: BotDraft) => void
  readonly onDelete?: () => void
  readonly onManagePlan: () => void
  readonly onClose: () => void
}

export function BotDialog({
  mode,
  bot,
  model,
  botsUsed,
  botLimit,
  defaultPermission,
  locked,
  lockedReason,
  onSubmit,
  onDelete,
  onManagePlan,
  onClose,
}: Props) {
  const [name, setName] = useState(bot?.name ?? '')
  const [workspaceDir, setWorkspaceDir] = useState(bot?.workspaceDir ?? '')
  const [permission, setPermission] = useState<PermissionLevel>(bot?.permissionLevel ?? defaultPermission)
  const [instructions, setInstructions] = useState(bot?.standingInstructions ?? '')
  const [error, setError] = useState<string | null>(null)

  const atLimit = mode === 'create' && botsUsed >= botLimit
  const blocked = locked || atLimit

  const submit = (): void => {
    if (name.trim() === '') {
      setError('Give the bot a name.')
      return
    }
    if (workspaceDir.trim() === '') {
      setError('Choose a workspace folder.')
      return
    }
    onSubmit({
      name: name.trim(),
      workspaceDir: workspaceDir.trim(),
      permissionLevel: permission,
      standingInstructions: instructions.trim(),
    })
  }

  return (
    <Dialog
      title={mode === 'create' ? 'New bot' : `Edit ${bot?.name ?? 'bot'}`}
      onClose={onClose}
      size="md"
      footer={
        <>
          {onDelete === undefined ? null : (
            <button type="button" className="btn btn--danger-quiet" onClick={onDelete}>
              <Icon name="trash" size={15} />
              Delete bot
            </button>
          )}
          <span className="dialog__spacer" />
          <button type="button" className="btn btn--ghost" onClick={onClose}>
            Cancel
          </button>
          <button type="button" className="btn btn--primary" onClick={submit} disabled={blocked}>
            {mode === 'create' ? 'Create bot' : 'Save changes'}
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

        {!locked && atLimit ? (
          <div className="form__notice">
            <Icon name="alert" size={16} />
            <div>
              <p>
                You have used all {botLimit} bots on this plan. Existing bots keep running.
              </p>
              <button type="button" className="link-btn" onClick={onManagePlan}>
                Manage plan
              </button>
            </div>
          </div>
        ) : null}

        <label className="field">
          <span className="field__label">Name</span>
          <input
            type="text"
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder="Bot name"
            autoFocus
          />
        </label>

        <label className="field">
          <span className="field__label">Standing instructions</span>
          <textarea
            rows={3}
            value={instructions}
            onChange={(event) => setInstructions(event.target.value)}
            placeholder="What this bot should always keep in mind"
          />
          <span className="field__hint">The bot reads these before every task.</span>
        </label>

        <label className="field">
          <span className="field__label">Workspace folder</span>
          <input
            type="text"
            value={workspaceDir}
            onChange={(event) => setWorkspaceDir(event.target.value)}
            placeholder="C:\\Users\\you\\Projects\\project"
            spellCheck={false}
          />
        </label>

        <label className="field">
          <span className="field__label">Permission level</span>
          <select value={permission} onChange={(event) => setPermission(event.target.value as PermissionLevel)}>
            <option value="read_only">{PERMISSION_LABELS.read_only}</option>
            <option value="workspace_write">{PERMISSION_LABELS.workspace_write}</option>
            <option value="restricted_shell">{PERMISSION_LABELS.restricted_shell}</option>
          </select>
          <span className="field__hint">Risky steps still ask for approval.</span>
        </label>

        <div className="field">
          <span className="field__label">Model</span>
          <p className="field__readonly">
            <Icon name="key" size={14} />
            {modelLabel(model ?? bot?.model ?? DEFAULT_MODEL)}
            <span className="field__hint">Change the endpoint in Settings.</span>
          </p>
        </div>

        {error === null ? null : (
          <p className="form__error" role="alert">
            {error}
          </p>
        )}
      </div>
    </Dialog>
  )
}
