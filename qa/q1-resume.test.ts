/**
 * Q1 — kill-the-app test.
 *
 * The real local server (lock + guard + SQLite runtime) runs in a child process.
 * A task with three todos starts; on the second todo the child kills itself
 * with SIGKILL *after* the tool effect is committed. The app is then restarted
 * exactly as a user would: same data dir, `autoResume` on. The task must finish,
 * the second todo's step must report `resumed: true`, and no finished work or
 * committed side effect may run twice.
 */
import { spawn, type ChildProcess } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, test } from 'bun:test'
import type { EventEnvelope } from '../packages/contracts/src/index.js'
import { cleanupDir, serverEnv, sleep, tempDir, waitFor } from './support/env.js'

interface Descriptor {
  readonly url: string
  readonly token: string
  readonly pid: number
}

interface TaskDetail {
  readonly id: string
  readonly state: string
  readonly todos: readonly { readonly id: string; readonly status: string }[]
  readonly steps: readonly {
    readonly todoId?: string
    readonly state: string
    readonly attempts: number
  }[]
}

const fixture = join(import.meta.dir, 'fixtures', 'resume-child.ts')

function readDescriptor(path: string): Descriptor | null {
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8')) as Partial<Descriptor>
    if (
      typeof parsed.url === 'string' &&
      typeof parsed.token === 'string' &&
      typeof parsed.pid === 'number'
    ) {
      return parsed as Descriptor
    }
    return null
  } catch {
    return null
  }
}

async function waitForDescriptor(path: string, pid: number, timeoutMs = 30_000): Promise<Descriptor> {
  return waitFor(
    async () => readDescriptor(path),
    (descriptor) => descriptor !== null && descriptor.pid === pid,
    timeoutMs,
  ) as Promise<Descriptor>
}

interface ChildRun {
  readonly child: ChildProcess
  readonly exited: Promise<{ code: number | null; signal: NodeJS.Signals | null }>
  stderr(): string
}

function spawnChild(env: Record<string, string | undefined>): ChildRun {
  const child = spawn(process.execPath, [fixture], {
    env: { ...process.env, ...env },
    stdio: ['ignore', 'ignore', 'pipe'],
    windowsHide: true,
  })
  let stderr = ''
  child.stderr?.on('data', (chunk: Buffer | string) => {
    stderr += String(chunk)
  })
  const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) => {
    child.once('exit', (code, signal) => resolve({ code, signal }))
  })
  return { child, exited, stderr: () => stderr }
}

async function callJson<T>(
  descriptor: Descriptor,
  method: string,
  path: string,
  body?: unknown,
): Promise<T> {
  const payload = method === 'GET' ? undefined : (body ?? {})
  const response = await fetch(`${descriptor.url}${path}`, {
    method,
    headers: {
      authorization: `Bearer ${descriptor.token}`,
      ...(payload === undefined ? {} : { 'content-type': 'application/json' }),
    },
    ...(payload === undefined ? {} : { body: JSON.stringify(payload) }),
  })
  const text = await response.text()
  if (!response.ok) throw new Error(`${method} ${path} -> ${response.status}: ${text}`)
  return (text === '' ? null : JSON.parse(text)) as T
}

function journalLines(path: string): string[] {
  return readFileSync(path, 'utf8')
    .split(/\r?\n/)
    .filter((line) => line !== '')
}

function count(lines: readonly string[], line: string): number {
  return lines.filter((entry) => entry === line).length
}

async function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  const timer = sleep(ms).then(() => {
    throw new Error(message)
  })
  return Promise.race([promise, timer])
}

async function waitForJournalLine(path: string, line: string, timeoutMs = 30_000): Promise<void> {
  await waitFor(
    async () => journalLines(path),
    (lines) => lines.includes(line),
    timeoutMs,
  )
}

async function stopChild(run: ChildRun | undefined): Promise<void> {
  if (run === undefined) return
  if (run.child.exitCode !== null || run.child.signalCode !== null) return
  run.child.kill()
  await withTimeout(run.exited, 10_000, 'the QA child did not stop').catch(() => undefined)
}

describe('Q1 kill-the-app resume', () => {
  test(
    'a SIGKILL mid-step resumes the task without replaying finished work or committed effects',
    async () => {
      const dir = tempDir('h1bot-qa-q1-')
      const journalPath = join(dir, 'journal.log')
      const descriptorPath = join(dir, 'local-server.json')
      writeFileSync(journalPath, '')
      const env = {
        ...serverEnv(dir),
        H1BOT_AUTO_RESUME: 'true',
        QA_JOURNAL: journalPath,
        QA_CRASH: '1',
        QA_CRASH_TODO: 't2',
      }

      let first: ChildRun | undefined
      let second: ChildRun | undefined
      try {
        first = spawnChild(env)
        const firstDescriptor = await waitForDescriptor(descriptorPath, first.child.pid ?? -1)

        const bot = await callJson<{ id: string }>(firstDescriptor, 'POST', '/api/bots', {
          name: 'Q1 crash bot',
        })
        const task = await callJson<TaskDetail>(firstDescriptor, 'POST', '/api/tasks', {
          botId: bot.id,
          goal: 'Q1 crash resume',
          todos: [
            { id: 't1', title: 'first' },
            { id: 't2', title: 'second' },
            { id: 't3', title: 'third' },
          ],
        })

        await callJson(firstDescriptor, 'POST', `/api/tasks/${task.id}/start`)
        try {
          await waitForJournalLine(journalPath, 'crash')
        } catch (error) {
          throw new Error(
            `the child never reached the crash point. stderr:\n${first.stderr()}`,
            { cause: error },
          )
        }
        const exit = await withTimeout(first.exited, 15_000, 'the killed child never exited')
        expect(exit.code !== 0 || exit.signal !== null).toBe(true)

        // The restart must not need a full lease timeout: the owner pid is dead.
        second = spawnChild({ ...env, QA_CRASH: '0' })
        const secondDescriptor = await waitForDescriptor(descriptorPath, second.child.pid ?? -1)

        const detail = await waitFor(
          () => callJson<TaskDetail>(secondDescriptor, 'GET', `/api/tasks/${task.id}`),
          (current) => current.state === 'done',
          30_000,
        )
        expect(detail.state).toBe('done')
        expect(detail.todos.map((todo) => `${todo.id}:${todo.status}`)).toEqual([
          't1:done',
          't2:done',
          't3:done',
        ])

        // One step row per todo (resume reuses the interrupted row), and the
        // resumed todo counts its second attempt.
        const secondTodoSteps = detail.steps.filter((step) => step.todoId === 't2')
        expect(secondTodoSteps).toHaveLength(1)
        expect(secondTodoSteps[0]?.state).toBe('done')
        expect(secondTodoSteps[0]?.attempts).toBe(2)

        const events = await callJson<EventEnvelope[]>(
          secondDescriptor,
          'GET',
          `/api/tasks/${task.id}/events`,
        )
        const resumed = events.filter(
          (event) =>
            event.type === 'step.start' &&
            (event.payload as { todoId?: unknown }).todoId === 't2' &&
            (event.payload as { resumed?: unknown }).resumed === true,
        )
        expect(resumed).toHaveLength(1)
        expect(
          events.some(
            (event) =>
              event.type === 'diagnostic' &&
              (event.payload as { reason?: unknown }).reason === 'stale_process_recovered',
          ),
        ).toBe(true)

        const lines = journalLines(journalPath)
        expect(count(lines, 'crash')).toBe(1)
        // The interrupted todo was started twice but its effect committed once.
        expect(count(lines, 'step:t1')).toBe(1)
        expect(count(lines, 'step:t2')).toBe(2)
        expect(count(lines, 'step:t3')).toBe(1)
        expect(count(lines, 'effect:write_file:side-effect-t1')).toBe(1)
        expect(count(lines, 'effect:write_file:side-effect-t2')).toBe(1)
        expect(count(lines, 'effect:write_file:side-effect-t3')).toBe(1)
        expect(lines.filter((line) => line.startsWith('effect:'))).toHaveLength(3)
      } finally {
        await stopChild(second)
        await stopChild(first)
        cleanupDir(dir)
      }
    },
    120_000,
  )
})
