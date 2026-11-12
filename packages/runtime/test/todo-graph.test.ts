import { describe, expect, test } from 'bun:test'
import { TodoGraph } from '../src/scheduler/todo-graph.js'
import type { TodoGraphItem } from '../src/scheduler/todo-graph.js'

function item(id: string, dependsOn?: string[], status: TodoGraphItem['status'] = 'pending'): TodoGraphItem {
  return {
    id,
    title: id,
    status,
    ...(dependsOn === undefined ? {} : { dependsOn }),
  }
}

function ids(items: readonly { id: string }[]): string[] {
  return items.map((entry) => entry.id)
}

describe('HX8 dependency-aware todo graph', () => {
  test('an independent branch keeps running while another branch is paused', () => {
    const graph = new TodoGraph([
      item('a1'),
      item('a2', ['a1']),
      item('b1'),
      item('b2', ['b1']),
    ])
    const now = 0

    expect(ids(graph.ready(now))).toEqual(['a1', 'b1'])
    expect(graph.complete('a1')).toEqual(['a2'])
    expect(ids(graph.ready(now))).toEqual(['a2', 'b1'])

    graph.pause('a2', 'needs a human')
    expect(graph.isPaused('a2')).toBe(true)
    expect(graph.pauseReason('a2')).toBe('needs a human')
    // The pause blocks only the a-branch.
    expect(ids(graph.ready(now))).toEqual(['b1'])
    expect(graph.blocked()).toEqual([{ id: 'b2', waitingOn: ['b1'] }])

    expect(graph.complete('b1')).toEqual(['b2'])
    expect(ids(graph.ready(now))).toEqual(['b2'])

    expect(graph.resume('a2')).toBe(true)
    expect(graph.resume('a2')).toBe(false)
    expect(ids(graph.ready(now))).toEqual(['a2', 'b2'])
  })

  test('a paused dependency blocks its dependents, never the whole list', () => {
    const graph = new TodoGraph([
      item('a1'),
      item('a2', ['a1']),
      item('b1'),
    ])
    graph.pause('a1', 'waiting')

    expect(ids(graph.ready(0))).toEqual(['b1'])
    expect(graph.blocked()).toEqual([{ id: 'a2', waitingOn: ['a1'] }])
  })

  test('blocked items are never picked', () => {
    const graph = new TodoGraph([
      item('a'),
      item('b', ['a']),
      item('c', ['a', 'b']),
      item('d'),
    ])
    expect(graph.blocked()).toEqual([
      { id: 'b', waitingOn: ['a'] },
      { id: 'c', waitingOn: ['a', 'b'] },
    ])
    expect(ids(graph.ready(0))).toEqual(['a', 'd'])

    graph.complete('a')
    expect(graph.blocked()).toEqual([{ id: 'c', waitingOn: ['b'] }])
    expect(ids(graph.ready(0))).toEqual(['b', 'd'])
  })

  test('complete unlocks dependents in the same call', () => {
    const graph = new TodoGraph([item('a'), item('b', ['a']), item('c', ['b'])])
    expect(graph.complete('a')).toEqual(['b'])
    expect(ids(graph.ready(0))).toEqual(['b'])
    expect(graph.blocked()).toEqual([{ id: 'c', waitingOn: ['b'] }])
    expect(graph.complete('b')).toEqual(['c'])
    expect(ids(graph.ready(0))).toEqual(['c'])
  })

  test('cycle detection is typed and does not throw', () => {
    const graph = new TodoGraph([item('a', ['b']), item('b', ['c']), item('c', ['a'])])
    const result = graph.validate()
    expect(result.ok).toBe(false)
    if (result.ok) throw new Error('expected invalid graph')
    const cycle = result.problems.find((problem) => problem.kind === 'cycle')
    expect(cycle).toBeDefined()
    if (cycle?.kind !== 'cycle') throw new Error('expected a cycle problem')
    // ES2022 lib (tsconfig.base) has no Array#toSorted.
    // oxlint-disable-next-line unicorn/no-array-sort
    expect([...cycle.ids].sort()).toEqual(['a', 'b', 'c'])
    // A cyclic graph is never runnable.
    expect(graph.ready(0)).toEqual([])
  })

  test('an unknown dependency is reported and never picked', () => {
    const graph = new TodoGraph([item('a', ['ghost']), item('b')])
    const result = graph.validate()
    expect(result.ok).toBe(false)
    if (result.ok) throw new Error('expected invalid graph')
    expect(result.problems).toEqual([
      { kind: 'unknown_dependency', id: 'a', dependency: 'ghost' },
    ])
    expect(ids(graph.ready(0))).toEqual(['b'])
    expect(graph.blocked()).toEqual([{ id: 'a', waitingOn: ['ghost'] }])
  })

  test('a self-dependency is reported once', () => {
    const graph = new TodoGraph([item('a', ['a'])])
    const result = graph.validate()
    expect(result.ok).toBe(false)
    if (result.ok) throw new Error('expected invalid graph')
    expect(result.problems).toEqual([{ kind: 'self_dependency', id: 'a' }])
    expect(graph.ready(0)).toEqual([])
  })

  test('duplicate ids are reported', () => {
    const graph = new TodoGraph([item('a'), item('a')])
    const result = graph.validate()
    expect(result.ok).toBe(false)
    if (result.ok) throw new Error('expected invalid graph')
    expect(result.problems).toEqual([{ kind: 'duplicate_id', id: 'a' }])
  })

  test('a valid graph validates cleanly and honours multiple prerequisites', () => {
    const graph = new TodoGraph([
      item('a'),
      item('b'),
      item('c', ['a', 'b']),
      item('d', undefined, 'done'),
    ])
    expect(graph.validate()).toEqual({ ok: true })
    expect(ids(graph.ready(0))).toEqual(['a', 'b'])

    expect(graph.complete('a')).toEqual([])
    expect(ids(graph.ready(0))).toEqual(['b'])
    expect(graph.blocked()).toEqual([{ id: 'c', waitingOn: ['b'] }])
    expect(graph.complete('b')).toEqual(['c'])
  })

  test('pick order is declaration order and stays stable', () => {
    const graph = new TodoGraph([item('z'), item('y'), item('x')])
    expect(ids(graph.ready(0))).toEqual(['z', 'y', 'x'])
    graph.pause('y', 'waiting')
    expect(ids(graph.ready(0))).toEqual(['z', 'x'])
    graph.resume('y')
    expect(ids(graph.ready(0))).toEqual(['z', 'y', 'x'])
    expect(ids(graph.ready(1))).toEqual(['z', 'y', 'x'])
  })

  test('completed and skipped items satisfy dependencies and are never ready again', () => {
    const graph = new TodoGraph([
      item('a', undefined, 'done'),
      item('b', ['a']),
      item('c', ['a'], 'skipped'),
    ])
    expect(ids(graph.ready(0))).toEqual(['b'])
    graph.complete('b')
    expect(graph.ready(0)).toEqual([])
    expect(graph.blocked()).toEqual([])
  })

  test('an unknown id is a caller bug, not a graph validation problem', () => {
    const graph = new TodoGraph([item('a')])
    expect(() => graph.pause('ghost', 'x')).toThrow('Unknown todo')
    expect(() => graph.resume('ghost')).toThrow('Unknown todo')
    expect(() => graph.complete('ghost')).toThrow('Unknown todo')
  })
})
