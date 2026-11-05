// AUTO-GENERATED from packages/contracts/openapi/api.yaml — do not edit by hand.
// Regenerate with `bun run generate:api`.

export interface SignupRequest {
  email: string
  password: string
}

export interface LoginRequest {
  email: string
  password: string
}

export interface AuthSession {
  accountId: string
  accessToken: string
  refreshToken: string
  expiresAt?: number
}

export interface AccountProfile {
  name: string
  email: string
}

export interface AccountProfileUpdate {
  name?: string
  email?: string
}

export type Plan = "trial" | "free" | "monthly" | "yearly"

export interface Device {
  id: string
  name: string
  platform?: "windows" | "macos" | "linux"
  createdAt: number
  lastSeenAt?: number
}

export interface PairingCode {
  code: string
  expiresAt: number
}

export interface PairRequest {
  code: string
  deviceName: string
  platform?: "windows" | "macos" | "linux"
}

export interface Entitlement {
  accountId: string
  plan: Plan
  status: "trial" | "active" | "expired" | "cancelled"
  botLimit: number
  botsUsed: number
  deviceLimit: number
  trialEndsAt?: number | null
  periodEndsAt?: number | null
  features: {
    automation: boolean
    integrations: boolean
  }
  updatedAt: number
}

export interface CheckoutRequest {
  plan: "monthly" | "yearly"
}

export interface CheckoutSession {
  url: string
  expiresAt: number
}

export interface PortalSession {
  url: string
  expiresAt: number
}

export interface BillingWebhookEvent {
  id: string
  provider: string
  type: string
  data?: Record<string, unknown>
}

export interface Downloads {
  windows?: DownloadLink
  macos?: DownloadLink
}

export interface DownloadLink {
  url?: string
  version?: string
  sha256?: string
}

export interface ApiError {
  code: string
  message: string
}

