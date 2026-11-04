import type { ElectronNative } from "../preload/types"

declare global {
  interface ImportMetaEnv {
    readonly H1BOT_TEST_ONBOARDING: boolean
  }

  interface Window {
    electron: ElectronNative
    __H1BOT__?: {
      deepLinks?: string[]
    }
  }
}
