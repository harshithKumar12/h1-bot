/**
 * P14 manual smoke test: the real OS credential store, not a double.
 *
 * The unit suite (`packages/safety/test/secrets.test.ts`) drives every backend
 * through a fake command runner. That cannot prove the machine actually accepts
 * a write, so this script runs the production `createOsSecrets()` on the machine
 * it is invoked from:
 *
 *   bun qa/keychain-smoke.ts        (Windows: Credential Manager, macOS: Keychain)
 *
 * On macOS the script creates a throwaway keychain, makes it the default for the
 * duration, and deletes it afterwards, so a CI runner and a developer machine
 * both work without touching the login keychain. Set
 * `H1BOT_QA_USE_LOGIN_KEYCHAIN=1` to use the login keychain instead (the old
 * behaviour), and `H1BOT_QA_KEEP_KEYCHAIN=1` to leave the throwaway keychain
 * behind for debugging.
 *
 * It is deliberately not a `*.test.ts` file: it touches the user's real
 * credential store and needs PowerShell/security, so it stays manual and
 * documented in `docs/release/ACCEPTANCE.md` instead of running on every suite.
 * Nothing here prints a secret value.
 */
import { randomUUID } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import {
  MacKeychainSecrets,
  createOsSecrets,
  SECRET_TARGET_PREFIX,
} from '../packages/safety/src/index.js'

const KEY = `qa-smoke-${Date.now()}`
const SECRET = `sk-qa-smoke-${randomUUID()}`
const OVERWRITTEN = `sk-qa-overwrite-${randomUUID()}`
/**
 * A key a user could really paste. It contains everything a naive command-line
 * or quoting implementation breaks on, and it must still round-trip byte for
 * byte. Control characters are rejected by `validateSecretValue`, so this is the
 * worst legal value.
 */
const HOSTILE = `sk-qa '"$(id)"; rm -rf / && echo \`whoami\` # --flag ~ %PATH%`

let failures = 0

function check(name: string, ok: boolean, detail = ''): void {
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail === '' ? '' : ` — ${detail}`}`)
  if (!ok) failures += 1
}

function security(args: readonly string[]): ReturnType<typeof spawnSync> {
  return spawnSync('security', [...args], { encoding: 'utf8' })
}

/** Reads the store index from the OS itself, without going through H1BOT. */
function osSaysStored(): boolean {
  const target = `${SECRET_TARGET_PREFIX}${KEY}`
  if (process.platform === 'win32') {
    const listed = spawnSync('cmdkey.exe', ['/list'], { encoding: 'utf8' })
    return `${listed.stdout ?? ''}${listed.stderr ?? ''}`.includes(target)
  }
  if (process.platform === 'darwin') {
    const found = security(['find-generic-password', '-s', 'com.h1bot.secrets', '-a', KEY])
    return found.status === 0
  }
  return false
}

/** The value the Keychain holds, bypassing H1BOT (macOS only). */
function osReadback(): string | null {
  if (process.platform !== 'darwin') return null
  const found = security(['find-generic-password', '-s', 'com.h1bot.secrets', '-a', KEY, '-w'])
  if (found.status !== 0) return null
  return String(found.stdout ?? '').replace(/[\r\n]+$/, '')
}

function listKeychains(): string[] {
  const listed = security(['list-keychains', '-d', 'user'])
  return String(listed.stdout ?? '')
    .split(/\r?\n/)
    .map((line) => line.trim().replace(/^"|"$/g, ''))
    .filter((line) => line.length > 0)
}

function defaultKeychain(): string | null {
  const found = security(['default-keychain', '-d', 'user'])
  const value = String(found.stdout ?? '').trim().replace(/^"|"$/g, '')
  return found.status === 0 && value.length > 0 ? value : null
}

interface KeychainSandbox {
  readonly path: string | null
  dispose(): void
}

/**
 * macOS only. A throwaway keychain keeps the smoke run isolated: CI runners and
 * developer machines both get the same starting state, and a failed run cannot
 * leave an item in the login keychain.
 */
function createMacKeychainSandbox(): KeychainSandbox {
  if (process.platform !== 'darwin') return { path: null, dispose: () => undefined }

  if (process.env.H1BOT_QA_USE_LOGIN_KEYCHAIN === '1') {
    console.log('keychain: login keychain (H1BOT_QA_USE_LOGIN_KEYCHAIN=1)')
    return { path: null, dispose: () => undefined }
  }

  const dir = mkdtempSync(path.join(tmpdir(), 'h1bot-qa-keychain-'))
  const keychain = path.join(dir, 'qa.keychain-db')
  const password = randomUUID()
  const before = { search: listKeychains(), default: defaultKeychain() }
  const keep = process.env.H1BOT_QA_KEEP_KEYCHAIN === '1'

  const created = security(['create-keychain', '-p', password, keychain])
  if (created.status !== 0) {
    rmSync(dir, { recursive: true, force: true })
    throw new Error(
      `security create-keychain failed: ${String(created.stderr ?? '').trim()}\n` +
        'Set H1BOT_QA_USE_LOGIN_KEYCHAIN=1 to run against the login keychain instead.',
    )
  }

  const unlock = security(['unlock-keychain', '-p', password, keychain])
  if (unlock.status !== 0) {
    security(['delete-keychain', keychain])
    rmSync(dir, { recursive: true, force: true })
    throw new Error(`security unlock-keychain failed: ${String(unlock.stderr ?? '').trim()}`)
  }
  security(['set-keychain-settings', '-lut', '21600', keychain])
  security(['list-keychains', '-d', 'user', '-s', keychain, ...before.search])
  const madeDefault = security(['default-keychain', '-s', keychain])
  if (madeDefault.status !== 0) {
    security(['list-keychains', '-d', 'user', '-s', ...before.search])
    security(['delete-keychain', keychain])
    rmSync(dir, { recursive: true, force: true })
    throw new Error(
      `security default-keychain failed: ${String(madeDefault.stderr ?? '').trim()}`,
    )
  }
  console.log(`keychain: throwaway ${keychain}`)

  let disposed = false
  return {
    path: keychain,
    dispose(): void {
      if (disposed) return
      disposed = true
      if (keep) {
        console.log(`keychain: kept at ${keychain} (H1BOT_QA_KEEP_KEYCHAIN=1)`)
        return
      }
      if (before.search.length > 0) security(['list-keychains', '-d', 'user', '-s', ...before.search])
      if (before.default !== null) security(['default-keychain', '-s', before.default])
      security(['delete-keychain', keychain])
      rmSync(dir, { recursive: true, force: true })
      console.log('keychain: throwaway removed')
    },
  }
}

async function main(): Promise<void> {
  if (process.platform !== 'win32' && process.platform !== 'darwin') {
    console.error('This smoke test only runs on Windows and macOS.')
    process.exit(2)
  }

  const sandbox = createMacKeychainSandbox()
  try {
    const store = createOsSecrets()
    console.log(`backend: ${store.backend}`)
    check('the platform has a real credential store', store.backend !== 'memory')

    let wrote = false
    try {
      await store.set(KEY, SECRET)
      wrote = true
      check('set() is accepted by the OS store', true)
      check('get() returns the exact value', (await store.get(KEY)) === SECRET)
      check('has() reports the key', (await store.has(KEY)) === true)
      check('list() includes the key', (await store.list()).includes(KEY))
      check('the OS sees the item, not a file', osSaysStored())

      await store.set(KEY, OVERWRITTEN)
      check('set() overwrites in place', (await store.get(KEY)) === OVERWRITTEN)
      check('the old value is gone', (await store.get(KEY)) !== SECRET)
      check('the key appears once in list()', (await store.list()).filter((name) => name === KEY).length === 1)

      // The quoting/command-line regression: a real pasted key with quotes,
      // `$()`, backticks, `;`, `&&`, `#`, `~` and `%VAR%` must round-trip and
      // must not appear raw in the OS item.
      await store.set(KEY, HOSTILE)
      check('a hostile pasted value round-trips exactly', (await store.get(KEY)) === HOSTILE)
      if (process.platform === 'darwin') {
        const raw = osReadback()
        check('the Keychain holds the encoded form', raw !== null && raw.startsWith('h1b1.'))
        check('the raw value is not stored in plaintext', raw !== null && !raw.includes(HOSTILE))
      }
    } catch (error) {
      check('the credential store round-trip works', false, (error as Error).message)
    }

    if (wrote) {
      await store.delete(KEY)
      check('delete() removes the value', (await store.get(KEY)) === null)
      check('has() is false after delete', (await store.has(KEY)) === false)
      check('list() no longer includes the key', (await store.list()).includes(KEY) === false)
      check('the OS no longer holds the item', osSaysStored() === false)
    }

    let refused = false
    try {
      createOsSecrets({ platform: 'linux' })
    } catch (error) {
      refused = (error as { code?: string }).code === 'secret_store_unavailable'
    }
    check('unsupported platforms are refused, not downgraded', refused)

    if (process.platform === 'darwin') {
      let refusedService = false
      try {
        const hostile = new MacKeychainSecrets({
          serviceName: 'com.h1bot.secrets"; delete-generic-password -s x -a y; "',
        })
        refusedService = hostile.backend !== 'macos-keychain'
      } catch (error) {
        refusedService = (error as { safetyCode?: string }).safetyCode === 'secret_store_failed'
      }
      check('a hostile service name is refused before security runs', refusedService)
    }
  } finally {
    sandbox.dispose()
  }

  if (failures > 0) {
    console.error(`\n${failures} check(s) failed`)
    process.exit(1)
  }
  console.log('\nall checks passed')
}

await main()
