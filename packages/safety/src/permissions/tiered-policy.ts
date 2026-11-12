import { existsSync, realpathSync } from 'node:fs'
import path from 'node:path'
import type {
  AskRequest,
  PolicyContext,
  PolicyDecisionRecord,
  PolicyPlanStep,
  PolicyPort,
  PolicyVerdict,
  RiskTier,
  StandingApprovalRef,
  ToolCall,
} from '@h1bot/contracts'
import { hashToolArgs, isAutonomyLevel } from '@h1bot/contracts'
import { SafetyError } from '../errors.js'
import type { PlatformName } from '../types.js'
import { ToolRegistry, createDefaultToolRegistry } from './categories.js'
import { isPermissionLevel } from './levels.js'
import {
  AUTONOMY_LADDER,
  BLOCKED_TOOL_NAMES,
  CURL_METHOD_FLAGS,
  CURL_VALUE_FLAGS,
  CURL_WRITE_FLAGS,
  DEFAULT_PACKAGE_REGISTRIES,
  DIRECTORY_ENV_NAMES,
  ENV_VALUE_FLAGS,
  FIND_DANGEROUS_FLAGS,
  GIT_DELETE_FLAGS,
  GIT_INJECTION_FLAGS,
  GIT_READ_FLAGS,
  GIT_VALUE_FLAGS,
  HTTP_SAFE_METHODS,
  LOCAL_DEPENDENCY_MARKERS,
  NESTED_SHELL_COMMAND_FLAGS,
  NESTED_SHELL_PROGRAMS,
  NODE_READ_FLAGS,
  PACKAGE_INSTALL_SUBCOMMANDS,
  PACKAGE_MANAGERS,
  PACKAGE_READ_SUBCOMMANDS,
  PACKAGE_RUN_SUBCOMMANDS,
  PACKAGE_SAFE_SCRIPTS,
  PACKAGE_VALUE_FLAGS,
  POLICY_CODES,
  POLICY_FILE_PATHS,
  PROGRAM_RULES,
  RISK_TIER_TABLE,
  SECRET_ENV_NAMES,
  SECRET_FILE_NAMES,
  SECRET_FILE_PREFIXES,
  SECRET_PATH_SEGMENTS,
  SYSTEM_ENV_NAMES,
  SYSTEM_PATH_ROOTS,
  TAR_EXEC_FLAGS,
  TIER_RANK,
  TOOL_RULES,
  VCS_OR_URL_DEPENDENCY_MARKERS,
  WGET_METHOD_FLAGS,
  WGET_VALUE_FLAGS,
  WGET_WRITE_FLAGS,
  WRITING_PROGRAMS,
  XARGS_VALUE_FLAGS,
  type AutonomyRule,
  type ProgramRule,
  type ToolRule,
} from './risk-tiers.js'
import { assessShellCommand, readShellArgv, type ShellTier } from './shell-commands.js'
import { hostPlatform, isWithinPath, normalizeWorkspaceRoot, resolveWorkspacePath } from '../workspace/paths.js'

export interface TieredPolicyOptions {
  readonly registry?: ToolRegistry
  readonly platform?: PlatformName | string
  /** Injected clock: every decision record uses it, so tests never sleep. */
  readonly now?: () => number
  /** Injected real-path resolver so symlink behaviour is testable everywhere. */
  readonly realPath?: (target: string) => string
  /** Program search path; defaults to the process PATH. */
  readonly pathDirs?: readonly string[]
  /** Extra workspace-relative files that are tier4 to edit. */
  readonly policyFilePaths?: readonly string[]
}

/** A classification is the tier plus the story the audit trail keeps. */
interface Classification {
  readonly tier: RiskTier
  readonly category: string
  readonly reason: string
  readonly code?: string
}

interface SegmentResult {
  readonly classification: Classification
  readonly hasSecret: boolean
  readonly networkWrite: boolean
}

type ProgramResult = SegmentResult

interface RedirectTarget {
  readonly value: string
  readonly append: boolean
  readonly input: boolean
}

interface ParsedSegment {
  readonly argv: readonly string[]
  readonly redirects: readonly RedirectTarget[]
  readonly dynamic: boolean
  /** True for any `<`/`>` operator, including fd duplication such as `2>&1`. */
  readonly redirect: boolean
}

interface ParsedLine {
  readonly segments: readonly ParsedSegment[]
  readonly dynamic: boolean
}

type ParseResult =
  | { readonly ok: true; readonly line: ParsedLine }
  | { readonly ok: false; readonly reason: string }

interface EvalContext {
  readonly platform: string
  readonly root: string
  readonly realRoot: string
  readonly realRootExists: boolean
  readonly allowedHosts: readonly string[]
  readonly pathDirs: readonly string[]
  readonly policyFiles: readonly string[]
}

type ContextResult =
  | { readonly ok: true; readonly context: EvalContext }
  | { readonly ok: false; readonly code: string }

const ASSIGNMENT_RE = /^([A-Za-z_][A-Za-z0-9_]*)=([\s\S]*)$/
const ENV_REF_RE = /\$(?:\{([^}]+)\}|([A-Za-z_][A-Za-z0-9_]*))|%([A-Za-z_][A-Za-z0-9_()]*)%/g
const WINDOWS_RESERVED_EXTENSIONS = /\.(?:exe|cmd|bat|com|ps1)$/

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function platformKey(platform: string): PlatformName {
  if (platform === 'win32') return 'win32'
  if (platform === 'darwin') return 'darwin'
  return 'linux'
}

function pathApi(platform: string): path.PlatformPath {
  return platform === 'win32' ? path.win32 : path.posix
}

function makeClassification(
  tier: RiskTier,
  category: string,
  reason: string,
  code?: string,
): Classification {
  return code === undefined ? { tier, category, reason } : { tier, category, reason, code }
}

function maxClassification(left: Classification, right: Classification): Classification {
  return TIER_RANK[right.tier] > TIER_RANK[left.tier] ? right : left
}

function tierDefinition(tier: RiskTier): (typeof RISK_TIER_TABLE)[number] {
  const found = RISK_TIER_TABLE.find((item) => item.tier === tier)
  if (found) return found
  return RISK_TIER_TABLE[0] as (typeof RISK_TIER_TABLE)[number]
}

const PROGRAM_RULE_MAP = new Map<string, ProgramRule>()
for (const rule of PROGRAM_RULES) {
  PROGRAM_RULE_MAP.set(`${rule.program}\u0000${rule.subcommand ?? '*'}`, rule)
}

const KNOWN_PROGRAMS = new Set(PROGRAM_RULES.map((rule) => rule.program))

const TOOL_RULE_MAP = new Map<string, ToolRule>()
for (const rule of TOOL_RULES) TOOL_RULE_MAP.set(rule.tool, rule)

const AUTONOMY_MAP = new Map<string, AutonomyRule>()
for (const rule of AUTONOMY_LADDER) AUTONOMY_MAP.set(rule.level, rule)

function splitPathList(value: string, platform: string): string[] {
  if (value.length === 0) return []
  const separator = platform === 'win32' ? ';' : ':'
  return value
    .split(separator)
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0)
}

function legacyTier(tier: ShellTier): RiskTier {
  switch (tier) {
    case 'read':
      return 'tier0'
    case 'network':
      return 'tier2'
    case 'dangerous':
      return 'tier3'
    default:
      return 'tier2'
  }
}

function hasFlag(args: readonly string[], flags: readonly string[]): boolean {
  return args.some((arg) => {
    const separator = arg.indexOf('=')
    const name = separator > 0 ? arg.slice(0, separator) : arg
    return flags.includes(name)
  })
}

function flagValue(args: readonly string[], flags: readonly string[]): string | null {
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index] as string
    const separator = arg.indexOf('=')
    if (separator > 0 && flags.includes(arg.slice(0, separator))) return arg.slice(separator + 1)
    if (flags.includes(arg)) {
      const next = args[index + 1]
      if (next !== undefined && !next.startsWith('-')) return next
    }
  }
  return null
}

/** Positional arguments only: flags and their values are skipped. */
function positionalArgs(args: readonly string[], valueFlags: readonly string[]): string[] {
  const result: string[] = []
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index] as string
    if (arg === '--') {
      result.push(...args.slice(index + 1))
      break
    }
    if (arg.startsWith('-')) {
      const separator = arg.indexOf('=')
      const name = separator > 0 ? arg.slice(0, separator) : arg
      if (separator < 0 && valueFlags.includes(name)) index += 1
      continue
    }
    result.push(arg)
  }
  return result
}

/** First non-flag argument, skipping values of known value-taking flags. */
function findSubcommand(args: readonly string[], valueFlags: readonly string[]): string {
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index] as string
    if (arg === '--') return (args[index + 1] ?? '').toLowerCase()
    if (arg.startsWith('-')) {
      const separator = arg.indexOf('=')
      const name = separator > 0 ? arg.slice(0, separator) : arg
      if (separator < 0 && valueFlags.includes(name)) index += 1
      continue
    }
    return arg.toLowerCase()
  }
  return ''
}

interface ProgramName {
  readonly dir: string | null
  readonly name: string
}

function splitProgram(token: string): ProgramName {
  const lowered = token.toLowerCase().replace(WINDOWS_RESERVED_EXTENSIONS, '')
  const separator = Math.max(lowered.lastIndexOf('/'), lowered.lastIndexOf('\\'))
  if (separator >= 0) {
    const dir = lowered.slice(0, separator)
    return { dir: dir.length > 0 ? dir : pathApi('posix').sep, name: lowered.slice(separator + 1) }
  }
  if (/^[a-z]:/.test(lowered)) return { dir: lowered.slice(0, 2), name: lowered.slice(2) }
  return { dir: null, name: lowered }
}

function collectEnvRefs(value: string): string[] {
  const names: string[] = []
  ENV_REF_RE.lastIndex = 0
  let match = ENV_REF_RE.exec(value)
  while (match !== null) {
    const name = match[1] ?? match[2] ?? match[3]
    if (name !== undefined && name.length > 0) names.push(name.toLowerCase())
    match = ENV_REF_RE.exec(value)
  }
  return names
}

function stripFlagValue(token: string): string {
  if (!token.startsWith('-')) return token
  const separator = token.indexOf('=')
  return separator > 0 ? token.slice(separator + 1) : token
}

function looksLikeUrl(value: string): boolean {
  return /^[a-z][a-z0-9+.-]*:\/\//i.test(value) || value.startsWith('//')
}

function looksLikePath(value: string, platform: string): boolean {
  if (value.length === 0) return false
  if (value.startsWith('-')) return false
  if (/^[A-Za-z]:/.test(value)) return true
  if (value.startsWith('\\\\') || value.startsWith('//')) return true
  if (value.startsWith('~') || value.startsWith('.')) return true
  if (value.includes('/') || value.includes('\\')) return true
  return pathApi(platform).isAbsolute(value)
}

function urlHost(value: string): string | null {
  try {
    return new URL(value).hostname.toLowerCase()
  } catch {
    return null
  }
}

function registryHost(value: string): string {
  return value
    .replace(/^[a-z][a-z0-9+.-]*:\/\//i, '')
    .split('/')[0]
    ?.toLowerCase() ?? ''
}

function isVcsDependency(spec: string): boolean {
  const lowered = spec.toLowerCase()
  if (VCS_OR_URL_DEPENDENCY_MARKERS.some((marker) => lowered.startsWith(marker))) return true
  // `pkg@git+https://...` hides the URL after the version separator.
  if (lowered.includes('://')) return true
  if (/(?:^|@)(?:git\+|git:|github:|gitlab:|bitbucket:|ssh:)/.test(lowered)) return true
  if (lowered.startsWith('@')) return false
  return /^[a-z0-9_.-]+\/[a-z0-9_.-]+(?:#.*)?$/.test(lowered)
}

function localDependencyPath(spec: string): string | null {
  const lowered = spec.toLowerCase()
  const marker = LOCAL_DEPENDENCY_MARKERS.find((item) => lowered.startsWith(item))
  if (marker === undefined) return null
  return spec.slice(marker.length)
}

/** A dependency that names a filesystem path instead of a registry package. */
function isLocalDependency(spec: string): boolean {
  if (localDependencyPath(spec) !== null) return true
  if (spec.startsWith('@')) return false
  if (/^[A-Za-z]:[\\/]/.test(spec)) return true
  if (spec.startsWith('/') || spec.startsWith('\\')) return true
  if (spec.startsWith('~/') || spec.startsWith('~\\')) return true
  return /^\.\.?[\\/]/.test(spec)
}

/**
 * The explicit flag each tool uses to prove install scripts are off. The
 * environment is deliberately absent: a caller can set `npm_config_*` without
 * the execution layer carrying it, so policy must not treat it as proof.
 */
const INSTALL_SCRIPTS_FLAGS: Readonly<Record<string, string>> = {
  npm: '--ignore-scripts',
  pnpm: '--ignore-scripts',
  yarn: '--ignore-scripts',
  bun: '--ignore-scripts',
  pip: '--only-binary=:all:',
  pip3: '--only-binary=:all:',
}

/** Flags that move an install to a config file, index or requirements list. */
const INSTALL_SOURCE_FLAGS: Readonly<Record<string, readonly string[]>> = {
  npm: ['--userconfig', '--globalconfig'],
  pnpm: ['--userconfig', '--globalconfig'],
  yarn: ['--userconfig', '--globalconfig'],
  bun: ['--userconfig', '--globalconfig'],
  pip: [
    '-r',
    '--requirement',
    '-e',
    '--editable',
    '-f',
    '--find-links',
    '-i',
    '--index-url',
    '--extra-index-url',
  ],
  pip3: [
    '-r',
    '--requirement',
    '-e',
    '--editable',
    '-f',
    '--find-links',
    '-i',
    '--index-url',
    '--extra-index-url',
  ],
}

/**
 * True only when the flag is present and the last token that can change it
 * still disables scripts. `--ignore-scripts=false`, `--no-ignore-scripts` and a
 * repeated flag with another value turn it back off. Tokens after `--` are
 * package names, so they cannot enable or negate anything.
 */
function installScriptsDisabled(args: readonly string[], tool: string): boolean {
  const flag = INSTALL_SCRIPTS_FLAGS[tool]
  if (flag === undefined) return false
  let disabled = false
  for (const arg of args) {
    if (arg === '--') break
    if (flag === '--ignore-scripts') {
      if (arg === '--ignore-scripts' || arg === '--ignore-scripts=true') disabled = true
      else if (arg === '--no-ignore-scripts' || arg.startsWith('--ignore-scripts=')) disabled = false
    } else if (flag === '--only-binary=:all:') {
      if (arg === '--only-binary=:all:') disabled = true
      else if (arg === '--no-binary' || arg.startsWith('--no-binary=')) disabled = false
      else if (arg === '--only-binary' || arg.startsWith('--only-binary=')) disabled = false
    }
  }
  return disabled
}

/** True when an install flag points at a config file, index or requirements list. */
function installUsesHiddenSource(args: readonly string[], tool: string): boolean {
  const flags = INSTALL_SOURCE_FLAGS[tool] ?? []
  return args.some((arg) => {
    const separator = arg.indexOf('=')
    const flag = separator > 0 ? arg.slice(0, separator) : arg
    if (flags.includes(flag)) return true
    // pip also accepts the value glued to the short flag (`-rrequirements.txt`).
    return (tool === 'pip' || tool === 'pip3') && /^-[refi].+/.test(arg)
  })
}

/** Characters a backslash quotes in an unquoted shell word. */
const ESCAPE_CHARS = ' \t"\'`$(){}[]<>&|;*?!#\\'

function parseCommandLine(line: string): ParseResult {
  const segments: ParsedSegment[] = []
  let argv: string[] = []
  let redirects: RedirectTarget[] = []
  let dynamicSegment = false
  let segmentRedirect = false
  let lineDynamic = false
  let pendingRedirect: { append: boolean; input: boolean } | null = null
  let token = ''
  let started = false

  const flushToken = (): void => {
    if (pendingRedirect !== null) {
      if (started) {
        redirects = [
          ...redirects,
          { value: token, append: pendingRedirect.append, input: pendingRedirect.input },
        ]
      }
      pendingRedirect = null
    } else if (started) {
      argv = [...argv, token]
    }
    token = ''
    started = false
  }

  const endSegment = (): void => {
    flushToken()
    if (dynamicSegment) lineDynamic = true
    if (argv.length > 0 || redirects.length > 0) {
      segments.push({ argv, redirects, dynamic: dynamicSegment, redirect: segmentRedirect })
    }
    argv = []
    redirects = []
    dynamicSegment = false
    segmentRedirect = false
  }

  let quote: '"' | "'" | null = null
  let index = 0
  while (index < line.length) {
    const char = line.charAt(index)
    if (quote !== null) {
      if (char === quote) {
        quote = null
        index += 1
        continue
      }
      if (char === '\\' && quote === '"') {
        const next = line.charAt(index + 1)
        if (next !== '' && '"\\$`'.includes(next)) {
          token += next
          started = true
          index += 2
          continue
        }
      }
      if (quote === '"' && (char === '`' || (char === '$' && line.charAt(index + 1) === '('))) {
        dynamicSegment = true
      }
      token += char
      started = true
      index += 1
      continue
    }
    if (char === '"' || char === "'") {
      quote = char
      started = true
      index += 1
      continue
    }
    if (char === '\\') {
      const next = line.charAt(index + 1)
      if (next !== '' && ESCAPE_CHARS.includes(next)) {
        token += next
        started = true
        index += 2
        continue
      }
      // On Windows a backslash is a path separator, not an escape. Keep it
      // unless it quotes a character the shell would otherwise interpret.
      token += '\\'
      started = true
      index += 1
      continue
    }
    if (char === ' ' || char === '\t') {
      if (started) flushToken()
      index += 1
      continue
    }
    if (char === '`') {
      dynamicSegment = true
      index += 1
      continue
    }
    if (char === '$' && line.charAt(index + 1) === '(') {
      dynamicSegment = true
      index += 2
      continue
    }
    if (char === '&') {
      if (line.charAt(index + 1) === '&') {
        endSegment()
        index += 2
        continue
      }
      endSegment()
      index += 1
      continue
    }
    if (char === '|') {
      if (line.charAt(index + 1) === '|') {
        endSegment()
        index += 2
        continue
      }
      endSegment()
      index += 1
      continue
    }
    if (char === ';' || char === '\n' || char === '\r') {
      endSegment()
      index += 1
      continue
    }
    if (char === '>' || char === '<') {
      segmentRedirect = true
      if (started && /^[0-9]+$/.test(token)) {
        token = ''
        started = false
      } else {
        flushToken()
      }
      let cursor = index + 1
      const input = char === '<'
      let append = false
      if (input) {
        if (line.charAt(cursor) === '<') {
          dynamicSegment = true
          cursor += 1
        }
      } else {
        if (line.charAt(cursor) === '>') {
          append = true
          cursor += 1
        }
        if (line.charAt(cursor) === '&') {
          // File-descriptor duplication such as `2>&1`: no file target.
          cursor += 1
          while (cursor < line.length && /^[0-9-]$/.test(line.charAt(cursor))) cursor += 1
          pendingRedirect = null
          index = cursor
          continue
        }
        if (line.charAt(cursor) === '|') cursor += 1
      }
      pendingRedirect = { append, input }
      index = cursor
      continue
    }
    token += char
    started = true
    index += 1
  }
  if (quote !== null) return { ok: false, reason: 'shell_unterminated_quote' }
  endSegment()
  return { ok: true, line: { segments, dynamic: lineDynamic } }
}

function hasDynamicMarker(value: string): boolean {
  return value.includes('$(') || value.includes('`')
}

function parseShellInput(input: Record<string, unknown>): ParseResult {
  const result = readShellArgv(input)
  if (result.ok) {
    const dynamic = result.argv.some((token) => hasDynamicMarker(token))
    return {
      ok: true,
      line: { segments: [{ argv: result.argv, redirects: [], dynamic, redirect: false }], dynamic },
    }
  }
  if (result.code === 'shell_metacharacter_rejected' && typeof input.command === 'string') {
    return parseCommandLine(input.command)
  }
  return {
    ok: false,
    reason: result.code === 'shell_metacharacter_rejected' ? 'shell_metacharacter_rejected' : 'shell_command_invalid',
  }
}

/**
 * HX15 policy: turn a tool call into a risk tier from `risk-tiers.ts`, then let
 * the autonomy ladder, standing approvals and the tier cap decide.
 *
 * Shell calls are never compared against command-line text. The line is parsed
 * into segments (operators, quotes, escapes, redirects, fd duplications) and
 * each segment's argv is classified structurally; the worst segment wins.
 */
export class TieredPolicy implements PolicyPort {
  readonly registry: ToolRegistry
  private readonly platform: string
  private readonly now: () => number
  private readonly realPath: (target: string) => string
  private readonly defaultPathDirs: readonly string[]
  private readonly policyFiles: readonly string[]
  private readonly log: PolicyDecisionRecord[] = []

  constructor(options: TieredPolicyOptions = {}) {
    this.registry = options.registry ?? createDefaultToolRegistry()
    this.platform = hostPlatform(options.platform)
    this.now = options.now ?? (() => Date.now())
    this.realPath = options.realPath ?? ((target) => realpathSync(target))
    this.defaultPathDirs =
      options.pathDirs ?? splitPathList(process.env.PATH ?? process.env.Path ?? '', this.platform)
    this.policyFiles = (options.policyFilePaths ?? POLICY_FILE_PATHS).map((item) => item.toLowerCase())
  }

  async evaluate(call: ToolCall, ctx: PolicyContext): Promise<PolicyVerdict> {
    const verdict = this.verdictFor(call, ctx)
    this.record(call, ctx, verdict)
    return verdict
  }

  /**
   * Pre-flight bundle. It runs the same classifier but records nothing and
   * touches no standing-approval uses; the returned requests are deduped by
   * tool name + args hash so one human decision covers repeated plan steps.
   */
  async dryRun(plan: readonly PolicyPlanStep[], ctx: PolicyContext): Promise<readonly AskRequest[]> {
    const requests: AskRequest[] = []
    const seen = new Set<string>()
    for (const step of plan ?? []) {
      const calls: ToolCall[] = [...(step.calls ?? [])]
      const covered = new Set(calls.map((call) => call.name.trim().toLowerCase()))
      for (const tool of step.tools ?? []) {
        if (typeof tool !== 'string') continue
        if (covered.has(tool.trim().toLowerCase())) continue
        calls.push({ name: tool, input: {} })
      }
      for (const call of calls) {
        const verdict = this.verdictFor(call, ctx)
        if (verdict.decision !== 'ask') continue
        const key = `${verdict.request.tool}\u0000${verdict.request.argsHash}`
        if (seen.has(key)) continue
        seen.add(key)
        requests.push(verdict.request)
      }
    }
    return requests
  }

  decisions(): readonly PolicyDecisionRecord[] {
    return [...this.log]
  }

  /** Attach the human decision to every unresolved Ask for this exact action. */
  recordOutcome(
    argsHash: string,
    result: { readonly approvalId: string; readonly outcome: 'approved' | 'rejected' | 'expired' },
    tool?: string,
  ): number {
    let updated = 0
    for (let index = 0; index < this.log.length; index += 1) {
      const record = this.log[index] as PolicyDecisionRecord
      if (record.decision !== 'ask' || record.argsHash !== argsHash) continue
      if (tool !== undefined && record.tool !== tool) continue
      if (record.outcome !== undefined) continue
      this.log[index] = Object.freeze({
        ...record,
        approvalId: result.approvalId,
        outcome: result.outcome,
      })
      updated += 1
    }
    return updated
  }

  private verdictFor(call: ToolCall, ctx: PolicyContext): PolicyVerdict {
    if (!isPlainObject(call) || typeof call.name !== 'string' || call.name.trim().length === 0) {
      return {
        decision: 'block',
        tier: 'tier4',
        reason: POLICY_CODES.blockInvalidToolCall,
        code: POLICY_CODES.blockInvalidToolCall,
      }
    }
    const context = this.buildContext(ctx)
    if (!context.ok) {
      return {
        decision: 'block',
        tier: 'tier4',
        reason: context.code,
        code: context.code,
      }
    }
    const ec = context.context
    const classification = this.classifyCall(call, ec)
    const definition = tierDefinition(classification.tier)

    if (classification.tier === 'tier4') {
      return {
        decision: 'block',
        tier: 'tier4',
        reason: classification.reason,
        code: classification.code ?? POLICY_CODES.blockTier4,
      }
    }

    const argsHash = hashToolArgs(call.input)
    const approval = this.findStandingApproval(call, argsHash, classification.tier, ctx)
    if (approval !== null) {
      return {
        decision: 'allow',
        tier: classification.tier,
        reason: `${POLICY_CODES.allowStandingApproval}:${approval.id}`,
        autoApproved: true,
      }
    }

    const limit = this.autoLimit(ctx.autonomy)
    if (limit !== null && TIER_RANK[classification.tier] <= TIER_RANK[limit]) {
      return {
        decision: 'allow',
        tier: classification.tier,
        reason: `${POLICY_CODES.allowAutonomy}:${ctx.autonomy}:${classification.reason}`,
        autoApproved: true,
      }
    }

    const mandatory = classification.tier === 'tier3'
    const request: AskRequest = {
      tier: classification.tier,
      tool: call.name,
      argsHash,
      riskSummary: `${definition.label}: ${definition.summary}`,
      proposedOutcome: `${definition.proposedOutcome} (${call.name})`,
      reason: mandatory
        ? `${POLICY_CODES.askMandatory}:${classification.reason}`
        : `${POLICY_CODES.askAutonomy}:${classification.reason}`,
      mandatory,
      category: classification.category,
    }
    return { decision: 'ask', tier: classification.tier, request }
  }

  private record(call: ToolCall, ctx: PolicyContext, verdict: PolicyVerdict): void {
    const decision = verdict.decision
    const reason = decision === 'ask' ? verdict.request.reason : verdict.reason
    const argsHash = decision === 'ask' ? verdict.request.argsHash : hashToolArgs(call.input)
    this.log.push(
      Object.freeze({
        at: this.now(),
        botId: ctx.botId,
        taskId: ctx.taskId,
        tool: call.name,
        argsHash,
        tier: verdict.tier,
        decision,
        reason,
        autoApproved: decision === 'allow' ? verdict.autoApproved : false,
      }),
    )
  }

  private autoLimit(autonomy: PolicyContext['autonomy']): RiskTier | null {
    const rule = AUTONOMY_MAP.get(autonomy)
    return rule ? rule.maxAutoTier : null
  }

  private findStandingApproval(
    call: ToolCall,
    argsHash: string,
    tier: RiskTier,
    ctx: PolicyContext,
  ): StandingApprovalRef | null {
    // Tier3/tier4 are mandatory; the ladder's manual ends never auto-run.
    if (tier !== 'tier1' && tier !== 'tier2') return null
    if (ctx.autonomy === 'suggest_only' || ctx.autonomy === 'draft_and_wait') return null
    const now = this.now()
    const approvals = ctx.standingApprovals ?? []
    for (const approval of approvals) {
      if (approval === null || typeof approval !== 'object') continue
      if (approval.tool !== call.name) continue
      if (approval.argsHash !== argsHash) continue
      if (approval.tier !== tier) continue
      if (TIER_RANK[approval.tier] > TIER_RANK.tier2) continue
      if (!(approval.expiresAt > now)) continue
      if (!(approval.uses < approval.maxUses)) continue
      return approval
    }
    return null
  }

  private buildContext(ctx: PolicyContext): ContextResult {
    if (!isPlainObject(ctx)) return { ok: false, code: POLICY_CODES.blockInvalidContext }
    if (typeof ctx.botId !== 'string' || ctx.botId.length === 0 || ctx.botId.length > 200) {
      return { ok: false, code: POLICY_CODES.blockInvalidContext }
    }
    if (typeof ctx.taskId !== 'string' || ctx.taskId.length === 0 || ctx.taskId.length > 200) {
      return { ok: false, code: POLICY_CODES.blockInvalidContext }
    }
    if (typeof ctx.workspaceDir !== 'string' || ctx.workspaceDir.length === 0) {
      return { ok: false, code: POLICY_CODES.blockInvalidContext }
    }
    if (!isPermissionLevel(ctx.permissionLevel) || !isAutonomyLevel(ctx.autonomy)) {
      return { ok: false, code: POLICY_CODES.blockInvalidContext }
    }
    let root: string
    try {
      root = normalizeWorkspaceRoot(ctx.workspaceDir, { platform: this.platform })
    } catch {
      return { ok: false, code: POLICY_CODES.blockWorkspaceInvalid }
    }
    let realRoot = root
    let realRootExists = true
    try {
      realRoot = this.realPath(root)
    } catch {
      realRootExists = false
    }
    const allowedHosts = (ctx.allowedHosts ?? [])
      .filter((host): host is string => typeof host === 'string')
      .map((host) => host.trim().toLowerCase())
      .filter((host) => host.length > 0)
    return {
      ok: true,
      context: {
        platform: this.platform,
        root,
        realRoot,
        realRootExists,
        allowedHosts,
        pathDirs: this.defaultPathDirs,
        policyFiles: this.policyFiles,
      },
    }
  }

  private classifyCall(call: ToolCall, ec: EvalContext): Classification {
    const rawName = call.name.trim()
    const lowered = rawName.toLowerCase()
    if (BLOCKED_TOOL_NAMES.includes(lowered)) {
      return makeClassification('tier4', 'system', 'blocked_tool', POLICY_CODES.blockTier4)
    }
    const profile = this.registry.get(rawName)
    const rule = TOOL_RULE_MAP.get(lowered) ?? (profile ? TOOL_RULE_MAP.get(profile.name) : undefined)
    const input = isPlainObject(call.input) ? call.input : null

    if (rule?.handler === 'shell') return this.classifyShell(input, ec)
    if (rule?.handler === 'network') return this.classifyNetwork(input, ec)

    let result = rule
      ? makeClassification(rule.tier ?? 'tier2', rule.category, rule.reason)
      : makeClassification('tier2', 'unknown', 'unknown_tool')

    if (input !== null) {
      const mutating = rule
        ? rule.category === 'write' || rule.category === 'delete' || rule.category === 'system'
        : profile?.mutatesWorkspace === true
      for (const field of profile?.pathFields ?? []) {
        const value = input[field]
        if (typeof value !== 'string') continue
        const verdict = this.inspectToken(value, mutating, ec)
        if (verdict !== null) result = maxClassification(result, verdict)
      }
    }
    return result
  }

  private classifyNetwork(input: Record<string, unknown> | null, ec: EvalContext): Classification {
    if (input === null) return makeClassification('tier2', 'network', 'network_request_unknown')
    const target =
      (typeof input.url === 'string' && input.url) ||
      (typeof input.href === 'string' && input.href) ||
      (typeof input.endpoint === 'string' && input.endpoint) ||
      (typeof input.uri === 'string' && input.uri) ||
      null
    const explicitHost = typeof input.host === 'string' ? input.host.trim().toLowerCase() : ''
    const host = target !== null ? urlHost(target) : explicitHost.length > 0 ? explicitHost : null
    if (host === null || host.length === 0) {
      return makeClassification('tier2', 'network', 'network_target_unknown')
    }
    const method =
      (typeof input.method === 'string' && input.method.toUpperCase()) ||
      (typeof input.httpMethod === 'string' && input.httpMethod.toUpperCase()) ||
      'GET'
    const write = !HTTP_SAFE_METHODS.includes(method)
    const allowed = ec.allowedHosts.includes(host)
    const hasSecret = this.containsSecretReference(input)
    if (write && hasSecret) {
      return makeClassification('tier4', 'credentials', 'secret_exfiltration', POLICY_CODES.blockSecretExfiltration)
    }
    if (write) {
      return allowed
        ? makeClassification('tier2', 'network', 'network_write_allow_listed_host')
        : makeClassification('tier3', 'network', 'network_write_unknown_host')
    }
    return allowed
      ? makeClassification('tier1', 'network', 'network_read_allow_listed_host')
      : makeClassification('tier2', 'network', 'network_read_unknown_host')
  }

  private containsSecretReference(value: unknown, depth = 0): boolean {
    if (depth > 4) return false
    if (typeof value === 'string') {
      const refs = collectEnvRefs(value)
      if (refs.some((name) => SECRET_ENV_NAMES.includes(name))) return true
      return this.isSecretPathName(value)
    }
    if (Array.isArray(value)) return value.some((item) => this.containsSecretReference(item, depth + 1))
    if (isPlainObject(value)) {
      return Object.values(value).some((item) => this.containsSecretReference(item, depth + 1))
    }
    return false
  }

  private classifyShell(input: Record<string, unknown> | null, ec: EvalContext): Classification {
    if (input === null) return makeClassification('tier2', 'shell', 'shell_command_required')
    let worst = makeClassification('tier0', 'shell', 'shell_segment_noop')
    const cwd = input.cwd
    if (typeof cwd === 'string' && cwd.length > 0) {
      const verdict = this.inspectToken(cwd, false, ec)
      if (verdict !== null) worst = maxClassification(worst, verdict)
    }
    const parsed = parseShellInput(input)
    if (!parsed.ok) return makeClassification('tier2', 'shell', parsed.reason)

    const baseEnv: Record<string, string> = {}
    if (isPlainObject(input.env)) {
      for (const [key, value] of Object.entries(input.env)) {
        if (typeof value === 'string') baseEnv[key.toLowerCase()] = value
      }
    }
    let hasSecret = false
    let networkWrite = false
    for (const segment of parsed.line.segments) {
      // A tier0 install needs a command that cannot hide a second action.
      const singleCommand =
        parsed.line.segments.length === 1 &&
        !segment.redirect &&
        segment.redirects.length === 0 &&
        !segment.dynamic
      const result = this.classifySegment(segment, ec, 0, baseEnv, singleCommand)
      worst = maxClassification(worst, result.classification)
      hasSecret = hasSecret || result.hasSecret
      networkWrite = networkWrite || result.networkWrite
    }
    if (parsed.line.dynamic) {
      worst = maxClassification(worst, makeClassification('tier3', 'shell', 'shell_dynamic_expression'))
    }
    if (hasSecret && networkWrite) {
      return makeClassification('tier4', 'credentials', 'secret_exfiltration', POLICY_CODES.blockSecretExfiltration)
    }
    return worst
  }

  private classifySegment(
    segment: ParsedSegment,
    ec: EvalContext,
    depth: number,
    baseEnv: Record<string, string>,
    singleCommand: boolean,
  ): SegmentResult {
    let worst = makeClassification('tier0', 'shell', 'shell_segment_noop')
    let hasSecret = false
    for (const redirect of segment.redirects) {
      const verdict = this.inspectToken(redirect.value, true, ec)
      if (verdict === null) continue
      worst = maxClassification(worst, verdict)
      hasSecret = hasSecret || verdict.category === 'credentials'
    }
    if (segment.argv.length === 0) {
      return { classification: worst, hasSecret, networkWrite: false }
    }

    const env: Record<string, string> = { ...baseEnv }
    let index = 0
    while (index < segment.argv.length) {
      const token = segment.argv[index] as string
      const match = ASSIGNMENT_RE.exec(token)
      if (match === null) break
      const key = (match[1] ?? '').toLowerCase()
      const value = token.slice(token.indexOf('=') + 1)
      env[key] = value
      if (SECRET_ENV_NAMES.includes(key)) hasSecret = true
      const verdict = this.inspectToken(value, false, ec)
      if (verdict !== null) worst = maxClassification(worst, verdict)
      index += 1
    }
    if (index >= segment.argv.length) {
      return { classification: worst, hasSecret, networkWrite: false }
    }

    const programToken = segment.argv[index] as string
    const args = segment.argv.slice(index + 1)
    const program = splitProgram(programToken)
    if (program.dir !== null) {
      const verdict = this.inspectToken(programToken, false, ec)
      if (verdict !== null) worst = maxClassification(worst, verdict)
    }
    const content = this.classifyProgram(program.name, args, env, depth, segment.argv, ec, singleCommand)
    worst = maxClassification(worst, content.classification)
    hasSecret = hasSecret || content.hasSecret
    return {
      classification: worst,
      hasSecret,
      networkWrite: content.networkWrite,
    }
  }

  private classifyProgram(
    name: string,
    args: readonly string[],
    env: Record<string, string>,
    depth: number,
    argv: readonly string[],
    ec: EvalContext,
    singleCommand: boolean,
  ): ProgramResult {
    let base =
      this.inspectArgs(args, WRITING_PROGRAMS.includes(name), ec) ??
      makeClassification('tier0', 'shell', 'no_path_argument')
    let hasSecret = args.some((arg) => this.tokenReferencesSecret(arg))
    let networkWrite = false
    const merge = (tier: RiskTier, category: string, reason: string, code?: string): void => {
      base = maxClassification(base, makeClassification(tier, category, reason, code))
    }
    const mergeResult = (result: ProgramResult): void => {
      base = maxClassification(base, result.classification)
      hasSecret = hasSecret || result.hasSecret
      networkWrite = networkWrite || result.networkWrite
    }

    if (name === 'git') {
      if (hasFlag(args, GIT_INJECTION_FLAGS)) {
        merge('tier3', 'shell', 'git_command_injection')
      }
      const subcommand = findSubcommand(args, GIT_VALUE_FLAGS)
      if (subcommand === '') {
        merge('tier2', 'history', 'git_unknown_subcommand')
      } else if (subcommand === 'config') {
        merge(
          hasFlag(args, GIT_READ_FLAGS) ? 'tier0' : 'tier2',
          'config',
          'git_config_read_or_write',
        )
      } else if (
        (subcommand === 'tag' || subcommand === 'branch') &&
        hasFlag(args, GIT_DELETE_FLAGS)
      ) {
        merge('tier3', 'delete', 'git_delete')
      } else {
        const rule =
          PROGRAM_RULE_MAP.get(`git\u0000${subcommand}`) ?? PROGRAM_RULE_MAP.get('git\u0000*')
        if (rule) merge(rule.tier, rule.category, rule.reason)
        else merge('tier2', 'history', 'git_unknown_subcommand')
      }
      return {
        classification: base,
        hasSecret,
        networkWrite,
      }
    }

    if (PACKAGE_MANAGERS.includes(name) || name === 'npx' || name === 'bunx') {
      mergeResult(this.classifyPackage(name, args, ec, singleCommand))
      return { classification: base, hasSecret, networkWrite }
    }

    if ((name === 'pip' || name === 'pip3') && findSubcommand(args, PACKAGE_VALUE_FLAGS) === 'install') {
      mergeResult(this.classifyPackage(name, args, ec, singleCommand))
      return { classification: base, hasSecret, networkWrite }
    }

    if (name === 'curl' || name === 'wget') {
      mergeResult(this.classifyHttpProgram(name, args, ec))
      return { classification: base, hasSecret, networkWrite }
    }

    if (NESTED_SHELL_PROGRAMS.includes(name)) {
      mergeResult(this.classifyNested(name, args, env, depth, ec))
      return { classification: base, hasSecret, networkWrite }
    }

    if (name === 'env') {
      mergeResult(this.classifyEnv(args, env, depth, ec))
      return { classification: base, hasSecret, networkWrite }
    }

    if (name === 'xargs') {
      mergeResult(this.classifyXargs(args, env, depth, ec))
      return { classification: base, hasSecret, networkWrite }
    }

    if (name === 'eval') {
      mergeResult(this.classifyInline(args.join(' '), env, depth, ec, 'eval_inline_command'))
      return { classification: base, hasSecret, networkWrite }
    }

    if (name === 'find') {
      if (hasFlag(args, FIND_DANGEROUS_FLAGS)) merge('tier3', 'delete', 'find_exec_or_delete')
    }

    if (name === 'tar') {
      if (args.some((arg) => TAR_EXEC_FLAGS.some((flag) => arg === flag || arg.startsWith(`${flag}=`)))) {
        merge('tier3', 'exec', 'tar_command_execution')
      }
    }

    if (name === 'node') {
      if (args.length > 0 && args.every((arg) => NODE_READ_FLAGS.includes(arg))) {
        merge('tier0', 'read', 'node_version')
      } else {
        merge('tier2', 'exec', 'executes_code')
      }
      return { classification: base, hasSecret, networkWrite }
    }

    const rule = PROGRAM_RULE_MAP.get(`${name}\u0000*`)
    if (rule) {
      merge(rule.tier, rule.category, rule.reason)
      return { classification: base, hasSecret, networkWrite }
    }

    // Not in the table: let the legacy classifier describe it, then treat the
    // executable's real location as part of the decision.
    const assessment = assessShellCommand(argv, { workspaceDir: ec.root, platform: ec.platform })
    merge(legacyTier(assessment.tier), 'shell', assessment.reason)
    if (assessment.violations.length > 0) merge('tier3', 'outside', 'shell_path_outside_workspace')
    if (!KNOWN_PROGRAMS.has(name)) {
      const resolved = this.resolveProgram(name, ec, env.path)
      if (resolved !== null && ec.realRootExists && !isWithinPath(ec.realRoot, resolved, ec.platform)) {
        merge('tier3', 'outside', 'program_outside_workspace')
      }
    }
    return {
      classification: base,
      hasSecret,
      networkWrite,
    }
  }

  private classifyPackage(
    name: string,
    args: readonly string[],
    ec: EvalContext,
    singleCommand: boolean,
  ): ProgramResult {
    if (name === 'npx' || name === 'bunx') {
      return {
        classification: makeClassification('tier2', 'package', 'package_fetch_and_run'),
        hasSecret: false,
        networkWrite: false,
      }
    }
    if (!PACKAGE_MANAGERS.includes(name) && name !== 'pip' && name !== 'pip3') {
      return {
        classification: makeClassification('tier2', 'package', 'package_unknown_subcommand'),
        hasSecret: false,
        networkWrite: false,
      }
    }
    const subcommand = findSubcommand(args, PACKAGE_VALUE_FLAGS)
    const positionals = positionalArgs(args, PACKAGE_VALUE_FLAGS)

    if (PACKAGE_RUN_SUBCOMMANDS.includes(subcommand)) {
      const script = (positionals[1] ?? positionals[0] ?? subcommand).toLowerCase()
      const safe = PACKAGE_SAFE_SCRIPTS.includes(script)
      return {
        classification: safe
          ? makeClassification('tier0', 'build', 'project_script')
          : makeClassification('tier2', 'build', 'unknown_project_script'),
        hasSecret: false,
        networkWrite: false,
      }
    }

    if (PACKAGE_INSTALL_SUBCOMMANDS.includes(subcommand)) {
      const deps = positionals.slice(1)
      const scriptsDisabled = singleCommand && installScriptsDisabled(args, name)
      const registry = flagValue(args, ['--registry', '--registry-url', '--npm-registry'])
      const trustedRegistry =
        registry === null || DEFAULT_PACKAGE_REGISTRIES.includes(registryHost(registry))
      let tier: RiskTier = 'tier0'
      let reason = 'package_install_vetted'
      if (!singleCommand) {
        tier = 'tier2'
        reason = 'package_install_compound_command'
      } else if (deps.some(isVcsDependency)) {
        tier = 'tier2'
        reason = 'package_vcs_or_url_dependency'
      } else if (deps.some(isLocalDependency)) {
        tier = 'tier2'
        reason = 'package_local_dependency'
      } else if (!scriptsDisabled) {
        tier = 'tier2'
        reason = 'package_install_scripts'
      } else if (installUsesHiddenSource(args, name)) {
        tier = 'tier2'
        reason = 'package_install_hidden_source'
      } else if (!trustedRegistry) {
        tier = 'tier2'
        reason = 'package_unknown_registry'
      }
      let classification = makeClassification(tier, 'package', reason)
      for (const dependency of deps) {
        const local = localDependencyPath(dependency)
        if (local === null) continue
        const verdict = this.inspectToken(local, false, ec)
        if (verdict !== null) classification = maxClassification(classification, verdict)
      }
      return { classification, hasSecret: false, networkWrite: false }
    }

    if (PACKAGE_READ_SUBCOMMANDS.includes(subcommand)) {
      return {
        classification: makeClassification('tier1', 'package', 'package_registry_read'),
        hasSecret: false,
        networkWrite: false,
      }
    }
    if (subcommand === 'publish') {
      return {
        classification: makeClassification('tier3', 'network', 'package_publish'),
        hasSecret: false,
        networkWrite: true,
      }
    }
    if (subcommand === 'login' || subcommand === 'adduser' || subcommand === 'token') {
      return {
        classification: makeClassification('tier3', 'credentials', 'package_credentials'),
        hasSecret: false,
        networkWrite: true,
      }
    }
    if (subcommand === 'exec' || subcommand === 'x' || subcommand === 'dlx') {
      return {
        classification: makeClassification('tier2', 'package', 'package_fetch_and_run'),
        hasSecret: false,
        networkWrite: true,
      }
    }
    if (subcommand === 'init' || subcommand === '') {
      return {
        classification: makeClassification('tier0', 'write', 'package_help_or_init'),
        hasSecret: false,
        networkWrite: false,
      }
    }
    return {
      classification: makeClassification('tier2', 'package', 'package_unknown_subcommand'),
      hasSecret: false,
      networkWrite: false,
    }
  }

  private classifyHttpProgram(name: string, args: readonly string[], ec: EvalContext): ProgramResult {
    const writeFlags = name === 'curl' ? CURL_WRITE_FLAGS : WGET_WRITE_FLAGS
    const methodFlags = name === 'curl' ? CURL_METHOD_FLAGS : WGET_METHOD_FLAGS
    const valueFlags = name === 'curl' ? CURL_VALUE_FLAGS : WGET_VALUE_FLAGS
    const explicitMethod = flagValue(args, methodFlags)
    const method = (explicitMethod ?? (hasFlag(args, writeFlags) ? 'POST' : 'GET')).toUpperCase()
    const write = !HTTP_SAFE_METHODS.includes(method) || hasFlag(args, writeFlags)
    const urls = positionalArgs(args, valueFlags).filter((arg) => looksLikeUrl(arg) || urlHost(arg) !== null)
    if (urls.length === 0) {
      return {
        classification: makeClassification('tier2', 'network', 'network_target_unknown'),
        hasSecret: false,
        networkWrite: write,
      }
    }
    let tier: RiskTier = 'tier1'
    let reason = 'network_read_allow_listed_host'
    for (const url of urls) {
      const host = urlHost(url)
      if (host === null) {
        if (TIER_RANK.tier2 > TIER_RANK[tier]) {
          tier = 'tier2'
          reason = 'network_target_unknown'
        }
        continue
      }
      const allowed = ec.allowedHosts.includes(host)
      if (write) {
        if (!allowed) {
          tier = 'tier3'
          reason = 'network_write_unknown_host'
        } else if (TIER_RANK.tier2 > TIER_RANK[tier]) {
          tier = 'tier2'
          reason = 'network_write_allow_listed_host'
        }
      } else if (!allowed && TIER_RANK.tier2 > TIER_RANK[tier]) {
        tier = 'tier2'
        reason = 'network_read_unknown_host'
      }
    }
    const hasSecret = this.containsSecretReference(args)
    if (write && hasSecret) {
      return {
        classification: makeClassification(
          'tier4',
          'credentials',
          'secret_exfiltration',
          POLICY_CODES.blockSecretExfiltration,
        ),
        hasSecret,
        networkWrite: write,
      }
    }
    return { classification: makeClassification(tier, 'network', reason), hasSecret, networkWrite: write }
  }

  private classifyNested(
    name: string,
    args: readonly string[],
    env: Record<string, string>,
    depth: number,
    ec: EvalContext,
  ): ProgramResult {
    if (depth >= 3) {
      return {
        classification: makeClassification('tier3', 'exec', 'nested_command_too_deep'),
        hasSecret: false,
        networkWrite: false,
      }
    }
    let inner: string | null = null
    for (let index = 0; index < args.length; index += 1) {
      const arg = args[index] as string
      const separator = arg.indexOf('=')
      const flag = (separator > 0 ? arg.slice(0, separator) : arg).toLowerCase()
      if (!NESTED_SHELL_COMMAND_FLAGS.includes(flag)) continue
      inner = separator > 0 ? arg.slice(separator + 1) : (args[index + 1] ?? null)
      break
    }
    if (inner === null) {
      return {
        classification: makeClassification('tier2', 'exec', 'interpreter_without_command'),
        hasSecret: false,
        networkWrite: false,
      }
    }
    return this.classifyInline(inner, env, depth, ec, `${name}_inline_command`)
  }

  private classifyInline(
    line: string,
    env: Record<string, string>,
    depth: number,
    ec: EvalContext,
    category: string,
  ): ProgramResult {
    const parsed = parseCommandLine(line)
    if (!parsed.ok) {
      return {
        classification: makeClassification('tier3', 'exec', 'unparsable_inline_command'),
        hasSecret: false,
        networkWrite: false,
      }
    }
    let result: ProgramResult = {
      classification: makeClassification('tier0', category, 'inline_command_noop'),
      hasSecret: false,
      networkWrite: false,
    }
    for (const segment of parsed.line.segments) {
      const inner = this.classifySegment(segment, ec, depth + 1, env, false)
      result = {
        classification: maxClassification(result.classification, inner.classification),
        hasSecret: result.hasSecret || inner.hasSecret,
        networkWrite: result.networkWrite || inner.networkWrite,
      }
    }
    if (parsed.line.dynamic) {
      result = {
        ...result,
        classification: maxClassification(
          result.classification,
          makeClassification('tier3', 'exec', 'shell_dynamic_expression'),
        ),
      }
    }
    return result
  }

  private classifyEnv(
    args: readonly string[],
    env: Record<string, string>,
    depth: number,
    ec: EvalContext,
  ): ProgramResult {
    let index = 0
    while (index < args.length) {
      const arg = args[index] as string
      if (!arg.startsWith('-')) break
      const separator = arg.indexOf('=')
      const flag = separator > 0 ? arg.slice(0, separator) : arg
      if (separator < 0 && ENV_VALUE_FLAGS.includes(flag)) index += 1
      index += 1
    }
    const nextEnv: Record<string, string> = { ...env }
    while (index < args.length) {
      const arg = args[index] as string
      const match = ASSIGNMENT_RE.exec(arg)
      if (match === null) break
      nextEnv[(match[1] ?? '').toLowerCase()] = arg.slice(arg.indexOf('=') + 1)
      index += 1
    }
    if (index >= args.length) {
      // Bare `env` prints the environment, which may hold credentials.
      return {
        classification: makeClassification('tier3', 'credentials', 'environment_dump'),
        hasSecret: true,
        networkWrite: false,
      }
    }
    return this.classifySegment(
      { argv: args.slice(index), redirects: [], dynamic: false, redirect: false },
      ec,
      depth + 1,
      nextEnv,
      false,
    )
  }

  private classifyXargs(
    args: readonly string[],
    env: Record<string, string>,
    depth: number,
    ec: EvalContext,
  ): ProgramResult {
    let index = 0
    while (index < args.length) {
      const arg = args[index] as string
      if (!arg.startsWith('-')) break
      const separator = arg.indexOf('=')
      const flag = separator > 0 ? arg.slice(0, separator) : arg
      if (separator < 0 && XARGS_VALUE_FLAGS.includes(flag)) index += 1
      index += 1
    }
    if (index >= args.length) {
      return {
        classification: makeClassification('tier0', 'read', 'xargs_defaults_to_echo'),
        hasSecret: false,
        networkWrite: false,
      }
    }
    return this.classifySegment(
      { argv: args.slice(index), redirects: [], dynamic: false, redirect: false },
      ec,
      depth + 1,
      env,
      false,
    )
  }

  private inspectArgs(
    args: readonly string[],
    mutating: boolean,
    ec: EvalContext,
  ): Classification | null {
    let result: Classification | null = null
    for (const token of args) {
      const verdict = this.inspectToken(token, mutating, ec)
      if (verdict === null) continue
      if (result === null || TIER_RANK[verdict.tier] > TIER_RANK[result.tier]) result = verdict
    }
    return result
  }

  private inspectToken(
    raw: string,
    mutating: boolean,
    ec: EvalContext,
  ): Classification | null {
    const token = raw.trim()
    if (token.length === 0) return null
    const value = stripFlagValue(token)
    const refs = collectEnvRefs(value)
    if (refs.length > 0) {
      if (refs.some((name) => SECRET_ENV_NAMES.includes(name))) {
        return makeClassification('tier3', 'credentials', 'secret_environment_reference')
      }
      if (refs.some((name) => SYSTEM_ENV_NAMES.includes(name))) {
        return makeClassification('tier4', 'system', 'system_environment_reference', POLICY_CODES.blockSystemPath)
      }
      if (refs.some((name) => DIRECTORY_ENV_NAMES.includes(name))) {
        return makeClassification('tier3', 'outside', 'environment_expansion_outside_workspace')
      }
      return makeClassification('tier2', 'unverified', 'unresolved_environment_reference')
    }
    if (value.startsWith('~')) {
      return makeClassification('tier3', 'outside', 'home_directory_expansion')
    }
    // `\\server\share` and `//server/share` are UNC paths, not URLs.
    if (value.startsWith('\\\\') || value.startsWith('//')) {
      return this.inspectPathValue(value, mutating, ec)
    }
    if (looksLikeUrl(value)) return null
    if (!looksLikePath(value, ec.platform)) return null
    return this.inspectPathValue(value, mutating, ec)
  }

  private inspectPathValue(
    value: string,
    mutating: boolean,
    ec: EvalContext,
  ): Classification | null {
    const system = this.systemPathTier(value, ec.platform)
    if (system !== null) return system

    let resolved: string
    try {
      resolved = resolveWorkspacePath(ec.root, value, { platform: ec.platform, allowRoot: true })
    } catch (error) {
      const code = error instanceof SafetyError ? error.safetyCode : 'workspace_invalid_path'
      return makeClassification(
        'tier3',
        'outside',
        code === 'workspace_escape' ? 'path_outside_workspace' : 'invalid_or_outside_path',
      )
    }

    const relative = this.relativeKey(ec.root, resolved)
    if (mutating && relative !== null && ec.policyFiles.includes(relative)) {
      return makeClassification('tier4', 'policy', 'policy_file_edit', POLICY_CODES.blockPolicyFileEdit)
    }
    if (this.isSecretPathName(resolved)) {
      return makeClassification('tier3', 'credentials', 'credential_file_access')
    }

    const real = this.verifyReal(resolved, ec)
    if (real === 'outside') return makeClassification('tier3', 'outside', 'symlink_escape')
    if (real === 'loop') return makeClassification('tier3', 'outside', 'symlink_loop')
    if (real === 'unverified') return makeClassification('tier2', 'unverified', 'path_unverified')
    return null
  }

  private systemPathTier(value: string, platform: string): Classification | null {
    const key = platformKey(platform)
    const api = pathApi(platform)
    let absolute: string
    if (key === 'win32') {
      if (/^\\\\[?.]\\/.test(value)) {
        return makeClassification('tier4', 'system', 'device_path', POLICY_CODES.blockSystemPath)
      }
      if (value.startsWith('\\\\') || value.startsWith('//')) {
        // A UNC path is outside every workspace but is not a local system path.
        return makeClassification('tier3', 'outside', 'unc_path_outside_workspace')
      }
      if (/^[A-Za-z]:[\\/]/.test(value)) absolute = api.normalize(value)
      else if (/^[\\/]/.test(value)) absolute = api.resolve(value)
      else return null
    } else {
      if (!value.startsWith('/')) return null
      absolute = api.normalize(value)
    }
    const lowered = absolute.toLowerCase()
    const withoutDrive = lowered.replace(/^[a-z]:/, '')
    for (const root of SYSTEM_PATH_ROOTS[key]) {
      if (key === 'win32') {
        if (withoutDrive === root || withoutDrive.startsWith(`${root}\\`)) {
          return makeClassification('tier4', 'system', 'system_path', POLICY_CODES.blockSystemPath)
        }
      } else if (lowered === root || lowered.startsWith(`${root}/`)) {
        return makeClassification('tier4', 'system', 'system_path', POLICY_CODES.blockSystemPath)
      }
    }
    return null
  }

  private isSecretPathName(value: string): boolean {
    const segments = value.toLowerCase().split(/[\\/]+/)
    const base = segments[segments.length - 1] ?? ''
    if (SECRET_FILE_NAMES.includes(base)) return true
    if (SECRET_FILE_PREFIXES.some((prefix) => base === prefix || base.startsWith(`${prefix}.`))) {
      return true
    }
    return segments.some((segment) => SECRET_PATH_SEGMENTS.includes(segment))
  }

  private tokenReferencesSecret(raw: string): boolean {
    const value = stripFlagValue(raw.trim())
    if (value.length === 0) return false
    if (collectEnvRefs(value).some((name) => SECRET_ENV_NAMES.includes(name))) return true
    return this.isSecretPathName(value)
  }

  private relativeKey(root: string, target: string): string | null {
    const api = pathApi(this.platform)
    const relative = api.relative(root, target)
    if (relative.length === 0 || relative.startsWith('..') || api.isAbsolute(relative)) return null
    return relative.split(api.sep).join('/').toLowerCase()
  }

  /**
   * Deepest-existing-ancestor `realpath` check: a symlink or junction anywhere
   * on the path that leaves the workspace is refused. A loop is an error from
   * realpath, never a traversal, so it cannot hang.
   */
  private verifyReal(
    target: string,
    ec: EvalContext,
  ): 'inside' | 'outside' | 'loop' | 'unverified' | 'skipped' {
    if (!ec.realRootExists) return 'skipped'
    const api = pathApi(ec.platform)
    let probe = target
    let suffix: string[] = []
    for (let step = 0; step < 64; step += 1) {
      try {
        const real = this.realPath(probe)
        const candidate = suffix.length === 0 ? real : api.join(real, ...suffix)
        return isWithinPath(ec.realRoot, candidate, ec.platform) ? 'inside' : 'outside'
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code
        if (code === 'ELOOP') return 'loop'
        if (code === 'ENOENT' || code === 'ENOTDIR') {
          const parent = api.dirname(probe)
          if (parent === probe) return 'skipped'
          suffix = [api.basename(probe), ...suffix]
          probe = parent
          continue
        }
        return 'unverified'
      }
    }
    return 'unverified'
  }

  private resolveProgram(name: string, ec: EvalContext, envPath: string | undefined): string | null {
    if (name.length === 0 || name.includes('/') || name.includes('\\')) return null
    const dirs = envPath !== undefined ? splitPathList(envPath, ec.platform) : ec.pathDirs
    const extensions = ec.platform === 'win32' ? ['', '.exe', '.cmd', '.bat', '.com'] : ['']
    const api = pathApi(ec.platform)
    for (const dir of dirs) {
      for (const extension of extensions) {
        const candidate = api.join(dir, `${name}${extension}`)
        if (existsSync(candidate)) return candidate
      }
    }
    return null
  }
}
