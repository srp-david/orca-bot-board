// Runs src/worker.ts's activate(orca) over Orca's mock host (orca plugin test).
import { assert, mockHost, mountWorker, test } from 'orca/testing'
import * as main from './worker'

test('the worker activates and deactivates without asking the host for anything', async () => {
  const host = mockHost()
  const worker = await mountWorker(main, { host })
  assert.deepEqual(worker.refusals, [])
  assert.deepEqual(worker.posts, [])
  assert.deepEqual(host.data().storage, {})
  await worker.deactivate()
  assert.deepEqual(host.calls, [])
})
