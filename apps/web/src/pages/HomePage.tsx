import { Hero } from '../components/Hero'
import { HowItWorks } from '../components/HowItWorks'
import { RecoverBand } from '../components/RecoverBand'
import { PlanPanel } from '../components/PlanPanel'
import { SiteFooter } from '../components/SiteFooter'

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
          <PlanPanel />
          <SiteFooter />
        </div>
      </div>
    </>
  )
}
