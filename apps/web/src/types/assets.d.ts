/** Vite handles these at build time; declare them so `tsc` accepts the imports. */

declare module '*.css'

declare module '*.png' {
  const url: string
  export default url
}

declare module '*.svg' {
  const url: string
  export default url
}

interface NavigatorUAData {
  readonly platform?: string
  readonly architecture?: string
  readonly brands?: ReadonlyArray<{ brand: string; version: string }>
}

interface Navigator {
  readonly userAgentData?: NavigatorUAData
}
