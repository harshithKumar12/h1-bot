/**
 * Local runbook catalog for the RUNBOOK section (DESIGN(2).md).
 *
 * R1 (`RunbookCatalogPort`, flag `runbook-catalog`, desktop migration `0010`)
 * is reserved in `docs/MIGRATIONS.md` and its contract lives on the contracts
 * branch, not on `main` yet. This module mirrors the fields the section reads —
 * a title, a goal sentence, ordered phases and role tags — from a fixed list, so
 * the section never depends on a runtime route that does not exist.
 *
 * When R1 lands, replace `MOCK_RUNBOOKS` with `RunbookCatalogPort.list()` and
 * map each runbook's `description` to `goal`, its `steps` to `phases` and its
 * `tags` to `roles`. The component reads this shape and needs no other change.
 */

export interface RunbookPhase {
  readonly id: string
  readonly title: string
}

export interface RunbookSource {
  readonly id: string
  readonly slug: string
  readonly title: string
  /** One sentence the composer would start from. */
  readonly goal: string
  /** Who does the work: generic roles, never a model or vendor name. */
  readonly roles: readonly string[]
  /** Ordered phases; the section shows how far a run has got. */
  readonly phases: readonly RunbookPhase[]
}

export const MOCK_RUNBOOKS: readonly RunbookSource[] = [
  {
    id: 'runbook_release',
    slug: 'ship-a-release',
    title: 'Ship a release',
    goal: 'Take the release candidate from a green build to an installed build, or stop at the first failing gate.',
    roles: ['Planner', 'Builder', 'Verifier'],
    phases: [
      { id: 'plan', title: 'Plan' },
      { id: 'build', title: 'Build' },
      { id: 'verify', title: 'Verify' },
      { id: 'ship', title: 'Ship' },
    ],
  },
  {
    id: 'runbook_failing_test',
    slug: 'triage-a-failing-test',
    title: 'Triage a failing test',
    goal: 'Reproduce the failure, find the smallest cause, fix it and prove the suite is green again.',
    roles: ['Triager', 'Fixer', 'Verifier'],
    phases: [
      { id: 'reproduce', title: 'Reproduce' },
      { id: 'isolate', title: 'Isolate' },
      { id: 'fix', title: 'Fix' },
      { id: 'verify', title: 'Verify' },
    ],
  },
  {
    id: 'runbook_dependencies',
    slug: 'audit-dependencies',
    title: 'Audit dependencies',
    goal: 'List what changed, check each update against the workspace rules and record the decision.',
    roles: ['Auditor', 'Reviewer'],
    phases: [
      { id: 'inventory', title: 'Inventory' },
      { id: 'check', title: 'Check' },
      { id: 'decide', title: 'Decide' },
      { id: 'record', title: 'Record' },
    ],
  },
  {
    id: 'runbook_release_notes',
    slug: 'draft-release-notes',
    title: 'Draft release notes',
    goal: 'Collect what changed, write the notes in the product voice and hold them for review.',
    roles: ['Writer', 'Reviewer'],
    phases: [
      { id: 'collect', title: 'Collect' },
      { id: 'draft', title: 'Draft' },
      { id: 'review', title: 'Review' },
      { id: 'publish', title: 'Publish' },
    ],
  },
]
