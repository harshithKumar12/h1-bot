import { PageShell } from '../components/PageShell'
import { ArrowUpRight, ComputerIcon, HistoryIcon, KeyIcon, RestartIcon, ShieldIcon } from '../components/icons'
import { hrefFor } from '../router'

const FEATURES = [
  {
    Icon: ComputerIcon,
    title: 'Runs on your computer',
    text: 'Bots work inside a workspace you pick. Files stay on your disk, and nothing is uploaded to a hosted machine you do not control.',
  },
  {
    Icon: KeyIcon,
    title: 'Your own model key',
    text: 'You connect your model provider once. The key is written to the operating system credential store and used by the agent on this computer. It is never sent to the H1Bot account server or written to a log.',
  },
  {
    Icon: RestartIcon,
    title: 'Survives restarts',
    text: 'Task state is checkpointed as it goes. Close the app, restart the machine, or lose the process — the next run reloads the last checkpoint and continues the todo list.',
  },
  {
    Icon: ShieldIcon,
    title: 'Asks before risky steps',
    text: 'Every tool call passes a permission check. Anything consequential waits for your approval, and the request shows the exact operation rather than a summary.',
  },
  {
    Icon: HistoryIcon,
    title: 'Clear history',
    text: 'Each step is logged with what it touched, in order. You can read back what happened without reconstructing it from chat messages.',
  },
] as const

/**
 * W2: the product page. It expands the five promises from the hero strip and is
 * explicit about the line between the website and the desktop app.
 */
export function ProductPage() {
  return (
    <PageShell active="product">
      <div className="page__head">
        <h1 className="page__title">Agents that keep a task, not just a conversation.</h1>
        <p className="page__lede">
          H1Bot is a desktop app for work that takes longer than one reply. It plans the task,
          works step by step on your computer, pauses when a step needs you, and keeps enough state
          to carry on after a restart.
        </p>
        <div className="page__actions">
          <a className="button button--primary" href={hrefFor('signup')}>
            Start free trial
            <ArrowUpRight size={18} />
          </a>
          <a className="button button--ghost" href={hrefFor('how-it-works')}>
            See how it works
          </a>
        </div>
      </div>

      <div className="rows">
        {FEATURES.map((feature) => (
          <article className="row-card glass glass--text" key={feature.title}>
            <span className="row-card__icon" aria-hidden="true">
              <feature.Icon size={22} />
            </span>
            <div>
              <h2 className="row-card__title">{feature.title}</h2>
              <p className="row-card__text">{feature.text}</p>
            </div>
          </article>
        ))}
      </div>

      <section className="section">
        <div className="panel glass glass--text">
          <h2 className="panel__title">What this website does</h2>
          <p className="panel__text">
            The website is where you create an account, start the trial, choose a plan, download
            the installer and authorize a computer. That is all it does.
          </p>
          <p className="panel__text">
            Bots and tasks run in the desktop app on your machine, never on this site. The site has
            no button that starts an agent and no connection to a runtime.
          </p>
        </div>
      </section>
    </PageShell>
  )
}
