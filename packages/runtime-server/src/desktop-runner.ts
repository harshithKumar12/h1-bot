import { spawn } from 'node:child_process'
import { childEnvironment, nodeCommandRunner, type CommandRunner } from '@h1bot/safety'

/**
 * The runner the desktop sidecar gives the OS credential store.
 *
 * Windows PowerShell 5.1 drops a large single stdin write, so the credential
 * helper (which streams a whole script to `powershell -Command -`) exits 0 with
 * an empty stdout and every secret read fails with `secret_store_failed`.
 * Writing the same bytes one line at a time is byte-identical for the script
 * and makes the store work. Requested upstream in `docs/CONTRACT-REQUESTS.md`.
 *
 * Everything else (argv only, sanitized environment, timeout, output cap) is
 * the same contract as `nodeCommandRunner`, which stays the fallback.
 */

const DEFAULT_TIMEOUT_MS = 20_000
const DEFAULT_OUTPUT_LIMIT = 1024 * 1024

export interface RunResult {
  readonly code: number
  readonly stdout: string
  readonly stderr: string
  readonly timedOut: boolean
  readonly truncated: boolean
}

function feedScriptByLine(
  command: string,
  args: readonly string[],
  input: string,
  timeoutMs: number,
  limit: number,
): Promise<RunResult> {
  return new Promise((resolve) => {
    const stdout: Buffer[] = []
    const stderr: Buffer[] = []
    let accepted = 0
    let timedOut = false
    let truncated = false
    let settled = false
    let child: ReturnType<typeof spawn> | undefined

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
        // The child is already gone.
      }
      done(-1)
    }, timeoutMs)
    ;(timer as { unref?: () => void }).unref?.()

    child.on('error', () => done(-1))
    child.on('close', (code) => done(code ?? -1))
    child.stdout?.on('data', (chunk: Buffer) => {
      if (truncated) return
      accepted += chunk.byteLength
      if (accepted > limit) {
        truncated = true
        return
      }
      stdout.push(chunk)
    })
    child.stderr?.on('data', (chunk: Buffer) => {
      if (truncated) return
      stderr.push(chunk)
    })

    try {
      for (const line of input.split('\n')) child.stdin?.write(`${line}\n`)
      child.stdin?.end()
    } catch {
      // The child may have exited already.
    }
  })
}

export function desktopCommandRunner(
  base: CommandRunner = nodeCommandRunner,
  platform: NodeJS.Platform = process.platform,
): CommandRunner {
  if (platform !== 'win32') return base
  return {
    run(command, args, options) {
      if (options?.input === undefined || !command.toLowerCase().includes('powershell')) {
        return base.run(command, args, options)
      }
      return feedScriptByLine(
        command,
        args,
        options.input,
        options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
        options.maxOutputBytes ?? DEFAULT_OUTPUT_LIMIT,
      )
    },
  }
}
