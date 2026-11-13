/**
 * Install-script safety at execution time (L11).
 *
 * The policy layer proves that a caller *asked* for scripts-off, but it can only
 * inspect what the caller sent: an install with no flag is merely "ask", and an
 * `npm_config_*` variable is not evidence at all. So the harness supplies the
 * proof itself. For a package install it rewrites the argv to carry the tool's
 * scripts-disabled switch and adds the matching environment; when it cannot
 * prove scripts are off — a tool with no such switch, a requirements file, a
 * config file, an `env` wrapper, a compound command — it refuses the command
 * instead of running it with scripts on.
 *
 * This is a pure function so the guarantee can be tested without a network, a
 * registry or a real package manager.
 */

/** Tools where a command-line switch really disables install scripts. */
interface InstallTool {
  /** Switch inserted before any `--` terminator. */
  readonly flag: string
  /** Environment that disables scripts for this tool. */
  readonly env: Readonly<Record<string, string>>
}

const NPM_ENV: Readonly<Record<string, string>> = { npm_config_ignore_scripts: 'true' }

const INSTALL_TOOLS: Readonly<Record<string, InstallTool>> = {
  npm: { flag: '--ignore-scripts', env: NPM_ENV },
  pnpm: { flag: '--ignore-scripts', env: NPM_ENV },
  // Yarn classic honours the npm-style switch and the variable; Yarn Berry
  // honours `YARN_ENABLE_SCRIPTS`. Setting both means neither can run a script.
  yarn: {
    flag: '--ignore-scripts',
    env: { ...NPM_ENV, YARN_ENABLE_SCRIPTS: 'false' },
  },
  // Bun skips every lifecycle script, including the project's own, when asked.
  bun: { flag: '--ignore-scripts', env: { ...NPM_ENV, BUN_CONFIG_IGNORE_SCRIPTS: 'true' } },
  pip: { flag: '--only-binary=:all:', env: { PIP_ONLY_BINARY: ':all:' } },
  pip3: { flag: '--only-binary=:all:', env: { PIP_ONLY_BINARY: ':all:' } },
}

const INSTALL_SUBCOMMANDS: readonly string[] = ['install', 'i', 'add', 'ci', 'update', 'upgrade']

/** Subcommands that never install: the harness leaves them alone. */
const RUN_SUBCOMMANDS: readonly string[] = ['run', 'run-script', 'test', 't', 'exec', 'x', 'dlx']

/**
 * Flags that point an install at a config file, a requirements list or an index,
 * so the switch we add cannot be shown to cover what gets installed.
 */
const HIDDEN_SOURCE_FLAGS: readonly string[] = [
  '-r',
  '--requirement',
  '-e',
  '--editable',
  '-f',
  '--find-links',
  '-i',
  '--index-url',
  '--extra-index-url',
  '--userconfig',
  '--globalconfig',
]

/** Tokens that only make sense to a shell; a real argv must never carry them. */
const SHELL_OPERATORS: readonly string[] = [';', '&&', '||', '|', '&', '>', '>>', '<', '2>&1']

const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/
const WINDOWS_EXTENSION = /\.(?:exe|cmd|bat|ps1|com)$/i
const NO_ENV: Readonly<Record<string, string>> = Object.freeze({})

export type InstallRejectReason =
  | 'install_tool_unsupported'
  | 'install_hidden_source'
  | 'install_compound_command'
  | 'install_env_wrapper'

export interface InstallHardened {
  readonly kind: 'hardened'
  readonly argv: readonly string[]
  readonly env: Readonly<Record<string, string>>
  readonly tool: string
  readonly flag: string
}

export interface InstallUnchanged {
  readonly kind: 'unchanged'
  readonly argv: readonly string[]
  readonly env: Readonly<Record<string, string>>
}

export interface InstallRejected {
  readonly kind: 'rejected'
  readonly reason: InstallRejectReason
  readonly message: string
}

export type InstallSafety = InstallHardened | InstallUnchanged | InstallRejected

/** Canonical program name: basename, lower-case, without a Windows extension. */
function programName(token: string): string {
  const base = token.split(/[\\/]/).pop() ?? token
  return base.toLowerCase().replace(WINDOWS_EXTENSION, '')
}

interface ResolvedProgram {
  /** Index in `argv` of the program token. */
  readonly index: number
  readonly name: string
  /** True when the command was reached through an `env` wrapper. */
  readonly wrapped: boolean
}

/**
 * Find the program the argv really runs. Leading `NAME=value` assignments and an
 * `env` wrapper are skipped, so `env npm_config_ignore_scripts=false npm install`
 * cannot hide behind a wrapper the hardener does not see.
 */
function resolveProgram(argv: readonly string[]): ResolvedProgram | null {
  let index = 0
  let wrapped = false
  while (index < argv.length) {
    const token = argv[index] ?? ''
    if (ASSIGNMENT.test(token)) {
      index += 1
      continue
    }
    if (programName(token) === 'env') {
      wrapped = true
      index += 1
      // Skip the wrapper's own options (`-i`, `-u NAME`) and assignments.
      while (index < argv.length) {
        const next = argv[index] ?? ''
        if (next === '-u' || next === '--unset') {
          index += 2
          continue
        }
        if (next.startsWith('-') || ASSIGNMENT.test(next)) {
          index += 1
          continue
        }
        break
      }
      continue
    }
    return { index, name: programName(token), wrapped }
  }
  return null
}

/** The `pip` module behind `python -m pip`, if this argv is that shape. */
function pipModuleIndex(argv: readonly string[], programIndex: number): number | null {
  const name = programName(argv[programIndex] ?? '')
  if (name !== 'python' && name !== 'python3' && name !== 'py') return null
  for (let index = programIndex + 1; index < argv.length - 1; index += 1) {
    if (argv[index] !== '-m') continue
    const module = programName(argv[index + 1] ?? '')
    if (module === 'pip' || module === 'pip3') return index + 2
  }
  return null
}

/** Index of the first `--`; tokens after it are package names, not flags. */
function flagsEnd(argv: readonly string[], from: number): number {
  const terminator = argv.indexOf('--', from)
  return terminator === -1 ? argv.length : terminator
}

function firstPositional(argv: readonly string[], from: number, end: number): string {
  for (let index = from; index < end; index += 1) {
    const token = argv[index] ?? ''
    if (token.startsWith('-')) continue
    return token.toLowerCase()
  }
  return ''
}

/**
 * True when this is an install. Every token before `--` is scanned, not just the
 * first positional: `npm --registry https://host install` puts a flag value
 * first, and reading that as the subcommand would let the install slip through
 * unhardened. A run-family subcommand first is a project script, not an install.
 */
function isInstall(argv: readonly string[], from: number, tool: string): boolean {
  const end = flagsEnd(argv, from)
  // `bun` with no arguments is `bun install`; `bun --version` is not.
  if (tool === 'bun' && end === from) return true
  const first = firstPositional(argv, from, end)
  if (RUN_SUBCOMMANDS.includes(first)) return false
  for (let index = from; index < end; index += 1) {
    const token = (argv[index] ?? '').toLowerCase()
    if (INSTALL_SUBCOMMANDS.includes(token)) return true
  }
  return false
}

function hiddenSource(args: readonly string[], tool: string): string | null {
  for (const token of args) {
    const separator = token.indexOf('=')
    const flag = separator > 0 ? token.slice(0, separator) : token
    if (HIDDEN_SOURCE_FLAGS.includes(flag)) return token
    // pip also accepts the value glued to a short flag (`-rrequirements.txt`).
    if ((tool === 'pip' || tool === 'pip3') && /^-[refi].+/.test(token)) return token
  }
  return null
}

function reject(reason: InstallRejectReason, message: string): InstallRejected {
  return { kind: 'rejected', reason, message }
}

/**
 * Decide what to run for `argv`. A command that is not a package install is
 * returned untouched; an install gets the tool's scripts-off switch and
 * environment injected; anything that cannot be proven is rejected.
 */
export function hardenPackageInstall(argv: readonly string[]): InstallSafety {
  if (argv.length === 0) return { kind: 'unchanged', argv, env: NO_ENV }

  const resolved = resolveProgram(argv)
  if (resolved === null) return { kind: 'unchanged', argv, env: NO_ENV }

  const moduleIndex = pipModuleIndex(argv, resolved.index)
  const tool = moduleIndex === null ? resolved.name : programName(argv[moduleIndex - 1] ?? 'pip')
  const from = moduleIndex ?? resolved.index + 1

  if (!isInstall(argv, from, tool)) return { kind: 'unchanged', argv, env: NO_ENV }

  if (resolved.wrapped) {
    return reject(
      'install_env_wrapper',
      'A package install behind an `env` wrapper cannot be proven to run with scripts disabled.',
    )
  }

  const installTool = INSTALL_TOOLS[tool]
  if (installTool === undefined) {
    return reject(
      'install_tool_unsupported',
      `The harness has no scripts-disabled switch for "${tool}", so it will not run that install.`,
    )
  }

  const args = argv.slice(from)
  const operator = args.find((token) => SHELL_OPERATORS.includes(token))
  if (operator !== undefined) {
    return reject(
      'install_compound_command',
      `A package install must be one command; "${operator}" was found in its arguments.`,
    )
  }
  const hidden = hiddenSource(args, tool)
  if (hidden !== null) {
    return reject(
      'install_hidden_source',
      `A package install that reads "${hidden}" cannot be proven to run with scripts disabled.`,
    )
  }

  // Append before any `--`: tokens after it are package names, not flags. Being
  // last also means a caller-supplied `--ignore-scripts=false` cannot win.
  const at = flagsEnd(argv, from)
  const hardened = [...argv.slice(0, at), installTool.flag, ...argv.slice(at)]

  return { kind: 'hardened', argv: hardened, env: installTool.env, tool, flag: installTool.flag }
}

/** A one-line reason for logs and the UI; never includes arguments. */
export function describeInstallSafety(result: InstallSafety): string {
  if (result.kind === 'hardened') return `${result.tool} install runs with ${result.flag}`
  if (result.kind === 'rejected') return result.message
  return 'not a package install'
}
