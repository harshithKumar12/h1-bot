import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  DEFAULT_TITLEBAR_HEIGHT,
  nativeWindowControls,
  readTitleBarTheme,
  windowControlsCss,
} from '../src/shell/window-chrome'

describe('native window chrome (D5)', () => {
  it('gives Windows a transparent overlay and macOS an inset traffic-light strip', () => {
    const theme = readTitleBarTheme(mkdtempSync(path.join(tmpdir(), 'h1bot-chrome-')))
    expect(nativeWindowControls('win32', theme)).toEqual({
      overlay: true,
      inset: false,
      height: DEFAULT_TITLEBAR_HEIGHT,
    })
    expect(nativeWindowControls('darwin', theme)).toEqual({
      overlay: false,
      inset: true,
      height: DEFAULT_TITLEBAR_HEIGHT,
    })
    // Linux keeps the frameless window with the in-page controls.
    expect(nativeWindowControls('linux', theme)).toEqual({ overlay: false, inset: false, height: 0 })
  })

  it('reads the generated theme and defaults to a transparent overlay with white symbols', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'h1bot-chrome-'))
    writeFileSync(
      path.join(dir, 'theme.json'),
      JSON.stringify({
        titleBarOverlay: { height: 40, color: 'rgba(0, 0, 0, 0)', symbolColor: '#FCFFFF' },
        windowBackground: '#2E0A0E',
      }),
      'utf8',
    )
    expect(readTitleBarTheme(dir)).toEqual({
      height: 40,
      color: 'rgba(0, 0, 0, 0)',
      symbolColor: '#FCFFFF',
      backgroundColor: '#2E0A0E',
    })
    // A missing file is the same palette, never an opaque OS-painted bar.
    expect(readTitleBarTheme(dir + '-missing').color).toBe('rgba(0, 0, 0, 0)')
    expect(readTitleBarTheme(dir + '-missing').backgroundColor).toBe('#2E0A0E')
  })

  it('hides the fake dots, reserves the strip and keeps it draggable', () => {
    const css = windowControlsCss({
      height: 40,
      color: 'rgba(0, 0, 0, 0)',
      symbolColor: '#FCFFFF',
      backgroundColor: '#2E0A0E',
    })
    expect(css).toContain('.traffic')
    expect(css).toContain('display: none !important')
    expect(css).toContain('padding-top: var(--h1bot-titlebar-height) !important')
    expect(css).toContain('#h1bot-titlebar-drag')
    expect(css).toContain('-webkit-app-region: drag')
    expect(css).toContain('--h1bot-titlebar-height: 40px')
  })
})
