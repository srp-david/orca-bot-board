// Shared by the snapshot specs: reads a committed demo fixture and turns it into a RawInput.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { rawInputFromFixture } from '../src/model/demo-input.ts'
import type { RawInput } from '../src/model/snapshot.ts'
import { repoRoot } from './guards.ts'

export const SCENARIOS = ['flat', 'hub', 'layered', 'mesh', 'isolated', 'large'] as const
export type Scenario = (typeof SCENARIOS)[number]

export type Fixture = { baseTime: number; responses: Record<string, unknown> }

export function loadFixture(scenario: Scenario): Fixture {
  return JSON.parse(readFileSync(join(repoRoot, 'demo', 'fixtures', `${scenario}.json`), 'utf8')) as Fixture
}

export function loadRaw(scenario: Scenario): { raw: RawInput; baseTime: number } {
  const fixture = loadFixture(scenario)
  return { raw: rawInputFromFixture(fixture), baseTime: fixture.baseTime }
}

export const expectedPath = (scenario: Scenario) => join(repoRoot, 'test', 'expected', `snapshot-${scenario}.json`)
