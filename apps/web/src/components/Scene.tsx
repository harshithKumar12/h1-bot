export interface Props {
  /** Rendered label; the scene is decorative for assistive tech. */
  readonly className?: string
}

/**
 * The blurred sky-blue to hot-pink scene behind the hero and the sign-in panel
 * (design.md §3). Purely decorative: it carries no information.
 */
export function Scene({ className }: Props) {
  return <div className={className ? `scene ${className}` : 'scene'} aria-hidden="true" />
}
