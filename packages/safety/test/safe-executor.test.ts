import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import type { PermissionContext } from '@h1bot/contracts'
import { SafetyError } from '../src/errors.js'
import { SafeExecutor } from '../src/execution/safe-executor.js'
import { ApprovalGate } from '../src/permissions/approval-gate.js'
import { PermissionEngine } from '../src/permissions/engine.js'
import { Redactor } from '../src/redaction/redactor.js'
import type { ToolAuditEntry } from '../src/types.js'
import { BoundedWorkspace } from '../src/workspace/bounded-workspace.js'
import { asRecord, makeTempDir, removeTempDir } from './helpers.js'

let root: string
let context: PermissionContext
let redactor: Redactor
let audit: ToolAuditEntry[]

function clock() {
  let value = 1_000_000
  return {
    now: () => value,
    advance: (ms: number) => {
      value += ms
    },
  }
}

interface Harness {
  executor: SafeExecutor
  engine: PermissionEngine
  gate: ApprovalGate
  workspace: BoundedWorkspace
  time: ReturnType<typeof clock>
}

function harness(level: PermissionContext['level'], decide?: 'approved' | 'rejected'): Harness {
  const time = clock()
  const gate = new ApprovalGate({
    now: time.now,
    onChange: (record) => {
      if (record.status === 'pending' && decide !== undefined) gate.decide(record.id, decide)
    },
  })
  const engine = new PermissionEngine({ gate, redactor, now: time.now, platform: 'win32' })
  const workspace = new BoundedWorkspace({ root, platform: 'win32' })
  const executor = new SafeExecutor({
    engine,
    workspace,
    platform: 'win32',
    now: time.now,
    onAudit: (entry) => audit.push(entry),
  })
  context = { botId: 'bot_1', taskId: 'task_1', workspaceDir: root, level }
  return { executor, engine, gate, workspace, time }
}

async function seedSearchTree(workspace: BoundedWorkspace) {
  await workspace.writeFile('a.txt', 'alpha\nbeta\nALPHA')
  await workspace.writeFile('b.md', 'alpha')
  await workspace.writeFile('sub/c.txt', 'nothing here', { createParents: true })
}

beforeEach(async () => {
  root = await makeTempDir()
  redactor = new Redactor()
  audit = []
})

afterEach(async () => {
  await removeTempDir(root)
})

describe('safe executor: read tools', () => {
  test('reads a file inside the workspace', async () => {
    const { executor, workspace } = harness('read_only')
    await workspace.writeFile('a.txt', 'hello')

    const result = await executor.execute(context, { name: 'read_file', input: { path: 'a.txt' } })
    expect(result.ok).toBe(true)
    expect(result.tool).toBe('read_file')
    expect(result.decision).toBe('allow')
    expect(asRecord(result.output).content).toBe('hello')
  })

  test('lists a folder and stats a file', async () => {
    const { executor, workspace } = harness('read_only')
    await workspace.writeFile('dir/a.txt', 'x', { createParents: true })

    const listed = asRecord(
      (await executor.execute(context, { name: 'list_dir', input: {} })).output,
    )
    const names = (listed.entries as Array<{ name: string }>).map((entry) => entry.name)
    expect(names).toContain('dir')

    const stat = asRecord(
      (await executor.execute(context, { name: 'stat_file', input: { path: 'dir/a.txt' } })).output,
    )
    expect(stat.type).toBe('file')
  })

  test('refuses a path outside the workspace before touching disk', async () => {
    const { executor, workspace } = harness('read_only')
    await workspace.writeFile('a.txt', 'x')

    await expect(
      executor.execute(context, { name: 'read_file', input: { path: '../escape.txt' } }),
    ).rejects.toMatchObject({
      safetyCode: 'permission_denied',
      details: expect.objectContaining({ reasons: expect.arrayContaining(['workspace_escape']) }),
    })
  })

  test('refuses an unknown tool', async () => {
    const { executor } = harness('workspace_write')
    await expect(
      executor.execute(context, { name: 'frobnicate', input: {} }),
    ).rejects.toMatchObject({ safetyCode: 'permission_denied' })
  })
})

describe('safe executor: strict input schemas', () => {
  test('refuses unknown, missing and mistyped fields', async () => {
    const { executor, workspace } = harness('read_only')
    await workspace.writeFile('a.txt', 'x')

    await expect(
      executor.execute(context, { name: 'read_file', input: { path: 'a.txt', extra: 1 } }),
    ).rejects.toMatchObject({ safetyCode: 'invalid_tool_input' })

    await expect(
      executor.execute(context, { name: 'read_file', input: { path: 'a.txt', encoding: 'utf16' } }),
    ).rejects.toMatchObject({ safetyCode: 'invalid_tool_input' })

    await expect(
      executor.execute(context, { name: 'search_text', input: { query: 'x', maxResults: 0 } }),
    ).rejects.toMatchObject({ safetyCode: 'invalid_tool_input' })

    await expect(
      executor.execute(context, { name: 'search_text', input: { query: 'x', glob: '../*.ts' } }),
    ).rejects.toMatchObject({ safetyCode: 'invalid_tool_input' })
  })

  test('refuses prototype pollution keys', async () => {
    const { executor } = harness('read_only')
    const input = JSON.parse('{"path":"a.txt","__proto__":{"polluted":true}}') as Record<
      string,
      unknown
    >
    await expect(executor.execute(context, { name: 'read_file', input })).rejects.toBeInstanceOf(
      SafetyError,
    )
  })

  test('refuses a missing required field', async () => {
    const { executor } = harness('read_only')
    await expect(
      executor.execute(context, { name: 'read_file', input: {} }),
    ).rejects.toMatchObject({ safetyCode: 'invalid_tool_input' })
  })
})

describe('safe executor: search_text', () => {
  test('finds literal matches line by line', async () => {
    const { executor, workspace } = harness('read_only')
    await seedSearchTree(workspace)

    const output = asRecord(
      (await executor.execute(context, { name: 'search_text', input: { query: 'alpha' } })).output,
    )
    const hits = output.hits as Array<{ path: string; line: number }>
    expect(hits).toHaveLength(3)
    expect(hits.map((hit) => hit.path)).toContain('a.txt')
  })

  test('honours case sensitivity and a file glob', async () => {
    const { executor, workspace } = harness('read_only')
    await seedSearchTree(workspace)

    const sensitive = asRecord(
      (
        await executor.execute(context, {
          name: 'search_text',
          input: { query: 'alpha', caseSensitive: true },
        })
      ).output,
    )
    const caseHits = sensitive.hits as Array<{ path: string; line: number }>
    expect(caseHits.map((hit) => hit.path).toSorted()).toEqual(['a.txt', 'b.md'])
    expect(caseHits.map((hit) => hit.line)).toEqual([1, 1])

    const globbed = asRecord(
      (
        await executor.execute(context, {
          name: 'search_text',
          input: { query: 'alpha', glob: '*.md' },
        })
      ).output,
    )
    expect((globbed.hits as Array<{ path: string }>).map((hit) => hit.path)).toEqual(['b.md'])
  })

  test('stops at maxResults and marks the result truncated', async () => {
    const { executor, workspace } = harness('read_only')
    await seedSearchTree(workspace)

    const output = asRecord(
      (
        await executor.execute(context, {
          name: 'search_text',
          input: { query: 'alpha', maxResults: 1 },
        })
      ).output,
    )
    expect(output.hits).toHaveLength(1)
    expect(output.truncated).toBe(true)
  })

  test('redacts secrets that appear in a matched line', async () => {
    const { executor, workspace } = harness('read_only')
    redactor.registerSecret('test', 'super-secret-value-1')
    await workspace.writeFile('leak.txt', 'key=super-secret-value-1')

    const output = asRecord(
      (await executor.execute(context, { name: 'search_text', input: { query: 'key=' } })).output,
    )
    const hits = output.hits as Array<{ text: string }>
    expect(hits[0]?.text).not.toContain('super-secret-value-1')
  })
})

describe('safe executor: approvals', () => {
  test('asks before a destructive delete and records the approval id', async () => {
    const { executor, workspace } = harness('workspace_write', 'approved')
    await workspace.writeFile('gone.txt', 'bye')

    const result = await executor.execute(context, {
      name: 'delete_file',
      input: { path: 'gone.txt' },
    })
    expect(result.ok).toBe(true)
    expect(result.decision).toBe('ask')
    expect(result.approvalId).toBeDefined()
    expect(await workspace.exists('gone.txt')).toBe(false)
  })

  test('refuses when the human rejects', async () => {
    const { executor, workspace } = harness('workspace_write', 'rejected')
    await workspace.writeFile('keep.txt', 'mine')

    await expect(
      executor.execute(context, { name: 'delete_file', input: { path: 'keep.txt' } }),
    ).rejects.toMatchObject({ safetyCode: 'approval_rejected' })
    expect(await workspace.exists('keep.txt')).toBe(true)
  })

  test('accepts an approval collected earlier by the UI', async () => {
    const { executor, engine, gate, workspace } = harness('workspace_write')
    await workspace.writeFile('gone.txt', 'bye')
    const call = { name: 'delete_file', input: { path: 'gone.txt' } }
    const request = gate.create(context, call, 'delete it', { mandatory: true })
    gate.decide(request.id, 'approved')

    const result = await executor.execute(context, call, { approvalId: request.id })
    expect(result.approvalId).toBe(request.id)
    expect(await workspace.exists('gone.txt')).toBe(false)
    expect(engine.gate.get(request.id)?.consumedAt).toBeDefined()
  })

  test('an approval for one task cannot be replayed for another', async () => {
    const { executor, gate, workspace } = harness('workspace_write')
    await workspace.writeFile('gone.txt', 'bye')
    const call = { name: 'delete_file', input: { path: 'gone.txt' } }
    const request = gate.create(context, call, 'delete it', { mandatory: true })
    gate.decide(request.id, 'approved')

    await expect(
      executor.execute({ ...context, taskId: 'task_2' }, call, { approvalId: request.id }),
    ).rejects.toMatchObject({ safetyCode: 'approval_fingerprint_mismatch' })
    expect(await workspace.exists('gone.txt')).toBe(true)
  })

  test('an approval cannot be reused for a second call', async () => {
    const { executor, gate, workspace } = harness('workspace_write')
    await workspace.writeFile('gone.txt', 'bye')
    const call = { name: 'delete_file', input: { path: 'gone.txt' } }
    const request = gate.create(context, call, 'delete it', { mandatory: true })
    gate.decide(request.id, 'approved')

    await executor.execute(context, call, { approvalId: request.id })
    await workspace.writeFile('gone.txt', 'again')
    await expect(
      executor.execute(context, call, { approvalId: request.id }),
    ).rejects.toMatchObject({ safetyCode: 'approval_replayed' })
  })

  test('read_only cannot write, even with an approval waiting', async () => {
    const { executor, gate, workspace } = harness('read_only')
    const request = gate.create(
      context,
      { name: 'write_file', input: { path: 'x.txt', content: 'x' } },
      'write it',
    )
    gate.decide(request.id, 'approved')

    await expect(
      executor.execute(
        context,
        { name: 'write_file', input: { path: 'x.txt', content: 'x' } },
        { approvalId: request.id },
      ),
    ).rejects.toMatchObject({ safetyCode: 'permission_denied' })
    expect(await workspace.exists('x.txt')).toBe(false)
  })
})

describe('safe executor: writes and revert', () => {
  test('writes a file and reverts it away', async () => {
    const { executor } = harness('workspace_write')

    const result = await executor.execute(context, {
      name: 'write_file',
      input: { path: 'made.txt', content: 'made', createParents: true },
    })
    expect(result.snapshotId).toBeDefined()
    expect(await readFile(path.join(root, 'made.txt'), 'utf8')).toBe('made')

    const reverted = asRecord(await executor.revert(context, result.snapshotId!))
    expect(reverted.ok).toBe(true)
    expect(reverted.deleted).toBe(1)
    await expect(readFile(path.join(root, 'made.txt'), 'utf8')).rejects.toMatchObject({
      code: 'ENOENT',
    })
  })

  test('overwrites a file and reverts to the old content', async () => {
    const { executor, workspace } = harness('workspace_write')
    await workspace.writeFile('note.txt', 'before')

    const result = await executor.execute(context, {
      name: 'write_file',
      input: { path: 'note.txt', content: 'after' },
    })
    expect(await readFile(path.join(root, 'note.txt'), 'utf8')).toBe('after')

    await executor.revert(context, result.snapshotId!)
    expect(await readFile(path.join(root, 'note.txt'), 'utf8')).toBe('before')
  })

  test('refuses to overwrite when asked not to', async () => {
    const { executor, workspace } = harness('workspace_write')
    await workspace.writeFile('note.txt', 'before')

    await expect(
      executor.execute(context, {
        name: 'write_file',
        input: { path: 'note.txt', content: 'after', overwrite: false },
      }),
    ).rejects.toMatchObject({ safetyCode: 'path_exists' })
    expect(await readFile(path.join(root, 'note.txt'), 'utf8')).toBe('before')
  })

  test('a recursive delete can be undone', async () => {
    const { executor, workspace } = harness('workspace_write', 'approved')
    await workspace.writeFile('tree/a.txt', 'a', { createParents: true })
    await workspace.writeFile('tree/sub/b.txt', 'b', { createParents: true })

    const result = await executor.execute(context, {
      name: 'delete_file',
      input: { path: 'tree', recursive: true },
    })
    expect(await workspace.exists('tree')).toBe(false)

    await executor.revert(context, result.snapshotId!)
    expect(await readFile(path.join(root, 'tree', 'a.txt'), 'utf8')).toBe('a')
    expect(await readFile(path.join(root, 'tree', 'sub', 'b.txt'), 'utf8')).toBe('b')
  })

  test('a move can be undone', async () => {
    const { executor, workspace } = harness('workspace_write')
    await workspace.writeFile('from.txt', 'payload')

    const result = await executor.execute(context, {
      name: 'move_file',
      input: { from: 'from.txt', to: 'to.txt' },
    })
    expect(await workspace.exists('from.txt')).toBe(false)
    expect(await readFile(path.join(root, 'to.txt'), 'utf8')).toBe('payload')

    await executor.revert(context, result.snapshotId!)
    expect(await readFile(path.join(root, 'from.txt'), 'utf8')).toBe('payload')
    expect(await workspace.exists('to.txt')).toBe(false)
  })

  test('mkdir is snapshotted so revert removes it', async () => {
    const { executor, workspace } = harness('workspace_write')
    const result = await executor.execute(context, {
      name: 'mkdir',
      input: { path: 'newdir' },
    })
    expect(await workspace.exists('newdir')).toBe(true)

    await executor.revert(context, result.snapshotId!)
    expect(await workspace.exists('newdir')).toBe(false)
  })

  test('revert refuses an unknown snapshot', async () => {
    const { executor } = harness('workspace_write')
    await expect(executor.revert(context, 'snap_missing')).rejects.toMatchObject({
      safetyCode: 'path_not_found',
    })
  })
})

describe('safe executor: shell', () => {
  test('runs a read-only command at the restricted level', async () => {
    const { executor } = harness('restricted_shell')
    const result = await executor.execute(context, {
      name: 'shell',
      input: { argv: ['bun', '--version'] },
    })
    const output = asRecord(result.output)
    expect(output.code).toBe(0)
    expect(String(output.stdout).length).toBeGreaterThan(0)
    expect(output.timedOut).toBe(false)
  })

  test('accepts a tokenized command string without a shell', async () => {
    const { executor } = harness('restricted_shell')
    const result = await executor.execute(context, {
      name: 'shell',
      input: { command: 'bun --version' },
    })
    expect(asRecord(result.output).code).toBe(0)
  })

  test('refuses an absolute program path outside the workspace', async () => {
    const { executor } = harness('restricted_shell')
    await expect(
      executor.execute(context, {
        name: 'shell',
        input: { argv: [process.execPath, '--version'] },
      }),
    ).rejects.toMatchObject({ safetyCode: 'workspace_escape' })
  })

  test('refuses shell metacharacters', async () => {
    const { executor } = harness('restricted_shell')
    await expect(
      executor.execute(context, {
        name: 'shell',
        input: { command: 'echo hi && rm -rf /' },
      }),
    ).rejects.toMatchObject({ safetyCode: 'permission_denied' })
  })

  test('refuses a dangerous program outright', async () => {
    const { executor } = harness('restricted_shell')
    for (const program of ['rm', 'del', 'powershell', 'cmd', 'shutdown']) {
      await expect(
        executor.execute(context, { name: 'shell', input: { argv: [program, 'x'] } }),
      ).rejects.toMatchObject({ safetyCode: 'permission_denied' })
    }
  })

  test('refuses shell at a lower permission level', async () => {
    const { executor } = harness('workspace_write')
    await expect(
      executor.execute(context, {
        name: 'shell',
        input: { argv: ['bun', '--version'] },
      }),
    ).rejects.toMatchObject({ safetyCode: 'permission_denied' })
  })

  test('asks before a network program runs', async () => {
    const { executor } = harness('restricted_shell', 'rejected')
    await expect(
      executor.execute(context, { name: 'shell', input: { argv: ['curl', 'https://example.com'] } }),
    ).rejects.toMatchObject({ safetyCode: 'approval_rejected' })
  })

  test('refuses a working folder outside the workspace', async () => {
    const { executor } = harness('restricted_shell')
    await expect(
      executor.execute(context, {
        name: 'shell',
        input: { argv: ['bun', '--version'], cwd: '..' },
      }),
    ).rejects.toMatchObject({ safetyCode: 'permission_denied' })
  })

  test('rejects an out-of-range timeout', async () => {
    const { executor } = harness('restricted_shell')
    await expect(
      executor.execute(context, {
        name: 'shell',
        input: { argv: ['bun', '--version'], timeoutMs: 0 },
      }),
    ).rejects.toMatchObject({ safetyCode: 'invalid_tool_input' })
  })

  test('redacts registered secrets from command output', async () => {
    const secret = 'my-custom-secret-value-42'
    redactor.registerSecret('test', secret)
    // Running arbitrary code is a mutating call, so the human pre-approves it.
    const { executor } = harness('restricted_shell', 'approved')

    const result = await executor.execute(context, {
      name: 'shell',
      input: { argv: ['bun', '-e', `console.log('${secret}')`] },
    })
    const output = asRecord(result.output)
    expect(output.code).toBe(0)
    expect(String(output.stdout)).not.toContain(secret)
    expect(String(output.stdout)).toContain('[redacted]')
  })
})

describe('safe executor: tools without a local implementation', () => {
  test('network, browser and computer refuse after approval', async () => {
    const { executor } = harness('workspace_write', 'approved')
    for (const tool of ['network', 'browser', 'computer']) {
      await expect(
        executor.execute(context, { name: tool, input: {} }),
      ).rejects.toMatchObject({ safetyCode: 'tool_not_supported' })
    }
  })
})

describe('safe executor: audit trail', () => {
  test('records successes without tool input or output', async () => {
    const { executor, workspace } = harness('workspace_write')
    await workspace.writeFile('a.txt', 'secret-inside-file')

    await executor.execute(context, { name: 'read_file', input: { path: 'a.txt' } })

    expect(audit).toHaveLength(1)
    const entry = audit[0]!
    expect(entry.ok).toBe(true)
    expect(entry.tool).toBe('read_file')
    expect(entry.decision).toBe('allow')
    expect(Object.keys(entry)).not.toContain('input')
    expect(Object.keys(entry)).not.toContain('output')
    expect(JSON.stringify(entry)).not.toContain('a.txt')
    expect(JSON.stringify(entry)).not.toContain('secret-inside-file')
    expect(Object.isFrozen(entry)).toBe(true)
  })

  test('records refusals with a stable error code', async () => {
    const { executor } = harness('read_only')
    await expect(
      executor.execute(context, { name: 'read_file', input: { path: '../x.txt' } }),
    ).rejects.toBeInstanceOf(SafetyError)

    expect(audit).toHaveLength(1)
    expect(audit[0]?.ok).toBe(false)
    expect(audit[0]?.errorCode).toBe('permission_denied')
    expect(audit[0]?.decision).toBe('deny')
  })

  test('records the approval id on an approved call', async () => {
    const { executor, workspace } = harness('workspace_write', 'approved')
    await workspace.writeFile('gone.txt', 'x')
    const result = await executor.execute(context, {
      name: 'delete_file',
      input: { path: 'gone.txt' },
    })
    expect(audit[0]?.approvalId).toBe(result.approvalId)
    expect(audit[0]?.ok).toBe(true)
  })

  test('a throwing audit listener never breaks execution', async () => {
    const time = clock()
    const gate = new ApprovalGate({ now: time.now })
    const engine = new PermissionEngine({ gate, redactor, now: time.now, platform: 'win32' })
    const workspace = new BoundedWorkspace({ root, platform: 'win32' })
    const executor = new SafeExecutor({
      engine,
      workspace,
      platform: 'win32',
      onAudit: () => {
        throw new Error('listener exploded')
      },
    })
    await workspace.writeFile('a.txt', 'ok')
    const result = await executor.execute(context, { name: 'read_file', input: { path: 'a.txt' } })
    expect(result.ok).toBe(true)
  })
})
