import { describe, expect, test } from 'bun:test'
import type { Entitlement } from '@h1bot/contracts'
import type { DeviceResponse } from '../src/services/device.js'
import { bodyOf, call, createHarness, errorCode, signup } from './support/harness.js'

describe('device pairing', () => {
  test('pairs, lists and revokes a computer', async () => {
    const harness = createHarness()
    const session = await signup(harness)

    const paired = await call(harness, 'POST', '/device/pair', {
      token: session.accessToken,
      body: { code: session.pairingCode, deviceName: 'Studio PC', platform: 'windows' },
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

    const wrongAccount = await call(harness, 'POST', '/device/pair', {
      token: owner.accessToken,
      body: { code: other.pairingCode, deviceName: 'PC' },
    })
    expect(wrongAccount.status).toBe(400)
    expect(errorCode(wrongAccount)).toBe('pairing_code_invalid')

    const expired = await call(harness, 'POST', '/device/pair', {
      token: owner.accessToken,
      body: { code: owner.pairingCode, deviceName: 'PC' },
    })
    // still inside the 10 minute window
    expect(expired.status).toBe(200)

    harness.clock.advance(601 * 1000)
    const stale = await call(harness, 'POST', '/device/pair', {
      token: owner.accessToken,
      body: { code: owner.pairingCode, deviceName: 'Another PC' },
    })
    expect(stale.status).toBe(400)
    expect(errorCode(stale)).toBe('pairing_code_invalid')
  })

  test('rejects unauthenticated and malformed pairing requests', async () => {
    const harness = createHarness()
    const session = await signup(harness)

    const noToken = await call(harness, 'POST', '/device/pair', {
      body: { code: session.pairingCode, deviceName: 'PC' },
    })
    expect(noToken.status).toBe(401)

    const badPlatform = await call(harness, 'POST', '/device/pair', {
      token: session.accessToken,
      body: { code: session.pairingCode, deviceName: 'PC', platform: 'beos' },
    })
    expect(badPlatform.status).toBe(400)
    expect(errorCode(badPlatform)).toBe('invalid_platform')

    const noName = await call(harness, 'POST', '/device/pair', {
      token: session.accessToken,
      body: { code: session.pairingCode, deviceName: '   ' },
    })
    expect(noName.status).toBe(400)
    expect(errorCode(noName)).toBe('invalid_device_name')
  })

  test('enforces the plan device limit and duplicate names', async () => {
    const harness = createHarness()
    const session = await signup(harness)
    const entitlement = bodyOf<Entitlement>(
      await call(harness, 'GET', '/entitlement', { token: session.accessToken }),
    )

    for (let index = 0; index < entitlement.deviceLimit; index += 1) {
      const result = await call(harness, 'POST', '/device/pair', {
        token: session.accessToken,
        body: { code: session.pairingCode, deviceName: `Computer ${index + 1}` },
      })
      expect(result.status).toBe(200)
    }

    const overLimit = await call(harness, 'POST', '/device/pair', {
      token: session.accessToken,
      body: { code: session.pairingCode, deviceName: 'One too many' },
    })
    expect(overLimit.status).toBe(409)
    expect(errorCode(overLimit)).toBe('device_limit_reached')
  })

  test('duplicate names are a conflict, case-insensitively', async () => {
    const harness = createHarness()
    const session = await signup(harness)

    await call(harness, 'POST', '/device/pair', {
      token: session.accessToken,
      body: { code: session.pairingCode, deviceName: 'Office' },
    })
    const duplicate = await call(harness, 'POST', '/device/pair', {
      token: session.accessToken,
      body: { code: session.pairingCode, deviceName: 'office' },
    })
    expect(duplicate.status).toBe(409)
    expect(errorCode(duplicate)).toBe('device_exists')
  })

  test('one account cannot list or revoke another account devices', async () => {
    const harness = createHarness()
    const owner = await signup(harness)
    const other = await signup(harness)

    const device = bodyOf<DeviceResponse>(
      await call(harness, 'POST', '/device/pair', {
        token: owner.accessToken,
        body: { code: owner.pairingCode, deviceName: 'Private PC' },
      }),
    )

    expect(bodyOf<DeviceResponse[]>(await call(harness, 'GET', '/device', { token: other.accessToken }))).toHaveLength(0)
    const revoke = await call(harness, 'DELETE', `/device/${device.id}`, { token: other.accessToken })
    expect(revoke.status).toBe(404)
  })
})
