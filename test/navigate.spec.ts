import assert from 'node:assert/strict'
import { test } from 'node:test'
import { normalizePath } from '../src/navigate.ts'

test('AC-4: on Windows separators, case, a trailing separator, `.` and `..` make no difference', () => {
  const path = 'C:\\demo\\Bots\\a'
  const same = ['C:\\demo\\Bots\\a\\', 'c:/demo/bots/a', 'c:/DEMO/bots/A/', 'C:\\demo\\.\\Bots\\x\\..\\a', 'C:/demo//bots\\a//']
  for (const other of same) assert.equal(normalizePath(other, 'win32'), normalizePath(path, 'win32'), other)
  const others = ['D:\\demo\\Bots\\a', 'C:\\demo\\Bots\\ab', 'C:\\demo\\Bots', 'C:\\demo\\Bots\\a\\b']
  for (const other of others) assert.notEqual(normalizePath(other, 'win32'), normalizePath(path, 'win32'), other)
})

test('AC-4: on Windows a drive root and a network share keep what tells them apart', () => {
  assert.equal(normalizePath('C:/', 'win32'), normalizePath('c:\\', 'win32'))
  assert.notEqual(normalizePath('C:', 'win32'), normalizePath('C:\\', 'win32'), 'the current folder of a drive is not its root')
  assert.equal(normalizePath('//Server/share/a/', 'win32'), normalizePath('\\\\server\\Share\\a', 'win32'))
  assert.equal(normalizePath('//server/share', 'win32'), normalizePath('//server/share/', 'win32'))
  assert.notEqual(normalizePath('//server/share/a', 'win32'), normalizePath('/server/share/a', 'win32'))
})

test('AC-4: on POSIX only slashes and a trailing slash make no difference; case and backslashes do', () => {
  for (const platform of ['linux', 'darwin'] as const) {
    for (const other of ['/demo/bots/a/', '/demo//bots/a', '/demo/bots/a///']) {
      assert.equal(normalizePath(other, platform), normalizePath('/demo/bots/a', platform), other)
    }
    for (const other of ['/demo/Bots/a', '/demo/bots/A', '/demo/bots\\a', '/demo/bots', 'demo/bots/a']) {
      assert.notEqual(normalizePath(other, platform), normalizePath('/demo/bots/a', platform), other)
    }
    assert.notEqual(normalizePath('/', platform), normalizePath('', platform))
    assert.equal(normalizePath('//', platform), normalizePath('/', platform))
  }
})
