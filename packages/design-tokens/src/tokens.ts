/**
 * Design tokens extracted from docs/design.md (Part A §2–§5, §9 and Part B §B9).
 * Source of truth is the design spec; this module is the machine-readable mirror.
 * Do not invent values here — every value traces to a line in docs/design.md.
 */

export const colors = {
  // Core palette (design.md §2/§3)
  sky: '#0593C6',
  white: '#FCFFFF',
  pink: '#D83995',
  maroon700: '#5E1B1A',
  maroon900: '#2E0A0E',
  deepBlue: '#0A4E8A',
  ember: '#F0705A', // gradients only — never text/buttons/borders

  // Text
  text: '#FCFFFF',
  textSoft: 'rgba(252, 255, 255, 0.80)',
  textFaint: 'rgba(252, 255, 255, 0.62)', // large text/icons only
  buttonTextOnWhite: '#06284A',

  // Glass system (design.md §4)
  glassTint: 'rgba(255, 255, 255, 0.14)',
  glassTintStrong: 'rgba(255, 255, 255, 0.22)',
  glassEdge: 'rgba(255, 255, 255, 0.30)',
  glassShadow: '0 24px 60px rgba(46, 10, 14, 0.30)',
  glassTextScrim: 'rgba(6, 40, 74, 0.28)',
  executionPanelBase: 'rgba(6, 22, 48, 0.62)',

  // Status colours (design.md §B9) — always paired with icon + text
  status: {
    running: '#0593C6', // --sky
    needsYou: '#D83995', // --pink
    completed: '#5EE0B0',
    failed: '#FF8A7A',
    cancelled: 'rgba(252, 255, 255, 0.62)',
  },
} as const

export const typography = {
  fontFamily:
    "'Manrope', ui-sans-serif, system-ui, 'Segoe UI', sans-serif",
  monoFamily: "'Cascadia Mono', Consolas, ui-monospace, monospace",
  weights: { light: 300, regular: 400, medium: 500, semibold: 600 },
  // design.md §5
  scale: {
    heroHeadline: { size: 'clamp(3rem, 8.2vw, 7rem)', weight: 300, tracking: '-0.025em', lineHeight: 1.02 },
    sectionHeading: { size: 'clamp(2rem, 4.2vw, 3.5rem)', weight: 300, tracking: '-0.02em', lineHeight: 1.08 },
    panelTitle: { size: '1.125rem', weight: 500, tracking: '0', lineHeight: 1.3 },
    body: { size: '1.0625rem', weight: 400, tracking: '0', lineHeight: 1.6 },
    small: { size: '0.875rem', weight: 400, tracking: '0.01em', lineHeight: 1.45 },
    button: { size: '0.9375rem', weight: 500, tracking: '0', lineHeight: 1 },
  },
} as const

export const radii = {
  // design.md §4, §B9
  pill: '999px',
  card: '18px',
  panel: '24px',
  heroPanel: '28px',
  dialog: '28px',
  window: '28px',
  belowHeroPanel: '32px',
} as const

export const spacing = {
  xs: '4px',
  sm: '8px',
  md: '12px',
  lg: '16px',
  xl: '24px',
  xxl: '32px',
  xxxl: '48px',
  // layout-specific (design.md §B5)
  panelGap: '12px',
  panelPadding: '12px',
  cardPadding: '16px',
  contentMaxWidth: '1120px',
  executionColumnMaxWidth: '860px',
} as const

export const glass = {
  // design.md §4
  blur: '22px',
  blurSaturate: '1.5',
  fluteBlur: '7px',
  flutePeriod: '5px',
  sceneBlur: '36px',
} as const

export const breakpoints = {
  // design.md §9
  sm: 390,
  md: 640,
  lg: 768,
  xl: 900,
  xxl: 1024,
  hero: 1440,
} as const

export const tokens = { colors, typography, radii, spacing, glass, breakpoints } as const
export type DesignTokens = typeof tokens
