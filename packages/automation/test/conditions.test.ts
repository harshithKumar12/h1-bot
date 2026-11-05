import { describe, expect, test } from 'bun:test'
import { evaluateCondition, resolveValue, validateCondition } from '../src/conditions.js'
import type { Condition } from '../src/types.js'

const scope = {
  trigger: {
    payload: {
      name: 'Ada',
      age: 36,
      tags: ['vip', 'beta'],
      plan: 'monthly',
    },
  },
  variables: { count: 3 },
}

const check = (condition: Condition): boolean => evaluateCondition(condition, scope)

describe('resolveValue', () => {
  test('resolves $ref and $template', () => {
    expect(resolveValue({ $ref: 'trigger.payload.name' }, scope)).toBe('Ada')
    expect(resolveValue({ $template: 'Hello {{trigger.payload.name}}' }, scope)).toBe('Hello Ada')
  })

  test('resolves nested objects and arrays while keeping literals', () => {
    expect(
      resolveValue(
        {
          literal: 5,
          name: { $ref: 'trigger.payload.name' },
          list: [{ $ref: 'variables.count' }, 'x'],
        },
        scope,
      ),
    ).toEqual({ literal: 5, name: 'Ada', list: [3, 'x'] })
  })
})

describe('evaluateCondition', () => {
  test('eq / ne use structural equality', () => {
    expect(check({ op: 'eq', left: { $ref: 'trigger.payload.plan' }, right: 'monthly' })).toBe(true)
    expect(check({ op: 'ne', left: { $ref: 'trigger.payload.plan' }, right: 'free' })).toBe(true)
    expect(check({ op: 'eq', left: { a: 1 }, right: { a: 1 } })).toBe(true)
  })

  test('ordered comparisons', () => {
    expect(check({ op: 'gt', left: { $ref: 'trigger.payload.age' }, right: 18 })).toBe(true)
    expect(check({ op: 'gte', left: 18, right: 18 })).toBe(true)
    expect(check({ op: 'lt', left: 17, right: 18 })).toBe(true)
    expect(check({ op: 'lte', left: 19, right: 18 })).toBe(false)
  })

  test('contains works for arrays and strings', () => {
    expect(check({ op: 'contains', left: { $ref: 'trigger.payload.tags' }, right: 'vip' })).toBe(true)
    expect(check({ op: 'contains', left: { $ref: 'trigger.payload.tags' }, right: 'nope' })).toBe(false)
    expect(check({ op: 'contains', left: 'hello world', right: 'world' })).toBe(true)
  })

  test('starts_with, ends_with, matches and exists', () => {
    expect(check({ op: 'starts_with', left: 'hello', right: 'he' })).toBe(true)
    expect(check({ op: 'ends_with', left: 'hello', right: 'lo' })).toBe(true)
    expect(check({ op: 'matches', left: 'abc-123', right: '^[a-z]+-\\d+$' })).toBe(true)
    expect(check({ op: 'exists', left: { $ref: 'trigger.payload.name' } })).toBe(true)
    expect(check({ op: 'exists', left: { $ref: 'trigger.payload.missing' } })).toBe(false)
  })

  test('all, any and not compose conditions', () => {
    expect(
      check({
        all: [
          { op: 'eq', left: { $ref: 'trigger.payload.plan' }, right: 'monthly' },
          { op: 'gt', left: { $ref: 'trigger.payload.age' }, right: 18 },
        ],
      }),
    ).toBe(true)
    expect(
      check({
        any: [
          { op: 'eq', left: { $ref: 'trigger.payload.plan' }, right: 'free' },
          { op: 'eq', left: { $ref: 'trigger.payload.plan' }, right: 'monthly' },
        ],
      }),
    ).toBe(true)
    expect(check({ not: { op: 'eq', left: 1, right: 1 } })).toBe(false)
  })

  test('rejects empty all/any and invalid or oversized regexes', () => {
    expect(() => check({ all: [] })).toThrow(/at least one/)
    expect(() => check({ any: [] })).toThrow(/at least one/)
    expect(() => check({ op: 'matches', left: 'x', right: '[' })).toThrow(/invalid/)
    expect(() => check({ op: 'matches', left: 'x', right: 'a'.repeat(201) })).toThrow(/too long/)
  })
})

describe('validateCondition', () => {
  test('accepts a well-formed tree', () => {
    expect(() =>
      validateCondition({
        all: [
          { op: 'eq', left: { $ref: 'a' }, right: 1 },
          { not: { op: 'exists', left: { $ref: 'b' } } },
        ],
      }),
    ).not.toThrow()
  })

  test('rejects malformed trees at registration time', () => {
    expect(() => validateCondition(null)).toThrow(/object/)
    expect(() => validateCondition({})).toThrow(/not a supported/)
    expect(() => validateCondition({ op: 'eq' })).toThrow(/left is required/)
    expect(() => validateCondition({ all: [] })).toThrow(/non-empty/)
    expect(() => validateCondition({ any: 'x' })).toThrow(/non-empty/)
  })
})
