import type { RiskTier } from './policy.js'

/**
 * Reusable workflow knowledge (R1, M1). A runbook is the stored, versioned form
 * of "how this bot did the job last time": an ordered set of steps a human or a
 * learned workflow can start from. It is not an execution record and carries no
 * secrets; a step names the tool it expects and the policy engine still decides
 * at run time.
 */
export type RunbookSource = 'builtin' | 'learned' | 'user'

export interface RunbookStep {
  readonly id: string
  readonly title: string
  /** Expected tool name; the run may choose another one under policy. */
  readonly tool?: string
  readonly instructions: string
  /** Lowest risk tier the step is known to need. */
  readonly riskTier?: RiskTier
  /** Ids of steps that must finish first. */
  readonly dependsOn?: readonly string[]
}

export interface Runbook {
  readonly id: string
  readonly slug: string
  readonly title: string
  readonly description: string
  /** Monotonic per runbook; `save` bumps it, callers never set it. */
  readonly version: number
  readonly steps: readonly RunbookStep[]
  readonly tags: readonly string[]
  readonly source: RunbookSource
  readonly createdAt: number
  readonly updatedAt: number
  readonly retiredAt?: number
}

export interface RunbookDraft {
  /** Omit to let the catalog mint one. */
  readonly id?: string
  readonly slug: string
  readonly title: string
  readonly description: string
  readonly steps: readonly RunbookStep[]
  readonly tags?: readonly string[]
  readonly source?: RunbookSource
}

export interface RunbookQuery {
  /** Case-insensitive match over title, description and tags. */
  readonly text?: string
  readonly tags?: readonly string[]
  readonly source?: RunbookSource
  readonly includeRetired?: boolean
  readonly limit?: number
}

/**
 * Catalog of reusable runbooks.
 *
 * `save` upserts by id (or slug when an id was not supplied) and bumps
 * `version`, so a learned workflow may be revised without losing the old
 * version number. `retire` keeps the record readable for history but removes it
 * from the default `list`.
 */
export interface RunbookCatalogPort {
  list(query?: RunbookQuery): Promise<readonly Runbook[]>
  get(idOrSlug: string): Promise<Runbook | null>
  save(draft: RunbookDraft): Promise<Runbook>
  retire(id: string): Promise<boolean>
}
