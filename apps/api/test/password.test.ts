import { describe, expect, test } from 'bun:test'
import { hashPassword, verifyPassword } from '../src/security/password.js'

describe('password hashing', () => {
  test('verifies the right password and rejects the wrong one', async () => {
    const hash = await hashPassword('correct horse battery')
    expect(hash.startsWith('scrypt$')).toBe(true)
    expect(await verifyPassword('correct horse battery', hash)).toBe(true)
    expect(await verifyPassword('correct horse batterY', hash)).toBe(false)
    expect(await verifyPassword('', hash)).toBe(false)
  })

  test('uses a fresh salt per hash', async () => {
    const [first, second] = await Promise.all([hashPassword('same password'), hashPassword('same password')])
    expect(first).not.toBe(second)
    expect(await verifyPassword('same password', first)).toBe(true)
    expect(await verifyPassword('same password', second)).toBe(true)
  })

  test('returns false for malformed hashes instead of throwing', async () => {
    for (const broken of ['', 'plain', 'bcrypt$1$2$3$4$5', 'scrypt$x$8$1$abc$def', 'scrypt$16384$8$1$$']) {
      expect(await verifyPassword('anything', broken)).toBe(false)
    }
  })
})
