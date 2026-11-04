import type { PaymentConfig } from '../../config.js'
import type { PaymentProviderPort } from '../../ports/payment-provider.js'
import { FakePaymentProvider } from './fake-provider.js'

/**
 * Adapter registry. Adding a real provider means adding a file in this folder
 * and one case here — no route or domain code changes.
 */
export function createPaymentProvider(config: PaymentConfig): PaymentProviderPort {
  switch (config.provider) {
    case 'fake':
      return new FakePaymentProvider({
        secret: config.webhookSecret,
        checkoutBaseUrl: config.checkoutBaseUrl,
        checkoutTtlMs: config.checkoutTtlSeconds * 1000,
      })
    default:
      throw new Error(`Unknown payment provider adapter: ${config.provider}`)
  }
}
