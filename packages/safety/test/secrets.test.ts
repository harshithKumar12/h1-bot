import { describe, expect, test } from 'bun:test'
import type { CommandRunOptions, CommandRunResult, CommandRunner } from '../src/secrets/command-runner.js'
import {
  decodeSecretValue,
  encodeSecretValue,
  validateSecretKey,
  validateSecretValue,
} from '../src/secrets/keys.js'
import { MacKeychainSecrets } from '../src/secrets/macos.js'
import { InMemorySecretStore } from '../src/secrets/memory.js'
import { createOsSecrets, isSecretStorePlatform } from '../src/secrets/os.js'
import { RedactingSecrets } from '../src/secrets/redacting.js'
import { WindowsCredentialManagerSecrets } from '../src/secrets/windows.js'
import { Redactor } from '../src/redaction/redactor.js'
import { SafetyError } from '../src/errors.js'

const SECRET = 'sk-ant-api03-super-secret-value-0123456789'

interface RecordedCall {
  readonly command: string
  readonly args: readonly string[]
  readonly input?: string
}

function ok(stdout = '', code = 0): CommandRunResult {
  return { code, stdout, stderr: '', timedOut: false, truncated: false }
}

/**
 * The production script reads its request from stdin as JSON; the script text
 * itself arrives base64-encoded in argv so Windows PowerShell parses it whole.
 */
function parsePayload(input: string): { op: string; key: string; value?: string } | null {
  try {
    const parsed = JSON.parse(input) as { op?: unknown; key?: unknown }
    if (typeof parsed.op !== 'string' || typeof parsed.key !== 'string') return null
    return parsed as { op: string; key: string; value?: string }
  } catch {
    return null
  }
}

/** The decoded script a real `powershell.exe -EncodedCommand` would run. */
function decodeScript(args: readonly string[]): string {
  const index = args.indexOf('-EncodedCommand')
  const encoded = index === -1 ? '' : (args[index + 1] ?? '')
  return Buffer.from(encoded, 'base64').toString('utf16le')
}

/** Emulates the PowerShell script by reading the JSON payload it receives. */
class FakeWindowsRunner implements CommandRunner {
  readonly calls: RecordedCall[] = []
  readonly store = new Map<string, string>()
  failNext = false
  brokenJson = false

  async run(command: string, args: readonly string[], options: CommandRunOptions = {}): Promise<CommandRunResult> {
    this.calls.push({ command, args: [...args], ...(options.input ? { input: options.input } : {}) })
    if (this.failNext) return ok('', 1)
    if (this.brokenJson) return ok('not json at all')
    const payload = parsePayload(options.input ?? '')
    if (payload === null) return ok('{"ok":false}', 4)
    switch (payload.op) {
      case 'set':
        this.store.set(payload.key, String(payload.value))
        return ok('{"ok":true}')
      case 'get':
        return ok(JSON.stringify({ ok: true, value: this.store.get(payload.key) ?? null }))
      case 'delete':
        this.store.delete(payload.key)
        return ok('{"ok":true}')
      case 'list':
        return ok(JSON.stringify({ ok: true, names: [...this.store.keys()] }))
      default:
        return ok('{"ok":false}', 3)
    }
  }

  get allText(): string {
    return this.calls.map((call) => `${call.command} ${call.args.join(' ')} ${call.input ?? ''}`).join('\n')
  }
}

describe('secret key and value validation', () => {
  test('accepts canonical keys', () => {
    expect(validateSecretKey('model.deepseek.apiKey')).toBe('model.deepseek.apiKey')
    expect(validateSecretKey('device.token')).toBe('device.token')
    expect(validateSecretKey('account.refreshToken')).toBe('account.refreshToken')
  })

  test('rejects hostile keys', () => {
    for (const key of ['', 'a b', 'a/b', '../x', '__proto__', '__index__', 'x..y', 'a'.repeat(129)]) {
      expect(() => validateSecretKey(key)).toThrow(SafetyError)
    }
  })

  test('rejects empty, control-laden and oversized values', () => {
    expect(() => validateSecretValue('')).toThrow(SafetyError)
    expect(() => validateSecretValue('a\nb')).toThrow(SafetyError)
    expect(() => validateSecretValue('a\u0000b')).toThrow(SafetyError)
    expect(() => validateSecretValue('a'.repeat(5000))).toThrow(SafetyError)
    expect(validateSecretValue('a b:c/\\d')).toBe('a b:c/\\d')
  })

  test('encode/decode round-trips and never leaks the raw value', () => {
    const encoded = encodeSecretValue(SECRET)
    expect(encoded.startsWith('h1b1.')).toBe(true)
    expect(encoded).not.toContain(SECRET)
    expect(encoded).toMatch(/^h1b1\.[A-Za-z0-9_-]+$/)
    expect(decodeSecretValue(encoded)).toBe(SECRET)
  })

  test('decode rejects a corrupt payload', () => {
    expect(() => decodeSecretValue('h1b1.!!!')).toThrow(SafetyError)
    // A value written before the prefix existed passes through.
    expect(decodeSecretValue('legacy-value')).toBe('legacy-value')
  })
})

describe('Windows Credential Manager backend', () => {
  test('stores, reads, lists and deletes without exposing the secret', async () => {
    const runner = new FakeWindowsRunner()
    const store = new WindowsCredentialManagerSecrets({ runner })

    await store.set('model.deepseek.apiKey', SECRET)
    expect(runner.store.get('model.deepseek.apiKey')).toBe(encodeSecretValue(SECRET))
    expect(runner.allText).not.toContain(SECRET)

    expect(await store.get('model.deepseek.apiKey')).toBe(SECRET)
    expect(await store.has('model.deepseek.apiKey')).toBe(true)
    expect(await store.list()).toEqual(['model.deepseek.apiKey'])
    expect(runner.allText).not.toContain(SECRET)

    await store.delete('model.deepseek.apiKey')
    expect(await store.get('model.deepseek.apiKey')).toBeNull()
    expect(await store.has('model.deepseek.apiKey')).toBe(false)
    expect(await store.list()).toEqual([])
  })

  test('passes the script as -EncodedCommand and the request on stdin', async () => {
    const runner = new FakeWindowsRunner()
    const store = new WindowsCredentialManagerSecrets({ runner })
    await store.set('a.b', 'value-123456')
    const call = runner.calls[0]
    expect(call?.command).toBe('powershell.exe')
    expect(call?.args).toContain('-NoProfile')
    expect(call?.args).toContain('-EncodedCommand')
    expect(call?.args.join(' ')).not.toContain('value-123456')
    expect(parsePayload(call?.input ?? '')).toEqual({ op: 'set', key: 'a.b', value: encodeSecretValue('value-123456') })
  })

  test('sends one encoded script, because -Command - drops multi-line blocks', async () => {
    // `powershell -Command -` executes stdin line by line: a multi-line
    // try/switch was silently discarded and every credential operation failed
    // on a real machine. The whole script must travel as a single argument.
    const runner = new FakeWindowsRunner()
    const store = new WindowsCredentialManagerSecrets({ runner })
    await store.set('a.b', 'value-123456')
    const script = decodeScript(runner.calls[0]?.args ?? [])
    expect(script).toContain('$ErrorActionPreference')
    expect(script).toContain('Add-Type -TypeDefinition')
    expect(script).toContain('switch ($op)')
    expect(script).toContain('try {')
    expect(script).toContain("ReadToEnd() | ConvertFrom-Json")
    expect(script).not.toContain('value-123456')
    const decoded = [...script.matchAll(/FromBase64String\('([A-Za-z0-9+/=]+)'\)/g)]
      .map((match) => Buffer.from(match[1] ?? '', 'base64').toString('utf8'))
      .filter((text) => text.includes('public static class H1Cred'))
    expect(decoded).toHaveLength(1)
  })

  test('reports a failed or malformed credential store call', async () => {
    const runner = new FakeWindowsRunner()
    const store = new WindowsCredentialManagerSecrets({ runner })
    runner.failNext = true
    await expect(store.set('a.b', 'value-123456')).rejects.toMatchObject({
      safetyCode: 'secret_store_failed',
    })
    runner.failNext = false
    runner.brokenJson = true
    await expect(store.get('a.b')).rejects.toMatchObject({ safetyCode: 'secret_store_failed' })
  })

  test('filters invalid names out of list()', async () => {
    const runner = new FakeWindowsRunner()
    const store = new WindowsCredentialManagerSecrets({ runner })
    runner.store.set('good', encodeSecretValue('v'))
    runner.store.set('bad/name', encodeSecretValue('v'))
    runner.store.set('..', encodeSecretValue('v'))
    expect(await store.list()).toEqual(['good'])
  })

  test('validates before running a helper process', async () => {
    const runner = new FakeWindowsRunner()
    const store = new WindowsCredentialManagerSecrets({ runner })
    await expect(store.set('bad key', 'value')).rejects.toBeInstanceOf(SafetyError)
    expect(runner.calls).toHaveLength(0)
  })

  test('treats an empty stored value as absent', async () => {
    const runner = new FakeWindowsRunner()
    const store = new WindowsCredentialManagerSecrets({ runner })
    runner.store.set('empty', '')
    expect(await store.get('empty')).toBeNull()
  })
})

describe('macOS Keychain backend', () => {
  class FakeSecurityRunner implements CommandRunner {
    readonly calls: RecordedCall[] = []
    readonly items = new Map<string, string>()

    async run(command: string, args: readonly string[]): Promise<CommandRunResult> {
      this.calls.push({ command, args: [...args] })
      if (command !== 'security') return ok('', 1)
      if (args[0] === '-i') return ok('')
      if (args[0] === 'find-generic-password') {
        const account = args[args.indexOf('-a') + 1] ?? ''
        const service = args[args.indexOf('-s') + 1] ?? ''
        const value = this.items.get(`${service}/${account}`)
        if (value === undefined) return ok('', 44)
        return ok(`${value}\n`)
      }
      if (args[0] === 'delete-generic-password') {
        const account = args[args.indexOf('-a') + 1] ?? ''
        const service = args[args.indexOf('-s') + 1] ?? ''
        this.items.delete(`${service}/${account}`)
        return ok('')
      }
      return ok('', 2)
    }

    readonly allText = (): string =>
      this.calls.map((call) => `${call.command} ${call.args.join(' ')}`).join('\n')
  }

  function fakeSecurity() {
    const inner = new FakeSecurityRunner()
    const runner: CommandRunner = {
      async run(command, args, options) {
        if (args[0] === '-i') {
          inner.calls.push({ command, args: [...args], ...(options?.input ? { input: options.input } : {}) })
          const line = options?.input ?? ''
          const match = /^add-generic-password -U -a (\S+) -s (\S+) -w (\S+)\n$/.exec(line)
          if (!match) return ok('', 2)
          inner.items.set(`${match[2]}/${match[1]}`, match[3] ?? '')
          return ok('')
        }
        return inner.run(command, args)
      },
    }
    return { runner, inner }
  }

  test('round-trips through security items and the index', async () => {
    const { runner, inner } = fakeSecurity()
    const store = new MacKeychainSecrets({ runner })
    await store.set('model.deepseek.apiKey', SECRET)
    expect(await store.get('model.deepseek.apiKey')).toBe(SECRET)
    expect(await store.list()).toEqual(['model.deepseek.apiKey'])
    expect(inner.allText()).not.toContain(SECRET)

    await store.delete('model.deepseek.apiKey')
    expect(await store.get('model.deepseek.apiKey')).toBeNull()
    expect(await store.list()).toEqual([])
  })

  test('a missing key is null, not an error', async () => {
    const { runner } = fakeSecurity()
    const store = new MacKeychainSecrets({ runner })
    expect(await store.get('absent.key')).toBeNull()
    expect(await store.has('absent.key')).toBe(false)
    expect(await store.list()).toEqual([])
  })

  test('writes through stdin, never argv', async () => {
    const { runner, inner } = fakeSecurity()
    const store = new MacKeychainSecrets({ runner })
    await store.set('a.b', 'value-123456')
    const writes = inner.calls.filter((call) => call.args[0] === '-i')
    expect(writes.length).toBeGreaterThan(0)
    for (const call of writes) {
      expect(call.args.join(' ')).not.toContain('value-123456')
      expect(call.input).toBeDefined()
    }
  })

  test('a failed delete is reported', async () => {
    const runner: CommandRunner = {
      async run() {
        return ok('', 1)
      },
    }
    const store = new MacKeychainSecrets({ runner })
    await expect(store.delete('a.b')).rejects.toMatchObject({ safetyCode: 'secret_store_failed' })
  })

  test('rejects a service name that could continue the security -i command', () => {
    const { runner } = fakeSecurity()
    for (const serviceName of [
      'com.h1bot.secrets"; delete-generic-password -s x -a y; "',
      'com.h1bot secrets',
      'com.h1bot.secrets\nadd-generic-password',
      'com.h1bot.secrets$(id)',
    ]) {
      expect(() => new MacKeychainSecrets({ runner, serviceName })).toThrow(
        expect.objectContaining({ safetyCode: 'secret_store_failed' }),
      )
    }
  })

  test('a silent security -i failure is a failed write, not a success', async () => {
    // `security -i` continues after a failed command and can exit 0. A locked
    // keychain must not look like a stored secret; the read-back catches it.
    const runner: CommandRunner = {
      async run(_command, args) {
        if (args[0] === '-i') return ok('')
        if (args[0] === 'find-generic-password') return ok('', 44)
        return ok('')
      },
    }
    const store = new MacKeychainSecrets({ runner })
    await expect(store.set('a.b', 'value-123456')).rejects.toMatchObject({
      safetyCode: 'secret_store_failed',
    })
  })

  test('a hostile pasted value becomes one unquoted base64url token', async () => {
    const { runner, inner } = fakeSecurity()
    const store = new MacKeychainSecrets({ runner })
    const hostile = `sk-'"$(id)"; rm -rf / && echo \`whoami\` # --flag`
    await store.set('a.b', hostile)

    const write = inner.calls.find(
      (call) => call.args[0] === '-i' && (call.input ?? '').includes('add-generic-password'),
    )
    expect(write?.input).toBeDefined()
    // Exactly one command line: a newline inside the value would be a second command.
    expect((write?.input ?? '').trimEnd().split('\n')).toHaveLength(1)
    // No quoting layer to escape, and none of the raw value's metacharacters.
    expect(write?.input).not.toContain('"')
    expect(write?.input).not.toContain('$(id)')
    expect(write?.input).not.toContain('rm -rf')
    expect(write?.input).toMatch(/^add-generic-password -U -a a\.b -s com\.h1bot\.secrets -w h1b1\.[A-Za-z0-9_-]+\n$/)
    expect(await store.get('a.b')).toBe(hostile)
  })
})

describe('secret store selection', () => {
  test('Windows and macOS get an OS-backed store', () => {
    const runner: CommandRunner = {
      async run() {
        return ok('')
      },
    }
    expect(createOsSecrets({ platform: 'win32', runner }).backend).toBe('windows-credential-manager')
    expect(createOsSecrets({ platform: 'darwin', runner }).backend).toBe('macos-keychain')
    expect(isSecretStorePlatform('win32')).toBe(true)
    expect(isSecretStorePlatform('darwin')).toBe(true)
  })

  test('Linux refuses rather than silently falling back to a file', () => {
    expect(() => createOsSecrets({ platform: 'linux' })).toThrow(
      expect.objectContaining({ safetyCode: 'secret_store_unavailable' }),
    )
    expect(isSecretStorePlatform('linux')).toBe(false)
  })
})

describe('in-memory secret store', () => {
  test('stores and lists names only', async () => {
    const store = new InMemorySecretStore()
    await store.set('model.deepseek.apiKey', SECRET)
    expect(await store.get('model.deepseek.apiKey')).toBe(SECRET)
    expect(await store.has('model.deepseek.apiKey')).toBe(true)
    expect(await store.list()).toEqual(['model.deepseek.apiKey'])
    expect(JSON.stringify(store.toJSON())).not.toContain(SECRET)
    expect(store.toString()).not.toContain(SECRET)
    await store.delete('model.deepseek.apiKey')
    expect(await store.get('model.deepseek.apiKey')).toBeNull()
    expect(store.toJSON()).toEqual({ backend: 'memory', names: [] })
  })

  test('rejects invalid keys and values', async () => {
    const store = new InMemorySecretStore()
    await expect(store.set('bad key', 'value')).rejects.toBeInstanceOf(SafetyError)
    await expect(store.set('ok.key', 'bad\nvalue')).rejects.toBeInstanceOf(SafetyError)
  })
})

describe('redacting secret wrapper', () => {
  test('teaches the redactor every value it sees', async () => {
    const redactor = new Redactor()
    const store = new RedactingSecrets(new InMemorySecretStore(), redactor)
    await store.set('model.deepseek.apiKey', SECRET)
    expect(redactor.redactText(`key=${SECRET}`)).not.toContain(SECRET)

    const second = new RedactingSecrets(new InMemorySecretStore(), redactor)
    await second.set('other.key', 'another-secret-value')
    expect(redactor.registeredCount).toBe(2)
  })

  test('reading a stored value also registers it', async () => {
    const inner = new InMemorySecretStore()
    await inner.set('a.b', SECRET)
    const redactor = new Redactor()
    const store = new RedactingSecrets(inner, redactor)
    expect(await store.get('a.b')).toBe(SECRET)
    expect(redactor.registeredCount).toBe(1)
    expect(store.toJSON()).toEqual({ backend: 'memory' })
  })
})
