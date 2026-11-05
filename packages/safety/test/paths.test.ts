import { describe, expect, test } from 'bun:test'
import path from 'node:path'
import { SafetyError } from '../src/errors.js'
import {
  isAbsolutePath,
  isWithinPath,
  normalizeWorkspaceRoot,
  relativeToWorkspace,
  resolveWorkspacePath,
} from '../src/workspace/paths.js'

const WIN_ROOT = 'C:\\Users\\nik\\h1bot\\workspace'
const POSIX_ROOT = '/home/nik/h1bot/workspace'

function code(fn: () => unknown): string {
  try {
    fn()
  } catch (error) {
    if (error instanceof SafetyError) return error.safetyCode
    throw error
  }
  throw new Error('expected the call to throw')
}

describe('workspace path resolution', () => {
  test('accepts paths inside the root', () => {
    const target = resolveWorkspacePath(WIN_ROOT, 'notes\\today.md', { platform: 'win32' })
    expect(target).toBe(`${WIN_ROOT}\\notes\\today.md`)
    expect(relativeToWorkspace(WIN_ROOT, target, 'win32')).toBe('notes/today.md')
  })

  test('accepts a nested relative path from a dossier-like cwd', () => {
    const target = resolveWorkspacePath(POSIX_ROOT, './src/../src/a.ts', { platform: 'linux' })
    expect(target).toBe('/home/nik/h1bot/workspace/src/a.ts')
  })

  test('rejects parent traversal', () => {
    expect(code(() => resolveWorkspacePath(WIN_ROOT, '..\\secrets.txt', { platform: 'win32' }))).toBe(
      'workspace_escape',
    )
    expect(code(() => resolveWorkspacePath(POSIX_ROOT, '../../etc/passwd', { platform: 'linux' }))).toBe(
      'workspace_escape',
    )
  })

  test('rejects absolute paths outside the root', () => {
    expect(code(() => resolveWorkspacePath(WIN_ROOT, 'C:\\Windows\\System32', { platform: 'win32' }))).toBe(
      'workspace_escape',
    )
    expect(code(() => resolveWorkspacePath(POSIX_ROOT, '/etc/shadow', { platform: 'linux' }))).toBe(
      'workspace_escape',
    )
  })

  test('rejects a sibling folder that shares the root prefix', () => {
    expect(code(() => resolveWorkspacePath(WIN_ROOT, '..\\workspace2\\x', { platform: 'win32' }))).toBe(
      'workspace_escape',
    )
    // `C:\...\workspace-evil` must not pass the startsWith check.
    expect(isWithinPath(WIN_ROOT, `${WIN_ROOT}-evil\\x`, 'win32')).toBe(false)
  })

  test('rejects the workspace root itself where a target is required', () => {
    expect(code(() => resolveWorkspacePath(WIN_ROOT, '.', { platform: 'win32', allowRoot: false }))).toBe(
      'workspace_root_denied',
    )
  })

  test('rejects encoded traversal and separators', () => {
    for (const candidate of ['%2e%2e/secret', 'a%2Fb', '%5c..%5cwin']) {
      expect(code(() => resolveWorkspacePath(POSIX_ROOT, candidate, { platform: 'linux' }))).toBe(
        'workspace_invalid_path',
      )
    }
  })

  test('rejects null bytes and control characters', () => {
    expect(code(() => resolveWorkspacePath(POSIX_ROOT, 'a\0b', { platform: 'linux' }))).toBe(
      'workspace_invalid_path',
    )
    expect(code(() => resolveWorkspacePath(POSIX_ROOT, 'a\u0007b', { platform: 'linux' }))).toBe(
      'workspace_invalid_path',
    )
  })

  test('rejects Windows device, UNC and drive-relative paths', () => {
    expect(code(() => resolveWorkspacePath(WIN_ROOT, '\\\\?\\C:\\Windows', { platform: 'win32' }))).toBe(
      'workspace_invalid_path',
    )
    expect(code(() => resolveWorkspacePath(WIN_ROOT, '\\\\server\\share\\x', { platform: 'win32' }))).toBe(
      'workspace_invalid_path',
    )
    expect(code(() => resolveWorkspacePath(WIN_ROOT, 'C:relative.txt', { platform: 'win32' }))).toBe(
      'workspace_invalid_path',
    )
  })

  test('rejects Windows alternate data streams and reserved names', () => {
    expect(code(() => resolveWorkspacePath(WIN_ROOT, 'notes.txt:evil', { platform: 'win32' }))).toBe(
      'workspace_invalid_path',
    )
    expect(code(() => resolveWorkspacePath(WIN_ROOT, 'CON', { platform: 'win32' }))).toBe(
      'workspace_invalid_path',
    )
    expect(code(() => resolveWorkspacePath(WIN_ROOT, 'aux.txt', { platform: 'win32' }))).toBe(
      'workspace_invalid_path',
    )
  })

  test('rejects Windows trailing dots and spaces', () => {
    expect(code(() => resolveWorkspacePath(WIN_ROOT, 'notes. ', { platform: 'win32' }))).toBe(
      'workspace_invalid_path',
    )
  })

  test('refuses a filesystem root as the workspace', () => {
    expect(code(() => normalizeWorkspaceRoot('C:\\', { platform: 'win32' }))).toBe('workspace_root_denied')
    expect(code(() => normalizeWorkspaceRoot('/', { platform: 'linux' }))).toBe('workspace_root_denied')
  })

  test('refuses a relative or UNC workspace root', () => {
    expect(code(() => normalizeWorkspaceRoot('workspace', { platform: 'win32' }))).toBe(
      'workspace_invalid_path',
    )
    expect(code(() => normalizeWorkspaceRoot('\\\\server\\share', { platform: 'win32' }))).toBe(
      'workspace_invalid_path',
    )
  })

  test('normalizes trailing separators and dot segments', () => {
    expect(normalizeWorkspaceRoot('C:\\work\\space\\\\', { platform: 'win32' })).toBe('C:\\work\\space')
    expect(normalizeWorkspaceRoot('/home/nik/./ws', { platform: 'linux' })).toBe('/home/nik/ws')
  })

  test('is case-insensitive for win32/darwin and sensitive for linux', () => {
    expect(isWithinPath('C:\\Work', 'c:\\work\\file.txt', 'win32')).toBe(true)
    expect(isWithinPath('/Home/Work', '/home/work/file', 'linux')).toBe(false)
  })

  test('relativeToWorkspace refuses paths outside', () => {
    expect(relativeToWorkspace(WIN_ROOT, 'C:\\Windows', 'win32')).toBeNull()
    expect(relativeToWorkspace(WIN_ROOT, WIN_ROOT, 'win32')).toBe('.')
  })

  test('isAbsolutePath follows the platform', () => {
    expect(isAbsolutePath('C:\\x', 'win32')).toBe(true)
    expect(isAbsolutePath('/x', 'linux')).toBe(true)
    expect(isAbsolutePath('x/y', 'linux')).toBe(false)
  })

  test('treats a path that only shares a prefix case-insensitively', () => {
    expect(isWithinPath('/a/ws', '/a/WS/x', 'darwin')).toBe(true)
    expect(isWithinPath('C:\\a\\ws', 'C:\\a\\wsx', 'win32')).toBe(false)
    expect(path.win32.sep).toBe('\\')
  })
})
