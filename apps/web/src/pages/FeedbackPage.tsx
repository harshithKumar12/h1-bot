import { PageShell } from '../components/PageShell'
import { FeedbackForm } from '../components/FeedbackForm'
import { hrefFor } from '../router'

/**
 * W9 (S11): the feedback page. It needs no account and stores only what the
 * form shows: a category, the message, an optional email and the time.
 */
export function FeedbackPage() {
  return (
    <PageShell>
      <div className="page__head">
        <h1 className="page__title">Feedback.</h1>
        <p className="page__lede">
          Tell us what broke, what would help, or what worked. No account is needed, and every
          message is read by the team.
        </p>
      </div>

      <section className="panel glass glass--text" aria-labelledby="feedback-form-title">
        <h2 className="panel__title" id="feedback-form-title">
          Send a message
        </h2>
        <FeedbackForm />
      </section>

      <section className="panel glass glass--text" aria-labelledby="feedback-privacy-title" style={{ marginTop: '20px' }}>
        <h2 className="panel__title" id="feedback-privacy-title">
          What is stored
        </h2>
        <p className="panel__text">
          The category, your message, the email address if you choose to give one, the app version
          when the desktop app sends it, and the time it arrived. Nothing else — no IP address is
          saved with the message, and this site sets no analytics cookies.
        </p>
        <p className="panel__text">
          Messages are kept so the same problem is not reported twice. To have one removed, send a
          note through this form saying which message, or write to us from the address you used.
        </p>
        <p className="field__hint">
          Looking for the waitlist?{' '}
          <a href={hrefFor('waitlist')}>Join or leave it on the waitlist page</a>.
        </p>
      </section>
    </PageShell>
  )
}
