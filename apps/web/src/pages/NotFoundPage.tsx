import { PageShell } from '../components/PageShell'
import { hrefFor } from '../router'

export function NotFoundPage() {
  return (
    <PageShell>
      <div className="page__head">
        <h1 className="page__title">That page is not here.</h1>
        <p className="page__lede">
          The link may be old, or the address may have a typo. Everything on the site is reachable
          from the menu.
        </p>
        <div className="page__actions">
          <a className="button button--primary" href={hrefFor('home')}>
            Go to the home page
          </a>
          <a className="button button--ghost" href={hrefFor('docs')}>
            Read the docs
          </a>
        </div>
      </div>
    </PageShell>
  )
}
