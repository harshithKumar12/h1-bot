import { useId, useState } from 'react'
import { MOCK_RUNBOOKS, type RunbookSource } from '../../data/runbook-catalog.mock'
import {
  DESKTOP_FEATURE_FLAGS,
  flagOverridesFromEnv,
  isFeatureEnabled,
} from '../../dev/feature-flags'
import { Icon } from '../ui/Icon'

export interface Props {
  /**
   * Test and design-review override. The sessions layout mounts the element
   * without props, so in the app the flag decides.
   */
  readonly enabled?: boolean
  readonly runbooks?: readonly RunbookSource[]
}

/**
 * Move focus into the bot's thread. The thread region already carries
 * `data-region="thread"` and `tabIndex={-1}` (design-desktop §5), so the link
 * needs no callback and the layout stays untouched.
 */
function openThread(): void {
  const thread = document.querySelector<HTMLElement>('[data-region="thread"]')
  if (thread === null) return
  if (typeof thread.scrollIntoView === 'function') thread.scrollIntoView({ block: 'nearest' })
  thread.focus({ preventScroll: true })
}

/**
 * RUNBOOK section in the sessions layout (DESIGN(2).md): a collapsible block
 * listing four runbooks, the selected runbook's goal prompt, its role-agent
 * chips, phase progress and a link into the bot's thread.
 *
 * Behind `runbook-catalog`; with the flag off it renders nothing, so the
 * sessions panel behaves exactly as before.
 */
export function RunbookSection({ enabled, runbooks = MOCK_RUNBOOKS }: Props) {
  const allowed =
    enabled ??
    isFeatureEnabled(DESKTOP_FEATURE_FLAGS.runbookCatalog, flagOverridesFromEnv())
  const [open, setOpen] = useState(true)
  const [selectedId, setSelectedId] = useState<string>(runbooks[0]?.id ?? '')
  const headingId = useId()
  const bodyId = useId()

  const selected = runbooks.find((runbook) => runbook.id === selectedId) ?? runbooks[0]

  if (!allowed || selected === undefined) return null

  const phaseCount = selected.phases.length

  return (
    <section className="runbooks" aria-labelledby={headingId} data-runbook-section="true">
      <button
        type="button"
        className="runbooks__toggle"
        aria-expanded={open}
        aria-controls={bodyId}
        onClick={() => setOpen((value) => !value)}
      >
        <Icon name="list-check" size={15} />
        <span className="runbooks__title" id={headingId}>
          Runbooks
        </span>
        <span className="runbooks__count">{runbooks.length}</span>
        <Icon name="chevron-down" size={14} className="runbooks__chevron" />
      </button>

      <div id={bodyId} className="runbooks__body" hidden={!open}>
        <ul className="runbooks__list" aria-label="Available runbooks">
          {runbooks.map((runbook) => (
            <li key={runbook.id}>
              <button
                type="button"
                className={`runbook${runbook.id === selected.id ? ' runbook--active' : ''}`}
                aria-pressed={runbook.id === selected.id}
                onClick={() => setSelectedId(runbook.id)}
              >
                <span className="runbook__title">{runbook.title}</span>
                <span className="runbook__meta">{runbook.phases.length} phases</span>
              </button>
            </li>
          ))}
        </ul>

        <div className="runbooks__detail">
          <p className="runbooks__label">Goal prompt</p>
          <p className="runbooks__goal">{selected.goal}</p>

          <p className="runbooks__label">Role agents</p>
          <ul className="runbooks__roles" aria-label="Role agents">
            {selected.roles.map((role) => (
              <li key={role} className="chip chip--sm">
                {role}
              </li>
            ))}
          </ul>

          <div className="runbooks__phase-head">
            <p className="runbooks__label">Phase progress</p>
            <span className="runbooks__phase-count">
              Phase 1 of {phaseCount}
            </span>
          </div>
          <div
            className="runbooks__progress"
            role="progressbar"
            aria-label="Phase progress"
            aria-valuemin={1}
            aria-valuemax={phaseCount}
            aria-valuenow={1}
            aria-valuetext={`Phase 1 of ${phaseCount}`}
          >
            {selected.phases.map((phase, index) => (
              <span
                key={phase.id}
                className={`runbooks__segment${index === 0 ? ' runbooks__segment--current' : ''}`}
                aria-hidden="true"
              />
            ))}
          </div>
          <ol className="runbooks__phases" aria-label="Phases">
            {selected.phases.map((phase, index) => (
              <li
                key={phase.id}
                className="runbooks__phase"
                aria-current={index === 0 ? 'step' : undefined}
              >
                <span className="runbooks__phase-dot" aria-hidden="true" />
                {phase.title}
              </li>
            ))}
          </ol>

          <button type="button" className="runbooks__thread-link" onClick={openThread}>
            Open the bot&apos;s thread
            <Icon name="arrow-right" size={13} />
          </button>
        </div>
      </div>
    </section>
  )
}
