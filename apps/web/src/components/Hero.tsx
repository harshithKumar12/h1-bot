import './Hero.css'
import { Scene } from './Scene'
import { Flutes } from './Flutes'
import { AppHeader } from './AppHeader'
import { LiveTasksPanel } from './LiveTasksPanel'
import { FeatureStrip } from './FeatureStrip'
import { ArrowUpRight } from './icons'
import { hrefFor } from '../router'
import { useSession } from '../session'

/**
 * The full-viewport hero (design.md §6). Stacking order is the scene (0), the
 * fluted glass (2/3), then content (10); the scene and flutes are decorative and
 * never wrap text.
 */
export function Hero() {
  const session = useSession()

  return (
    <section className="hero" aria-labelledby="hero-title">
      <Scene />
      <Flutes />
      <div className="hero__scrim" aria-hidden="true" />

      <div className="hero__content">
        <AppHeader active="home" signedIn={session !== null} overScene />

        <div className="hero__panel">
          <LiveTasksPanel />
        </div>

        <div className="hero__main">
          <div className="hero__copy">
            <h1 className="hero__headline" id="hero-title">
              AI agents that
              <br />
              keep working.
            </h1>
            <p className="hero__lead">
              H1Bot runs your agents on your own computer, with your own model key. Tasks survive
              restarts, ask before risky steps, and pick up where they left off.
            </p>
          </div>

          <div className="hero__actions">
            <a className="button button--primary" href={hrefFor('signup')}>
              Start free trial
              <ArrowUpRight size={18} />
            </a>
            <a className="hero__secondary" href={hrefFor('how-it-works')}>
              See how it works
              <ArrowUpRight size={16} />
            </a>
          </div>
        </div>

        <div className="hero__strip">
          <FeatureStrip />
        </div>
      </div>
    </section>
  )
}
