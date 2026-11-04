/** Provider + model reference. First supported path: DeepSeek V4.1 Flash, OpenAI-compatible. */
export interface ModelRef {
  readonly provider: string
  readonly model: string
  /** Optional base URL for OpenAI-compatible endpoints. */
  readonly baseUrl?: string
}
