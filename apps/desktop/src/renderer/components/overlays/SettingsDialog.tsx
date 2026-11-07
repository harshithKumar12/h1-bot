import { useState } from 'react'
import { SECRET_KEYS, type Entitlement, type PermissionLevel, type SecretsPort } from '@h1bot/contracts'
import type { AccountRecord } from '../../data/types'
import { PERMISSION_LABELS } from '../../data/types'
import { effectiveBotLimit, planLine } from '../../lib/plan'
import { Dialog } from '../ui/Dialog'
import { Icon } from '../ui/Icon'

export interface Props {
  readonly secrets: SecretsPort
  readonly account: AccountRecord
  readonly entitlement: Entitlement
  readonly botsUsed: number
  readonly now: number
  readonly hasKey: boolean | null
  readonly defaultPermission: PermissionLevel
  readonly onDefaultPermissionChange: (level: PermissionLevel) => void
  readonly onKeySaved: () => void
  readonly onSignOut: () => void
  readonly onManagePlan: () => void
  readonly onManageComputers: () => void
  readonly onExportDiagnostics?: () => void
  readonly onToast: (message: string, tone?: 'success' | 'error') => void
  readonly onClose: () => void
}

const PROVIDER = 'deepseek'
const PROVIDER_LABEL = 'DeepSeek V4.1 Flash'

export function SettingsDialog({
  secrets,
  account,
  entitlement,
  botsUsed,
  now,
  hasKey,
  defaultPermission,
  onDefaultPermissionChange,
  onKeySaved,
  onSignOut,
  onManagePlan,
  onManageComputers,
  onExportDiagnostics,
  onToast,
  onClose,
}: Props) {
  const [keyValue, setKeyValue] = useState('')
  const [saving, setSaving] = useState(false)
  const [testMessage, setTestMessage] = useState<string | null>(null)
  const [confirmingSignOut, setConfirmingSignOut] = useState(false)

  const saveKey = async (): Promise<void> => {
    const value = keyValue.trim()
    if (value === '') return
    setSaving(true)
    try {
      await secrets.set(SECRET_KEYS.modelApiKey(PROVIDER), value)
      setKeyValue('')
      setTestMessage(null)
      onKeySaved()
      onToast('Key saved')
    } catch {
      onToast('Could not save the key. Try again.', 'error')
    } finally {
      setSaving(false)
    }
  }

  return (
    <Dialog
      title="Settings"
      onClose={onClose}
      size="lg"
      description="Keys are written to the system credential store and are never shown again."
      footer={
        <button type="button" className="btn btn--ghost" onClick={onClose}>
          Done
        </button>
      }
    >
      <div className="settings">
        <section className="settings__section" aria-labelledby="settings-model">
          <h3 id="settings-model" className="settings__title">
            Model key
          </h3>
          <p className="settings__text">
            H1Bot uses your own model key and never sends it to the account server. Keys are stored in the system
            credential store (Windows Credential Manager or macOS Keychain), never in task history or logs.
          </p>

          <div className="field-row">
            <label className="field">
              <span className="field__label">Provider</span>
              <select value={PROVIDER} disabled aria-label="Model provider">
                <option value={PROVIDER}>{PROVIDER_LABEL}</option>
              </select>
            </label>
          </div>

          <div className="field-row">
            <label className="field field--grow">
              <span className="field__label">{hasKey === true ? 'Replace model key' : 'Model key'}</span>
              <input
                type="password"
                value={keyValue}
                onChange={(event) => setKeyValue(event.target.value)}
                placeholder={hasKey === true ? 'A key is saved. Enter a new key to replace it.' : 'Paste your model key'}
                autoComplete="new-password"
                spellCheck={false}
                aria-describedby="key-state"
                aria-label="Model API key"
              />
            </label>
            <button
              type="button"
              className="btn btn--white settings__inline-btn"
              onClick={() => void saveKey()}
              disabled={saving || keyValue.trim() === ''}
            >
              {saving ? 'Saving...' : hasKey === true ? 'Replace key' : 'Save key'}
            </button>
          </div>

          <p id="key-state" className="settings__status" role="status">
            {hasKey === true
              ? 'A key is saved for this provider. It is not shown, and this app cannot read it back.'
              : 'No key is saved yet. Add one to run tasks.'}
          </p>

          <div className="settings__row">
            <button
              type="button"
              className="btn btn--ghost btn--sm"
              onClick={() =>
                setTestMessage(
                  hasKey === true || keyValue.trim() !== ''
                    ? 'The key is stored. The connection is tested when a task runs.'
                    : 'Add a key first. The connection is tested when a task runs.',
                )
              }
            >
              <Icon name="refresh" size={14} />
              Test connection
            </button>
            {testMessage === null ? null : <span className="settings__status">{testMessage}</span>}
          </div>
        </section>

        <section className="settings__section" aria-labelledby="settings-permissions">
          <h3 id="settings-permissions" className="settings__title">
            Default permission level
          </h3>
          <p className="settings__text">New bots start at this level. Each bot can be changed on its own.</p>
          <label className="field">
            <span className="field__label">New bots</span>
            <select
              value={defaultPermission}
              onChange={(event) => onDefaultPermissionChange(event.target.value as PermissionLevel)}
              aria-label="Default permission level"
            >
              <option value="read_only">{PERMISSION_LABELS.read_only}</option>
              <option value="workspace_write">{PERMISSION_LABELS.workspace_write}</option>
              <option value="restricted_shell">{PERMISSION_LABELS.restricted_shell}</option>
            </select>
          </label>
          <p className="settings__status">
            {defaultPermission === 'read_only'
              ? 'The bot can read files but cannot change them.'
              : defaultPermission === 'workspace_write'
                ? 'The bot can change files inside its workspace folder.'
                : 'The bot can run commands, still bounded to its workspace folder.'}
          </p>
        </section>

        {onExportDiagnostics === undefined ? null : (
          <section className="settings__section" aria-labelledby="settings-diagnostics">
            <h3 id="settings-diagnostics" className="settings__title">
              Diagnostics
            </h3>
            <p className="settings__text">
              A support bundle with runtime state, plan status and classified errors. It never contains the launch
              token, a model key or any other secret value.
            </p>
            <button type="button" className="btn btn--ghost btn--sm" onClick={onExportDiagnostics}>
              <Icon name="file" size={14} />
              Export diagnostics
            </button>
          </section>
        )}

        <section className="settings__section" aria-labelledby="settings-account">
          <h3 id="settings-account" className="settings__title">
            Account
          </h3>
          <dl className="facts">
            <div>
              <dt>Signed in as</dt>
              <dd>{account.email}</dd>
            </div>
            <div>
              <dt>Plan</dt>
              <dd>{planLine(entitlement, now)}</dd>
            </div>
            <div>
              <dt>Bots</dt>
              <dd>
                {botsUsed} of {effectiveBotLimit(entitlement, now)} bots used
              </dd>
            </div>
            <div>
              <dt>Computers</dt>
              <dd>
                {account.computers <= 1 ? 'This computer' : `This computer and ${account.computers - 1} other`}
              </dd>
            </div>
          </dl>

          <div className="settings__row">
            <button type="button" className="btn btn--ghost btn--sm" onClick={onManagePlan}>
              Manage plan
              <Icon name="external" size={13} />
            </button>
            <button type="button" className="btn btn--ghost btn--sm" onClick={onManageComputers}>
              Manage computers
              <Icon name="external" size={13} />
            </button>
          </div>

          <p className="settings__status">
            Local data stays on this computer. Task history is stored by the local runtime and is not deleted when you
            sign out.
          </p>

          {confirmingSignOut ? (
            <div className="settings__confirm">
              <p>Signing out keeps local task history on this computer.</p>
              <div className="settings__row">
                <button type="button" className="btn btn--danger btn--sm" onClick={onSignOut}>
                  Sign out
                </button>
                <button type="button" className="btn btn--ghost btn--sm" onClick={() => setConfirmingSignOut(false)}>
                  Stay signed in
                </button>
              </div>
            </div>
          ) : (
            <button type="button" className="btn btn--ghost btn--sm" onClick={() => setConfirmingSignOut(true)}>
              Sign out
            </button>
          )}
        </section>
      </div>
    </Dialog>
  )
}
