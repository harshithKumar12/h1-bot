import { PageShell } from '../components/PageShell'
import { ArrowUpRight } from '../components/icons'
import { hrefFor } from '../router'

const SECTIONS = [
  { id: 'quick-start', title: 'Quick start' },
  { id: 'requirements', title: 'What you need' },
  { id: 'model-key', title: 'Your model key' },
  { id: 'approvals', title: 'Approvals' },
  { id: 'recovery', title: 'Recovery and history' },
  { id: 'troubleshooting', title: 'Troubleshooting' },
] as const

/**
 * W2: the docs page. Short, honest setup notes for the parts of the product that
 * exist today; it does not document features from the "after MVP" list.
 */
export function DocsPage() {
  return (
    <PageShell>
      <div className="page__head">
        <h1 className="page__title">Docs</h1>
        <p className="page__lede">
          Everything needed to get from an account to a running bot, plus how approvals and
          recovery behave when a task does not go to plan.
        </p>
      </div>

      <div className="docs">
        <nav className="docs__toc" aria-label="On this page">
          {SECTIONS.map((section) => (
            <a
              href={`#/docs`}
              key={section.id}
              onClick={(event) => {
                event.preventDefault()
                document.getElementById(section.id)?.scrollIntoView({ block: 'start' })
              }}
            >
              {section.title}
            </a>
          ))}
        </nav>

        <div className="docs__body">
          <section className="docs__section glass glass--text panel" id="quick-start">
            <h2>Quick start</h2>
            <ol className="docs__steps">
              <li>Create an account. The 10-day trial starts at sign-up; no card is needed.</li>
              <li>Download the installer for your computer.</li>
              <li>Open the app and continue in your browser when it asks.</li>
              <li>Authorize the computer, then add your own model API key in the app.</li>
              <li>Create a bot, give it a workspace, and describe the task.</li>
            </ol>
            <div className="inline-actions" style={{ marginTop: '16px' }}>
              <a className="button button--primary" href={hrefFor('signup')}>
                Start free trial
                <ArrowUpRight size={18} />
              </a>
            </div>
          </section>

          <section className="docs__section panel glass glass--text" id="requirements">
            <h2>What you need</h2>
            <p>
              A Windows or macOS computer that stays on while a task runs, and an API key from a
              supported model provider. H1Bot does not host a machine for you and does not include
              model usage in a plan; your provider bills that directly.
            </p>
            <p>
              The app stores bots, tasks, steps, checkpoints and events in a local database on your
              computer. The account server only knows about accounts, computers, plans and download
              links.
            </p>
          </section>

          <section className="docs__section panel glass glass--text" id="model-key">
            <h2>Your model key</h2>
            <p>
              Enter the key inside the desktop app. It is masked as you type, written to the
              operating system credential store (Windows Credential Manager or the macOS Keychain),
              and read back only when the agent needs to call the provider.
            </p>
            <p className="docs__callout">
              The website never asks for a model key and never receives one. If a page here ever
              asks for it, close the tab — it is not H1Bot.
            </p>
          </section>

          <section className="docs__section panel glass glass--text" id="approvals">
            <h2>Approvals</h2>
            <p>
              A step that changes state, or reaches outside the workspace you chose, pauses the run
              and waits. The request shows the exact operation rather than a summary, so you know
              what you are approving.
            </p>
            <p>
              Rejecting a step stops it; the task continues with the rest of the todo list where it
              can. A task never runs a consequential action it was not approved for.
            </p>
          </section>

          <section className="docs__section panel glass glass--text" id="recovery">
            <h2>Recovery and history</h2>
            <p>
              Task state is checkpointed as each step completes. If the app closes or the computer
              restarts, the next run reloads the last checkpoint and continues from there.
            </p>
            <p>
              The history lists every step with the operation it ran and what it touched. If a
              change was wrong, revert to the point before it. When a trial or paid plan ends, the
              account falls back to Free: the earliest bots within the allowance stay usable, later
              bots become read-only, new bots cannot be added, and the history stays readable.
            </p>
          </section>

          <section className="docs__section panel glass glass--text" id="troubleshooting">
            <h2>Troubleshooting</h2>
            <p>
              <strong>The app did not open a browser.</strong> Open the device page on this site and
              enter the code the app shows.
            </p>
            <p>
              <strong>The computer is not pairing.</strong> Check that you are signed in to this
              site in the same browser, and that the account has not reached its computer limit.
              Remove an old computer from the account page and try again.
            </p>
            <p>
              <strong>A task stopped after a restart.</strong> Open the task and read the last step.
              If it was waiting for approval, approve or reject it; otherwise resume from the last
              checkpoint.
            </p>
            <p className="docs__callout">
              The website cannot start, stop or fix a task. Those controls live in the desktop app,
              which is the only place a task runs.
            </p>
          </section>
        </div>
      </div>
    </PageShell>
  )
}
