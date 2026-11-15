import { useEffect, useState } from 'react'
import { SECRET_KEYS, type Entitlement, type PermissionLevel, type SecretsPort } from '@h1bot/contracts'
import type { AccountRecord, SettingsClient } from '../../data/types'
import { PERMISSION_LABELS } from '../../data/types'
import { effectiveBotLimit, planLine } from '../../lib/plan'
import { readAppInfo, type AppInfo } from '../../shell/native-window'
import { Dialog } from '../ui/Dialog'
import { Icon } from '../ui/Icon'

export interface Props {
  readonly settings: SettingsClient
  readonly secrets: SecretsPort
  readonly account: AccountRecord
  readonly entitlement: Entitlement
  readonly botsUsed: number
  readonly now: number
  readonly defaultPermission: PermissionLevel
  readonly onDefaultPermissionChange: (level: PermissionLevel) => void
  /** Called after the endpoint, model or key changed, so the workspace re-reads. */
  readonly onSaved: () => void
  readonly onSignOut: () => void
  readonly onManagePlan: () => void
  readonly onManageComputers: () => void
  readonly onExportDiagnostics?: () => void
  readonly onToast: (message: string, tone?: 'success' | 'error') => void
  readonly onClose: () => void
}

/** The one endpoint shape the renderer knows: OpenAI-compatible, user supplied. */
const PROVIDER = 'openai-compatible'

/** A failed local-server call still has to say something useful. */
function messageOf(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message.trim() !== '') return error.message
  return fallback
}

/** The local API's own status, when the error came from it. */
function statusOf(error: unknown): number | null {
  const status = (error as { status?: unknown } | null)?.status
  return typeof status === 'number' ? status : null
}

type ApprovalState = 'loading' | 'off' | 'ready' | 'unpaired' | 'error'

export function SettingsDialog({
  settings,
  secrets,
  account,
  entitlement,
  botsUsed,
  now,
  defaultPermission,
  onDefaultPermissionChange,
  onSaved,
  onSignOut,
  onManagePlan,
  onManageComputers,
  onExportDiagnostics,
  onToast,
  onClose,
}: Props) {
  const [endpoint, setEndpoint] = useState('')
  const [modelName, setModelName] = useState('')
  const [hasKey, setHasKey] = useState<boolean | null>(null)
  const [loading, setLoading] = useState(true)
  const [keyValue, setKeyValue] = useState('')
  const [savingEndpoint, setSavingEndpoint] = useState(false)
  const [savingKey, setSavingKey] = useState(false)
  const [testing, setTesting] = useState(false)
  const [testMessage, setTestMessage] = useState<string | null>(null)
  const [confirmingSignOut, setConfirmingSignOut] = useState(false)
  const [appInfo, setAppInfo] = useState<AppInfo | null>(null)
  const [approvalState, setApprovalState] = useState<ApprovalState>('loading')
  const [approvalAddress, setApprovalAddress] = useState('')
  const [approvalSaving, setApprovalSaving] = useState(false)
  const [approvalTesting, setApprovalTesting] = useState(false)
  const [approvalMessage, setApprovalMessage] = useState<string | null>(null)

  // The endpoint, model name and "is a key saved" come from the runtime, which
  // stores them in its own database. Browser storage is never used (F4).
  useEffect(() => {
    let active = true
    void settings
      .read()
      .then((view) => {
        if (!active) return
        setEndpoint(view.modelEndpoint ?? '')
        setModelName(view.model?.model ?? '')
        setHasKey(view.hasKey)
        setLoading(false)
      })
      .catch(() => {
        if (active) setLoading(false)
      })
    return () => {
      active = false
    }
  }, [settings])

  useEffect(() => {
    let active = true
    void readAppInfo().then((info) => {
      if (active) setAppInfo(info)
    })
    return () => {
      active = false
    }
  }, [])

  // Approval email is optional infrastructure: the flag decides whether the
  // local server has the routes at all, so a 404 hides the section instead of
  // offering a control that cannot work.
  useEffect(() => {
    const client = settings.approvalEmail
    if (client === undefined) {
      setApprovalState('off')
      return
    }
    let active = true
    void client
      .read()
      .then((view) => {
        if (!active) return
        setApprovalAddress(view.address)
        setApprovalState('ready')
      })
      .catch((error: unknown) => {
        if (!active) return
        const status = statusOf(error)
        setApprovalState(status === 404 ? 'off' : status === 409 ? 'unpaired' : 'error')
        if (status !== 404) {
          setApprovalMessage(messageOf(error, 'Could not read the approval email setting.'))
        }
      })
    return () => {
      active = false
    }
  }, [settings])

  const applyView = (view: { modelEndpoint: string | null; model: { model: string } | null; hasKey: boolean }): void => {
    setEndpoint(view.modelEndpoint ?? '')
    setModelName(view.model?.model ?? '')
    setHasKey(view.hasKey)
  }

  const saveEndpoint = async (): Promise<void> => {
    const typedEndpoint = endpoint.trim()
    const typedModel = modelName.trim()
    setSavingEndpoint(true)
    setTestMessage(null)
    try {
      const view = await settings.save({
        modelEndpoint: typedEndpoint === '' ? null : typedEndpoint,
        model: typedModel === '' ? null : { provider: PROVIDER, model: typedModel },
      })
      applyView(view)
      onSaved()
      onToast('Endpoint saved')
    } catch (error) {
      onToast(messageOf(error, 'Could not save the endpoint. Check the URL and try again.'), 'error')
    } finally {
      setSavingEndpoint(false)
    }
  }

  const saveKey = async (): Promise<void> => {
    const value = keyValue.trim()
    if (value === '') return
    setSavingKey(true)
    try {
      await secrets.set(SECRET_KEYS.modelApiKey(PROVIDER), value)
      setKeyValue('')
      setTestMessage(null)
      // Re-read so the "a key is saved" line comes from the runtime, not a guess.
      const view = await settings.read()
      applyView(view)
      onSaved()
      onToast('Key saved')
    } catch {
      onToast('Could not save the key. Try again.', 'error')
    } finally {
      setSavingKey(false)
    }
  }

  const testConnection = async (): Promise<void> => {
    const typedEndpoint = endpoint.trim()
    const typedModel = modelName.trim()
    if (typedEndpoint === '') {
      setTestMessage('Add the endpoint base URL first.')
      return
    }
    if (typedModel === '') {
      setTestMessage('Add the model name first.')
      return
    }
    if (keyValue.trim() !== '') {
      setTestMessage('Save the key, then test the connection.')
      return
    }
    if (hasKey !== true) {
      setTestMessage('Add an API key first.')
      return
    }
    setTesting(true)
    setTestMessage(null)
    try {
      // The runtime makes one real request with the saved key. Passing the typed
      // values tests what the fields show without writing them.
      const result = await settings.test({
        modelEndpoint: typedEndpoint,
        model: { provider: PROVIDER, model: typedModel },
      })
      setTestMessage(result.message)
    } catch (error) {
      setTestMessage(messageOf(error, 'Could not test the connection. Try again.'))
    } finally {
      setTesting(false)
    }
  }

  const saveApprovalAddress = async (): Promise<void> => {
    const client = settings.approvalEmail
    if (client === undefined) return
    const address = approvalAddress.trim()
    setApprovalSaving(true)
    setApprovalMessage(null)
    try {
      const view = await client.save(address)
      setApprovalAddress(view.address)
      setApprovalState('ready')
      setApprovalMessage('Saved. Approval requests will be emailed here.')
      onToast('Approval email saved')
    } catch (error) {
      setApprovalMessage(messageOf(error, 'Could not save the approval address. Try again.'))
    } finally {
      setApprovalSaving(false)
    }
  }

  const sendApprovalTest = async (): Promise<void> => {
    const client = settings.approvalEmail
    if (client === undefined) return
    setApprovalTesting(true)
    setApprovalMessage(null)
    try {
      const result = await client.test()
      setApprovalMessage(`Test sent to ${result.to}. It has no approval link.`)
    } catch (error) {
      setApprovalMessage(messageOf(error, 'Could not send the test email. Try again.'))
    } finally {
      setApprovalTesting(false)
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
            OpenAI-compatible endpoint
          </h3>
          <p className="settings__text">
            H1bot talks to one OpenAI-compatible endpoint that you choose. The key stays on this computer, in the
            system credential store (Windows Credential Manager or macOS Keychain), never in task history or logs.
          </p>

          <div className="form">
            <label className="field">
              <span className="field__label">Base URL</span>
              <input
                type="text"
                value={endpoint}
                onChange={(event) => setEndpoint(event.target.value)}
                placeholder="https://your-endpoint.example/v1"
                spellCheck={false}
                autoComplete="off"
                aria-label="Base URL"
                disabled={loading}
              />
            </label>
            <div className="field-row">
              <label className="field field--grow">
                <span className="field__label">Model name</span>
                <input
                  type="text"
                  value={modelName}
                  onChange={(event) => setModelName(event.target.value)}
                  placeholder="The model this endpoint serves"
                  spellCheck={false}
                  autoComplete="off"
                  aria-label="Model name"
                  disabled={loading}
                />
              </label>
              <button
                type="button"
                className="btn btn--ghost"
                onClick={() => void saveEndpoint()}
                disabled={loading || savingEndpoint}
              >
                {savingEndpoint ? 'Saving...' : 'Save endpoint'}
              </button>
            </div>
          </div>

          <div className="field-row">
            <label className="field field--grow">
              <span className="field__label">{hasKey === true ? 'Replace API key' : 'API key'}</span>
              <input
                type="password"
                value={keyValue}
                onChange={(event) => setKeyValue(event.target.value)}
                placeholder={hasKey === true ? 'A key is saved. Enter a new key to replace it.' : 'Paste your API key'}
                autoComplete="new-password"
                spellCheck={false}
                aria-describedby="key-state"
                aria-label="Model API key"
                disabled={loading}
              />
            </label>
            <button
              type="button"
              className="btn btn--primary settings__inline-btn"
              onClick={() => void saveKey()}
              disabled={loading || savingKey || keyValue.trim() === ''}
            >
              {savingKey ? 'Saving...' : hasKey === true ? 'Replace key' : 'Save key'}
            </button>
          </div>

          <p id="key-state" className="settings__status" role="status">
            {hasKey === null
              ? 'Reading the saved settings…'
              : hasKey
                ? 'A key is saved. It is not shown, and this app cannot read it back.'
                : 'No key is saved yet. Add one to run tasks.'}
          </p>

          <div className="settings__row">
            <button
              type="button"
              className="btn btn--ghost btn--sm"
              onClick={() => void testConnection()}
              disabled={loading || testing}
            >
              <Icon name="refresh" size={14} />
              {testing ? 'Testing...' : 'Test connection'}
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

        {approvalState === 'off' ? null : (
          <section className="settings__section" aria-labelledby="settings-approval-email">
            <h3 id="settings-approval-email" className="settings__title">
              Approval email
            </h3>
            <p className="settings__text">
              Sensitive steps can wait for a decision in your inbox. H1bot emails a link with a redacted summary; the
              link works once and expires, and opening it changes nothing. You approve or reject on the page while
              signed in as {account.email}. This computer must be online for a decision to be carried out.
            </p>

            <div className="field-row">
              <label className="field field--grow">
                <span className="field__label">Send approvals to</span>
                <input
                  type="email"
                  value={approvalAddress}
                  onChange={(event) => setApprovalAddress(event.target.value)}
                  placeholder={account.email}
                  autoComplete="email"
                  spellCheck={false}
                  aria-label="Approval email address"
                  disabled={approvalState !== 'ready'}
                />
              </label>
              <button
                type="button"
                className="btn btn--primary settings__inline-btn"
                onClick={() => void saveApprovalAddress()}
                disabled={
                  approvalState !== 'ready' || approvalSaving || approvalAddress.trim() === ''
                }
              >
                {approvalSaving ? 'Saving...' : 'Save address'}
              </button>
            </div>

            <div className="settings__row">
              <button
                type="button"
                className="btn btn--ghost btn--sm"
                onClick={() => void sendApprovalTest()}
                disabled={approvalState !== 'ready' || approvalTesting}
              >
                <Icon name="message" size={14} />
                {approvalTesting ? 'Sending...' : 'Send test email'}
              </button>
              <span className="settings__status" role="status">
                {approvalState === 'loading'
                  ? 'Reading the approval email setting…'
                  : approvalState === 'unpaired'
                    ? 'Pair this computer with an account to use approval email.'
                    : approvalMessage ??
                      'A decision is only carried out while this computer is running H1bot.'}
              </span>
            </div>
          </section>
        )}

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
            <button type="button" className="btn btn--glass btn--sm" onClick={() => setConfirmingSignOut(true)}>
              Sign out
            </button>
          )}
        </section>

        <section className="settings__section" aria-labelledby="settings-about">
          <h3 id="settings-about" className="settings__title">
            About
          </h3>
          <dl className="facts">
            <div>
              <dt>Version</dt>
              <dd>{appInfo === null ? 'Not reported by this build' : appInfo.version}</dd>
            </div>
            {appInfo === null ? null : (
              <div>
                <dt>Channel</dt>
                <dd>{appInfo.channel}</dd>
              </div>
            )}
          </dl>
        </section>
      </div>
    </Dialog>
  )
}
