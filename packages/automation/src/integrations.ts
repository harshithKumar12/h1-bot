import { isEntitlementExpired, type Entitlement } from '@h1bot/contracts'
import { AutomationError } from './errors.js'
import type { IntegrationDefinition, IntegrationTool } from './types.js'
import { stableStringify } from './util.js'

const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/
const MAX_INTEGRATIONS = 200
const MAX_TOOLS = 50
const privateHosts = /^(localhost|127\.|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.|\[::1\]|0\.0\.0\.0)/i

function invalid(message: string): never {
  throw new AutomationError('invalid_definition', message)
}

function validateUrl(urlTemplate: string): void {
  const withoutPlaceholders = urlTemplate.replace(/\{[A-Za-z_][A-Za-z0-9_]*\}/g, 'placeholder')
  let url: URL
  try {
    url = new URL(withoutPlaceholders)
  } catch {
    invalid(`Integration URL is invalid: ${urlTemplate}`)
  }
  if (url.protocol !== 'https:') invalid('Integration URLs must use https')
  if (url.username !== '' || url.password !== '') invalid('Integration URLs must not embed credentials')
  if (privateHosts.test(url.hostname)) invalid('Integration URLs must not target a local or private host')
  if (urlTemplate.includes('{{')) invalid('Integration URLs use {param} placeholders, not {{param}}')
}

function validateTool(tool: IntegrationTool): IntegrationTool {
  if (!/^[a-z][a-z0-9_.-]{0,63}$/.test(tool.name)) invalid(`Integration tool name is invalid: ${tool.name}`)
  if (tool.description.trim() === '') invalid(`Integration tool ${tool.name} needs a description`)
  if (!['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].includes(tool.method)) {
    invalid(`Integration tool ${tool.name} has an unsupported method`)
  }
  validateUrl(tool.urlTemplate)
  return Object.freeze({
    name: tool.name,
    description: tool.description,
    method: tool.method,
    urlTemplate: tool.urlTemplate,
    ...(tool.headers === undefined ? {} : { headers: Object.freeze({ ...tool.headers }) }),
    ...(tool.bodyTemplate === undefined ? {} : { bodyTemplate: tool.bodyTemplate }),
    ...(tool.secretHeader === undefined ? {} : { secretHeader: tool.secretHeader }),
  })
}

export function normalizeIntegration(integration: IntegrationDefinition): IntegrationDefinition {
  if (!ID_PATTERN.test(integration.id)) invalid(`Integration id is invalid: ${integration.id}`)
  if (integration.name.trim() === '') invalid('Integration name is required')
  if (integration.description.trim() === '') invalid('Integration description is required')
  if (!Array.isArray(integration.tools) || integration.tools.length === 0 || integration.tools.length > MAX_TOOLS) {
    invalid('Integration needs 1 to 50 tools')
  }
  if (integration.auth === 'api_key' && (integration.secretKey === undefined || integration.secretKey === '')) {
    invalid('An api_key integration needs a SecretsPort key name')
  }
  const tools = integration.tools.map(validateTool)
  const names = new Set<string>()
  for (const tool of tools) {
    if (names.has(tool.name)) invalid(`Integration tool "${tool.name}" is duplicated`)
    names.add(tool.name)
  }
  if (integration.exposedTools !== undefined) {
    for (const name of integration.exposedTools) {
      if (!names.has(name)) invalid(`exposedTools references unknown tool "${name}"`)
    }
  }
  return Object.freeze({
    id: integration.id,
    name: integration.name,
    description: integration.description,
    category: integration.category,
    auth: integration.auth,
    ...(integration.secretKey === undefined ? {} : { secretKey: integration.secretKey }),
    tools: Object.freeze(tools),
    ...(integration.exposedTools === undefined ? {} : { exposedTools: Object.freeze([...integration.exposedTools]) }),
  })
}

export interface ResolvedIntegrationTool {
  readonly integration: IntegrationDefinition
  readonly tool: IntegrationTool
}

/**
 * Integration catalog (X7). It holds definitions, not credentials: secrets are
 * looked up by name through `SecretsPort` at call time and never stored here.
 */
export class IntegrationRegistry {
  private readonly integrations = new Map<string, IntegrationDefinition>()

  constructor(initial: readonly IntegrationDefinition[] = []) {
    for (const integration of initial) this.register(integration)
  }

  register(integration: IntegrationDefinition): IntegrationDefinition {
    const normalized = normalizeIntegration(integration)
    if (this.integrations.has(normalized.id)) {
      throw new AutomationError('already_exists', `Integration ${normalized.id} already exists`)
    }
    if (this.integrations.size >= MAX_INTEGRATIONS) invalid(`Cannot register more than ${MAX_INTEGRATIONS} integrations`)
    this.integrations.set(normalized.id, normalized)
    return normalized
  }

  get(id: string): IntegrationDefinition {
    const integration = this.integrations.get(id)
    if (!integration) throw new AutomationError('integration_not_found', `Unknown integration: ${id}`)
    return integration
  }

  find(id: string): IntegrationDefinition | undefined {
    return this.integrations.get(id)
  }

  list(category?: string): IntegrationDefinition[] {
    const all = [...this.integrations.values()]
    return category === undefined ? all : all.filter((integration) => integration.category === category)
  }

  /** X6: only paid plans with the integrations feature see the catalog. */
  availableFor(entitlement: Entitlement | null, now = Date.now()): IntegrationDefinition[] {
    if (!entitlement) return []
    if (isEntitlementExpired(entitlement, now)) return []
    if (!entitlement.features.integrations) return []
    return this.list()
  }

  resolveTool(integrationId: string, toolName: string): ResolvedIntegrationTool {
    const integration = this.get(integrationId)
    const tool = integration.tools.find((candidate) => candidate.name === toolName)
    if (!tool) {
      throw new AutomationError('integration_not_found', `Unknown tool "${toolName}" on ${integrationId}`)
    }
    if (integration.exposedTools !== undefined && !integration.exposedTools.includes(toolName)) {
      throw new AutomationError('integration_not_configured', `Tool "${toolName}" is not exposed by ${integrationId}`)
    }
    return { integration, tool }
  }

  fingerprint(id: string): string {
    return stableStringify(this.get(id))
  }
}

export const BUILTIN_INTEGRATIONS: readonly IntegrationDefinition[] = Object.freeze([
  {
    id: 'slack',
    name: 'Slack',
    description: 'Post messages and updates to Slack channels.',
    category: 'communication',
    auth: 'api_key',
    secretKey: 'integration.slack.token',
    tools: [
      {
        name: 'post_message',
        description: 'Post a message to a channel.',
        method: 'POST',
        urlTemplate: 'https://slack.com/api/chat.postMessage',
        bodyTemplate: { channel: '{channel}', text: '{text}' },
        secretHeader: 'Authorization',
      },
    ],
  },
  {
    id: 'github',
    name: 'GitHub',
    description: 'Read and create issues, then comment on pull requests.',
    category: 'developer',
    auth: 'api_key',
    secretKey: 'integration.github.token',
    tools: [
      {
        name: 'list_issues',
        description: 'List issues in a repository.',
        method: 'GET',
        urlTemplate: 'https://api.github.com/repos/{owner}/{repo}/issues?state={state}',
        secretHeader: 'Authorization',
      },
      {
        name: 'create_issue',
        description: 'Create an issue in a repository.',
        method: 'POST',
        urlTemplate: 'https://api.github.com/repos/{owner}/{repo}/issues',
        bodyTemplate: { title: '{title}', body: '{body}' },
        secretHeader: 'Authorization',
      },
      {
        name: 'comment',
        description: 'Comment on an issue or pull request.',
        method: 'POST',
        urlTemplate: 'https://api.github.com/repos/{owner}/{repo}/issues/{number}/comments',
        bodyTemplate: { body: '{body}' },
        secretHeader: 'Authorization',
      },
    ],
  },
  {
    id: 'notion',
    name: 'Notion',
    description: 'Create pages and append notes to a workspace.',
    category: 'productivity',
    auth: 'api_key',
    secretKey: 'integration.notion.token',
    tools: [
      {
        name: 'create_page',
        description: 'Create a page under a parent.',
        method: 'POST',
        urlTemplate: 'https://api.notion.com/v1/pages',
        headers: { 'Notion-Version': '2022-06-28' },
        bodyTemplate: { parent: { page_id: '{parentId}' }, properties: '{properties}' },
        secretHeader: 'Authorization',
      },
    ],
  },
  {
    id: 'google-sheets',
    name: 'Google Sheets',
    description: 'Append rows to a spreadsheet.',
    category: 'data',
    auth: 'api_key',
    secretKey: 'integration.google.token',
    tools: [
      {
        name: 'append_row',
        description: 'Append values to a range.',
        method: 'POST',
        urlTemplate: 'https://sheets.googleapis.com/v4/spreadsheets/{spreadsheetId}/values/{range}:append?valueInputOption=RAW',
        bodyTemplate: { values: ['{values}'] },
        secretHeader: 'Authorization',
      },
    ],
  },
  {
    id: 'gmail',
    name: 'Gmail',
    description: 'Send mail from the connected Google account.',
    category: 'communication',
    auth: 'api_key',
    secretKey: 'integration.google.token',
    tools: [
      {
        name: 'send_message',
        description: 'Send a raw RFC 2822 message.',
        method: 'POST',
        urlTemplate: 'https://gmail.googleapis.com/gmail/v1/users/me/messages/send',
        bodyTemplate: { raw: '{raw}' },
        secretHeader: 'Authorization',
      },
    ],
  },
  {
    id: 'linear',
    name: 'Linear',
    description: 'Create and query issues through the Linear GraphQL API.',
    category: 'developer',
    auth: 'api_key',
    secretKey: 'integration.linear.token',
    tools: [
      {
        name: 'graphql',
        description: 'Run a GraphQL query or mutation.',
        method: 'POST',
        urlTemplate: 'https://api.linear.app/graphql',
        bodyTemplate: { query: '{query}', variables: '{variables}' },
        secretHeader: 'Authorization',
      },
    ],
  },
])
