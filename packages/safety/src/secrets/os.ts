import type { SecretsPort } from '@h1bot/contracts'
import { SafetyError } from '../errors.js'
import type { CommandRunner } from './command-runner.js'
import { MacKeychainSecrets } from './macos.js'
import { WindowsCredentialManagerSecrets } from './windows.js'

export interface OsSecretStore extends SecretsPort {
  readonly backend: string
}

export interface CreateOsSecretsOptions {
  readonly platform?: NodeJS.Platform | string
  readonly runner?: CommandRunner
  readonly timeoutMs?: number
  readonly serviceName?: string
}

export function isSecretStorePlatform(platform: NodeJS.Platform | string): boolean {
  return platform === 'win32' || platform === 'darwin'
}

/**
 * The production secret store (checklist P14). There is deliberately no
 * fallback to a file or an in-memory store: silently weakening secret storage
 * would be worse than refusing to start.
 */
export function createOsSecrets(options: CreateOsSecretsOptions = {}): OsSecretStore {
  const platform = options.platform ?? process.platform
  if (platform === 'win32') {
    return new WindowsCredentialManagerSecrets({
      ...(options.runner ? { runner: options.runner } : {}),
      ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
    })
  }
  if (platform === 'darwin') {
    return new MacKeychainSecrets({
      ...(options.runner ? { runner: options.runner } : {}),
      ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
      ...(options.serviceName ? { serviceName: options.serviceName } : {}),
    })
  }
  throw new SafetyError(
    'secret_store_unavailable',
    'This platform has no supported credential store. H1BOT stores keys in Windows Credential Manager or the macOS Keychain.',
    { platform },
  )
}
