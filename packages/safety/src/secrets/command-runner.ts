import { spawn, type ChildProcess } from 'node:child_process'
import { childEnvironment } from '../util/child-env.js'

export interface CommandRunOptions {
  readonly input?: string
  readonly timeoutMs?: number
  readonly maxOutputBytes?: number
}

export interface CommandRunResult {
  readonly code: number
  readonly stdout: string
  readonly stderr: string
  readonly timedOut: boolean
  readonly truncated: boolean
}

/** Seam for tests: no test ever needs to touch a real credential store. */
export interface CommandRunner {
  run(command: string, args: readonly string[], options?: CommandRunOptions): Promise<CommandRunResult>
}

const DEFAULT_TIMEOUT_MS = 20_000
const DEFAULT_OUTPUT_LIMIT = 1024 * 1024

/**
 * Run a helper binary with argv only (never a shell) and a sanitized
 * environment, so a secret can never leak into a command line or a child's
 * inherited variables.
 */
export const nodeCommandRunner: CommandRunner = {
  run(command, args, options = {}) {
    return new Promise<CommandRunResult>((resolve) => {
      const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
      const limit = options.maxOutputBytes ?? DEFAULT_OUTPUT_LIMIT
      const stdout: Buffer[] = []
      const stderr: Buffer[] = []
      let stdoutBytes = 0
      let stderrBytes = 0
      let truncated = false
      let timedOut = false
      let settled = false
      let child: ChildProcess | undefined

      const done = (code: number): void => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        resolve({
          code,
          stdout: Buffer.concat(stdout).toString('utf8'),
          stderr: Buffer.concat(stderr).toString('utf8'),
          timedOut,
          truncated,
        })
      }

      try {
        child = spawn(command, [...args], {
          shell: false,
          windowsHide: true,
          env: childEnvironment(),
          stdio: ['pipe', 'pipe', 'pipe'],
        })
      } catch {
        resolve({ code: -1, stdout: '', stderr: '', timedOut: false, truncated: false })
        return
      }

      const timer = setTimeout(() => {
        timedOut = true
        try {
          child?.kill('SIGKILL')
        } catch {
          // Best effort; the promise settles regardless.
        }
        done(-1)
      }, timeoutMs)
      ;(timer as { unref?: () => void }).unref?.()

      child.on('error', () => done(-1))
      child.on('close', (code) => done(code ?? -1))
      child.stdout?.on('data', (chunk: Buffer) => {
        if (settled) return
        stdoutBytes += chunk.byteLength
        if (stdoutBytes > limit) {
          truncated = true
          stdout.push(chunk.subarray(0, Math.max(limit - (stdoutBytes - chunk.byteLength), 0)))
          try {
            child?.kill('SIGKILL')
          } catch {
            // ignore
          }
          done(-1)
          return
        }
        stdout.push(chunk)
      })
      child.stderr?.on('data', (chunk: Buffer) => {
        if (settled) return
        stderrBytes += chunk.byteLength
        if (stderrBytes > limit) {
          truncated = true
          stderr.push(chunk.subarray(0, Math.max(limit - (stderrBytes - chunk.byteLength), 0)))
          return
        }
        stderr.push(chunk)
      })

      try {
        if (options.input !== undefined) child.stdin?.end(options.input)
        else child.stdin?.end()
      } catch {
        // The child may have exited already.
      }
    })
  },
}
