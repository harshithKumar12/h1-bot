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
 * It is deliberately not a `*.test.ts` file: it touches the user's real
 * credential store and needs PowerShell/security, so it stays manual and
 * documented in docs/qa/RELEASE-CANDIDATE.md instead of running on every suite.
 * Nothing here prints a secret value.
 */
import { randomUUID } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { createOsSecrets, SECRET_TARGET_PREFIX } from '../packages/safety/src/index.js'

const KEY = `qa-smoke-${Date.now()}`
const SECRET = `sk-qa-smoke-${randomUUID()}`
const OVERWRITTEN = `sk-qa-overwrite-${randomUUID()}`

let failures = 0

function check(name: string, ok: boolean, detail = ''): void {
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail === '' ? '' : ` — ${detail}`}`)
  if (!ok) failures += 1
}

/** Reads the store index from the OS itself, without going through H1BOT. */
function osSaysStored(): boolean {
  const target = `${SECRET_TARGET_PREFIX}${KEY}`
  if (process.platform === 'win32') {
    const listed = spawnSync('cmdkey.exe', ['/list'], { encoding: 'utf8' })
    return `${listed.stdout ?? ''}${listed.stderr ?? ''}`.includes(target)
  }
  if (process.platform === 'darwin') {
    const found = spawnSync('security', ['find-generic-password', '-s', 'com.h1bot.secrets', '-a', KEY], {
      encoding: 'utf8',
    })
    return found.status === 0
  }
  return false
}

async function main(): Promise<void> {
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

  if (failures > 0) {
    console.error(`\n${failures} check(s) failed`)
    process.exit(1)
  }
  console.log('\nall checks passed')
}

await main()
