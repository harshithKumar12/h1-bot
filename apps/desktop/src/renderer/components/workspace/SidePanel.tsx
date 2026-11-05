import type { Entitlement, Task } from '@h1bot/contracts'
import {
  PERMISSION_LABELS,
  modelLabel,
  type BotRecord,
  type LiveStep,
  type RoutineRecord,
} from '../../data/types'
import { formatTime } from '../../lib/format'
import { Icon } from '../ui/Icon'
import { Avatar } from '../ui/Avatar'
import { StatusPill } from '../ui/StatusPill'

export interface Props {
  readonly bot: BotRecord | null
  readonly task: Task | null
  readonly liveSteps: readonly LiveStep[]
  readonly routines: readonly RoutineRecord[]
  readonly entitlement: Entitlement
  readonly onToggleRoutine: (routineId: string) => void
  readonly onManagePlan: () => void
}

function RoutineRow({ routine, onToggle }: { routine: RoutineRecord; onToggle: () => void }) {
  const scheduled = routine.state === 'scheduled'
  return (
    <li className="routine">
      <span className={`routine__icon${scheduled ? '' : ' routine__icon--paused'}`} aria-hidden="true">
        <Icon name={scheduled ? 'calendar' : 'pause'} size={15} />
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
        <Icon name={scheduled ? 'pause' : 'play'} size={15} />
      </button>
    </li>
  )
}

export function SidePanel({
  bot,
  task,
  liveSteps,
  routines,
  entitlement,
  onToggleRoutine,
  onManagePlan,
}: Props) {
  const done = liveSteps.filter((step) => step.done).length
  const active = task !== null && task.state !== 'done' && task.state !== 'cancelled'
  const scheduled = routines.filter((routine) => routine.state === 'scheduled')
  const paused = routines.filter((routine) => routine.state === 'paused')

  return (
    <aside className="pane side" aria-label="Live view and routines" tabIndex={-1} data-region="side">
      <div className="side__scroll">
        {bot === null ? (
          <p className="side__empty">Select a bot to see its live view and routines.</p>
        ) : (
          <>
            <section className="side__section" aria-labelledby="side-bot">
              <div className="side__bot">
                <Avatar name={bot.name} initials={bot.initials} tint={bot.tint} />
                <div>
                  <h2 id="side-bot" className="side__bot-name">
                    {bot.name}
                  </h2>
                  <StatusPill status={task?.state ?? bot.status} />
                </div>
              </div>
              <dl className="facts">
                <div>
                  <dt>Model</dt>
                  <dd>{modelLabel(bot.model)}</dd>
                </div>
                <div>
                  <dt>Permission</dt>
                  <dd>{PERMISSION_LABELS[bot.permissionLevel]}</dd>
                </div>
                <div>
                  <dt>Workspace</dt>
                  <dd className="mono" title={bot.workspaceDir}>
                    {bot.workspaceDir}
                  </dd>
                </div>
              </dl>
            </section>

            <section className="side__section" aria-labelledby="live-title">
              <header className="section-head">
                <h3 id="live-title">{active ? 'Live view' : 'Last task'}</h3>
                {task === null ? null : <StatusPill status={task.state} />}
              </header>

              {task === null ? (
                <p className="side__empty">No task is running for this bot. Start one from the composer.</p>
              ) : (
                <>
                  <p className="side__goal">{task.goal}</p>
                  <div className="progress-row">
                    <span>
                      {done} of {liveSteps.length} steps
                    </span>
                    <progress value={done} max={Math.max(liveSteps.length, 1)} aria-label="Task progress" />
                  </div>
                  <ol className="todo">
                    {liveSteps.map((step) => (
                      <li key={step.id} className={`todo__item${step.done ? ' todo__item--done' : ''}`}>
                        <span className="todo__marker" aria-hidden="true">
                          {step.done ? <Icon name="check" size={12} /> : null}
                        </span>
                        <span>{step.label}</span>
                        <span className="visually-hidden">{step.done ? 'done' : 'not done yet'}</span>
                      </li>
                    ))}
                  </ol>
                  <dl className="facts facts--tight">
                    <div>
                      <dt>Attempt</dt>
                      <dd>
                        {task.attempts} of {task.maxAttempts}
                      </dd>
                    </div>
                    <div>
                      <dt>Last saved</dt>
                      <dd>{task.lastCheckpointId === undefined ? 'No checkpoint yet' : formatTime(task.updatedAt)}</dd>
                    </div>
                  </dl>
                </>
              )}
            </section>

            <section className="side__section" aria-labelledby="routines-title">
              <header className="section-head">
                <h3 id="routines-title">Routines</h3>
                <span className="section-head__meta">
                  {scheduled.length} scheduled · {paused.length} paused
                </span>
              </header>

              {!entitlement.features.automation ? (
                <div className="locked-card">
                  <Icon name="lock" size={18} />
                  <p>Routines need a paid plan. Saved routines stay here until you upgrade.</p>
                  <button type="button" className="btn btn--ghost btn--sm" onClick={onManagePlan}>
                    Manage plan
                    <Icon name="external" size={13} />
                  </button>
                </div>
              ) : routines.length === 0 ? (
                <p className="side__empty">No routines for this bot yet.</p>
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
              )}
            </section>
          </>
        )}
      </div>
    </aside>
  )
}
