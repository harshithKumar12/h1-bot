import { execFile } from 'node:child_process'
import { rm, stat } from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'

/**
 * macOS notarization hook (K2). Run by electron-builder as `afterSign`.
 *
 * Credentials are placeholders until the release owner adds the repository
 * secrets; with none present the hook logs one line and leaves the unsigned /
 * signed-but-not-notarized build in place. `H1BOT_REQUIRE_NOTARIZE=1` turns a
 * missing credential into a hard failure so CI cannot silently ship an
 * un-notarized prod build.
 *
 * The password is never printed, never included in a thrown error, and is only
 * passed to `notarytool` when the keychain-profile form is not available.
 */

const run = promisify(execFile)

/** Which credential shape the environment provides, if any. */
export function notarizeConfig(env = process.env) {
  if (env.H1BOT_SKIP_NOTARIZE === '1') return null

  const profile = env.APPLE_KEYCHAIN_PROFILE?.trim()
  if (profile) return { kind: 'keychain', profile }

  const appleId = env.APPLE_ID?.trim()
  const password = env.APPLE_APP_SPECIFIC_PASSWORD?.trim()
  const teamId = env.APPLE_TEAM_ID?.trim()
  if (appleId && password && teamId) return { kind: 'apple-id', appleId, password, teamId }

  const keyPath = env.APPLE_API_KEY?.trim()
  const keyId = env.APPLE_API_KEY_ID?.trim()
  const issuer = env.APPLE_API_ISSUER?.trim()
  if (keyPath && keyId && issuer) return { kind: 'api-key', keyPath, keyId, issuer }

  return null
}

/** Arguments for `xcrun notarytool`; exported so the shape is testable. */
export function notarizeArgs(archivePath, config) {
  const args = ['notarytool', 'submit', archivePath, '--wait', '--output-format', 'json']
  if (config.kind === 'keychain') args.push('--keychain-profile', config.profile)
  if (config.kind === 'apple-id') {
    args.push('--apple-id', config.appleId, '--password', config.password, '--team-id', config.teamId)
  }
  if (config.kind === 'api-key') {
    args.push('--key', config.keyPath, '--key-id', config.keyId, '--issuer', config.issuer)
  }
  return args
}

/** `notarytool --output-format json` reports `{ status, id, message }`. */
export function notaryStatus(stdout) {
  try {
    const parsed = JSON.parse(stdout)
    if (typeof parsed !== 'object' || parsed === null) return { status: 'unknown', id: null, message: '' }
    return {
      status: typeof parsed.status === 'string' ? parsed.status : 'unknown',
      id: typeof parsed.id === 'string' ? parsed.id : null,
      message: typeof parsed.message === 'string' ? parsed.message : '',
    }
  } catch {
    return { status: 'unknown', id: null, message: '' }
  }
}

export default async function afterSign(context) {
  if (context.electronPlatformName !== 'darwin') return

  const config = notarizeConfig(process.env)
  if (config === null) {
    if (process.env.H1BOT_REQUIRE_NOTARIZE === '1') {
      throw new Error(
        'Notarization required (H1BOT_REQUIRE_NOTARIZE=1) but no APPLE_ID/APPLE_APP_SPECIFIC_PASSWORD/APPLE_TEAM_ID, APPLE_API_KEY or APPLE_KEYCHAIN_PROFILE is set',
      )
    }
    console.log('[h1bot] notarization skipped: no Apple credentials in the environment')
    return
  }

  const appName = `${context.packager.appInfo.productFilename}.app`
  const appPath = path.join(context.appOutDir, appName)
  const archivePath = path.join(context.appOutDir, `${context.packager.appInfo.productFilename}.zip`)

  await stat(appPath)
  await run('ditto', ['-c', '-k', '--keepParent', appPath, archivePath])

  try {
    const { stdout } = await run('xcrun', notarizeArgs(archivePath, config))
    const status = notaryStatus(stdout)
    if (status.status !== 'Accepted') {
      // The submission id is safe to print; it contains no credentials.
      throw new Error(`notarytool returned ${status.status}${status.id ? ` (id ${status.id})` : ''}`)
    }
    await run('xcrun', ['stapler', 'staple', appPath])
  } catch (error) {
    // Never rethrow the raw error: execFile's message can contain argv.
    const detail = error instanceof Error ? error.message.split('\n')[0] : 'unknown error'
    throw new Error(`Notarization failed: ${detail}`, { cause: error })
  } finally {
    await rm(archivePath, { force: true })
  }
}
