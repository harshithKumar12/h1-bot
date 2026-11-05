import { describe, expect, test } from 'bun:test'
import {
  BUILTIN_INTEGRATIONS,
  IntegrationRegistry,
  normalizeIntegration,
} from '../src/integrations.js'
import type { IntegrationDefinition } from '../src/types.js'
import { makeEntitlement } from './helpers.js'

function integration(overrides: Partial<IntegrationDefinition> = {}): IntegrationDefinition {
  return {
    id: 'example',
    name: 'Example',
    description: 'Example integration',
    category: 'custom',
    auth: 'api_key',
    secretKey: 'integration.example.token',
    tools: [
      {
        name: 'list_things',
        description: 'List things',
        method: 'GET',
        urlTemplate: 'https://api.example.com/things/{owner}',
        secretHeader: 'Authorization',
      },
    ],
    ...overrides,
  }
}

describe('integration normalisation', () => {
  test('normalises every built-in integration', () => {
    for (const builtin of BUILTIN_INTEGRATIONS) {
      const normalized = normalizeIntegration(builtin)
      expect(normalized.id).toBe(builtin.id)
      expect(normalized.tools.length).toBeGreaterThan(0)
      expect(Object.isFrozen(normalized)).toBe(true)
      expect(normalized.tools.every((tool) => tool.urlTemplate.startsWith('https://'))).toBe(true)
    }
  })

  test('keeps exposed tools and headers', () => {
    const normalized = normalizeIntegration(
      integration({
        exposedTools: ['list_things'],
        tools: [
          {
            name: 'list_things',
            description: 'List things',
            method: 'GET',
            urlTemplate: 'https://api.example.com/things',
            headers: { 'X-Extra': '1' },
          },
        ],
      }),
    )
    expect(normalized.exposedTools).toEqual(['list_things'])
    expect(normalized.tools[0]?.headers).toEqual({ 'X-Extra': '1' })
  })

  test.each([
    ['bad id', { id: 'bad id!' }, /id is invalid/],
    ['empty name', { name: ' ' }, /name is required/],
    ['empty description', { description: '' }, /description is required/],
    ['no tools', { tools: [] }, /1 to 50 tools/],
    ['api_key without secret', { secretKey: undefined }, /SecretsPort key name/],
    ['http url', { tools: [{ name: 'x', description: 'x', method: 'GET', urlTemplate: 'http://api.example.com' }] }, /https/],
    ['private host', { tools: [{ name: 'x', description: 'x', method: 'GET', urlTemplate: 'https://localhost/x' }] }, /local or private/],
    ['credentials in URL', { tools: [{ name: 'x', description: 'x', method: 'GET', urlTemplate: 'https://user:pass@api.example.com' }] }, /credentials/],
    ['double braces', { tools: [{ name: 'x', description: 'x', method: 'GET', urlTemplate: 'https://api.example.com/{{x}}' }] }, /placeholders/],
    ['bad tool name', { tools: [{ name: 'X', description: 'x', method: 'GET', urlTemplate: 'https://api.example.com' }] }, /tool name/],
    ['empty tool description', { tools: [{ name: 'x', description: ' ', method: 'GET', urlTemplate: 'https://api.example.com' }] }, /needs a description/],
    ['unknown exposed tool', { exposedTools: ['nope'] }, /unknown tool/],
    ['duplicate tool', {
      tools: [
        { name: 'x', description: 'x', method: 'GET', urlTemplate: 'https://api.example.com' },
        { name: 'x', description: 'y', method: 'GET', urlTemplate: 'https://api.example.com' },
      ],
    }, /duplicated/],
  ])('rejects %s', (_label, overrides, message) => {
    expect(() => normalizeIntegration(integration(overrides as Partial<IntegrationDefinition>))).toThrow(
      message as RegExp,
    )
  })
})

describe('IntegrationRegistry', () => {
  test('registers, resolves and filters by category', () => {
    const registry = new IntegrationRegistry([...BUILTIN_INTEGRATIONS])
    expect(registry.list()).toHaveLength(BUILTIN_INTEGRATIONS.length)
    expect(registry.list('developer').every((item) => item.category === 'developer')).toBe(true)
    expect(registry.get('github').name).toBe('GitHub')
    expect(registry.find('github')?.id).toBe('github')
    expect(registry.find('nope')).toBeUndefined()
    expect(() => registry.get('nope')).toThrow(/Unknown integration/)
    expect(() => registry.register(BUILTIN_INTEGRATIONS[0] as IntegrationDefinition)).toThrow(/already exists/)
  })

  test('resolves tools and respects the exposed list', () => {
    const registry = new IntegrationRegistry([
      integration({ exposedTools: ['list_things'] }),
      integration({
        id: 'second',
        tools: [
          { name: 'allowed', description: 'a', method: 'GET', urlTemplate: 'https://api.example.com/a' },
          { name: 'hidden', description: 'h', method: 'GET', urlTemplate: 'https://api.example.com/h' },
        ],
        exposedTools: ['allowed'],
      }),
    ])
    expect(registry.resolveTool('example', 'list_things').tool.name).toBe('list_things')
    expect(() => registry.resolveTool('example', 'nope')).toThrow(/Unknown tool/)
    expect(() => registry.resolveTool('second', 'hidden')).toThrow(/not exposed/)
    expect(() => registry.resolveTool('missing', 'x')).toThrow(/Unknown integration/)
  })

  test('availableFor fails closed without a paid entitlement', () => {
    const registry = new IntegrationRegistry([...BUILTIN_INTEGRATIONS])
    expect(registry.availableFor(null)).toEqual([])
    expect(
      registry.availableFor(makeEntitlement({ features: { automation: true, integrations: false } })),
    ).toEqual([])
    expect(registry.availableFor(makeEntitlement({ status: 'expired' }))).toEqual([])
    expect(registry.availableFor(makeEntitlement())).toHaveLength(BUILTIN_INTEGRATIONS.length)
  })

  test('fingerprint is stable', () => {
    const registry = new IntegrationRegistry([integration()])
    expect(registry.fingerprint('example')).toBe(registry.fingerprint('example'))
  })
})
