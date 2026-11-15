import { Hero } from '../components/Hero'
import { HowItWorks } from '../components/HowItWorks'
import { RecoverBand } from '../components/RecoverBand'
import { PlanPanel } from '../components/PlanPanel'
import { WaitlistSection } from '../components/WaitlistSection'
import { SiteFooter } from '../components/SiteFooter'
import { FEEDBACK_ENABLED } from '../config/feedback'

/**
 * W1: the landing page. The hero is its own full-viewport stage; everything
 * below it is the maroon section with the same glass language.
 */
export function HomePage() {
  return (
    <>
      <Hero />
      <div className="below-hero">
        <div className="below-hero__glow below-hero__glow--sky" aria-hidden="true" />
        <div className="below-hero__glow below-hero__glow--pink" aria-hidden="true" />
        <div className="below-hero__inner">
          <HowItWorks />
          <RecoverBand />
          {FEEDBACK_ENABLED ? <WaitlistSection /> : null}
          <PlanPanel />
          <SiteFooter />
        </div>
      </div>
    </>
  )
}
