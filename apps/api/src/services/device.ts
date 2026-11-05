import { planLimits } from '../domain/entitlement.js'
import { badRequest, conflict, notFound } from '../http/errors.js'
import type { DeviceRecord, Platform } from '../ports/store.js'
import type { AuthContext } from './auth.js'
import { redeemPairingCode, type PairingDeps } from './pairing.js'

/** Device pairing, listing and revocation (A2). */
export type DeviceDeps = PairingDeps

export interface DeviceResponse {
  readonly id: string
  readonly name: string
  readonly platform?: Platform
  readonly createdAt: number
  readonly lastSeenAt?: number
}

const PLATFORMS = new Set<Platform>(['windows', 'macos', 'linux'])
const MAX_DEVICE_NAME_LENGTH = 80

function asRecord(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw badRequest('invalid_body', 'Request body must be an object.')
  }
  return value as Record<string, unknown>
}

function toResponse(device: DeviceRecord): DeviceResponse {
  const base = { id: device.id, name: device.name, createdAt: device.createdAt }
  return {
    ...base,
    ...(device.platform === null ? {} : { platform: device.platform }),
    ...(device.lastSeenAt === null ? {} : { lastSeenAt: device.lastSeenAt }),
  }
}

function readPairRequest(body: unknown): { code: string; deviceName: string; platform: Platform | null } {
  const input = asRecord(body)
  // A missing or non-string code is treated like any other wrong code so the
  // error never reveals whether a code was recognised.
  const code = typeof input.code === 'string' ? input.code : ''
  if (typeof input.deviceName !== 'string') {
    throw badRequest('invalid_device_name', 'Give this computer a name.')
  }
  const deviceName = input.deviceName.trim()
  if (deviceName.length === 0 || deviceName.length > MAX_DEVICE_NAME_LENGTH) {
    throw badRequest('invalid_device_name', `Use a name between 1 and ${MAX_DEVICE_NAME_LENGTH} characters.`)
  }
  if (input.platform === undefined || input.platform === null) {
    return { code, deviceName, platform: null }
  }
  if (typeof input.platform !== 'string' || !PLATFORMS.has(input.platform as Platform)) {
    throw badRequest('invalid_platform', 'Platform must be windows, macos or linux.')
  }
  return { code, deviceName, platform: input.platform as Platform }
}

/**
 * `POST /device/pair` — redeems a one-time code and creates the device row in
 * one transaction.
 *
 * The plan/limit and duplicate-name checks and the insert happen inside the same
 * unit of work as the code consumption, so a conflict rolls the consumption back:
 * the user fixes the problem and retries with the same code. A malformed body is
 * rejected before redemption. Parallel attempts still produce exactly one
 * device, because `consumePairingCode` is a single conditional update.
 */
export async function pairDevice(
  deps: DeviceDeps,
  auth: AuthContext,
  body: unknown,
  clientIp: string | null,
): Promise<DeviceResponse> {
  const input = readPairRequest(body)

  return deps.store.transaction(async (tx) => {
    await redeemPairingCode(deps, tx, auth, input.code, clientIp)

    const entitlement = await tx.getEntitlement(auth.accountId)
    if (entitlement === null) {
      throw notFound('entitlement_not_found', 'No entitlement exists for this account.')
    }
    const limits = planLimits(entitlement.plan)

    const activeDevices = await tx.countActiveDevices(auth.accountId)
    if (activeDevices >= limits.deviceLimit) {
      throw conflict(
        'device_limit_reached',
        `This account already has the maximum number of computers (${limits.deviceLimit}). Remove one, then try again.`,
      )
    }

    const sameName = await tx.findActiveDeviceByName(auth.accountId, input.deviceName)
    if (sameName !== null) {
      throw conflict('device_exists', 'A computer with this name is already paired.')
    }

    const now = deps.now()
    const device: DeviceRecord = {
      id: deps.newId(),
      accountId: auth.accountId,
      name: input.deviceName,
      platform: input.platform,
      createdAt: now,
      lastSeenAt: now,
      revokedAt: null,
    }
    await tx.createDevice(device)
    return toResponse(device)
  })
}

/** `GET /device` — active devices only. */
export async function listDevices(deps: DeviceDeps, auth: AuthContext): Promise<DeviceResponse[]> {
  const devices = await deps.store.listDevices(auth.accountId)
  return devices.map(toResponse)
}

/** `DELETE /device/{deviceId}` */
export async function revokeDevice(deps: DeviceDeps, auth: AuthContext, deviceId: string): Promise<void> {
  const revoked = await deps.store.revokeDevice(auth.accountId, deviceId, deps.now())
  if (!revoked) throw notFound('device_not_found', 'That computer is not paired with this account.')
}
