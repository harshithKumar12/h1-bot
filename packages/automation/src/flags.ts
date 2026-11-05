import { AutomationError } from './errors.js'

/**
 * Feature flags for the post-MVP items (M1–M3 plus cross-bot delegation).
 * They are off by default: the code path exists and is tested, but a build has
 * to opt in deliberately. Paid MVP items (X1–X10) are gated by entitlement, not
 * by these flags.
 */
export interface AutomationFlags {
  /** M1: persistent memory and recall. */
  readonly memory: boolean
  /** M1: turn successful runs into reusable workflows. */
  readonly learnedWorkflows: boolean
  /** M2: proactive, always-on scheduling. */
  readonly alwaysOn: boolean
  /** M3: run tasks on an affiliated cloud VM through a provider. */
  readonly cloudVm: boolean
  /** P16: delegation rules and safety reviews between bots. */
  readonly delegation: boolean
}

export type AutomationFlagName = keyof AutomationFlags

export const NEXT_ITEM_FLAGS: Readonly<AutomationFlags> = Object.freeze({
  memory: false,
  learnedWorkflows: false,
  alwaysOn: false,
  cloudVm: false,
  delegation: false,
})

export function resolveFlags(overrides: Partial<AutomationFlags> = {}): AutomationFlags {
  const resolved: Record<AutomationFlagName, boolean> = {
    memory: overrides.memory ?? NEXT_ITEM_FLAGS.memory,
    learnedWorkflows: overrides.learnedWorkflows ?? NEXT_ITEM_FLAGS.learnedWorkflows,
    alwaysOn: overrides.alwaysOn ?? NEXT_ITEM_FLAGS.alwaysOn,
    cloudVm: overrides.cloudVm ?? NEXT_ITEM_FLAGS.cloudVm,
    delegation: overrides.delegation ?? NEXT_ITEM_FLAGS.delegation,
  }
  return Object.freeze(resolved)
}

const FLAG_LABELS: Readonly<Record<AutomationFlagName, string>> = Object.freeze({
  memory: 'M1 memory',
  learnedWorkflows: 'M1 learned workflows',
  alwaysOn: 'M2 always-on scheduling',
  cloudVm: 'M3 cloud VM runner',
  delegation: 'P16 delegation',
})

export function requireFlag(flags: AutomationFlags, flag: AutomationFlagName): void {
  if (!flags[flag]) {
    throw new AutomationError(
      'feature_disabled',
      `${FLAG_LABELS[flag]} is behind a feature flag and is disabled`,
      { flag },
    )
  }
}
