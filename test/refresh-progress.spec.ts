import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createRefreshProgress, type Progress } from '../src/refresh-progress.ts'

function started(...bots: string[]) {
  const posts: Progress[] = []
  const progress = createRefreshProgress((p) => posts.push(p))
  progress.start(bots)
  return { posts, progress }
}

test('a bot that leaves the list after its items were read stays done and in the total', () => {
  const { posts, progress } = started('bot-a', 'bot-b', 'bot-c')
  progress.read({ kind: 'bot.item.list', bot: 'bot-a' })
  progress.listed(['bot-c'])
  assert.deepEqual(posts, [{ done: 0, total: 6 }, { done: 1, total: 6 }, { done: 1, total: 5 }])
})

test('a list without a bot still to be read ends the progress when nothing else is left', () => {
  const { posts, progress } = started('bot-a')
  progress.read({ kind: 'orchestration.inbox', limit: 50 })
  progress.read({ kind: 'worktree.ps', limit: 200 })
  progress.read({ kind: 'bot.list' })
  progress.listed([])
  assert.deepEqual(posts.at(-1), { done: 3, total: 3 })
  const ended = posts.length
  progress.read({ kind: 'bot.item.list', bot: 'bot-a' })
  progress.listed([])
  assert.equal(posts.length, ended)
})

test('a list with every bot still to be read posts nothing; a bot that comes back or is new is not added', () => {
  const { posts, progress } = started('bot-a')
  progress.listed(['bot-a', 'bot-b'])
  assert.equal(posts.length, 1)
  progress.listed([])
  progress.listed(['bot-a', 'bot-b'])
  progress.read({ kind: 'bot.item.list', bot: 'bot-a' })
  assert.deepEqual(posts, [{ done: 0, total: 4 }, { done: 0, total: 3 }])
})
