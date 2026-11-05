import type { WindowControls } from '../window/WindowShell'
import { Icon } from '../ui/Icon'
import { Logo } from '../ui/Logo'
import { TrafficLights } from '../ui/TrafficLights'

export interface Props {
  readonly online: boolean
  readonly modelConnected: boolean | null
  readonly planText: string
  readonly planTitle: string
  readonly approvalCount: number
  readonly onOpenApprovals: () => void
  readonly onOpenCommand: () => void
  readonly onOpenSettings: () => void
  readonly onGoHome: () => void
  readonly controls: WindowControls
}

export function TopBar({
  online,
  modelConnected,
  planText,
  planTitle,
  approvalCount,
  onOpenApprovals,
  onOpenCommand,
  onOpenSettings,
  onGoHome,
  controls,
}: Props) {
  return (
    <header className="topbar" tabIndex={-1} data-region="topbar">
      <button type="button" className="topbar__brand" onClick={onGoHome} aria-label="H1Bot — go to the current task">
        <Logo />
      </button>

      <div className="topbar__chips" aria-label="Status">
        <span className={`chip${online ? '' : ' chip--danger'}`}>
          <Icon name={online ? 'monitor' : 'wifi-off'} size={15} />
          <span className="chip__text">{online ? 'This PC: running' : 'This PC: offline'}</span>
        </span>

        <button
          type="button"
          className={`chip chip--interactive${modelConnected === false ? ' chip--warning' : ''}`}
          onClick={onOpenSettings}
          title={modelConnected === false ? 'Add your model key in Settings' : 'Model provider and key'}
        >
          <Icon name="key" size={15} />
          <span className="chip__text">
            {modelConnected === false ? 'No key yet' : modelConnected === null ? 'Model: checking' : 'DeepSeek connected'}
          </span>
        </button>

        <span className="chip" title={planTitle}>
          <Icon name="calendar" size={15} />
          <span className="chip__text">{planText}</span>
        </span>

        {approvalCount > 0 ? (
          <button type="button" className="chip chip--needs-you chip--interactive" onClick={onOpenApprovals}>
            <Icon name="alert" size={15} />
            <span className="chip__text">
              {approvalCount} {approvalCount === 1 ? 'approval' : 'approvals'} waiting
            </span>
          </button>
        ) : null}
      </div>

      <div className="topbar__actions">
        <button type="button" className="cmd-hint" onClick={onOpenCommand} aria-label="Search bots and commands">
          <Icon name="search" size={16} />
          <span className="cmd-hint__label">Search</span>
          <kbd>Ctrl K</kbd>
        </button>
        <button type="button" className="icon-btn" onClick={onOpenSettings} aria-label="Settings" title="Settings (Ctrl+,)">
          <Icon name="settings" size={18} />
        </button>

        <TrafficLights controls={controls} />
      </div>
    </header>
  )
}
