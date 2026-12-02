// One item's history for the panel (docs/design.md 8.4, 9): a parsed `bot item show` in, the
// `item.history` answer out. Pure: no Node modules, no host calls, no clock.
import type { HistoryEvent, ItemHistoryAnswer } from '../protocol.ts'
import { truncate } from '../shared/text.ts'
import type { RawBotItemShow, RawItem, RawItemEvent, RawItemEventActor, RawItemEventData } from './guards.ts'

const MAX_TEXT = 4000
const MAX_LABEL = 160
const MAX_EVENTS = 50
const MAX_EVENT_ID_BYTES = 256

// The path rules of snapshot.ts, which keeps them to itself; what each part means is written there.
// test/item-history.spec.ts holds both to the same output.
const PATH_START = String.raw`(?:[A-Za-z]:(?:\\|/(?!/))|(?:\\\\|(?<![A-Za-z][A-Za-z0-9+.\-]*:)//)[^\s\\/]+[\\/]|[\\/](?:Users|home|root)[\\/]|~[\\/])`
const PATH_REST = String.raw`[^\s"'${'`'}<>]*`
const BARE_PATH = `${PATH_START}${PATH_REST}`
const FILE_URL = `file:${PATH_REST}`
const URL_CHARS = String.raw`[A-Za-z0-9\-._~:/?#[@!$&(*+,;=%]*`
const SENTENCE_MARKS = ',;:.!?'

const PATH_OR_URL = new RegExp(
  [String.raw`(https?://${URL_CHARS})`, FILE_URL, String.raw`(["'${'`'}])${PATH_START}[^\r\n]*?\2`, BARE_PATH].join('|'),
  'gi',
)
const SWEEP = new RegExp(String.raw`(https?://[^\s"'${'`'})\]<>\\]*)|${FILE_URL}|${BARE_PATH}`, 'gi')

const count = (text: string, c: string): number => text.split(c).length - 1

function pathLength(match: string): number {
  let end = match.length
  for (;;) {
    const kept = match.slice(0, end)
    const c = kept[end - 1]
    if (SENTENCE_MARKS.includes(c)) end--
    else if (c === ')' && count(kept, ')') > count(kept, '(')) end--
    else if (c === ']' && count(kept, ']') > count(kept, '[')) end--
    else return end
  }
}

function hidePath(match: string): string {
  const end = pathLength(match)
  return end <= 'file:'.length && /^file:/i.test(match) ? match : `~${match.slice(end)}`
}

const hidePaths = (text: string): string =>
  text.replace(PATH_OR_URL, (match, url: string | undefined, quote: string | undefined) =>
    url !== undefined ? url : quote !== undefined ? `${quote}~${quote}` : hidePath(match),
  )

const sweep = (text: string): string => text.replace(SWEEP, (match, url: string | undefined) => url ?? hidePath(match))

const clean = (text: string, max: number): string => sweep(truncate(hidePaths(text), max))

/** An id that hidden paths could make the same as another one's, or too long to send whole, names no question. */
const namesQuestion = (eventId: string): boolean =>
  !eventId.includes('~') && hidePaths(eventId) === eventId && new TextEncoder().encode(eventId).length <= MAX_EVENT_ID_BYTES

const isTooLong = (text: string): boolean => [...text].length > MAX_TEXT

const filled = (text: string | null): text is string => text !== null && text.trim() !== ''

function askText(ask: RawItemEventData['ask']): string {
  return ask === null ? '' : [ask.context, ...ask.questions.map((q) => q.prompt)].filter(filled).join('\n')
}

function moveText({ from, to }: RawItemEventData): string {
  return [from, to].filter(filled).join(' → ')
}

function textOf({ kind, data }: RawItemEvent, item: RawItem): string {
  const ways = data === null ? [] : [data.text, data.note, askText(data.ask), data.answers, moveText(data)]
  return [...ways, kind === 'made' ? item.title : null].find(filled) ?? ''
}

function actorOf(actor: RawItemEventActor | null, botNames: ReadonlyMap<string, string>): string {
  if (actor === null) return 'unknown'
  if (actor.kind !== 'bot') return actor.kind
  return (actor.botId === null ? undefined : botNames.get(actor.botId)) ?? 'bot'
}

export function itemHistoryOf(show: RawBotItemShow, botNames: ReadonlyMap<string, string>): ItemHistoryAnswer {
  const { item, nextCursor } = show
  const events = [...show.events].sort((a, b) => a.at - b.at).slice(-MAX_EVENTS).map((event): HistoryEvent => {
    const text = textOf(event, item)
    return {
      id: clean(event.id, MAX_LABEL),
      at: event.at,
      kind: clean(event.kind, MAX_LABEL),
      actor: clean(actorOf(event.actor, botNames), MAX_LABEL),
      text: clean(text, MAX_TEXT),
      ...(isTooLong(text) ? { truncated: true } : {}),
    }
  })
  const question = item.question?.text ?? ''
  const eventId = item.question?.eventId
  return {
    events,
    more: nextCursor !== null || events.length < show.events.length,
    ...(eventId !== undefined && namesQuestion(eventId) ? { questionEventId: eventId } : {}),
    ...(question === '' ? {} : { questionText: clean(question, MAX_TEXT) }),
    ...(isTooLong(question) ? { questionTruncated: true } : {}),
  }
}
