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

  test('hrefFor returns the fragment form used in links', () => {
    expect(hrefFor('pricing')).toBe('#/pricing')
    expect(hrefFor('home')).toBe('#/')
  })

  test('the change-plan page resolves under billing', () => {
    expect(parseRoute('#/billing/change-plan').name).toBe('change-plan')
    expect(hrefFor('change-plan')).toBe('#/billing/change-plan')
  })
})
