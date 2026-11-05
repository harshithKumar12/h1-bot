import type { Entitlement } from '@h1bot/contracts'
import { Dialog } from '../ui/Dialog'
import { Icon } from '../ui/Icon'

export interface Props {
  readonly pluginsCount: number
  readonly entitlement: Entitlement
  readonly onManagePlan: () => void
  readonly onClose: () => void
}

export function PluginsDialog({ pluginsCount, entitlement, onManagePlan, onClose }: Props) {
  return (
    <Dialog
      title="Plugins"
      onClose={onClose}
      size="sm"
      footer={
        <button type="button" className="btn btn--ghost" onClick={onClose}>
          Done
        </button>
      }
    >
      <div className="plugins">
        <span className="plugins__icon" aria-hidden="true">
          <Icon name="plug" size={22} />
        </span>
        <p className="plugins__title">
          {pluginsCount === 0 ? 'No plugins installed yet.' : `${pluginsCount} plugins installed.`}
        </p>
        <p className="plugins__text">
          Plugins add tools and integrations to a bot. Plugins, integrations and routines are part of the automation
          service.
        </p>
        {entitlement.features.integrations ? null : (
          <div className="locked-card">
            <Icon name="lock" size={16} />
            <p>Integrations need a paid plan.</p>
            <button type="button" className="btn btn--ghost btn--sm" onClick={onManagePlan}>
              Manage plan
              <Icon name="external" size={13} />
            </button>
          </div>
        )}
      </div>
    </Dialog>
  )
}
