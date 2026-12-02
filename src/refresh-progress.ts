// `refresh.progress { done, total }` (docs/design.md 8.4, 9): after a refresh, how much of the
// mail, the bot list, the agent status and every bot's items has been read again, whichever read
// (the refresh's or a regular turn's) got there. Read and failed both count: it was tried.
import type { Query } from './reader/allowlist.ts'

export type Progress = { done: number; total: number }

export type RefreshProgress = {
  start(botIds: readonly string[]): void
  read(query: Query): void
  /** A bot list was read: bots not on it whose items are still to be read never will be, and go out of the total. */
  listed(botIds: readonly string[]): void
}

const itemsKey = (bot: string) => `bot.item.list:${bot}`
const keyOf = (query: Query): string => ('bot' in query ? `${query.kind}:${query.bot}` : query.kind)

export function createRefreshProgress(post: (progress: Progress) => void): RefreshProgress {
  let left: Set<string> | null = null
  let total = 0
  const postProgress = () => {
    if (left === null) return
    post({ done: total - left.size, total })
    if (left.size === 0) left = null
  }
  return {
    start(botIds) {
      left = new Set(['orchestration.inbox', 'bot.list', 'worktree.ps', ...botIds.map(itemsKey)])
      total = left.size
      postProgress()
    },
    read(query) {
      if (left === null || !left.delete(keyOf(query))) return
      postProgress()
    },
    listed(botIds) {
      if (left === null) return
      const kept = new Set(botIds.map(itemsKey))
      const gone = [...left].filter((key) => key.startsWith(itemsKey('')) && !kept.has(key))
      if (gone.length === 0) return
      for (const key of gone) left.delete(key)
      total -= gone.length
      postProgress()
    },
  }
}
