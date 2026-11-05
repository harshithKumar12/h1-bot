import { SafetyError } from '../errors.js'
import { RISK_ORDER, type ToolCategory, type ToolProfile, type ToolRisk } from '../types.js'

const profile = (
  name: string,
  category: ToolCategory,
  risk: ToolRisk,
  options: {
    aliases?: readonly string[]
    mutatesWorkspace?: boolean
    mandatoryApproval?: boolean
    pathFields?: readonly string[]
    timeoutMs?: number
  } = {},
): ToolProfile =>
  Object.freeze({
    name,
    category,
    risk,
    aliases: options.aliases ?? [],
    mutatesWorkspace: options.mutatesWorkspace ?? (category === 'write' || category === 'delete' || category === 'shell'),
    mandatoryApproval: options.mandatoryApproval ?? false,
    pathFields: options.pathFields ?? [],
    timeoutMs: options.timeoutMs ?? 30_000,
  })

/**
 * Built-in tools the local executor understands. Anything not registered here
 * is `unknown` and denied; S8's MCP tools must register a profile before use.
 */
export const BUILTIN_TOOL_PROFILES: readonly ToolProfile[] = Object.freeze([
  profile('read_file', 'read', 'low', {
    aliases: ['readfile', 'read', 'view_file', 'viewfile', 'cat'],
    pathFields: ['path'],
    timeoutMs: 15_000,
  }),
  profile('list_dir', 'read', 'low', {
    aliases: ['listdir', 'ls', 'list', 'list_files', 'listfiles', 'glob'],
    pathFields: ['path'],
    timeoutMs: 15_000,
  }),
  profile('search_text', 'read', 'low', {
    aliases: ['searchtext', 'search', 'grep', 'find_text', 'findtext'],
    pathFields: ['path'],
    timeoutMs: 30_000,
  }),
  profile('stat_file', 'read', 'low', {
    aliases: ['stat', 'statfile', 'file_info', 'fileinfo'],
    pathFields: ['path'],
    timeoutMs: 10_000,
  }),
  profile('write_file', 'write', 'medium', {
    aliases: ['writefile', 'write', 'create_file', 'createfile', 'edit_file', 'editfile', 'edit', 'apply_patch', 'applypatch'],
    pathFields: ['path'],
    mandatoryApproval: false,
    timeoutMs: 30_000,
  }),
  profile('mkdir', 'write', 'low', {
    aliases: ['create_dir', 'createdir', 'make_dir', 'makedir'],
    pathFields: ['path'],
    mutatesWorkspace: true,
    timeoutMs: 10_000,
  }),
  profile('move_file', 'write', 'medium', {
    aliases: ['movefile', 'move', 'rename_file', 'renamefile', 'rename'],
    pathFields: ['from', 'to'],
    mutatesWorkspace: true,
    timeoutMs: 15_000,
  }),
  profile('delete_file', 'delete', 'high', {
    aliases: ['deletefile', 'delete', 'remove_file', 'removefile', 'remove', 'unlink'],
    pathFields: ['path'],
    mandatoryApproval: true,
    timeoutMs: 15_000,
  }),
  profile('shell', 'shell', 'high', {
    aliases: ['bash', 'exec', 'run_command', 'runcommand', 'terminal', 'command'],
    pathFields: ['cwd'],
    timeoutMs: 30_000,
  }),
  profile('network', 'network', 'high', {
    aliases: ['fetch', 'http', 'https', 'web', 'web_fetch', 'webfetch', 'curl', 'wget', 'api_call', 'apicall'],
    mandatoryApproval: true,
    mutatesWorkspace: false,
    timeoutMs: 60_000,
  }),
  profile('browser', 'browser', 'high', {
    aliases: ['playwright', 'puppeteer', 'web_browser', 'webbrowser'],
    mandatoryApproval: true,
    mutatesWorkspace: false,
    timeoutMs: 60_000,
  }),
  profile('computer', 'computer', 'critical', {
    aliases: ['mouse', 'keyboard', 'screen', 'desktop_control', 'desktopcontrol'],
    mandatoryApproval: true,
    mutatesWorkspace: false,
    timeoutMs: 60_000,
  }),
])

function normalizeName(name: string): string {
  return name.trim().toLowerCase()
}

const VALID_NAME = /^[a-z][a-z0-9_.:-]{0,127}$/

/**
 * Tool name -> profile. Registration can add new tools but can never lower the
 * risk or widen the category of a built-in profile (defence against a later
 * session accidentally granting more than the built-ins allow).
 */
export class ToolRegistry {
  private readonly profiles = new Map<string, ToolProfile>()
  private readonly names = new Map<string, ToolProfile>()

  constructor(extra: readonly ToolProfile[] = []) {
    for (const item of BUILTIN_TOOL_PROFILES) this.add(item)
    for (const item of extra) this.add(item)
  }

  private add(candidate: ToolProfile): void {
    const name = normalizeName(candidate.name)
    if (!VALID_NAME.test(name)) {
      throw new SafetyError('tool_unknown', 'A tool profile name is not valid.')
    }
    if (candidate.pathFields.some((field) => typeof field !== 'string' || field.length === 0)) {
      throw new SafetyError('tool_unknown', 'A tool profile has an invalid path field.')
    }
    if (candidate.timeoutMs <= 0) {
      throw new SafetyError('tool_unknown', 'A tool profile timeout must be positive.')
    }
    const existing = this.profiles.get(name)
    if (existing) {
      if (existing.category !== candidate.category) {
        throw new SafetyError('tool_unknown', `Tool "${name}" cannot change category.`)
      }
      if (RISK_ORDER[candidate.risk] < RISK_ORDER[existing.risk]) {
        throw new SafetyError('tool_unknown', `Tool "${name}" cannot lower its risk level.`)
      }
      if (existing.mandatoryApproval && !candidate.mandatoryApproval) {
        throw new SafetyError('tool_unknown', `Tool "${name}" cannot drop mandatory approval.`)
      }
    }
    this.profiles.set(name, candidate)
    this.names.set(name, candidate)
    for (const alias of candidate.aliases ?? []) {
      const key = normalizeName(alias)
      if (key.length === 0) continue
      const owner = this.names.get(key)
      if (owner && owner.name !== name) {
        throw new SafetyError('tool_unknown', `Tool alias "${alias}" is already used.`)
      }
      this.names.set(key, candidate)
    }
  }

  register(candidate: ToolProfile): void {
    this.add(candidate)
  }

  get(name: string): ToolProfile | null {
    if (typeof name !== 'string') return null
    return this.names.get(normalizeName(name)) ?? null
  }

  list(): readonly ToolProfile[] {
    return [...this.profiles.values()]
  }
}

export function createDefaultToolRegistry(extra: readonly ToolProfile[] = []): ToolRegistry {
  return new ToolRegistry(extra)
}
