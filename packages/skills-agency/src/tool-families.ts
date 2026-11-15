import type { PermissionLevel, RiskTier } from '@h1bot/contracts'
import {
  EXECUTABLE_TOOL_NEEDS,
  type ExecutableToolNeed,
  type ToolNeed,
} from './types.js'

/**
 * Tool families a runbook can delegate.
 *
 * The names are the canonical and alias names the safety tool registry knows
 * (`packages/safety/src/permissions/categories.ts`) plus the names the vendored
 * harness emits. A delegated child is allowed only these exact names; anything
 * else is refused by `DurableRuntime.gateToolCall` before policy runs.
 */
export const TOOL_FAMILY_TOOLS: Readonly<Record<ExecutableToolNeed, readonly string[]>> =
  Object.freeze({
    workspace_read: Object.freeze([
      'read_file',
      'read',
      'view_file',
      'list_dir',
      'list',
      'ls',
      'search_text',
      'search',
      'grep',
      'find_text',
      'stat_file',
      'stat',
      'glob',
    ]),
    workspace_write: Object.freeze([
      'write_file',
      'write',
      'edit',
      'create_file',
      'apply_patch',
      'mkdir',
      'move_file',
      'rename',
    ]),
    shell: Object.freeze(['shell', 'bash', 'exec', 'run_command', 'terminal']),
    network: Object.freeze(['network', 'fetch', 'http', 'web_fetch', 'webfetch']),
    browser: Object.freeze(['browser', 'playwright', 'web_browser']),
  })

const FAMILY_RISK: Readonly<Record<ExecutableToolNeed, RiskTier>> = Object.freeze({
  workspace_read: 'tier0',
  // `write_file`/`mkdir`/`move_file` are tier0 in the policy table. Capping a
  // writer at tier2 keeps deletes, credentials and out-of-workspace paths
  // (tier3) out of its reach while never refusing the work it was granted.
  workspace_write: 'tier2',
  // A shell call's own tier depends on the program it runs (a build is tier0,
  // `git push` tier3, system control tier4). The cap stops at tier3, which
  // always asks the parent's human, so a step can still request a release
  // action but can never reach tier4.
  shell: 'tier3',
  // A network write to an unknown host is tier3; capping below that would
  // refuse a request the role was granted rather than ask about it.
  network: 'tier3',
  // Browser control is tier3 (always ask) in the policy table, so the cap
  // cannot be lower; the allow-list is the real narrowing here.
  browser: 'tier3',
})

const FAMILY_PERMISSION: Readonly<Record<ExecutableToolNeed, PermissionLevel>> = Object.freeze({
  workspace_read: 'read_only',
  workspace_write: 'workspace_write',
  shell: 'restricted_shell',
  network: 'restricted_shell',
  browser: 'restricted_shell',
})

const RISK_ORDER: readonly RiskTier[] = ['tier0', 'tier1', 'tier2', 'tier3', 'tier4']

export function isExecutableToolNeed(value: string): value is ExecutableToolNeed {
  return (EXECUTABLE_TOOL_NEEDS as readonly string[]).includes(value)
}

/**
 * Writing needs reading: a writer that cannot inspect the file it edits is not
 * narrowed, it is broken. Everything else expands to exactly its own family.
 */
export function expandToolNeeds(needs: readonly ExecutableToolNeed[]): readonly string[] {
  const families = new Set<ExecutableToolNeed>(needs)
  if (families.has('workspace_write')) families.add('workspace_read')
  const tools = new Set<string>()
  for (const family of families) {
    for (const tool of TOOL_FAMILY_TOOLS[family]) tools.add(tool)
  }
  return Object.freeze([...tools].toSorted())
}

export function riskTierForNeeds(needs: readonly ExecutableToolNeed[]): RiskTier {
  let highest = 0
  for (const need of needs) highest = Math.max(highest, RISK_ORDER.indexOf(FAMILY_RISK[need]))
  return RISK_ORDER[highest] ?? 'tier0'
}

/**
 * The risk cap a delegation can carry. `DelegationSpec` in `@h1bot/contracts`
 * excludes tier0: a delegated child is always granted at least tier1. A
 * read-only role is therefore capped at tier1 while its allow-list stays the
 * read family, so the tool list remains the real narrowing.
 */
export function delegationRiskTierForNeeds(needs: readonly ExecutableToolNeed[]): RiskTier {
  const tier = riskTierForNeeds(needs)
  return tier === 'tier0' ? 'tier1' : tier
}

export function permissionLevelForNeeds(needs: readonly ExecutableToolNeed[]): PermissionLevel {
  let level: PermissionLevel = 'read_only'
  for (const need of needs) {
    const candidate = FAMILY_PERMISSION[need]
    if (candidate === 'restricted_shell') return candidate
    if (candidate === 'workspace_write') level = candidate
  }
  return level
}

/** Every executable family a tool name could belong to. */
export function familiesForTool(tool: string): readonly ExecutableToolNeed[] {
  const out: ExecutableToolNeed[] = []
  for (const need of EXECUTABLE_TOOL_NEEDS) {
    if (TOOL_FAMILY_TOOLS[need].includes(tool)) out.push(need)
  }
  return out
}

export function isToolNeed(value: string): value is ToolNeed {
  return (
    isExecutableToolNeed(value) ||
    value === 'secrets' ||
    value === 'delegation'
  )
}
