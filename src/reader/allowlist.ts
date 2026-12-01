// The only place the orca commands this plugin may run are written down (docs/design.md 12.1):
// nine data reads and two that open this plugin's own panel. A query that does not match one of
// these shapes exactly is rejected before anything runs.

/** `orca bot item list --status` words, from `orca bot item list` in Orca 1.4.283. */
export const ITEM_STATUSES = ['planned', 'in-progress', 'waiting', 'needs-you', 'done', 'canceled'] as const

export type ItemStatus = (typeof ITEM_STATUSES)[number]

export type Query =
  | { kind: 'bot.list' }
  | { kind: 'bot.item.list'; bot: string; status?: ItemStatus; limit?: number; cursor?: string }
  | { kind: 'bot.item.show'; item: string }
  | { kind: 'bot.work.list'; bot: string }
  | { kind: 'bot.chats'; bot: string }
  | { kind: 'worktree.ps'; limit: number }
  | { kind: 'automations.list' }
  | { kind: 'orchestration.inbox'; limit: number }
  | { kind: 'orchestration.workerList'; limit?: number }
  | { kind: 'plugin.list' }
  | { kind: 'plugin.open'; key: string }

export type QueryKind = Query['kind']

export type ArgsResult = { ok: true; args: readonly string[] } | { ok: false; reason: string }

type Field = { required: boolean; valid: (value: unknown) => boolean }

/** Every field but `kind`, each with its check; `args` runs only on a query that passed them. */
type Shape<Q extends Query> = {
  fields: { [F in Exclude<keyof Q, 'kind'>]-?: Field }
  args: (query: Q) => string[]
}

const matches = (pattern: RegExp) => (value: unknown) =>
  typeof value === 'string' && pattern.test(value) && !value.includes('--')

const wholeNumber = (min: number, max: number) => (value: unknown) =>
  typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max

const uuid = matches(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i)
const itemNumber = matches(/^[0-9]{1,9}$/)
const cursor = matches(/^[0-9A-Za-z:_-]{1,400}$/)
const pluginKey = matches(/^[a-z0-9][a-z0-9._-]{0,80}\.bot-board$/)
const itemStatus = (value: unknown) => (ITEM_STATUSES as readonly unknown[]).includes(value)

const required = (valid: Field['valid']): Field => ({ required: true, valid })
const optional = (valid: Field['valid']): Field => ({ required: false, valid })

/** `[flag, value]` when the value is set, nothing when it is not. */
const flag = (name: string, value: string | number | undefined): string[] =>
  value === undefined ? [] : [name, String(value)]

const SHAPES: { [K in QueryKind]: Shape<Extract<Query, { kind: K }>> } = {
  'bot.list': { fields: {}, args: () => ['bot', 'list', '--json'] },
  'bot.item.list': {
    fields: {
      bot: required(uuid),
      status: optional(itemStatus),
      limit: optional(wholeNumber(1, 100)),
      cursor: optional(cursor),
    },
    args: (q) => [
      'bot', 'item', 'list', '--bot', q.bot,
      ...flag('--status', q.status), ...flag('--limit', q.limit), ...flag('--cursor', q.cursor),
      '--json',
    ],
  },
  'bot.item.show': {
    fields: { item: required(itemNumber) },
    args: (q) => ['bot', 'item', 'show', q.item, '--json'],
  },
  'bot.work.list': {
    fields: { bot: required(uuid) },
    args: (q) => ['bot', 'work', 'list', '--bot', q.bot, '--json'],
  },
  'bot.chats': {
    fields: { bot: required(uuid) },
    args: (q) => ['bot', 'chats', '--bot', q.bot, '--json'],
  },
  'worktree.ps': {
    fields: { limit: required(wholeNumber(1, 500)) },
    args: (q) => ['worktree', 'ps', '--limit', String(q.limit), '--json'],
  },
  'automations.list': { fields: {}, args: () => ['automations', 'list', '--json'] },
  'orchestration.inbox': {
    fields: { limit: required(wholeNumber(1, 100)) },
    args: (q) => ['orchestration', 'inbox', '--limit', String(q.limit), '--full', '--json'],
  },
  'orchestration.workerList': {
    fields: { limit: optional(wholeNumber(1, 100)) },
    args: (q) => ['orchestration', 'worker-list', ...flag('--limit', q.limit), '--json'],
  },
  'plugin.list': { fields: {}, args: () => ['plugin', 'list', '--json'] },
  'plugin.open': {
    fields: { key: required(pluginKey) },
    args: (q) => ['plugin', 'open', q.key, '--panel', 'board', '--json'],
  },
}

const reject = (reason: string): ArgsResult => ({ ok: false, reason })

/**
 * A copy of `raw`'s own data fields, each read exactly once, or undefined when `raw` is not a
 * plain object (an array, a class instance, an odd prototype) or has a getter or a symbol key.
 * Checking the copy and building the arguments from it means the values that were checked are
 * the values that run: nothing inherited, nothing that answers differently on a second read.
 * An object that throws when looked at (a revoked proxy, a proxy trap that throws) is not plain
 * either, so it is undefined too rather than an exception.
 */
function ownFields(raw: unknown): Record<string, unknown> | undefined {
  if (typeof raw !== 'object' || raw === null) return undefined
  try {
    if (Array.isArray(raw)) return undefined
    const proto: unknown = Object.getPrototypeOf(raw)
    if (proto !== Object.prototype && proto !== null) return undefined
    const copy: Record<string, unknown> = Object.create(null)
    for (const key of Reflect.ownKeys(raw)) {
      if (typeof key !== 'string') return undefined
      const descriptor = Object.getOwnPropertyDescriptor(raw, key)
      if (descriptor === undefined || !('value' in descriptor)) return undefined
      copy[key] = descriptor.value
    }
    return copy
  } catch {
    return undefined
  }
}

/**
 * The argument array for `query`, or why it is rejected. The query is checked field by field
 * even though it is typed: its values come from panel requests and CLI output. A reason names
 * the kind and field, never the value.
 */
export function commandArgs(query: Query): ArgsResult {
  const record = ownFields(query)
  if (record === undefined) return reject('query is not a plain object of its own fields')
  const kind = record.kind
  if (typeof kind !== 'string' || !Object.hasOwn(SHAPES, kind)) {
    return reject('query kind is not allowed')
  }
  const shape = SHAPES[kind as QueryKind] as Shape<Query>
  const fields = shape.fields as Record<string, Field>
  for (const name of Object.keys(record)) {
    if (name !== 'kind' && !Object.hasOwn(fields, name)) return reject(`${kind}: has a field it does not take`)
  }
  for (const [name, field] of Object.entries(fields)) {
    const value = record[name]
    if (value === undefined) {
      if (field.required) return reject(`${kind}: ${name} is missing`)
    } else if (!field.valid(value)) {
      return reject(`${kind}: ${name} is not valid`)
    }
  }
  return { ok: true, args: shape.args(record as Query) }
}
