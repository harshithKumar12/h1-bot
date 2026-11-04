# Upstream

H1BOT vendors the OpenCode agent harness (MIT). This file records exactly what was
vendored and where the pristine source lives.

- Source: https://github.com/anomalyco/opencode.git
- Branch: `dev`
- Commit: `ce8ca3084eacc6b11eac950cf0002a77a547abae`
- License: MIT (see `LICENSE`; the original copyright notice is preserved)
- Vendored on: 2026-11-03
- Vendored into: `packages/opencode-core/`
- Method: `scripts/vendor-opencode.sh` (clone + copy, `.git` and `node_modules` excluded)

`packages/opencode-core/vendor/UPSTREAM.md` is the identical record kept next to
the vendored tree. Do not rewrite the commit hash or the source URL when renaming.

To re-vendor a newer upstream commit:

```bash
bash scripts/vendor-opencode.sh packages/opencode-core   # clones upstream `dev` HEAD
node scripts/rename-to-h1bot.cjs packages/opencode-core
```

The script always clones the `dev` branch at its current HEAD and writes the new
SHA here; it takes a target directory, not a commit.

Then re-apply the patches listed in `docs/VENDORING.md` and re-run the vendored
build. Never let a re-vendor silently drop the phone-home patches.
