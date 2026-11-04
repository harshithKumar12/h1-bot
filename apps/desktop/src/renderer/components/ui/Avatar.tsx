import type { AvatarTint } from '../../data/types'

export interface Props {
  readonly name: string
  readonly initials: string
  readonly tint?: AvatarTint
  readonly size?: 'sm' | 'md'
  readonly live?: boolean
}

export function Avatar({ name, initials, tint = 'sky', size = 'md', live = false }: Props) {
  return (
    <span
      className={`avatar avatar--${tint} avatar--${size}`}
      role="img"
      aria-label={`${name}${live ? ', has unread activity' : ''}`}
    >
      <span aria-hidden="true">{initials}</span>
      {live ? <span className="avatar__dot" aria-hidden="true" /> : null}
    </span>
  )
}
