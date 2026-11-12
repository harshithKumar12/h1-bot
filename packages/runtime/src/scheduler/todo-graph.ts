import { FatalError } from '@h1bot/contracts'
import type { TodoItem, TodoStatus } from '../types.js'

/**
 * A todo item plus optional prerequisites. `dependsOn` names other ids in the
 * same list; an empty or missing list means the item starts free.
 */
export interface TodoGraphItem extends TodoItem {
  readonly dependsOn?: readonly string[]
}

export type TodoGraphProblem =
  | { readonly kind: 'duplicate_id'; readonly id: string }
  | { readonly kind: 'unknown_dependency'; readonly id: string; readonly dependency: string }
  | { readonly kind: 'self_dependency'; readonly id: string }
  | { readonly kind: 'cycle'; readonly ids: readonly string[] }

export type TodoGraphValidation =
  | { readonly ok: true }
  | { readonly ok: false; readonly problems: readonly TodoGraphProblem[] }

export interface BlockedTodo {
  readonly id: string
  /** Dependencies that are not finished yet (unknown ids included). */
  readonly waitingOn: readonly string[]
}

const FINISHED: ReadonlySet<TodoStatus> = new Set<TodoStatus>(['done', 'skipped'])

/**
 * Dependency-aware todo graph (HX8).
 *
 * The graph is the scheduler's view of the todo list: a paused or unfinished
 * branch blocks only the items that depend on it; every independent branch
 * stays ready. Pick order is declaration order, so a run is reproducible.
 *
 * `validate` never throws. `pause`/`resume`/`complete` throw `FatalError` for
 * an unknown id, because that is a caller bug rather than graph data.
 */
export class TodoGraph {
  private readonly items: readonly TodoGraphItem[]
  private readonly byId = new Map<string, TodoGraphItem>()
  private readonly statuses = new Map<string, TodoStatus>()
  private readonly dependencies = new Map<string, readonly string[]>()
  private readonly paused = new Map<string, string>()
  private readonly duplicates = new Set<string>()

  constructor(items: readonly TodoGraphItem[]) {
    this.items = [...items]
    for (const item of this.items) {
      if (this.byId.has(item.id)) {
        this.duplicates.add(item.id)
        continue
      }
      this.byId.set(item.id, item)
      this.statuses.set(item.id, item.status)
      this.dependencies.set(
        item.id,
        Array.isArray(item.dependsOn)
          ? item.dependsOn.filter((dependency): dependency is string => typeof dependency === 'string')
          : [],
      )
    }
  }

  /** Typed report of unknown ids, self-dependencies, duplicates and cycles. */
  validate(): TodoGraphValidation {
    const problems: TodoGraphProblem[] = []
    for (const id of this.duplicates) problems.push({ kind: 'duplicate_id', id })

    for (const [id, dependencies] of this.dependencies) {
      for (const dependency of dependencies) {
        if (dependency === id) problems.push({ kind: 'self_dependency', id })
        else if (!this.byId.has(dependency)) problems.push({ kind: 'unknown_dependency', id, dependency })
      }
    }

    const cycle = this.findCycle()
    if (cycle) problems.push({ kind: 'cycle', ids: cycle })

    return problems.length === 0 ? { ok: true } : { ok: false, problems }
  }

  /**
   * Items that can be worked now: unfinished, not paused, with every
   * dependency finished. `now` is injected so callers share one clock; pauses
   * in this version have no expiry.
   */
  ready(_now = 0): readonly TodoGraphItem[] {
    const ready: TodoGraphItem[] = []
    for (const [id, item] of this.byId) {
      const status = this.statuses.get(id)
      if (status === undefined || FINISHED.has(status)) continue
      if (this.paused.has(id)) continue
      if (this.unfinishedDependencies(id).length > 0) continue
      ready.push(item)
    }
    return ready
  }

  /** Unfinished items still waiting on a dependency, with the ids they wait on. */
  blocked(): readonly BlockedTodo[] {
    const blocked: BlockedTodo[] = []
    for (const id of this.byId.keys()) {
      const status = this.statuses.get(id)
      if (status === undefined || FINISHED.has(status)) continue
      const waitingOn = this.unfinishedDependencies(id)
      if (waitingOn.length > 0) blocked.push({ id, waitingOn })
    }
    return blocked
  }

  /** Pause one branch. Dependents of the paused item become blocked; others do not. */
  pause(id: string, reason: string): void {
    this.require(id)
    this.paused.set(id, reason)
  }

  /** Resume one branch and report whether it was paused. */
  resume(id: string): boolean {
    this.require(id)
    return this.paused.delete(id)
  }

  isPaused(id: string): boolean {
    return this.paused.has(id)
  }

  pauseReason(id: string): string | undefined {
    return this.paused.get(id)
  }

  /**
   * Mark an item done and return the ids its completion unlocked in this call
   * (dependents that are now free, in declaration order).
   */
  complete(id: string): readonly string[] {
    this.require(id)
    this.statuses.set(id, 'done')
    this.paused.delete(id)

    const unlocked: string[] = []
    for (const [candidate, dependencies] of this.dependencies) {
      if (!dependencies.includes(id)) continue
      const status = this.statuses.get(candidate)
      if (status === undefined || FINISHED.has(status)) continue
      if (this.paused.has(candidate)) continue
      if (this.unfinishedDependencies(candidate).length > 0) continue
      unlocked.push(candidate)
    }
    return unlocked
  }

  private require(id: string): void {
    if (!this.byId.has(id)) {
      throw new FatalError(`Unknown todo: ${id}`, { code: 'unknown_todo' })
    }
  }

  private unfinishedDependencies(id: string): string[] {
    return (this.dependencies.get(id) ?? []).filter((dependency) => {
      const status = this.statuses.get(dependency)
      return status === undefined || !FINISHED.has(status)
    })
  }

  /** First cycle in declaration order, or null. Depth-first, three colours. */
  private findCycle(): string[] | null {
    const state = new Map<string, 'visiting' | 'done'>()
    const stack: string[] = []

    const visit = (id: string): string[] | null => {
      if (state.get(id) === 'visiting') {
        const start = stack.indexOf(id)
        return start < 0 ? [id] : stack.slice(start)
      }
      if (state.get(id) === 'done') return null
      state.set(id, 'visiting')
      stack.push(id)
      for (const dependency of this.dependencies.get(id) ?? []) {
        // Self-dependencies are reported by `validate` as their own problem.
        if (!this.byId.has(dependency) || dependency === id) continue
        const cycle = visit(dependency)
        if (cycle !== null) return cycle
      }
      stack.pop()
      state.set(id, 'done')
      return null
    }

    for (const id of this.byId.keys()) {
      const cycle = visit(id)
      if (cycle !== null) return cycle
    }
    return null
  }
}
