import type { Entitlement } from '@h1bot/contracts'
import type { BotRecord, RoutineRecord, ToolRow } from '../../data/types'
import { Icon, type IconName } from '../ui/Icon'

export type PanelTab = 'automation' | 'browser' | 'review' | 'terminal'

export const PANEL_TABS: readonly { readonly id: PanelTab; readonly label: string; readonly icon: IconName }[] = [
  { id: 'automation', label: 'Automation', icon: 'calendar' },
  { id: 'browser', label: 'Browser', icon: 'monitor' },
  { id: 'review', label: 'Review', icon: 'list-check' },
  { id: 'terminal', label: 'Terminal', icon: 'command' },
]

export interface Props {
  readonly bot: BotRecord | null
  readonly tools: readonly ToolRow[]
  readonly routines: readonly RoutineRecord[]
  readonly entitlement: Entitlement
  readonly tab: PanelTab
  readonly activityDot: boolean
  readonly onTabChange: (tab: PanelTab) => void
  readonly onToggleRoutine: (routineId: string) => void
  readonly onManagePlan: () => void
  readonly onCreateRoutine: () => void
  readonly onClose: () => void
}

function Empty({ title, text }: { title: string; text: string }) {
  return (
    <div className="pane-empty">
      <p className="pane-empty__title">{title}</p>
      <p className="pane-empty__text">{text}</p>
    </div>
  )
}

function RoutineCard({ routine, onToggle }: { routine: RoutineRecord; onToggle: () => void }) {
  const scheduled = routine.state === 'scheduled'
  return (
    <li className="routine-card">
      <div className="routine-card__top">
        <span className="routine-card__icon" aria-hidden="true">
          <Icon name="calendar" size={15} />
        </span>
        <span className="routine-card__name">{routine.name}</span>
        <span className={`chip chip--sm${scheduled ? ' chip--live' : ''}`}>{scheduled ? 'Scheduled' : 'Paused'}</span>
      </div>
      <p className="routine-card__schedule">{routine.cadence}</p>
      <div className="routine-card__foot">
        <span className="routine-card__next">{routine.nextRun}</span>
        <button
          type="button"
          className="btn btn--glass btn--sm"
          aria-label={`${scheduled ? 'Pause' : 'Resume'} ${routine.name}`}
          onClick={onToggle}
        >
          <Icon name={scheduled ? 'pause' : 'play'} size={13} />
          {scheduled ? 'Pause' : 'Resume'}
        </button>
      </div>
    </li>
  )
}

/**
 * Work panel (design-desktop §6). Four tabs, closed by default at the
 * Workspace level. Every tab shows only what the runtime reports; a missing
 * route is an honest empty state, never invented content.
 */
export function SidePanel({
  bot,
  tools,
  routines,
  entitlement,
  tab,
  activityDot,
  onTabChange,
  onToggleRoutine,
  onManagePlan,
  onCreateRoutine,
  onClose,
}: Props) {
  const scheduled = routines.filter((routine) => routine.state === 'scheduled')
  const paused = routines.filter((routine) => routine.state === 'paused')

  const move = (delta: number): void => {
    const index = PANEL_TABS.findIndex((entry) => entry.id === tab)
    const next = PANEL_TABS[(index + delta + PANEL_TABS.length) % PANEL_TABS.length]
    if (next !== undefined) onTabChange(next.id)
  }

  return (
    <aside className="pane panel" aria-label="Work panel" tabIndex={-1} data-region="panel">
      <div className="panel__head">
        <span className="panel__heading">Work</span>
        {bot === null ? null : <span className="panel__bot">{bot.name}</span>}
        <button type="button" className="icon-btn icon-btn--tiny" aria-label="Close work panel" onClick={onClose}>
          <Icon name="close" size={15} />
        </button>
      </div>

      <div
        className="navpill"
        role="tablist"
        aria-label="Work panel"
        onKeyDown={(event) => {
          if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return
          event.preventDefault()
          move(event.key === 'ArrowRight' ? 1 : -1)
        }}
      >
        {PANEL_TABS.map((entry) => (
          <button
            key={entry.id}
            type="button"
            role="tab"
            id={`panel-tab-${entry.id}`}
            aria-selected={tab === entry.id}
            aria-controls={`panel-body-${entry.id}`}
            tabIndex={tab === entry.id ? 0 : -1}
            className={`navpill__item${tab === entry.id ? ' navpill__item--active' : ''}`}
            onClick={() => onTabChange(entry.id)}
          >
            <Icon name={entry.icon} size={14} />
            <span>{entry.label}</span>
            {tab === entry.id && activityDot ? (
              // Decorative: the tab's name must stay exactly its label.
              <span className="dot dot--running navpill__dot" aria-hidden="true" />
            ) : null}
          </button>
        ))}
      </div>

      <div className="panel__body" role="tabpanel" id={`panel-body-${tab}`} aria-labelledby={`panel-tab-${tab}`}>
        {bot === null ? (
          <Empty title="No bot selected" text="Select a bot to see its automation, browser, review and terminal." />
        ) : null}

        {bot !== null && tab === 'automation' ? (
          !entitlement.features.automation ? (
            <div className="locked-card">
              <Icon name="lock" size={16} />
              <p>Automation needs a paid plan. Routines, triggers and connected servers stay here until you upgrade.</p>
              <button type="button" className="btn btn--glass btn--sm" onClick={onManagePlan}>
                Manage plan
                <Icon name="external" size={13} />
              </button>
            </div>
          ) : (
            <>
              <section className="panel__section" aria-labelledby="automation-routines">
                <h3 id="automation-routines" className="panel__subhead">
                  Routines
                </h3>
                {routines.length === 0 ? (
                  <div className="pane-empty">
                    <p className="pane-empty__title">No routines yet</p>
                    <p className="pane-empty__text">
                      Routines run a goal on a schedule. None are set up for this bot.
                    </p>
                    <button type="button" className="btn btn--primary btn--sm" onClick={onCreateRoutine}>
                      <Icon name="plus" size={13} />
                      Create routine
                    </button>
                  </div>
                ) : (
                  <>
                    {scheduled.length === 0 ? null : (
                      <>
                        <h4 className="panel__label">Scheduled</h4>
                        <ul className="routines">
                          {scheduled.map((routine) => (
                            <RoutineCard
                              key={routine.id}
                              routine={routine}
                              onToggle={() => onToggleRoutine(routine.id)}
                            />
                          ))}
                        </ul>
                      </>
                    )}
                    {paused.length === 0 ? null : (
                      <>
                        <h4 className="panel__label">Paused</h4>
                        <ul className="routines">
                          {paused.map((routine) => (
                            <RoutineCard
                              key={routine.id}
                              routine={routine}
                              onToggle={() => onToggleRoutine(routine.id)}
                            />
                          ))}
                        </ul>
                      </>
                    )}
                  </>
                )}
              </section>

              <section className="panel__section" aria-labelledby="automation-triggers">
                <h3 id="automation-triggers" className="panel__subhead">
                  Triggers
                </h3>
                <Empty title="No triggers yet" text="The local runtime does not report triggers yet." />
              </section>

              <section className="panel__section" aria-labelledby="automation-workflows">
                <h3 id="automation-workflows" className="panel__subhead">
                  Workflows
                </h3>
                <Empty title="No workflows yet" text="The local runtime does not report workflows yet." />
              </section>

              <section className="panel__section" aria-labelledby="automation-integrations">
                <h3 id="automation-integrations" className="panel__subhead">
                  Integrations
                </h3>
                <Empty
                  title="No connected integrations"
                  text="Connected servers appear here once the runtime exposes them."
                />
              </section>
            </>
          )
        ) : null}

        {bot !== null && tab === 'browser' ? (
          <Empty
            title="No browser session yet"
            text="When a task opens a page, the live session appears here. Nothing is recorded until then."
          />
        ) : null}

        {bot !== null && tab === 'review' ? (
          <Empty
            title="No changes to review"
            text="Files the bot changes and their checkpoints appear here. The local runtime does not report diffs yet."
          />
        ) : null}

        {bot !== null && tab === 'terminal' ? (
          tools.length === 0 ? (
            <Empty
              title="No commands yet"
              text="Commands appear here as the task runs: the command, its result and how long it took."
            />
          ) : (
            <div className="terminal">
              {tools.map((tool) => (
                <div key={tool.id} className="terminal__row">
                  <div className="terminal__head">
                    <span className="terminal__name">{tool.name}</span>
                    <span className="terminal__meta">
                      {tool.summary}
                      {tool.durationMs === undefined ? '' : ` · ${(tool.durationMs / 1000).toFixed(1)}s`}
                    </span>
                  </div>
                  {tool.detail.trim() === '' ? null : (
                    <pre className="code">
                      <code>{tool.detail}</code>
                    </pre>
                  )}
                </div>
              ))}
            </div>
          )
        ) : null}
      </div>
    </aside>
  )
}
