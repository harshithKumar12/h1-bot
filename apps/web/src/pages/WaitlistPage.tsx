import { PageShell } from '../components/PageShell'
import { WaitlistForm } from '../components/WaitlistForm'
import { RemoveEmailForm } from '../components/RemoveEmailForm'
import { hrefFor } from '../router'

/**
 * W9 (S11): the standalone waitlist page. The landing page has the short form;
 * this page adds the privacy note and the removal form, so leaving the list
 * never needs an account or an email to the team.
 */
export function WaitlistPage() {
  return (
    <PageShell>
      <div className="page__head">
        <h1 className="page__title">Waitlist.</h1>
        <p className="page__lede">
          The first build is not published yet. Leave an email and we will write once when it is
          ready.
        </p>
      </div>

      <section className="panel glass glass--text" aria-labelledby="waitlist-join-title">
        <h2 className="panel__title" id="waitlist-join-title">
          Join the list
        </h2>
        <WaitlistForm />
      </section>

      <section className="panel glass glass--text" aria-labelledby="waitlist-privacy-title" style={{ marginTop: '20px' }}>
        <h2 className="panel__title" id="waitlist-privacy-title">
          What is stored, and how to leave
        </h2>
        <p className="panel__text">
          We store the email address and, if you write one, your note. Nothing else: no IP address,
          no analytics cookies, and the address is never used for anything except the launch
          message. Entering the same address twice does not add it twice.
        </p>
        <p className="panel__text">
          To leave the list, remove the address below. The answer is the same whether or not the
          address was on the list, so the form cannot be used to check who joined.
        </p>
        <RemoveEmailForm />
      </section>

      <div className="inline-actions" style={{ marginTop: '26px' }}>
        <a className="button button--quiet" href={hrefFor('home')}>
          Back to home
        </a>
        <a className="button button--quiet" href={hrefFor('feedback')}>
          Send feedback instead
        </a>
      </div>
    </PageShell>
  )
}
