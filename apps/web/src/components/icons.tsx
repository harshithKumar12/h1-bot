/**
 * Outline icons, hand-drawn on a 24×24 grid (design.md §0b: shared outline SVG
 * icons, no icon package). Every icon inherits `currentColor` and is hidden from
 * assistive tech unless given a title.
 */

export interface IconProps {
  /** Rendered size in px; the grid is 24×24. */
  readonly size?: number
  readonly className?: string
}

const base = {
  viewBox: '0 0 24 24',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 1.5,
  strokeLinecap: 'round' as const,
  strokeLinejoin: 'round' as const,
  'aria-hidden': true,
  focusable: false,
}

function sized(size: number | undefined, fallback = 20) {
  const value = size ?? fallback
  return { width: value, height: value }
}

export function ArrowUpRight({ size, className }: IconProps) {
  return (
    <svg {...base} {...sized(size, 18)} className={className}>
      <path d="M8 16 16 8" />
      <path d="M9 8h7v7" />
    </svg>
  )
}

export function ArrowRight({ size, className }: IconProps) {
  return (
    <svg {...base} {...sized(size, 18)} className={className}>
      <path d="M4 12h15" />
      <path d="m13 6 6 6-6 6" />
    </svg>
  )
}

export function PersonIcon({ size, className }: IconProps) {
  return (
    <svg {...base} {...sized(size)} className={className}>
      <circle cx="12" cy="8.5" r="3.5" />
      <path d="M5 20c0-3.3 3.1-5.5 7-5.5s7 2.2 7 5.5" />
    </svg>
  )
}

export function MenuIcon({ size, className }: IconProps) {
  return (
    <svg {...base} {...sized(size)} className={className}>
      <path d="M5 9h14" />
      <path d="M5 15h14" />
    </svg>
  )
}

export function CloseIcon({ size, className }: IconProps) {
  return (
    <svg {...base} {...sized(size)} className={className}>
      <path d="m6 6 12 12" />
      <path d="m18 6-12 12" />
    </svg>
  )
}

export function ComputerIcon({ size, className }: IconProps) {
  return (
    <svg {...base} {...sized(size)} className={className}>
      <rect x="3" y="4.5" width="18" height="12" rx="2" />
      <path d="M9 20h6" />
      <path d="M12 16.5V20" />
    </svg>
  )
}

export function KeyIcon({ size, className }: IconProps) {
  return (
    <svg {...base} {...sized(size)} className={className}>
      <circle cx="8" cy="8" r="4" />
      <path d="m11 11 8 8" />
      <path d="m15.5 15.5 2-2 2 2" />
    </svg>
  )
}

export function RestartIcon({ size, className }: IconProps) {
  return (
    <svg {...base} {...sized(size)} className={className}>
      <path d="M20 12a8 8 0 1 1-2.6-5.9" />
      <path d="M20 4v4h-4" />
    </svg>
  )
}

export function ShieldIcon({ size, className }: IconProps) {
  return (
    <svg {...base} {...sized(size)} className={className}>
      <path d="M12 3.5 5 6v6c0 4.2 2.9 7.3 7 8.5 4.1-1.2 7-4.3 7-8.5V6z" />
      <path d="m9 12 2.2 2.2L15.5 10" />
    </svg>
  )
}

export function HistoryIcon({ size, className }: IconProps) {
  return (
    <svg {...base} {...sized(size)} className={className}>
      <path d="M4 12a8 8 0 1 0 2.6-5.9" />
      <path d="M4 4v4h4" />
      <path d="M12 8v4.5l3 1.8" />
    </svg>
  )
}

export function CheckIcon({ size, className }: IconProps) {
  return (
    <svg {...base} {...sized(size, 16)} className={className}>
      <path d="m5 12.5 4.5 4.5L19 7" />
    </svg>
  )
}

export function DotIcon({ size, className }: IconProps) {
  return (
    <svg viewBox="0 0 8 8" width={size ?? 6} height={size ?? 6} aria-hidden focusable={false} className={className}>
      <circle cx="4" cy="4" r="4" fill="currentColor" />
    </svg>
  )
}

export function DownloadIcon({ size, className }: IconProps) {
  return (
    <svg {...base} {...sized(size)} className={className}>
      <path d="M12 3v11" />
      <path d="m7.5 9.5 4.5 4.5 4.5-4.5" />
      <path d="M4.5 19.5h15" />
    </svg>
  )
}

export function AppleIcon({ size, className }: IconProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={size ?? 20}
      height={size ?? 20}
      fill="currentColor"
      aria-hidden
      focusable={false}
      className={className}
    >
      <path d="M16.4 12.6c0-2.1 1.7-3.1 1.8-3.2-1-1.4-2.5-1.6-3-1.6-1.3-.1-2.5.7-3.1.7-.6 0-1.6-.7-2.7-.7-1.4 0-2.7.8-3.4 2.1-1.5 2.5-.4 6.2 1 8.2.7 1 1.5 2.1 2.6 2 1-.1 1.4-.7 2.7-.7s1.6.6 2.7.6c1.1 0 1.8-1 2.5-2 .8-1.1 1.1-2.2 1.1-2.3 0 0-2.2-.9-2.2-3.1z" />
      <path d="M14.3 6.2c.6-.7 1-1.6.9-2.6-.9 0-1.9.6-2.5 1.3-.5.6-1 1.6-.9 2.5 1 .1 2-.5 2.5-1.2z" />
    </svg>
  )
}

export function WindowsIcon({ size, className }: IconProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={size ?? 20}
      height={size ?? 20}
      fill="currentColor"
      aria-hidden
      focusable={false}
      className={className}
    >
      <path d="M3.5 5.4 10.6 4.4v7.1H3.5z" />
      <path d="M11.8 4.3 20.5 3v8.5h-8.7z" />
      <path d="M3.5 12.6h7.1v7.1l-7.1-1z" />
      <path d="M11.8 12.6h8.7V21l-8.7-1.3z" />
    </svg>
  )
}

export function SpinnerIcon({ size, className }: IconProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={size ?? 18}
      height={size ?? 18}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
      aria-hidden
      focusable={false}
      className={className}
    >
      <path d="M12 3a9 9 0 1 0 9 9" />
    </svg>
  )
}
