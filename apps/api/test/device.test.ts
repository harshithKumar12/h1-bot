import { describe, expect, test } from 'bun:test'
import type { Entitlement } from '@h1bot/contracts'
import type { DeviceResponse, PairedDeviceResponse } from '../src/services/device.js'
import {
  bodyOf,
  call,
  createHarness,
  errorCode,
  mintPairingCode,
  pairDevice,
  signup,
} from './support/harness.js'

describe('device pairing', () => {
  test('pairs, lists and revokes a computer', async () => {
    const harness = createHarness()
    const session = await signup(harness)
    const { code } = await mintPairingCode(harness, session.accessToken)

    const paired = await call(harness, 'POST', '/device/pair', {
      token: session.accessToken,
      body: { code, deviceName: 'Studio PC', platform: 'windows' },
    })
    expect(paired.status).toBe(200)
    const device = bodyOf<DeviceResponse>(paired)
    expect(device.name).toBe('Studio PC')
    expect(device.platform).toBe('windows')
    expect(device.createdAt).toBe(harness.clock.now())

    const listed = await call(harness, 'GET', '/device', { token: session.accessToken })
    expect(listed.status).toBe(200)
    expect(bodyOf<DeviceResponse[]>(listed)).toHaveLength(1)

    const revoked = await call(harness, 'DELETE', `/device/${device.id}`, { token: session.accessToken })
    expect(revoked.status).toBe(204)
    expect(bodyOf<DeviceResponse[]>(await call(harness, 'GET', '/device', { token: session.accessToken }))).toHaveLength(0)

    const again = await call(harness, 'DELETE', `/device/${device.id}`, { token: session.accessToken })
    expect(again.status).toBe(404)
    expect(errorCode(again)).toBe('device_not_found')
  })

  test('accepts the code as typed and only once', async () => {
    const harness = createHarness()
    const session = await signup(harness)
    const { code } = await mintPairingCode(harness, session.accessToken)

    // Lower case, with a dash inserted: the desktop may render it either way.
    const typed = `${code.slice(0, 5)}-${code.slice(5)}`.toLowerCase()
    expect((await pairDevice(harness, session.accessToken, typed, 'Laptop')).status).toBe(200)

    const replay = await pairDevice(harness, session.accessToken, code, 'Laptop 2')
    expect(replay.status).toBe(400)
    expect(errorCode(replay)).toBe('pairing_code_invalid')
  })

  test('requires a valid pairing code for this account', async () => {
    const harness = createHarness()
    const owner = await signup(harness)
    const other = await signup(harness)

    const missing = await call(harness, 'POST', '/device/pair', {
      token: owner.accessToken,
      body: { deviceName: 'PC' },
    })
    expect(missing.status).toBe(400)
    expect(errorCode(missing)).toBe('pairing_code_invalid')

    const otherAccountCode = await mintPairingCode(harness, other.accessToken)
    const wrongAccount = await pairDevice(harness, owner.accessToken, otherAccountCode.code, 'PC')
    expect(wrongAccount.status).toBe(400)
    expect(errorCode(wrongAccount)).toBe('pairing_code_invalid')

    const ownCode = await mintPairingCode(harness, owner.accessToken)
    const expired = await pairDevice(harness, owner.accessToken, ownCode.code, 'PC')
    expect(expired.status).toBe(200)
  })

  test('rejects malformed pairing requests without burning a code', async () => {
    const harness = createHarness()
    const session = await signup(harness)
    const { code } = await mintPairingCode(harness, session.accessToken)

    const badPlatform = await call(harness, 'POST', '/device/pair', {
      token: session.accessToken,
      body: { code, deviceName: 'PC', platform: 'beos' },
    })
    expect(badPlatform.status).toBe(400)
    expect(errorCode(badPlatform)).toBe('invalid_platform')

    const noName = await call(harness, 'POST', '/device/pair', {
      token: session.accessToken,
      body: { code, deviceName: '   ' },
    })
    expect(noName.status).toBe(400)
    expect(errorCode(noName)).toBe('invalid_device_name')

    // A malformed body never consumed the code.
    expect((await pairDevice(harness, session.accessToken, code, 'PC')).status).toBe(200)
  })

  test('pairs an app that has no session, returning its own credential', async () => {
    const harness = createHarness()
    const session = await signup(harness)
    const { code } = await mintPairingCode(harness, session.accessToken)

    const paired = await call(harness, 'POST', '/device/pair', {
      body: { code, deviceName: 'Fresh install', platform: 'windows' },
    })
    expect(paired.status).toBe(200)
    const body = bodyOf<DeviceResponse & { credential: string; credentialExpiresAt: number }>(paired)
    expect(body.name).toBe('Fresh install')
    expect(body.credential.length).toBeGreaterThan(20)
    expect(body.credentialExpiresAt).toBeGreaterThan(harness.clock.now())

    // The device credential can read the account, devices and entitlement…
    for (const path of ['/account', '/device', '/entitlement']) {
      const read = await call(harness, 'GET', path, { token: body.credential })
      expect(read.status, path).toBe(200)
    }
    // …but never a session-only operation.
    const logout = await call(harness, 'POST', '/logout', { token: body.credential })
    expect(logout.status).toBe(401)

    // Revoking the computer invalidates the credential on the next call.
    const revoke = await call(harness, 'DELETE', `/device/${body.id}`, { token: session.accessToken })
    expect(revoke.status).toBe(204)
    const revoked = await call(harness, 'GET', '/entitlement', { token: body.credential })
    expect(revoked.status).toBe(401)
    expect(errorCode(revoked)).toBe('device_revoked')
  })

  test('a code minted for another account cannot be redeemed with a session', async () => {
    const harness = createHarness()
    const owner = await signup(harness)
    const other = await signup(harness)
    const { code } = await mintPairingCode(harness, other.accessToken)

    const wrongAccount = await pairDevice(harness, owner.accessToken, code, 'PC')
    expect(wrongAccount.status).toBe(400)
    expect(errorCode(wrongAccount)).toBe('pairing_code_invalid')

    // The rejected attempt rolled back, so the owning account can still use it.
    expect((await pairDevice(harness, other.accessToken, code, 'PC')).status).toBe(200)
  })

  test('enforces the plan device limit', async () => {
    const harness = createHarness()
    const session = await signup(harness)
    const entitlement = bodyOf<Entitlement>(
      await call(harness, 'GET', '/entitlement', { token: session.accessToken }),
    )

    for (let index = 0; index < entitlement.deviceLimit; index += 1) {
      const { code } = await mintPairingCode(harness, session.accessToken)
      const result = await pairDevice(harness, session.accessToken, code, `Computer ${index + 1}`)
      expect(result.status).toBe(200)
    }

    const { code } = await mintPairingCode(harness, session.accessToken)
    const overLimit = await pairDevice(harness, session.accessToken, code, 'One too many')
    expect(overLimit.status).toBe(409)
    expect(errorCode(overLimit)).toBe('device_limit_reached')
  })

  test('pairing the same installation again replaces the device and rotates the credential', async () => {
    const harness = createHarness()
    const session = await signup(harness)

    const first = await mintPairingCode(harness, session.accessToken)
    const firstPaired = bodyOf<PairedDeviceResponse>(
      await pairDevice(harness, session.accessToken, first.code, 'Studio PC'),
    )
    expect(typeof firstPaired.id).toBe('string')
    expect(typeof firstPaired.credential).toBe('string')

    // Same account, same computer, same name (case-insensitive): a valid
    // one-time code replaces the old record instead of returning device_exists.
    const second = await mintPairingCode(harness, session.accessToken)
    const secondPaired = bodyOf<PairedDeviceResponse>(
      await pairDevice(harness, session.accessToken, second.code, 'studio pc'),
    )
    expect(secondPaired.id).not.toBe(firstPaired.id)
    expect(secondPaired.credential).not.toBe(firstPaired.credential)

    // One device, not two.
    const listed = bodyOf<DeviceResponse[]>(
      await call(harness, 'GET', '/device', { token: session.accessToken }),
    )
    expect(listed.map((device) => device.id)).toEqual([secondPaired.id])

    // The rotated credential works and the retired one no longer does.
    expect((await call(harness, 'GET', '/entitlement', { token: secondPaired.credential })).status).toBe(200)
    expect((await call(harness, 'GET', '/entitlement', { token: firstPaired.credential })).status).toBe(401)
  })

  test('re-pairing the same installation does not need a free device slot', async () => {
    const harness = createHarness()
    const session = await signup(harness)
    const entitlement = bodyOf<Entitlement>(
      await call(harness, 'GET', '/entitlement', { token: session.accessToken }),
    )

    for (let index = 0; index < entitlement.deviceLimit; index += 1) {
      const { code } = await mintPairingCode(harness, session.accessToken)
      expect((await pairDevice(harness, session.accessToken, code, `Computer ${index + 1}`)).status).toBe(200)
    }

    // The account is full, but replacing a computer it already has is not a
    // new computer, so the per-plan limit still holds.
    const { code } = await mintPairingCode(harness, session.accessToken)
    const replaced = await pairDevice(harness, session.accessToken, code, 'computer 1')
    expect(replaced.status).toBe(200)
    expect(
      bodyOf<DeviceResponse[]>(await call(harness, 'GET', '/device', { token: session.accessToken })),
    ).toHaveLength(entitlement.deviceLimit)
  })

  test('a device-limit conflict does not burn the code', async () => {
    const harness = createHarness()
    const session = await signup(harness)
    const entitlement = bodyOf<Entitlement>(
      await call(harness, 'GET', '/entitlement', { token: session.accessToken }),
    )

    const paired: DeviceResponse[] = []
    for (let index = 0; index < entitlement.deviceLimit; index += 1) {
      const { code } = await mintPairingCode(harness, session.accessToken)
      const result = await pairDevice(harness, session.accessToken, code, `Computer ${index + 1}`)
      paired.push(bodyOf<DeviceResponse>(result))
    }

    const { code } = await mintPairingCode(harness, session.accessToken)
    const overLimit = await pairDevice(harness, session.accessToken, code, 'One too many')
    expect(overLimit.status).toBe(409)
    expect(errorCode(overLimit)).toBe('device_limit_reached')

    // Free a slot, then retry the very same code.
    expect((await call(harness, 'DELETE', `/device/${paired[0]?.id}`, { token: session.accessToken })).status).toBe(204)
    const retried = await pairDevice(harness, session.accessToken, code, 'Now it fits')
    expect(retried.status).toBe(200)
  })

  test('one account cannot list or revoke another account devices', async () => {
    const harness = createHarness()
    const owner = await signup(harness)
    const other = await signup(harness)

    const { code } = await mintPairingCode(harness, owner.accessToken)
    const device = bodyOf<DeviceResponse>(await pairDevice(harness, owner.accessToken, code, 'Private PC'))

    expect(bodyOf<DeviceResponse[]>(await call(harness, 'GET', '/device', { token: other.accessToken }))).toHaveLength(0)
    const revoke = await call(harness, 'DELETE', `/device/${device.id}`, { token: other.accessToken })
    expect(revoke.status).toBe(404)
  })
})
