import { createHmac, randomInt } from 'node:crypto'

/**
 * Pairing codes are short, human-typed secrets.
 *
 * - Alphabet excludes the confusables `I`, `L`, `O`, `U`, `0` and `1`, so a code
 *   read from a screen can be typed back without guessing.
 * - Generation uses `crypto.randomInt`, which is CSPRNG-backed and unbiased.
 * - Only `hashPairingCode` is persisted; the code itself exists in the response
 *   that created it and nowhere else (no logs, no error bodies).
 *
 * A 10-character code over this 30-character alphabet carries ~49 bits, and the
 * redeem endpoint is rate-limited per IP, so guessing is not practical.
 */
export const PAIRING_CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTVWXYZ23456789'
export const PAIRING_CODE_LENGTH = 10

export function generatePairingCode(length: number = PAIRING_CODE_LENGTH): string {
  let code = ''
  for (let index = 0; index < length; index += 1) {
    code += PAIRING_CODE_ALPHABET.charAt(randomInt(PAIRING_CODE_ALPHABET.length))
  }
  return code
}

/** Accepts the code as typed: case-insensitive, spaces and dashes ignored. */
export function normalizePairingCode(raw: string): string {
  return raw.replace(/[\s-]/g, '').toUpperCase()
}

/** Keyed hash so a leaked table row cannot be brute-forced offline. */
export function hashPairingCode(secret: string, code: string): string {
  return createHmac('sha256', secret).update(normalizePairingCode(code)).digest('hex')
}
