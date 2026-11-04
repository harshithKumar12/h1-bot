/**
 * Generates the typed control-plane client surface from the frozen contract.
 *
 * Source: packages/contracts/openapi/api.yaml (owned by S0; never edited here).
 * Output: src/api/generated/types.ts and src/api/generated/operations.ts
 *
 * Run with `bun run generate:api`; `build` runs it first, so the site cannot drift
 * from the contract. Nothing here talks to the network or executes tasks.
 */
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parse } from 'yaml'

const here = dirname(fileURLToPath(import.meta.url))
const repoRoot = join(here, '..', '..', '..')
const contractPath = join(repoRoot, 'packages', 'contracts', 'openapi', 'api.yaml')
const outDir = join(here, '..', 'src', 'api', 'generated')

type Schema = {
  type?: string
  format?: string
  enum?: unknown[]
  nullable?: boolean
  properties?: Record<string, Schema>
  required?: string[]
  items?: Schema
  additionalProperties?: boolean | Schema
  $ref?: string
}

type MediaType = { schema?: Schema }
type ResponseObject = {
  description?: string
  content?: Record<string, MediaType>
}
type Operation = {
  operationId?: string
  summary?: string
  tags?: string[]
  security?: unknown[]
  requestBody?: { required?: boolean; content?: Record<string, MediaType> }
  responses?: Record<string, ResponseObject>
  parameters?: { name: string; in: string; required?: boolean; schema?: Schema }[]
}
type Document = {
  paths: Record<string, Record<string, Operation>>
  components: { schemas: Record<string, Schema> }
}

const doc = parse(readFileSync(contractPath, 'utf8')) as Document

const refName = (ref: string): string => ref.split('/').pop() ?? ref

function tsType(schema: Schema): string {
  if (schema.$ref) return refName(schema.$ref)
  const nullable = schema.nullable === true
  let type: string
  if (schema.enum) {
    type = schema.enum.map((value) => JSON.stringify(value)).join(' | ')
  } else if (schema.type === 'array') {
    type = schema.items ? `Array<${tsType(schema.items)}>` : 'Array<unknown>'
  } else if (schema.type === 'object' || schema.properties) {
    type = schema.additionalProperties
      ? 'Record<string, unknown>'
      : inlineObject(schema)
  } else if (schema.type === 'integer' || schema.type === 'number') {
    type = 'number'
  } else if (schema.type === 'boolean') {
    type = 'boolean'
  } else if (schema.type === 'string') {
    type = 'string'
  } else {
    type = 'unknown'
  }
  return nullable ? `${type} | null` : type
}

function inlineObject(schema: Schema): string {
  const properties = schema.properties ?? {}
  const required = new Set(schema.required ?? [])
  const lines = Object.entries(properties).map(([name, property]) => {
    const optional = required.has(name) ? '' : '?'
    return `    ${name}${optional}: ${tsType(property)}`
  })
  return `{\n${lines.join('\n')}\n  }`
}

function emitTypes(): string {
  const lines: string[] = [
    '// AUTO-GENERATED from packages/contracts/openapi/api.yaml — do not edit by hand.',
    '// Regenerate with `bun run generate:api`.',
    '',
  ]
  for (const [name, schema] of Object.entries(doc.components.schemas)) {
    const required = new Set(schema.required ?? [])
    if (schema.type === 'object' && schema.properties) {
      lines.push(`export interface ${name} {`)
      for (const [property, propertySchema] of Object.entries(schema.properties)) {
        const optional = required.has(property) ? '' : '?'
        lines.push(`  ${property}${optional}: ${tsType(propertySchema)}`)
      }
      lines.push('}', '')
    } else {
      lines.push(`export type ${name} = ${tsType(schema)}`, '')
    }
  }
  return lines.join('\n')
}

const HTTP_METHODS = ['get', 'post', 'put', 'patch', 'delete'] as const

type OperationRecord = {
  key: string
  method: string
  path: string
  request: string | null
  response: string | null
  status: string
  params: { name: string; required: boolean }[]
  auth: boolean
}

function operations(): OperationRecord[] {
  const records: OperationRecord[] = []
  for (const [path, pathItem] of Object.entries(doc.paths)) {
    const pathParameters = ((pathItem as { parameters?: Operation['parameters'] }).parameters ?? [])
    for (const method of HTTP_METHODS) {
      const operation = pathItem[method]
      if (!operation) continue
      const successStatus = Object.keys(operation.responses ?? {})
        .filter((status) => status.startsWith('2'))
        .toSorted()[0]
      if (!successStatus) throw new Error(`${method} ${path} has no 2xx response`)
      const success = operation.responses?.[successStatus]
      const responseSchema =
        success?.content?.['application/json']?.schema ?? null
      const requestSchema =
        operation.requestBody?.content?.['application/json']?.schema ?? null
      const auth = !(Array.isArray(operation.security) && operation.security.length === 0)
      records.push({
        key: operationKey(method, path),
        method: method.toUpperCase(),
        path,
        request: requestSchema ? tsType(requestSchema) : null,
        response: responseSchema ? tsType(responseSchema) : null,
        status: successStatus,
        params: [...pathParameters, ...(operation.parameters ?? [])]
          .filter((parameter) => parameter.in === 'path')
          .map((parameter) => ({ name: parameter.name, required: parameter.required === true })),
        auth,
      })
    }
  }
  return records
}

function operationKey(method: string, path: string): string {
  const parts = path
    .split('/')
    .filter(Boolean)
    .map((part) => {
      const match = /^\{(.+)\}$/.exec(part)
      if (match) return `By${capitalize(require1(match[1]))}`
      return part
        .split(/[^a-zA-Z0-9]+/)
        .filter(Boolean)
        .map(capitalize)
        .join('')
    })
  return `${method.toLowerCase()}${parts.join('')}`
}

function require1(value: string | undefined): string {
  if (!value) throw new Error('empty path parameter')
  return value
}

function capitalize(value: string): string {
  return value.charAt(0).toUpperCase() + value.slice(1)
}

function emitOperations(records: OperationRecord[]): string {
  const lines: string[] = [
    '// AUTO-GENERATED from packages/contracts/openapi/api.yaml — do not edit by hand.',
    '// Regenerate with `bun run generate:api`.',
    '',
    'export interface ContractOperation {',
    '  readonly method: string',
    '  readonly path: string',
    '  readonly status: number',
    '  readonly auth: boolean',
    '  readonly pathParams: readonly string[]',
    '  readonly requestType: string | null',
    '  readonly responseType: string | null',
    '}',
    '',
    'export const CONTRACT_OPERATIONS = {',
  ]
  for (const record of records) {
    lines.push(`  ${record.key}: {`)
    lines.push(`    method: ${JSON.stringify(record.method)},`)
    lines.push(`    path: ${JSON.stringify(record.path)},`)
    lines.push(`    status: ${record.status},`)
    lines.push(`    auth: ${record.auth},`)
    lines.push(`    pathParams: [${record.params.map((parameter) => JSON.stringify(parameter.name)).join(', ')}],`)
    lines.push(`    requestType: ${record.request ? JSON.stringify(record.request.replace(/\s+/g, ' ')) : 'null'},`)
    lines.push(`    responseType: ${record.response ? JSON.stringify(record.response.replace(/\s+/g, ' ')) : 'null'},`)
    lines.push('  },')
  }
  lines.push('} as const satisfies Record<string, ContractOperation>', '')
  lines.push('export type ContractOperationKey = keyof typeof CONTRACT_OPERATIONS', '')
  lines.push('export const CONTRACT_PATHS: readonly string[] = [')
  for (const path of Object.keys(doc.paths)) lines.push(`  ${JSON.stringify(path)},`)
  lines.push(']', '')
  return lines.join('\n')
}

const records = operations()
mkdirSync(outDir, { recursive: true })
writeFileSync(join(outDir, 'types.ts'), `${emitTypes()}\n`, 'utf8')
writeFileSync(join(outDir, 'operations.ts'), `${emitOperations(records)}\n`, 'utf8')
console.log(`generated ${records.length} operations and ${Object.keys(doc.components.schemas).length} schemas from the contract`)
