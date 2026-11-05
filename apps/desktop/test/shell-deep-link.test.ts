import { describe, expect, it } from 'vitest'
import {
  buildDeepLink,
  findDeepLink,
  normalizePairingCode,
  parseDeepLink,
  toPairRequest,
} from '../src/shell/deep-link'

describe('deep-link hand-off (K3)', () => {
  it('parses the pair and auth forms, normalising the code', () => {
    expect(parseDeepLink('h1bot://pair?code=abcd2345')).toEqual({
      kind: 'pair',
      code: 'ABCD2345',
      state: null,
    })
    expect(parseDeepLink('h1bot://pair/complete?code=ABCD2345&state=abc-123')).toEqual({
      kind: 'pair',
      code: 'ABCD2345',
      state: 'abc-123',
    })
    expect(parseDeepLink('h1bot://auth?code=ABCD2345')).toEqual({
      kind: 'auth',
      code: 'ABCD2345',
      state: null,
    })
    expect(parseDeepLink('h1bot://auth/callback?code=ABCD2345')).toEqual({
      kind: 'auth',
      code: 'ABCD2345',
      state: null,
    })
  })

  it('accepts the code shapes both the contract and the local mock issue', () => {
    // S2's generator alphabet...
    expect(normalizePairingCode('ab2cdefg')).toBe('AB2CDEFG')
    // ...and the contracts' `InMemoryPairing` default (8 uppercase hex).
    expect(normalizePairingCode('deadbeef')).toBe('DEADBEEF')
    expect(normalizePairingCode(' 1234ABCD ')).toBe('1234ABCD')
    expect(normalizePairingCode('AB')).toBeNull()
    expect(normalizePairingCode('AB$C')).toBeNull()
    expect(normalizePairingCode('A'.repeat(65))).toBeNull()
    expect(normalizePairingCode(1234)).toBeNull()
  })

  it('rejects every URL that is not a well-formed h1bot hand-off', () => {
    const rejected = [
      'https://h1bot.app/pair?code=ABCD2345',
      'file:///etc/passwd',
      'javascript:alert(1)',
      'h1bot://pair?code=AB$C',
      'h1bot://pair?code=NO-PE',
      'h1bot://unknown?code=ABCD2345',
      'h1bot://pair/other?code=ABCD2345',
      'h1bot://pair?code=ABCD2345&code=EFGH6789',
      'h1bot://pair?code=ABCD2345&state=one&state=two',
      'h1bot://pair?code=ABCD2345&state=bad%20state',
      'h1bot://user:pass@pair?code=ABCD2345',
      'h1bot://pair:8080?code=ABCD2345',
      'h1bot://pair',
      'not a url',
      `h1bot://pair?code=${'A'.repeat(3000)}`,
    ]
    for (const url of rejected) expect(parseDeepLink(url), url).toBeNull()
  })

  it('round-trips buildDeepLink and refuses to build an invalid link', () => {
    const link = buildDeepLink('pair', 'abcd2345', 'abc-123')
    expect(link).toBe('h1bot://pair?code=ABCD2345&state=abc-123')
    expect(parseDeepLink(link)).toEqual({ kind: 'pair', code: 'ABCD2345', state: 'abc-123' })
    expect(() => buildDeepLink('pair', 'AB')).toThrow('Invalid pairing code')
  })

  it('finds the hand-off inside a Windows second-launch argv', () => {
    expect(findDeepLink(['H1BOT.exe', '--allow-file-access', 'h1bot://pair?code=abcd2345'])).toBe(
      'h1bot://pair?code=abcd2345',
    )
    expect(findDeepLink(['H1BOT.exe', 'h1bot://pair?code=bad$', 'h1bot://auth?code=abcd2345'])).toBe(
      'h1bot://auth?code=abcd2345',
    )
    expect(findDeepLink(['H1BOT.exe', '--no-sandbox'])).toBeNull()
  })

  it('builds the contract PairRequest shape only for a pair hand-off', () => {
    const payload = parseDeepLink('h1bot://pair?code=abcd2345')
    expect(payload).not.toBeNull()
    if (payload === null) return
    expect(toPairRequest(payload, { deviceName: '  Studio Mac ', platform: ' darwin ' })).toEqual({
      code: 'ABCD2345',
      deviceName: 'Studio Mac',
      platform: 'darwin',
    })
    expect(toPairRequest(payload, { deviceName: '   ', platform: 'win32' })).toBeNull()
    expect(toPairRequest(payload, { deviceName: 'PC', platform: '' })?.platform).toBe('unknown')

    const auth = parseDeepLink('h1bot://auth?code=abcd2345')
    expect(auth).not.toBeNull()
    if (auth === null) return
    expect(toPairRequest(auth, { deviceName: 'PC', platform: 'win32' })).toBeNull()
  })
})
