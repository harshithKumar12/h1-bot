export interface Props {
  readonly size?: 'sm' | 'md'
  readonly withWordmark?: boolean
}

/** Inline brand mark: no network font, no external asset fetch (offline desktop). */
export function Logo({ size = 'md', withWordmark = true }: Props) {
  return (
    <span className={`logo logo--${size}`} aria-label="H1Bot">
      <span className="logo__mark" aria-hidden="true">
        H1
      </span>
      {withWordmark ? (
        <span className="logo__word" aria-hidden="true">
          H1Bot
        </span>
      ) : null}
    </span>
  )
}
