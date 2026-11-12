import type { ProgressArtifact } from '@h1bot/contracts'

/**
 * The durable-progress text that must survive compaction (HX9).
 *
 * The same rule is implemented for the harness in
 * `packages/harness-adapter/src/context/progress-ledger.ts`; the runtime cannot
 * import that package (it is the injected harness, not a dependency), so this
 * module is the runtime's copy of the pure formatting and guard. The
 * `progress-turn` test asserts both produce identical digests for the same
 * artifact, so the two cannot drift silently.
 */
export const PROGRESS_MARKER = '===== H1BOT DURABLE PROGRESS - MUST SURVIVE COMPACTION ====='

function appendList(lines: string[], items: readonly string[]): void {
  if (items.length === 0) {
    lines.push('  (none)')
    return
  }
  for (const item of items) lines.push(`  - ${item}`)
}

/** Plan, open todos, done todos and summary under the explicit marker line. */
export function progressDigest(artifact: ProgressArtifact): string {
  const lines: string[] = [PROGRESS_MARKER, 'PLAN:']
  appendList(lines, artifact.plan)
  lines.push('OPEN TODOS:')
  appendList(lines, artifact.openTodos)
  lines.push('DONE TODOS:')
  appendList(lines, artifact.doneTodos)
  lines.push('SUMMARY:')
  lines.push(artifact.summary?.trim() ? artifact.summary.trim() : '(none)')
  return lines.join('\n')
}

export interface ProgressGuardResult {
  readonly ok: boolean
  /** The replacement when ok, otherwise the digest rebuilt from the artifact. */
  readonly compacted: string
  readonly missing: readonly string[]
}

/**
 * Accept a replacement prompt only when it still names every open and done
 * todo. A rejected replacement is swapped for the digest, never for nothing.
 */
export function guardProgress(artifact: ProgressArtifact, replacement: string): ProgressGuardResult {
  const required = [...new Set([...artifact.openTodos, ...artifact.doneTodos])]
  const missing = required.filter((todo) => !replacement.includes(todo))
  if (missing.length === 0) return { ok: true, compacted: replacement, missing: [] }
  return { ok: false, compacted: progressDigest(artifact), missing }
}
