import { describe, expect, test } from 'bun:test'
import { DurableRuntime, MIGRATIONS } from '../src/index.js'

describe('@h1bot/runtime package surface', () => {
  test('exports the runner and ordered migrations', () => {
    expect(typeof DurableRuntime.open).toBe('function')
    expect(MIGRATIONS.length).toBeGreaterThan(0)
    expect(MIGRATIONS.map((migration) => migration.name)).toEqual([
      '0001_initial',
      '0002_task_progress_index',
      '0003_automation_tables',
      '0004_automation_templates',
    ])
  })
})
