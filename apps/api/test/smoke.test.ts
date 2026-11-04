import { describe, expect, test } from 'bun:test'
import { PACKAGE, describe as describePkg } from '../src/index.js'

describe('@h1bot/api stub', () => {
  test('exposes its package name', () => {
    expect(PACKAGE).toBe('@h1bot/api')
    expect(describePkg()).toContain('@h1bot/api')
  })
})
