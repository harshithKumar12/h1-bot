export interface Props {
  readonly size?: 'sm' | 'md'
}

/**
 * Text-only wordmark. There is no icon file yet, so the product name is the
 * logo: no tile, no glyph, nothing to swap out later when real artwork lands.
 */
export function Logo({ size = 'md' }: Props) {
  return (
    <span className={`logo logo--${size}`}>
      <span className="logo__word">H1bot</span>
    </span>
  )
}
