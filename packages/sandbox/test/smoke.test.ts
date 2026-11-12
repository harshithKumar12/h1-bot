import { describe, expect, test } from 'bun:test'
import { ITEMS, PACKAGE } from '../src/index.js'

describe('@h1bot/sandbox package surface', () => {
  test('names its owner items', () => {
    expect(PACKAGE).toBe('@h1bot/sandbox')
    expect(ITEMS).toContain('HX6')
  })
})
