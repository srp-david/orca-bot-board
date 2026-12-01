import assert from 'node:assert/strict'
import { test } from 'node:test'
import { checkHostCalls, listFiles, readRepoFile } from './guards.ts'

test('allows host.call names from the allowlist only', () => {
  const allowed = [
    'workspace.list', 'workspace.open', 'terminal.focus', 'commands.run', 'statusBar.update',
    'notifications.show', 'storage.get', 'storage.set', 'storage.delete', 'storage.keys',
    'settings.get', 'settings.set',
  ]
  for (const name of allowed) {
    assert.deepEqual(checkHostCalls('src/x.ts', `await orca.host.call('${name}', {})`), [], name)
  }
})

test('catches host.call names outside the allowlist, with any quote', () => {
  const code = [
    `await orca.host.call('terminal.sendText', { text })`,
    `host.call("agent.launch", {})`,
    'host . call ( `workspace.rename` )',
    `orca.host.call('automation.create', spec)`,
  ].join('\n')
  assert.deepEqual(checkHostCalls('src/x.ts', code), [
    { file: 'src/x.ts', line: 1, rule: 'host.call: terminal.sendText' },
    { file: 'src/x.ts', line: 2, rule: 'host.call: agent.launch' },
    { file: 'src/x.ts', line: 3, rule: 'host.call: workspace.rename' },
    { file: 'src/x.ts', line: 4, rule: 'host.call: automation.create' },
  ])
})

test('catches host.call whose name is not a plain string literal', () => {
  assert.deepEqual(checkHostCalls('src/x.ts', `orca.host.call(method, {})`), [
    { file: 'src/x.ts', line: 1, rule: 'host.call: name is not a string literal' },
  ])
  assert.deepEqual(checkHostCalls('src/x.ts', 'orca.host.call(`storage.${verb}`, {})'), [
    { file: 'src/x.ts', line: 1, rule: 'host.call: name is not a string literal' },
  ])
})

test('catches an allowed name that is only the start of the first argument', () => {
  const code = [
    `host.call('workspace.list' + suffix, {})`,
    `host.call('storage.get'+key)`,
    `host.call("settings.get" .concat(x), {})`,
  ].join('\n')
  assert.deepEqual(checkHostCalls('src/x.ts', code), [
    { file: 'src/x.ts', line: 1, rule: 'host.call: name is not a string literal' },
    { file: 'src/x.ts', line: 2, rule: 'host.call: name is not a string literal' },
    { file: 'src/x.ts', line: 3, rule: 'host.call: name is not a string literal' },
  ])
  assert.deepEqual(checkHostCalls('src/x.ts', `host.call( 'storage.get' )\nhost.call('storage.set',\n  {})`), [])
})

test('checks optional-call spellings of host.call too', () => {
  const code = [
    `orca.host?.call('review.unknown', {})`,
    `host.call?.('review.unknown', {})`,
    `host ?. call ?. ('review.unknown')`,
    `host?.call?.(method)`,
  ].join('\n')
  assert.deepEqual(checkHostCalls('src/x.ts', code), [
    { file: 'src/x.ts', line: 1, rule: 'host.call: review.unknown' },
    { file: 'src/x.ts', line: 2, rule: 'host.call: review.unknown' },
    { file: 'src/x.ts', line: 3, rule: 'host.call: review.unknown' },
    { file: 'src/x.ts', line: 4, rule: 'host.call: name is not a string literal' },
  ])
  assert.deepEqual(checkHostCalls('src/x.ts', `host?.call?.('storage.keys', {})`), [])
})

test('every host.call under src/ uses an allowed name', () => {
  const files = listFiles('src')
  assert.ok(files.includes('src/panel/main.ts'), 'scans src/')
  assert.deepEqual(files.flatMap((f) => checkHostCalls(f, readRepoFile(f))), [])
})

test('checks host.call with explicit type arguments too (#7 comment)', () => {
  const code = [
    `orca.host.call<'review.unknown'>('review.unknown', {})`,
    `host.call<M>("agent.launch", params)`,
    `host.call <Record<string, never>> ('terminal.sendText')`,
    `host.call?.<M>('workspace.rename', {})`,
    `host.call<M>(method, {})`,
  ].join('\n')
  assert.deepEqual(checkHostCalls('src/x.ts', code), [
    { file: 'src/x.ts', line: 1, rule: 'host.call: review.unknown' },
    { file: 'src/x.ts', line: 2, rule: 'host.call: agent.launch' },
    { file: 'src/x.ts', line: 3, rule: 'host.call: terminal.sendText' },
    { file: 'src/x.ts', line: 4, rule: 'host.call: workspace.rename' },
    { file: 'src/x.ts', line: 5, rule: 'host.call: name is not a string literal' },
  ])
  assert.deepEqual(checkHostCalls('src/x.ts', `host.call<'statusBar.update'>('statusBar.update', { id })`), [])
})
