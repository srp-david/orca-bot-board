// Panel requests (docs/design.md 9): each one checks its input at the boundary, does its one thing
// and answers with plain JSON. A bad input is `invalid_params`, and nothing has happened by then.
import { isAvatarKey } from './avatars.ts'
import { isValidBotId, type Layout } from './board/layout.ts'
import type { How } from './navigate.ts'
import type { ItemHistoryAnswer, NavigateTarget, Snapshot } from './protocol.ts'
import type { RefreshOutcome } from './schedule/scheduler.ts'

export type WorkerErrorCode = 'invalid_params' | 'unavailable' | 'conflict'

export function workerError(code: WorkerErrorCode, message: string): Error & { code: WorkerErrorCode } {
  return Object.assign(new Error(message), { code })
}

const invalid = (detail: string) => workerError('invalid_params', `invalid_params: ${detail}`)

/** Design 9: a request's input is at most 64 KiB. */
export const MAX_INPUT_BYTES = 64 * 1024

/** The tier the panel is told: whether, and how often, the worker reads (design 8.2). */
export type Tier = 'visible' | 'hidden' | 'off'

/**
 * `value` through JSON once: undefined fields go, so the host never refuses the answer (design 9).
 */
export function toJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

function fieldsOf(input: unknown, allowed: readonly string[], optional: boolean): Record<string, unknown> {
  if (input === undefined) {
    if (optional) return {}
    throw invalid('input is missing')
  }
  if (typeof input !== 'object' || input === null || Array.isArray(input)) throw invalid('input is not an object')
  const proto: unknown = Object.getPrototypeOf(input)
  if (proto !== Object.prototype && proto !== null) throw invalid('input is not a plain object')
  // Own keys only, symbols and `__proto__` included, so no key slips past as inherited.
  for (const key of Reflect.ownKeys(input)) {
    if (typeof key !== 'string' || !allowed.includes(key)) throw invalid('input has a key it does not take')
  }
  let size: number
  try {
    size = new TextEncoder().encode(JSON.stringify(input)).length
  } catch {
    throw invalid('input is not JSON')
  }
  if (size > MAX_INPUT_BYTES) throw invalid('input is larger than 64 KiB')
  return input as Record<string, unknown>
}

const OPAQUE_ID = /^[A-Za-z0-9_-]{1,64}$/

export type PresenceDeps = { report(panelId: string): void; tier(): Tier }

/** `presence.report { panelId }` → `{ tier }`: a heartbeat from a panel being drawn (design 8.5). */
export function handlePresenceReport(input: unknown, deps: PresenceDeps): { tier: Tier } {
  const { panelId } = fieldsOf(input, ['panelId'], false)
  if (typeof panelId !== 'string' || !OPAQUE_ID.test(panelId)) throw invalid('panelId is not 1 to 64 of [A-Za-z0-9_-]')
  deps.report(panelId)
  return toJson({ tier: deps.tier() })
}

export type SnapshotDeps = { current(): Snapshot }

export type SnapshotAnswer = { rev: number; snapshot: Snapshot } | { rev: number; unchanged: true }

/** `snapshot.get { haveRev? }`: the latest Snapshot, or `unchanged` when the panel has its rev. */
export function handleSnapshotGet(input: unknown, deps: SnapshotDeps): SnapshotAnswer {
  const { haveRev } = fieldsOf(input, ['haveRev'], true)
  if (haveRev !== undefined && !(typeof haveRev === 'number' && Number.isSafeInteger(haveRev) && haveRev >= 0)) {
    throw invalid('haveRev is not a whole number of 0 or more')
  }
  const snapshot = deps.current()
  if (haveRev === snapshot.rev) return toJson({ rev: snapshot.rev, unchanged: true })
  return toJson({ rev: snapshot.rev, snapshot })
}

export type RefreshDeps = { refreshNow(): RefreshOutcome }

/** `refresh.now` → `{ started, retryAfterMs? }` (design 8.4). */
export function handleRefreshNow(input: unknown, deps: RefreshDeps): RefreshOutcome {
  fieldsOf(input, [], true)
  return toJson(deps.refreshNow())
}

export type LayoutGetDeps = { load(): Promise<Layout> }

/** `layout.get` → the stored layout; it takes no input. */
export async function handleLayoutGet(input: unknown, deps: LayoutGetDeps): Promise<Layout> {
  fieldsOf(input, [], true)
  return toJson(await deps.load())
}

export type NavigateDeps = { go(target: NavigateTarget): Promise<{ how: How }> }

function navigateTargetOf(input: unknown): NavigateTarget {
  const { kind, botId, key } = fieldsOf(input, ['kind', 'botId', 'key'], false)
  if (kind === 'bot' && key === undefined && typeof botId === 'string' && isValidBotId(botId)) return { kind, botId }
  if (kind === 'agent' && botId === undefined && typeof key === 'string' && OPAQUE_ID.test(key)) return { kind, key }
  throw invalid('target is not a bot by its id or an agent by its key')
}

/** `navigate { target }` → `{ how }` (design 10). The panel never names a path, workspace or terminal. */
export async function handleNavigate(input: unknown, deps: NavigateDeps): Promise<{ how: How }> {
  const { target } = fieldsOf(input, ['target'], false)
  const { how } = await deps.go(navigateTargetOf(target))
  return toJson({ how })
}

const MAX_AVATAR_KEYS = 8

/** Design 9: a request's answer is at most 1 MiB. */
const MAX_ANSWER_BYTES = 1024 * 1024

export type AvatarGetDeps = { get(keys: readonly string[]): Promise<Record<string, string | null>> }

/**
 * `avatar.get { keys }` → `{ avatars }`. A picture that cannot fit the answer on its own is null.
 * From the first key that does not fit beside the ones before it, keys are left out, to be asked for
 * again; the first key is always answered.
 */
export async function handleAvatarGet(input: unknown, deps: AvatarGetDeps): Promise<{ avatars: Record<string, string | null> }> {
  const { keys } = fieldsOf(input, ['keys'], false)
  if (!Array.isArray(keys) || keys.length > MAX_AVATAR_KEYS) throw invalid('keys is not a list of at most 8')
  const asked = [...keys] as unknown[]
  if (!asked.every(isAvatarKey)) throw invalid('a key is not a mascot or an upload')
  const pictures = await deps.get(asked)

  const bytesOf = (avatars: Record<string, string | null>) => new TextEncoder().encode(JSON.stringify({ avatars })).length
  const empty = bytesOf({})
  const avatars: Record<string, string | null> = {}
  let size = empty
  for (const key of new Set(asked)) {
    let picture = pictures[key] ?? null
    if (bytesOf({ [key]: picture }) > MAX_ANSWER_BYTES) picture = null
    const comma = size === empty ? 0 : 1
    const added = bytesOf({ [key]: picture }) - empty + comma
    if (size + added > MAX_ANSWER_BYTES) break
    avatars[key] = picture
    size += added
  }
  return toJson({ avatars })
}

const MAX_ITEM_NUMBER = 999_999_999

export type ItemHistoryDeps = { history(botId: string, number: number): Promise<ItemHistoryAnswer> }

/**
 * `item.history { botId, number }` → one item's history. The oldest events that do not fit are left out,
 * then all that is said of the question: an id that was cut could name another question.
 */
export async function handleItemHistory(input: unknown, deps: ItemHistoryDeps): Promise<ItemHistoryAnswer> {
  const { botId, number } = fieldsOf(input, ['botId', 'number'], false)
  if (typeof botId !== 'string' || !isValidBotId(botId)) throw invalid('botId is not a bot id')
  if (!(typeof number === 'number' && Number.isSafeInteger(number) && number >= 1 && number <= MAX_ITEM_NUMBER)) {
    throw invalid('number is not a whole number of 1 to 999999999')
  }
  let answer = await deps.history(botId, number)
  const fits = () => new TextEncoder().encode(JSON.stringify(answer)).length <= MAX_ANSWER_BYTES
  while (answer.events.length > 0 && !fits()) answer = { ...answer, events: answer.events.slice(1), more: true }
  if (!fits()) answer = { events: [], more: answer.more }
  return toJson(answer)
}
