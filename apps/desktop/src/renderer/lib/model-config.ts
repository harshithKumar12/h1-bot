/**
 * Renderer-local endpoint settings. The API key never lives here: it goes to
 * the system credential store through `SecretsPort`, which cannot read it back.
 * The base URL and model name are not secrets, so they stay in localStorage.
 */
export interface ModelConfig {
  readonly baseUrl: string
  readonly model: string
}

const STORAGE_KEY = 'h1bot.model.endpoint'

export const EMPTY_MODEL_CONFIG: ModelConfig = { baseUrl: '', model: '' }

export function readModelConfig(): ModelConfig {
  try {
    const raw = globalThis.localStorage?.getItem(STORAGE_KEY)
    if (raw === null || raw === undefined) return EMPTY_MODEL_CONFIG
    const parsed: unknown = JSON.parse(raw)
    if (typeof parsed !== 'object' || parsed === null) return EMPTY_MODEL_CONFIG
    const record = parsed as Record<string, unknown>
    return {
      baseUrl: typeof record.baseUrl === 'string' ? record.baseUrl : '',
      model: typeof record.model === 'string' ? record.model : '',
    }
  } catch {
    return EMPTY_MODEL_CONFIG
  }
}

export function writeModelConfig(config: ModelConfig): void {
  try {
    globalThis.localStorage?.setItem(STORAGE_KEY, JSON.stringify(config))
  } catch {
    // A blocked storage backend should not break the dialog; the key still saves.
  }
}
