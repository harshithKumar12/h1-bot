import { describe, expect, test } from 'bun:test'
import { ROUTES, hrefFor, parseRoute } from '../src/router'

describe('hash router', () => {
  test('every declared route resolves to itself', () => {
    for (const route of ROUTES) {
      const parsed = parseRoute(`#${route.path}`)
      expect(parsed.name).toBe(route.name)
    }
  })

  test('the home route works with an empty hash and with a trailing slash', () => {
    expect(parseRoute('').name).toBe('home')
    expect(parseRoute('#/').name).toBe('home')
    expect(parseRoute('#').name).toBe('home')
  })

  test('paths work with and without a leading slash', () => {
    expect(parseRoute('#/pricing').name).toBe('pricing')
    expect(parseRoute('#pricing').name).toBe('pricing')
  })

  test('a device code becomes a route parameter', () => {
    const route = parseRoute('#/device/ABCD-1234')
    expect(route.name).toBe('device')
    expect(route.params.code).toBe('ABCD-1234')
  })

  test('an encoded device code is decoded', () => {
    expect(parseRoute('#/device/AB%20CD').params.code).toBe('AB CD')
  })

  test('unknown paths fall through to not-found', () => {
    expect(parseRoute('#/nope').name).toBe('not-found')
    expect(parseRoute('#/pricing/extra').name).toBe('not-found')
  })

  test('a query string does not break route matching', () => {
    expect(parseRoute('#/docs?section=key').name).toBe('docs')
  })

  test('an approval link id becomes a route parameter and the token is left to the page', () => {
    const route = parseRoute('#/approval/lnk_123?token=secret-value')
    expect(route.name).toBe('approval')
    expect(route.params.linkId).toBe('lnk_123')
    // The token is never part of the matched path, so it cannot end up in a
    // link title, a title attribute or a server log line built from the route.
    expect(JSON.stringify(route)).not.toContain('secret-value')
  })

  test('hrefFor returns the fragment form used in links', () => {
    expect(hrefFor('pricing')).toBe('#/pricing')
    expect(hrefFor('home')).toBe('#/')
  })

  test('the change-plan page resolves under billing', () => {
    expect(parseRoute('#/billing/change-plan').name).toBe('change-plan')
    expect(hrefFor('change-plan')).toBe('#/billing/change-plan')
  })
})
