import { describe, expect, test } from 'bun:test'
import { breakpoints, colors, radii, spacing, tokens, typography } from '../src/index.js'

describe('design tokens', () => {
  test('core palette matches docs/design.md', () => {
    expect(colors.sky).toBe('#0593C6')
    expect(colors.white).toBe('#FCFFFF')
    expect(colors.pink).toBe('#D83995')
    expect(colors.maroon700).toBe('#5E1B1A')
    expect(colors.ember).toBe('#F0705A')
  })

  test('typography uses Manrope with light headline', () => {
    expect(typography.fontFamily).toContain('Manrope')
    expect(typography.scale.heroHeadline.weight).toBe(300)
  })

  test('radii follow hierarchy, not one value', () => {
    expect(radii.pill).toBe('999px')
    expect(new Set(Object.values(radii)).size).toBeGreaterThan(1)
  })

  test('spacing and breakpoints exist', () => {
    expect(spacing.panelGap).toBe('12px')
    expect(breakpoints.lg).toBe(768)
    expect(tokens).toBeDefined()
  })
})
