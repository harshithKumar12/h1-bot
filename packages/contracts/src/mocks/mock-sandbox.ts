import type {
  SandboxEgressPolicy,
  SandboxInfo,
  SandboxPort,
  SandboxSnapshot,
  SandboxSpec,
} from '../index.js'

export interface InMemorySandboxOptions {
  readonly now?: () => number
  readonly snapshotDir?: string
}

/** Contract mock (HX6): lifecycle only, no filesystem side effects. */
export class InMemorySandbox implements SandboxPort {
  private readonly now: () => number
  private readonly snapshotDir: string
  private readonly sandboxes = new Map<string, SandboxInfo>()
  private readonly snapshots = new Map<string, SandboxSnapshot>()
  private sequence = 0

  constructor(options: InMemorySandboxOptions = {}) {
    this.now = options.now ?? Date.now
    this.snapshotDir = options.snapshotDir ?? '/mock/snapshots'
  }

  async create(spec: SandboxSpec): Promise<SandboxInfo> {
    const id = `sbx_${(this.sequence += 1)}`
    const egress: SandboxEgressPolicy = spec.egress ?? { allowedHosts: [], mode: 'harness-proxy' }
    const info: SandboxInfo = Object.freeze({
      id,
      botId: spec.botId,
      workspaceDir: `${spec.rootDir}/${spec.name ?? spec.botId}`,
      state: 'ready',
      createdAt: this.now(),
      egress,
    })
    this.sandboxes.set(id, info)
    return info
  }

  async use(sandboxId: string): Promise<SandboxInfo> {
    const info = this.sandboxes.get(sandboxId)
    if (!info) throw new Error('sandbox_not_found')
    return { ...info, state: 'ready' }
  }

  async get(sandboxId: string): Promise<SandboxInfo | null> {
    return this.sandboxes.get(sandboxId) ?? null
  }

  async list(botId?: string): Promise<readonly SandboxInfo[]> {
    return [...this.sandboxes.values()].filter(
      (info) => botId === undefined || info.botId === botId,
    )
  }

  async snapshot(sandboxId: string, label?: string): Promise<SandboxSnapshot> {
    const info = await this.use(sandboxId)
    const id = `snp_${(this.sequence += 1)}`
    const snapshot: SandboxSnapshot = Object.freeze({
      id,
      sandboxId: info.id,
      dir: `${this.snapshotDir}/${label ?? id}`,
      createdAt: this.now(),
      files: 0,
      bytes: 0,
    })
    this.snapshots.set(id, snapshot)
    this.sandboxes.set(sandboxId, { ...info, state: 'snapshotted' })
    return snapshot
  }

  async persist(sandboxId: string): Promise<SandboxInfo> {
    return this.use(sandboxId)
  }

  async destroy(sandboxId: string): Promise<void> {
    const info = this.sandboxes.get(sandboxId)
    if (info) this.sandboxes.set(sandboxId, { ...info, state: 'destroyed' })
  }
}

