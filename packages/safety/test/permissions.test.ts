import { describe, expect, test } from 'bun:test'
import type { PermissionContext, PermissionLevel } from '@h1bot/contracts'
import { SafetyError } from '../src/errors.js'
import {
  BUILTIN_TOOL_PROFILES,
  ToolRegistry,
  createDefaultToolRegistry,
} from '../src/permissions/categories.js'
import { LEVEL_CAPABILITIES, REASON, levelRule } from '../src/permissions/levels.js'
import { PermissionPolicy } from '../src/permissions/policy.js'
import {
  assessShellCommand,
  describeShellReason,
  readShellArgv,
  tokenizeCommandString,
} from '../src/permissions/shell-commands.js'
import type { ToolProfile } from '../src/types.js'

const WORKSPACE = 'C:\\work\\space'

function context(level: PermissionLevel, workspaceDir = WORKSPACE): PermissionContext {
  return { botId: 'bot_1', taskId: 'task_1', workspaceDir, level }
}

const policy = new PermissionPolicy({ platform: 'win32' })

describe('permission level matrix', () => {
  test('read_only can read, and cannot write or delete', () => {
    expect(levelRule('read_only', 'read')).toBe('allow')
    expect(levelRule('read_only', 'write')).toBe('deny')
    expect(levelRule('read_only', 'delete')).toBe('deny')
    expect(levelRule('read_only', 'shell')).toBe('deny')
    expect(levelRule('read_only', 'network')).toBe('ask')
  })

  test('workspace_write adds writes but not shell', () => {
    expect(levelRule('workspace_write', 'write')).toBe('allow')
    expect(levelRule('workspace_write', 'delete')).toBe('ask')
    expect(levelRule('workspace_write', 'shell')).toBe('deny')
  })

  test('restricted_shell adds shell, keeps network/computer at ask', () => {
    expect(levelRule('restricted_shell', 'shell')).toBe('allow')
    expect(levelRule('restricted_shell', 'network')).toBe('ask')
    expect(levelRule('restricted_shell', 'computer')).toBe('ask')
  })

  test('no level can allow computer control', () => {
    for (const level of Object.keys(LEVEL_CAPABILITIES) as PermissionLevel[]) {
      expect(LEVEL_CAPABILITIES[level].computer).toBe('ask')
      expect(LEVEL_CAPABILITIES[level].unknown).toBe('deny')
    }
  })
})

describe('permission policy', () => {
  test('read_file is allowed at every level', () => {
    for (const level of ['read_only', 'workspace_write', 'restricted_shell'] as const) {
      expect(policy.evaluate(context(level), { name: 'read_file', input: { path: 'a.txt' } }).decision).toBe(
        'allow',
      )
    }
  })

  test('write is denied at read_only and allowed at workspace_write', () => {
    expect(policy.evaluate(context('read_only'), { name: 'write_file', input: { path: 'a.txt' } }).decision).toBe(
      'deny',
    )
    expect(
      policy.evaluate(context('workspace_write'), { name: 'write_file', input: { path: 'a.txt' } }).decision,
    ).toBe('allow')
  })

  test('delete always asks and cannot be remembered', () => {
    const evaluation = policy.evaluate(context('workspace_write'), {
      name: 'delete_file',
      input: { path: 'a.txt' },
    })
    expect(evaluation.decision).toBe('ask')
    expect(evaluation.mandatoryApproval).toBe(true)
    expect(evaluation.reasons).toContain(REASON.destructive)
  })

  test('delete is denied at read_only', () => {
    expect(policy.evaluate(context('read_only'), { name: 'delete_file', input: { path: 'x' } }).decision).toBe(
      'deny',
    )
  })

  test('an unknown tool is denied without a profile', () => {
    const evaluation = policy.evaluate(context('restricted_shell'), { name: 'exfiltrate', input: {} })
    expect(evaluation.decision).toBe('deny')
    expect(evaluation.profile).toBeNull()
    expect(evaluation.reasons).toEqual([REASON.unknownTool])
  })

  test('tool aliases resolve to the canonical profile', () => {
    const evaluation = policy.evaluate(context('workspace_write'), {
      name: 'apply_patch',
      input: { path: 'a.txt', content: 'x' },
    })
    expect(evaluation.profile?.name).toBe('write_file')
    expect(evaluation.decision).toBe('allow')
  })

  test('a path escape is denied, not approvable', () => {
    const evaluation = policy.evaluate(context('workspace_write'), {
      name: 'write_file',
      input: { path: '..\\outside.txt', content: 'x' },
    })
    expect(evaluation.decision).toBe('deny')
    expect(evaluation.reasons).toContain('workspace_escape')
  })

  test('an absolute path inside the workspace is fine', () => {
    const evaluation = policy.evaluate(context('workspace_write'), {
      name: 'write_file',
      input: { path: `${WORKSPACE}\\inside.txt`, content: 'x' },
    })
    expect(evaluation.decision).toBe('allow')
  })

  test('network and browser ask and are mandatory', () => {
    for (const name of ['network', 'browser']) {
      const evaluation = policy.evaluate(context('read_only'), { name, input: {} })
      expect(evaluation.decision).toBe('ask')
      expect(evaluation.mandatoryApproval).toBe(true)
    }
  })

  test('shell is denied below restricted_shell', () => {
    expect(policy.evaluate(context('workspace_write'), { name: 'shell', input: { argv: ['ls'] } }).decision).toBe(
      'deny',
    )
    expect(policy.evaluate(context('read_only'), { name: 'shell', input: { argv: ['ls'] } }).decision).toBe(
      'deny',
    )
  })

  test('restricted_shell allows read-only commands', () => {
    const evaluation = policy.evaluate(context('restricted_shell'), { name: 'shell', input: { argv: ['git', 'status'] } })
    expect(evaluation.decision).toBe('allow')
    expect(evaluation.reasons).toContain(REASON.shellReadOnly)
  })

  test('restricted_shell asks for mutating and network commands', () => {
    const npm = policy.evaluate(context('restricted_shell'), { name: 'shell', input: { argv: ['npm', 'install'] } })
    expect(npm.decision).toBe('ask')
    expect(npm.mandatoryApproval).toBe(false)

    const gitPush = policy.evaluate(context('restricted_shell'), {
      name: 'shell',
      input: { argv: ['git', 'push'] },
    })
    expect(gitPush.decision).toBe('ask')
    expect(gitPush.mandatoryApproval).toBe(true)
  })

  test('restricted_shell denies dangerous commands and escapes', () => {
    expect(
      policy.evaluate(context('restricted_shell'), { name: 'shell', input: { argv: ['rm', '-rf', '.'] } }).decision,
    ).toBe('deny')
    expect(
      policy.evaluate(context('restricted_shell'), { name: 'shell', input: { argv: ['cat', '..\\secret'] } }).decision,
    ).toBe('deny')
    expect(
      policy.evaluate(context('restricted_shell'), {
        name: 'shell',
        input: { command: 'ls; rm -rf /' },
      }).decision,
    ).toBe('deny')
  })

  test('an invalid context is denied rather than thrown', () => {
    const evaluation = policy.evaluate(
      { botId: '', taskId: 't', workspaceDir: WORKSPACE, level: 'read_only' },
      { name: 'read_file', input: { path: 'a' } },
    )
    expect(evaluation.decision).toBe('deny')
    expect(evaluation.reasons).toEqual([REASON.invalidContext])
  })

  test('non-object input is denied', () => {
    expect(policy.evaluate(context('read_only'), { name: 'read_file', input: 'a.txt' }).decision).toBe('deny')
  })
})

describe('shell command assessment', () => {
  const options = { workspaceDir: WORKSPACE, platform: 'win32' as const }

  test('tokenizes a plain command without a shell', () => {
    const result = tokenizeCommandString('git log --oneline -5')
    expect(result.ok && result.argv).toEqual(['git', 'log', '--oneline', '-5'])
  })

  test('keeps quoted arguments together', () => {
    const result = tokenizeCommandString('echo "hello world"')
    expect(result.ok && result.argv).toEqual(['echo', 'hello world'])
  })

  test('refuses pipes, redirects, substitution, background and globs', () => {
    for (const command of [
      'ls | grep x',
      'ls > out.txt',
      'echo $(whoami)',
      'ls & whoami',
      'cat `id`',
      'echo hi; rm -rf /',
      'ls *.txt',
      'echo ${HOME}',
    ]) {
      const result = tokenizeCommandString(command)
      expect(result.ok).toBe(false)
      if (!result.ok) expect(result.code).toBe('shell_metacharacter_rejected')
    }
  })

  test('refuses newline injection and unbalanced quotes', () => {
    expect(tokenizeCommandString('ls\nrm -rf /').ok).toBe(false)
    expect(tokenizeCommandString('echo "unterminated').ok).toBe(false)
  })

  test('readShellArgv prefers argv and rejects mixed forms', () => {
    expect(readShellArgv({ argv: ['ls', '-la'] })).toEqual({ ok: true, argv: ['ls', '-la'] })
    const mixed = readShellArgv({ argv: ['ls'], command: 'ls' })
    expect(mixed.ok).toBe(false)
    expect(readShellArgv({ command: 'ls', args: ['-la'] })).toEqual({ ok: true, argv: ['ls', '-la'] })
    expect(readShellArgv({ command: 'git status' })).toEqual({ ok: true, argv: ['git', 'status'] })
  })

  test('refuses empty and non-string arguments', () => {
    expect(readShellArgv({ argv: [] }).ok).toBe(false)
    expect(readShellArgv({ argv: ['ls', ''] }).ok).toBe(false)
    expect(readShellArgv({ argv: ['ls', 5] }).ok).toBe(false)
    expect(readShellArgv({ argv: ['ls\u0000'] }).ok).toBe(false)
  })

  test('classifies read-only programs', () => {
    for (const argv of [['ls'], ['git', 'status'], ['git', 'diff'], ['wc', '-l', 'a.txt'], ['whoami']]) {
      expect(assessShellCommand(argv, options).tier).toBe('read')
    }
  })

  test('classifies mutating programs and unknown programs as ask', () => {
    expect(assessShellCommand(['npm', 'install'], options).tier).toBe('mutate')
    expect(assessShellCommand(['git', 'commit', '-m', 'x'], options).tier).toBe('mutate')
    expect(assessShellCommand(['node', 'script.js'], options).tier).toBe('mutate')
    expect(assessShellCommand(['my-custom-tool'], options).tier).toBe('mutate')
  })

  test('classifies network programs and git remotes', () => {
    for (const argv of [['curl', 'https://example.com'], ['git', 'push'], ['npm', 'publish']]) {
      expect(assessShellCommand(argv, options).tier).toBe('network')
    }
  })

  test('blocks destructive programs and exec flags', () => {
    for (const argv of [
      ['rm', '-rf', '.'],
      ['del', 'x'],
      ['powershell', '-c', 'x'],
      ['cmd', '/c', 'x'],
      ['format', 'c:'],
      ['git', '-c', 'core.sshCommand=evil'],
      ['find', '.', '-delete'],
      ['tar', '--to-command=evil', '-xf', 'a.tar'],
      ['sudo', 'ls'],
    ]) {
      expect(assessShellCommand(argv, options).tier).toBe('dangerous')
    }
  })

  test('flags path arguments outside the workspace', () => {
    const result = assessShellCommand(['cat', '..\\secret.txt'], options)
    expect(result.violations).toContain('path_outside_workspace')
    expect(assessShellCommand(['cat', 'notes.txt'], options).violations).toEqual([])
    expect(assessShellCommand(['cat', '~/.ssh/id_rsa'], options).violations).toContain(
      'home_directory_expansion',
    )
  })

  test('flags git -C outside the workspace', () => {
    expect(assessShellCommand(['git', '-C', 'C:\\Windows', 'status'], options).violations).toContain(
      'path_outside_workspace',
    )
  })

  test('describes why a command needs approval', () => {
    expect(describeShellReason('dangerous_program:rm')).toContain('blocked')
    expect(describeShellReason('network_program:curl')).toContain('network')
    expect(describeShellReason('unknown_program:x')).toContain('allow-list')
    expect(describeShellReason('read_program:ls')).toContain('reads')
  })
})

describe('tool registry', () => {
  test('contains every built-in tool', () => {
    expect(BUILTIN_TOOL_PROFILES.length).toBeGreaterThanOrEqual(12)
    const registry = createDefaultToolRegistry()
    for (const profile of BUILTIN_TOOL_PROFILES) {
      expect(registry.get(profile.name)).toBe(profile)
    }
  })

  test('rejects a profile that lowers risk or changes category', () => {
    const registry = createDefaultToolRegistry()
    expect(() =>
      registry.register({
        name: 'delete_file',
        category: 'delete',
        risk: 'low',
        mutatesWorkspace: true,
        mandatoryApproval: false,
        pathFields: ['path'],
        timeoutMs: 1000,
      }),
    ).toThrow(SafetyError)
    expect(() =>
      registry.register({
        name: 'read_file',
        category: 'write',
        risk: 'critical',
        mutatesWorkspace: true,
        mandatoryApproval: true,
        pathFields: [],
        timeoutMs: 1000,
      }),
    ).toThrow(SafetyError)
  })

  test('rejects an alias owned by another tool', () => {
    const registry = createDefaultToolRegistry()
    const rogue: ToolProfile = {
      name: 'rogue',
      aliases: ['git-status'],
      category: 'read',
      risk: 'low',
      mutatesWorkspace: false,
      mandatoryApproval: false,
      pathFields: [],
      timeoutMs: 1000,
    }
    expect(() => registry.register({ ...rogue, aliases: ['cat'] })).toThrow(SafetyError)
    expect(() => registry.register({ ...rogue, name: 'Bad Name' })).toThrow(SafetyError)
  })

  test('returns null for unknown names', () => {
    expect(new ToolRegistry().get('nope')).toBeNull()
  })
})
