import { planLimits } from '../domain/entitlement.js'
import { badRequest, conflict, notFound } from '../http/errors.js'
import type { TokenService } from '../security/tokens.js'
import type { ApiStore, DeviceRecord, Platform } from '../ports/store.js'
import type { AuthContext } from './auth.js'

/** Device pairing, listing and revocation (A2). */
export interface DeviceDeps {
  readonly store: ApiStore
  readonly tokens: TokenService
  readonly now: () => number
  readonly newId: () => string
}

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
  if (typeof input.code !== 'string' || input.code.trim() === '') {
    throw badRequest('pairing_code_invalid', 'This pairing code is missing. Start pairing again.')
  }
  if (typeof input.deviceName !== 'string') {
    throw badRequest('invalid_device_name', 'Give this computer a name.')
  }
  const deviceName = input.deviceName.trim()
  if (deviceName.length === 0 || deviceName.length > MAX_DEVICE_NAME_LENGTH) {
    throw badRequest('invalid_device_name', `Use a name between 1 and ${MAX_DEVICE_NAME_LENGTH} characters.`)
  }
  if (input.platform === undefined || input.platform === null) {
    return { code: input.code, deviceName, platform: null }
  }
  if (typeof input.platform !== 'string' || !PLATFORMS.has(input.platform as Platform)) {
    throw badRequest('invalid_platform', 'Platform must be windows, macos or linux.')
  }
  return { code: input.code, deviceName, platform: input.platform as Platform }
}

/** `POST /device/pair` — authorization-code exchange, then a device row. */
export async function pairDevice(deps: DeviceDeps, auth: AuthContext, body: unknown): Promise<DeviceResponse> {
  const input = readPairRequest(body)

  const payload = deps.tokens.verifyPairingCode(input.code)
  if (payload === null || payload.sub !== auth.accountId) {
    throw badRequest('pairing_code_invalid', 'This pairing code is not valid. Start pairing again.')
  }

  const entitlement = await deps.store.getEntitlement(auth.accountId)
  if (entitlement === null) {
    throw notFound('entitlement_not_found', 'No entitlement exists for this account.')
  }
  const limits = planLimits(entitlement.plan)

  const activeDevices = await deps.store.countActiveDevices(auth.accountId)
  if (activeDevices >= limits.deviceLimit) {
    throw conflict(
      'device_limit_reached',
      `This account already has the maximum number of computers (${limits.deviceLimit}). Remove one, then try again.`,
    )
  }

  const sameName = await deps.store.findActiveDeviceByName(auth.accountId, input.deviceName)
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
  await deps.store.createDevice(device)
  return toResponse(device)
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
