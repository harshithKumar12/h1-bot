import type { Runbook, RunbookCatalogPort, RunbookDraft, RunbookQuery } from '../index.js'

export interface InMemoryRunbookCatalogOptions {
  readonly now?: () => number
}

function matchesText(runbook: Runbook, text: string): boolean {
  return (
    runbook.title.toLowerCase().includes(text) ||
    runbook.description.toLowerCase().includes(text) ||
    runbook.slug.toLowerCase().includes(text) ||
    runbook.tags.some((tag) => tag.toLowerCase().includes(text))
  )
}

/**
 * Contract mock (R1). `save` upserts by id or slug and bumps `version`, so a
 * learned workflow can be revised without losing the old version number.
 */
export class InMemoryRunbookCatalog implements RunbookCatalogPort {
  private readonly now: () => number
  private readonly runbooks = new Map<string, Runbook>()
  private sequence = 0

  constructor(options: InMemoryRunbookCatalogOptions = {}) {
    this.now = options.now ?? Date.now
  }

  async list(query: RunbookQuery = {}): Promise<readonly Runbook[]> {
    const text = query.text?.trim().toLowerCase()
    const tags = query.tags ?? []
    const items = [...this.runbooks.values()]
      .filter((runbook) => query.includeRetired === true || runbook.retiredAt === undefined)
      .filter((runbook) => query.source === undefined || runbook.source === query.source)
      .filter((runbook) => text === undefined || matchesText(runbook, text))
      .filter((runbook) => tags.every((tag) => runbook.tags.includes(tag)))
    return query.limit === undefined ? items : items.slice(0, Math.max(0, query.limit))
  }

  async get(idOrSlug: string): Promise<Runbook | null> {
    return (
      [...this.runbooks.values()].find(
        (runbook) => runbook.id === idOrSlug || runbook.slug === idOrSlug,
      ) ?? null
    )
  }

  async save(draft: RunbookDraft): Promise<Runbook> {
    const slug = draft.slug.trim()
    if (slug.length === 0) throw new Error('runbook_slug_required')
    const stepIds = new Set<string>()
    for (const step of draft.steps) {
      if (stepIds.has(step.id)) throw new Error('runbook_step_duplicate')
      stepIds.add(step.id)
    }

    const existing =
      (draft.id === undefined ? undefined : this.runbooks.get(draft.id)) ??
      [...this.runbooks.values()].find((runbook) => runbook.slug === slug)
    const at = this.now()
    const id = existing?.id ?? draft.id ?? `runbook_${(this.sequence += 1)}`
    const runbook: Runbook = {
      id,
      slug,
      title: draft.title,
      description: draft.description,
      version: existing === undefined ? 1 : existing.version + 1,
      steps: draft.steps.map((step) => ({ ...step })),
      tags: [...(draft.tags ?? [])],
      source: draft.source ?? 'user',
      createdAt: existing?.createdAt ?? at,
      updatedAt: at,
    }
    this.runbooks.set(id, runbook)
    return runbook
  }

  async retire(id: string): Promise<boolean> {
    const existing = this.runbooks.get(id)
    if (existing === undefined || existing.retiredAt !== undefined) return false
    const at = this.now()
    this.runbooks.set(id, { ...existing, retiredAt: at, updatedAt: at })
    return true
  }
}
