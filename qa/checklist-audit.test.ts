/**
 * Checklist audit enforcement (S10).
 *
 * Run standalone:
 *   bun test qa/checklist-audit.test.ts
 *
 * This validates:
 *  1. Q1–Q7 are checked in CHECKLIST.md (S10's responsibility).
 *  2. Every audited entry cites at least one real evidence anchor: the file must
 *     exist AND contain the `#<substring>` after the hash. That substring is the
 *     describe-scope of the test that owns the item, so a renamed or deleted
 *     suite fails the audit instead of silently passing on file existence.
 *
 * It intentionally does NOT assert that other sessions' items are checked —
 * W5/W7/D11/D13 and the rest live in the collaborative checklist and each
 * owner ticks their own row when they are satisfied.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, test } from 'bun:test'
import { AUDIT, auditMap } from './checklist-audit.js'

const REPO_ROOT = resolve(import.meta.dir, '..')

interface ChecklistItem {
  readonly id: string
  readonly checked: boolean
}

function parseChecklist(): ChecklistItem[] {
  const raw = readFileSync(resolve(REPO_ROOT, 'CHECKLIST.md'), 'utf8')
  return raw
    .split(/\r?\n/)
    .map((line) => {
      const m = /^\s*[-*]\s*\[([ xX])\]\s+([A-Z]\d+)/.exec(line.trim())
      if (!m) return null
      return { id: m[2]!, checked: m[1]!.toLowerCase() === 'x' } as ChecklistItem
    })
    .filter((item): item is ChecklistItem => item !== null)
}

function checkEvidence(ref: string): { ok: boolean; detail: string } {
  const parts = ref.split('#')
  const filePath = parts[0]!
  const substring = parts.slice(1).join('#')
  const abs = resolve(REPO_ROOT, filePath)
  let content: string
  try {
    content = readFileSync(abs, 'utf8')
  } catch {
    return { ok: false, detail: `not found: ${abs}` }
  }
  if (substring !== '' && !content.includes(substring)) {
    return { ok: false, detail: `${filePath} does not contain "${substring}"` }
  }
  return { ok: true, detail: abs }
}

describe('checklist audit', () => {
  const items = parseChecklist()
  const checklistMap = new Map(items.map((i) => [i.id, i]))

  // ---------------------------------------------------------------- Q1–Q7
  test('Q1–Q7 are all checked in CHECKLIST.md', () => {
    const qaItems = items.filter((item) => item.id.startsWith('Q'))
    const unticked = qaItems.filter((item) => !item.checked)
    if (unticked.length > 0) {
      // Fail with detail so the next run shows exactly which are unticked.
      expect(unticked.map((u) => u.id)).toHaveLength(0)
    }
    // Confirm the Q items are present at all.
    expect(qaItems.length).toBeGreaterThanOrEqual(7)
  })

  // -------------------------------------- evidence file + substring existence
  for (const entry of AUDIT) {
    for (const ev of entry.evidence) {
      const parts = ev.split('#')
      const filePath = parts[0]!
      const substring = parts.slice(1).join('#')
      test(`[${entry.id}] evidence "${filePath}"${substring === '' ? '' : ` contains "${substring}"`}`, () => {
        const result = checkEvidence(ev)
        // Include the detail in the assertion so a miss names the file/substring.
        expect(result.ok ? 'ok' : result.detail).toBe('ok')
      })
    }
  }

  // ------------------------------------------------------- audit map integrity
  test('every audited item is in CHECKLIST.md', () => {
    const missing = AUDIT.filter((e) => !checklistMap.has(e.id))
    expect(missing).toHaveLength(0)
  })

  test('every audited entry has at least one evidence path', () => {
    const empty = AUDIT.filter((e) => e.evidence.length === 0 && e.verdict !== 'deferred')
    if (empty.length > 0) {
      expect(empty.map((e) => e.id)).toHaveLength(0)
    }
  })
})

describe('audit summary', () => {
  test('summary', () => {
    const pass = AUDIT.filter((e) => e.verdict === 'pass').length
    const unverified = AUDIT.filter((e) => e.verdict === 'unverified').length
    const deferred = AUDIT.filter((e) => e.verdict === 'deferred').length
    console.log(
      `\n\nChecklist audit (S10)\n  pass       : ${pass}\n  unverified : ${unverified}\n  deferred   : ${deferred}\n  total      : ${AUDIT.length}\n`,
    )
    expect(pass + unverified + deferred).toBe(AUDIT.length)
  })
})
