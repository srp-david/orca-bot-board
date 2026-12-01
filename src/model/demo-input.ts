// Demo data (docs/design.md 5.4 `demoData`): a demo fixture's CLI responses as a RawInput.
// Pure; the caller reads the file. Command keys follow demo/fixtures/README.md.
import {
  parseAutomationsList,
  parseBotChats,
  parseBotItemList,
  parseBotItemShow,
  parseBotList,
  parseBotWorkList,
  parseOrchestrationInbox,
  parseOrchestrationWorkerList,
  parseWorktreePs,
  type ParseResult,
} from './guards.ts'
import type { RawInput, SourceRead, SourceReads } from './snapshot.ts'

export type DemoFixture = { baseTime: number; responses: Record<string, unknown> }

/** Every source read at `baseTime` without error; a response that does not parse has no data. */
export function rawInputFromFixture(fixture: DemoFixture): RawInput {
  const read = <T>(result: ParseResult<T>): SourceRead<T> =>
    result.ok
      ? { data: result.value, lastOkAt: fixture.baseTime, error: null }
      : { data: null, lastOkAt: null, error: { code: 'invalid_output', message: result.reason } }

  const raw: RawInput = {}
  const keyed = <T>(reads: SourceReads<T> | null | undefined, key: string, result: ParseResult<T>): SourceReads<T> => ({
    ...reads,
    [key]: read(result),
  })

  for (const [command, response] of Object.entries(fixture.responses)) {
    let match: RegExpMatchArray | null
    if (command === 'bot list --json') raw.bots = read(parseBotList(response))
    else if ((match = command.match(/^bot item list --bot (\S+) --json$/))) raw.items = keyed(raw.items, match[1], parseBotItemList(response))
    else if ((match = command.match(/^bot item show (\d+) --json$/))) raw.itemDetails = keyed(raw.itemDetails, match[1], parseBotItemShow(response))
    else if ((match = command.match(/^bot work list --bot (\S+) --json$/))) raw.work = keyed(raw.work, match[1], parseBotWorkList(response))
    else if ((match = command.match(/^bot chats --bot (\S+) --json$/))) raw.chats = keyed(raw.chats, match[1], parseBotChats(response))
    else if (command.startsWith('worktree ps ')) raw.worktrees = read(parseWorktreePs(response))
    else if (command === 'automations list --json') raw.automations = read(parseAutomationsList(response))
    else if (command.startsWith('orchestration inbox ')) raw.inbox = read(parseOrchestrationInbox(response))
    else if (command.startsWith('orchestration worker-list ')) raw.workers = read(parseOrchestrationWorkerList(response))
  }
  return raw
}
