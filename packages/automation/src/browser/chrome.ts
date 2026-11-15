import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { BrowserError } from './errors.js'

/**
 * Launch a real Chromium-family browser against a private profile (X4).
 *
 * The web app ships no browser binary and downloads none: the driver uses a
 * Chromium the user already has (Chrome, Edge or Chromium) and always starts it
 * with `--user-data-dir` pointing at the bot's own profile. It never touches the
 * default profile, so there is no cookie or session sharing with the user's
 * real browser. In a packaged Electron build the same protocol is spoken to
 * Electron's own Chromium instead of an external executable.
 */

export interface ChromeExecutable {
  readonly path: string
  readonly name: 'chrome' | 'edge' | 'chromium' | 'electron' | 'custom'
}

export interface LaunchBrowserOptions {
  readonly profileDir: string
  readonly headless: boolean
  readonly viewport: { readonly width: number; readonly height: number }
  readonly executablePath?: string
  readonly timeoutMs?: number
}

export interface LaunchedBrowser {
  readonly pid: number | null
  readonly executable: string
  readonly profileDir: string
  readonly debugPort: number
  readonly browserWebSocketUrl: string
  kill(): Promise<void>
}

export interface BrowserLauncher {
  launch(options: LaunchBrowserOptions): Promise<LaunchedBrowser>
}

const DEFAULT_LAUNCH_TIMEOUT_MS = 20_000

/** Candidate executables, most preferred first. Never downloads anything. */
export function findBrowserExecutables(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): ChromeExecutable[] {
  const override = env.H1BOT_BROWSER_EXECUTABLE?.trim() ?? env.CHROME_PATH?.trim()
  const candidates: ChromeExecutable[] = []
  if (override !== undefined && override !== '') {
    candidates.push({ path: override, name: 'custom' })
  }
  if (platform === 'win32') {
    const programFiles = env['ProgramFiles'] ?? 'C:\\Program Files'
    const programFilesX86 = env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)'
    const localAppData = env['LOCALAPPDATA']
    candidates.push(
      { path: join(programFiles, 'Google', 'Chrome', 'Application', 'chrome.exe'), name: 'chrome' },
      { path: join(programFilesX86, 'Google', 'Chrome', 'Application', 'chrome.exe'), name: 'chrome' },
      ...(localAppData === undefined
        ? []
        : [{ path: join(localAppData, 'Google', 'Chrome', 'Application', 'chrome.exe'), name: 'chrome' as const }]),
      { path: join(programFiles, 'Microsoft', 'Edge', 'Application', 'msedge.exe'), name: 'edge' },
      { path: join(programFilesX86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'), name: 'edge' },
    )
  } else if (platform === 'darwin') {
    candidates.push(
      { path: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', name: 'chrome' },
      { path: '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge', name: 'edge' },
      { path: '/Applications/Chromium.app/Contents/MacOS/Chromium', name: 'chromium' },
    )
  } else {
    candidates.push(
      { path: '/usr/bin/google-chrome', name: 'chrome' },
      { path: '/usr/bin/google-chrome-stable', name: 'chrome' },
      { path: '/usr/bin/chromium', name: 'chromium' },
      { path: '/usr/bin/chromium-browser', name: 'chromium' },
      { path: '/usr/bin/microsoft-edge', name: 'edge' },
    )
  }
  const seen = new Set<string>()
  const found: ChromeExecutable[] = []
  for (const candidate of candidates) {
    if (seen.has(candidate.path)) continue
    seen.add(candidate.path)
    if (existsSync(candidate.path)) found.push(candidate)
  }
  return found
}

export class ChromeLauncher implements BrowserLauncher {
  private readonly timeoutMs: number

  constructor(options: { readonly timeoutMs?: number } = {}) {
    this.timeoutMs = options.timeoutMs ?? DEFAULT_LAUNCH_TIMEOUT_MS
  }

  async launch(options: LaunchBrowserOptions): Promise<LaunchedBrowser> {
    const executable =
      options.executablePath ?? findBrowserExecutables()[0]?.path ?? null
    if (executable === null) {
      throw new BrowserError(
        'browser_launch_failed',
        'No Chrome, Edge or Chromium was found. Install one or set H1BOT_BROWSER_EXECUTABLE.',
      )
    }
    const args = launchArgs(options)
    let child: ChildProcess
    try {
      child = spawn(executable, args, { stdio: 'ignore', windowsHide: true })
    } catch (error) {
      throw new BrowserError(
        'browser_launch_failed',
        `The browser did not start (${error instanceof Error ? error.message : String(error)})`,
      )
    }
    let exited = false
    const exitPromise = new Promise<void>((resolve) => {
      child.once('exit', () => {
        exited = true
        resolve()
      })
    })
    const port = await readActivePort(options.profileDir, this.timeoutMs, () => exited).catch(async (error: unknown) => {
      await stopChild(child, exitPromise)
      throw error
    })
    return {
      pid: child.pid ?? null,
      executable,
      profileDir: options.profileDir,
      debugPort: port.port,
      browserWebSocketUrl: `ws://127.0.0.1:${port.port}${port.path}`,
      kill: async () => {
        await stopChild(child, exitPromise)
      },
    }
  }
}

/** The flags are all about isolation and determinism, never convenience. */
export function launchArgs(options: LaunchBrowserOptions): string[] {
  return [
    `--user-data-dir=${options.profileDir}`,
    '--remote-debugging-port=0',
    `--window-size=${options.viewport.width},${options.viewport.height}`,
    ...(options.headless ? ['--headless=new'] : []),
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-background-networking',
    '--disable-backgrounding-occluded-windows',
    '--disable-background-timer-throttling',
    '--disable-breakpad',
    '--disable-client-side-phishing-detection',
    '--disable-component-extensions-with-background-pages',
    '--disable-component-update',
    '--disable-default-apps',
    '--disable-dev-shm-usage',
    '--disable-extensions',
    '--disable-features=Translate,BackForwardCache,AcceptCHFrame,MediaRouter,OptimizationHints',
    '--disable-hang-monitor',
    '--disable-ipc-flooding-protection',
    '--disable-popup-blocking',
    '--disable-prompt-on-repost',
    '--disable-renderer-backgrounding',
    '--disable-sync',
    '--enable-automation',
    '--metrics-recording-only',
    '--mute-audio',
    '--no-service-autorun',
    '--password-store=basic',
    '--use-mock-keychain',
    'about:blank',
  ]
}

async function readActivePort(
  profileDir: string,
  timeoutMs: number,
  hasExited: () => boolean,
): Promise<{ port: number; path: string }> {
  const portFile = join(profileDir, 'DevToolsActivePort')
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (hasExited()) {
      throw new BrowserError('browser_launch_failed', 'The browser exited before it was ready')
    }
    if (existsSync(portFile)) {
      const text = readFileSync(portFile, 'utf8')
      const [portLine, pathLine] = text.split(/\r?\n/)
      const port = Number.parseInt(portLine ?? '', 10)
      if (Number.isSafeInteger(port) && port > 0 && typeof pathLine === 'string' && pathLine.startsWith('/')) {
        return { port, path: pathLine }
      }
    }
    await delay(50)
  }
  throw new BrowserError('browser_launch_failed', 'The browser did not report a debugging port in time')
}

async function stopChild(child: ChildProcess, exitPromise: Promise<void>): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return
  try {
    child.kill()
  } catch {
    return
  }
  const finished = await Promise.race([
    exitPromise.then(() => true),
    delay(3_000).then(() => false),
  ])
  if (finished) return
  try {
    child.kill('SIGKILL')
  } catch {
    // Already gone.
  }
  await Promise.race([exitPromise, delay(1_000)])
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms)
    if (typeof timer.unref === 'function') timer.unref()
  })
}
