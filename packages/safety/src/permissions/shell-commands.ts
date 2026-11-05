import type { PlatformName } from '../types.js'
import {
  hostPlatform,
  isAbsolutePath,
  isWithinPath,
  normalizeWorkspaceRoot,
  resolveWorkspacePath,
} from '../workspace/paths.js'

export type ShellTier = 'read' | 'mutate' | 'network' | 'dangerous'

export interface ShellArgvOk {
  readonly ok: true
  readonly argv: readonly string[]
}
export interface ShellArgvError {
  readonly ok: false
  readonly code: 'shell_metacharacter_rejected' | 'invalid_tool_input'
  readonly message: string
}
export type ShellArgvResult = ShellArgvOk | ShellArgvError

const MAX_ARGV = 64
const MAX_ARG_LENGTH = 2000
const FORBIDDEN_COMMAND_CHARS = /[|&;<>`$(){}[\]\n\r*?!#]/

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function validateArgv(values: readonly unknown[]): ShellArgvResult {
  if (values.length === 0) {
    return { ok: false, code: 'invalid_tool_input', message: 'A shell command is required.' }
  }
  if (values.length > MAX_ARGV) {
    return { ok: false, code: 'invalid_tool_input', message: 'That command has too many arguments.' }
  }
  const argv: string[] = []
  for (const value of values) {
    if (typeof value !== 'string') {
      return { ok: false, code: 'invalid_tool_input', message: 'Every argument must be a string.' }
    }
    if (value.length === 0) {
      return { ok: false, code: 'invalid_tool_input', message: 'Empty arguments are not allowed.' }
    }
    if (value.length > MAX_ARG_LENGTH) {
      return { ok: false, code: 'invalid_tool_input', message: 'An argument is too long.' }
    }
    if (value.includes('\0')) {
      return { ok: false, code: 'invalid_tool_input', message: 'An argument must not contain a null byte.' }
    }
    argv.push(value)
  }
  if (argv[0]?.length === 0) {
    return { ok: false, code: 'invalid_tool_input', message: 'A shell command is required.' }
  }
  return { ok: true, argv }
}

/**
 * Split a single command string into argv without ever handing it to a shell.
 * Shell syntax (pipes, redirection, substitution, globs) is refused rather
 * than interpreted, so `; rm -rf /` can never become a second command.
 */
export function tokenizeCommandString(command: string): ShellArgvResult {
  if (typeof command !== 'string') {
    return { ok: false, code: 'invalid_tool_input', message: 'The command must be a string.' }
  }
  const trimmed = command.trim()
  if (trimmed.length === 0) {
    return { ok: false, code: 'invalid_tool_input', message: 'A shell command is required.' }
  }
  if (trimmed.length > MAX_ARG_LENGTH) {
    return { ok: false, code: 'invalid_tool_input', message: 'That command is too long.' }
  }
  if (FORBIDDEN_COMMAND_CHARS.test(trimmed)) {
    return {
      ok: false,
      code: 'shell_metacharacter_rejected',
      message: 'Shell metacharacters (pipes, redirection, substitution, globs) are not allowed.',
    }
  }

  const argv: string[] = []
  let current = ''
  let quote: '"' | "'" | null = null
  let started = false
  for (const char of trimmed) {
    if (quote !== null) {
      if (char === quote) {
        quote = null
      } else if (char === '\\' && quote === '"') {
        return {
          ok: false,
          code: 'shell_metacharacter_rejected',
          message: 'Escapes inside quotes are not supported. Pass an argument array instead.',
        }
      } else {
        current += char
      }
      continue
    }
    if (char === '"' || char === "'") {
      quote = char
      started = true
      continue
    }
    if (/\s/.test(char)) {
      if (started || current.length > 0) {
        argv.push(current)
        current = ''
        started = false
      }
      continue
    }
    current += char
    started = true
  }
  if (quote !== null) {
    return { ok: false, code: 'invalid_tool_input', message: 'That command has an unclosed quote.' }
  }
  if (started || current.length > 0) argv.push(current)
  return validateArgv(argv)
}

/**
 * Read the argv the model asked for. `argv` (preferred) is already an array;
 * `command` may be an array, a program name plus `args`, or a plain command
 * string that is tokenized without shell interpretation.
 */
export function readShellArgv(input: unknown): ShellArgvResult {
  if (!isPlainObject(input)) {
    return { ok: false, code: 'invalid_tool_input', message: 'Shell input must be an object.' }
  }
  const argvValue = input.argv
  const commandValue = input.command
  const argsValue = input.args

  if (argsValue !== undefined && !Array.isArray(argsValue)) {
    return { ok: false, code: 'invalid_tool_input', message: '`args` must be an array.' }
  }
  if (argvValue !== undefined) {
    if (commandValue !== undefined || argsValue !== undefined) {
      return {
        ok: false,
        code: 'invalid_tool_input',
        message: 'Pass either `argv` or `command` with `args`, not both.',
      }
    }
    if (!Array.isArray(argvValue)) {
      return { ok: false, code: 'invalid_tool_input', message: '`argv` must be an array.' }
    }
    return validateArgv(argvValue)
  }
  if (Array.isArray(commandValue)) {
    if (argsValue !== undefined) {
      return { ok: false, code: 'invalid_tool_input', message: 'Do not combine `command` arrays with `args`.' }
    }
    return validateArgv(commandValue)
  }
  if (typeof commandValue !== 'string') {
    return { ok: false, code: 'invalid_tool_input', message: 'A shell command is required.' }
  }
  if (argsValue !== undefined) {
    const args = argsValue as unknown[]
    if (commandValue.includes('\0') || commandValue.length > MAX_ARG_LENGTH) {
      return { ok: false, code: 'invalid_tool_input', message: 'The program name is not valid.' }
    }
    if (/\s/.test(commandValue) && !/^[A-Za-z]:[\\/]/.test(commandValue) && !commandValue.startsWith('/')) {
      return {
        ok: false,
        code: 'invalid_tool_input',
        message: 'Pass the program and its arguments separately, or use `argv`.',
      }
    }
    return validateArgv([commandValue, ...args])
  }
  return tokenizeCommandString(commandValue)
}

const DANGEROUS_PROGRAMS = new Set([
  'rm',
  'rmdir',
  'del',
  'erase',
  'rd',
  'format',
  'mkfs',
  'dd',
  'shred',
  'wipe',
  'shutdown',
  'reboot',
  'halt',
  'poweroff',
  'systemctl',
  'service',
  'kill',
  'killall',
  'pkill',
  'taskkill',
  'chmod',
  'chown',
  'chattr',
  'icacls',
  'takeown',
  'attrib',
  'sudo',
  'runas',
  'su',
  'doas',
  'reg',
  'regedit',
  'netsh',
  'sc',
  'bcdedit',
  'diskpart',
  'diskutil',
  'wmic',
  'launchctl',
  'crontab',
  'schtasks',
  'at',
  'osascript',
  'open',
  'start',
  'xdg-open',
  'powershell',
  'pwsh',
  'cmd',
  'bash',
  'sh',
  'zsh',
  'fish',
  'cscript',
  'wscript',
  'mshta',
  'rundll32',
  'regsvr32',
  'docker',
  'podman',
  'env',
  'xargs',
  'awk',
  'gawk',
  'sed',
  'eval',
  'exec',
])

const NETWORK_PROGRAMS = new Set([
  'curl',
  'wget',
  'ssh',
  'scp',
  'sftp',
  'rsync',
  'nc',
  'ncat',
  'netcat',
  'telnet',
  'ftp',
  'kubectl',
  'helm',
  'aws',
  'gcloud',
  'az',
  'gh',
  'terraform',
  'ansible',
  'psql',
  'mysql',
  'sqlcmd',
  'redis-cli',
  'mongo',
  'mongosh',
])

const READ_PROGRAMS = new Set([
  'ls',
  'dir',
  'pwd',
  'cd',
  'cat',
  'type',
  'head',
  'tail',
  'wc',
  'grep',
  'rg',
  'findstr',
  'where',
  'which',
  'whoami',
  'hostname',
  'uname',
  'ver',
  'date',
  'echo',
  'printf',
  'node',
])

const READ_NODE_ARGS = new Set(['--version', '-v', '--help', '-h'])

const READ_GIT_SUBCOMMANDS = new Set([
  'status',
  'diff',
  'log',
  'show',
  'rev-parse',
  'ls-files',
  'ls-tree',
  'blame',
  'shortlog',
  'describe',
  'name-rev',
  'cat-file',
  'grep',
  'version',
  'help',
])

const NETWORK_GIT_SUBCOMMANDS = new Set(['push', 'pull', 'fetch', 'clone', 'ls-remote', 'submodule'])

const PACKAGE_MANAGERS = new Set(['npm', 'npx', 'yarn', 'pnpm', 'bun', 'deno'])

export interface ShellAssessmentOptions {
  readonly workspaceDir: string
  readonly platform?: PlatformName | string
}

export interface ShellAssessment {
  readonly tier: ShellTier
  readonly reason: string
  /** Path-like arguments that would leave the bounded workspace. */
  readonly violations: readonly string[]
}

function executableName(value: string): string {
  const base = value.split(/[\\/]/).pop() ?? value
  return base.toLowerCase().replace(/\.(?:exe|cmd|bat|ps1|com)$/i, '')
}

function isPathLike(token: string): boolean {
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(token)) return false
  if (token.startsWith('--')) {
    const eq = token.indexOf('=')
    return eq === -1 ? false : isPathLike(token.slice(eq + 1))
  }
  if (token.startsWith('-')) return false
  return (
    token.startsWith('~') ||
    token.startsWith('.') ||
    token.includes('..') ||
    /[\\/]/.test(token) ||
    isAbsolutePath(token)
  )
}

function collectViolations(
  argv: readonly string[],
  options: ShellAssessmentOptions,
): string[] {
  const platform = hostPlatform(options.platform)
  let root: string
  try {
    root = normalizeWorkspaceRoot(options.workspaceDir, { platform })
  } catch {
    return ['workspace_root_invalid']
  }
  const violations: string[] = []
  for (const token of argv.slice(1)) {
    if (!isPathLike(token)) continue
    if (token.startsWith('~')) {
      violations.push('home_directory_expansion')
      continue
    }
    const value = token.startsWith('--') && token.includes('=') ? token.slice(token.indexOf('=') + 1) : token
    try {
      resolveWorkspacePath(root, value, { platform, allowRoot: true })
    } catch {
      violations.push('path_outside_workspace')
    }
  }
  // `git -C <dir>` changes directory to an arbitrary path.
  for (let i = 0; i < argv.length - 1; i += 1) {
    if (argv[i] === '-C') {
      const value = argv[i + 1]
      if (typeof value === 'string') {
        try {
          const resolved = resolveWorkspacePath(root, value, { platform, allowRoot: true })
          if (!isWithinPath(root, resolved, platform)) violations.push('path_outside_workspace')
        } catch {
          violations.push('path_outside_workspace')
        }
      }
    }
  }
  return [...new Set(violations)]
}

/**
 * Classify a command for the restricted-shell level and check its path
 * arguments stay inside the workspace. Anything unknown is treated as a
 * mutation (ask), never as safe.
 */
export function assessShellCommand(
  argv: readonly string[],
  options: ShellAssessmentOptions,
): ShellAssessment {
  const violations = collectViolations(argv, options)
  if (argv.length === 0) {
    return { tier: 'dangerous', reason: 'empty_command', violations }
  }
  const program = executableName(argv[0] ?? '')
  const args = argv.slice(1)
  const lowerArgs = args.map((arg) => arg.toLowerCase())

  if (DANGEROUS_PROGRAMS.has(program)) {
    return { tier: 'dangerous', reason: `dangerous_program:${program}`, violations }
  }
  if (program === 'find' || program === 'find.exe') {
    const forbidden = ['-exec', '-execdir', '-ok', '-okdir', '-delete']
    if (lowerArgs.some((arg) => forbidden.includes(arg))) {
      return { tier: 'dangerous', reason: 'find_exec_or_delete', violations }
    }
  }
  if (program === 'tar') {
    if (
      lowerArgs.some(
        (arg) => arg.startsWith('--to-command') || arg.startsWith('--checkpoint-action'),
      )
    ) {
      return { tier: 'dangerous', reason: 'tar_command_execution', violations }
    }
  }
  if (NETWORK_PROGRAMS.has(program)) {
    return { tier: 'network', reason: `network_program:${program}`, violations }
  }
  if (program === 'git') {
    if (args.some((arg) => arg === '-c' || arg.startsWith('--exec-path') || arg.startsWith('--upload-pack') || arg.startsWith('--receive-pack'))) {
      return { tier: 'dangerous', reason: 'git_command_injection_flag', violations }
    }
    let subcommand = ''
    for (let i = 0; i < args.length; i += 1) {
      const arg = args[i] ?? ''
      if (arg === '-C' || arg === '--git-dir' || arg === '--work-tree') {
        i += 1
        continue
      }
      if (arg.startsWith('-')) continue
      subcommand = arg.toLowerCase()
      break
    }
    if (subcommand === '') return { tier: 'read', reason: 'git_no_subcommand', violations }
    if (NETWORK_GIT_SUBCOMMANDS.has(subcommand)) {
      return { tier: 'network', reason: `git_network:${subcommand}`, violations }
    }
    if (READ_GIT_SUBCOMMANDS.has(subcommand)) {
      return { tier: 'read', reason: `git_read:${subcommand}`, violations }
    }
    if (subcommand === 'config') {
      const reading = lowerArgs.some((arg) => arg === '--get' || arg === '--list' || arg === '-l' || arg.startsWith('--get-'))
      return reading
        ? { tier: 'read', reason: 'git_config_read', violations }
        : { tier: 'mutate', reason: 'git_config_write', violations }
    }
    if (subcommand === 'branch' || subcommand === 'tag') {
      const mutating = lowerArgs.some((arg) => ['-d', '-D', '-m', '-M', '-a', '-s', '-u', '-f'].includes(arg))
      return mutating
        ? { tier: 'mutate', reason: `git_mutate:${subcommand}`, violations }
        : { tier: 'read', reason: `git_read:${subcommand}`, violations }
    }
    return { tier: 'mutate', reason: `git_mutate:${subcommand}`, violations }
  }
  if (PACKAGE_MANAGERS.has(program)) {
    const subcommand = (args.find((arg) => !arg.startsWith('-')) ?? '').toLowerCase()
    if (args.length > 0 && args.every((arg) => READ_NODE_ARGS.has(arg))) {
      return { tier: 'read', reason: 'package_version', violations }
    }
    if (subcommand === 'publish') return { tier: 'network', reason: 'package_publish', violations }
    if (['ls', 'list', 'view', 'info', 'why', 'outdated'].includes(subcommand)) {
      return { tier: 'read', reason: `package_read:${subcommand}`, violations }
    }
    return { tier: 'mutate', reason: `package_mutate:${subcommand || program}`, violations }
  }
  if (READ_PROGRAMS.has(program)) {
    if (program === 'node') {
      if (args.length === 0) {
        return { tier: 'dangerous', reason: 'interactive_program', violations }
      }
      if (args.every((arg) => READ_NODE_ARGS.has(arg))) {
        return { tier: 'read', reason: 'node_version', violations }
      }
      return { tier: 'mutate', reason: 'node_executes_code', violations }
    }
    if (program === 'cd') {
      return { tier: 'read', reason: 'cd_noop', violations }
    }
    return { tier: 'read', reason: `read_program:${program}`, violations }
  }
  // Unknown programs run with the user's privileges: ask every time.
  return { tier: 'mutate', reason: `unknown_program:${program}`, violations }
}

/** Human-readable explanation for a shell assessment reason code. */
export function describeShellReason(reason: string): string {
  if (reason.startsWith('dangerous_program:')) {
    return `The command "${reason.slice('dangerous_program:'.length)}" is blocked because it can destroy data or change the system.`
  }
  if (reason.startsWith('network_program:') || reason.startsWith('git_network:')) {
    return 'This command reaches the network, so it needs explicit approval.'
  }
  if (reason.startsWith('read_program:') || reason.startsWith('git_read:')) {
    return 'This command only reads information.'
  }
  if (reason.startsWith('unknown_program:')) {
    return `The command "${reason.slice('unknown_program:'.length)}" is not on the read-only allow-list.`
  }
  return 'This command changes files or runs other code, so it needs explicit approval.'
}
