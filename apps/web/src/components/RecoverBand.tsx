import './RecoverBand.css'

interface TimelineEntry {
  readonly label: string
  readonly detail: string
  readonly state: 'done' | 'interrupt' | 'active'
}

const TIMELINE: readonly TimelineEntry[] = [
  { label: 'Started', detail: 'Task opens with a todo list', state: 'done' },
  { label: 'Computer restarted', detail: 'The run stopped where it was', state: 'interrupt' },
  { label: 'Resumed from last checkpoint', detail: 'Saved state reloaded', state: 'done' },
  { label: 'Completed', detail: 'Steps logged in order', state: 'active' },
]

/**
 * One wide glass band, split layout (design.md §7.2). Left: what saved state buys
 * you. Right: a small timeline. The honesty line about the computer having to be
 * on is part of the section, not a footnote.
 */
export function RecoverBand() {
  return (
    <section className="section recover" aria-labelledby="recover-title">
      <div className="recover__band glass glass--text">
        <div className="recover__copy">
          <h2 className="section__title" id="recover-title">
            Built to recover
          </h2>
          <p className="recover__text">
            Task state is saved at every step, not just at the start. Close the laptop, restart the
            app, lose the process: the next run reloads the last checkpoint and continues the todo
            list instead of starting over.
          </p>
          <p className="recover__text">
            Checkpoints are also how a bad change is undone. Every step is logged with what it
            touched, so you can revert to the point before it.
          </p>
          <p className="recover__honest">
            Your computer has to be on for work to continue. H1Bot does not rent a machine to keep
            running for you.
          </p>
        </div>

        <div className="recover__timeline">
          <p className="recover__timeline-label">One task, one restart</p>
          <ol className="timeline">
            {TIMELINE.map((entry) => (
              <li className={`timeline__item timeline__item--${entry.state}`} key={entry.label}>
                <span className="timeline__marker" aria-hidden="true" />
                <div className="timeline__body">
                  <h3 className="timeline__label">{entry.label}</h3>
                  <p className="timeline__detail">{entry.detail}</p>
                </div>
              </li>
            ))}
          </ol>
        </div>
      </div>
    </section>
  )
}
