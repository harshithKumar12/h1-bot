import type { TaskTemplate, TriggerDefinition, WorkflowDefinition } from './types.js'

/**
 * Durable store for automation definitions (S8/S7b).
 *
 * Registries keep their working copy in memory and write through this port on
 * every create/update/delete. The runtime-server adapter is SQLite-backed, so a
 * restart re-hydrates exactly what the user configured.
 *
 * The methods are synchronous because the local SQLite driver is synchronous and
 * manager construction is synchronous: boot must not depend on an async flush.
 */
export interface AutomationPersistence {
  loadWorkflows(): readonly WorkflowDefinition[]
  saveWorkflow(workflow: WorkflowDefinition): void
  deleteWorkflow(id: string): void

  loadTriggers(): readonly TriggerDefinition[]
  saveTrigger(trigger: TriggerDefinition): void
  deleteTrigger(id: string): void

  loadTemplates(): readonly TaskTemplate[]
  saveTemplate(template: TaskTemplate): void
  deleteTemplate(id: string): void
}
