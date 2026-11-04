import { PageShell } from '../components/PageShell'
import { AuthForm } from '../components/AuthForm'
import { CheckIcon } from '../components/icons'
import { hrefFor, navigate } from '../router'
import { setSession } from '../session'
import { TRIAL_DAYS } from '../content/plans'

const BENEFITS = [
  `The first ${TRIAL_DAYS} days are free, with no card.`,
  'Your account, trial and downloads live here.',
  'Bots, tasks and your model key stay on your computer.',
]

/**
 * W5: sign-up (and trial start). The account is created by the control-plane
 * signup endpoint, which starts the trial server-side.
 */
export function SignUpPage() {
  return (
    <PageShell>
      <div className="auth">
        <div className="auth__aside">
          <h1 className="auth__aside-title">Start the free trial.</h1>
          <p className="auth__aside-text">
            Create the account here, then download the app and authorize this computer. The trial
            starts at sign-up and the account page shows exactly how many days are left.
          </p>
          <ul className="auth__list">
            {BENEFITS.map((benefit) => (
              <li key={benefit}>
                <CheckIcon size={16} className="auth__list-icon" />
                <span>{benefit}</span>
              </li>
            ))}
          </ul>
        </div>

        <div className="auth__panel glass glass--text">
          <h2 className="auth__title">Create your account</h2>
          <AuthForm
            mode="signup"
            onSuccess={(session) => {
              setSession(session)
              navigate(hrefFor('account'))
            }}
          />
          <p className="form__footer" style={{ marginTop: '18px' }}>
            Already have an account? <a href={hrefFor('signin')}>Sign in</a>
          </p>
        </div>
      </div>
    </PageShell>
  )
}
