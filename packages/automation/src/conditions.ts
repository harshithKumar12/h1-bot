import { AutomationError } from './errors.js'
import type { CompareOp, Condition, ValueRef } from './types.js'
import { getPath, interpolate, isRecord, stableStringify } from './util.js'

const MAX_REGEX_LENGTH = 200

/**
 * Resolve a `ValueRef` against the run scope. Objects with a single `$ref` or
 * `$template` key are references; every other object is resolved recursively so
 * action inputs can mix literals and references.
 */
export function resolveValue(value: ValueRef, scope: Readonly<Record<string, unknown>>): unknown {
  if (!isRecord(value)) {
    if (Array.isArray(value)) return value.map((item) => resolveValue(item, scope))
    return value
  }
  const keys = Object.keys(value)
  if (keys.length === 1 && keys[0] === '$ref') {
    return getPath(scope, String(value.$ref))
  }
  if (keys.length === 1 && keys[0] === '$template') {
    return interpolate(String(value.$template), scope)
  }
  const resolved: Record<string, unknown> = {}
  for (const [key, item] of Object.entries(value)) resolved[key] = resolveValue(item, scope)
  return resolved
}

function asComparable(value: unknown): string | number | boolean {
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') return value
  if (value === null || value === undefined) return ''
  return stableStringify(value)
}

function compare(op: CompareOp, left: unknown, right: unknown, scope: Readonly<Record<string, unknown>>): boolean {
  if (op === 'exists') return left !== undefined && left !== null
  const rhs = resolveValue(right, scope)
  switch (op) {
    case 'eq':
      return stableStringify(left) === stableStringify(rhs)
    case 'ne':
      return stableStringify(left) !== stableStringify(rhs)
    case 'gt':
      return asComparable(left) > asComparable(rhs)
    case 'gte':
      return asComparable(left) >= asComparable(rhs)
    case 'lt':
      return asComparable(left) < asComparable(rhs)
    case 'lte':
      return asComparable(left) <= asComparable(rhs)
    case 'contains':
      if (Array.isArray(left)) return left.some((item) => stableStringify(item) === stableStringify(rhs))
      return String(asComparable(left)).includes(String(asComparable(rhs)))
    case 'starts_with':
      return String(asComparable(left)).startsWith(String(asComparable(rhs)))
    case 'ends_with':
      return String(asComparable(left)).endsWith(String(asComparable(rhs)))
    case 'matches': {
      const pattern = String(asComparable(rhs))
      if (pattern.length > MAX_REGEX_LENGTH) {
        throw new AutomationError('invalid_definition', 'Condition regex is too long', {
          length: pattern.length,
        })
      }
      try {
        return new RegExp(pattern).test(String(asComparable(left)))
      } catch {
        throw new AutomationError('invalid_definition', 'Condition regex is invalid')
      }
    }
    default:
      return false
  }
}

/** Evaluate a condition tree without eval or dynamic code. */
export function evaluateCondition(condition: Condition, scope: Readonly<Record<string, unknown>>): boolean {
  if ('all' in condition) {
    if (!Array.isArray(condition.all) || condition.all.length === 0) {
      throw new AutomationError('invalid_definition', '`all` needs at least one condition')
    }
    return condition.all.every((item) => evaluateCondition(item, scope))
  }
  if ('any' in condition) {
    if (!Array.isArray(condition.any) || condition.any.length === 0) {
      throw new AutomationError('invalid_definition', '`any` needs at least one condition')
    }
    return condition.any.some((item) => evaluateCondition(item, scope))
  }
  if ('not' in condition) return !evaluateCondition(condition.not, scope)
  return compare(condition.op, resolveValue(condition.left, scope), condition.right, scope)
}

const COMPARE_OPS: readonly CompareOp[] = [
  'eq',
  'ne',
  'gt',
  'gte',
  'lt',
  'lte',
  'contains',
  'starts_with',
  'ends_with',
  'matches',
  'exists',
]

/** Validate a condition tree up front so a bad definition fails at registration. */
export function validateCondition(condition: unknown, path = 'condition'): void {
  if (!isRecord(condition)) {
    throw new AutomationError('invalid_definition', `${path} must be an object`)
  }
  if ('all' in condition || 'any' in condition) {
    const list = (condition.all ?? condition.any) as unknown
    if (!Array.isArray(list) || list.length === 0) {
      throw new AutomationError('invalid_definition', `${path}.${'all' in condition ? 'all' : 'any'} must be a non-empty array`)
    }
    list.forEach((item, index) => validateCondition(item, `${path}[${index}]`))
    return
  }
  if ('not' in condition) {
    validateCondition(condition.not, `${path}.not`)
    return
  }
  if (!COMPARE_OPS.includes(condition.op as CompareOp)) {
    throw new AutomationError('invalid_definition', `${path}.op is not a supported comparison`)
  }
  if (!('left' in condition)) {
    throw new AutomationError('invalid_definition', `${path}.left is required`)
  }
  if ('right' in condition) {
    resolveValue(condition.right, {})
  }
}
