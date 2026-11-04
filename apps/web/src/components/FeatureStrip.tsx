import type { ComponentType } from 'react'
import './FeatureStrip.css'
import { ComputerIcon, KeyIcon, RestartIcon, ShieldIcon, HistoryIcon } from './icons'

interface Feature {
  readonly title: string
  readonly detail: string
  readonly Icon: ComponentType<{ size?: number; className?: string }>
}

const FEATURES: readonly Feature[] = [
  {
    title: 'Runs on your computer',
    detail: 'Your files stay with you.',
    Icon: ComputerIcon,
  },
  {
    title: 'Your own model key',
    detail: 'You pay your provider directly.',
    Icon: KeyIcon,
  },
  {
    title: 'Survives restarts',
    detail: 'Tasks resume from a saved state.',
    Icon: RestartIcon,
  },
  {
    title: 'Asks before risky steps',
    detail: 'You approve what matters.',
    Icon: ShieldIcon,
  },
  {
    title: 'Clear history',
    detail: 'Every step is logged.',
    Icon: HistoryIcon,
  },
]

/**
 * The five-column strip along the bottom edge of the hero (design.md §6). Column
 * one is full brightness; the rest brighten on hover or focus. Under 900px it
 * becomes a scroll-snapping row, under 560px a two-column grid.
 */
export function FeatureStrip() {
  return (
    <div className="feature-strip">
      <div className="feature-strip__rule" aria-hidden="true">
        <span className="feature-strip__accent" />
      </div>
      <ul className="feature-strip__list">
        {FEATURES.map((feature, index) => (
          <li
            className={
              index === 0 ? 'feature-strip__item feature-strip__item--lead' : 'feature-strip__item'
            }
            key={feature.title}
            tabIndex={0}
          >
            <span className="feature-strip__icon glass" aria-hidden="true">
              <feature.Icon size={18} />
            </span>
            <h3 className="feature-strip__title">{feature.title}</h3>
            <p className="feature-strip__detail">{feature.detail}</p>
          </li>
        ))}
      </ul>
    </div>
  )
}
