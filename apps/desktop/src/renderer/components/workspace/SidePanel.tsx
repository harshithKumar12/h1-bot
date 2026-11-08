import { useState } from 'react'
import type { Entitlement, Task } from '@h1bot/contracts'
import type { BotRecord, RoutineRecord, ToolRow } from '../../data/types'
import { Icon, type IconName } from '../ui/Icon'
import { StatusPill } from '../ui/StatusPill'

export interface Props {
  readonly bot: BotRecord | null
  readonly task: Task | null
  readonly tools: readonly ToolRow[]
  readonly routines: readonly RoutineRecord[]
  readonly entitlement: Entitlement
  readonly onToggleRoutine: (routineId: string) => void
  readonly onManagePlan: () => void
}

type TabId = 'browser' | 'terminal' | 'files' | 'integrations' | 'routines'

const TABS: readonly { readonly id: TabId; readonly label: string; readonly icon: IconName }[] = [
  { id: 'browser', label: 'Browser', icon: 'monitor' },
  { id: 'terminal', label: 'Terminal', icon: 'command' },
  { id: 'files', label: 'Files', icon: 'folder' },
  { id: 'integrations', label: 'Integrations', icon: 'plug' },
  { id: 'routines', label: 'Routines', icon: 'calendar' },
]

function Empty({ title, text }: { title: string; text: string }) {
  return (
    <div className="tool-empty">
      <p className="tool-empty__title">{title}</p>
      <p className="tool-empty__text">{text}</p>
    </div>
  )
}

function RoutineRow({ routine, onToggle }: { routine: RoutineRecord; onToggle: () => void }) {
  const scheduled = routine.state === 'scheduled'
  return (
    <li className="routine">
      <span className={`routine__icon${scheduled ? '' : ' routine__icon--paused'}`} aria-hidden="true">
        <Icon name={scheduled ? 'calendar' : 'pause'} size={14} />
      </span>
      <span className="routine__text">
        <span className="routine__name">{routine.name}</span>
        <span className="routine__meta">
          {routine.cadence} · {routine.nextRun}
        </span>
      </span>
      <button
        type="button"
        className="icon-btn icon-btn--tiny"
        aria-label={`${scheduled ? 'Pause' : 'Resume'} ${routine.name}`}
        onClick={onToggle}
      >
        <Icon name={scheduled ? 'pause' : 'play'} size={14} />
      </button>
    </li>
  )
}

/**
 * Right pane: the bot's environment, not a second dashboard. Every tab shows
 * only what the runtime actually reports; a tab with no data source says so
 * instead of inventing a preview.
 */
export function SidePanel({ bot, task, tools, routines, entitlement, onToggleRoutine, onManagePlan }: Props) {
  const [tab, setTab] = useState<TabId>('browser')
  const scheduled = routines.filter((routine) => routine.state === 'scheduled')
  const paused = routines.filter((routine) => routine.state === 'paused')

  if (bot === null) {
    return (
      <aside className="pane tool-pane" aria-label="Bot tools" tabIndex={-1} data-region="side">
        <div className="tab-panel">
          <Empty title="No bot selected" text="Select a bot to see its browser, terminal, files and routines." />
        </div>
      </aside>
    )
  }

  const move = (delta: number): void => {
    const index = TABS.findIndex((entry) => entry.id === tab)
    const next = TABS[(index + delta + TABS.length) % TABS.length]
    if (next !== undefined) setTab(next.id)
  }

  return (
    <aside className="pane tool-pane" aria-label="Bot tools" tabIndex={-1} data-region="side">
      <div className="tool-pane__head">
        <div className="tool-pane__titles">
          <span className="tool-pane__name">{bot.name}</span>
          <span className="tool-pane__meta">Run environment</span>
        </div>
        <span className="tool-pane__spacer" />
        <StatusPill status={task?.state ?? bot.status} />
      </div>

      <div
        className="tabs"
        role="tablist"
        aria-label="Bot tools"
        onKeyDown={(event) => {
          if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return
          event.preventDefault()
          move(event.key === 'ArrowRight' ? 1 : -1)
        }}
      >
        {TABS.map((entry) => (
          <button
            key={entry.id}
            type="button"
            role="tab"
            id={`tab-${entry.id}`}
            aria-selected={tab === entry.id}
            aria-controls={`panel-${entry.id}`}
            tabIndex={tab === entry.id ? 0 : -1}
            className={`tab${tab === entry.id ? ' tab--active' : ''}`}
            onClick={() => setTab(entry.id)}
          >
            {entry.label}
          </button>
        ))}
      </div>

      <div className="tab-panel" role="tabpanel" id={`panel-${tab}`} aria-labelledby={`tab-${tab}`}>
        {tab === 'browser' ? (
          <Empty
            title="No browser session yet"
            text="When a task opens a page, the live session appears here. Nothing is recorded until then."
          />
        ) : null}

        {tab === 'terminal' ? (
          tools.length === 0 ? (
            <Empty
              title="No terminal output yet."
              text="Tool output appears here as the task runs: the command, its result and how long it took."
            />
          ) : (
            <div className="terminal">
              {tools.map((tool) => (
                <div key={tool.id} className="terminal__row">
                  <span className="terminal__name">{tool.name}</span>
                  <span className="terminal__summary">
                    {tool.summary}
                    {tool.durationMs === undefined ? '' : ` · ${(tool.durationMs / 1000).toFixed(1)}s`}
                  </span>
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

        {tab === 'files' ? (
          <div className="tool-empty">
            <p className="tool-empty__title">Workspace files are not available yet</p>
            <p className="tool-empty__text">
              The local runtime does not report workspace files yet, so this tab stays empty rather than guessing.
            </p>
            <p className="tool-empty__text">
              Workspace: <span className="mono">{bot.workspaceDir}</span>
            </p>
          </div>
        ) : null}

        {tab === 'integrations' ? (
          !entitlement.features.integrations ? (
            <div className="locked-card">
              <Icon name="lock" size={16} />
              <p>Integrations need a paid plan. Connected servers stay here until you upgrade.</p>
              <button type="button" className="btn btn--ghost btn--sm" onClick={onManagePlan}>
                Manage plan
                <Icon name="external" size={13} />
              </button>
            </div>
          ) : (
            <div className="tool-empty">
              <p className="tool-empty__title">No integrations configured</p>
              <p className="tool-empty__text">
                The local runtime does not report connected servers yet, so this tab stays empty rather than guessing.
              </p>
            </div>
          )
        ) : null}

        {tab === 'routines' ? (
          !entitlement.features.automation ? (
            <div className="locked-card">
              <Icon name="lock" size={16} />
              <p>Routines need a paid plan. Saved routines stay here until you upgrade.</p>
              <button type="button" className="btn btn--ghost btn--sm" onClick={onManagePlan}>
                Manage plan
                <Icon name="external" size={13} />
              </button>
            </div>
          ) : routines.length === 0 ? (
            <Empty title="No routines for this bot yet." text="Routines run a goal on a schedule. None are set up for this bot." />
          ) : (
            <>
              {scheduled.length === 0 ? null : (
                <>
                  <h4 className="side__subhead">Scheduled</h4>
                  <ul className="routines">
                    {scheduled.map((routine) => (
                      <RoutineRow key={routine.id} routine={routine} onToggle={() => onToggleRoutine(routine.id)} />
                    ))}
                  </ul>
                </>
              )}
              {paused.length === 0 ? null : (
                <>
                  <h4 className="side__subhead">Paused</h4>
                  <ul className="routines">
                    {paused.map((routine) => (
                      <RoutineRow key={routine.id} routine={routine} onToggle={() => onToggleRoutine(routine.id)} />
                    ))}
                  </ul>
                </>
              )}
            </>
          )
        ) : null}
      </div>
    </aside>
  )
}
