import { PageShell } from '../components/PageShell'
import { ArrowUpRight } from '../components/icons'
import { hrefFor } from '../router'

const STEPS = [
  {
    title: 'Describe a goal',
    detail:
      'Say what you want finished and what done looks like. H1Bot turns it into a task and a todo list you can read before anything runs.',
  },
  {
    title: 'The agent works on your computer',
    detail:
      'It reads and writes files inside the workspace you chose, calls tools through the permission engine, and uses your own model key for every step.',
  },
  {
    title: 'Risky steps wait for you',
    detail:
      'A command that changes state, or touches something outside the workspace, pauses the run. You see the exact operation, then approve or reject it.',
  },
  {
    title: 'Restart and it resumes',
    detail:
      'State is checkpointed as the task moves. Start the app again and the run picks up from the last checkpoint rather than the beginning.',
  },
] as const

const TIMELINE = [
  { label: 'Started', detail: 'Todo list written, first step running' },
  { label: 'Computer restarted', detail: 'The run stops mid-step' },
  { label: 'Resumed from last checkpoint', detail: 'Saved state reloaded, todo list continues' },
  { label: 'Completed', detail: 'Every step logged, result in the workspace' },
] as const

/**
 * W2: the "How it works" page. The four steps are a real sequence, so the numbers
 * stay. Honesty rules from design.md §10 apply to every claim here.
 */
export function HowItWorksPage() {
  return (
    <PageShell active="how-it-works">
      <div className="page__head">
        <h1 className="page__title">One task, four moves, no lost state.</h1>
        <p className="page__lede">
          H1Bot keeps a task open for as long as it takes. You stay in the loop at the points that
          matter, and the run is durable enough to survive the app closing.
        </p>
      </div>

      <ol className="how__flow">
        {STEPS.map((step, index) => (
          <li className="how__step" key={step.title}>
            <span className="how__number tabular" aria-hidden="true">
              {index + 1}
            </span>
            <div className="how__pill glass glass--text">
              <h2 className="how__step-title">{step.title}</h2>
              <p className="how__step-detail">{step.detail}</p>
            </div>
          </li>
        ))}
      </ol>

      <div className="split" style={{ marginTop: 'clamp(32px, 5vw, 56px)' }}>
        <section className="panel glass glass--text">
          <h2 className="panel__title">What a restart looks like</h2>
          <p className="panel__text">
            The point of a checkpoint is that a long task is not fragile. If the machine restarts,
            H1Bot reloads the last saved state instead of asking you to describe the goal again.
          </p>
          <ol className="timeline" style={{ marginTop: '16px' }}>
            {TIMELINE.map((entry) => (
              <li className="timeline__item timeline__item--done" key={entry.label}>
                <span className="timeline__marker" aria-hidden="true" />
                <div className="timeline__body">
                  <h3 className="timeline__label">{entry.label}</h3>
                  <p className="timeline__detail">{entry.detail}</p>
                </div>
              </li>
            ))}
          </ol>
          <p className="panel__text" style={{ marginTop: '16px' }}>
            Your computer has to be on for work to continue. H1Bot does not rent a machine to keep
            running for you.
          </p>
        </section>

        <section className="panel glass glass--text">
          <h2 className="panel__title">When something goes wrong</h2>
          <p className="panel__text">
            Every step is logged with what it changed, so a bad edit can be reverted to the point
            before it. Failed steps are classified and retried with a cap; a task that cannot
            continue stops and says why instead of looping.
          </p>
          <p className="panel__text">
            If a step needs a decision you have not given yet, the task waits. It does not guess,
            and it does not run a consequential action without approval.
          </p>
          <div className="inline-actions" style={{ marginTop: '18px' }}>
            <a className="button button--primary" href={hrefFor('signup')}>
              Start free trial
              <ArrowUpRight size={18} />
            </a>
            <a className="button button--quiet" href={hrefFor('docs')}>
              Read the docs
            </a>
          </div>
        </section>
      </div>
    </PageShell>
  )
}
