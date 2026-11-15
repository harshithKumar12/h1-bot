import type { ApprovalEmailConfig } from '../../config.js'
import type { EmailProviderPort } from '../../ports/email-provider.js'
import { FakeEmailProvider } from './fake-provider.js'
import { HttpEmailProvider } from './http-provider.js'

export { FakeEmailProvider, HttpEmailProvider }

/**
 * Builds the configured adapter. `fake` is the default so a local run never
 * mails anyone; production sets `H1BOT_EMAIL_PROVIDER=http`.
 */
export function createEmailProvider(config: ApprovalEmailConfig): EmailProviderPort {
  switch (config.provider) {
    case 'fake':
      return new FakeEmailProvider()
    case 'http':
      return new HttpEmailProvider({
        endpoint: config.apiBaseUrl,
        apiKey: config.apiKey,
        fromAddress: config.fromAddress,
        timeoutMs: config.timeoutMs,
      })
    default:
      throw new Error(`Unknown email provider "${config.provider}". Use "fake" or "http".`)
  }
}
