import { PageShell } from '../components/PageShell'
import { ArrowUpRight, CheckIcon } from '../components/icons'
import { hrefFor } from '../router'

const STEPS = [
  {
    title: 'Run the installer',
    text: 'Open the .exe on Windows or the .dmg on macOS and follow the installer. The app installs for your user account.',
  },
  {
    title: 'Open H1Bot',
    text: 'The app opens on the sign-in screen. Your browser opens too, so the account and the desktop app can be connected.',
  },
  {
    title: 'Authorize this computer',
    text: 'Sign in to this website if you are not already, then approve the pairing request. The app switches to its workspace when it succeeds.',
  },
  {
    title: 'Add your model key',
    text: 'Paste your provider key into the app once. It is written to the operating system credential store and never sent to this website.',
  },
  {
    title: 'Create your first bot',
    text: 'Give it a workspace and a goal. The bot plans the task, then works through it step by step on your computer.',
  },
]

/**
 * W4: the post-download page. It picks up exactly where the installer leaves the
 * user, and links straight to the device authorization step.
 */
export function DownloadedPage() {
  return (
    <PageShell>
      <div className="page__head">
        <h1 className="page__title">You have the app. Here is the short version of what happens next.</h1>
        <p className="page__lede">
          Nothing runs until you finish these steps. The download is just the app: the website does
          not create a bot, run a task, or hold your model key at any point.
        </p>
        <div className="page__actions">
          <a className="button button--primary" href={hrefFor('device')}>
            Authorize this computer
            <ArrowUpRight size={18} />
          </a>
          <a className="button button--ghost" href={hrefFor('download')}>
            Download again
          </a>
        </div>
      </div>

      <ol className="steps" style={{ maxWidth: '720px' }}>
        {STEPS.map((step, index) => (
          <li className="step" key={step.title}>
            <span className="step__marker tabular" aria-hidden="true">
              {index + 1}
            </span>
            <div>
              <h2 className="row-card__title">{step.title}</h2>
              <p className="row-card__text">{step.text}</p>
            </div>
          </li>
        ))}
      </ol>

      <section className="panel glass glass--text" style={{ marginTop: '28px' }}>
        <h2 className="panel__title">If the app did not open a browser</h2>
        <p className="panel__text">
          Open <strong>{'#/device'}</strong> on this site and enter the code the app shows. The
          pairing code is single-use and ties this computer to your account.
        </p>
        <p className="panel__text">
          A computer can be removed from your account at any time. Removing it does not delete the
          bots that already ran on it; those live in the app's local storage.
        </p>
        <div className="inline-actions" style={{ marginTop: '18px' }}>
          <a className="button button--ghost" href={hrefFor('device')}>
            Enter a pairing code
          </a>
          <a className="button button--quiet" href={hrefFor('account')}>
            Manage computers
            <CheckIcon size={16} />
          </a>
        </div>
      </section>

      <p className="plan-note">
        Keep the computer on while a task runs. H1Bot saves state at every step so a restart can
        resume, but it cannot work while the machine is off.
      </p>
    </PageShell>
  )
}
