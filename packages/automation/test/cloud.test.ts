import { describe, expect, test } from 'bun:test'
import { InMemoryEntitlement } from '@h1bot/contracts'
import { CloudVmRunner } from '../src/cloud.js'
import { resolveFlags } from '../src/flags.js'
import { AutomationGate } from '../src/gate.js'
import type {
  CloudRunnerProvider,
  CloudRunRequest,
  CloudTaskRequest,
  CloudVmInstance,
  CloudVmSpec,
} from '../src/types.js'
import { ACCOUNT, NOW, makeEntitlement } from './helpers.js'

function gate(entitled = true): AutomationGate {
  const entitlement = new InMemoryEntitlement()
  if (entitled) entitlement.seed(makeEntitlement())
  return new AutomationGate(entitlement, () => NOW)
}

interface FakeProvider {
  provider: CloudRunnerProvider
  calls: { provision: number; execute: number; stop: number; destroy: number; get: number }
  instances: Map<string, CloudVmInstance>
}

function fakeProvider(id = 'fake'): FakeProvider {
  const calls = { provision: 0, execute: 0, stop: 0, destroy: 0, get: 0 }
  const instances = new Map<string, CloudVmInstance>()
  const provider: CloudRunnerProvider = {
    id,
    name: 'Fake provider',
    async provision(spec: CloudVmSpec) {
      calls.provision += 1
      const instance: CloudVmInstance = {
        id: `vm_${calls.provision}`,
        providerId: id,
        state: 'running',
        createdAt: NOW,
        ...(spec.region === undefined ? {} : { endpoint: `https://${spec.region}.vm.example.com` }),
      }
      instances.set(instance.id, instance)
      return instance
    },
    async get(instanceId: string) {
      calls.get += 1
      return instances.get(instanceId) ?? null
    },
    async execute(instanceId: string, _request: CloudTaskRequest) {
      calls.execute += 1
      return { taskId: `cloud_${instanceId}`, state: 'done' as const, output: 'ok' }
    },
    async stop(instanceId: string) {
      calls.stop += 1
      const instance = instances.get(instanceId)
      if (instance) instances.set(instanceId, { ...instance, state: 'stopped' })
    },
    async destroy(instanceId: string) {
      calls.destroy += 1
      instances.delete(instanceId)
    },
  }
  return { provider, calls, instances }
}

function request(overrides: Partial<CloudRunRequest> = {}): CloudRunRequest {
  return {
    accountId: ACCOUNT,
    providerId: 'fake',
    consent: true,
    spec: { region: 'eu' },
    task: {
      goal: 'Run the task',
      workspaceDir: 'D:/workspace',
      permissionLevel: 'workspace_write',
      model: { provider: 'test', model: 'test-model' },
    },
    ...overrides,
  }
}

function runner(options: { flags?: ReturnType<typeof resolveFlags>; gate?: AutomationGate; max?: number } = {}) {
  return new CloudVmRunner({
    flags: options.flags ?? resolveFlags({ cloudVm: true }),
    gate: options.gate ?? gate(),
    ...(options.max === undefined ? {} : { maxInstancesPerAccount: options.max }),
  })
}

describe('CloudVmRunner (M3)', () => {
  test('is disabled unless the feature flag is on', async () => {
    const vm = runner({ flags: resolveFlags() })
    const fake = fakeProvider()
    vm.register(fake.provider)
    await expect(vm.run(request())).rejects.toMatchObject({ code: 'feature_disabled' })
    await expect(vm.stop('fake', 'vm_1')).rejects.toMatchObject({ code: 'feature_disabled' })
    await expect(vm.destroy('fake', 'vm_1')).rejects.toMatchObject({ code: 'feature_disabled' })
    await expect(vm.stopAll(ACCOUNT)).rejects.toMatchObject({ code: 'feature_disabled' })
  })

  test('requires explicit consent and a paid entitlement', async () => {
    const vm = runner()
    vm.register(fakeProvider().provider)
    await expect(vm.run(request({ consent: false }))).rejects.toMatchObject({ code: 'cloud_consent_required' })

    const unentitled = runner({ gate: gate(false) })
    unentitled.register(fakeProvider().provider)
    await expect(unentitled.run(request())).rejects.toMatchObject({ code: 'entitlement_missing' })
  })

  test('fails closed for an unknown provider', async () => {
    await expect(runner().run(request())).rejects.toMatchObject({ code: 'cloud_provider_unknown' })
  })

  test('provisions, executes and destroys by default', async () => {
    const vm = runner()
    const fake = fakeProvider()
    vm.register(fake.provider)

    const result = await vm.run(request())
    expect(result.instance).toMatchObject({ id: 'vm_1', endpoint: 'https://eu.vm.example.com' })
    expect(result.result).toEqual({ taskId: 'cloud_vm_1', state: 'done', output: 'ok' })
    expect(fake.calls).toMatchObject({ provision: 1, execute: 1, destroy: 1 })
    expect(vm.activeCount(ACCOUNT)).toBe(0)
  })

  test('keeps an instance alive when destroyAfter is false and enforces capacity', async () => {
    const vm = runner({ max: 1 })
    const fake = fakeProvider()
    vm.register(fake.provider)

    await vm.run(request({ destroyAfter: false }))
    expect(vm.activeCount(ACCOUNT)).toBe(1)
    expect(fake.calls.destroy).toBe(0)

    await expect(vm.run(request({ destroyAfter: false }))).rejects.toMatchObject({
      code: 'cloud_capacity_exceeded',
    })

    expect(await vm.stop('fake', 'vm_1')).toBeUndefined()
    expect(vm.activeCount(ACCOUNT)).toBe(0)
    expect(fake.calls.stop).toBe(1)

    await expect(vm.run(request({ destroyAfter: false }))).resolves.toBeDefined()
    expect(vm.activeCount(ACCOUNT)).toBe(1)
  })

  test('destroys an instance explicitly and stops every instance for an account', async () => {
    const vm = runner({ max: 2 })
    const fake = fakeProvider()
    vm.register(fake.provider)

    await vm.run(request({ destroyAfter: false }))
    await vm.destroy('fake', 'vm_1')
    expect(fake.calls.destroy).toBe(1)
    expect(vm.activeCount(ACCOUNT)).toBe(0)

    await vm.run(request({ destroyAfter: false }))
    await vm.run(request({ destroyAfter: false }))
    expect(vm.activeCount(ACCOUNT)).toBe(2)
    expect(await vm.stopAll(ACCOUNT)).toBe(2)
    expect(fake.calls.stop).toBe(2)
    expect(vm.activeCount(ACCOUNT)).toBe(0)
    expect(await vm.stopAll(ACCOUNT)).toBe(0)
  })

  test('cleans up when the provider execution fails', async () => {
    const vm = runner()
    const fake = fakeProvider()
    const failing: CloudRunnerProvider = {
      ...fake.provider,
      async execute() {
        throw new Error('provider exploded')
      },
    }
    vm.register(failing)
    await expect(vm.run(request())).rejects.toThrow(/provider exploded/)
    expect(fake.calls.destroy).toBe(1)
    expect(vm.activeCount(ACCOUNT)).toBe(0)
  })

  test('delegates get and lists providers', async () => {
    const vm = runner()
    const fake = fakeProvider()
    vm.register(fake.provider)
    await vm.run(request({ destroyAfter: false }))
    expect(await vm.get('fake', 'vm_1')).toMatchObject({ id: 'vm_1' })
    expect(await vm.get('fake', 'nope')).toBeNull()
    expect(vm.listProviders()).toEqual(['fake'])
    await expect(vm.get('missing', 'vm_1')).rejects.toMatchObject({ code: 'cloud_provider_unknown' })
  })

  test('validates registration and configuration', () => {
    const vm = runner({ max: 2 })
    vm.register(fakeProvider().provider)
    expect(() => vm.register(fakeProvider().provider)).toThrow(/already registered/)
    expect(() => new CloudVmRunner({ flags: resolveFlags({ cloudVm: true }), gate: gate(), maxInstancesPerAccount: 0 })).toThrow(
      /maxInstancesPerAccount/,
    )
    expect(() => new CloudVmRunner({ flags: resolveFlags({ cloudVm: true }), gate: gate(), maxInstancesPerAccount: 11 })).toThrow(
      /maxInstancesPerAccount/,
    )
  })
})
