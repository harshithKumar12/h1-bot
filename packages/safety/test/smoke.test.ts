import { describe, expect, test } from 'bun:test'
import * as safety from '../src/index.js'
import { PACKAGE, describe as describePkg } from '../src/index.js'

describe('@h1bot/safety public surface', () => {
  test('exposes its package name', () => {
    expect(PACKAGE).toBe('@h1bot/safety')
    expect(describePkg()).toContain('@h1bot/safety')
  })

  test('exports every documented area', () => {
    const expected = [
      // permissions
      'PermissionEngine',
      'PermissionPolicy',
      'ApprovalGate',
      'InMemoryApprovalStore',
      'ToolRegistry',
      'LEVEL_CAPABILITIES',
      'levelRule',
      'assessShellCommand',
      'readShellArgv',
      'tokenizeCommandString',
      // workspace
      'BoundedWorkspace',
      'WorkspaceJournal',
      'InMemorySnapshotStore',
      'resolveWorkspacePath',
      'normalizeWorkspaceRoot',
      'isWithinPath',
      // execution
      'SafeExecutor',
      'validateToolInput',
      'runShellCommand',
      'EXECUTABLE_TOOLS',
      // redaction
      'Redactor',
      'createRedactedLogger',
      'redactEventEnvelope',
      // secrets
      'createOsSecrets',
      'InMemorySecretStore',
      'RedactingSecrets',
      'WindowsCredentialManagerSecrets',
      'MacKeychainSecrets',
      // local API
      'LocalApiGuard',
      'createLocalApiGuard',
      'createLaunchToken',
      'assertLoopbackBind',
      'guardResponseHeaders',
      'redactRequestHeaders',
      // errors
      'SafetyError',
      'ApprovalRequiredError',
      'isSafetyError',
      'safeErrorMessage',
    ]
    for (const name of expected) {
      expect(Object.hasOwn(safety, name)).toBe(true)
    }
  })

  test('the public surface is immutable by convention: nothing leaks a factory token', () => {
    const guard = safety.createLocalApiGuard({ token: safety.createLaunchToken(), port: 1234 })
    expect(String(guard)).toContain('1234')
    expect(JSON.stringify(guard.toJSON())).not.toContain('h1b_')
  })

  test('the engine satisfies PermissionPort and the executor is the only entry point', async () => {
    const engine = new safety.PermissionEngine({ platform: 'linux' })
    const decision = await engine.check(
      { botId: 'b', taskId: 't', workspaceDir: '/tmp/ws', level: 'read_only' },
      { name: 'read_file', input: { path: 'a.txt' } },
    )
    expect(decision).toBe('allow')
    expect(typeof safety.SafeExecutor.prototype.execute).toBe('function')
  })

  test('every executable tool has a registry profile', () => {
    const registry = safety.createDefaultToolRegistry()
    for (const tool of safety.EXECUTABLE_TOOLS) {
      expect(registry.get(tool)).not.toBeNull()
    }
  })

  test('errors are typed and carry a stable code', () => {
    const error = new safety.SafetyError('workspace_escape', 'nope')
    expect(error).toBeInstanceOf(safety.SafetyError)
    expect(error).toBeInstanceOf(Error)
    expect(safety.isSafetyError(error)).toBe(true)
    expect(error.safetyCode).toBe('workspace_escape')
    expect(safety.safeErrorMessage(new Error('sk-live-oops'))).toBe(
      'The safety layer refused this action.',
    )
  })
})
