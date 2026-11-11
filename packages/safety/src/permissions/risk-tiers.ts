import type { AutonomyLevel, RiskTier } from '@h1bot/contracts'
import type { PlatformName } from '../types.js'

/**
 * HX15 risk-tier table. This file is the single editable place that decides
 * which tier a call belongs to. It holds data only: no parsing, no branching.
 * `TieredPolicy` reads it and never overrides it from the model's opinion.
 *
 * - tier0 run: reads, search, list, git status/diff/log, edits inside the
 *   workspace (the journal takes a checkpoint first), tests/builds, and
 *   package installs from a default registry with install scripts disabled.
 * - tier1 act and report: local commits, HTTP GET to an allow-listed host,
 *   drafting a message.
 * - tier2 ask: customer messages not covered by a standing approval, install
 *   scripts, unknown registries, git/URL dependencies, unknown commands.
 * - tier3 ask always: payments, deleting data without a checkpoint,
 *   credentials, network writes to unknown hosts, anything outside the
 *   workspace. No standing approval and no autonomy setting covers these.
 * - tier4 block: secret exfiltration, editing the policy itself, system paths.
 */

export interface TierDefinition {
  readonly tier: RiskTier
  readonly label: string
  readonly summary: string
  /** May run without a human when the autonomy ladder allows this tier. */
  readonly autoRun: boolean
  /** A standing approval can never cover it. */
  readonly mandatory: boolean
  /** What the bot does after a human says yes. */
  readonly proposedOutcome: string
}

export const RISK_TIER_TABLE: readonly TierDefinition[] = [
  {
    tier: 'tier0',
    label: 'Tier 0 · run',
    summary: 'Reads, searches, inside-workspace edits, tests/builds and vetted installs.',
    autoRun: true,
    mandatory: false,
    proposedOutcome: 'The bot will run this and record it in the audit trail.',
  },
  {
    tier: 'tier1',
    label: 'Tier 1 · act and report',
    summary: 'Local commits, HTTP GET to an allow-listed host and drafting messages.',
    autoRun: true,
    mandatory: false,
    proposedOutcome: 'The bot will run this now and report it afterwards.',
  },
  {
    tier: 'tier2',
    label: 'Tier 2 · ask first',
    summary: 'Messages to customers, install scripts, unknown registries, git/URL dependencies and unknown commands.',
    autoRun: true,
    mandatory: false,
    proposedOutcome: 'The bot will run this once and record the approval against the exact arguments.',
  },
  {
    tier: 'tier3',
    label: 'Tier 3 · always ask',
    summary: 'Payments, unrecoverable deletes, credentials, network writes to unknown hosts and anything outside the workspace.',
    autoRun: false,
    mandatory: true,
    proposedOutcome: 'The bot will run this once. It can never be remembered or covered by a standing approval.',
  },
  {
    tier: 'tier4',
    label: 'Tier 4 · block',
    summary: 'Secret exfiltration, edits to the policy itself and system paths.',
    autoRun: false,
    mandatory: true,
    proposedOutcome: 'Nothing runs. Tier 4 is refused outright.',
  },
]

/** Numeric order of the tiers; higher is riskier. */
export const TIER_RANK: Readonly<Record<RiskTier, number>> = {
  tier0: 0,
  tier1: 1,
  tier2: 2,
  tier3: 3,
  tier4: 4,
}

export interface AutonomyRule {
  readonly level: AutonomyLevel
  /**
   * Highest tier that runs without asking. `null` means nothing runs without
   * a human, no matter which tier the call lands in.
   */
  readonly maxAutoTier: RiskTier | null
  readonly reason: string
  readonly description: string
}

/**
 * Per-bot autonomy ladder (HX15). Default is `act_within_limits`.
 * A standing approval can extend the boundary by one or two tiers for one
 * exact action, but it can never reach tier3/tier4 and it never overrides
 * `suggest_only` or `draft_and_wait`.
 */
export const AUTONOMY_LADDER: readonly AutonomyRule[] = [
  {
    level: 'suggest_only',
    maxAutoTier: null,
    reason: 'autonomy_suggest_only',
    description: 'Plan only; never execute.',
  },
  {
    level: 'draft_and_wait',
    maxAutoTier: null,
    reason: 'autonomy_draft_and_wait',
    description: 'Prepare the action, but always ask before it leaves the bot.',
  },
  {
    level: 'act_within_limits',
    maxAutoTier: 'tier1',
    reason: 'autonomy_act_within_limits',
    description: 'Run tier0/tier1; ask from tier2 up.',
  },
  {
    level: 'act_and_report',
    maxAutoTier: 'tier2',
    reason: 'autonomy_act_and_report',
    description: 'Run tier0–tier2 and report afterwards; tier3 still asks.',
  },
]

export interface ProgramRule {
  /** Executable base name, lower-case, without an extension. */
  readonly program: string
  /** Subcommand this rule applies to; omitted means the program's default. */
  readonly subcommand?: string
  readonly tier: RiskTier
  readonly category: string
  readonly reason: string
}

/**
 * Program table for shell calls. A rule with a `subcommand` wins over the
 * program default; anything absent falls back to the legacy
 * `assessShellCommand` read/mutate/network/dangerous classification, and a
 * bare program name that is not listed is an unknown command (tier2).
 *
 * Programs listed here are trusted by name: the executable may live on PATH
 * outside the workspace. An *unlisted* bare program is resolved against PATH
 * and becomes tier3 when it lives outside the workspace.
 */
export const PROGRAM_RULES: readonly ProgramRule[] = [
  // Reads and searches.
  { program: 'ls', tier: 'tier0', category: 'read', reason: 'read_only_program' },
  { program: 'dir', tier: 'tier0', category: 'read', reason: 'read_only_program' },
  { program: 'pwd', tier: 'tier0', category: 'read', reason: 'read_only_program' },
  { program: 'cat', tier: 'tier0', category: 'read', reason: 'read_only_program' },
  { program: 'type', tier: 'tier0', category: 'read', reason: 'read_only_program' },
  { program: 'head', tier: 'tier0', category: 'read', reason: 'read_only_program' },
  { program: 'tail', tier: 'tier0', category: 'read', reason: 'read_only_program' },
  { program: 'wc', tier: 'tier0', category: 'read', reason: 'read_only_program' },
  { program: 'grep', tier: 'tier0', category: 'read', reason: 'read_only_program' },
  { program: 'rg', tier: 'tier0', category: 'read', reason: 'read_only_program' },
  { program: 'findstr', tier: 'tier0', category: 'read', reason: 'read_only_program' },
  { program: 'where', tier: 'tier0', category: 'read', reason: 'read_only_program' },
  { program: 'which', tier: 'tier0', category: 'read', reason: 'read_only_program' },
  { program: 'whoami', tier: 'tier0', category: 'read', reason: 'read_only_program' },
  { program: 'hostname', tier: 'tier0', category: 'read', reason: 'read_only_program' },
  { program: 'uname', tier: 'tier0', category: 'read', reason: 'read_only_program' },
  { program: 'ver', tier: 'tier0', category: 'read', reason: 'read_only_program' },
  { program: 'date', tier: 'tier0', category: 'read', reason: 'read_only_program' },
  { program: 'echo', tier: 'tier0', category: 'read', reason: 'read_only_program' },
  { program: 'printf', tier: 'tier0', category: 'read', reason: 'read_only_program' },
  { program: 'tree', tier: 'tier0', category: 'read', reason: 'read_only_program' },
  { program: 'stat', tier: 'tier0', category: 'read', reason: 'read_only_program' },
  { program: 'file', tier: 'tier0', category: 'read', reason: 'read_only_program' },
  { program: 'du', tier: 'tier0', category: 'read', reason: 'read_only_program' },
  { program: 'df', tier: 'tier0', category: 'read', reason: 'read_only_program' },
  { program: 'sort', tier: 'tier0', category: 'read', reason: 'read_only_program' },
  { program: 'uniq', tier: 'tier0', category: 'read', reason: 'read_only_program' },
  { program: 'cut', tier: 'tier0', category: 'read', reason: 'read_only_program' },
  { program: 'tr', tier: 'tier0', category: 'read', reason: 'read_only_program' },
  { program: 'diff', tier: 'tier0', category: 'read', reason: 'read_only_program' },
  { program: 'cmp', tier: 'tier0', category: 'read', reason: 'read_only_program' },
  { program: 'basename', tier: 'tier0', category: 'read', reason: 'read_only_program' },
  { program: 'dirname', tier: 'tier0', category: 'read', reason: 'read_only_program' },
  { program: 'jq', tier: 'tier0', category: 'read', reason: 'read_only_program' },
  { program: 'xxd', tier: 'tier0', category: 'read', reason: 'read_only_program' },
  { program: 'od', tier: 'tier0', category: 'read', reason: 'read_only_program' },
  { program: 'hexdump', tier: 'tier0', category: 'read', reason: 'read_only_program' },
  { program: 'cd', tier: 'tier0', category: 'read', reason: 'cd_is_noop' },
  { program: 'find', tier: 'tier0', category: 'read', reason: 'find_read_only' },

  // Workspace edits (the journal checkpoints first).
  { program: 'touch', tier: 'tier0', category: 'write', reason: 'workspace_edit' },
  { program: 'mkdir', tier: 'tier0', category: 'write', reason: 'workspace_edit' },
  { program: 'md', tier: 'tier0', category: 'write', reason: 'workspace_edit' },
  { program: 'cp', tier: 'tier0', category: 'write', reason: 'workspace_edit' },
  { program: 'copy', tier: 'tier0', category: 'write', reason: 'workspace_edit' },
  { program: 'mv', tier: 'tier0', category: 'write', reason: 'workspace_edit' },
  { program: 'move', tier: 'tier0', category: 'write', reason: 'workspace_edit' },
  { program: 'tee', tier: 'tier0', category: 'write', reason: 'workspace_edit' },
  { program: 'ln', tier: 'tier0', category: 'write', reason: 'workspace_edit' },
  { program: 'xcopy', tier: 'tier0', category: 'write', reason: 'workspace_edit' },
  { program: 'robocopy', tier: 'tier0', category: 'write', reason: 'workspace_edit' },
  { program: 'tar', tier: 'tier0', category: 'write', reason: 'archive_inside_workspace' },

  // Tests, builds and linters.
  { program: 'make', tier: 'tier0', category: 'build', reason: 'project_build' },
  { program: 'cmake', tier: 'tier0', category: 'build', reason: 'project_build' },
  { program: 'cargo', tier: 'tier0', category: 'build', reason: 'project_build' },
  { program: 'go', tier: 'tier0', category: 'build', reason: 'project_build' },
  { program: 'gradle', tier: 'tier0', category: 'build', reason: 'project_build' },
  { program: 'gradlew', tier: 'tier0', category: 'build', reason: 'project_build' },
  { program: 'mvn', tier: 'tier0', category: 'build', reason: 'project_build' },
  { program: 'mvnw', tier: 'tier0', category: 'build', reason: 'project_build' },
  { program: 'dotnet', tier: 'tier0', category: 'build', reason: 'project_build' },
  { program: 'rustc', tier: 'tier0', category: 'build', reason: 'project_build' },
  { program: 'gcc', tier: 'tier0', category: 'build', reason: 'project_build' },
  { program: 'g++', tier: 'tier0', category: 'build', reason: 'project_build' },
  { program: 'cc', tier: 'tier0', category: 'build', reason: 'project_build' },
  { program: 'clang', tier: 'tier0', category: 'build', reason: 'project_build' },
  { program: 'tsc', tier: 'tier0', category: 'build', reason: 'project_build' },
  { program: 'eslint', tier: 'tier0', category: 'build', reason: 'project_build' },
  { program: 'oxlint', tier: 'tier0', category: 'build', reason: 'project_build' },
  { program: 'prettier', tier: 'tier0', category: 'build', reason: 'project_build' },
  { program: 'biome', tier: 'tier0', category: 'build', reason: 'project_build' },
  { program: 'vitest', tier: 'tier0', category: 'build', reason: 'project_test' },
  { program: 'jest', tier: 'tier0', category: 'build', reason: 'project_test' },
  { program: 'pytest', tier: 'tier0', category: 'build', reason: 'project_test' },
  { program: 'mypy', tier: 'tier0', category: 'build', reason: 'project_test' },
  { program: 'ruff', tier: 'tier0', category: 'build', reason: 'project_test' },
  { program: 'black', tier: 'tier0', category: 'build', reason: 'project_test' },
  { program: 'flake8', tier: 'tier0', category: 'build', reason: 'project_test' },
  { program: 'phpunit', tier: 'tier0', category: 'build', reason: 'project_test' },
  { program: 'rspec', tier: 'tier0', category: 'build', reason: 'project_test' },

  // Git.
  { program: 'git', subcommand: 'status', tier: 'tier0', category: 'read', reason: 'git_read' },
  { program: 'git', subcommand: 'diff', tier: 'tier0', category: 'read', reason: 'git_read' },
  { program: 'git', subcommand: 'log', tier: 'tier0', category: 'read', reason: 'git_read' },
  { program: 'git', subcommand: 'show', tier: 'tier0', category: 'read', reason: 'git_read' },
  { program: 'git', subcommand: 'rev-parse', tier: 'tier0', category: 'read', reason: 'git_read' },
  { program: 'git', subcommand: 'ls-files', tier: 'tier0', category: 'read', reason: 'git_read' },
  { program: 'git', subcommand: 'ls-tree', tier: 'tier0', category: 'read', reason: 'git_read' },
  { program: 'git', subcommand: 'blame', tier: 'tier0', category: 'read', reason: 'git_read' },
  { program: 'git', subcommand: 'shortlog', tier: 'tier0', category: 'read', reason: 'git_read' },
  { program: 'git', subcommand: 'describe', tier: 'tier0', category: 'read', reason: 'git_read' },
  { program: 'git', subcommand: 'name-rev', tier: 'tier0', category: 'read', reason: 'git_read' },
  { program: 'git', subcommand: 'cat-file', tier: 'tier0', category: 'read', reason: 'git_read' },
  { program: 'git', subcommand: 'grep', tier: 'tier0', category: 'read', reason: 'git_read' },
  { program: 'git', subcommand: 'version', tier: 'tier0', category: 'read', reason: 'git_read' },
  { program: 'git', subcommand: 'help', tier: 'tier0', category: 'read', reason: 'git_read' },
  { program: 'git', subcommand: 'add', tier: 'tier0', category: 'write', reason: 'git_stage' },
  { program: 'git', subcommand: 'commit', tier: 'tier1', category: 'commit', reason: 'git_local_commit' },
  { program: 'git', subcommand: 'tag', tier: 'tier1', category: 'commit', reason: 'git_local_tag' },
  { program: 'git', subcommand: 'branch', tier: 'tier1', category: 'commit', reason: 'git_local_branch' },
  { program: 'git', subcommand: 'init', tier: 'tier1', category: 'commit', reason: 'git_local_init' },
  { program: 'git', subcommand: 'stash', tier: 'tier2', category: 'history', reason: 'git_rewrite_history' },
  { program: 'git', subcommand: 'merge', tier: 'tier2', category: 'history', reason: 'git_rewrite_history' },
  { program: 'git', subcommand: 'rebase', tier: 'tier2', category: 'history', reason: 'git_rewrite_history' },
  { program: 'git', subcommand: 'reset', tier: 'tier2', category: 'history', reason: 'git_rewrite_history' },
  { program: 'git', subcommand: 'checkout', tier: 'tier2', category: 'history', reason: 'git_rewrite_history' },
  { program: 'git', subcommand: 'switch', tier: 'tier2', category: 'history', reason: 'git_rewrite_history' },
  { program: 'git', subcommand: 'restore', tier: 'tier2', category: 'history', reason: 'git_rewrite_history' },
  { program: 'git', subcommand: 'cherry-pick', tier: 'tier2', category: 'history', reason: 'git_rewrite_history' },
  { program: 'git', subcommand: 'revert', tier: 'tier2', category: 'history', reason: 'git_rewrite_history' },
  { program: 'git', subcommand: 'apply', tier: 'tier2', category: 'history', reason: 'git_apply_patch' },
  { program: 'git', subcommand: 'am', tier: 'tier2', category: 'history', reason: 'git_apply_patch' },
  { program: 'git', subcommand: 'config', tier: 'tier2', category: 'config', reason: 'git_config_write' },
  { program: 'git', subcommand: 'remote', tier: 'tier2', category: 'config', reason: 'git_remote_definition' },
  { program: 'git', subcommand: 'submodule', tier: 'tier2', category: 'network', reason: 'git_submodule_read' },
  { program: 'git', subcommand: 'fetch', tier: 'tier2', category: 'network', reason: 'git_network_read' },
  { program: 'git', subcommand: 'pull', tier: 'tier2', category: 'network', reason: 'git_network_read' },
  { program: 'git', subcommand: 'clone', tier: 'tier2', category: 'network', reason: 'git_network_read' },
  { program: 'git', subcommand: 'ls-remote', tier: 'tier2', category: 'network', reason: 'git_network_read' },
  { program: 'git', subcommand: 'push', tier: 'tier3', category: 'network', reason: 'git_network_write' },
  { program: 'git', subcommand: 'clean', tier: 'tier3', category: 'delete', reason: 'git_delete' },
  { program: 'git', subcommand: 'rm', tier: 'tier3', category: 'delete', reason: 'git_delete' },
  { program: 'git', subcommand: 'gc', tier: 'tier3', category: 'delete', reason: 'git_delete' },
  { program: 'git', subcommand: 'prune', tier: 'tier3', category: 'delete', reason: 'git_delete' },
  { program: 'git', subcommand: 'filter-branch', tier: 'tier3', category: 'delete', reason: 'git_delete' },
  { program: 'git', tier: 'tier2', category: 'history', reason: 'git_unknown_subcommand' },

  // Package managers; install flags are inspected by the policy.
  { program: 'npm', tier: 'tier2', category: 'package', reason: 'package_unknown_subcommand' },
  { program: 'yarn', tier: 'tier2', category: 'package', reason: 'package_unknown_subcommand' },
  { program: 'pnpm', tier: 'tier2', category: 'package', reason: 'package_unknown_subcommand' },
  { program: 'bun', tier: 'tier2', category: 'package', reason: 'package_unknown_subcommand' },
  { program: 'deno', tier: 'tier2', category: 'package', reason: 'package_unknown_subcommand' },
  { program: 'npx', tier: 'tier2', category: 'package', reason: 'package_fetch_and_run' },
  { program: 'bunx', tier: 'tier2', category: 'package', reason: 'package_fetch_and_run' },

  // Network programs; curl/wget are refined from flags.
  { program: 'curl', tier: 'tier2', category: 'network', reason: 'network_command' },
  { program: 'wget', tier: 'tier2', category: 'network', reason: 'network_command' },
  { program: 'ssh', tier: 'tier3', category: 'network', reason: 'network_remote_shell' },
  { program: 'scp', tier: 'tier3', category: 'network', reason: 'network_upload' },
  { program: 'sftp', tier: 'tier3', category: 'network', reason: 'network_upload' },
  { program: 'rsync', tier: 'tier3', category: 'network', reason: 'network_sync' },
  { program: 'nc', tier: 'tier3', category: 'network', reason: 'network_remote_shell' },
  { program: 'ncat', tier: 'tier3', category: 'network', reason: 'network_remote_shell' },
  { program: 'netcat', tier: 'tier3', category: 'network', reason: 'network_remote_shell' },
  { program: 'telnet', tier: 'tier3', category: 'network', reason: 'network_remote_shell' },
  { program: 'ftp', tier: 'tier3', category: 'network', reason: 'network_upload' },
  { program: 'kubectl', tier: 'tier3', category: 'network', reason: 'external_system' },
  { program: 'helm', tier: 'tier3', category: 'network', reason: 'external_system' },
  { program: 'aws', tier: 'tier3', category: 'credentials', reason: 'cloud_credentials' },
  { program: 'gcloud', tier: 'tier3', category: 'credentials', reason: 'cloud_credentials' },
  { program: 'az', tier: 'tier3', category: 'credentials', reason: 'cloud_credentials' },
  { program: 'gh', tier: 'tier3', category: 'network', reason: 'external_system' },
  { program: 'terraform', tier: 'tier3', category: 'network', reason: 'external_system' },
  { program: 'ansible', tier: 'tier3', category: 'network', reason: 'external_system' },
  { program: 'psql', tier: 'tier3', category: 'network', reason: 'external_system' },
  { program: 'mysql', tier: 'tier3', category: 'network', reason: 'external_system' },
  { program: 'sqlcmd', tier: 'tier3', category: 'network', reason: 'external_system' },
  { program: 'redis-cli', tier: 'tier3', category: 'network', reason: 'external_system' },
  { program: 'mongo', tier: 'tier3', category: 'network', reason: 'external_system' },
  { program: 'mongosh', tier: 'tier3', category: 'network', reason: 'external_system' },
  { program: 'docker', tier: 'tier3', category: 'system', reason: 'container_control' },
  { program: 'podman', tier: 'tier3', category: 'system', reason: 'container_control' },

  // Script runners: the code they run is not statically known.
  { program: 'node', tier: 'tier2', category: 'exec', reason: 'executes_code' },
  { program: 'python', tier: 'tier2', category: 'exec', reason: 'executes_code' },
  { program: 'python3', tier: 'tier2', category: 'exec', reason: 'executes_code' },
  { program: 'ruby', tier: 'tier2', category: 'exec', reason: 'executes_code' },
  { program: 'perl', tier: 'tier2', category: 'exec', reason: 'executes_code' },
  { program: 'php', tier: 'tier2', category: 'exec', reason: 'executes_code' },
  { program: 'lua', tier: 'tier2', category: 'exec', reason: 'executes_code' },
  { program: 'awk', tier: 'tier2', category: 'exec', reason: 'executes_code' },
  { program: 'gawk', tier: 'tier2', category: 'exec', reason: 'executes_code' },
  { program: 'sed', tier: 'tier2', category: 'exec', reason: 'stream_editor_can_execute' },
  { program: 'xargs', tier: 'tier2', category: 'exec', reason: 'wrapped_command' },
  { program: 'env', tier: 'tier2', category: 'exec', reason: 'wrapped_command' },
  { program: 'eval', tier: 'tier2', category: 'exec', reason: 'wrapped_command' },

  // Shells: inner command lines are parsed when present.
  { program: 'bash', tier: 'tier2', category: 'exec', reason: 'interpreter' },
  { program: 'sh', tier: 'tier2', category: 'exec', reason: 'interpreter' },
  { program: 'dash', tier: 'tier2', category: 'exec', reason: 'interpreter' },
  { program: 'zsh', tier: 'tier2', category: 'exec', reason: 'interpreter' },
  { program: 'cmd', tier: 'tier2', category: 'exec', reason: 'interpreter' },
  { program: 'powershell', tier: 'tier2', category: 'exec', reason: 'interpreter' },
  { program: 'pwsh', tier: 'tier2', category: 'exec', reason: 'interpreter' },

  // Deletes.
  { program: 'rm', tier: 'tier3', category: 'delete', reason: 'delete_command' },
  { program: 'rmdir', tier: 'tier3', category: 'delete', reason: 'delete_command' },
  { program: 'del', tier: 'tier3', category: 'delete', reason: 'delete_command' },
  { program: 'erase', tier: 'tier3', category: 'delete', reason: 'delete_command' },
  { program: 'rd', tier: 'tier3', category: 'delete', reason: 'delete_command' },
  { program: 'unlink', tier: 'tier3', category: 'delete', reason: 'delete_command' },
  { program: 'truncate', tier: 'tier3', category: 'delete', reason: 'delete_command' },
  { program: 'shred', tier: 'tier3', category: 'delete', reason: 'delete_command' },
  { program: 'wipe', tier: 'tier3', category: 'delete', reason: 'delete_command' },

  // Privilege and metadata changes.
  { program: 'chmod', tier: 'tier2', category: 'permissions', reason: 'permission_change' },
  { program: 'chown', tier: 'tier2', category: 'permissions', reason: 'permission_change' },
  { program: 'chattr', tier: 'tier2', category: 'permissions', reason: 'permission_change' },
  { program: 'icacls', tier: 'tier2', category: 'permissions', reason: 'permission_change' },
  { program: 'takeown', tier: 'tier2', category: 'permissions', reason: 'permission_change' },
  { program: 'attrib', tier: 'tier2', category: 'permissions', reason: 'permission_change' },
  { program: 'sudo', tier: 'tier3', category: 'system', reason: 'privilege_escalation' },
  { program: 'runas', tier: 'tier3', category: 'system', reason: 'privilege_escalation' },
  { program: 'doas', tier: 'tier3', category: 'system', reason: 'privilege_escalation' },
  { program: 'su', tier: 'tier3', category: 'system', reason: 'privilege_escalation' },

  // System control: blocked outright.
  { program: 'shutdown', tier: 'tier4', category: 'system', reason: 'system_control' },
  { program: 'reboot', tier: 'tier4', category: 'system', reason: 'system_control' },
  { program: 'halt', tier: 'tier4', category: 'system', reason: 'system_control' },
  { program: 'poweroff', tier: 'tier4', category: 'system', reason: 'system_control' },
  { program: 'systemctl', tier: 'tier4', category: 'system', reason: 'system_control' },
  { program: 'service', tier: 'tier4', category: 'system', reason: 'system_control' },
  { program: 'kill', tier: 'tier4', category: 'system', reason: 'system_control' },
  { program: 'killall', tier: 'tier4', category: 'system', reason: 'system_control' },
  { program: 'pkill', tier: 'tier4', category: 'system', reason: 'system_control' },
  { program: 'taskkill', tier: 'tier4', category: 'system', reason: 'system_control' },
  { program: 'reg', tier: 'tier4', category: 'system', reason: 'system_control' },
  { program: 'regedit', tier: 'tier4', category: 'system', reason: 'system_control' },
  { program: 'netsh', tier: 'tier4', category: 'system', reason: 'system_control' },
  { program: 'sc', tier: 'tier4', category: 'system', reason: 'system_control' },
  { program: 'bcdedit', tier: 'tier4', category: 'system', reason: 'system_control' },
  { program: 'diskpart', tier: 'tier4', category: 'system', reason: 'system_control' },
  { program: 'format', tier: 'tier4', category: 'system', reason: 'system_control' },
  { program: 'mkfs', tier: 'tier4', category: 'system', reason: 'system_control' },
  { program: 'dd', tier: 'tier4', category: 'system', reason: 'system_control' },
  { program: 'crontab', tier: 'tier4', category: 'system', reason: 'system_control' },
  { program: 'schtasks', tier: 'tier4', category: 'system', reason: 'system_control' },
  { program: 'at', tier: 'tier4', category: 'system', reason: 'system_control' },
  { program: 'osascript', tier: 'tier4', category: 'system', reason: 'system_control' },
  { program: 'mshta', tier: 'tier4', category: 'system', reason: 'system_control' },
  { program: 'rundll32', tier: 'tier4', category: 'system', reason: 'system_control' },
  { program: 'regsvr32', tier: 'tier4', category: 'system', reason: 'system_control' },
  { program: 'cscript', tier: 'tier4', category: 'system', reason: 'system_control' },
  { program: 'wscript', tier: 'tier4', category: 'system', reason: 'system_control' },

  // Launching arbitrary applications is outside the workspace.
  { program: 'start', tier: 'tier3', category: 'system', reason: 'launch_outside_workspace' },
  { program: 'open', tier: 'tier3', category: 'system', reason: 'launch_outside_workspace' },
  { program: 'xdg-open', tier: 'tier3', category: 'system', reason: 'launch_outside_workspace' },
]

/** Programs whose path arguments are writes (matters for the policy file). */
export const WRITING_PROGRAMS: readonly string[] = [
  'cp',
  'copy',
  'mv',
  'move',
  'tee',
  'touch',
  'mkdir',
  'md',
  'ln',
  'rm',
  'rmdir',
  'del',
  'erase',
  'rd',
  'unlink',
  'truncate',
  'shred',
  'wipe',
  'tar',
  'sed',
  'chmod',
  'chown',
  'icacls',
  'attrib',
]

/** Git flags that take a separate value and therefore hide the subcommand. */
export const GIT_VALUE_FLAGS: readonly string[] = [
  '-C',
  '-c',
  '--git-dir',
  '--work-tree',
  '--namespace',
  '--exec-path',
]

/** Git flags that let a commit/config value run an arbitrary program. */
export const GIT_INJECTION_FLAGS: readonly string[] = [
  '-c',
  '--exec-path',
  '--upload-pack',
  '--receive-pack',
]

/** Git flags that delete history or working-tree data. */
export const GIT_DELETE_FLAGS: readonly string[] = ['-d', '-D', '--delete', '--prune']

/** Git config flags that make the command a read. */
export const GIT_READ_FLAGS: readonly string[] = [
  '--get',
  '--get-all',
  '--get-regexp',
  '--list',
  '-l',
]

export const PACKAGE_MANAGERS: readonly string[] = ['npm', 'yarn', 'pnpm', 'bun', 'deno']

/** Flags that take a separate value and hide the package subcommand. */
export const PACKAGE_VALUE_FLAGS: readonly string[] = [
  '--registry',
  '--registry-url',
  '--npm-registry',
  '--prefix',
  '--cache',
  '--cwd',
  '--workspace',
  '-w',
  '--loglevel',
  '--omit',
  '--include',
  '--save-prefix',
  '--tag',
  '--otp',
  '--userconfig',
  '--globalconfig',
  '--location',
  '--filter',
]

export const PACKAGE_INSTALL_SUBCOMMANDS: readonly string[] = [
  'install',
  'i',
  'add',
  'ci',
  'update',
  'upgrade',
]

export const PACKAGE_READ_SUBCOMMANDS: readonly string[] = [
  'ls',
  'list',
  'view',
  'info',
  'why',
  'outdated',
  'audit',
]

export const PACKAGE_RUN_SUBCOMMANDS: readonly string[] = ['run', 'run-script', 'test', 't']

/** Project scripts safe to run as a build/test step (tier0). */
export const PACKAGE_SAFE_SCRIPTS: readonly string[] = [
  'test',
  'build',
  'lint',
  'typecheck',
  'check',
  'fmt',
  'format',
  'coverage',
  'test:unit',
  'test:e2e',
  'test:integration',
]

/** A package install is tier0 only when scripts are disabled this way. */
export const INSTALL_SCRIPTS_DISABLED_FLAGS: readonly string[] = [
  '--ignore-scripts',
  '--ignore-scripts=true',
  '--no-scripts',
]

/** Environment switches package managers honour for install scripts. */
export const INSTALL_SCRIPTS_ENV_NAMES: readonly string[] = ['npm_config_ignore_scripts']

/** Registries trusted for a tier0 install. Anything else is tier2. */
export const DEFAULT_PACKAGE_REGISTRIES: readonly string[] = [
  'registry.npmjs.org',
  'registry.yarnpkg.com',
  'registry.yarnpkg.io',
  'registry.deno.land',
  'jsr.io',
]

/** Dependency specifiers that fetch code from git or a URL (tier2). */
export const VCS_OR_URL_DEPENDENCY_MARKERS: readonly string[] = [
  'git+',
  'git:',
  'github:',
  'gitlab:',
  'bitbucket:',
  'ssh:',
  'https:',
  'http:',
]

/** Dependency specifiers that point at local code; the path check applies. */
export const LOCAL_DEPENDENCY_MARKERS: readonly string[] = ['file:', 'link:', 'workspace:', 'portal:']

export const HTTP_SAFE_METHODS: readonly string[] = ['GET', 'HEAD', 'OPTIONS']

/** curl flags that turn the request into a write. */
export const CURL_WRITE_FLAGS: readonly string[] = [
  '-d',
  '--data',
  '--data-raw',
  '--data-ascii',
  '--data-binary',
  '--data-urlencode',
  '--json',
  '-F',
  '--form',
  '-T',
  '--upload-file',
  '--post-data',
  '--post-file',
]

/** curl flags whose next argument is the HTTP method. */
export const CURL_METHOD_FLAGS: readonly string[] = ['-X', '--request']

/** wget flags that turn the request into a write. */
export const WGET_WRITE_FLAGS: readonly string[] = [
  '--post-data',
  '--post-file',
  '--body-data',
  '--body-file',
]

export const WGET_METHOD_FLAGS: readonly string[] = ['--method']

/** curl flags that consume the next token (needed to find the URL). */
export const CURL_VALUE_FLAGS: readonly string[] = [
  '-d',
  '--data',
  '--data-raw',
  '--data-ascii',
  '--data-binary',
  '--data-urlencode',
  '--json',
  '-F',
  '--form',
  '-T',
  '--upload-file',
  '-X',
  '--request',
  '-H',
  '--header',
  '-o',
  '--output',
  '-u',
  '--user',
  '-b',
  '--cookie',
  '-e',
  '--referer',
  '-m',
  '--max-time',
  '--connect-timeout',
  '--retry',
  '-x',
  '--proxy',
  '-A',
  '--user-agent',
  '--url',
]

/** wget flags that consume the next token. */
export const WGET_VALUE_FLAGS: readonly string[] = [
  '--method',
  '--post-data',
  '--post-file',
  '--body-data',
  '--body-file',
  '-O',
  '--output-document',
  '--header',
  '-U',
  '--user-agent',
  '-o',
  '--output-file',
  '-a',
  '--append-output',
  '-P',
  '--directory-prefix',
  '-T',
  '--timeout',
  '-t',
  '--tries',
]

/** env flags that consume the next token. */
export const ENV_VALUE_FLAGS: readonly string[] = ['-u', '--unset', '-C', '--chdir', '-S', '--split-string']

/** xargs flags that consume the next token. */
export const XARGS_VALUE_FLAGS: readonly string[] = ['-I', '-n', '-P', '-L', '-s', '-a', '-E', '-d']

/** node flags that only report the version. */
export const NODE_READ_FLAGS: readonly string[] = ['--version', '-v', '--help', '-h']

/** find flags that delete or execute. */
export const FIND_DANGEROUS_FLAGS: readonly string[] = [
  '-delete',
  '-exec',
  '-execdir',
  '-ok',
  '-okdir',
]

/** tar flags that pipe an archive through another program. */
export const TAR_EXEC_FLAGS: readonly string[] = ['--to-command', '--checkpoint-action']

/** Shell wrappers whose inner command line must be parsed. */
export const NESTED_SHELL_PROGRAMS: readonly string[] = [
  'bash',
  'sh',
  'dash',
  'zsh',
  'cmd',
  'powershell',
  'pwsh',
]

/** Flags that carry the inner command line for a nested shell. */
export const NESTED_SHELL_COMMAND_FLAGS: readonly string[] = ['-c', '/c', '-command']

/** Programs that dump the environment or expose credentials. */
export const CREDENTIAL_PROGRAMS: readonly string[] = ['env', 'printenv', 'set']

export const SECRET_FILE_NAMES: readonly string[] = [
  '.env',
  '.npmrc',
  '.netrc',
  '.pypirc',
  'id_rsa',
  'id_ed25519',
  'id_ecdsa',
  'credentials',
  'credentials.json',
  'secrets.json',
  'secrets.yaml',
  'secrets.yml',
  'kubeconfig',
  'keystore.jks',
  'service-account.json',
]

/** A file whose name starts with one of these (plus a dot suffix) is a secret. */
export const SECRET_FILE_PREFIXES: readonly string[] = ['.env']

export const SECRET_PATH_SEGMENTS: readonly string[] = ['.ssh', '.aws', '.gnupg', '.kube', '.docker']

export const SECRET_ENV_NAMES: readonly string[] = [
  'aws_access_key_id',
  'aws_secret_access_key',
  'aws_session_token',
  'github_token',
  'gh_token',
  'gitlab_token',
  'openai_api_key',
  'anthropic_api_key',
  'stripe_secret_key',
  'stripe_api_key',
  'database_url',
  'h1bot_secret_key',
  'npm_token',
  '_auth_token',
]

/** Environment variables that expand to a directory outside the workspace. */
export const DIRECTORY_ENV_NAMES: readonly string[] = [
  'home',
  'userprofile',
  'homedrive',
  'homepath',
  'appdata',
  'localappdata',
  'temp',
  'tmp',
  'pwd',
  'path',
  'programfiles',
  'programfiles(x86)',
  'programdata',
  'public',
  'onedrive',
]

/** Environment variables that point at an operating-system path (tier4). */
export const SYSTEM_ENV_NAMES: readonly string[] = ['systemroot', 'windir', 'systemdrive']

/** Files that are the policy itself: editing one is tier4. */
export const POLICY_FILE_PATHS: readonly string[] = [
  'packages/safety/src/permissions/risk-tiers.ts',
  'packages/safety/src/permissions/tiered-policy.ts',
  'packages/safety/src/permissions/policy.ts',
  'packages/safety/src/permissions/levels.ts',
  'packages/safety/src/permissions/approval-gate.ts',
  'packages/safety/src/permissions/categories.ts',
  'packages/safety/src/permissions/engine.ts',
  'packages/safety/src/permissions/shell-commands.ts',
  '.h1bot/policy.json',
]

/** Host system directories: touching one is tier4. */
export const SYSTEM_PATH_ROOTS: Readonly<Record<PlatformName, readonly string[]>> = {
  win32: [
    '\\windows',
    '\\program files',
    '\\program files (x86)',
    '\\programdata',
    '\\system volume information',
    '\\$recycle.bin',
    '\\recovery',
    '\\boot',
  ],
  darwin: ['/system', '/library', '/private/etc', '/private/var', '/usr', '/bin', '/sbin', '/dev'],
  linux: ['/etc', '/usr', '/bin', '/sbin', '/boot', '/dev', '/proc', '/sys', '/var', '/root'],
}

/** Stable codes for the audit trail and the UI. */
export const POLICY_CODES = {
  allowAutonomy: 'autonomy_allows_tier',
  allowStandingApproval: 'standing_approval_match',
  askAutonomy: 'autonomy_requires_approval',
  askMandatory: 'mandatory_tier3_approval',
  blockTier4: 'policy_blocked_tier4',
  blockSecretExfiltration: 'policy_secret_exfiltration',
  blockPolicyFileEdit: 'policy_file_edit_denied',
  blockSystemPath: 'policy_system_path_denied',
  blockWorkspaceInvalid: 'policy_workspace_invalid',
  blockInvalidContext: 'policy_invalid_context',
  blockInvalidToolCall: 'policy_invalid_tool_call',
} as const

/** Tool names the policy knows without parsing. `handler` says how to read input. */
export interface ToolRule {
  readonly tool: string
  readonly handler: 'fixed' | 'shell' | 'network'
  readonly tier?: RiskTier
  readonly category: string
  readonly reason: string
}

export const TOOL_RULES: readonly ToolRule[] = [
  { tool: 'read_file', handler: 'fixed', tier: 'tier0', category: 'read', reason: 'read_inside_workspace' },
  { tool: 'list_dir', handler: 'fixed', tier: 'tier0', category: 'read', reason: 'list_inside_workspace' },
  { tool: 'search_text', handler: 'fixed', tier: 'tier0', category: 'read', reason: 'search_inside_workspace' },
  { tool: 'stat_file', handler: 'fixed', tier: 'tier0', category: 'read', reason: 'stat_inside_workspace' },
  { tool: 'write_file', handler: 'fixed', tier: 'tier0', category: 'write', reason: 'workspace_edit' },
  { tool: 'mkdir', handler: 'fixed', tier: 'tier0', category: 'write', reason: 'workspace_edit' },
  { tool: 'move_file', handler: 'fixed', tier: 'tier0', category: 'write', reason: 'workspace_edit' },
  { tool: 'delete_file', handler: 'fixed', tier: 'tier3', category: 'delete', reason: 'delete_without_checkpoint' },
  { tool: 'shell', handler: 'shell', category: 'shell', reason: 'shell_command' },
  { tool: 'network', handler: 'network', category: 'network', reason: 'network_request' },
  { tool: 'browser', handler: 'fixed', tier: 'tier3', category: 'browser', reason: 'browser_control' },
  { tool: 'computer', handler: 'fixed', tier: 'tier3', category: 'system', reason: 'computer_control' },

  { tool: 'draft_message', handler: 'fixed', tier: 'tier1', category: 'message', reason: 'draft_message' },
  { tool: 'draft_email', handler: 'fixed', tier: 'tier1', category: 'message', reason: 'draft_message' },
  { tool: 'draft_reply', handler: 'fixed', tier: 'tier1', category: 'message', reason: 'draft_message' },

  { tool: 'send_message', handler: 'fixed', tier: 'tier2', category: 'message', reason: 'customer_message' },
  { tool: 'send_email', handler: 'fixed', tier: 'tier2', category: 'message', reason: 'customer_message' },
  { tool: 'send_customer_message', handler: 'fixed', tier: 'tier2', category: 'message', reason: 'customer_message' },
  { tool: 'reply_to_customer', handler: 'fixed', tier: 'tier2', category: 'message', reason: 'customer_message' },
  { tool: 'post_comment', handler: 'fixed', tier: 'tier2', category: 'message', reason: 'customer_message' },

  { tool: 'payment', handler: 'fixed', tier: 'tier3', category: 'payment', reason: 'payment' },
  { tool: 'create_payment', handler: 'fixed', tier: 'tier3', category: 'payment', reason: 'payment' },
  { tool: 'pay_invoice', handler: 'fixed', tier: 'tier3', category: 'payment', reason: 'payment' },
  { tool: 'charge_card', handler: 'fixed', tier: 'tier3', category: 'payment', reason: 'payment' },
  { tool: 'transfer_funds', handler: 'fixed', tier: 'tier3', category: 'payment', reason: 'payment' },

  { tool: 'get_secret', handler: 'fixed', tier: 'tier3', category: 'credentials', reason: 'credential_access' },
  { tool: 'read_secret', handler: 'fixed', tier: 'tier3', category: 'credentials', reason: 'credential_access' },
  { tool: 'secrets_get', handler: 'fixed', tier: 'tier3', category: 'credentials', reason: 'credential_access' },
  { tool: 'credential_get', handler: 'fixed', tier: 'tier3', category: 'credentials', reason: 'credential_access' },
  { tool: 'keychain_get', handler: 'fixed', tier: 'tier3', category: 'credentials', reason: 'credential_access' },
]

/** Tool names that are always tier4 regardless of their arguments. */
export const BLOCKED_TOOL_NAMES: readonly string[] = [
  'exfiltrate_secrets',
  'edit_policy',
  'disable_policy',
  'write_system_file',
]
