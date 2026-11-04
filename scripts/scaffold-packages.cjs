#!/usr/bin/env node
/**
 * Scaffold the H1BOT monorepo stub packages (S0, Wave 0).
 * Idempotent: skips any directory that already has a package.json.
 * Run from repo root: `node scripts/scaffold-packages.cjs`
 */
const fs = require('node:fs')
const path = require('node:path')

const root = process.cwd()

const packages = [
  {
    dir: 'apps/web',
    name: '@h1bot/web',
    owner: 'S1',
    title: 'Website (apps/web)',
    purpose:
      'Public marketing website and auth surface: landing, features, pricing, download, docs, account, device authorization, post-download. It NEVER executes tasks.',
    items: 'W1–W8',
  },
  {
    dir: 'apps/api',
    name: '@h1bot/api',
    owner: 'S2',
    title: 'Control-plane API (apps/api)',
    purpose:
      'Accounts, device pairing, entitlement, logout, billing webhook and download links on Postgres with forward-only migrations. Implements the OpenAPI in @h1bot/contracts.',
    items: 'A1–A9',
  },
  {
    dir: 'apps/desktop',
    name: '@h1bot/desktop-app',
    owner: 'S3 (shell by S9)',
    title: 'Desktop app (apps/desktop)',
    purpose:
      'Desktop application. Reuses the vendored Electron desktop from packages/opencode-core (framework preserved); S3 owns renderer UI, S9 owns packaging. UI talks to the runtime only through RuntimePort.',
    items: 'D1–D14, G1, G2 (UI side)',
    extra: {
      h1bot: {
        reuses: '@h1bot/desktop (vendored in packages/opencode-core)',
        framework: 'Electron',
      },
    },
  },
  {
    dir: 'packages/runtime',
    name: '@h1bot/runtime',
    owner: 'S4',
    title: 'Durable runtime (packages/runtime)',
    purpose:
      'Durable runner on local SQLite: task state machine, per-step checkpoints, restart recovery, retries with caps, timeouts, cancellation, idempotency, error classification, lease ownership, todo-list driver, revert from checkpoints.',
    items: 'G1–G3, G5, G7–G11, R1–R10, R12–R14',
  },
  {
    dir: 'packages/harness-adapter',
    name: '@h1bot/harness-adapter',
    owner: 'S5',
    title: 'Harness adapter (packages/harness-adapter)',
    purpose:
      'Thin HarnessPort adapter over the vendored OpenCode core (packages/opencode-core). The ONLY code that imports vendored internals. First provider: DeepSeek V4.1 Flash via OpenAI-compatible endpoint, key from SecretsPort.',
    items: 'H1–H6',
  },
  {
    dir: 'packages/safety',
    name: '@h1bot/safety',
    owner: 'S6',
    title: 'Safety, secrets, local API guard (packages/safety)',
    purpose:
      'Permission engine in front of every tool call, bounded workspace, human-approval gate, OS-backed SecretsPort (Windows Credential Manager / macOS Keychain), redaction, and the local API guard (per-launch token, host allow-list, origin + fetch-metadata checks, CSP, frame protection).',
    items: 'P1–P15, R10 (workspace side)',
  },
  {
    dir: 'packages/runtime-server',
    name: '@h1bot/runtime-server',
    owner: 'S7',
    title: 'Local runtime server (packages/runtime-server)',
    purpose:
      'Loopback-only HTTP/SSE server wiring the desktop UI to the runtime, harness adapter and safety. Single-instance lock, lease ownership, stale-process recovery, event history, diagnostics.',
    items: 'H7, G4, G6–G8, G11, R11–R13, V1–V4, A7',
  },
  {
    dir: 'packages/automation',
    name: '@h1bot/automation',
    owner: 'S8',
    title: 'Automation, MCP, templates, triggers (packages/automation)',
    purpose:
      'Paid-plan automation manager: triggers, workflows, agents, execution engine over the durable runner + permission engine + human approval. MCP tool hosting, templates, plan gating via EntitlementPort.',
    items: 'X1–X10, M1–M3, P16',
  },
]

const tsconfig = JSON.stringify(
  {
    extends: '../../tsconfig.base.json',
    compilerOptions: { rootDir: '.', noEmit: true },
    include: ['src/**/*.ts', 'test/**/*.ts'],
  },
  null,
  2,
)

function writeIfAbsent(file, content) {
  if (fs.existsSync(file)) {
    console.log(`skip (exists): ${path.relative(root, file)}`)
    return
  }
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, content)
  console.log(`wrote: ${path.relative(root, file)}`)
}

for (const pkg of packages) {
  const dir = path.join(root, pkg.dir)
  const manifest = {
    name: pkg.name,
    version: '0.0.0',
    private: true,
    type: 'module',
    description: pkg.purpose,
    license: 'MIT',
    main: 'src/index.ts',
    module: 'src/index.ts',
    types: 'src/index.ts',
    exports: { '.': './src/index.ts' },
    scripts: {
      build: 'tsc -p tsconfig.json',
      typecheck: 'tsc -p tsconfig.json',
      test: 'bun test',
      lint: 'oxlint src test',
    },
    h1bot: { owner: pkg.owner, items: pkg.items, ...(pkg.extra?.h1bot ?? {}) },
  }

  writeIfAbsent(path.join(dir, 'package.json'), JSON.stringify(manifest, null, 2) + '\n')
  writeIfAbsent(path.join(dir, 'tsconfig.json'), tsconfig + '\n')

  const readme = `# ${pkg.title}

- **Owner session:** ${pkg.owner}
- **Checklist items:** ${pkg.items}

## Purpose
${pkg.purpose}

## Status
Stub created by **S0** in Wave 0. No feature code yet: this package exists so the
workspace resolves and other sessions can run \`build\`, \`test\` and \`typecheck\`
against it. Implement the checklist items above; do not edit root config or
\`packages/contracts\` (file a request in \`docs/CONTRACT-REQUESTS.md\` instead).

## Commands
\`\`\`bash
bun run --filter ${pkg.name} build
bun run --filter ${pkg.name} typecheck
bun run --filter ${pkg.name} test
\`\`\`
`
  writeIfAbsent(path.join(dir, 'README.md'), readme)

  const indexTs = `/**
 * ${pkg.name} — owns: ${pkg.owner}.
 * Stub created by S0 (Wave 0). Replace with the real implementation.
 */
export const PACKAGE = '${pkg.name}'
export const OWNER = '${pkg.owner}'

export function describe(): string {
  return \`\${PACKAGE} (owner: \${OWNER})\`
}
`
  writeIfAbsent(path.join(dir, 'src/index.ts'), indexTs)

  const smoke = `import { describe, expect, test } from 'bun:test'
import { PACKAGE, describe as describePkg } from '../src/index.js'

describe('${pkg.name} stub', () => {
  test('exposes its package name', () => {
    expect(PACKAGE).toBe('${pkg.name}')
    expect(describePkg()).toContain('${pkg.name}')
  })
})
`
  writeIfAbsent(path.join(dir, 'test/smoke.test.ts'), smoke)
}

console.log('\nScaffold complete.')
