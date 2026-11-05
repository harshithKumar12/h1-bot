import { PageShell } from '../components/PageShell'
import { AuthForm } from '../components/AuthForm'
import { hrefFor, navigate } from '../router'
import { setSession } from '../session'

/** W5: sign-in. Same control-plane login endpoint the desktop app uses. */
export function SignInPage() {
  return (
    <PageShell>
      <div className="auth">
        <div className="auth__aside">
          <h1 className="auth__aside-title">Sign in.</h1>
          <p className="auth__aside-text">
            Your account holds the plan, the trial dates and the list of computers you have
            authorized. Tasks and history stay in the desktop app on each computer.
          </p>
          <ul className="auth__list">
            <li>Manage the plan and download links.</li>
            <li>Authorize or remove a computer.</li>
            <li>Your model key is never part of this account.</li>
          </ul>
        </div>

        <div className="auth__panel glass glass--text">
          <h2 className="auth__title">Sign in to H1Bot</h2>
          <AuthForm
            mode="signin"
            onSuccess={(session) => {
              setSession(session)
              navigate(hrefFor('account'))
            }}
          />
          <p className="form__footer" style={{ marginTop: '18px' }}>
            New here? <a href={hrefFor('signup')}>Start the free trial</a>
          </p>
        </div>
      </div>
    </PageShell>
  )
}
