import { createRequire } from 'node:module'
import { expect, it, vi } from 'vitest'

const load = createRequire(import.meta.url)
const api = load('../../preload/codex/inventory-thread-topology.cjs').createCodexInventoryThreadTopology({
  record: Object, validThreadId: Boolean, nativeString: String
})

function queue() {
  const input = { writableNeedDrain: false }
  const scope = { domain: 'local', stream: 2, session: 1, providerEpoch: 3, bridge: { streamGeneration: 2 } }
  const reads = new Map<number, Map<string, object>>()
  const pending = Array.from({ length: 70 }, (_, i) => {
    const target = { background: false, queuedAt: 900, requestedAt: 0 }
    return ['r' + i, target] as const
  })
  const rows = new Map(pending.map(([id]) => [id, { id, kind: 'user', archived: 0, spawnParent: '', attachedParent: '' }]))
  const links = new Map<string, string>()
  const parent = vi.fn((id: string) => links.get(id))
  const take = (now = 1430) => api.codexTakeRootBatch(pending, 4, parent, { rows, complete: true },
    reads, 4, { now, input, waiting: pending.length })
  const start = (now: number) => {
    const batch = take(now)
    expect(batch.size).toBe(1)
    Object.assign(batch.values().next().value, { scope, statusRequestedAt: now, requestedAt: now + 5 })
    reads.set(reads.size, batch)
  }
  function prime() {
    for (let i = 0; i < 8; i++) start(i < 4 ? 1000 : 1260)
    for (const batch of reads.values()) api.codexObserveReply(input, batch, 1400)
    reads.clear()
    for (let i = 0; i < 11; i++) start(i < 8 ? 1410 : 1415 + (i - 8) * 5)
    parent.mockClear()
  }
  return { links, rows, pending, reads, take, parent, prime }
}

it('checks each remaining peer once when lending and keeps the first target and its original clock', () => {
  const q = queue()
  q.prime()
  const [head, ...rest] = q.pending
  const batch = q.take()
  expect([...batch.keys()]).toEqual([head[0]])
  expect(batch.get(head[0])).toBe(head[1])
  expect(head[1]).toEqual({ background: false, queuedAt: 900, requestedAt: 0 })
  expect(q.pending).toEqual(rest)
  const checks = q.parent.mock.calls.map(([id]) => id)
  for (const [id] of rest) expect(checks.filter(k => k === id)).toHaveLength(1)
})

it('rejects a live link at the tail and rechecks repaired reverse edges on each new drain', () => {
  const q = queue()
  q.prime()
  const scans = vi.spyOn(q.rows, 'values')
  const head = q.pending[0][0]
  const tail = q.pending.at(-1)![0]
  q.links.set(tail, head)
  expect(q.take()).toBeNull()
  expect(scans).toHaveBeenCalledTimes(1)
  q.links.clear()
  const child = q.rows.get('r0')! // already returned, outside both reads and pending
  child.attachedParent = tail
  expect(q.take()).toBeNull()
  child.attachedParent = ''
  child.spawnParent = 'r8' // in flight
  expect(q.take()).toBeNull()
  child.spawnParent = ''
  expect([...q.take().keys()]).toEqual([head])
  expect(scans).toHaveBeenCalledTimes(4)
  scans.mockRestore()
})

it('requires a valid first-turn clock and unique membership even after eleven confirmed writes', () => {
  const q = queue()
  q.prime()
  const [id, target] = q.pending[0]
  const first = Object.assign(target, { firstTurnUntil: target.queuedAt })
  expect(q.take()).toBeNull()
  first.firstTurnUntil = Infinity
  expect(q.take()).toBeNull()
  first.firstTurnUntil = target.queuedAt + 550
  q.pending.push(q.pending[0])
  expect(q.take()).toBeNull()
  q.pending.pop()
  q.links.set('r8', id)
  expect(q.take()).toBeNull()
  q.links.clear()
  const batch = q.take()
  expect([...batch.keys()]).toEqual([id])
  expect(batch.get(id)).toBe(first)
  expect(first.firstTurnUntil).toBe(1450)
})

it('keeps direct and indirect relatives together without absorbing cycles or an eighth parent hop', () => {
  const q = queue()
  q.links.set('r1', 'r0')
  q.rows.get('r2')!.spawnParent = 'r1'
  q.links.set('r3', 'r4')
  q.links.set('r4', 'r3')
  for (let i = 5; i <= 12; i++) q.links.set('r' + i, i === 12 ? 'r0' : 'r' + (i + 1))
  expect([...q.take().keys()]).toEqual(['r0', 'r1', 'r2', 'r6'])
  expect([...q.take().keys()]).toEqual(['r3'])
  expect([...q.take().keys()]).toEqual(['r4'])
  expect([...q.take().keys()]).toEqual(['r5'])
})
