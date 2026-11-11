/**
 * @h1bot/sandbox — per-bot isolated workspace and credential broker (HX6/HX16).
 * Owner: HX-F.
 *
 * Egress is the harness proxy only: this package exports no socket, TCP/UDP or
 * raw-network surface. Containers/VMs are a later backend behind SandboxPort.
 */
export const PACKAGE = '@h1bot/sandbox'
export const OWNER = 'HX-F'
export const ITEMS = 'HX6, HX16'

// Workspace sandbox
export {
  FileSandbox,
  HARNESS_PROXY_EGRESS,
  SandboxError,
  defaultSandboxFolderName,
  sandboxIdFor,
  type FileSandboxOptions,
  type SandboxErrorCode,
} from './file-sandbox.js'

// Credential broker
export {
  CredentialBroker,
  CredentialError,
  MAX_LEASE_TTL_MS,
  type CredentialBrokerOptions,
  type CredentialErrorCode,
  type IssuedLease,
  type LeaseRequest,
  type SecretResolver,
} from './credential-broker.js'

// Persistence
export {
  InMemoryLeaseStore,
  InMemorySandboxStore,
  SqliteLeaseStore,
  SqliteSandboxStore,
  type DbExecutor,
  type DbValue,
  type LeaseRecord,
  type LeaseStore,
  type SandboxRecord,
  type SandboxStore,
  type SnapshotRecord,
} from './sqlite-store.js'
