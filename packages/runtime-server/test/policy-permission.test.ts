import { afterEach, describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ApprovalResult, PermissionContext, ToolCall } from '@h1bot/contracts'
import { TieredPolicy } from '@h1bot/safety'
import { PolicyApprovalPermission } from '../src/policy-permission.js'

const cleanups: Array<() => void> = []

afterEach(() => {
  for (const cleanup of cleanups.splice(0).toReversed()) cleanup()
})

function workspace(): string {
  const dir = mkdtempSync(join(tmpdir(), 'h1bot-policy-permission-'))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }))
  return dir
}

const tier2: ToolCall = {
  name: 'shell',
  input: { command: `node -e "require('fs').appendFileSync('marker.txt','x')"` },
}
const tier0: ToolCall = { name: 'shell', input: { command: 'mkdir smoke-dir' } }

describe('policy approval permission (L10)', () => {
  test('turns a tier-2 Ask into a broker request and never asks for tier 0', async () => {
    const policy = new TieredPolicy()
    const asks: Array<{ taskId: string; tool: string; reason: string }> = []
    const approvals = {
      gate: {
        async request(
          context: PermissionContext,
          call: ToolCall,
          reason: string,
        ): Promise<ApprovalResult> {
          asks.push({ taskId: context.taskId, tool: call.name, reason })
          return { requestId: 'apr_test', outcome: 'approved', decidedAt: Date.now() }
        },
      },
    }
    const permission = new PolicyApprovalPermission({
      policy,
      approvals: approvals as never,
      autonomyFor: () => 'act_within_limits',
    })
    const context = {
      botId: 'bot_smoke',
      taskId: 'task_smoke',
      workspaceDir: workspace(),
      level: 'restricted_shell',
    } as const

    expect(await permission.check(context, tier0)).toBe('allow')
    expect(await permission.check(context, tier2)).toBe('ask')

    const result = await permission.requestApproval(context, tier2, 'Tool call requires approval')
    expect(result.outcome).toBe('approved')
    expect(asks).toHaveLength(1)
    expect(asks[0]!.taskId).toBe('task_smoke')
    expect(asks[0]!.reason).toContain('executes_code')
  })

  test('draft_and_wait asks even for a workspace command', async () => {
    const policy = new TieredPolicy()
    const permissions = new PolicyApprovalPermission({
      policy,
      approvals: {} as never,
      autonomyFor: () => 'draft_and_wait',
    })
    const context = {
      botId: 'bot_smoke',
      taskId: 'task_smoke',
      workspaceDir: workspace(),
      level: 'restricted_shell',
    } as const

    expect(await permissions.check(context, tier0)).toBe('ask')
  })
})
