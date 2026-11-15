import { describe, expect, test } from 'bun:test'
import {
  CONNECTOR_LOOP_FLAG,
  DEFAULT_FEATURE_FLAGS,
  describe as describePackage,
  FEATURE_FLAGS,
  OWNER,
  PACKAGE,
  connectorLoopEnabled,
} from '../src/index.js'

describe('package', () => {
  test('names its owner and purpose', () => {
    expect(PACKAGE).toBe('@h1bot/connectors')
    expect(OWNER).toBe('FB9')
    expect(describePackage()).toContain('@h1bot/connectors')
    expect(describePackage()).toContain('FB9')
  })

  test('the loop is behind the connectors flag, which defaults off', () => {
    expect(CONNECTOR_LOOP_FLAG).toBe(FEATURE_FLAGS.connectors)
    expect(DEFAULT_FEATURE_FLAGS[FEATURE_FLAGS.connectors]).toBe(false)
    expect(connectorLoopEnabled()).toBe(false)
    expect(connectorLoopEnabled({ [FEATURE_FLAGS.connectors]: true })).toBe(true)
  })
})
