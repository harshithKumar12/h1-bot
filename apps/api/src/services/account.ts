import type { AccountProfile } from '@h1bot/contracts'
import { badRequest } from '../http/errors.js'
import {
  DuplicateEmailError,
  type AccountProfilePatch,
  type AccountRecord,
  type ApiStore,
} from '../ports/store.js'
import { normalizeEmail } from './auth.js'

/**
 * `GET /account` and `PATCH /account`.
 *
 * Sign-up receives only email and password, so the display name starts empty
 * and the account fills it in later. PATCH is a partial update: fields that are
 * omitted keep their value.
 */
export interface AccountDeps {
  readonly store: ApiStore
  readonly now: () => number
}

const MAX_NAME_LENGTH = 120

function asRecord(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw badRequest('invalid_body', 'Request body must be an object.')
  }
  return value as Record<string, unknown>
}

function toProfile(account: AccountRecord): AccountProfile {
  return { name: account.name, email: account.email }
}

function readName(value: unknown): string {
  if (typeof value !== 'string') throw badRequest('invalid_name', 'Name must be text.')
  const name = value.trim()
  if (name.length > MAX_NAME_LENGTH) {
    throw badRequest('invalid_name', `Use at most ${MAX_NAME_LENGTH} characters for the name.`)
  }
  return name
}

function readPatch(body: unknown): AccountProfilePatch {
  const input = asRecord(body)
  const patch: { name?: string; email?: string } = {}
  if (input.name !== undefined) patch.name = readName(input.name)
  if (input.email !== undefined) patch.email = normalizeEmail(input.email)
  return patch
}

export async function readProfile(deps: AccountDeps, accountId: string): Promise<AccountProfile> {
  const account = await deps.store.findAccountById(accountId)
  if (account === null) throw new Error(`Authenticated account ${accountId} is missing from the store`)
  return toProfile(account)
}

/** `PATCH /account` — updates only the fields present in the body. */
export async function updateProfile(deps: AccountDeps, accountId: string, body: unknown): Promise<AccountProfile> {
  const patch = readPatch(body)
  if (patch.name === undefined && patch.email === undefined) return readProfile(deps, accountId)

  try {
    return toProfile(await deps.store.updateAccountProfile(accountId, patch, deps.now()))
  } catch (error) {
    if (error instanceof DuplicateEmailError) {
      // The contract lists 400 (not 409) for this operation.
      throw badRequest('email_taken', 'Another account already uses this email.')
    }
    throw error
  }
}
