import { existsSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Configuration } from 'electron-builder'
import { channelConfig, resolveChannel } from './src/shell/channels'

/**
 * Installer configuration for both platforms (K1, K2) and the update feed
 * (K4). The channel decides the bundle id, product name, feed directory and
 * whether update signatures are enforced; `H1BOT_CHANNEL` defaults to `dev`, so
 * a local `bun run package` can never masquerade as a prod build.
 *
 * Code-signing material is never in this file. electron-builder reads it from
 * the environment (`CSC_LINK`, `CSC_KEY_PASSWORD`, plus `APPLE_*` for
 * notarization); `scripts/notarize.mjs` skips cleanly when they are absent.
 */

const packageDir = path.dirname(fileURLToPath(import.meta.url))
const channel = resolveChannel(process.env.H1BOT_CHANNEL)
const config = channelConfig(channel, process.env)
const publishUrl = config.updateUrl ?? 'https://updates.h1bot.app/dev'

/**
 * Use the generated per-platform icons when `bun run icons` has produced them;
 * otherwise keep the checked-in PNG placeholder so packaging still works. The
 * icon script fails (and writes nothing) until `assets/brand/app-icon.png`
 * exists.
 */
const resource = (name: string): string => path.join(packageDir, 'resources', name)
const iconPng = 'resources/icon.png'
const winIcon = existsSync(resource('icon.ico')) ? 'resources/icon.ico' : iconPng
const macIcon = existsSync(resource('icon.icns')) ? 'resources/icon.icns' : iconPng

const installer: Configuration = {
  appId: config.appId,
  productName: config.productName,
  copyright: `Copyright © ${new Date().getFullYear()} H1bot`,

  // `h1bot-0.0.0-win-x64.exe` / `h1bot-0.0.0-mac-universal.dmg`: the website's
  // /downloads endpoint points at these exact names (see apps/desktop/RELEASE.md).
  artifactName: 'h1bot-${version}-${os}-${arch}.${ext}',

  directories: {
    output: 'dist/installers',
    buildResources: 'resources',
  },

  // The renderer bundle, the compiled shell modules, the two handwritten shell
  // entrypoints and the startup-error page. Production dependencies
  // (electron-updater) are added by electron-builder automatically; dev
  // dependencies are never packaged.
  files: [
    'dist/renderer/**/*',
    'dist/shell/**/*',
    'src/shell/main.mjs',
    'src/shell/preload.cjs',
    'src/shell/startup-error.html',
    'package.json',
    '!**/*.map',
  ],
  /**
   * The local runtime server (S9): the Bun runtime plus the bundled server, the
   * vendored SDK and the native PTY packages, built by `scripts/build-runtime.mjs`.
   * It lands outside the asar because the runtime must load files through its
   * own resolver beside itself; `<install>/resources/runtime` at run time.
   *
   * `node_modules` is listed explicitly: electron-builder's default filters drop
   * that directory name from `extraResources`, and the external packages (the
   * PTY native library pair and `ws`) must ship as real files next to it.
   */
  extraResources: [
    {
      from: 'build/runtime',
      to: 'runtime',
      filter: ['**/*', '!**/*.map'],
    },
    {
      from: 'build/runtime/node_modules',
      to: 'runtime/node_modules',
      filter: ['**/*'],
    },
    // The sidecar serves the built UI on `/`; a spawned process cannot read the
    // asar, so the same files also ship as real files beside it.
    {
      from: 'dist/renderer',
      to: 'renderer',
      filter: ['**/*', '!**/*.map'],
    },
  ],
  extraMetadata: {
    main: 'src/shell/main.mjs',
  },
  asar: true,
  npmRebuild: false,

  // Browser → app hand-off (K3). The installer writes the protocol handler on
  // Windows and macOS; the main process also registers it at runtime for dev.
  protocols: [{ name: config.productName, schemes: ['h1bot'] }],

  publish: {
    provider: 'generic',
    url: publishUrl,
    channel: config.updateChannel,
  },

  win: {
    target: [{ target: 'nsis', arch: ['x64'] }],
    icon: winIcon,
    // Matches the API's default `H1BOT_DOWNLOAD_WINDOWS_FILE` shape.
    artifactName: 'h1bot-${version}-windows-${arch}.${ext}',
    // Prod/beta updates must carry a signature from the same publisher. Dev
    // builds are unsigned on purpose, so verification stays off there.
    verifyUpdateCodeSignature: channel !== 'dev',
  },

  nsis: {
    oneClick: false,
    perMachine: false,
    allowToChangeInstallationDirectory: true,
    createDesktopShortcut: true,
    createStartMenuShortcut: true,
    shortcutName: config.productName,
    include: path.join(packageDir, 'resources', 'installer.nsh'),
    deleteAppDataOnUninstall: false,
    runAfterFinish: true,
  },

  mac: {
    category: 'public.app-category.productivity',
    icon: macIcon,
    artifactName: 'h1bot-${version}-macos-${arch}.${ext}',
    target: ['dmg', 'zip'],
    hardenedRuntime: true,
    gatekeeperAssess: false,
    entitlements: 'resources/entitlements.mac.plist',
    entitlementsInherit: 'resources/entitlements.mac.plist',
    // `scripts/notarize.mjs` (afterSign) runs notarytool with the APPLE_* env
    // placeholders, so builder's own notarization stays off.
    notarize: false,
  },

  dmg: {
    title: '${productName} ${version}',
    contents: [
      { x: 140, y: 220 },
      { x: 400, y: 220, type: 'link', path: '/Applications' },
    ],
  },

  afterSign: 'scripts/notarize.mjs',
}

export default installer
