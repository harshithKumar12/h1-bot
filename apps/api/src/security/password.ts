import { randomBytes, scrypt, timingSafeEqual, type ScryptOptions } from 'node:crypto'

/**
 * Password hashing with scrypt (Node built-in, no native dependency).
 * Stored format: `scrypt$<N>$<r>$<p>$<salt>$<key>`, all base64url.
 */
const PARAMS = { N: 16_384, r: 8, p: 1, keyLength: 64 } as const
const ALGORITHM = 'scrypt'

function derive(password: string, salt: Buffer, keyLength: number, options: ScryptOptions): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(password, salt, keyLength, options, (error, key) => {
      if (error) reject(error)
      else resolve(key)
    })
  })
}

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16)
  const key = await derive(password, salt, PARAMS.keyLength, { N: PARAMS.N, r: PARAMS.r, p: PARAMS.p })
  return [
    ALGORITHM,
    PARAMS.N,
    PARAMS.r,
    PARAMS.p,
    salt.toString('base64url'),
    key.toString('base64url'),
  ].join('$')
}

/** Returns false for malformed or unknown hashes instead of throwing. */
export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const parts = stored.split('$')
  if (parts.length !== 6) return false
  const [algorithm, rawN, rawR, rawP, rawSalt, rawKey] = parts
  if (algorithm !== ALGORITHM || !rawN || !rawR || !rawP || !rawSalt || !rawKey) return false

  const N = Number.parseInt(rawN, 10)
  const r = Number.parseInt(rawR, 10)
  const p = Number.parseInt(rawP, 10)
  if (!Number.isSafeInteger(N) || !Number.isSafeInteger(r) || !Number.isSafeInteger(p)) return false

  const expected = Buffer.from(rawKey, 'base64url')
  if (expected.length === 0) return false

  const actual = await derive(password, Buffer.from(rawSalt, 'base64url'), expected.length, { N, r, p })
  return actual.length === expected.length && timingSafeEqual(actual, expected)
}
