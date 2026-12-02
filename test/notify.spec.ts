import assert from 'node:assert/strict'
import { test } from 'node:test'
import { DEFAULT_SETTINGS, parseSettings } from '../src/settings.ts'

test('#20 AC-1: notifyStaleDecisions is off unless the setting is exactly true', () => {
  assert.equal(DEFAULT_SETTINGS.notifyStaleDecisions, false)
  const parsed = [undefined, null, 'true', 1, false, true].map((value) => parseSettings({ notifyStaleDecisions: value }).notifyStaleDecisions)
  assert.deepEqual(parsed, [false, false, false, false, false, true])
})
