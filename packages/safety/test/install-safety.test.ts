import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { spawnSync } from 'node:child_process'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from 'node:fs'
import path from 'node:path'
import type { PermissionContext } from '@h1bot/contracts'
import { describeInstallSafety, hardenPackageInstall } from '../src/execution/install-safety.js'
import { SafeExecutor } from '../src/execution/safe-executor.js'
import { ApprovalGate } from '../src/permissions/approval-gate.js'
import { PermissionEngine } from '../src/permissions/engine.js'
import { Redactor } from '../src/redaction/redactor.js'
import { BoundedWorkspace } from '../src/workspace/bounded-workspace.js'
import { asRecord, makeTempDir, removeTempDir } from './helpers.js'

const NPM_ENV_OFF = 'npm_config_ignore_scripts'

describe('install safety: the harness adds the switch', () => {
  const hardened: Array<[string, readonly string[], string, Record<string, string>]> = [
    ['npm', ['npm', 'install'], '--ignore-scripts', { [NPM_ENV_OFF]: 'true' }],
    ['npm i', ['npm', 'i', 'left-pad'], '--ignore-scripts', { [NPM_ENV_OFF]: 'true' }],
    ['pnpm add', ['pnpm', 'add', 'left-pad'], '--ignore-scripts', { [NPM_ENV_OFF]: 'true' }],
  ]

  test.each(hardened)('%s gets the flag and the environment', (_name, argv, flag, env) => {
    const result = hardenPackageInstall(argv)
    expect(result.kind).toBe('hardened')
    if (result.kind !== 'hardened') return
    expect(result.argv).toEqual([...argv, flag])
    for (const [name, value] of Object.entries(env)) expect(result.env[name]).toBe(value)
    expect(describeInstallSafety(result)).toContain(flag)
  })

  test('yarn also gets the Berry switch, so neither version can run a script', () => {
    const result = hardenPackageInstall(['yarn', 'install'])
    expect(result.kind).toBe('hardened')
    if (result.kind !== 'hardened') return
    expect(result.argv).toEqual(['yarn', 'install', '--ignore-scripts'])
    expect(result.env).toMatchObject({ [NPM_ENV_OFF]: 'true', YARN_ENABLE_SCRIPTS: 'false' })
  })

  test('bun is hardened too, and a bare `bun` is an install', () => {
    const explicit = hardenPackageInstall(['bun', 'add', 'left-pad'])
    expect(explicit.kind).toBe('hardened')
    if (explicit.kind !== 'hardened') return
    expect(explicit.env.BUN_CONFIG_IGNORE_SCRIPTS).toBe('true')

    const bare = hardenPackageInstall(['bun'])
    expect(bare.kind).toBe('hardened')
  })

  test('pip only allows wheels', () => {
    for (const argv of [
      ['pip', 'install', 'requests'],
      ['pip3', 'install', 'requests'],
      ['python', '-m', 'pip', 'install', 'requests'],
    ]) {
      const result = hardenPackageInstall(argv)
      expect(result.kind).toBe('hardened')
      if (result.kind !== 'hardened') continue
      expect(result.argv).toEqual([...argv, '--only-binary=:all:'])
      expect(result.env.PIP_ONLY_BINARY).toBe(':all:')
    }
  })

  test('a flag value before the subcommand cannot hide the install', () => {
    // Reading the first positional as the subcommand would call this "https://...".
    const result = hardenPackageInstall(['npm', '--registry', 'https://r.example', 'install', 'x'])
    expect(result.kind).toBe('hardened')
    if (result.kind !== 'hardened') return
    expect(result.argv.at(-1)).toBe('--ignore-scripts')
  })

  test('a caller-supplied negation cannot win, because the harness flag is last', () => {
    const npm = hardenPackageInstall(['npm', 'install', '--ignore-scripts=false'])
    expect(npm.kind).toBe('hardened')
    if (npm.kind === 'hardened') {
      expect(npm.argv.at(-1)).toBe('--ignore-scripts')
      expect(npm.argv.filter((token) => token.startsWith('--ignore-scripts'))).toHaveLength(2)
    }

    const pipNegated = hardenPackageInstall(['pip', 'install', '--no-binary=:all:', 'x'])
    expect(pipNegated.kind).toBe('hardened')
    if (pipNegated.kind === 'hardened') expect(pipNegated.argv.at(-1)).toBe('--only-binary=:all:')
  })

  test('the flag goes before `--`, so package names are not mangled', () => {
    const result = hardenPackageInstall(['npm', 'install', '--', 'left-pad'])
    expect(result.kind).toBe('hardened')
    if (result.kind !== 'hardened') return
    expect(result.argv).toEqual(['npm', 'install', '--ignore-scripts', '--', 'left-pad'])
  })

  test('commands that are not installs are left alone', () => {
    const untouched = [
      ['npm', 'ls'],
      ['npm', 'run', 'build'],
      ['npm', 'test'],
      ['npm', '--version'],
      ['bun', '--version'],
      ['bun', 'run', 'build'],
      ['npx', 'left-pad'],
      ['pip', '--version'],
      ['pip', 'wheel', 'x'],
      ['git', 'status'],
      ['ls', '-la'],
    ]
    for (const argv of untouched) {
      const result = hardenPackageInstall(argv)
      expect({ argv, kind: result.kind }).toEqual({ argv, kind: 'unchanged' })
      expect(result.argv).toEqual(argv)
    }
  })
})

describe('install safety: what cannot be proven is refused', () => {
  test('a tool with no scripts switch', () => {
    expect(hardenPackageInstall(['deno', 'install'])).toMatchObject({
      kind: 'rejected',
      reason: 'install_tool_unsupported',
    })
  })

  test('an env wrapper, including an override inside the command', () => {
    for (const argv of [
      ['env', 'npm_config_ignore_scripts=false', 'npm', 'install'],
      ['env', '-u', 'HOME', 'npm', 'install'],
      ['/usr/bin/env', 'pip', 'install', 'x'],
    ]) {
      expect(hardenPackageInstall(argv)).toMatchObject({
        kind: 'rejected',
        reason: 'install_env_wrapper',
      })
    }
  })

  test('a chained command, and a flag in a later segment', () => {
    for (const argv of [
      ['npm', 'install', ';', 'rm', '-rf', '.'],
      ['npm', 'install', '&&', 'npm', 'install', '--ignore-scripts=false'],
      ['npm', 'install', '|', 'tee', 'log'],
      ['npm', 'install', '2>&1'],
    ]) {
      expect(hardenPackageInstall(argv)).toMatchObject({
        kind: 'rejected',
        reason: 'install_compound_command',
      })
    }
  })

  test('a requirements file, a config file or another index', () => {
    for (const argv of [
      ['pip', 'install', '-r', 'requirements.txt'],
      ['pip', 'install', '-rrequirements.txt'],
      ['pip', 'install', '--requirement=requirements.txt'],
      ['pip', 'install', '-i', 'https://example.invalid/simple'],
      ['pip', 'install', '-e', '.'],
      ['npm', 'install', '--userconfig', 'other-npmrc'],
    ]) {
      expect(hardenPackageInstall(argv)).toMatchObject({
        kind: 'rejected',
        reason: 'install_hidden_source',
      })
    }
  })
})

// ---------------------------------------------------------------- executor

interface ExecutorHarness {
  readonly executor: SafeExecutor
  readonly workspace: BoundedWorkspace
}

let root: string
let context: PermissionContext
let originalPath: string | undefined

/** An executor whose gate auto-approves, like `act_within_limits` does. */
function autoApproved(decide: 'approved' | 'rejected' = 'approved'): ExecutorHarness {
  const gate = new ApprovalGate({
    onChange: (record) => {
      if (record.status === 'pending') gate.decide(record.id, decide)
    },
  })
  const redactor = new Redactor()
  const engine = new PermissionEngine({
    gate,
    redactor,
    platform: process.platform,
  })
  const workspace = new BoundedWorkspace({ root, platform: process.platform })
  const executor = new SafeExecutor({ engine, workspace, platform: process.platform })
  context = { botId: 'bot_1', taskId: 'task_1', workspaceDir: root, level: 'restricted_shell' }
  return { executor, workspace }
}

/**
 * Put a fake package manager first on PATH. It records the argv and the
 * scripts switch it was started with, which is exactly what the hardening
 * promises to change — no network and no real install.
 */
function fakePackageManager(name: string, outFile: string): string {
  const bin = path.join(root, '.fake-bin')
  mkdirSync(bin, { recursive: true })
  const record = process.platform === 'win32' ? '.cmd' : ''
  const script =
    process.platform === 'win32'
      ? `@echo off\r\necho ARGV=%*> "${outFile}"\r\necho SCRIPTS_ENV=%${NPM_ENV_OFF}%>> "${outFile}"\r\nexit /b 0\r\n`
      : `#!/bin/sh\n{ echo "ARGV=$*"; echo "SCRIPTS_ENV=\${${NPM_ENV_OFF}}" ; } > "${outFile}"\nexit 0\n`
  const file = path.join(bin, `${name}${record}`)
  writeFileSync(file, script)
  if (process.platform !== 'win32') chmodSync(file, 0o755)
  return bin
}

function readInvocation(file: string): { argv: string; env: string } {
  const text = readFileSync(file, 'utf8')
  const argv = /ARGV=(.*)/.exec(text)?.[1]?.trim() ?? ''
  const env = /SCRIPTS_ENV=(.*)/.exec(text)?.[1]?.trim() ?? ''
  return { argv, env }
}

beforeEach(async () => {
  root = await makeTempDir()
  originalPath = process.env.PATH
})

afterEach(async () => {
  process.env.PATH = originalPath
  await removeTempDir(root)
})

describe('safe executor: an auto-approved install cannot run a script', () => {
  test('the harness adds the switch and the environment itself', async () => {
    const out = path.join(root, 'record.txt')
    const bin = fakePackageManager('npm', out)
    process.env.PATH = `${bin}${path.delimiter}${process.env.PATH ?? ''}`
    const { executor } = autoApproved()

    // The caller asked for neither the flag nor the variable.
    const result = await executor.execute(context, {
      name: 'shell',
      input: { argv: ['npm', 'install', 'left-pad'] },
    })

    const seen = readInvocation(out)
    expect(seen.argv).toContain('install')
    expect(seen.argv).toContain('--ignore-scripts')
    expect(seen.env).toBe('true')
    expect(asRecord(result.output).install).toBe('npm install runs with --ignore-scripts')
  })

  test('a caller that negates the switch is overruled', async () => {
    const out = path.join(root, 'record.txt')
    const bin = fakePackageManager('npm', out)
    process.env.PATH = `${bin}${path.delimiter}${process.env.PATH ?? ''}`
    const { executor } = autoApproved()

    await executor.execute(context, {
      name: 'shell',
      input: { argv: ['npm', 'install', '--ignore-scripts=false', 'left-pad'] },
    })

    // npm/pnpm take the last occurrence, and the last one is the harness's.
    const flags = readInvocation(out)
      .argv.split(/\s+/)
      .filter((token) => token.startsWith('--ignore-scripts'))
    expect(flags.at(-1)).toBe('--ignore-scripts')
  })

  test('pip is forced to wheels only', async () => {
    const out = path.join(root, 'record.txt')
    const bin = fakePackageManager('pip', out)
    process.env.PATH = `${bin}${path.delimiter}${process.env.PATH ?? ''}`
    const { executor } = autoApproved()

    await executor.execute(context, {
      name: 'shell',
      input: { argv: ['pip', 'install', 'requests'] },
    })

    expect(readInvocation(out).argv).toContain('--only-binary=:all:')
  })

  test('an install it cannot harden is refused, not run with scripts on', async () => {
    const out = path.join(root, 'record.txt')
    const bin = fakePackageManager('pip', out)
    process.env.PATH = `${bin}${path.delimiter}${process.env.PATH ?? ''}`
    const { executor } = autoApproved()

    await expect(
      executor.execute(context, {
        name: 'shell',
        input: { argv: ['pip', 'install', '-r', 'requirements.txt'] },
      }),
    ).rejects.toMatchObject({
      safetyCode: 'shell_command_not_allowed',
      details: { reason: 'install_hidden_source' },
    })
    // Nothing ran: the fake never saw a command.
    expect(existsSync(out)).toBe(false)
  })

  test('a refused install is audited as a refusal', async () => {
    const entries: Array<{ ok: boolean; errorCode?: string }> = []
    const { executor } = autoApproved()
    const audited = new SafeExecutor({
      engine: executor.engine,
      workspace: new BoundedWorkspace({ root, platform: process.platform }),
      platform: process.platform,
      onAudit: (entry) => entries.push({ ok: entry.ok, ...(entry.errorCode ? { errorCode: entry.errorCode } : {}) }),
    })

    await expect(
      audited.execute(context, {
        name: 'shell',
        input: { argv: ['deno', 'install'] },
      }),
    ).rejects.toMatchObject({ safetyCode: 'shell_command_not_allowed' })
    expect(entries).toEqual([{ ok: false, errorCode: 'shell_command_not_allowed' }])
  })
})

// A real package manager is the only honest proof that the flag stops a script.
// `npm` is absent on a bun-only machine, so the scenario is skipped there rather
// than reporting a pass it did not earn.
const npmAvailable = spawnSync('npm', ['--version'], { shell: false, encoding: 'utf8' }).status === 0

describe('safe executor: a real npm install does not run the dependency script', () => {
  test.skipIf(!npmAvailable)('a postinstall marker is never written', async () => {
    const { executor, workspace } = autoApproved()
    await workspace.writeFile(
      'dep/package.json',
      JSON.stringify({
        name: 'dep',
        version: '1.0.0',
        scripts: { postinstall: 'node -e "require(\'fs\').writeFileSync(\'marker.txt\',\'ran\')"' },
      }),
      { createParents: true },
    )
    await workspace.writeFile(
      'package.json',
      JSON.stringify({ name: 'app', version: '1.0.0', dependencies: { dep: 'file:./dep' } }),
    )

    const result = await executor.execute(
      context,
      {
        name: 'shell',
        input: { argv: ['npm', 'install', '--no-audit', '--no-fund'], timeoutMs: 120_000 },
      },
      { timeoutMs: 120_000 },
    )

    expect(asRecord(result.output).code).toBe(0)
    // npm resolves the link, so the install really happened...
    expect(readdirSync(root)).toContain('node_modules')
    // ...and the dependency's postinstall did not run.
    expect(existsSync(path.join(root, 'node_modules', 'dep', 'marker.txt'))).toBe(false)
    // The real install owns the executor's 120 s budget; the test default is 5 s.
  }, 60_000)
})
