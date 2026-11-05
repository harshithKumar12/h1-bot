import { describe, expect, test } from 'bun:test'
import { detectPlatform } from '../src/platform'

const WINDOWS_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36'
const MAC_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15'
const IPHONE_UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1'
const IPAD_UA =
  'Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1'
// iPadOS asks for the desktop site by default and then reports a Macintosh UA.
const IPAD_DESKTOP_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1'
const ANDROID_UA =
  'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36'

describe('OS detection (W3)', () => {
  test('detects Windows and offers the .exe', () => {
    expect(detectPlatform(WINDOWS_UA).platform).toBe('windows')
    expect(detectPlatform('', 'Win32').platform).toBe('windows')
  })

  test('detects macOS and offers the .dmg', () => {
    expect(detectPlatform(MAC_UA).platform).toBe('macos')
    expect(detectPlatform('', 'macOS').platform).toBe('macos')
  })

  test('phones and tablets get no installer guess', () => {
    expect(detectPlatform(IPHONE_UA).platform).toBe('unknown')
    expect(detectPlatform(IPAD_UA).platform).toBe('unknown')
    expect(detectPlatform(ANDROID_UA).platform).toBe('unknown')
  })

  test('iPadOS masquerading as a Mac is not treated as a desktop', () => {
    expect(detectPlatform(IPAD_DESKTOP_UA, 'MacIntel').platform).toBe('unknown')
  })

  test('an unknown user agent never guesses', () => {
    expect(detectPlatform('').platform).toBe('unknown')
    expect(detectPlatform('curl/8.0').platform).toBe('unknown')
  })

  test('Apple Silicon is only claimed with a real hint', () => {
    expect(detectPlatform(MAC_UA).macArchitecture).toBe('unknown')
    expect(detectPlatform(`${MAC_UA} arm64`).macArchitecture).toBe('apple-silicon')
  })
})
