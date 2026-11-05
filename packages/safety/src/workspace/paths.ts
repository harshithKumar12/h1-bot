import path from 'node:path'
import { SafetyError } from '../errors.js'
import type { PlatformName } from '../types.js'

export type PathOptions = {
  /** Host platform; defaults to the running platform. */
  readonly platform?: PlatformName | string
  /** Allow the workspace root itself (destructive operations must not). */
  readonly allowRoot?: boolean
  /** Allow a filesystem root such as `C:\` or `/` as the workspace. */
  readonly allowFilesystemRoot?: boolean
}

const MAX_PATH_LENGTH = 4096

function pathApi(platform: string): path.PlatformPath {
  return platform === 'win32' ? path.win32 : path.posix
}

export function hostPlatform(platform?: PlatformName | string): string {
  return platform ?? process.platform
}

export function isCaseInsensitivePlatform(platform?: PlatformName | string): boolean {
  const value = hostPlatform(platform)
  return value === 'win32' || value === 'darwin'
}

function stripTrailingSeparators(value: string, platform: string): string {
  const api = pathApi(platform)
  const normalized = api.normalize(value)
  const rootLength = api.parse(normalized).root.length
  let end = normalized.length
  while (end > rootLength && (normalized[end - 1] === '/' || normalized[end - 1] === '\\')) {
    end -= 1
  }
  return normalized.slice(0, end)
}

function assertBasicCandidate(candidate: string, platform: string): void {
  if (typeof candidate !== 'string') {
    throw new SafetyError('workspace_invalid_path', 'A path must be a string.')
  }
  if (candidate.length === 0) {
    throw new SafetyError('workspace_invalid_path', 'A path must not be empty.')
  }
  if (candidate.length > MAX_PATH_LENGTH) {
    throw new SafetyError('workspace_invalid_path', 'That path is too long.')
  }
  if (candidate.includes('\0')) {
    throw new SafetyError('workspace_invalid_path', 'A path must not contain a null byte.')
  }
  // Control characters can be used to truncate paths in child processes.
  for (let i = 0; i < candidate.length; i += 1) {
    const code = candidate.charCodeAt(i)
    if (code < 0x20 || code === 0x7f) {
      throw new SafetyError('workspace_invalid_path', 'A path must not contain control characters.')
    }
  }
  // Reject encoded traversal and encoded separators before anything decodes them.
  if (/%(?:2e|2f|5c)/i.test(candidate)) {
    throw new SafetyError(
      'workspace_invalid_path',
      'Percent-encoded path separators or dot segments are not allowed.',
    )
  }
  if (platform === 'win32') assertWindowsCandidate(candidate)
}

const WINDOWS_RESERVED = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/i
const WINDOWS_INVALID_CHARS = /[<>:"|?*]/

function assertWindowsCandidate(candidate: string): void {
  if (candidate.startsWith('\\\\?\\') || candidate.startsWith('\\\\.\\')) {
    throw new SafetyError('workspace_invalid_path', 'Device paths are not allowed.')
  }
  if (/^[\\/]{2}/.test(candidate)) {
    throw new SafetyError('workspace_invalid_path', 'UNC paths are not allowed.')
  }
  // Drive-relative paths (`C:foo`) resolve against a per-process directory and
  // are a classic escape trick.
  if (/^[A-Za-z]:(?![\\/])/.test(candidate)) {
    throw new SafetyError('workspace_invalid_path', 'Use a fully-qualified drive path.')
  }
  const withoutDrive = candidate.replace(/^[A-Za-z]:/, '')
  if (withoutDrive.includes(':')) {
    throw new SafetyError(
      'workspace_invalid_path',
      'Alternate data streams and extra drive colons are not allowed.',
    )
  }
  for (const segment of withoutDrive.split(/[\\/]+/)) {
    if (segment.length === 0 || segment === '.') continue
    if (segment === '..') continue
    if (WINDOWS_INVALID_CHARS.test(segment)) {
      throw new SafetyError('workspace_invalid_path', 'That path contains a character Windows forbids.')
    }
    if (segment.endsWith('.') || segment.endsWith(' ')) {
      throw new SafetyError(
        'workspace_invalid_path',
        'Windows strips trailing dots and spaces, so that path is ambiguous.',
      )
    }
    if (WINDOWS_RESERVED.test(segment)) {
      throw new SafetyError('workspace_invalid_path', 'That path uses a reserved Windows device name.')
    }
  }
}

/** Absolute compare that respects per-platform case rules. */
export function isWithinPath(
  root: string,
  target: string,
  platform?: PlatformName | string,
): boolean {
  const p = hostPlatform(platform)
  const api = pathApi(p)
  const normalizedRoot = stripTrailingSeparators(api.normalize(root), p)
  const normalizedTarget = stripTrailingSeparators(api.normalize(target), p)
  const caseInsensitive = isCaseInsensitivePlatform(p)
  const a = caseInsensitive ? normalizedRoot.toLowerCase() : normalizedRoot
  const b = caseInsensitive ? normalizedTarget.toLowerCase() : normalizedTarget
  if (a === b) return true
  return b.startsWith(a.endsWith(api.sep) ? a : a + api.sep)
}

function isFilesystemRoot(value: string, platform: string): boolean {
  if (platform === 'win32') return /^[A-Za-z]:\\?$/.test(value) || value === '\\'
  return value === '/'
}

/**
 * Validate and normalize a workspace root. Roots that are filesystem roots are
 * refused by default: a bounded workspace at `C:\` is not bounded in practice.
 */
export function normalizeWorkspaceRoot(root: string, options: PathOptions = {}): string {
  const platform = hostPlatform(options.platform)
  const api = pathApi(platform)
  assertBasicCandidate(root, platform)
  if (!api.isAbsolute(root)) {
    throw new SafetyError('workspace_invalid_path', 'The workspace folder must be an absolute path.')
  }
  if (platform === 'win32' && /^[\\/]{2}/.test(root) && !/^\\\\[?.]\\/.test(root)) {
    throw new SafetyError('workspace_invalid_path', 'Network (UNC) workspaces are not allowed.')
  }
  const normalized = stripTrailingSeparators(api.normalize(root), platform)
  if (isFilesystemRoot(normalized, platform) && options.allowFilesystemRoot !== true) {
    throw new SafetyError(
      'workspace_root_denied',
      'A filesystem root cannot be used as a bounded workspace.',
    )
  }
  return normalized
}

/**
 * Resolve a tool-supplied path against the workspace root and refuse anything
 * that lands outside. This is the lexical half of the check; the bounded
 * workspace adds real-path (symlink/junction) verification before touching disk.
 */
export function resolveWorkspacePath(
  root: string,
  candidate: string,
  options: PathOptions = {},
): string {
  const platform = hostPlatform(options.platform)
  const api = pathApi(platform)
  const workspaceRoot = normalizeWorkspaceRoot(root, options)
  assertBasicCandidate(candidate, platform)
  const resolved = stripTrailingSeparators(api.resolve(workspaceRoot, candidate), platform)
  if (!isWithinPath(workspaceRoot, resolved, platform)) {
    throw new SafetyError('workspace_escape', 'That path is outside the workspace folder.')
  }
  if (resolved === workspaceRoot && options.allowRoot === false) {
    throw new SafetyError('workspace_root_denied', 'The workspace root itself is not a valid target.')
  }
  return resolved
}

/** Workspace-relative path with forward slashes, for display and records. */
export function relativeToWorkspace(
  root: string,
  target: string,
  platform?: PlatformName | string,
): string | null {
  const p = hostPlatform(platform)
  const api = pathApi(p)
  const workspaceRoot = normalizeWorkspaceRoot(root, { platform: p })
  if (!isWithinPath(workspaceRoot, target, p)) return null
  const relative = api.relative(workspaceRoot, target)
  if (relative.length === 0) return '.'
  if (relative.startsWith('..') || api.isAbsolute(relative)) return null
  return relative.split(api.sep).join('/')
}

export function isAbsolutePath(value: string, platform?: PlatformName | string): boolean {
  return pathApi(hostPlatform(platform)).isAbsolute(value)
}
