// AC-6: text longer than its design 5.1 limit (in code points) is cut and marked with `…`, and a
// surrogate pair is never split. Each kind of field is checked at limit − 1, limit and limit + 1.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { RawInput } from '../src/model/snapshot.ts'
import { agentKey, build } from '../src/model/snapshot.ts'
import type { Snapshot } from '../src/protocol.ts'
import { loadRaw } from './snapshot-fixtures.ts'

/** Every code point is a surrogate pair, so a cut by UTF-16 units would show. */
const PAIR = '\u{1F600}'
const textOf = (codePoints: number) => PAIR.repeat(codePoints)

type Field = {
  name: string
  limit: number
  set: (raw: RawInput, text: string) => void
  get: (snap: Snapshot) => string | null | undefined
}

const hubId = (raw: RawInput) => raw.bots!.data!.bots[0].id
const hubItems = (raw: RawInput) => raw.items![hubId(raw)]!.data!.items
const firstMessage = (raw: RawInput) => raw.inbox!.data!.messages[0]
const flowOf = (snap: Snapshot, raw: RawInput) => snap.flows.find((f) => f.id === firstMessage(raw).id)
const decisionItem = (snap: Snapshot) => snap.items.find((i) => i.number === 1)
const linkedItem = (raw: RawInput) => hubItems(raw).find((i) => i.number === 7)!
const firstWorker = (raw: RawInput) => raw.workers!.data!.workers[0]

/** Hub's first item (#1) is its needs-you decision; bot-e (bot 6) owns the waiting item. */
const FIELDS: Field[] = [
  { name: 'Bot.specialty', limit: 150, set: (r, t) => { r.bots!.data!.bots[0].specialty = t }, get: (s) => s.bots[0].specialty },
  { name: 'Bot.lastSaid', limit: 160, set: (r, t) => { r.chats![hubId(r)]!.data!.chats[0].lastSaid = t }, get: (s) => s.bots[0].lastSaid },
  { name: 'Bot.name', limit: 160, set: (r, t) => { r.bots!.data!.bots[0].name = t }, get: (s) => s.bots[0].name },
  { name: 'Item.title', limit: 140, set: (r, t) => { hubItems(r)[0].title = t }, get: (s) => decisionItem(s)?.title },
  { name: 'Item.question.text', limit: 4000, set: (r, t) => { hubItems(r)[0].question!.text = t }, get: (s) => decisionItem(s)?.question?.text },
  { name: 'Item.question.gist', limit: 160, set: (r, t) => { hubItems(r)[0].question!.gist = t }, get: (s) => decisionItem(s)?.question?.gist },
  {
    name: 'Item.question.decisions[].replies[].label',
    limit: 160,
    set: (r, t) => { hubItems(r)[0].question!.decisions[0].replies[0].label = t },
    get: (s) => decisionItem(s)?.question?.decisions[0].replies[0].label,
  },
  { name: 'Item.chat.title', limit: 160, set: (r, t) => { hubItems(r)[0].chat!.title = t }, get: (s) => decisionItem(s)?.chat.title },
  {
    name: 'Item.wait.text',
    limit: 160,
    set: (r, t) => { r.items![r.bots!.data!.bots[5].id]!.data!.items.find((i) => i.status === 'waiting')!.wait!.text = t },
    get: (s) => s.items.find((i) => i.status === 'waiting')?.wait?.text,
  },
  { name: 'Agent.title', limit: 120, set: (r, t) => { r.worktrees!.data!.worktrees[0].agents[0].taskTitle = t }, get: (s) => s.agents[0].title },
  { name: 'Flow.subject', limit: 120, set: (r, t) => { firstMessage(r).subject = t }, get: (s) => s.flows.find((f) => f.id === 'msg_002001')?.subject },
  { name: 'Flow.firstLine', limit: 160, set: (r, t) => { firstMessage(r).body = t }, get: (s) => s.flows.find((f) => f.id === 'msg_002001')?.firstLine },
  { name: 'Automation.name', limit: 160, set: (r, t) => { r.automations!.data!.automations[0].name = t }, get: (s) => s.automations[0].name },
  // Optional or seldom-filled text the demo leaves empty or short.
  { name: 'Bot.provider', limit: 160, set: (r, t) => { r.bots!.data!.bots[0].agent = t }, get: (s) => s.bots[0].provider },
  {
    name: 'Item.question.decisions[].question',
    limit: 160,
    set: (r, t) => { hubItems(r)[0].question!.decisions[0].question = t },
    get: (s) => decisionItem(s)?.question?.decisions[0].question,
  },
  {
    name: 'Item.question.decisions[].replies[].detail',
    limit: 160,
    set: (r, t) => { hubItems(r)[0].question!.decisions[0].replies[0].detail = t },
    get: (s) => decisionItem(s)?.question?.decisions[0].replies[0].detail,
  },
  {
    name: 'Item.links[].state',
    limit: 160,
    set: (r, t) => { linkedItem(r).links[0].state = t },
    get: (s) => s.items.find((i) => i.number === 7)?.links[0].state,
  },
  {
    name: 'Item.links[].title',
    limit: 160,
    set: (r, t) => { linkedItem(r).links[0].title = t },
    get: (s) => s.items.find((i) => i.number === 7)?.links[0].title,
  },
  { name: 'Agent.provider', limit: 160, set: (r, t) => { r.worktrees!.data!.worktrees[0].agents[0].agentType = t }, get: (s) => s.agents[0].provider },
  { name: 'Agent.workspace (workspace agent)', limit: 160, set: (r, t) => { r.worktrees!.data!.worktrees[0].displayName = t }, get: (s) => s.agents[0].workspace },
  {
    name: 'Agent.workspace (worker)',
    limit: 160,
    set: (r, t) => { firstWorker(r).workspace = t },
    get: (s) => s.agents.find((a) => a.key === agentKey('worker', 'ctx_200061'))?.workspace,
  },
  {
    name: 'SourceStatus.error.code',
    limit: 160,
    set: (r, t) => { r.inbox!.error = { code: t, message: 'read timed out' } },
    get: (s) => s.sources.find((x) => x.source === 'inbox')?.error?.code,
  },
  {
    name: 'SourceStatus.error.message',
    limit: 160,
    set: (r, t) => { r.inbox!.error = { code: 'timeout', message: t } },
    get: (s) => s.sources.find((x) => x.source === 'inbox')?.error?.message,
  },
]

for (const field of FIELDS) {
  test(`${field.name} keeps up to ${field.limit} code points and cuts longer text with …`, () => {
    for (const length of [field.limit - 1, field.limit, field.limit + 1]) {
      const { raw, baseTime } = loadRaw('hub')
      const text = textOf(length)
      field.set(raw, text)
      const out = field.get(build(raw, null, baseTime, null))
      assert.equal(typeof out, 'string', `${field.name} at ${length}`)
      const value = out as string
      if (length <= field.limit) {
        assert.equal(value, text, `${field.name} at ${length} is kept whole`)
      } else {
        assert.equal(value, textOf(field.limit - 1) + '…', `${field.name} at ${length} is cut and marked`)
        assert.equal([...value].length, field.limit, `${field.name} at ${length} fits the limit`)
      }
      assert.ok(value.isWellFormed(), `${field.name} at ${length} has no lone surrogate`)
    }
  })
}

test('the flow subject field picked above is the first inbox message', () => {
  const { raw, baseTime } = loadRaw('hub')
  assert.equal(firstMessage(raw).id, 'msg_002001')
  assert.ok(flowOf(build(raw, null, baseTime, null), raw))
})

test('the link and worker picked above exist in the hub demo', () => {
  const { raw } = loadRaw('hub')
  assert.equal(linkedItem(raw).links.length, 1)
  assert.equal(firstWorker(raw).dispatchId, 'ctx_200061')
})
