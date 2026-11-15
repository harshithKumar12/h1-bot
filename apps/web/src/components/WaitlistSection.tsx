import './FeedbackForms.css'
import { WaitlistForm } from './WaitlistForm'
import { hrefFor } from '../router'

/**
 * The waitlist band on the landing page (S11). It sits with the other
 * below-hero sections and disappears entirely when `VITE_FEEDBACK` is off.
 */
export function WaitlistSection() {
  return (
    <section className="waitlist-band panel glass glass--text" aria-labelledby="waitlist-heading">
      <div className="waitlist-band__copy">
        <h2 className="panel__title" id="waitlist-heading">
          Hear when the first build is ready.
        </h2>
        <p className="panel__text">
          The installer is not published yet. Leave an email and we will write once — when there
          is something to download, not before.
        </p>
        <p className="field__hint">
          One message per launch. No newsletter, no analytics. You can remove your address at any
          time on the <a href={hrefFor('waitlist')}>waitlist page</a>.
        </p>
      </div>
      <div className="waitlist-band__form">
        <WaitlistForm />
      </div>
    </section>
  )
}
