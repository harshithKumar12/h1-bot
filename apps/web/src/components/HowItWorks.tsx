import './HowItWorks.css'

interface Step {
  readonly title: string
  readonly detail: string
}

const STEPS: readonly Step[] = [
  {
    title: 'Describe a goal',
    detail: 'Say what done looks like. H1Bot turns it into a task with a todo list.',
  },
  {
    title: 'Agent works on your computer',
    detail: 'It reads and writes in the workspace you chose, using your own model key.',
  },
  {
    title: 'Risky steps wait for you',
    detail: 'Anything consequential pauses for approval before it runs.',
  },
  {
    title: 'Restart and it resumes',
    detail: 'Task state is saved as it goes, so it picks up from the last checkpoint.',
  },
]

/**
 * A real sequence, so the numbers are allowed (design.md §7.1). Four steps joined
 * by a thin line; no icons in circles, no identical card grid.
 */
export function HowItWorks() {
  return (
    <section className="section how" aria-labelledby="how-title">
      <div className="section__head">
        <h2 className="section__title" id="how-title">
          How it works
        </h2>
        <p className="section__lede">
          A task is a loop you stay in control of. Approvals are part of the run, not an
          interruption bolted on.
        </p>
      </div>

      <ol className="how__flow">
        {STEPS.map((step, index) => (
          <li className="how__step" key={step.title}>
            <span className="how__number tabular" aria-hidden="true">
              {index + 1}
            </span>
            <div className="how__pill glass glass--text">
              <h3 className="how__step-title">{step.title}</h3>
              <p className="how__step-detail">{step.detail}</p>
            </div>
          </li>
        ))}
      </ol>
    </section>
  )
}
