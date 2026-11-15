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
      '0005_durable_approvals',
      '0006_budgets',
      '0007_audit_and_progress',
      '0008_triggers_and_delegation',
      '0009_notifications',
      '0011_memory',
    ])
  })
})
