import { SafetyError } from '../errors.js'

/** Namespace prefix inside the OS credential store. */
export const SECRET_TARGET_PREFIX = 'h1bot/secrets/'
/** Reserved account used by the macOS store to list keys (never a secret). */
export const SECRET_INDEX_ACCOUNT = '__index__'

const VALUE_PREFIX = 'h1b1.'
const KEY_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/
const MAX_KEY_LENGTH = 128
const MAX_VALUE_BYTES = 4096

export function validateSecretKey(key: string): string {
  if (typeof key !== 'string' || key.length === 0 || key.length > MAX_KEY_LENGTH) {
    throw new SafetyError('secret_invalid_key', 'A secret name must be 1 to 128 characters.')
  }
  if (!KEY_PATTERN.test(key)) {
    throw new SafetyError(
      'secret_invalid_key',
      'Secret names may only use letters, digits, dots, dashes and underscores.',
    )
  }
  if (key.includes('..')) {
    throw new SafetyError('secret_invalid_key', 'A secret name must not contain "..".')
  }
  if (key.startsWith('__') || key === SECRET_INDEX_ACCOUNT) {
    throw new SafetyError('secret_invalid_key', 'That secret name is reserved.')
  }
  return key
}

export function validateSecretValue(value: string): string {
  if (typeof value !== 'string' || value.length === 0) {
    throw new SafetyError('secret_invalid_value', 'A secret value must not be empty.')
  }
  if (value.includes('\0')) {
    throw new SafetyError('secret_invalid_value', 'A secret value must not contain a null byte.')
  }
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i)
    if (code < 0x20 || code === 0x7f) {
      throw new SafetyError('secret_invalid_value', 'A secret value must not contain control characters.')
    }
  }
  if (Buffer.byteLength(value, 'utf8') > MAX_VALUE_BYTES) {
    throw new SafetyError('secret_invalid_value', 'That secret value is too large.')
  }
  return value
}

/**
 * Encode before handing a value to a CLI or a credential blob. Only
 * `[A-Za-z0-9_-]` ever reaches a command line, so quoting and injection are
 * impossible regardless of what the user pasted.
 */
export function encodeSecretValue(value: string): string {
  return VALUE_PREFIX + Buffer.from(value, 'utf8').toString('base64url')
}

/** Decode a stored value. Values written before the prefix existed pass through. */
export function decodeSecretValue(stored: string): string {
  if (typeof stored !== 'string') {
    throw new SafetyError('secret_corrupt', 'The stored secret is not readable.')
  }
  if (!stored.startsWith(VALUE_PREFIX)) return stored
  const encoded = stored.slice(VALUE_PREFIX.length)
  if (!/^[A-Za-z0-9_-]*$/.test(encoded)) {
    throw new SafetyError('secret_corrupt', 'The stored secret is not readable.')
  }
  const buffer = Buffer.from(encoded, 'base64url')
  if (buffer.toString('base64url') !== encoded) {
    throw new SafetyError('secret_corrupt', 'The stored secret is not readable.')
  }
  return buffer.toString('utf8')
}
