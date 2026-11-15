import { createHttpApi, createMockApi, type WebApi } from './client'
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

export const usingMockApi = api.kind === 'mock'

export { ApiError, FEEDBACK_CATEGORIES } from './client'
export type { FeedbackCategory, WebApi } from './client'
