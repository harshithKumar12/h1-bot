import { useEffect } from 'react'
import { useRoute } from './hooks/useRoute'
import type { Route } from './router'
import { HomePage } from './pages/HomePage'
import { ProductPage } from './pages/ProductPage'
import { HowItWorksPage } from './pages/HowItWorksPage'
import { PricingPage } from './pages/PricingPage'
import { DownloadPage } from './pages/DownloadPage'
import { DownloadedPage } from './pages/DownloadedPage'
import { DocsPage } from './pages/DocsPage'
import { SignInPage } from './pages/SignInPage'
import { SignUpPage } from './pages/SignUpPage'
import { AccountPage } from './pages/AccountPage'
import { BillingPage } from './pages/BillingPage'
import { ChangePlanPage } from './pages/ChangePlanPage'
import { DevicePage } from './pages/DevicePage'
import { FeedbackPage } from './pages/FeedbackPage'
import { WaitlistPage } from './pages/WaitlistPage'
import { NotFoundPage } from './pages/NotFoundPage'
import { FEEDBACK_ENABLED } from './config/feedback'

function renderRoute(route: Route) {
  switch (route.name) {
    case 'home':
      return <HomePage />
    case 'product':
      return <ProductPage />
    case 'how-it-works':
      return <HowItWorksPage />
    case 'pricing':
      return <PricingPage />
    case 'download':
      return <DownloadPage />
    case 'downloaded':
      return <DownloadedPage />
    case 'docs':
      return <DocsPage />
    case 'signin':
      return <SignInPage />
    case 'signup':
      return <SignUpPage />
    case 'account':
      return <AccountPage />
    case 'billing':
      return <BillingPage />
    case 'change-plan':
      return <ChangePlanPage />
    case 'device':
      return <DevicePage {...(route.params.code ? { code: route.params.code } : {})} />
    // S11: both pages exist only while the feature flag is on, so a build
    // without the flag answers as it did before this feature landed.
    case 'feedback':
      return FEEDBACK_ENABLED ? <FeedbackPage /> : <NotFoundPage />
    case 'waitlist':
      return FEEDBACK_ENABLED ? <WaitlistPage /> : <NotFoundPage />
    case 'not-found':
      return <NotFoundPage />
  }
}

/**
 * The whole website. Hash routing keeps the static build hostable anywhere, and
 * there is no task-execution route because the public site never runs tasks
 * (ARCHITECTURE §1, CHECKLIST W8).
 */
export function App() {
  const route = useRoute()

  useEffect(() => {
    window.scrollTo({ top: 0, behavior: 'auto' })
  }, [route.path])

  return (
    <>
      <a className="skip-link" href="#main">
        Skip to content
      </a>
      <main id="main" key={route.name + route.path}>
        {renderRoute(route)}
      </main>
    </>
  )
}
