import assert from 'node:assert/strict'
import { afterEach, test } from 'node:test'
import { en } from '../src/shared/i18n/en.ts'
import { setLanguage, t } from '../src/shared/i18n/index.ts'
import { ko } from '../src/shared/i18n/ko.ts'

type Problem = { table: string; key: string; problem: 'missing' | 'extra' | 'empty' }

/** Compares a language table against the Korean reference: same keys, no empty values. */
function tableProblems(name: string, table: Record<string, string>): Problem[] {
  const problems: Problem[] = []
  for (const key of Object.keys(ko)) {
    if (!(key in table)) problems.push({ table: name, key, problem: 'missing' })
  }
  for (const [key, value] of Object.entries(table)) {
    if (!(key in ko)) problems.push({ table: name, key, problem: 'extra' })
    else if (value.trim() === '') problems.push({ table: name, key, problem: 'empty' })
  }
  return problems
}

afterEach(() => setLanguage('ko'))

test('the Korean and English tables have the same keys and no empty values', () => {
  assert.deepEqual(tableProblems('ko', ko), [])
  assert.deepEqual(tableProblems('en', en), [])
})

test('a table missing a key, with an extra key, or with an empty value is reported', () => {
  const { ['panel.title']: _dropped, ...withoutTitle } = en
  assert.deepEqual(tableProblems('broken', withoutTitle), [
    { table: 'broken', key: 'panel.title', problem: 'missing' },
  ])
  assert.deepEqual(tableProblems('broken', { ...en, 'panel.unknown': 'x' }), [
    { table: 'broken', key: 'panel.unknown', problem: 'extra' },
  ])
  assert.deepEqual(tableProblems('broken', { ...en, 'panel.title': ' ' }), [
    { table: 'broken', key: 'panel.title', problem: 'empty' },
  ])
})

test('t() answers in Korean by default and in English after setLanguage("en")', () => {
  assert.equal(t('panel.title'), '봇 보드')
  setLanguage('en')
  assert.equal(t('panel.title'), 'Bot Board')
})

test('t() fills {name} placeholders from params', () => {
  assert.equal(t('panel.notReady', { name: '봇 보드' }), '봇 보드 화면은 아직 준비 중입니다.')
  setLanguage('en')
  assert.equal(t('panel.notReady', { name: 'Bot Board' }), 'Bot Board is not ready yet.')
})
