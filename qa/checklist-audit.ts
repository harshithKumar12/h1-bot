/**
 * The authoritative checklist audit (S10). Every cross-session item Q1–Q7
 * maps to one entry here; `qa/checklist-audit.test.ts` validates those entries
 * against the checklist ticks and checks that every cited evidence path exists.
 *
 * Evidence format: `<path>#<substring>` — the file must exist and contain the
 * substring (usually the describe-scope line of the test that owns the item).
 *
 * Verdicts:
 *  - pass: exercised end to end by a test suite owned by the item's sessions;
 *    the aggregate repo test run is green on this host.
 *  - unverified: platform-bound and this session ran Windows only; note is
 *    required.
 *  - deferred: [NEXT] or [PAID] item intentionally not built.
 */
export interface AuditEntry {
  readonly id: string
  readonly verdict: 'pass' | 'unverified' | 'deferred'
  readonly evidence: readonly string[]
  readonly note?: string
}

export const AUDIT: readonly AuditEntry[] = [
  // Q items are owned by S10. Every one of these must be [x] in CHECKLIST.md.
  // K2 stays unverified here: no macOS host. Close it by dispatching
  // .github/workflows/release-desktop.yml (job `macos`, macos-14) and asserting
  // the `h1bot-macos` artifact contains a .dmg.
  // { id: 'K2', verdict: 'unverified', evidence: [], note: 'No macOS host: CI release-desktop.yml job macos produces the .dmg.' },

  { id: 'Q1', verdict: 'pass', evidence: ['qa/q1-resume.test.ts#Q1 kill-the-app resume'] },
  { id: 'Q2', verdict: 'pass', evidence: ['qa/q2-approval-bypass.test.ts#Q2 approval bypass — durable runtime', 'qa/q2-approval-bypass.test.ts#Q2 approval bypass — executor and permission engine'] },
  { id: 'Q3', verdict: 'pass', evidence: ['qa/q3-secret-leak.test.ts#Q3 secret leaks — runtime and server'] },
  { id: 'Q4', verdict: 'pass', evidence: ['qa/q4-expiry-plan-limits.test.ts#Q4 expiry and plan limits'] },
  { id: 'Q5', verdict: 'pass', evidence: ['qa/q5-local-api-attack.test.ts#Q5 local API attacks'] },
  { id: 'Q6', verdict: 'pass', evidence: ['qa/q6-migrations.test.ts#Q6 migration upgrade and rollback', 'qa/q6-migrations.test.ts#Q6 API migrations (Postgres on PGlite)'] },
  { id: 'Q7', verdict: 'pass', evidence: ['qa/q7-journey.test.ts#Q7 website to first completed task'] },
]

export const auditMap: ReadonlyMap<string, AuditEntry> = new Map(AUDIT.map((e) => [e.id, e]))
