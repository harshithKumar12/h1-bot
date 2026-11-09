/**
 * Desktop sidecar entry (S9 packaging).
 *
 * The desktop shell spawns this file as its own process (a renamed Bun runtime,
 * see `apps/desktop/scripts/build-runtime.mjs`) and keeps the window closed
 * until the `ready` line arrives. Configuration comes from the environment the
 * shell passes; nothing here decides paths or URLs on its own.
 *
 * Output rules:
 * - stdout carries one machine-readable line per event, and never a secret;
 * - the launch token is only ever in the `0600` descriptor file the server
 *   writes, which the shell reads;
 * - stderr is a human log, kept in memory by the shell for the error screen.
 *
 * Shutdown: the shell asks politely by writing `shutdown` to stdin (Windows has
 * no real SIGTERM for child processes) and closes the pipe on quit, which also
 * ends this process when the shell dies without saying goodbye.
 */
import { createOsSecrets } from '@h1bot/safety'
import { desktopCommandRunner } from './desktop-runner.js'
import { startLocalServer, isDevEnvEnabled, type LocalServerHandle } from './index.js'

type Line = Record<string, unknown>

function emit(line: Line): void {
  process.stdout.write(`${JSON.stringify(line)}\n`)
}

function log(line: string): void {
  process.stderr.write(`[h1bot-runtime] ${line}\n`)
}

async function main(): Promise<void> {
  const env = process.env
  // Same source selection the server makes, except the OS store is built here
  // with the desktop runner. A dev `.env` source is still refused by the server
  // in packaged builds.
  const secrets = isDevEnvEnabled(env) ? undefined : createOsSecrets({ runner: desktopCommandRunner() })
  const handle: LocalServerHandle = await startLocalServer({
    env,
    logger: log,
    ...(secrets === undefined ? {} : { secrets }),
  })

  emit({
    type: 'ready',
    url: handle.url,
    port: handle.port,
    pid: process.pid,
    descriptorPath: handle.descriptorPath,
    startedAt: handle.startedAt,
  })

  let stopping = false
  const stop = (reason: string): void => {
    if (stopping) return
    stopping = true
    log(`stopping (${reason})`)
    void handle.close().then(
      () => process.exit(0),
      () => process.exit(1),
    )
  }

  process.on('SIGTERM', () => stop('SIGTERM'))
  process.on('SIGINT', () => stop('SIGINT'))

  // The shell writes `shutdown\n`; its pipe closing means the shell is gone.
  let pending = ''
  process.stdin.setEncoding('utf8')
  process.stdin.on('data', (chunk: string) => {
    pending += chunk
    if (pending.includes('shutdown')) stop('stdin')
  })
  process.stdin.on('end', () => stop('stdin-end'))
  process.stdin.on('error', () => stop('stdin-error'))
  process.stdin.resume()
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error)
  emit({ type: 'failed', message })
  log(`startup failed: ${message}`)
  process.exitCode = 1
})
