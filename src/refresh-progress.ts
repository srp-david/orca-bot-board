// `refresh.progress { done, total }` (docs/design.md 8.4, 9): after a refresh, how much of the
// mail, the bot list, the agent status and every bot's items has been read again, whichever read
// (the refresh's or a regular turn's) got there. Read and failed both count: it was tried.
import type { Query } from './reader/allowlist.ts'

export type Progress = { done: number; total: number }

export type RefreshProgress = {
  /** A refresh started: what there is to read now that `botIds` are known. */
  start(botIds: readonly string[]): void
  read(query: Query): void
}

const keyOf = (query: Query): string => ('bot' in query ? `${query.kind}:${query.bot}` : query.kind)

export function createRefreshProgress(post: (progress: Progress) => void): RefreshProgress {
  let left: Set<string> | null = null
  let total = 0
  return {
    start(botIds) {
      left = new Set(['orchestration.inbox', 'bot.list', 'worktree.ps', ...botIds.map((bot) => `bot.item.list:${bot}`)])
      total = left.size
      post({ done: 0, total })
    },
    read(query) {
      if (left === null || !left.delete(keyOf(query))) return
      post({ done: total - left.size, total })
      if (left.size === 0) left = null
    },
  }
}
