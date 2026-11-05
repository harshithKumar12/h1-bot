import { AutomationError } from './errors.js'
import { requireFlag, type AutomationFlags } from './flags.js'
import type { AutomationGate } from './gate.js'
import type {
  CloudRunRequest,
  CloudRunResult,
  CloudRunnerProvider,
  CloudVmInstance,
} from './types.js'

/**
 * M3: run bots online through an affiliated VM provider.
 *
 * The package ships the provider interface, the consent gate and the lifecycle
 * rules; a real provider adapter belongs to the release/infrastructure session.
 * Nothing here can start a machine unless the `cloudVm` flag is on, the account
 * is entitled, the user consented, and the provider is registered.
 */
export class CloudVmRunner {
  private readonly providers = new Map<string, CloudRunnerProvider>()
  /** account → provider → instance ids */
  private readonly active = new Map<string, Map<string, Set<string>>>()
  private readonly flags: AutomationFlags
  private readonly gate: AutomationGate
  private readonly maxInstancesPerAccount: number

  constructor(options: {
    readonly flags: AutomationFlags
    readonly gate: AutomationGate
    readonly maxInstancesPerAccount?: number
  }) {
    this.flags = options.flags
    this.gate = options.gate
    const max = options.maxInstancesPerAccount ?? 1
    if (!Number.isInteger(max) || max < 1 || max > 10) {
      throw new AutomationError('invalid_definition', 'maxInstancesPerAccount must be between 1 and 10')
    }
    this.maxInstancesPerAccount = max
  }

  register(provider: CloudRunnerProvider): void {
    if (this.providers.has(provider.id)) {
      throw new AutomationError('already_exists', `Cloud provider ${provider.id} is already registered`)
    }
    if (provider.id.trim() === '') throw new AutomationError('invalid_definition', 'Cloud provider id is required')
    this.providers.set(provider.id, provider)
  }

  listProviders(): string[] {
    return [...this.providers.keys()]
  }

  async get(providerId: string, instanceId: string): Promise<CloudVmInstance | null> {
    return this.requireProvider(providerId).get(instanceId)
  }

  async run(request: CloudRunRequest): Promise<CloudRunResult> {
    requireFlag(this.flags, 'cloudVm')
    if (request.consent !== true) {
      throw new AutomationError(
        'cloud_consent_required',
        'Running on a cloud VM requires explicit user consent',
      )
    }
    await this.gate.requireRun(request.accountId)
    const provider = this.requireProvider(request.providerId)
    if (this.countActive(request.accountId) >= this.maxInstancesPerAccount) {
      throw new AutomationError('cloud_capacity_exceeded', 'The account already has the maximum number of cloud VMs')
    }

    const instance = await provider.provision(request.spec)
    this.track(request.accountId, request.providerId, instance.id)
    try {
      const result = await provider.execute(instance.id, request.task)
      return { instance, result }
    } finally {
      if (request.destroyAfter !== false) {
        await provider.destroy(instance.id)
        this.untrack(request.accountId, request.providerId, instance.id)
      }
    }
  }

  async stop(providerId: string, instanceId: string): Promise<void> {
    requireFlag(this.flags, 'cloudVm')
    const provider = this.requireProvider(providerId)
    await provider.stop(instanceId)
    for (const [accountId, providers] of this.active) {
      providers.get(providerId)?.delete(instanceId)
      if (this.countActive(accountId) === 0) this.active.delete(accountId)
    }
  }

  async destroy(providerId: string, instanceId: string): Promise<void> {
    requireFlag(this.flags, 'cloudVm')
    const provider = this.requireProvider(providerId)
    await provider.destroy(instanceId)
    for (const [accountId, providers] of this.active) {
      providers.get(providerId)?.delete(instanceId)
      if (this.countActive(accountId) === 0) this.active.delete(accountId)
    }
  }

  async stopAll(accountId: string): Promise<number> {
    requireFlag(this.flags, 'cloudVm')
    const providers = this.active.get(accountId)
    if (!providers) return 0
    let stopped = 0
    for (const [providerId, instances] of providers) {
      const provider = this.providers.get(providerId)
      if (!provider) continue
      for (const instanceId of instances) {
        await provider.stop(instanceId)
        instances.delete(instanceId)
        stopped += 1
      }
    }
    this.active.delete(accountId)
    return stopped
  }

  activeCount(accountId: string): number {
    return this.countActive(accountId)
  }

  private countActive(accountId: string): number {
    const providers = this.active.get(accountId)
    if (!providers) return 0
    let total = 0
    for (const instances of providers.values()) total += instances.size
    return total
  }

  private track(accountId: string, providerId: string, instanceId: string): void {
    let providers = this.active.get(accountId)
    if (!providers) {
      providers = new Map<string, Set<string>>()
      this.active.set(accountId, providers)
    }
    let instances = providers.get(providerId)
    if (!instances) {
      instances = new Set<string>()
      providers.set(providerId, instances)
    }
    instances.add(instanceId)
  }

  private untrack(accountId: string, providerId: string, instanceId: string): void {
    const providers = this.active.get(accountId)
    providers?.get(providerId)?.delete(instanceId)
    if (this.countActive(accountId) === 0) this.active.delete(accountId)
  }

  private requireProvider(providerId: string): CloudRunnerProvider {
    const provider = this.providers.get(providerId)
    if (!provider) {
      throw new AutomationError('cloud_provider_unknown', `Unknown cloud provider: ${providerId}`)
    }
    return provider
  }
}
