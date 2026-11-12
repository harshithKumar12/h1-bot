# Vendoring: OpenCode → H1BOT

This document records exactly what was vendored, what was dropped, how the rename was
done, and every behavioural patch. Re-vendoring without re-applying the patch list is a
regression (it restores upstream phone-home behaviour).

## 1. Source

| Field | Value |
|---|---|
| Upstream | https://github.com/anomalyco/opencode |
| Branch | `dev` |
| Commit | `ce8ca3084eacc6b11eac950cf0002a77a547abae` |
| Vendored on | 2026-11-03 |
| License | MIT — original notice kept in `LICENSE` (root and each vendored package) |
| Location | `packages/opencode-core/` |

Method: `scripts/vendor-opencode.sh` clones the upstream repo and copies the tree
without `.git`/`node_modules`. Attribution is recorded in `vendor/UPSTREAM.md`,
`packages/opencode-core/vendor/UPSTREAM.md`, `NOTICE` and `README.md`
("Based on OpenCode (MIT)").

## 2. Keep / drop decisions

### Kept (24 packages)

| Package (after rename) | Why |
|---|---|
| `@h1bot/core` | Agent core: sessions, tools, providers, permissions, model catalog, DB. |
| `@h1bot/server` | Local HTTP/SSE server and route handlers. |
| `@h1bot/sdk` | Composed SDK (client + core + server) used by the harness adapter. |
| `@h1bot/client` | Generated API client (effect + promise) used by app/desktop. |
| `@h1bot/protocol` | HTTP API contracts and codegen inputs. |
| `@h1bot/schema` | Wire/storage schema contracts shared by core, protocol, server, SDK. |
| `@h1bot/plugin` | Plugin API (TUI, GUI, server) — H1BOT extension surface. |
| `@h1bot/plugin-browser` | Browser plugin host used by the desktop UI. |
| `@h1bot/gui-plugins` | Built-in GUI plugins (incl. the updater surface, now gated). |
| `@h1bot/session-ui` | Session timeline components. |
| `@h1bot/ui` | Shared UI library and styles. |
| `@h1bot/theme` | Theme tokens. |
| `@h1bot/app` | Web/renderer application used by the desktop shell. |
| `@h1bot/desktop` (vendored) | Electron desktop framework — reused by `apps/desktop`. |
| `@h1bot/ai` | Provider/LLM transports (AI SDK bridges). |
| `@h1bot/pty` (`process-daemon/npm`) | PTY client package used by core/server. |
| `@h1bot/codemode` | Effect-native confined code execution. |
| `@h1bot/util` | Shared utilities (fs, npm, observability, effect helpers). |
| `@h1bot/http-recorder` | HTTP/WebSocket record/replay used by tests. |
| `@h1bot/httpapi-codegen` | Client code generation from protocol. |
| `@h1bot/patchmark` | Patch tooling used by the agent. |
| `@h1bot/simulation` | Simulation backend used by core/server tests. |
| `@h1bot/script` | Release helper (`pack`, `highlights`, channel/version resolution). Kept because 13 kept packages' `script/pack.ts` import `@h1bot/script/pack`; dropping it leaves broken imports. Its changelog-highlight test and `sst-env.d.ts` were dropped. |
| `@h1bot/stories` | Private, dev-only Solid storybook harness. Kept because `packages/session-ui`'s Playwright component tests (27 specs) import `stories/playwright/{story,config}` by relative path; dropping it leaves them unresolvable. No `build`/`typecheck`/`test` script, so it adds no CI task. |

Top-level files kept: `LICENSE`, `README.md`, `SECURITY.md`, `CHANGELOG.md`,
`CONTRIBUTING.md`, `AGENTS.md`, `package.json` (trimmed), `bun.lock` (regenerated),
`bunfig.toml`, `tsconfig.json`, `turbo.json`, `.oxlintrc.json`, `.editorconfig`,
`.gitattributes`, `.gitignore`, `.gitleaksignore`, `.prettierignore`, `.dockerignore`,
`.h1bot/` (agent skills; renaming produced `.h1bot`), `.husky/`,
`patches/` (external-dependency patches are filename-keyed and must stay),
`script/` (vendored build/release scripts that package scripts reference),
`install` (single-file macOS/Linux CLI installer referenced by
`packages/desktop/src/main/service/desktop-cli.ts` as `install?raw`; see P10),
`vendor/UPSTREAM.md`. Upstream's `.vscode/` and `.zed/` are still on disk for
editing the vendored tree but are editor-local and ignored by the root
`.gitignore`, so they are not committed.

### Dropped

| Removed | Reason |
|---|---|
| `packages/console/app`, `packages/console/resource` | Upstream cloud console (accounts/orgs/billing UI). H1BOT has its own `apps/api`. |
| `packages/stats` | Upstream analytics app. |
| `packages/web` | Upstream marketing site. H1BOT builds `apps/web`. |
| `packages/cli`, `packages/tui` | Upstream CLI and terminal UI. H1BOT ships a desktop app only. |
| `packages/plugins`, `packages/function` | Unused extension bundles. |
| `packages/posts` | Upstream blog/content tooling. |
| `packages/latex`, `packages/merman` | Specialised renderers not needed by H1BOT. |
| `packages/identity` | Empty upstream package (no `package.json`). |
| `packages/effect-drizzle-sqlite` | Empty upstream package (no `package.json`). |
| `services/{changelog,files,update,www}` | Upstream hosted services, including the update feed and marketing site. |
| `sdks/vscode` | VS Code extension. |
| `salesforce/`, `infra/`, `nix/`, `specs/`, `perf/` | Enterprise deployment, SST infra, Nix packaging, specs, perf harness. |
| `.github/` (upstream CI, issue templates, release actions) | H1BOT uses its own CI. |
| `flake.nix`, `flake.lock`, `sst.config.ts`, `sst-env.d.ts` | Nix/SST infrastructure. |
| `README.<locale>.md`, `screenshot-uk.png` | Translated upstream READMEs and marketing screenshot. |
| `patches/install-korean-ime-fix.sh` | Upstream developer convenience script: it shallow-clones the upstream fork, edits `packages/opencode/src/cli/cmd/tui/...` and rebuilds the CLI. None of those paths exist after the trim, and nothing references it. It was also the last file carrying `OPENCODE_` identifiers. The `patches/*.patch` files are kept — they are bun patch files referenced by `package.json`. |

## 3. Rename

Script: `scripts/rename-to-h1bot.cjs` (run from the repo root; `--dry` supported).

- **Manifests are transformed structurally** (parsed JSON, not text): `name`,
  `version` (all set to `0.0.0`), dependency keys, `bin` keys, `description`,
  `keywords`, `scripts`. `peerDependenciesMeta` keys are handled too (one was fixed
  by hand: `@opencode/theme` → `@h1bot/theme`).
- **Text files use ordered, curated rules**: `@opencode/` → `@h1bot/`,
  `OPENCODE` → `H1BOT`, `.opencode` → `.h1bot`, `OpenCode` → `H1BOT`,
  `Opencode` → `H1Bot`, `opencode` → `h1bot`.
- **Upstream attribution is protected** with sentinels: `github.com/anomalyco/opencode`,
  `anomalyco/opencode`, `opencode.ai`, `opencode.com`, `opencode.dev`,
  `opencode.org`, `opencode-ai`, `api.opencode.ai`. These stay intact on purpose.
- **Excluded**: all lockfiles, `LICENSE`, `vendor/` (UPSTREAM.md), `patches/`,
  binaries, and files over 1.5 MB. Path segments containing `opencode` are renamed
  bottom-up.

Post-rename adjustments required by the registry:

- `packages/core` and `packages/server` depend on the local workspace PTY package:
  `"@h1bot/pty": "workspace:*"`.
- The trimmed root `package.json` keeps `"@h1bot/script": "workspace:*"` in
  `devDependencies`. Bun only links a workspace package into `node_modules` when a
  manifest depends on it, and 13 packages' `script/pack.ts` import
  `@h1bot/script/pack` (type-only usage is not enough).
- `packages/process-daemon/npm` keeps the **published upstream binary** names in
  `optionalDependencies` (`@opencode/pty-<platform>@0.4.0`): these are third-party
  prebuilt binaries on npm, not workspace packages, and renaming them breaks
  install. The local package itself is `@h1bot/pty` and its bin is `h1bot-pty`.
- **The PTY wrapper resolves the published upstream platform packages.** Two
  names were rewritten by the generic rules:
  - `npm/index.js` and `script/npm-packages.mjs` build the package name from a
    variable (`` `@opencode/pty-${suffix}` ``), so the eight literal `PROTECT`
    entries never matched it. A clean install looked for
    `@h1bot/pty-win32-x64`, which does not exist, and the entry threw at import.
  - `npm/index.js` looked for `bin/h1bot-pty(.exe)`, but the published package
    ships `bin/opencode-pty(.exe)`. The rename applied to the executable name too,
    so even a resolved package pointed at a missing file.

  Decision: both files describe the *published* upstream artifacts, not this
  repo's own `h1bot-pty` build, so they are in the renamer's `SKIP_TEXT` list and
  stay byte-identical to upstream. The H1BOT names stay where they belong:
  `npm/bin/h1bot-pty.js` (our CLI wrapper), `npm/package.json` (name
  `@h1bot/pty`, bin `h1bot-pty`, upstream `optionalDependencies`) and the Rust
  crate. The `@opencode/pty-` prefix in `PROTECT` guards any other runtime-built
  platform name; the eight literals protect the manifest dependency keys, which
  are matched exactly. `script/npm-packages.mjs` is upstream release tooling that
  publishes those platform packages; H1BOT does not publish them, only consumes
  the published `@opencode/pty-*` binaries, so it stays as reference and is not
  part of the H1BOT build. Manifest `bin` keys now run through the same text
  transform as everything else, so `opencode-pty` becomes `h1bot-pty` instead of
  staying stale beside a renamed file.

  This is a manifest and renamer fix, not a local workaround: no junction, link or
  patched `node_modules` is needed, and the earlier local junction under
  `packages/process-daemon/npm/node_modules/@h1bot/` was only a symptom of the
  bug and is gone. That path was already covered by
  `packages/opencode-core/.gitignore` (`node_modules`), and the root `.gitignore`
  already covers the `.vendor-tmp/` and `.upstream-opencode/` scratch dirs, so no
  ignore rules change. Verified by cloning to a clean directory and running
  `bun install` (§8).
- `packages/plugin/package.json` `peerDependenciesMeta` key fixed manually.
- `@brendonovich/vite-plugin-opencode` and `opencode-gitlab-auth` are third-party npm
  packages and keep their published names. They are in the renamer's `PROTECT` list.
  Two places were missed on the first pass and had to be repaired by hand: the import
  in `packages/desktop/script/picker.ts` (`vite-plugin-h1bot`, which broke every
  desktop build) and the two entries in `bunfig.toml`'s `minimumReleaseAgeExcludes`.
- `packages/ai/package.json` `exports` keys are path segments. The rename pass now
  transforms path-bearing manifest fields (`main`, `module`, `types`, `typesVersions`,
  `browser`, `files`, `exports`, `imports`, string `bin`) as well as dependency keys,
  so `./providers/opencode` became `./providers/h1bot`. Before that fix `core` failed
  with `TS2307: Cannot find module '@h1bot/ai/providers/h1bot/decisions'`.
- **Git symlinks became regular files.** Upstream commits 13 files under
  `packages/app/{public,src}` as mode `120000` symlinks into `packages/ui`. Git for
  Windows materialised them as unresolvable junctions (0 bytes, `EACCES` on read).
  Each was replaced with a copy of its target's bytes (same content, mode `100644`),
  so the tree builds on Windows without developer mode. Upstream keeps them as
  symlinks; a re-vendor on Linux/macOS leaves them as symlinks and this note does not
  apply. Link → target: `public/*` → `ui/src/assets/favicon/*` (or
  `ui/src/assets/images/*`), `src/custom-elements.d.ts` → `ui/src/custom-elements.d.ts`.

Result: no `@opencode/*` workspace package names remain. The only `opencode` strings
left are upstream attribution (URLs, repository fields, LICENSE), third-party package
names, and two kinds of file the renamer deliberately does not rewrite:

- `patches/*.patch` — bun patches are keyed by filename and must stay byte-identical,
  so `@silvia-odwyer%2Fphoton-node@0.3.4.patch` still patches a `__OPENCODE_PHOTON_WASM_PATH`
  global inside that dependency.
- `packages/process-daemon/*.rs` — the Rust PTY supervisor was outside the renamer's
  text-extension list. Its remaining identifiers are build/test knobs only
  (`OPENCODE_ZIG_CPU`, `OPENCODE_PTY_FIXTURE_ADDRESS`, `OPENCODE_PTY_RESIZE_TEST_CHILD`);
  none is a user-facing environment variable. Rename them in a follow-up if the Rust
  crate is ever published under H1BOT.

## 4. Behavioural patches (phone-home removal)

Every patch is minimal and defaults to **off/offline**. Each can be re-enabled
intentionally with the environment variable noted.

| # | File | Change | Opt-in |
|---|---|---|---|
| P1 | `packages/core/src/models-dev.ts` | Model catalog no longer fetches `https://models.opencode.ai` by default. The bundled snapshot (`packages/core/src/models-dev/snapshot.txt`, 8.2 MB) is used at boot; `refresh()` and the 5-minute poll only run when fetching is enabled. | `H1BOT_MODELS_URL` or `{ url }` / `{ fetch: true }` option |
| P2 | `packages/core/src/plugin/update.ts` | Plugin update checks return `false` without touching the npm registry (the supervisor calls this on boot and every 24 h). | `H1BOT_PLUGIN_UPDATES=1` |
| P3 | `packages/gui-plugins/src/updater/main.ts` | Desktop auto-updater is disabled even in packaged builds, so no request goes to the upstream release feed. The menu item stays disabled. | `H1BOT_UPDATES=1` |
| P4 | `packages/core/src/plugin/provider.ts` | The upstream Console provider (device login + remote config from `opencode.ai/console/api/v2/config` + hosted web search) is not registered. H1BOT is bring-your-own-key. | `H1BOT_CONSOLE=1` |
| P5 | `packages/ui/vite.config.ts` | Provider icon generation no longer fetches `models.opencode.ai` during dev/build; icons are committed under `src/assets/icons/provider/`. | `H1BOT_MODELS_URL` |
| P6 | `packages/desktop/src/renderer/platform/notifications.ts` | Native notifications no longer load a remote favicon (`opencode.ai/favicon-96x96-v3.png`); the OS uses the app icon. | — |
| P7 | `packages/app/src/runtime/platform/web.ts` | Web notifications no longer load the same remote favicon; the browser default is used. | — |
| P8 | `packages/ui/src/data-display/project-avatar/project-avatar.tsx` | Removed the hard-coded `https://opencode.ai/favicon.svg` avatar for upstream project IDs; the generated avatar is used. Test updated to match. | — |
| P9 | `packages/desktop/script/build.ts` | Removed the dev/beta fallback that ran `bun install @opencode/cli-<target>@dev` from the public npm registry. S0 vendors no CLI package (`packages/cli`/`packages/tui` are dropped), so that install could only 404 under the `@h1bot` names. A desktop build now bundles a CLI only when `packages/cli/dist` holds one; otherwise it builds the UI and logs a warning. `prod` still fails loudly. `script/dev.ts --download-server <version>` keeps the download helper as an explicit, human-typed action, but it needs a published `@h1bot/cli-*` package to point at. S9 owns packaging and the runtime binary. | build the CLI first, or ship the binary in S9 packaging |
| P10 | `install` | Restored because `desktop-cli.ts` imports it as raw text and bundles it into the app. Branded to H1BOT (`APP=h1bot`, `~/.h1bot/bin`, `H1BOT Installer`) and the `opencode2` legacy shim removed. The download branch is replaced with an explicit error: it used to query `opencode.ai/update/api/latest/cli/npm` and download `@opencode/cli-*` tarballs from the npm registry, and H1BOT publishes neither. The desktop always invokes the script with `--binary`, so the copy-from-local-file path is the only one that runs. | — |

Left intentionally inert / user-initiated:

- **Share links**: the upstream share service lived in the dropped `services/share`
  and `packages/console`; no `share` route, client call or UI remains. The `share`
  config field still parses (schema compatibility) but nothing consumes it.
- **Telemetry**: OTLP is opt-in only (`OTEL_EXPORTER_OTLP_ENDPOINT`); there is no
  PostHog/Segment/Amplitude client in the vendored tree. Sentry in
  `packages/app/vite.config.ts` requires `SENTRY_AUTH_TOKEN` + org + project and is
  therefore off by default.
- **Update feed metadata**: `packages/desktop/electron-builder.config.ts` still
  contains upstream publish URLs; they are only read when the gated updater is
  enabled. S9 owns packaging and will replace them.
- **`https://opencode.ai/config.json` `$schema`**: an editor convenience URL in the
  generated schema, not a runtime request. Kept for compatibility.
- **Web search / integrations / MCP**: only run when the user configures them.

## 5. Deviations from the kit layout

1. **`packages/opencode-core` is a nested, self-contained bun workspace.** It is not
   listed in the root `package.json` workspaces. Reason: upstream pins an exact Bun
   version, its own catalog and patched dependencies, and hoisting it into the root
   workspace causes nested-lockfile and native-dependency conflicts. The root
   workspace lists only H1BOT packages (`apps/*`, `packages/contracts`,
   `packages/design-tokens`, `packages/runtime`, `packages/harness-adapter`,
   `packages/safety`, `packages/runtime-server`, `packages/automation`).
2. **`apps/desktop` is a scaffold, not a fork of `packages/opencode-core/packages/desktop`.**
   The vendored Electron desktop is kept as-is (framework preserved) and will be
   consumed/wrapped by S3/S9. `apps/desktop` currently holds the package boundary,
   README and stub.
3. **Versions are `0.0.0` everywhere**, including the vendored workspace packages,
   per the session brief. The local `@h1bot/pty` workspace is therefore referenced
   with `workspace:*` rather than `0.4.0`.
4. **`scripts/`** at the repo root holds H1BOT tooling (`vendor-opencode.sh`,
   `rename-to-h1bot.cjs`, `scaffold-packages.cjs`, `scope-tsconfig.cjs`), separate
   from the vendored `packages/opencode-core/script/`.

## 6. Pricing reconciliation

`docs/PRD.md` and `docs/ARCHITECTURE.md` are authoritative:

- 10-day trial
- Free: 2 bots
- Monthly: ₹299, 10 bots
- Yearly: ₹2599, 50 bots

`docs/design.md` still contains older marketing copy ("7 days", "10 bots"). The
contracts encode the PRD values (`PLAN_CATALOG` in `packages/contracts`). **S1 must
reconcile the website copy with the PRD, not the reverse.**

## 7. Verification

Root H1BOT workspace (bun 1.4.4, Windows):

| Command | Result |
|---|---|
| `bun install` | OK |
| `bun run lint` | exit 0 |
| `bun run typecheck` | exit 0 (10/10 packages) |
| `bun run build` | exit 0 (10/10 packages) |
| `bun run test` | exit 0 (31 tests: contracts 17, design-tokens 4, 10 smoke) |

Vendored workspace (`packages/opencode-core`): see §8 for the install/build record.

## 8. Vendored build record

Measured on the S0 machine: Windows 11, bun 1.4.4, the catalog TypeScript (6.0.2,
via `@typescript/native`), 7.8 GB RAM with 1.7–2.6 GB free, and a 22.2 GB commit
limit of which ~2.2 GB was free. Every row is an observed exit code.

| Step | Command | Result |
|---|---|---|
| Install | `bun install` in `packages/opencode-core` | exit 0 — 1284 packages, `bun.lock` regenerated (427 103 bytes). Cold run 1978 s; later incremental runs 11–165 s. The four `patches/*.patch no longer applies` warnings are expected: those dependencies are not installed at the pinned versions. |
| Install, clean clone (S0d) | `git clone` the repo to `D:\Temp\h1bot-clean-final`, then `bun install` in `packages/opencode-core` | exit 0 — 1293 packages, 107 s with the warm bun cache; no junction, link or manual `node_modules` repair (the only package-local `node_modules` entry is `@opencode`). In the same clone, `bun -e "import('./packages/process-daemon/npm/index.js')"` prints `binaryPath = …\@opencode\pty-win32-x64\bin\opencode-pty.exe` and `exists = true`. `bun install` rewrites the tracked `bun.lock` in the clone, as it does in-tree. |
| Typecheck | `bun turbo typecheck:tsc --concurrency=1`, `GOGC=50 GOMEMLIMIT=3500MiB` | exit 0 — **20/20 tasks**, 2 m 11 s. |
| Build, whole workspace | `bun turbo build --concurrency=1` | **11 of 13 tasks pass.** `@h1bot/core#build` aborts inside `bun tsc` with `fatal error: runtime: VirtualAlloc of 8192 bytes failed with errno=1455` — the Go runtime hit the Windows commit limit, not a TypeScript diagnostic. The run stops there, so `@h1bot/desktop#build` is never reached. |
| Build, `core` alone through turbo | `bun turbo build --filter=@h1bot/core --concurrency=1`, `GOGC=50 GOMEMLIMIT=1800MiB GOMAXPROCS=2` | exit 0 — 34 s, no cache hit. |
| Build, `core` directly | `bun run build` in `packages/core` | exit 0 — 1 426 files, 12.9 MB in `dist` (declarations plus the Bun bundle). |
| Build, desktop (`@h1bot/desktop`) | `bun run build` in `packages/desktop`, default `dev` channel | `out/main` (649 files, 2.6 MB) and `out/preload` are written. The renderer step then aborts: `memory allocation of 1096704 bytes failed` from lightningcss/rolldown, and a rerun through Node with `--max-old-space-size=1200` dies with `0xC0000409` at the same point. Same commit-limit class as `core`. |
| Build, desktop renderer cross-check | `@h1bot/app#build` inside the same `turbo build` run | exit 0 — the identical Solid renderer bundles through Vite. The renderer code is not the difference; electron-vite's renderer pass is. |
| Build, desktop packaging | `bun run pack` | not attempted. It needs the CLI binary that S9 supplies; `install` and the `--binary` path are ready. |

Reading the two failures:

- Both are machine limits, not code defects. `core` passes through turbo when it is the
  only task, and directly via `bun run build`. Emitting declarations for `core` is the
  single heaviest step in the tree; with turbo's other bookkeeping alive it needs more
  commit charge than this box has. The desktop renderer dies the same way, inside
  lightningcss/rolldown, after `main` and `preload` have already been written.
- The desktop renderer is the only build output not produced here. The identical Solid
  renderer bundles successfully as `@h1bot/app` in the same run, so the code is fine and
  electron-vite's renderer pass is simply heavier than this box can take alongside a
  browser. A CI runner with 16 GB RAM (or a normal 8 GB box with nothing else open) has
  enough for both.
- The default `--concurrency=3` fails harder, on `core` **and** `app`, because turbo
  then runs two `tsc -b` processes at once. Use `--concurrency=1` here.
- Local `typecheck` scripts use `bun check`, which on this box reports
  `TS5083: Cannot read file '…\.bun\…'` for files that are perfectly readable
  (nested Bun store paths). Upstream documents `typecheck:tsc` as the source of
  truth, and every result above uses it.
- Two defects had to be fixed before any of this could pass, both recorded in §3:
  the `@h1bot/ai` `exports` keys, and the 13 git symlinks that Windows materialised
  as unresolvable junctions. Three more surfaced only once the desktop build was
  attempted, one per stage: the renamed `@brendonovich/vite-plugin-h1bot` import in
  `packages/desktop/script/picker.ts` (config load), the missing `install` file that
  `desktop-cli.ts` imports as raw text (main bundle), and the upstream CLI download
  in `script/build.ts` (P9). Each is fixed and recorded.
- `dist/`, `.turbo/` and `*.tsbuildinfo` are gitignored in the vendored tree; build
  output is never committed.

## 9. Harness adaptation (HX1–HX16): no new vendored patch

- **OpenCode's interactive permission UI is disabled, not removed.** The vendored
  core is started with a permissive ruleset
  (`packages/harness-adapter/src/core/embedded-host.ts`: `permissions: [{ action: '*',
  resource: '*', effect: 'allow' }]`) so it never prompts. Enforcement happens in
  the adapter's own plugin: `createPermissionPlugin` registers
  `tool.hook('execute.before')` and throws unless H1bot's policy allows the call
  (`packages/harness-adapter/src/permission-plugin.ts`,
  `src/permission-gate.ts`). A throwing `execute.before` prevents the tool body
  from running, so a deny cannot be bypassed by the model.
- **Why no patch:** the plugin hook is a supported upstream extension point. A
  patch would have to be re-applied on every re-vendor, and `docs/VENDORING.md`
  §4 exists to keep that list short.
- **Additive adapter work is not a patch:** `packages/harness-adapter/src/context`
  (compaction and progress), the model-call audit and the approval pause live in
  H1bot packages that import the core through `HarnessPort`; nothing under
  `packages/opencode-core` changes for the adaptation.
- **One caveat, stated honestly:** the core still executes a tool body when the
  plugin allows it. Filesystem containment is enforced by H1bot's bounded
  workspace and the per-bot sandbox, not by the vendored core. Stronger
  isolation (containers/VMs) is a later `SandboxPort` backend; see
  `packages/sandbox/README.md`.

