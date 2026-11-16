import { FatalError } from '@h1bot/contracts'
import { createPermissionPlugin } from '../permission-plugin.js'
import { createModelRetryPlugin } from '../model-retry-plugin.js'
import { safeMessage } from '../redact.js'
import type { CoreHost, CoreHostFactoryInput, CoreSessionInput, VendorEvent } from '../types.js'

/**
 * The vendored SDK is loaded lazily by URL. Keeping the specifier in a
 * variable means TypeScript never typechecks the vendored tree, and the
 * adapter stays the only package that reaches across the seam. The SDK is the
 * documented embedding surface (`@h1bot/sdk`); nothing here forks or rewrites it.
 */
const VENDORED_SDK_URL = new URL('../../../opencode-core/packages/sdk/src/index.ts', import.meta.url).href

interface VendoredClient {
  readonly sessions: {
    readonly create: (input: Record<string, unknown>) => Promise<{ readonly id: string }>
    readonly prompt: (input: Record<string, unknown>) => Promise<unknown>
    readonly interrupt?: (input: Record<string, unknown>) => Promise<unknown>
  }
  readonly events: {
    readonly subscribe: (options?: Record<string, unknown>) => AsyncIterable<VendorEvent>
  }
  readonly close: () => Promise<void>
}

interface VendoredSdk {
  readonly H1BOT: {
    readonly create: (options: Record<string, unknown>) => Promise<VendoredClient>
  }
}

async function loadVendoredSdk(): Promise<VendoredSdk> {
  const module = (await import(/* @vite-ignore */ VENDORED_SDK_URL)) as unknown as VendoredSdk
  if (!module?.H1BOT || typeof module.H1BOT.create !== 'function') {
    throw new Error('vendored SDK does not expose H1BOT.create')
  }
  return module
}

/**
 * The production CoreHost: an embedded vendored OpenCode host, one per run.
 * The host owns its in-memory database and session; the adapter owns the run
 * lifecycle and the permission gate.
 */
export function createEmbeddedCoreHost(input: CoreHostFactoryInput): Promise<CoreHost> {
  return startEmbeddedHost(input)
}

async function startEmbeddedHost(input: CoreHostFactoryInput): Promise<CoreHost> {
  const redactText = input.redactText
  const fail = (message: string, code: string, cause: unknown): FatalError =>
    new FatalError(message, { code, details: { reason: redactText(safeMessage(cause)) } })

  let client: VendoredClient | undefined
  const controller = new AbortController()
  let sessionId: string | undefined
  let closed = false

  try {
    const sdk = await loadVendoredSdk()
    client = await sdk.H1BOT.create({
      app: { name: 'h1bot-harness', version: '0.0.0' },
      database: { path: ':memory:' },
      config: {
        directory: input.workspaceDir,
        content: JSON.stringify(input.config),
      },
      // The H1BOT gate is the authority. Core-level prompts would block with no
      // human attached to the embedded host, so core rules allow and the
      // `execute.before` plugin hook does the real enforcement.
      plugins: [createPermissionPlugin(input.gate), createModelRetryPlugin()],
    })
  } catch (error) {
    await client?.close().catch(() => undefined)
    throw fail('The local harness could not be started', 'core_unavailable', error)
  }

  const host: CoreHost = {
    start: async (session: CoreSessionInput) => {
      if (!client || closed) throw new FatalError('The local harness is not available', { code: 'core_unavailable' })
      try {
        const created = await client.sessions.create({
          title: session.title,
          location: { directory: session.workspaceDir },
          model: { providerID: session.model.provider, id: session.model.model },
          // Enforced by the permission plugin, not by the core ruleset.
          permissions: [{ action: '*', resource: '*', effect: 'allow' }],
        })
        sessionId = created.id
        await client.sessions.prompt({ sessionID: created.id, text: session.prompt })
        return { sessionId: created.id }
      } catch (error) {
        throw fail('The harness rejected the run', 'core_start_failed', error)
      }
    },

    interrupt: async () => {
      if (!client || closed || !sessionId || typeof client.sessions.interrupt !== 'function') return
      await client.sessions.interrupt({ sessionID: sessionId }).catch(() => undefined)
    },

    close: async () => {
      if (closed) return
      closed = true
      controller.abort()
      await client?.close().catch(() => undefined)
      client = undefined
    },
  }

  try {
    const events = client.events.subscribe({ signal: controller.signal })
    void (async () => {
      try {
        for await (const event of events) {
          if (controller.signal.aborted) return
          input.onEvent(event)
        }
      } catch (error) {
        if (controller.signal.aborted) return
        input.onEvent({
          type: 'session.execution.failed',
          created: Date.now(),
          data: { error: { type: 'harness.stream', message: redactText(safeMessage(error)) } },
        })
      }
    })()
  } catch (error) {
    await host.close()
    throw fail('The local harness event stream could not be opened', 'core_stream_failed', error)
  }

  return host
}
