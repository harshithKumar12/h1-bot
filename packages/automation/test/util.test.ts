import { describe, expect, test } from 'bun:test'
import {
  asFiniteNumber,
  asNonEmptyString,
  asOptionalString,
  asStringArray,
  delay,
  getPath,
  hmacSha256Hex,
  interpolate,
  isRecord,
  newId,
  sha256Hex,
  stableStringify,
  take,
  timingSafeEqual,
  truncate,
  withTimeout,
} from '../src/util.js'

describe('identifiers and JSON', () => {
  test('newId is prefixed and unique', () => {
    const first = newId('evt')
    const second = newId('evt')
    expect(first.startsWith('evt_')).toBe(true)
    expect(first).not.toBe(second)
  })

  test('isRecord rejects arrays and null', () => {
    expect(isRecord({})).toBe(true)
    expect(isRecord([])).toBe(false)
    expect(isRecord(null)).toBe(false)
    expect(isRecord('x')).toBe(false)
  })

  test('stableStringify sorts object keys recursively', () => {
    expect(stableStringify({ b: 1, a: { d: 2, c: 3 } })).toBe('{"a":{"c":3,"d":2},"b":1}')
    expect(stableStringify([{ b: 1, a: 2 }])).toBe('[{"a":2,"b":1}]')
    expect(stableStringify(undefined)).toBe('null')
    expect(stableStringify(10n)).toBe('"10"')
  })

  test('stableStringify rejects cycles', () => {
    const value: Record<string, unknown> = {}
    value.self = value
    expect(() => stableStringify(value)).toThrow(/circular/)
    const array: unknown[] = []
    array.push(array)
    expect(() => stableStringify(array)).toThrow(/circular/)
  })
})

describe('hashing', () => {
  test('sha256 matches the known vector', async () => {
    expect(await sha256Hex('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad')
  })

  test('hmac is deterministic and keyed', async () => {
    const one = await hmacSha256Hex('secret', 'message')
    const two = await hmacSha256Hex('secret', 'message')
    const other = await hmacSha256Hex('secret', 'message2')
    expect(one).toBe(two)
    expect(one).not.toBe(other)
    expect(one).toMatch(/^[0-9a-f]{64}$/)
  })

  test('timingSafeEqual compares without leaking length differences', () => {
    expect(timingSafeEqual('abc', 'abc')).toBe(true)
    expect(timingSafeEqual('abc', 'abd')).toBe(false)
    expect(timingSafeEqual('abc', 'abcd')).toBe(false)
  })
})

describe('path access and interpolation', () => {
  test('reads nested objects and arrays', () => {
    const source = { trigger: { payload: { users: [{ id: 'u1' }, { id: 'u2' }] } } }
    expect(getPath(source, 'trigger.payload.users[1].id')).toBe('u2')
    expect(getPath(source, 'trigger.payload.missing')).toBeUndefined()
    expect(getPath(source, '')).toBe(source)
    expect(getPath(source, '.')).toBe(source)
    expect(getPath(source, 'trigger..payload')).toBeUndefined()
  })

  test('never walks prototype keys', () => {
    const source = { safe: 1 }
    expect(getPath(source, '__proto__.toString')).toBeUndefined()
    expect(getPath(source, 'constructor')).toBeUndefined()
    expect(getPath(source, 'safe.__proto__')).toBeUndefined()
  })

  test('interpolates strings and leaves unknown tokens intact', () => {
    expect(interpolate('Hi {{user.name}} #{{user.id}}', { user: { name: 'Ada', id: 7 } })).toBe('Hi Ada #7')
    expect(interpolate('{{ missing }}', {})).toBe('{{ missing }}')
    expect(interpolate('{{ obj }}', { obj: { b: 1, a: 2 } })).toBe('{"a":2,"b":1}')
  })
})

describe('validation helpers', () => {
  test('truncate bounds the output', () => {
    expect(truncate('short', 10)).toBe('short')
    const clipped = truncate('abcdefghij', 5)
    expect(clipped).toHaveLength(5)
    expect(clipped.startsWith('abcd')).toBe(true)
  })

  test('string helpers trim and bound', () => {
    expect(asNonEmptyString('  hi  ', 'field')).toBe('hi')
    expect(() => asNonEmptyString('   ', 'field')).toThrow(/non-empty/)
    expect(() => asNonEmptyString('abcdef', 'field', 3)).toThrow(/longer/)
    expect(asOptionalString(undefined, 'field')).toBeUndefined()
    expect(asStringArray(['a', 'b'], 'list')).toEqual(['a', 'b'])
    expect(() => asStringArray('a', 'list')).toThrow(/array/)
    expect(() => asStringArray(['a'], 'list', 0)).toThrow(/more than/)
    expect(asFiniteNumber(1.5, 'n')).toBe(1.5)
    expect(() => asFiniteNumber(Number.NaN, 'n')).toThrow(/finite/)
  })

  test('take bounds lists', () => {
    expect(take([1, 2, 3], 2)).toEqual([1, 2])
    expect(take([1], 0)).toEqual([])
  })
})

describe('async helpers', () => {
  test('withTimeout returns a fast result', async () => {
    await expect(withTimeout(Promise.resolve('ok'), 50, 'test')).resolves.toBe('ok')
  })

  test('withTimeout rejects on timeout', async () => {
    await expect(withTimeout(new Promise(() => undefined), 5, 'slow')).rejects.toThrow(/timed out/)
  })

  test('withTimeout forwards abort', async () => {
    const controller = new AbortController()
    const pending = withTimeout(new Promise(() => undefined), 1000, 'slow', controller.signal)
    controller.abort()
    await expect(pending).rejects.toThrow()
  })

  test('delay resolves and can be aborted', async () => {
    await expect(delay(1)).resolves.toBeUndefined()
    const controller = new AbortController()
    const pending = delay(10_000, controller.signal)
    controller.abort()
    await expect(pending).rejects.toThrow(/aborted/)
  })
})
