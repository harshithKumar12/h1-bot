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

export interface FeedbackRequest {
  kind: "bug" | "idea" | "other"
  message: string
  email?: string
  page?: string
  appVersion?: string
  platform?: "windows" | "macos" | "linux"
}

export interface FeedbackReceipt {
  id: string
  receivedAt: number
}

export interface WaitlistRequest {
  email: string
  source?: string
  platform?: "windows" | "macos" | "linux"
}

export interface WaitlistEntry {
  id: string
  email: string
  createdAt: number
  position?: number
}

export type ApprovalLinkStatus = "pending" | "approved" | "rejected" | "expired"

export interface ApprovalLinkCreate {
  installId: string
  requestId: string
  capability: string
  title: string
  body: string
  tool?: string
  keyArgs?: Record<string, unknown>
  riskSummary?: string
  expiresAt: number
}

export interface ApprovalLink {
  id: string
  requestId: string
  installId: string
  url: string
  token: string
  status: ApprovalLinkStatus
  createdAt: number
  expiresAt: number
}

export interface ApprovalLinkSummary {
  id: string
  requestId: string
  title: string
  body: string
  tool?: string
  keyArgs?: Record<string, unknown>
  riskSummary?: string
  status: ApprovalLinkStatus
  createdAt: number
  expiresAt: number
  decidedAt?: number
}

export interface ApprovalDecisionEnvelope {
  requestId: string
  installId: string
  deviceId: string
  action: "approve" | "reject"
  decidedAt: number
  nonce: string
  expiresAt: number
  signature: string
}

export interface ApprovalLinkDecision {
  linkId: string
  requestId: string
  installId: string
  outcome: "approved" | "rejected"
  deviceId: string
  decidedAt: number
}

export interface ApiError {
  code: string
  message: string
}

