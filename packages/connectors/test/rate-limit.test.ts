import { describe, expect, test } from 'bun:test'
import { ConnectorLoop, ConnectorRateLimiter } from '../src/index.js'
import { FakePollConnector, clock } from './helpers.js'

const POLICY = { calls: 2, windowMs: 60_000, minIntervalMs: 5_000 }

describe('ConnectorRateLimiter', () => {
  test('allows the configured calls, then refuses with a retry delay', () => {
    const time = clock(0)
    const limiter = new ConnectorRateLimiter(time.now)
    expect(limiter.take('gmail-a', POLICY).allowed).toBe(true)
    time.advance(5_000)
    expect(limiter.take('gmail-a', POLICY).allowed).toBe(true)
    time.advance(5_000)
    const refused = limiter.take('gmail-a', POLICY)
    expect(refused.allowed).toBe(false)
    expect(refused.retryAfterMs).toBe(50_000)
  })

  test('the minimum interval is enforced between calls', () => {
    const time = clock(0)
    const limiter = new ConnectorRateLimiter(time.now)
    expect(limiter.take('gmail-a', POLICY).allowed).toBe(true)
    time.advance(1_000)
    const refused = limiter.take('gmail-a', POLICY)
    expect(refused.allowed).toBe(false)
    expect(refused.retryAfterMs).toBe(4_000)
    time.advance(4_000)
    expect(limiter.take('gmail-a', POLICY).allowed).toBe(true)
  })

  test('buckets are per key, and a window rolls over', () => {
    const time = clock(0)
    const limiter = new ConnectorRateLimiter(time.now)
    const one = { calls: 1, windowMs: 60_000, minIntervalMs: 0 }
    expect(limiter.take('a', one).allowed).toBe(true)
    expect(limiter.take('a', one).allowed).toBe(false)
    expect(limiter.take('b', one).allowed).toBe(true)
    time.advance(60_000)
    expect(limiter.take('a', one).allowed).toBe(true)
  })

  test('peek observes without spending a call', () => {
    const time = clock(0)
    const limiter = new ConnectorRateLimiter(time.now)
    expect(limiter.peek('a', POLICY)).toEqual({ allowed: true, retryAfterMs: 0 })
    expect(limiter.take('a', POLICY).allowed).toBe(true)
    expect(limiter.peek('a', POLICY).allowed).toBe(false)
    time.advance(5_000)
    expect(limiter.peek('a', POLICY).allowed).toBe(true)
  })
})

describe('the loop honours the limiter', () => {
  test('a second tick inside the window is skipped, not polled', async () => {
    const time = clock(0)
    const connector = new FakePollConnector('gmail-main', 'gmail', [{ items: [], cursor: null }])
    const loop = new ConnectorLoop({
      connectors: [connector],
      now: time.now,
      flags: { connectors: true },
      rateLimits: { sources: { gmail: { calls: 1, windowMs: 60_000, minIntervalMs: 0 } } },
    })

    const first = await loop.runOnce()
    expect(first[0]?.status).toBe('polled')
    const second = await loop.runOnce()
    expect(second[0]?.status).toBe('skipped')
    expect(second[0]?.skippedReason).toBe('rate_limited')
    expect(second[0]?.retryAfterMs).toBe(60_000)
    expect(connector.requests).toHaveLength(1)

    time.advance(60_000)
    expect((await loop.runOnce())[0]?.status).toBe('polled')
  })

  test('a per-connector override limits one connector and not its sibling', async () => {
    const time = clock(0)
    const one = new FakePollConnector('gmail-one', 'gmail', [{ items: [], cursor: null }])
    const two = new FakePollConnector('gmail-two', 'gmail', [{ items: [], cursor: null }])
    const loop = new ConnectorLoop({
      connectors: [one, two],
      now: time.now,
      flags: { connectors: true },
      rateLimits: {
        connectors: {
          'gmail-one': { calls: 1, windowMs: 60_000, minIntervalMs: 0 },
          'gmail-two': { calls: 6, windowMs: 60_000, minIntervalMs: 0 },
        },
      },
    })
    await loop.runOnce()
    const second = await loop.runOnce()
    expect(second.map((report) => report.status).toSorted()).toEqual(['polled', 'skipped'])
    expect(one.requests).toHaveLength(1)
    expect(two.requests).toHaveLength(2)
  })
})
