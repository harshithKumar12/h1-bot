import type { PermissionLevel, RiskTier } from '@h1bot/contracts'

/**
 * The typed catalog built from the pinned `agency-agents` snapshot.
 *
 * Nothing here is fetched at run time: the markdown lives in `vendor/` and is
 * converted to `src/generated/catalog.ts` by `scripts/build-catalog.ts`.
 */

export const TOOL_NEEDS = [
  'workspace_read',
  'workspace_write',
  'shell',
  'network',
  'browser',
  'secrets',
  'delegation',
] as const

export type ToolNeed = (typeof TOOL_NEEDS)[number]

/** Tool needs that a runbook step can turn into a delegation allow-list. */
export const EXECUTABLE_TOOL_NEEDS = [
  'workspace_read',
  'workspace_write',
  'shell',
  'network',
  'browser',
] as const

export type ExecutableToolNeed = (typeof EXECUTABLE_TOOL_NEEDS)[number]

export interface RoleToolNeed {
  readonly need: ToolNeed
  /** Why the catalog concluded this need: short excerpts from the role prompt. */
  readonly evidence: readonly string[]
}

export interface RoleSkill {
  /** Section heading with decorative prefixes removed. */
  readonly title: string
  /** First bullets under the heading, cleaned of markdown emphasis. */
  readonly items: readonly string[]
}

export interface RoleAgent {
  /** File stem, e.g. `engineering-code-reviewer`. */
  readonly id: string
  readonly division: 'engineering'
  readonly name: string
  readonly description: string
  readonly color?: string
  readonly emoji?: string
  readonly vibe?: string
  /** Path inside `vendor/agency-agents`. */
  readonly file: string
  readonly skills: readonly RoleSkill[]
  readonly toolNeeds: readonly RoleToolNeed[]
  /** The role prompt body, front matter removed. */
  readonly prompt: string
  readonly sha256: string
}

export interface ExampleDocument {
  /** File stem, e.g. `workflow-startup-mvp`. */
  readonly id: string
  readonly kind: 'workflow' | 'document'
  readonly title: string
  /** Path inside `vendor/agency-agents`. */
  readonly file: string
  /** Catalog role ids this example mentions by name. */
  readonly roleIds: readonly string[]
  readonly content: string
  readonly sha256: string
}

export interface CatalogSource {
  readonly repository: string
  readonly commit: string
  readonly license: string
  readonly scope: readonly string[]
}

export interface AgencyCatalog {
  readonly version: 1
  readonly source: CatalogSource
  readonly roles: readonly RoleAgent[]
  readonly examples: readonly ExampleDocument[]
}

// ------------------------------------------------------------------ runbooks

export interface RunbookStep {
  readonly id: string
  readonly title: string
  /** Step instruction; `{{goal}}` is replaced by the user's goal. */
  readonly detail: string
  /** A role agent id from the catalog. */
  readonly roleId: string
  readonly toolNeeds: readonly ExecutableToolNeed[]
}

export interface RunbookPhase {
  readonly id: string
  readonly title: string
  readonly summary: string
  /** The run pauses here until a human approves the phase checkpoint. */
  readonly checkpoint: true
  readonly steps: readonly RunbookStep[]
}

export interface RunbookDefinition {
  readonly id: string
  readonly name: string
  /** The question the runbook asks the user before it starts. */
  readonly goalPrompt: string
  readonly summary: string
  readonly phases: readonly RunbookPhase[]
}

export interface DelegationPlanEntry {
  readonly stepId: string
  readonly roleId: string
  readonly roleName: string
  readonly title: string
  readonly permissionLevel: PermissionLevel
  readonly maxRiskTier: RiskTier
  readonly allowedTools: readonly string[]
}
