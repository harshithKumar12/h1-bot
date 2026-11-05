import { describe, expect, test } from 'bun:test'
import { resolveClientIp } from '../src/http/client-ip.js'

const PEER = '198.51.100.7'

describe('resolveClientIp', () => {
  test('without trusted proxies the socket peer is the only source', () => {
    expect(resolveClientIp({ forwardedFor: '1.2.3.4', peerAddress: PEER, trustedProxyHops: 0 })).toBe(PEER)
    expect(resolveClientIp({ forwardedFor: '1.2.3.4, 5.6.7.8', peerAddress: PEER, trustedProxyHops: 0 })).toBe(PEER)
    expect(resolveClientIp({ forwardedFor: null, peerAddress: PEER, trustedProxyHops: 0 })).toBe(PEER)
    expect(resolveClientIp({ forwardedFor: '1.2.3.4', peerAddress: null, trustedProxyHops: 0 })).toBeNull()
  })

  test('one trusted hop uses the last forwarded entry (the proxy appends the caller)', () => {
    expect(resolveClientIp({ forwardedFor: '203.0.113.5', peerAddress: '10.0.0.1', trustedProxyHops: 1 })).toBe(
      '203.0.113.5',
    )
    expect(
      resolveClientIp({ forwardedFor: '203.0.113.99, 203.0.113.5', peerAddress: '10.0.0.1', trustedProxyHops: 1 }),
    ).toBe('203.0.113.5')
  })

  test('two trusted hops skip the last entry, so our own proxy cannot be impersonated', () => {
    expect(
      resolveClientIp({
        forwardedFor: '203.0.113.99, 203.0.113.5, 10.0.0.2',
        peerAddress: '10.0.0.1',
        trustedProxyHops: 2,
      }),
    ).toBe('203.0.113.5')
  })

  test('a chain shorter than the hop count falls back to the peer', () => {
    expect(resolveClientIp({ forwardedFor: '203.0.113.5', peerAddress: PEER, trustedProxyHops: 2 })).toBe(PEER)
    expect(resolveClientIp({ forwardedFor: '', peerAddress: PEER, trustedProxyHops: 1 })).toBe(PEER)
    expect(resolveClientIp({ forwardedFor: null, peerAddress: PEER, trustedProxyHops: 1 })).toBe(PEER)
    expect(resolveClientIp({ forwardedFor: ' , ', peerAddress: PEER, trustedProxyHops: 1 })).toBe(PEER)
  })

  test('blank and padded entries are ignored when counting from the right', () => {
    expect(
      resolveClientIp({
        forwardedFor: ' 203.0.113.5 , , 10.0.0.2 ',
        peerAddress: '10.0.0.1',
        trustedProxyHops: 2,
      }),
    ).toBe('203.0.113.5')
  })

  test('a nonsensical hop count is treated as no proxy trust', () => {
    for (const trustedProxyHops of [-1, 1.5, Number.NaN]) {
      expect(resolveClientIp({ forwardedFor: '1.2.3.4', peerAddress: PEER, trustedProxyHops })).toBe(PEER)
    }
  })
})
