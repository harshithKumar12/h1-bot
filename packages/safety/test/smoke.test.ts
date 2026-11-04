import { describe, expect, test } from 'bun:test'
import { PACKAGE, describe as describePkg } from '../src/index.js'

describe('@h1bot/safety stub', () => {
  test('exposes its package name', () => {
    expect(PACKAGE).toBe('@h1bot/safety')
    expect(describePkg()).toContain('@h1bot/safety')
  })
})
