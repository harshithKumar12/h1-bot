/** Structural vendored hook surface, without importing the core into the adapter. */
export interface ModelRetryPluginContext {
  readonly session: {
    readonly hook: (
      name: 'retry',
      callback: (event: { decision: { retry: boolean; delay?: number } }) => void,
    ) => Promise<{ readonly dispose: () => Promise<void> }>
  }
}

export function createModelRetryPlugin() {
  return {
    id: 'h1bot.harness.model-retries',
    setup: async (context: ModelRetryPluginContext): Promise<void> => {
      // The durable runtime owns backoff and attempt caps; core retries multiply them.
      await context.session.hook('retry', (event) => { event.decision = { retry: false } })
    },
  }
}
