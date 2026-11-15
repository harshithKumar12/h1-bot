import {
  delegationRiskTierForNeeds,
  expandToolNeeds,
  isExecutableToolNeed,
  permissionLevelForNeeds,
} from './tool-families.js'
import { AGENCY_CATALOG } from './generated/catalog.js'
import type {
  AgencyCatalog,
  DelegationPlanEntry,
  ExecutableToolNeed,
  RoleAgent,
  RunbookDefinition,
  RunbookStep,
} from './types.js'

export { AGENCY_CATALOG }

export class RunbookError extends Error {
  readonly code: string

  constructor(code: string, message: string) {
    super(message)
    this.name = 'RunbookError'
    this.code = code
  }
}

const EXECUTABLE: readonly string[] = ['workspace_read', 'workspace_write', 'shell', 'network', 'browser']

export function rolesById(catalog: AgencyCatalog = AGENCY_CATALOG): ReadonlyMap<string, RoleAgent> {
  const map = new Map<string, RoleAgent>()
  for (const role of catalog.roles) map.set(role.id, role)
  return map
}

export function roleById(id: string, catalog: AgencyCatalog = AGENCY_CATALOG): RoleAgent {
  const role = rolesById(catalog).get(id)
  if (role === undefined) throw new RunbookError('unknown_role', `No catalog role has the id ${id}`)
  return role
}

/**
 * Guard the definitions against the catalog: every step names a real role, its
 * tool needs are a subset of the role's own needs, and it uses the goal.
 */
export function validateRunbooks(
  runbooks: readonly RunbookDefinition[],
  catalog: AgencyCatalog = AGENCY_CATALOG,
): void {
  const roles = rolesById(catalog)
  const runbookIds = new Set<string>()
  for (const runbook of runbooks) {
    if (runbookIds.has(runbook.id)) throw new RunbookError('duplicate_runbook', runbook.id)
    runbookIds.add(runbook.id)
    if (runbook.phases.length === 0) throw new RunbookError('empty_runbook', runbook.id)
    const phaseIds = new Set<string>()
    const stepIds = new Set<string>()
    for (const phase of runbook.phases) {
      if (phaseIds.has(phase.id)) throw new RunbookError('duplicate_phase', `${runbook.id}/${phase.id}`)
      phaseIds.add(phase.id)
      if (phase.checkpoint !== true) throw new RunbookError('missing_checkpoint', `${runbook.id}/${phase.id}`)
      if (phase.steps.length === 0) throw new RunbookError('empty_phase', `${runbook.id}/${phase.id}`)
      for (const step of phase.steps) {
        if (stepIds.has(step.id)) throw new RunbookError('duplicate_step', `${runbook.id}/${step.id}`)
        stepIds.add(step.id)
        const role = roles.get(step.roleId)
        if (role === undefined) {
          throw new RunbookError('unknown_role', `${runbook.id}/${step.id} -> ${step.roleId}`)
        }
        if (step.toolNeeds.length === 0) {
          throw new RunbookError('empty_tool_needs', `${runbook.id}/${step.id}`)
        }
        const roleNeeds = new Set(role.toolNeeds.map((need) => need.need))
        for (const need of step.toolNeeds) {
          if (!isExecutableToolNeed(need)) {
            throw new RunbookError('unknown_tool_need', `${runbook.id}/${step.id} -> ${need}`)
          }
          if (!roleNeeds.has(need)) {
            throw new RunbookError(
              'tool_need_not_in_role',
              `${runbook.id}/${step.id} asks for ${need}, which ${role.id} does not declare`,
            )
          }
        }
        if (!step.detail.includes('{{goal}}')) {
          throw new RunbookError('goal_not_used', `${runbook.id}/${step.id}`)
        }
      }
    }
  }
}

export function interpolateGoal(text: string, goal: string): string {
  return text.split('{{goal}}').join(goal)
}

/** The allow-list/tier a step's role holds for that step. */
export function planStep(step: RunbookStep, catalog: AgencyCatalog = AGENCY_CATALOG): DelegationPlanEntry {
  const role = roleById(step.roleId, catalog)
  const needs = step.toolNeeds as readonly ExecutableToolNeed[]
  return Object.freeze({
    stepId: step.id,
    roleId: role.id,
    roleName: role.name,
    title: step.title,
    permissionLevel: permissionLevelForNeeds(needs),
    maxRiskTier: delegationRiskTierForNeeds(needs),
    allowedTools: expandToolNeeds(needs),
  })
}

/** The full todo/delegation plan for a runbook, in phase order. */
export function planRunbook(
  runbook: RunbookDefinition,
  catalog: AgencyCatalog = AGENCY_CATALOG,
): readonly DelegationPlanEntry[] {
  return Object.freeze(runbook.phases.flatMap((phase) => phase.steps.map((step) => planStep(step, catalog))))
}

/** Catalog entries whose identity mentions "nexus"; must always be empty. */
export function findNexusItems(catalog: AgencyCatalog = AGENCY_CATALOG): readonly string[] {
  const found: string[] = []
  for (const role of catalog.roles) {
    if (/nexus/i.test(role.id) || /nexus/i.test(role.file) || /nexus/i.test(role.name)) {
      found.push(`role:${role.id}`)
    }
  }
  for (const example of catalog.examples) {
    if (/nexus/i.test(example.id) || /nexus/i.test(example.file) || /nexus/i.test(example.title)) {
      found.push(`example:${example.id}`)
    }
  }
  return Object.freeze(found)
}
