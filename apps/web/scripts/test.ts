import { spawn } from 'node:child_process'

/**
 * Runs `bun test` and forwards stdout *and* stderr to stdout.
 *
 * Why: bun writes its human summary to stderr. Windows PowerShell 5.1 treats a
 * native command's stderr output as a failure, so `bun test` looked like exit 1
 * even when every test passed. Forwarding stderr onto stdout keeps the output
 * intact and makes the process exit code (which this wrapper returns verbatim)
 * the only thing a caller can act on. A real failure still exits non-zero.
 */
const child = spawn(process.execPath, ['test', ...process.argv.slice(2)], {
  stdio: ['inherit', 'pipe', 'pipe'],
})

child.stdout.on('data', (chunk: Buffer) => process.stdout.write(chunk))
child.stderr.on('data', (chunk: Buffer) => process.stdout.write(chunk))

child.on('close', (code, signal) => {
  if (signal) {
    process.kill(process.pid, signal)
    return
  }
  process.exit(code ?? 1)
})
