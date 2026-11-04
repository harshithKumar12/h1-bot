import { spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'

/**
 * Runs oxlint and forwards its output to stdout.
 *
 * Same reason as scripts/test.ts: bun can swallow a child command's output when
 * that command exits non-zero, which leaves a failing lint with no diagnostics on
 * Windows. Forwarding from this process keeps the report visible and returns the
 * real exit code.
 */
const require = createRequire(import.meta.url)
const cli = join(dirname(require.resolve('oxlint/package.json')), 'bin', 'oxlint')
const targets = process.argv.slice(2)
const args = ['--deny-warnings', ...(targets.length > 0 ? targets : ['src', 'test', 'scripts'])]

const child = spawn(process.execPath, [cli, ...args], {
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
