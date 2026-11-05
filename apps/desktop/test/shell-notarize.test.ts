import { afterEach, describe, expect, it, vi } from 'vitest'
import afterSign, { notarizeArgs, notarizeConfig, notaryStatus } from '../scripts/notarize.mjs'

const saved = { ...process.env }

afterEach(() => {
  process.env = { ...saved }
  vi.restoreAllMocks()
})

function clearAppleEnv(): void {
  for (const key of [
    'APPLE_ID',
    'APPLE_APP_SPECIFIC_PASSWORD',
    'APPLE_TEAM_ID',
    'APPLE_API_KEY',
    'APPLE_API_KEY_ID',
    'APPLE_API_ISSUER',
    'APPLE_KEYCHAIN_PROFILE',
    'H1BOT_SKIP_NOTARIZE',
    'H1BOT_REQUIRE_NOTARIZE',
  ]) {
    delete process.env[key]
  }
}

describe('macOS notarization hook (K2)', () => {
  it('picks the credential shape from the environment and never needs all three', () => {
    clearAppleEnv()
    expect(notarizeConfig(process.env)).toBeNull()

    expect(notarizeConfig({ H1BOT_SKIP_NOTARIZE: '1', APPLE_ID: 'a' })).toBeNull()

    expect(
      notarizeConfig({
        APPLE_KEYCHAIN_PROFILE: 'h1bot-notary',
      }),
    ).toEqual({ kind: 'keychain', profile: 'h1bot-notary' })

    expect(
      notarizeConfig({
        APPLE_ID: ' dev@example.com ',
        APPLE_APP_SPECIFIC_PASSWORD: ' abcd-efgh ',
        APPLE_TEAM_ID: ' TEAM123 ',
      }),
    ).toEqual({ kind: 'apple-id', appleId: 'dev@example.com', password: 'abcd-efgh', teamId: 'TEAM123' })

    expect(
      notarizeConfig({
        APPLE_API_KEY: '/secrets/AuthKey.p8',
        APPLE_API_KEY_ID: 'KEY123',
        APPLE_API_ISSUER: 'issuer-uuid',
      }),
    ).toEqual({ kind: 'api-key', keyPath: '/secrets/AuthKey.p8', keyId: 'KEY123', issuer: 'issuer-uuid' })
  })

  it('never puts an incomplete credential set on the command line', () => {
    expect(notarizeConfig({ APPLE_ID: 'dev@example.com' })).toBeNull()
    expect(notarizeConfig({ APPLE_ID: 'dev@example.com', APPLE_TEAM_ID: 'T' })).toBeNull()
    expect(notarizeConfig({ APPLE_API_KEY: '/key.p8' })).toBeNull()
  })

  it('builds notarytool arguments for each credential shape', () => {
    expect(notarizeArgs('/tmp/app.zip', { kind: 'keychain', profile: 'p' })).toEqual([
      'notarytool',
      'submit',
      '/tmp/app.zip',
      '--wait',
      '--output-format',
      'json',
      '--keychain-profile',
      'p',
    ])
    expect(
      notarizeArgs('/tmp/app.zip', {
        kind: 'apple-id',
        appleId: 'dev@example.com',
        password: 'pw',
        teamId: 'TEAM',
      }),
    ).toContain('--apple-id')
    expect(
      notarizeArgs('/tmp/app.zip', { kind: 'api-key', keyPath: '/k.p8', keyId: 'K', issuer: 'I' }),
    ).toEqual(expect.arrayContaining(['--key', '/k.p8', '--key-id', 'K', '--issuer', 'I']))
  })

  it('reads the notarytool status without trusting the shape', () => {
    expect(notaryStatus('{"status":"Accepted","id":"abc"}')).toEqual({
      status: 'Accepted',
      id: 'abc',
      message: '',
    })
    expect(notaryStatus('{"status":"Invalid"}').status).toBe('Invalid')
    expect(notaryStatus('not json')).toEqual({ status: 'unknown', id: null, message: '' })
    expect(notaryStatus('null')).toEqual({ status: 'unknown', id: null, message: '' })
  })

  it('does nothing for non-macOS output', async () => {
    clearAppleEnv()
    process.env.H1BOT_REQUIRE_NOTARIZE = '1'
    await expect(afterSign({ electronPlatformName: 'win32' })).resolves.toBeUndefined()
  })

  it('skips cleanly when the Apple secrets are not configured', async () => {
    clearAppleEnv()
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined)
    await afterSign({ electronPlatformName: 'darwin', appOutDir: '/tmp/out', packager: {} })
    expect(log).toHaveBeenCalledWith(expect.stringContaining('notarization skipped'))
  })

  it('fails loudly when a required notarization has no credentials', async () => {
    clearAppleEnv()
    process.env.H1BOT_REQUIRE_NOTARIZE = '1'
    vi.spyOn(console, 'log').mockImplementation(() => undefined)
    await expect(
      afterSign({ electronPlatformName: 'darwin', appOutDir: '/tmp/out', packager: {} }),
    ).rejects.toThrow(/no APPLE_ID/)
  })
})
