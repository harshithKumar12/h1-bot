import type { SecretsPort } from '@h1bot/contracts'
import { SafetyError } from '../errors.js'
import { nodeCommandRunner, type CommandRunner } from './command-runner.js'
import {
  SECRET_INDEX_ACCOUNT,
  decodeSecretValue,
  encodeSecretValue,
  validateSecretKey,
  validateSecretValue,
} from './keys.js'

export interface MacKeychainOptions {
  readonly runner?: CommandRunner
  readonly serviceName?: string
  readonly timeoutMs?: number
}

const ITEM_NOT_FOUND = 44

/**
 * Only these characters survive `security -i` parsing unchanged. Everything
 * interpolated into the interactive command line must match this: the account
 * (a validated secret name), the service, and the base64url-encoded value.
 */
const SAFE_CLI_VALUE = /^[A-Za-z0-9._:/=+-]+$/

/**
 * macOS Keychain backend for the .dmg build (checklist P14).
 *
 * Values are base64url-encoded before they reach `security`, so a pasted key
 * can never break quoting or inject flags. Writes go through `security -i`
 * (commands on stdin), never argv, because argv is visible to other processes.
 * `list()` is backed by an index item holding key names only.
 *
 * Two rules keep this honest on a real machine (the same failure family S10
 * found in the Windows store):
 *
 * 1. The command is a single newline-terminated line and every interpolated
 *    token is restricted to `SAFE_CLI_VALUE`. It is deliberately unquoted:
 *    quotes are the fragile part (an unbalanced `"` turns the rest of the line
 *    into a second command), and with this charset they are unnecessary.
 * 2. `security -i` can print a command error and still exit 0, so the exit code
 *    is not proof of a write. `writeItem` reads the item back and compares.
 */
export class MacKeychainSecrets implements SecretsPort {
  readonly backend = 'macos-keychain'
  private readonly runner: CommandRunner
  private readonly service: string
  private readonly timeoutMs: number

  constructor(options: MacKeychainOptions = {}) {
    this.runner = options.runner ?? nodeCommandRunner
    this.service = options.serviceName ?? 'com.h1bot.secrets'
    // A caller-supplied service name is interpolated into the `security -i`
    // line, so it is held to the same charset as every other token.
    if (!SAFE_CLI_VALUE.test(this.service)) {
      throw new SafetyError(
        'secret_store_failed',
        'The macOS Keychain service name contains characters that are not allowed.',
      )
    }
    this.timeoutMs = options.timeoutMs ?? 20_000
  }

  async set(key: string, value: string): Promise<void> {
    validateSecretKey(key)
    validateSecretValue(value)
    await this.writeItem(key, encodeSecretValue(value))
    await this.updateIndex(key, 'add')
  }

  async get(key: string): Promise<string | null> {
    validateSecretKey(key)
    const stored = await this.readItem(key)
    if (stored === null) return null
    return decodeSecretValue(stored)
  }

  async has(key: string): Promise<boolean> {
    return (await this.get(key)) !== null
  }

  async delete(key: string): Promise<void> {
    validateSecretKey(key)
    const result = await this.runner.run(
      'security',
      ['delete-generic-password', '-s', this.service, '-a', key],
      { timeoutMs: this.timeoutMs },
    )
    if (result.code !== 0 && result.code !== ITEM_NOT_FOUND) {
      throw new SafetyError('secret_store_failed', 'The macOS Keychain did not accept that request.')
    }
    await this.updateIndex(key, 'remove')
  }

  async list(): Promise<string[]> {
    const raw = await this.readItem(SECRET_INDEX_ACCOUNT)
    if (raw === null) return []
    let names: unknown
    try {
      names = JSON.parse(decodeSecretValue(raw))
    } catch {
      return []
    }
    if (!Array.isArray(names)) return []
    return names
      .filter((name): name is string => typeof name === 'string')
      .filter((name) => {
        try {
          validateSecretKey(name)
          return true
        } catch {
          return false
        }
      })
      .toSorted()
  }

  private async readItem(account: string): Promise<string | null> {
    const result = await this.runner.run(
      'security',
      ['find-generic-password', '-s', this.service, '-a', account, '-w'],
      { timeoutMs: this.timeoutMs },
    )
    if (result.code === ITEM_NOT_FOUND) return null
    if (result.code !== 0) {
      throw new SafetyError('secret_store_failed', 'The macOS Keychain could not be read.')
    }
    const value = result.stdout.replace(/[\r\n]+$/, '')
    return value.length === 0 ? null : value
  }

  private async writeItem(account: string, stored: string): Promise<void> {
    if (!SAFE_CLI_VALUE.test(account) || !SAFE_CLI_VALUE.test(stored)) {
      throw new SafetyError('secret_corrupt', 'The macOS Keychain value could not be encoded safely.')
    }
    // One line, unquoted, charset-restricted. `security -i` parses this the way
    // its own REPL does, so no character below can start a new command.
    const line = `add-generic-password -U -a ${account} -s ${this.service} -w ${stored}\n`
    const result = await this.runner.run('security', ['-i'], {
      input: line,
      timeoutMs: this.timeoutMs,
    })
    if (result.code !== 0) {
      throw new SafetyError('secret_store_failed', 'The macOS Keychain did not accept that request.')
    }
    // `security -i` keeps going after a failed command and can still exit 0.
    // Without this read-back a locked keychain (or a denied ACL) would look
    // like a successful write — the exact "silently broken on a real machine"
    // failure the Windows store had.
    const written = await this.readItem(account)
    if (written !== stored) {
      throw new SafetyError('secret_store_failed', 'The macOS Keychain did not accept that request.')
    }
  }

  private async updateIndex(key: string, action: 'add' | 'remove'): Promise<void> {
    let names: string[]
    try {
      names = await this.list()
    } catch (error) {
      if (action === 'remove') return
      throw error
    }
    const next = action === 'add' ? [...new Set([...names, key])] : names.filter((name) => name !== key)
    if (action === 'remove' && next.length === names.length) return
    try {
      await this.writeItem(SECRET_INDEX_ACCOUNT, encodeSecretValue(JSON.stringify(next.toSorted())))
    } catch {
      throw new SafetyError(
        'secret_index_failed',
        'The secret was stored, but the key list could not be updated.',
      )
    }
  }
}
