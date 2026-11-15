import { describe, expect, test } from 'bun:test'
import {
  AGENCY_CATALOG,
  RUNBOOKS,
  RunbookError,
  STARTUP_MVP_RUNBOOK,
  findRunbook,
  interpolateGoal,
  planRunbook,
  planStep,
  roleById,
  validateRunbooks,
  type RunbookDefinition,
} from '../src/index.js'

/**
 * The four runbooks are code, so they can name a role that the snapshot renamed
 * or ask for a tool the role never declared. These tests fail the moment that
 * happens, before a run would.
 */

const RUNBOOK_IDS = ['startup-mvp', 'enterprise-feature', 'multi-channel-marketing', 'incident-response']

function steps(runbook: RunbookDefinition) {
  return runbook.phases.flatMap((phase) => phase.steps)
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

describe('runbook definitions', () => {
  test('ships the four runbooks by id and name', () => {
    expect(RUNBOOKS.map((runbook) => runbook.id)).toEqual(RUNBOOK_IDS)
    expect(RUNBOOKS.map((runbook) => runbook.name)).toEqual([
      'Startup MVP Build',
      'Enterprise Feature Build',
      'Multi-Channel Marketing Campaign',
      'Incident Response',
    ])
    expect(findRunbook('startup-mvp')).toBe(STARTUP_MVP_RUNBOOK)
    expect(findRunbook('none')).toBeUndefined()
  })

  test('every runbook validates against the catalog', () => {
    expect(() => validateRunbooks(RUNBOOKS)).not.toThrow()
  })

  test('every runbook asks for a goal and uses it in every step', () => {
    for (const runbook of RUNBOOKS) {
      expect(runbook.goalPrompt.trim().endsWith('?')).toBe(true)
      expect(runbook.summary.trim().length).toBeGreaterThan(0)
      expect(runbook.phases.length).toBeGreaterThanOrEqual(4)
      for (const phase of runbook.phases) {
        expect(phase.checkpoint).toBe(true)
        expect(phase.summary.trim().length).toBeGreaterThan(0)
        expect(phase.steps.length).toBeGreaterThan(0)
        for (const step of phase.steps) {
          expect(step.detail).toContain('{{goal}}')
          expect(interpolateGoal(step.detail, 'a test goal')).toContain('a test goal')
          expect(interpolateGoal(step.detail, 'a test goal')).not.toContain('{{goal}}')
        }
      }
    }
  })

  test('step ids are unique inside a runbook', () => {
    for (const runbook of RUNBOOKS) {
      const ids = steps(runbook).map((step) => step.id)
      expect(new Set(ids).size).toBe(ids.length)
    }
  })

  test('every step names a real role that declares each requested tool need', () => {
    for (const runbook of RUNBOOKS) {
      for (const step of steps(runbook)) {
        const role = roleById(step.roleId)
        const declared = new Set(role.toolNeeds.map((need) => need.need))
        for (const need of step.toolNeeds) {
          expect(declared).toContain(need)
        }
        // Secrets and delegation are catalog facts, never a step's grant.
        const granted: readonly string[] = step.toolNeeds
        expect(granted).not.toContain('secrets')
        expect(granted).not.toContain('delegation')
      }
    }
  })
})

describe('delegation plan', () => {
  test('the plan has one entry per step, in phase order', () => {
    for (const runbook of RUNBOOKS) {
      const plan = planRunbook(runbook)
      expect(plan).toHaveLength(steps(runbook).length)
      expect(plan.map((entry) => entry.stepId)).toEqual(steps(runbook).map((step) => step.id))
      expect(plan.every((entry) => entry.allowedTools.length > 0)).toBe(true)
      expect(plan.every((entry) => entry.roleName.length > 0)).toBe(true)
    }
  })

  test('read-only work is capped at tier1 and cannot write, run a shell or reach the network', () => {
    const review = planStep({
      id: 'review',
      title: 'Review the MVP',
      detail: 'Review it. Goal: {{goal}}',
      roleId: 'engineering-code-reviewer',
      toolNeeds: ['workspace_read'],
    })
    expect(review.permissionLevel).toBe('read_only')
    expect(review.maxRiskTier).toBe('tier1')
    expect(review.allowedTools).toContain('read_file')
    expect(review.allowedTools).toContain('grep')
    for (const denied of ['write_file', 'edit', 'shell', 'bash', 'fetch', 'browser']) {
      expect(review.allowedTools).not.toContain(denied)
    }
  })

  test('writing implies reading, and shell work gets the shell family instead of everything', () => {
    const writer = planStep({
      id: 'docs',
      title: 'Write docs',
      detail: 'Write it. Goal: {{goal}}',
      roleId: 'engineering-technical-writer',
      toolNeeds: ['workspace_write'],
    })
    expect(writer.permissionLevel).toBe('workspace_write')
    expect(writer.maxRiskTier).toBe('tier2')
    expect(writer.allowedTools).toContain('read_file')
    expect(writer.allowedTools).toContain('write_file')
    expect(writer.allowedTools).not.toContain('shell')

    const builder = planStep({
      id: 'build',
      title: 'Build it',
      detail: 'Build it. Goal: {{goal}}',
      roleId: 'engineering-rapid-prototyper',
      toolNeeds: ['workspace_read', 'workspace_write', 'shell'],
    })
    expect(builder.permissionLevel).toBe('restricted_shell')
    // A shell step may ask its human for a release action, but tier4 is out of reach.
    expect(builder.maxRiskTier).toBe('tier3')
    expect(builder.allowedTools).toContain('shell')
    expect(builder.allowedTools).not.toContain('browser')
    expect(builder.allowedTools).not.toContain('fetch')

    // Browser control is tier3 in the policy table: the cap follows it, and the
    // allow-list still has to list the browser tool for the child to call it.
    const browser = planStep({
      id: 'verify',
      title: 'Verify the flow',
      detail: 'Verify it. Goal: {{goal}}',
      roleId: 'engineering-frontend-developer',
      toolNeeds: ['workspace_read', 'browser'],
    })
    expect(browser.maxRiskTier).toBe('tier3')
    expect(browser.allowedTools).toContain('browser')
    expect(browser.allowedTools).not.toContain('write_file')
  })

  test('the Startup MVP plan is nine steps across four phased checkpoints', () => {
    expect(STARTUP_MVP_RUNBOOK.phases.map((phase) => phase.id)).toEqual([
      'validate',
      'build',
      'review',
      'ship',
    ])
    const plan = planRunbook(STARTUP_MVP_RUNBOOK)
    expect(plan.map((entry) => entry.stepId)).toEqual([
      'scope',
      'architecture',
      'skeleton',
      'frontend',
      'access',
      'review',
      'docs',
      'release',
      'readiness',
    ])
    expect(new Set(plan.map((entry) => entry.roleId)).size).toBe(plan.length)
    // A delegated child's role always exists in the catalog the UI lists.
    const catalogIds = new Set(AGENCY_CATALOG.roles.map((role) => role.id))
    for (const entry of plan) expect(catalogIds).toContain(entry.roleId)
  })
})

function breaks(mutate: (runbook: RunbookDefinition) => void): RunbookError {
  const broken = clone(STARTUP_MVP_RUNBOOK)
  mutate(broken)
  try {
    validateRunbooks([broken])
  } catch (error) {
    expect(error).toBeInstanceOf(RunbookError)
    return error as RunbookError
  }
  throw new Error('expected the runbook to be refused')
}

describe('validation refuses broken definitions', () => {
  test('an unknown role is refused', () => {
    const error = breaks((runbook) => {
      const step = runbook.phases[0]?.steps[0]
      if (step === undefined) throw new Error('the fixture lost its first step')
      ;(step as { roleId: string }).roleId = 'engineering-does-not-exist'
    })
    expect(error.code).toBe('unknown_role')
  })

  test('a tool need the role never declared is refused', () => {
    const error = breaks((runbook) => {
      const step = runbook.phases[0]?.steps[0]
      if (step === undefined) throw new Error('the fixture lost its first step')
      ;(step as { toolNeeds: string[] }).toolNeeds = ['workspace_read', 'browser']
    })
    expect(error.code).toBe('tool_need_not_in_role')
  })

  test('a step that ignores the goal is refused', () => {
    const error = breaks((runbook) => {
      const step = runbook.phases[0]?.steps[0]
      if (step === undefined) throw new Error('the fixture lost its first step')
      ;(step as { detail: string }).detail = 'Do the thing.'
    })
    expect(error.code).toBe('goal_not_used')
  })

  test('a duplicate step id is refused', () => {
    const error = breaks((runbook) => {
      const [first, second] = runbook.phases[0]?.steps ?? []
      if (first === undefined || second === undefined) throw new Error('the fixture lost a step')
      ;(second as { id: string }).id = first.id
    })
    expect(error.code).toBe('duplicate_step')
  })
})
