import path from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  DEFAULT_UPDATE_BASE_URL,
  channelConfig,
  channelDataDir,
  resolveChannel,
  updatesAllowed,
} from '../src/shell/channels'

describe('release channels (K4)', () => {
  it('accepts the channel names and falls back to dev for anything else', () => {
    expect(resolveChannel(undefined)).toBe('dev')
    expect(resolveChannel('')).toBe('dev')
    expect(resolveChannel('dev')).toBe('dev')
    expect(resolveChannel(' BETA ')).toBe('beta')
    expect(resolveChannel('prod')).toBe('prod')
    expect(resolveChannel('stable')).toBe('prod')
    expect(resolveChannel('latest')).toBe('prod')
    expect(resolveChannel('production')).toBe('dev')
    expect(resolveChannel('PROD ')).toBe('prod')
  })

  it('maps each channel to its own bundle id and feed under one product name', () => {
    expect(channelConfig('prod')).toEqual({
      channel: 'prod',
      appId: 'ai.h1bot.desktop',
      productName: 'H1bot',
      updateChannel: 'stable',
      updateUrl: `${DEFAULT_UPDATE_BASE_URL}/prod`,
    })
    expect(channelConfig('beta').appId).toBe('ai.h1bot.desktop.beta')
    expect(channelConfig('dev').appId).toBe('ai.h1bot.desktop.dev')
    // Channels differ only by app id and data folder, never a visible suffix.
    expect(channelConfig('dev').productName).toBe('H1bot')
    expect(channelConfig('beta').productName).toBe('H1bot')
  })

  it('derives a separate per-channel data folder from the bundle id', () => {
    const appData = path.join('C:', 'Users', 'example', 'AppData', 'Roaming')
    expect(channelDataDir(appData, channelConfig('prod'))).toBe(
      path.join(appData, 'ai.h1bot.desktop'),
    )
    expect(channelDataDir(appData, channelConfig('beta'))).toBe(
      path.join(appData, 'ai.h1bot.desktop.beta'),
    )
    expect(channelDataDir(appData, channelConfig('dev'))).toBe(
      path.join(appData, 'ai.h1bot.desktop.dev'),
    )
  })

  it('lets a deployment override the feed without changing the channel', () => {
    const config = channelConfig('beta', { H1BOT_UPDATE_URL: ' https://staging.example/feed ' })
    expect(config.updateUrl).toBe('https://staging.example/feed')
    expect(config.appId).toBe('ai.h1bot.desktop.beta')
  })

  it('never updates a dev build unless explicitly forced', () => {
    expect(updatesAllowed({ channel: 'prod', packaged: true })).toBe(true)
    expect(updatesAllowed({ channel: 'beta', packaged: true })).toBe(true)
    expect(updatesAllowed({ channel: 'dev', packaged: true })).toBe(false)
    expect(updatesAllowed({ channel: 'prod', packaged: false })).toBe(false)
    expect(updatesAllowed({ channel: 'dev', packaged: false, env: { H1BOT_UPDATES: '1' } })).toBe(true)
    expect(updatesAllowed({ channel: 'prod', packaged: true, env: { H1BOT_UPDATES: 'off' } })).toBe(false)
    expect(updatesAllowed({ channel: 'prod', packaged: true, env: { H1BOT_UPDATES: 'false' } })).toBe(false)
  })
})
