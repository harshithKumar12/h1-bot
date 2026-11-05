import { spawn, type ChildProcess } from 'node:child_process'
import path from 'node:path'
import { SafetyError } from '../errors.js'
import { childEnvironment } from '../util/child-env.js'
import { hostPlatform, isAbsolutePath, isWithinPath, resolveWorkspacePath } from '../workspace/paths.js'

export interface ShellRunOptions {
  readonly argv: readonly string[]
  /** Working directory; must already be inside the bounded workspace. */
  readonly cwd: string
  readonly timeoutMs?: number
  readonly maxOutputBytes?: number
  readonly signal?: AbortSignal
  readonly platform?: string
  /** Extra environment variables (never secrets; validated by the caller). */
  readonly env?: Readonly<Record<string, string>>
}

export interface ShellRunResult {
  readonly code: number
  readonly stdout: string
  readonly stderr: string
  readonly timedOut: boolean
  readonly aborted: boolean
  readonly truncated: boolean
  readonly durationMs: number
}

export const DEFAULT_SHELL_TIMEOUT_MS = 30_000
export const DEFAULT_SHELL_OUTPUT_LIMIT = 256 * 1024
const MAX_TIMEOUT_MS = 10 * 60_000
const MAX_OUTPUT_LIMIT = 4 * 1024 * 1024

/**
 * The program itself must not resolve outside the workspace. Bare names (`git`,
 * `node`) are looked up on PATH by the OS, which is expected; an explicit path
 * (`./scripts/build.sh`, `C:\Windows\System32\x.exe`) is checked instead.
 */
export function assertProgramInsideWorkspace(
  program: string,
  workspaceDir: string,
  platform?: string,
): void {
  const p = hostPlatform(platform)
  const looksLikePath =
    program.includes('/') ||
    program.includes('\\') ||
    program.startsWith('.') ||
    isAbsolutePath(program, p)
  if (!looksLikePath) return
  try {
    resolveWorkspacePath(workspaceDir, program, { platform: p, allowRoot: false })
  } catch {
    throw new SafetyError(
      'workspace_escape',
      'That program is outside this bot’s workspace folder.',
    )
  }
}

function clampTimeout(value: number | undefined): number {
  if (value === undefined) return DEFAULT_SHELL_TIMEOUT_MS
  if (!Number.isFinite(value) || value <= 0) {
    throw new SafetyError('invalid_tool_input', 'The command timeout must be positive.')
  }
  return Math.min(Math.floor(value), MAX_TIMEOUT_MS)
}

function clampLimit(value: number | undefined): number {
  if (value === undefined) return DEFAULT_SHELL_OUTPUT_LIMIT
  if (!Number.isFinite(value) || value <= 0) {
    throw new SafetyError('invalid_tool_input', 'The output limit must be positive.')
  }
  return Math.min(Math.floor(value), MAX_OUTPUT_LIMIT)
}

/** Kill the whole process tree; a killed parent must not leave children behind. */
function killTree(child: ChildProcess, platform: string): void {
  if (child.pid === undefined) {
    try {
      child.kill('SIGKILL')
    } catch {
      // ignore
    }
    return
  }
  if (platform === 'win32') {
    try {
      const killer = spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], {
        shell: false,
        windowsHide: true,
        stdio: 'ignore',
        env: childEnvironment(),
      })
      killer.on('error', () => {
        try {
          child.kill()
        } catch {
          // ignore
        }
      })
      killer.unref()
      return
    } catch {
      // fall through to SIGKILL
    }
  }
  try {
    child.kill('SIGKILL')
  } catch {
    // ignore
  }
}

/**
 * Run one command with argv only — never through a shell (checklist P5). The
 * environment is rebuilt from an allow-list, output is capped, the working
 * directory stays inside the workspace, and a timeout kills the process tree.
 */
export function runShellCommand(options: ShellRunOptions): Promise<ShellRunResult> {
  const platform = hostPlatform(options.platform)
  const argv = [...options.argv]
  if (argv.length === 0) {
    return Promise.reject(new SafetyError('invalid_tool_input', 'A command is required.'))
  }
  const program = argv[0]
  if (program === undefined || program.length === 0) {
    return Promise.reject(new SafetyError('invalid_tool_input', 'A command is required.'))
  }
  if (argv.some((item) => item.includes('\0'))) {
    return Promise.reject(
      new SafetyError('invalid_tool_input', 'A command argument must not contain a null byte.'),
    )
  }
  if (!isAbsolutePath(options.cwd, platform)) {
    throw new SafetyError('workspace_invalid_path', 'The command working folder must be absolute.')
  }
  assertProgramInsideWorkspace(program, options.cwd, platform)

  const timeoutMs = clampTimeout(options.timeoutMs)
  const limit = clampLimit(options.maxOutputBytes)
  const started = Date.now()

  return new Promise<ShellRunResult>((resolve, reject) => {
    const stdout: Buffer[] = []
    const stderr: Buffer[] = []
    let stdoutBytes = 0
    let stderrBytes = 0
    let truncated = false
    let timedOut = false
    let aborted = false
    let settled = false
    let child: ChildProcess | undefined
    let timer: ReturnType<typeof setTimeout> | undefined

    const finish = (code: number): void => {
      if (settled) return
      settled = true
      if (timer !== undefined) clearTimeout(timer)
      options.signal?.removeEventListener('abort', onAbort)
      resolve({
        code,
        stdout: Buffer.concat(stdout).toString('utf8'),
        stderr: Buffer.concat(stderr).toString('utf8'),
        timedOut,
        aborted,
        truncated,
        durationMs: Date.now() - started,
      })
    }

    const stop = (): void => {
      if (child) killTree(child, platform)
    }

    const onAbort = (): void => {
      if (settled) return
      aborted = true
      stop()
      finish(-1)
    }

    try {
      child = spawn(program, argv.slice(1), {
        shell: false,
        windowsHide: true,
        cwd: options.cwd,
        env: childEnvironment(options.env),
        stdio: ['ignore', 'pipe', 'pipe'],
        detached: false,
      })
    } catch {
      finish(-1)
      return
    }

    timer = setTimeout(() => {
      if (settled) return
      timedOut = true
      stop()
      finish(-1)
    }, timeoutMs)
    ;(timer as { unref?: () => void }).unref?.()

    options.signal?.addEventListener('abort', onAbort, { once: true })
    if (options.signal?.aborted) {
      onAbort()
      return
    }

    child.on('error', (error) => {
      settled = true
      if (timer !== undefined) clearTimeout(timer)
      options.signal?.removeEventListener('abort', onAbort)
      reject(
        new SafetyError('shell_command_denied', 'That command could not be started.', {
          code: (error as NodeJS.ErrnoException).code ?? 'spawn_failed',
        }),
      )
    })
    child.on('close', (code) => finish(code ?? -1))

    child.stdout?.on('data', (chunk: Buffer) => {
      if (settled) return
      const room = limit - stdoutBytes
      if (room <= 0) return
      stdoutBytes += Math.min(chunk.byteLength, room)
      stdout.push(chunk.byteLength <= room ? chunk : chunk.subarray(0, room))
      if (chunk.byteLength > room) {
        truncated = true
        stop()
      }
    })
    child.stderr?.on('data', (chunk: Buffer) => {
      if (settled) return
      const room = limit - stderrBytes
      if (room <= 0) return
      stderrBytes += Math.min(chunk.byteLength, room)
      stderr.push(chunk.byteLength <= room ? chunk : chunk.subarray(0, room))
      if (chunk.byteLength > room) {
        truncated = true
        stop()
      }
    })
  })
}

/**
 * Absolute working directory for a shell call. A relative `cwd` is resolved
 * inside the workspace; anything that escapes is refused.
 */
export function resolveShellCwd(
  workspaceDir: string,
  requested: string | undefined,
  platform?: string,
): string {
  const p = hostPlatform(platform)
  const candidate = requested ?? '.'
  const resolved = resolveWorkspacePath(workspaceDir, candidate, { platform: p, allowRoot: true })
  if (!isWithinPath(workspaceDir, resolved, p)) {
    throw new SafetyError('workspace_escape', 'The command folder is outside the workspace.')
  }
  if (path.isAbsolute(resolved) === false) {
    throw new SafetyError('workspace_invalid_path', 'The command folder must be absolute.')
  }
  return resolved
}
