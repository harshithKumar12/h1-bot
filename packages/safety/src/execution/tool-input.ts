import { SafetyError } from '../errors.js'

/**
 * Strict per-tool input schemas (checklist P5). Extra fields are refused rather
 * than ignored: a model that sends `path` and `paths` must not get one of them
 * silently dropped, because the two could mean different files.
 */

type FieldKind = 'string' | 'boolean' | 'number' | 'stringArray'

interface FieldSpec {
  readonly kind: FieldKind
  readonly required: boolean
  readonly maxLength?: number
}

type Schema = Readonly<Record<string, FieldSpec>>

const str = (required: boolean, maxLength = 4096): FieldSpec => ({ kind: 'string', required, maxLength })
const bool = (required: boolean): FieldSpec => ({ kind: 'boolean', required })
const num = (required: boolean): FieldSpec => ({ kind: 'number', required })
const strArray = (required: boolean): FieldSpec => ({ kind: 'stringArray', required })

const ENCODINGS = new Set(['utf8', 'base64'])

const SCHEMAS: Readonly<Record<string, Schema>> = Object.freeze({
  read_file: Object.freeze({ path: str(true), encoding: str(false, 16) }),
  list_dir: Object.freeze({ path: str(false) }),
  search_text: Object.freeze({
    path: str(false),
    query: str(true, 512),
    maxResults: num(false),
    caseSensitive: bool(false),
    glob: str(false, 256),
  }),
  stat_file: Object.freeze({ path: str(true) }),
  write_file: Object.freeze({
    path: str(true),
    content: str(true, 8 * 1024 * 1024),
    encoding: str(false, 16),
    createParents: bool(false),
    overwrite: bool(false),
  }),
  mkdir: Object.freeze({ path: str(true), recursive: bool(false) }),
  move_file: Object.freeze({ from: str(true), to: str(true), overwrite: bool(false) }),
  delete_file: Object.freeze({ path: str(true), recursive: bool(false) }),
  shell: Object.freeze({
    argv: strArray(false),
    command: str(false, 4096),
    args: strArray(false),
    cwd: str(false),
    timeoutMs: num(false),
  }),
})

/** Tools with a schema the executor can actually run. */
export const EXECUTABLE_TOOLS: readonly string[] = Object.freeze(
  Object.keys(SCHEMAS).toSorted(),
)

export function hasToolSchema(name: string): boolean {
  return Object.hasOwn(SCHEMAS, name)
}

const MAX_ENTRIES = 512
const MAX_ENTRY_LENGTH = 2048

function assertEntry(value: unknown, field: string): string {
  if (typeof value !== 'string') {
    throw new SafetyError('invalid_tool_input', `"${field}" must be a string.`)
  }
  if (value.length === 0 || value.length > MAX_ENTRY_LENGTH) {
    throw new SafetyError('invalid_tool_input', `"${field}" is empty or too long.`)
  }
  if (value.includes('\0')) {
    throw new SafetyError('invalid_tool_input', `"${field}" must not contain a null byte.`)
  }
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i)
    if (code < 0x20 || code === 0x7f) {
      throw new SafetyError('invalid_tool_input', `"${field}" must not contain control characters.`)
    }
  }
  return value
}

function validateField(field: string, spec: FieldSpec, value: unknown): unknown {
  switch (spec.kind) {
    case 'string': {
      const text = assertEntry(value, field)
      if (spec.maxLength !== undefined && text.length > spec.maxLength) {
        throw new SafetyError('invalid_tool_input', `"${field}" is too long.`)
      }
      return text
    }
    case 'boolean':
      if (typeof value !== 'boolean') {
        throw new SafetyError('invalid_tool_input', `"${field}" must be true or false.`)
      }
      return value
    case 'number':
      if (typeof value !== 'number' || !Number.isFinite(value)) {
        throw new SafetyError('invalid_tool_input', `"${field}" must be a finite number.`)
      }
      return value
    case 'stringArray': {
      if (!Array.isArray(value)) {
        throw new SafetyError('invalid_tool_input', `"${field}" must be an array of strings.`)
      }
      if (value.length > MAX_ENTRIES) {
        throw new SafetyError('invalid_tool_input', `"${field}" has too many entries.`)
      }
      return Object.freeze(value.map((item, index) => assertEntry(item, `${field}[${index}]`)))
    }
    default:
      throw new SafetyError('invalid_tool_input', `"${field}" is not a supported field.`)
  }
}

/**
 * Validate tool input against its schema. Unknown fields, wrong types and
 * prototype-pollution keys are refused. Returns a frozen copy.
 */
export function validateToolInput(tool: string, input: unknown): Readonly<Record<string, unknown>> {
  const schema = SCHEMAS[tool]
  if (!schema) {
    throw new SafetyError('tool_not_supported', 'That tool has no safe local implementation.')
  }
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    throw new SafetyError('invalid_tool_input', 'Tool input must be an object.')
  }
  const source = input as Record<string, unknown>
  const out: Record<string, unknown> = {}
  for (const key of Object.keys(source)) {
    if (key === '__proto__' || key === 'constructor' || key === 'prototype') {
      throw new SafetyError('invalid_tool_input', `"${key}" is not a valid field.`)
    }
    if (!Object.hasOwn(schema, key)) {
      throw new SafetyError('invalid_tool_input', `"${key}" is not a field of this tool.`)
    }
    const spec = schema[key]
    if (!spec) continue
    const value = source[key]
    if (value === undefined) continue
    out[key] = validateField(key, spec, value)
  }
  for (const [key, spec] of Object.entries(schema)) {
    if (spec.required && out[key] === undefined) {
      throw new SafetyError('invalid_tool_input', `"${key}" is required for this tool.`)
    }
  }
  if (tool === 'read_file' || tool === 'write_file') {
    const encoding = out.encoding
    if (encoding !== undefined && (typeof encoding !== 'string' || !ENCODINGS.has(encoding))) {
      throw new SafetyError('invalid_tool_input', 'That text encoding is not supported.')
    }
  }
  if (tool === 'search_text') {
    const maxResults = out.maxResults
    if (maxResults !== undefined && (typeof maxResults !== 'number' || maxResults < 1 || maxResults > 1000)) {
      throw new SafetyError('invalid_tool_input', '"maxResults" must be between 1 and 1000.')
    }
    const glob = out.glob
    if (typeof glob === 'string' && (glob.includes('..') || /[\\/]/.test(glob))) {
      throw new SafetyError('invalid_tool_input', '"glob" must match file names, not paths.')
    }
  }
  if (tool === 'shell') {
    const timeoutMs = out.timeoutMs
    if (timeoutMs !== undefined && (typeof timeoutMs !== 'number' || timeoutMs < 1 || timeoutMs > 10 * 60_000)) {
      throw new SafetyError('invalid_tool_input', '"timeoutMs" must be between 1 and 600000.')
    }
  }
  return Object.freeze(out)
}

/** Fields the executor needs as a plain object with typed accessors. */
export function readString(
  input: Readonly<Record<string, unknown>>,
  field: string,
  fallback?: string,
): string {
  const value = input[field]
  if (typeof value === 'string') return value
  if (fallback !== undefined) return fallback
  throw new SafetyError('invalid_tool_input', `"${field}" is required for this tool.`)
}

export function readOptionalString(
  input: Readonly<Record<string, unknown>>,
  field: string,
): string | undefined {
  const value = input[field]
  return typeof value === 'string' ? value : undefined
}

export function readBoolean(
  input: Readonly<Record<string, unknown>>,
  field: string,
  fallback = false,
): boolean {
  const value = input[field]
  return typeof value === 'boolean' ? value : fallback
}

export function readOptionalNumber(
  input: Readonly<Record<string, unknown>>,
  field: string,
): number | undefined {
  const value = input[field]
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}
