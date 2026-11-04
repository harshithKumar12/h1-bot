/** What GET /account returns. */
export interface AccountProfile {
  readonly name: string
  readonly email: string
}

/** What PATCH /account accepts; omitted fields are left unchanged. */
export interface AccountProfileUpdate {
  readonly name?: string
  readonly email?: string
}

/**
 * In-memory double for GET/PATCH /account. One profile per instance, matching
 * the authenticated caller; the API maps sessions to accounts.
 */
export class InMemoryAccountProfile {
  private profile: AccountProfile

  constructor(profile: AccountProfile) {
    this.profile = { ...profile }
  }

  async get(): Promise<AccountProfile> {
    return { ...this.profile }
  }

  async update(patch: AccountProfileUpdate): Promise<AccountProfile> {
    this.profile = {
      name: patch.name ?? this.profile.name,
      email: patch.email ?? this.profile.email,
    }
    return { ...this.profile }
  }
}
