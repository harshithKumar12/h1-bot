#!/usr/bin/env bun
import { $ } from "bun"
import { exists } from "node:fs/promises"
import path from "node:path"
import { copyBuiltCliToResources, getCurrentCli, resolveChannel } from "./utils"
import { verifyBundles } from "./verify-bundles"

// Prepares resources/ (icons, metainfo, the bundled CLI) for H1BOT_CHANNEL and builds the app into out/.
// The CLI comes from ../cli/dist when it holds the target. H1BOT vendors no CLI package, so a
// checkout without a built CLI produces a desktop UI build with no bundled runtime binary; S9
// owns packaging and supply of that binary. The upstream dev/beta download path is disabled: it
// fetched @opencode/cli-* from the public npm registry, which does not exist under H1BOT's names.
const dir = path.resolve(import.meta.dir, "..")

const cli = path.resolve(dir, "../cli/dist")

const channel = resolveChannel()

process.chdir(dir)

await $`bun ./script/copy-icons.ts ${channel}`

await $`bun ./script/copy-metainfo.ts ${channel}`

const built = await exists(path.join(cli, getCurrentCli().package.replace("@h1bot/", "")))

if (channel === "prod" && !built)
  throw new Error(`Production desktop builds bundle the CLI from ${cli}; build it first`)

if (built) await copyBuiltCliToResources(cli)

if (!built) console.warn(`No built CLI at ${cli}; building the desktop UI without a bundled CLI binary`)

await $`bunx electron-vite build`

await verifyBundles(path.join(dir, "out"))
