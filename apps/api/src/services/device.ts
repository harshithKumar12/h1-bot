import { planLimits } from '../domain/entitlement.js'
import { badRequest, conflict, notFound } from '../http/errors.js'
import type { DeviceRecord, Platform } from '../ports/store.js'
import type { TokenService } from '../security/tokens.js'
import type { AccountAuthContext } from './auth.js'
import { redeemPairingCode, type PairingDeps } from './pairing.js'

/** Device pairing, listing and revocation (A2). */
export interface DeviceDeps extends PairingDeps {
  readonly tokens: TokenService
}

export interface DeviceResponse {
  readonly id: string
  readonly name: string
  readonly platform?: Platform
  readonly createdAt: number
  readonly lastSeenAt?: number
}

/**
 * The pair response is `Device` plus the credential the app stores. The extra
 * fields are an additive contract request (see docs/CONTRACT-REQUESTS.md); the
 * device credential is the only secret this endpoint ever returns.
 */
export interface PairedDeviceResponse extends DeviceResponse {
  readonly credential: string
  readonly credentialExpiresAt: number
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
 * `POST /device/pair` — redeems a one-time code, creates the device row and
 * issues that device's own credential in one transaction.
 *
 * The caller is normally the freshly installed app and presents no session: the
 * single-use code is the proof. A signed-in browser may still call it (the old
 * flow), but then the code must belong to the same account.
 *
 * The plan/limit and same-installation checks and the insert happen inside the
 * same unit of work as the code consumption, so a conflict rolls the consumption
 * back: the user fixes the problem and retries with the same code. Parallel
 * attempts still produce exactly one device, because the code consumption is a
 * single conditional update.
 *
 * Re-pairing the same installation (a valid one-time code for the same account,
 * same computer name) replaces the old device row instead of failing with
 * `device_exists`: the fresh credential is issued against a new row and the old
 * credential stops working because its row is revoked (S10 run 2, F5). The
 * per-plan device limit still applies to a genuinely new computer, and a
 * replacement does not consume a second slot.
 */
export async function pairDevice(
  deps: DeviceDeps,
  auth: AccountAuthContext | null,
  body: unknown,
  clientIp: string | null,
): Promise<PairedDeviceResponse> {
  const input = readPairRequest(body)

  return deps.store.transaction(async (tx) => {
    const code = await redeemPairingCode(deps, tx, auth?.accountId ?? null, input.code, clientIp)
    const accountId = code.accountId

    const entitlement = await tx.getEntitlement(accountId)
    if (entitlement === null) {
      throw notFound('entitlement_not_found', 'No entitlement exists for this account.')
    }
    const limits = planLimits(entitlement.plan)

    const now = deps.now()
    const sameName = await tx.findActiveDeviceByName(accountId, input.deviceName)
    if (sameName !== null) {
      // Same installation pairing again: retire the old row first so it frees
      // its slot and its credential can no longer be used.
      await tx.revokeDevice(accountId, sameName.id, now)
    }

    const activeDevices = await tx.countActiveDevices(accountId)
    if (activeDevices >= limits.deviceLimit) {
      throw conflict(
        'device_limit_reached',
        `This account already has the maximum number of computers (${limits.deviceLimit}). Remove one, then try again.`,
      )
    }

    const device: DeviceRecord = {
      id: deps.newId(),
      accountId,
      name: input.deviceName,
      platform: input.platform,
      createdAt: now,
      lastSeenAt: now,
      revokedAt: null,
    }
    await tx.createDevice(device)

    const credential = deps.tokens.signDevice({
      accountId,
      deviceId: device.id,
      ttlSeconds: deps.config.deviceTokenTtlSeconds,
    })
    return {
      ...toResponse(device),
      credential: credential.token,
      credentialExpiresAt: credential.expiresAt,
    }
  })
}

/** `GET /device` — active devices only. */
export async function listDevices(
  deps: DeviceDeps,
  auth: AccountAuthContext,
): Promise<DeviceResponse[]> {
  const devices = await deps.store.listDevices(auth.accountId)
  return devices.map(toResponse)
}

/** `DELETE /device/{deviceId}` */
export async function revokeDevice(
  deps: DeviceDeps,
  auth: AccountAuthContext,
  deviceId: string,
): Promise<void> {
  const revoked = await deps.store.revokeDevice(auth.accountId, deviceId, deps.now())
  if (!revoked) throw notFound('device_not_found', 'That computer is not paired with this account.')
}
