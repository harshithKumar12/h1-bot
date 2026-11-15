import { createHttpApi, createMockApi, type WebApi } from './client'
import { createHttpApprovalClient, createMockApprovalClient, type ApprovalClient } from './approval'
import { getAccessToken } from './token'

declare global {
  interface ImportMetaEnv {
    readonly VITE_API_BASE_URL?: string
  }
  interface ImportMeta {
    readonly env: ImportMetaEnv
  }
}

const configuredBaseUrl = import.meta.env?.VITE_API_BASE_URL?.trim()

/**
 * Until S2's control plane is running, the site talks to the in-memory mock.
 * Set `VITE_API_BASE_URL` to switch to the real API without touching any page.
 */
export const api: WebApi = configuredBaseUrl
  ? createHttpApi({ baseUrl: configuredBaseUrl, getToken: getAccessToken })
  : createMockApi()

/**
 * The approval-link relay rides the same base URL. It is a separate client
 * because its endpoints are additive to the generated contract.
 */
export const approvals: ApprovalClient = configuredBaseUrl
  ? createHttpApprovalClient({ baseUrl: configuredBaseUrl, getToken: getAccessToken })
  : createMockApprovalClient({ getToken: getAccessToken })

export const usingMockApi = api.kind === 'mock'

export { ApiError } from './client'
export type { WebApi } from './client'
export { MOCK_APPROVAL_LINK_ID, MOCK_APPROVAL_TOKEN, resetMockApprovals } from './approval'
export type { ApprovalClient, ApprovalSummary, ApprovalStatus } from './approval'
