import { AutomationError } from './errors.js'
import type { AutomationPersistence } from './persistence.js'
import type { RenderedTemplate, TaskTemplate, TemplateParameter } from './types.js'
import { interpolate, stableStringify } from './util.js'

const PARAMETER_PATTERN = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/
const PLACEHOLDER_PATTERN = /\{\{\s*([\w.[\]]+)\s*\}\}/g
const REMAINING_PLACEHOLDER = /\{\{\s*[\w.[\]]+\s*\}\}/
const MAX_TEMPLATES = 500

function invalid(message: string, details?: unknown): never {
  throw new AutomationError('invalid_definition', message, details)
}

function validateParameter(parameter: TemplateParameter, index: number): TemplateParameter {
  if (!PARAMETER_PATTERN.test(parameter.name)) {
    invalid(`template.parameters[${index}].name must be a valid identifier`)
  }
  const maxLength = parameter.maxLength ?? 2000
  if (!Number.isInteger(maxLength) || maxLength < 1 || maxLength > 20_000) {
    invalid(`template.parameters[${index}].maxLength must be between 1 and 20000`)
  }
  if (parameter.default !== undefined && parameter.default.length > maxLength) {
    invalid(`template.parameters[${index}].default is longer than maxLength`)
  }
  return Object.freeze({
    name: parameter.name,
    ...(parameter.description === undefined ? {} : { description: parameter.description }),
    required: parameter.required ?? parameter.default === undefined,
    ...(parameter.default === undefined ? {} : { default: parameter.default }),
    maxLength,
  })
}

export function normalizeTemplate(template: TaskTemplate): TaskTemplate {
  if (typeof template.id !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(template.id)) {
    invalid('template.id is invalid')
  }
  if (typeof template.name !== 'string' || template.name.trim() === '') invalid('template.name is required')
  if (typeof template.goal !== 'string' || template.goal.trim() === '') invalid('template.goal is required')
  if (template.goal.length > 8000) invalid('template.goal is longer than 8000 characters')
  if (!Array.isArray(template.parameters)) invalid('template.parameters must be an array')
  const seen = new Set<string>()
  const parameters = template.parameters.map((parameter, index) => {
    if (seen.has(parameter.name)) invalid(`template parameter "${parameter.name}" is duplicated`)
    seen.add(parameter.name)
    return validateParameter(parameter, index)
  })
  if (template.todos !== undefined) {
    if (!Array.isArray(template.todos) || template.todos.length > 100) invalid('template.todos must have at most 100 items')
    for (const [index, todo] of template.todos.entries()) {
      if (typeof todo !== 'string' || todo.trim() === '') invalid(`template.todos[${index}] must be a non-empty string`)
    }
  }
  // Every placeholder must refer to a declared parameter.
  const text = [template.goal, template.instructions ?? '', ...(template.todos ?? [])].join('\n')
  for (const match of text.matchAll(PLACEHOLDER_PATTERN)) {
    const name = match[1]
    if (name === undefined) continue
    if (!seen.has(name.split('.')[0] ?? '')) invalid(`template references undeclared parameter "${name}"`)
  }
  return Object.freeze({
    id: template.id,
    name: template.name.trim(),
    description: template.description,
    category: template.category,
    parameters,
    goal: template.goal,
    ...(template.instructions === undefined ? {} : { instructions: template.instructions }),
    ...(template.todos === undefined ? {} : { todos: template.todos }),
    ...(template.tags === undefined ? {} : { tags: template.tags }),
  })
}

/**
 * Reusable task templates (X8). Rendering is a pure string interpolation step:
 * no code execution, no secret expansion and no unknown parameters.
 */
export class TemplateRegistry {
  private readonly templates = new Map<string, TaskTemplate>()
  private readonly persistence: AutomationPersistence | undefined
  /** Built-ins are seeded before writes are enabled, so they are never persisted. */
  private persistEnabled = false

  constructor(
    initial: readonly TaskTemplate[] = [],
    options: { readonly persistence?: AutomationPersistence } = {},
  ) {
    this.persistence = options.persistence
    for (const template of initial) this.register(template)
    this.persistEnabled = true
  }

  /** Restore user templates saved by a previous process. Existing ids win. */
  hydrate(templates: readonly TaskTemplate[]): void {
    for (const template of templates) {
      if (this.templates.has(template.id)) continue
      try {
        this.templates.set(template.id, normalizeTemplate(template))
      } catch {
        // A bad row must not stop the server from opening.
      }
    }
  }

  register(template: TaskTemplate): TaskTemplate {
    const normalized = normalizeTemplate(template)
    if (this.templates.has(normalized.id)) {
      throw new AutomationError('already_exists', `Template ${normalized.id} already exists`)
    }
    if (this.templates.size >= MAX_TEMPLATES) invalid(`Cannot register more than ${MAX_TEMPLATES} templates`)
    this.templates.set(normalized.id, normalized)
    if (this.persistEnabled) this.persistence?.saveTemplate(normalized)
    return normalized
  }

  get(id: string): TaskTemplate {
    const template = this.templates.get(id)
    if (!template) throw new AutomationError('template_not_found', `Unknown template: ${id}`)
    return template
  }

  list(category?: string): TaskTemplate[] {
    const all = [...this.templates.values()]
    return category === undefined ? all : all.filter((template) => template.category === category)
  }

  remove(id: string): boolean {
    const removed = this.templates.delete(id)
    if (removed) this.persistence?.deleteTemplate(id)
    return removed
  }

  render(id: string, values: Readonly<Record<string, string>> = {}): RenderedTemplate {
    const template = this.get(id)
    const declared = new Set(template.parameters.map((parameter) => parameter.name))
    for (const key of Object.keys(values)) {
      if (!declared.has(key)) {
        throw new AutomationError('template_parameter_invalid', `Unknown template parameter "${key}"`)
      }
    }
    const resolved: Record<string, string> = {}
    for (const parameter of template.parameters) {
      const provided = values[parameter.name]
      const value = provided ?? parameter.default
      if (value === undefined || value.trim() === '') {
        if (parameter.required === false) {
          resolved[parameter.name] = ''
          continue
        }
        throw new AutomationError(
          'template_parameter_missing',
          `Template ${template.id} is missing parameter "${parameter.name}"`,
          { parameter: parameter.name },
        )
      }
      const maxLength = parameter.maxLength ?? 2000
      if (value.length > maxLength) {
        throw new AutomationError(
          'template_parameter_invalid',
          `Template parameter "${parameter.name}" is longer than ${maxLength} characters`,
          { parameter: parameter.name },
        )
      }
      resolved[parameter.name] = value
    }
    const scope = resolved as Record<string, unknown>
    const goal = interpolate(template.goal, scope)
    const instructions = template.instructions === undefined ? undefined : interpolate(template.instructions, scope)
    const todos = (template.todos ?? []).map((todo) => interpolate(todo, scope))
    for (const text of [goal, instructions ?? '', ...todos]) {
      if (REMAINING_PLACEHOLDER.test(text)) {
        throw new AutomationError('template_parameter_missing', `Template ${template.id} left a placeholder unresolved`)
      }
    }
    return Object.freeze({
      goal,
      ...(instructions === undefined ? {} : { instructions }),
      todos,
      values: Object.freeze(resolved),
    })
  }

  /** Stable JSON used by diagnostics; never contains secret values. */
  fingerprint(id: string): string {
    return stableStringify(this.get(id))
  }
}

export const BUILTIN_TEMPLATES: readonly TaskTemplate[] = Object.freeze([
  {
    id: 'daily-inbox-triage',
    name: 'Daily inbox triage',
    description: 'Classify new mail, answer routine messages and flag what needs a human.',
    category: 'communication',
    parameters: [
      { name: 'mailbox', description: 'Mailbox or label to triage', default: 'inbox' },
      { name: 'maxItems', description: 'Maximum messages to process', default: '25' },
      { name: 'voice', description: 'Reply tone', default: 'concise and professional' },
    ],
    goal: 'Triage up to {{maxItems}} messages in {{mailbox}}. Classify each one, reply in a {{voice}} tone to routine messages, and leave anything consequential for a human.',
    todos: [
      'List unread messages in {{mailbox}}',
      'Classify each message by urgency',
      'Reply to routine messages in a {{voice}} tone',
      'Summarise what needs a human decision',
    ],
    tags: ['email', 'daily'],
  },
  {
    id: 'weekly-status-report',
    name: 'Weekly status report',
    description: 'Collect the week’s progress and draft a status update.',
    category: 'productivity',
    parameters: [
      { name: 'project', description: 'Project name' },
      { name: 'audience', description: 'Who reads the report', default: 'the team' },
    ],
    goal: 'Draft a weekly status report for {{project}} aimed at {{audience}}: shipped work, in progress, blockers and next week.',
    todos: ['Collect completed work for {{project}}', 'List work in progress', 'Identify blockers', 'Draft the report for {{audience}}'],
    tags: ['reporting', 'weekly'],
  },
  {
    id: 'competitor-price-check',
    name: 'Competitor price check',
    description: 'Check a competitor’s public pricing and log the differences.',
    category: 'data',
    parameters: [
      { name: 'competitor', description: 'Competitor name' },
      { name: 'product', description: 'Product or plan to compare' },
    ],
    goal: 'Check {{competitor}}’s public pricing for {{product}}, compare it with our current price, and record the differences with sources.',
    todos: ['Open {{competitor}} pricing', 'Capture {{product}} tiers', 'Compare with our price list', 'Record differences with source links'],
    tags: ['research', 'pricing'],
  },
  {
    id: 'meeting-notes-to-actions',
    name: 'Meeting notes to actions',
    description: 'Turn notes into owners, due dates and follow-ups.',
    category: 'productivity',
    parameters: [{ name: 'notes', description: 'Paste the meeting notes', maxLength: 20_000 }],
    goal: 'Turn the following meeting notes into action items with an owner and a due date: {{notes}}',
    todos: ['Extract decisions', 'Extract action items', 'Assign owners and dates', 'Draft follow-up message'],
    tags: ['meetings'],
  },
  {
    id: 'github-issue-triage',
    name: 'GitHub issue triage',
    description: 'Label and route new issues in a repository.',
    category: 'developer',
    parameters: [{ name: 'repository', description: 'owner/repo' }],
    goal: 'Triage open issues in {{repository}}: label each issue, ask for missing reproduction details, and flag security reports.',
    todos: ['List new issues in {{repository}}', 'Apply labels', 'Ask for missing details', 'Flag security reports'],
    tags: ['github', 'triage'],
  },
])
