import { describe, expect, test } from 'bun:test'
import {
  BUILTIN_TEMPLATES,
  TemplateRegistry,
  normalizeTemplate,
} from '../src/templates.js'
import type { TaskTemplate } from '../src/types.js'

function template(overrides: Partial<TaskTemplate> = {}): TaskTemplate {
  return {
    id: 'daily-report',
    name: 'Daily report',
    parameters: [
      { name: 'project', description: 'Project name' },
      { name: 'tone', default: 'concise' },
    ],
    goal: 'Write a {{tone}} report for {{project}}',
    todos: ['Collect {{project}} data'],
    ...overrides,
  }
}

describe('template normalisation', () => {
  test('normalises every built-in template', () => {
    for (const builtin of BUILTIN_TEMPLATES) {
      const normalized = normalizeTemplate(builtin)
      expect(normalized.id).toBe(builtin.id)
      expect(normalized.parameters.length).toBeGreaterThan(0)
      expect(Object.isFrozen(normalized)).toBe(true)
    }
  })

  test('defaults required from the presence of a default', () => {
    const normalized = normalizeTemplate(template())
    expect(normalized.parameters).toEqual([
      { name: 'project', description: 'Project name', required: true, maxLength: 2000 },
      { name: 'tone', required: false, default: 'concise', maxLength: 2000 },
    ])
  })

  test.each([
    ['bad id', { id: 'bad id!' }, /id is invalid/],
    ['empty name', { name: ' ' }, /name is required/],
    ['empty goal', { goal: '' }, /goal is required/],
    ['long goal', { goal: 'x'.repeat(8001) }, /8000/],
    ['no parameters array', { parameters: null }, /must be an array/],
    ['duplicate parameter', {
      parameters: [{ name: 'a' }, { name: 'a' }],
      goal: '{{a}}',
    }, /duplicated/],
    ['bad parameter name', { parameters: [{ name: '1bad' }], goal: 'x' }, /identifier/],
    ['bad maxLength', { parameters: [{ name: 'a', maxLength: 0 }], goal: 'x' }, /maxLength/],
    ['default too long', { parameters: [{ name: 'a', default: 'abcd', maxLength: 2 }], goal: 'x' }, /longer than maxLength/],
    ['undeclared placeholder', { goal: '{{missing}}' }, /undeclared/],
    ['empty todo', { todos: [' '] }, /non-empty/],
  ])('rejects %s', (_label, overrides, message) => {
    expect(() => normalizeTemplate(template(overrides as Partial<TaskTemplate>))).toThrow(message as RegExp)
  })
})

describe('TemplateRegistry', () => {
  test('registers, lists, looks up and removes', () => {
    const registry = new TemplateRegistry([...BUILTIN_TEMPLATES])
    expect(registry.list()).toHaveLength(BUILTIN_TEMPLATES.length)
    expect(registry.list('communication').every((item) => item.category === 'communication')).toBe(true)
    expect(registry.get('daily-inbox-triage').name).toBe('Daily inbox triage')
    expect(() => registry.get('nope')).toThrow(/Unknown template/)
    expect(() => registry.register(BUILTIN_TEMPLATES[0] as TaskTemplate)).toThrow(/already exists/)
    expect(registry.remove('daily-inbox-triage')).toBe(true)
    expect(registry.remove('daily-inbox-triage')).toBe(false)
  })

  test('renders with defaults and provided values', () => {
    const registry = new TemplateRegistry([template()])
    const rendered = registry.render('daily-report', { project: 'H1BOT' })
    expect(rendered.goal).toBe('Write a concise report for H1BOT')
    expect(rendered.todos).toEqual(['Collect H1BOT data'])
    expect(rendered.values).toEqual({ project: 'H1BOT', tone: 'concise' })
    expect(Object.isFrozen(rendered)).toBe(true)
  })

  test('renders an optional empty parameter', () => {
    const registry = new TemplateRegistry([
      template({ parameters: [{ name: 'project', required: false }], goal: 'Report {{project}}' }),
    ])
    expect(registry.render('daily-report').values.project).toBe('')
  })

  test('rejects missing, unknown and oversized parameters', () => {
    const registry = new TemplateRegistry([template()])
    expect(() => registry.render('daily-report')).toThrow(/missing parameter "project"/)
    expect(() => registry.render('daily-report', { project: 'x', extra: 'y' })).toThrow(/Unknown template parameter/)
    expect(() =>
      registry.render('daily-report', { project: 'x'.repeat(2001) }),
    ).toThrow(/longer than/)
  })

  test('fingerprint is stable and contains no credentials', () => {
    const registry = new TemplateRegistry([template()])
    expect(registry.fingerprint('daily-report')).toBe(registry.fingerprint('daily-report'))
    expect(registry.fingerprint('daily-report')).not.toContain('secret')
  })
})
