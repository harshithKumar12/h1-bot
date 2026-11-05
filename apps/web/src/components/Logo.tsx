import './Logo.css'
import wordmark from '../assets/brand/wordmark-white.png'

export interface Props {
  /** Height of the wordmark in px. The lockup is 310×115, so width follows. */
  readonly height?: number
}

/**
 * The H1Bot lockup: the white wordmark on transparent, at 28px tall in the
 * header (design.md §6). It links home through the parent's wrapper.
 */
export function Logo({ height = 28 }: Props) {
  return (
    <img
      className="logo"
      src={wordmark}
      alt="H1Bot"
      height={height}
      style={{ height: `${height}px`, width: 'auto' }}
      decoding="async"
    />
  )
}
