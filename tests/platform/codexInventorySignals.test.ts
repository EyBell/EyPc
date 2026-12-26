import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { runInNewContext } from 'node:vm'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const load = createRequire(import.meta.url)
const protocol = load('../../preload/codex/desktop-protocol.cjs')
const { createCodexPinStateWatcher } = load('../../preload/codex/pin-bridge.cjs')
const src = readFileSync('preload/index.js', 'utf8')
const part = (from: string, to: string) => {
  const i = src.indexOf(from), j = src.indexOf(to, i)
  if (i < 0 || j <= i) throw new Error('Expected live preload functions')
  return src.slice(i, j)
}
const threadId = 'd2345678-1234-4234-8234-123456789abc'
const name = { method: 'thread/name/updated', params: { threadId, threadName: 'unconfirmed' } }
const project = { method: 'thread/project/updated', params: { threadId, projectId: null } }
const receipt = { method: 'thread/readState/changed', params: { threadId, readState: { revision: '17' } } }

function fixture() {
  let session = 1, enabled = true, review = false
  const stdout = {}, retired = new Set<string>()
  const refresh = vi.fn(), wake = vi.fn(), unexpected = vi.fn()
  const watcher = new Map<string, (event: string, file: string) => void>()
  const api = runInNewContext([
    part('const codexInventorySignals =', 'function codexInventoryMembershipEnabled('),
    part('function validCodexThreadId(', 'function codexThreadKey('),
    part('function handleCodexServerMessage(', 'function onCodexProcessEnd('),
    part('function handleCodexStdout(', 'function sendCodexRpc('),
    '({ handleCodexStdout, codexInventorySignals, ' + part('onSessionIndex: dir =>', 'onChange: () => requestCodexPinReconciliation') + ' })'
  ].join('\n'), {
    codexProcess: { stdout }, codexRpcBuffer: '', codexDesktopProtocol: protocol, codexRetiredThreadIds: retired,
    codexSubagentDiscovery: { codexIsInternalReviewThread: () => review },
    codexInventoryMembershipEnabled: () => enabled, currentCodexInventoryScope: () => ({ session }),
    codexSnapshotScopeCurrent: (s: { session: number }) => session === s.session,
    codexNativeStatePaths: () => ({ codexHome: '/lab' }),
    requestCodexInventoryMembershipReconciliation: refresh, codexWakeNativeInventory: wake
  })
  const listener = createCodexPinStateWatcher({
    watch(dir: string, _opts: unknown, cb: (event: string, file: string) => void) {
      watcher.set(dir, cb)
      return { close() {} }
    },
    readDirectory: () => [], onSessionIndex: api.onSessionIndex, onWake: unexpected, onChange: unexpected
  })
  listener.update(['/lab', '/other'])
  const send = (msg: unknown, pipe = stdout) => api.handleCodexStdout.call(pipe, JSON.stringify(msg) + '\n')
  return { send, retired, refresh, wake, watcher, unexpected, listener, api, stdout,
    retireScope: () => session++, enabled: (v: boolean) => { enabled = v }, review: (v: boolean) => { review = v } }
}
beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

it('coalesces both metadata frames and the actual directory edge, without trusting their values', () => {
  const f = fixture()
  f.send(name)
  vi.advanceTimersByTime(55)
  f.watcher.get('/lab')!('change', 'session_index.jsonl')
  f.send(project)
  vi.advanceTimersByTime(104)
  expect(f.refresh).not.toHaveBeenCalled()
  vi.advanceTimersByTime(1)
  expect(f.refresh.mock.calls).toEqual([['watcher-event', { forceTasksOnly: true }]])
  for (let i = 0; i < 100; ++i) f.send(name)
  vi.advanceTimersByTime(1199)
  expect(f.refresh).toHaveBeenCalledTimes(1)
  f.send(project)
  vi.advanceTimersByTime(1)
  expect(f.refresh).toHaveBeenCalledTimes(2)
  expect(f.unexpected).not.toHaveBeenCalled()
  expect(f.wake).not.toHaveBeenCalled()
  expect(vi.getTimerCount()).toBe(0)
})

it('uses an index rename with no direct connection, ignores unrelated files and detached watchers', () => {
  const f = fixture(), edge = f.watcher.get('/lab')!
  f.watcher.get('/other')!('change', 'session_index.jsonl')
  edge('rename', 'other.jsonl')
  edge('change', 'session_index.jsonl.tmp')
  expect(vi.getTimerCount()).toBe(0)
  edge('rename', 'session_index.jsonl')
  vi.advanceTimersByTime(160)
  expect(f.refresh).toHaveBeenCalledTimes(1)
  f.listener.update([])
  edge('change', 'session_index.jsonl')
  vi.runAllTimers()
  expect(f.refresh).toHaveBeenCalledTimes(1)
  expect(f.unexpected).not.toHaveBeenCalled()
})

it('never treats unread snapshots or out-of-order notifications as completion/read evidence', () => {
  const f = fixture()
  for (const firstUnread of [null, { type: 'threadStart' }, { type: 'turn', turnId: 'synthetic' }]) {
    f.send({ ...receipt, params: { threadId, readState: { revision: '20', firstUnread } } })
  }
  f.send(receipt)
  expect(f.wake.mock.calls).toEqual(Array.from({ length: 4 }, () => ['readState']))
  expect(f.refresh).not.toHaveBeenCalled()
  expect(vi.getTimerCount()).toBe(0)
})

it('rejects RPC requests, malformed frames and entries outside the owner scope', () => {
  const f = fixture()
  for (const msg of [name, project, receipt]) {
    f.send({ ...msg, id: 0 })
    f.send({ ...msg, id: null })
    f.send({ ...msg, params: [] })
    f.send({ ...msg, params: { ...msg.params, threadId: 'invalid' } })
    f.send(msg, {})
    f.retired.add(threadId)
    f.send(msg)
    f.retired.clear()
    f.review(true)
    f.send(msg)
    f.review(false)
    f.enabled(false)
    f.send(msg)
    f.enabled(true)
  }
  f.send({ ...name, params: { threadId, threadName: 0 } })
  f.send({ ...project, params: { threadId } })
  for (const readState of [{}, { revision: 1 }, { revision: ' ' }, { revision: '2', firstUnread: { type: 'turn' } }]) {
    f.send({ ...receipt, params: { threadId, readState } })
  }
  expect(f.wake).not.toHaveBeenCalled()
  expect(vi.getTimerCount()).toBe(0)
  expect(f.refresh).not.toHaveBeenCalled()
})

it('drops delayed old-owner work and accepts the first complete frame of a new stream', () => {
  const f = fixture()
  f.send(name)
  f.retireScope()
  vi.runAllTimers()
  expect(f.refresh).not.toHaveBeenCalled()
  f.send(name)
  f.enabled(false)
  vi.runAllTimers()
  f.enabled(true)
  f.send(name)
  f.api.codexInventorySignals.reset()
  expect(vi.getTimerCount()).toBe(0)
  const wire = JSON.stringify(project) + '\n'
  f.api.handleCodexStdout.call(f.stdout, wire.slice(0, 11))
  f.send(name, {})
  f.api.handleCodexStdout.call(f.stdout, wire.slice(11))
  vi.advanceTimersByTime(160)
  expect(f.refresh).toHaveBeenCalledTimes(1)
})

it('checks only changed or revocable rows against the prior native index and rechecks a stale delta', () => {
  const roots = new Map(Array.from({ length: 4610 }, (_, n) =>
    [String(n), { id: String(n), archived: 0, pinned: 0, readRevision: 1 }] as const))
  const archived = { ...roots.get('3')!, archived: 1 }
  const before = new Map<string, object>([...roots, ['3', archived]])
  const current = new Map(before)
  current.set('1', { ...roots.get('1'), readRevision: 2 })
  current.set('2', { ...roots.get('2'), pinned: 1 })
  const retired = new Map([['4', 'archive-inventory-confirmed']])
  const fences = new Map([['3', {}]])
  const queue = vi.fn(() => true)
  const pin = vi.fn()
  const restore = vi.fn()
  const forget = vi.fn()
  const apply = runInNewContext(part('function codexApplyNativeInventoryIndex(', 'function codexPrimeNativeInventory(')
    + '\ncodexApplyNativeInventoryIndex', {
    resourceUsage: { changes: vi.fn() }, codexActivityInventory: new Map([['3', {}]]),
    codexRetiredThreadIds: retired, codexVerifiedOfficialThreadIds: new Set(),
    codexSideParentThreadId: () => '', codexTargetedInventoryFences: fences,
    codexLocalArchiveRecoverySuppressions: new Set(), codexWatchedRolloutCandidates: new Map(),
    scheduleCodexNativeInventoryCoverage: vi.fn(), codexForgetExternallyArchivedThread: forget, restoreCodexThreadMapping: restore,
    codexSubagentDiscovery: null, queueCodexTargetedInventoryRead: queue, requestCodexPinReconciliation: pin
  })
  const spy = vi.spyOn(before, 'get')
  const delta = { baseRows: before, changedIds: new Set(['1', '2']), removedIds: new Set() }
  expect(apply({ rows: current, delta }, { rows: before }, 123)).toMatchObject({
    changed: 3, targeted: 1, lostCoverage: false
  })
  expect(spy.mock.calls.map(([id]) => id)).toEqual(['1', '2', '3', '4'])
  expect(queue).toHaveBeenCalledExactlyOnceWith('1', undefined, 123)
  expect(pin).toHaveBeenCalledOnce()
  expect(fences.has('3')).toBe(false)
  expect(forget).toHaveBeenCalledOnce()
  expect(restore).toHaveBeenCalledWith('4')
  spy.mockClear()
  queue.mockClear()
  apply({ rows: current, delta: { ...delta, baseRows: new Map(), changedIds: new Set() } }, { rows: before }, 124)
  expect(spy).toHaveBeenCalledTimes(before.size)
  expect(queue).toHaveBeenCalledExactlyOnceWith('1', undefined, 124)
})

const inventoryBatches = load('../../preload/codex/inventory-thread-topology.cjs').createCodexInventoryThreadTopology({
  record: Object, validThreadId: Boolean, nativeString: String
})
const { createFirstTurnScheduling } = load('../../preload/codex/first-turn-scheduling.cjs')

function issuedBatches(size: number, background = false, target: Record<string, unknown> = {}, complete = true) {
  const pending: [string, Record<string, unknown>][] = Array.from({ length: size }, (_, i) => ['r' + i, { background, ...target }] as [string, Record<string, unknown>])
  const rows = new Map(pending.map(([id]) => [id, { kind: 'user', archived: 0, spawnParent: '', attachedParent: '' }]))
  const reads = new Map<number, Map<string, unknown>>()
  const take = () => inventoryBatches.codexTakeRootBatch(pending, 4, () => '', { complete, rows }, reads, 4)
  function run() {
    while (pending.length) {
      const batch = take()
      if (!batch) break
      reads.set(reads.size, batch)
    }
    return reads.size
  }
  return { pending, reads, run, rows, take }
}

it('borrows only idle member slots for indexed bursts while reserving foreground capacity', () => {
  const burst = issuedBatches(24, true)
  expect(burst.run()).toBe(4)
  expect(burst.pending).toHaveLength(20)
  burst.pending.unshift(['hot', { background: false, hint: {} }], ['new', { background: false, firstTurnUntil: 100 }])
  expect(burst.run()).toBe(6)
  expect([...burst.reads.get(4)!.keys()]).toEqual(['hot'])
  expect([...burst.reads.get(5)!.keys()]).toEqual(['new'])
  expect(issuedBatches(24).run()).toBe(8)
  // Spending must be independent of microtask boundaries. Even if every
  // arrival is flushed separately, the first seven occupy fourteen slots.
  const separate = issuedBatches(8)
  const isolated = separate.pending.splice(0)
  for (const member of isolated) {
    separate.pending.push(member)
    separate.run()
  }
  expect(separate.reads.size).toBe(8)
  expect(inventoryBatches.codexHasRoom(separate.reads, 4, 4)).toBe(false)
  separate.reads.delete(0)
  expect(inventoryBatches.codexHasRoom(separate.reads, 4, 4)).toBe(true)
  expect(issuedBatches(24, false, {}, false).run()).toBe(4)
  for (const target of [{ hint: {} }, { registryRetry: true }, { firstTurnUntil: 500 }]) {
    expect(issuedBatches(24, false, target).run()).toBe(4)
  }
})

it('does not split a full family, combine distinct roots or spend a release twice', () => {
  const burst = issuedBatches(19, true)
  for (let k = 4; k < 7; k++) burst.rows.get('r' + k)!.spawnParent = 'r3'
  expect(burst.run()).toBe(3)
  expect(burst.pending[0][0]).toBe('r3')
  burst.reads.delete(1)
  expect([...burst.take().keys()]).toEqual(['r3', 'r4', 'r5', 'r6'])
  expect(burst.pending[0][0]).toBe('r7')
})

it('borrows for an independently indexed first Turn without rewriting its priority or send time', () => {
  const queuedAt = Date.now()
  const q = issuedBatches(16, false, { queuedAt, requestedAt: 0 })
  q.rows.get('r1')!.kind = 'agent_created_thread'
  createFirstTurnScheduling({}).prioritize(q.pending, { complete: true, rows: q.rows }, () => true)
  const targets = q.pending.map(([, target]) => target)
  const before = targets.map(target => ({ ...target }))
  expect(targets.every(target => Number(target.firstTurnUntil) > queuedAt)).toBe(true)
  expect(q.run()).toBe(8)
  expect([...q.reads.values()].map(batch => [...batch.keys()])).toEqual(
    Array.from({ length: 8 }, (_, i) => ['r' + i]))
  expect(q.pending[0][0]).toBe('r8')
  expect(q.take()).toBeNull()
  q.reads.delete(2)
  expect([...q.take().keys()]).toEqual(['r8'])
  expect(targets).toEqual(before)
})

it('requires standalone evidence even when the priority field is present', () => {
  const target = { queuedAt: 100, firstTurnUntil: 650, requestedAt: 0 }
  for (const extra of [{ hint: {} }, { registryRetry: true }, { requestedAt: 300 },
    { firstTurnUntil: 50 }, { queuedAt: NaN }, { firstTurnUntil: Infinity }]) {
    expect(issuedBatches(12, false, { ...target, ...extra }).run()).toBe(4)
  }
  expect(issuedBatches(12, false, target, false).run()).toBe(4)
  expect(issuedBatches(12, true, target).run()).toBe(2)
  for (const change of [{ archived: 1 }, { kind: 'subagent' }, { spawnParent: 'missing' },
    { attachedParent: 'missing' }, { id: 'mismatch' }]) {
    const q = issuedBatches(12, false, target)
    for (const [key, row] of q.rows) {
      Object.assign(row, change)
      if (change.spawnParent) row.spawnParent += key
      if (change.attachedParent) Object.assign(row, { attachedParent: change.attachedParent + key })
    }
    expect(q.run()).toBe(4)
  }
  for (const edge of ['spawnParent', 'attachedParent']) {
    const q = issuedBatches(12, false, target)
    for (const [key, row] of [...q.rows]) q.rows.set('child-' + key, { ...row, [edge]: key })
    expect(q.run()).toBe(4)
  }
  const q = issuedBatches(12, false, target)
  for (let i = 0; i < 12; i++) q.pending.push(['side' + i, { background: true }])
  const parent = (id: string) => id.startsWith('side') ? 'r' + id.slice(4) : ''
  const take = () => inventoryBatches.codexTakeRootBatch(q.pending, 4, parent, { complete: true, rows: q.rows }, q.reads, 4)
  for (let i = 0; i < 4; i++) q.reads.set(i, take())
  expect(take()).toBeNull()
  expect(q.pending[0][0]).toBe('r4')
})

it('admits the intact foreground family behind slow singletons only if both limits allow it', () => {
  const q = issuedBatches(14)
  for (let i = 8; i <= 10; i++) q.rows.get('r' + i)!.spawnParent = 'r7'
  expect(q.run()).toBe(8)
  expect([...q.reads.get(7)!.keys()]).toEqual(['r7', 'r8', 'r9', 'r10'])
  expect(q.pending[0][0]).toBe('r11')
  expect(inventoryBatches.codexHasRoom(q.reads, 4, 4)).toBe(false)
  const full = issuedBatches(24)
  for (let i = 0; i < 12; i++) {
    if (i % 4) full.rows.get('r' + i)!.spawnParent = 'r' + (i - i % 4)
  }
  for (let i = 16; i < 19; i++) full.rows.get('r' + i)!.spawnParent = 'r15'
  expect(full.run()).toBe(6) // 3 families of four, then 3 singletons
  expect(full.pending[0][0]).toBe('r15')
  expect(full.take()).toBeNull()
  full.reads.delete(0)
  expect([...full.take().keys()]).toEqual(['r15', 'r16', 'r17', 'r18'])
})

it('keeps a first Turn with its children and rechecks live and index edges before borrowing', () => {
  const first = { queuedAt: 100, firstTurnUntil: 650, requestedAt: 0 }
  const q = issuedBatches(24, false, first)
  for (let i = 0; i < 8; i++) q.rows.get('r' + (i + 8))!.spawnParent = 'r' + i
  expect(q.run()).toBe(4)
  for (let i = 0; i < 4; i++) expect([...q.reads.get(i)!.keys()]).toEqual(['r' + i, 'r' + (i + 8)])
  const next = issuedBatches(9, false, first)
  for (let i = 0; i < 7; i++) next.reads.set(i, next.take())
  const parent = (id: string) => id === 'r0' ? 'r7' : ''
  expect(inventoryBatches.codexTakeRootBatch(next.pending, 4, parent,
    { complete: true, rows: next.rows }, next.reads, 4)).toBeNull()
  next.rows.get('r0')!.spawnParent = 'r7'
  expect(next.take()).toBeNull()
  next.rows.get('r0')!.spawnParent = ''
  expect([...next.take().keys()]).toEqual(['r7'])
})

it('scans reverse edges once per drain and forgets them on a new dispatch', () => {
  const q = issuedBatches(12, false, { queuedAt: 100, firstTurnUntil: 650, requestedAt: 0 })
  const index = { complete: true, rows: q.rows }
  const scans = vi.spyOn(q.rows, 'values')
  const take = (drain: object) => inventoryBatches.codexTakeRootBatch(q.pending, 4, () => '', index, q.reads, 4, drain)
  const first = {}
  for (let n = 0; n < 7; n++) q.reads.set(n, take(first))
  expect(scans).toHaveBeenCalledTimes(1)
  q.rows.get('r0')!.attachedParent = 'r7'
  expect(take({})).toBeNull()
  q.rows.get('r0')!.attachedParent = ''
  expect([...take({}).keys()]).toEqual(['r7'])
  expect(scans).toHaveBeenCalledTimes(3)
  scans.mockRestore()
})

it('holds the member cap even with spare operations and a waiting foreground singleton', () => {
  const q = issuedBatches(18)
  for (let i = 0; i < 16; i++) {
    if (i % 4) q.rows.get('r' + i)!.spawnParent = 'r' + (i - i % 4)
  }
  expect(q.run()).toBe(4)
  expect(inventoryBatches.codexHasRoom(q.reads, 4, 4)).toBe(false)
  expect(q.take()).toBeNull()
  expect(q.pending[0][0]).toBe('r16')
})

it('bounds speculative startup work and yields to foreground without losing queued members', async () => {
  const { coldPool } = createFirstTurnScheduling({})
  async function simulate(ms: number, opts: { busyAt?: number, busyUntil?: number, serial?: boolean, size?: number } = {}) {
    const started = Date.now(), size = opts.size ?? 1484
    const observed: number[] = [], initial: number[] = []
    let pos = 0, active = 0, peak = 0, serialEnd = 0
    const pool = coldPool(started - 2300, () => pos < (opts.busyUntil ?? 0) || pos >= (opts.busyAt ?? Infinity))
    const run = pool(10, size, async (stop?: (next: number) => boolean) => {
      while (pos < size && !stop?.(pos)) {
        const next = pos++
        peak = Math.max(peak, ++active)
        initial.push(active)
        serialEnd = Math.max(Date.now(), serialEnd) + ms
        await new Promise(resolve => setTimeout(resolve, opts.serial ? serialEnd - Date.now() : ms))
        observed.push(next)
        active--
      }
    })
    await vi.runAllTimersAsync()
    await run
    expect(observed.sort((a, b) => a - b)).toEqual(Array.from({ length: size }, (_, n) => n))
    expect(Math.max(...initial.slice(0, opts.busyUntil ?? 10))).toBeLessThanOrEqual(10)
    return { peak, end: Math.max(...initial.slice(-60)), elapsed: Date.now() - started }
  }
  expect((await simulate(15)).peak).toBe(10)
  expect((await simulate(110, { size: 100 })).peak).toBe(10)
  expect((await simulate(110, { busyAt: 3 })).peak).toBe(10)
  const recovered = await simulate(95, { busyUntil: 200 })
  expect(recovered.peak).toBe(14)
  expect(recovered.elapsed + 2300).toBeLessThan(15000)
  const idle = await simulate(110)
  expect(idle.peak).toBe(14)
  expect(idle.elapsed + 2300).toBeLessThan(15000)
  expect(await simulate(110, { busyAt: 200 })).toMatchObject({ peak: 14, end: 10 })
  expect(await simulate(10, { serial: true })).toMatchObject({ peak: 14, end: 10 })
})

it('keeps the original 15 second clock through a measured second step and short pressure', async () => {
  const { coldPool } = createFirstTurnScheduling({})
  async function exercise(delay: number, mode = '') {
    const seen: number[] = [], widths: number[] = []
    const origin = Date.now() - 2300
    let next = 0, live = 0, last = 0
    const busy = () => mode === 'blocked' || mode === 'burst' && next >= 256 && next < 356
      || mode === 'foreground' && next >= 310
    const invoke = coldPool(origin, busy)
    const finished = invoke(10, 1484, async (stop?: (pos: number) => boolean) => {
      while (next < 1484 && !stop?.(next)) {
        const index = next++
        widths.push(++live)
        const now = Date.now()
        const serial = mode === 'serial' || mode === 'late-serial' && index >= 70
          || mode === 'after-ramp' && index >= 460
        const duration = mode === 'rare' && (index + 1) % 64 === 0 ? 451 : delay
        last = (serial ? Math.max(now, last) : now) + (serial ? 12 : duration)
        await new Promise(resolve => setTimeout(resolve, last - now))
        live--
        seen.push(index)
      }
    })
    await vi.runAllTimersAsync()
    await finished
    expect(live).toBe(0)
    expect(seen.sort((a, b) => a - b)).toEqual(Array.from({ length: 1484 }, (_, k) => k))
    expect(Math.max(...widths.slice(0, 69))).toBe(10)
    expect(Math.max(...widths.slice(0, 153))).toBeLessThanOrEqual(14)
    expect(Math.max(...widths)).toBeLessThanOrEqual(16)
    return { elapsed: Date.now() - origin, widths, peak: Math.max(...widths), end: Math.max(...widths.slice(-60)) }
  }
  for (const delay of [115, 120]) expect((await exercise(delay)).elapsed).toBeLessThanOrEqual(15000)
  for (const delay of [115, 120]) expect((await exercise(delay, 'rare')).elapsed).toBeLessThanOrEqual(15000)
  const burst = await exercise(115, 'burst')
  expect(Math.max(...burst.widths.slice(278, 356))).toBeLessThanOrEqual(10)
  expect(burst.end).toBeGreaterThan(10)
  expect(burst.elapsed).toBeLessThanOrEqual(15000)
  expect((await exercise(120, 'blocked')).peak).toBe(10)
  expect((await exercise(120, 'foreground')).end).toBe(10)
  expect(await exercise(120, 'serial')).toMatchObject({ peak: 14, end: 10 })
  const late = await exercise(120, 'late-serial')
  expect([late.peak, late.end]).toEqual([14, 10])
  const degraded = await exercise(120, 'after-ramp')
  expect([degraded.peak, degraded.end]).toEqual([16, 10])
  expect(Math.max(...degraded.widths.slice(770))).toBe(10)
})

function measuredRoots() {
  const scope = { session: 1, stream: 1, domain: 'd', providerEpoch: 1 }
  const input = { writableNeedDrain: false }
  const q = issuedBatches(56, false, { queuedAt: 900, scope })
  const index = { complete: true, rows: q.rows }
  const take = (now: number, pipe = input) => inventoryBatches.codexTakeRootBatch(
    q.pending, 4, () => '', index, q.reads, 4, { input: pipe, now, waiting: q.pending.length })
  const start = (now: number) => {
    const batch = take(now)
    for (const target of batch.values()) target.requestedAt = now + 5
    q.reads.set(q.reads.size, batch)
  }
  for (let n = 0; n < 8; n++) start(1000)
  for (const [key, batch] of q.reads) {
    inventoryBatches.codexObserveReply(input, batch, key < 7 ? 1146 : 1451)
  }
  q.reads.clear()
  for (let n = 0; n < 8; n++) start(1460)
  return { ...q, take, input, scope, index }
}

it('temporarily lends three places only to independent roots with recent overlapping replies', () => {
  const { reads, input, take, pending } = measuredRoots()
  for (let n = 8; n < 11; n++) {
    const batch = take(1470)
    expect([...batch.keys()]).toEqual(['r' + (8 + n)])
    reads.set(n, batch)
  }
  expect(take(1470)).toBeNull()
  expect(pending[0][0]).toBe('r19')
  reads.delete(0)
  input.writableNeedDrain = true
  expect(take(1471)).toBeNull()
  input.writableNeedDrain = false
  expect(take(1511)).toBeNull() // Three new operations still have no write receipt.
})

it('will not reuse capacity evidence across changes of pipe, generation, priority or family', () => {
  const { take, input, pending, rows, scope, index } = measuredRoots()
  expect(take(1470, { ...input })).toBeNull()
  for (const field of ['stream', 'session', 'providerEpoch'] as const) {
    scope[field]++
    expect(take(1470)).toBeNull()
    scope[field]--
  }
  index.complete = false
  expect(take(1470)).toBeNull()
  index.complete = true
  rows.get('r44')!.spawnParent = 'r8'
  expect(take(1470)).toBeNull()
  rows.get('r44')!.spawnParent = ''
  const target = pending[8][1]
  for (const field of ['hint', 'background', 'registryRetry', 'expired', 'cancelled', 'settled']) {
    target[field] = true
    expect(take(1470)).toBeNull()
    target[field] = false
  }
  expect(take(1899)).toBeNull()
  expect(take(1470)).toBeTruthy()
})

it('distinguishes prompt in-flight reads from actual queue or transport pressure', () => {
  const now = Date.now(), scope = {}
  const target = { scope, queuedAt: now - 120, requestedAt: now - 100, expired: false }
  const batch = new Map(Array.from({ length: 4 }, (_, n) => [n, { ...target }] as const))
  const reads = new Map([[0, batch]])
  const pending = new Map()
  const { coldBusy } = createFirstTurnScheduling({ reads, scopeCurrent: (s: unknown) => s === scope })
  const pipe = { writableNeedDrain: false }
  expect(coldBusy(pending, pipe)).toBe(false)
  for (const patch of [{ writableNeedDrain: true }, { writable: false }, { destroyed: true }, { writableEnded: true }]) {
    expect(coldBusy(pending, { ...pipe, ...patch })).toBe(true)
  }
  expect(coldBusy(pending, undefined)).toBe(true)
  pending.set('urgent', {})
  expect(coldBusy(pending, pipe)).toBe(true)
  pending.clear()
  batch.set(5, target)
  expect(coldBusy(pending, pipe)).toBe(true)
  batch.delete(5)
  for (const patch of [{ requestedAt: 0 }, { expired: true }, { scope: {} }, { queuedAt: now - 141 },
    { requestedAt: now - 501, queuedAt: now - 502 }]) {
    batch.set(0, { ...target, ...patch })
    expect(coldBusy(pending, pipe)).toBe(true)
  }
  batch.set(0, target)
  expect(coldBusy(pending, pipe)).toBe(false)
})

it('keeps concurrent cold work bounded and releases borrowed workers on a switch to serial service', async () => {
  async function replay(change: boolean) {
    const began = Date.now(), size = 1484, scope = {}
    const sent = { scope, requestedAt: began, queuedAt: began - 5 }
    const reads = new Map([[0, new Map([['live', sent]])]])
    const pending = new Map(), input = { writableNeedDrain: false }
    const { coldPool, coldBusy } = createFirstTurnScheduling({ reads, scopeCurrent: (s: unknown) => s === scope })
    const pool = coldPool(began - 2300, () => coldBusy(pending, input))
    let inFlight = 0, next = 0, serialEnd = 0
    const widths: number[] = []
    const finished = pool(10, size, async (stop: (n: number) => boolean) => {
      while (next < size && !stop(next)) {
        const now = Date.now()
        if (now - sent.requestedAt > 300) {
          sent.requestedAt = now
          sent.queuedAt = now - 5
        }
        widths[next++] = ++inFlight
        const serial = change && now - began >= 2100
        if (serial) serialEnd = Math.max(now, serialEnd) + 24
        await new Promise(resolve => setTimeout(resolve, serial ? serialEnd - now : 120))
        inFlight--
      }
    })
    await vi.runAllTimersAsync()
    await finished
    expect(next).toBe(size)
    expect(inFlight).toBe(0)
    expect(Math.max(...widths)).toBe(15)
    return { elapsed: Date.now() - began + 2300, end: Math.max(...widths.slice(-80)) }
  }
  expect((await replay(false)).elapsed).toBeLessThan(15000)
  expect((await replay(true)).end).toBe(10)
})

function bulkFixture() {
  const input = Object.assign(new EventEmitter(), {
    writable: true, writableEnded: false, destroyed: false, writableNeedDrain: false, writableLength: 0
  })
  let pipe = input
  const scheduling = createFirstTurnScheduling({
    timers: { setTimeout, clearTimeout }, reads: new Map(), scopeCurrent: () => true
  })
  const calls: Array<[number, number]> = []
  const fail = (code: string) => new Error(code)
  const hold = () => {
    pipe.writableLength = 128
    pipe.writableNeedDrain = true
    scheduling.noteBlocked(pipe)
  }
  const drain = () => {
    pipe.writableNeedDrain = false
    pipe.writableLength = 0
    pipe.emit('drain')
  }
  const send = (n: number, current = () => true, stop = false, ms = 5000, foreground = false) =>
    scheduling.coldWrite(() => pipe, current, ms, (left: number) => {
      calls.push([n, left])
      if (stop) hold()
      return Promise.resolve(n)
    }, fail, foreground)
  return { input, scheduling, calls, hold, drain, send, replace: () => { pipe = Object.assign(new EventEmitter(), { writable: true,
    writableEnded: false, destroyed: false, writableNeedDrain: false, writableLength: 0 }) } }
}

it('sends active reads first after drain, in FIFO order, without extending the original timeout', async () => {
  const q = bulkFixture()
  q.hold()
  const a = q.send(1), b = q.send(2)
  vi.advanceTimersByTime(20)
  const f = q.send(3, () => true, true, 1000, true)
  const g = q.send(4, () => true, false, 1000, true)
  vi.advanceTimersByTime(5)
  expect(q.calls).toEqual([])
  q.drain()
  expect(q.calls).toEqual([[3, 995]])
  vi.advanceTimersByTime(10)
  q.drain()
  expect(await Promise.all([a, b, f, g])).toEqual([1, 2, 3, 4])
  expect(q.calls).toEqual([[3, 995], [4, 985], [1, 4965], [2, 4965]])
  expect(q.input.listenerCount('drain')).toBe(0)
})

it('does not consume foreground capacity with inventory or send expired, replaced or stale work', async () => {
  const q = bulkFixture()
  q.hold()
  const bulk = Array.from({ length: 32 }, (_, k) => q.send(k))
  await expect(q.send(32)).rejects.toThrow(/^timeout$/)
  let current = true
  const stale = q.send(80, () => current, false, 50, true)
  const expired = expect(q.send(81, () => true, false, 7, true)).rejects.toThrow(/^timeout$/)
  const active = q.send(82, () => true, false, 100, true)
  current = false
  vi.advanceTimersByTime(8)
  await expired
  q.drain()
  expect(await stale).toBeNull()
  expect(await active).toBe(82)
  expect(await Promise.all(bulk)).toHaveLength(32)
  expect(q.calls.map(([v]) => v)).toEqual([82, ...Array.from({ length: 32 }, (_, k) => k)])
  const replaced = bulkFixture()
  replaced.hold()
  const pending = replaced.send(83, () => true, false, 100, true)
  replaced.replace()
  replaced.input.emit('drain')
  await expect(pending).rejects.toThrow(/^process-exited$/)
  expect(replaced.calls).toEqual([])
})

it('holds inventory writes in FIFO order across consecutive drains and charges the original RPC clock', async () => {
  const q = bulkFixture()
  const a = q.send(0, () => true, true)
  const b = q.send(1, () => true, true)
  const c = q.send(2)
  expect(q.calls).toEqual([[0, 5000]])
  expect(q.input.listenerCount('drain')).toBe(1)
  vi.advanceTimersByTime(18)
  q.drain()
  expect(q.calls).toEqual([[0, 5000], [1, 4982]])
  const d = q.send(3)
  vi.advanceTimersByTime(19)
  q.drain()
  expect(await Promise.all([a, b, c, d])).toEqual([0, 1, 2, 3])
  expect(q.calls.slice(2)).toEqual([[2, 4963], [3, 4981]])
  expect(q.input.eventNames()).toHaveLength(0)
  expect(vi.getTimerCount()).toBe(0)
})

it('drops stale readers, keeps the original timer and never writes after timeout', async () => {
  const q = bulkFixture()
  q.hold()
  let valid = true
  const stale = q.send(0, () => valid)
  const late = expect(q.send(1, () => true, false, 40)).rejects.toThrow('timeout')
  valid = false
  vi.advanceTimersByTime(40)
  await late
  q.drain()
  await expect(stale).resolves.toBeNull()
  expect(q.calls).toEqual([])
  expect(q.input.eventNames()).toHaveLength(0)
})

it.each(['close', 'error', 'finish', 'replace'])('does not forward queued reads to a new pipe after %s', async cause => {
  const q = bulkFixture()
  q.hold()
  const pending = expect(q.send(0)).rejects.toThrow('process-exited')
  if (cause === 'replace') {
    q.replace()
    q.input.emit('drain')
  } else q.input.emit(cause)
  await pending
  q.input.emit('drain')
  expect(q.calls).toEqual([])
  expect(q.input.eventNames()).toHaveLength(0)
  expect(vi.getTimerCount()).toBe(0)
})

it('bounds pending cold writes and never bypasses a short flush, even after a run of quick drains', async () => {
  const q = bulkFixture()
  const busy = () => q.scheduling.coldBusy(new Map(), q.input)
  for (let n = 0; n < 3; n++) {
    q.hold()
    expect(busy()).toBe(true)
    vi.advanceTimersByTime(2)
    q.drain()
  }
  q.hold()
  expect(busy()).toBe(false)
  const batch = Array.from({ length: 32 }, (_, n) => q.send(n))
  await expect(q.send(32)).rejects.toThrow('timeout')
  vi.advanceTimersByTime(5)
  expect(busy()).toBe(true)
  expect(q.calls).toHaveLength(0)
  q.drain()
  expect(await Promise.all(batch)).toEqual(Array.from({ length: 32 }, (_, n) => n))
  expect(q.calls).toHaveLength(32)
  q.hold()
  expect(busy()).toBe(true)
  q.drain()
})

it('requires a complete write history and the same live bridge before lending beyond eleven', () => {
  function replay(change: 'none' | 'unverified' | 'bridge' | 'clock' | 'saturated') {
    const { pending, rows, reads } = issuedBatches(70, false, { queuedAt: 900, requestedAt: 0 })
    const scope = { domain: 'test', session: 0, stream: 1, providerEpoch: 0, bridge: { streamGeneration: 1 } }
    const input = { writableNeedDrain: false }
    const take = (now: number) => inventoryBatches.codexTakeRootBatch(pending, 4, () => '',
      { complete: true, rows }, reads, 4, { now, input, waiting: pending.length })
    const dispatch = (at: number, submitted?: number) => {
      const batch = take(at)
      expect(batch.size).toBe(1)
      Object.assign(batch.values().next().value, { scope: { ...scope }, requestedAt: at + 5, statusRequestedAt: submitted })
      reads.set(reads.size, batch)
    }
    for (let n = 0; n < 8; n++) {
      const at = n < 4 ? 1000 : 1260
      dispatch(at, n || change !== 'unverified' ? at : undefined)
    }
    for (const batch of reads.values()) inventoryBatches.codexObserveReply(input, batch, 1400)
    reads.clear()
    for (let n = 0; n < 11; n++) {
      const at = n < 8 ? 1410 : 1415 + (n - 8) * 5
      dispatch(at, at)
    }
    if (change === 'bridge') scope.bridge.streamGeneration++
    if (change === 'saturated') input.writableNeedDrain = true
    return take(change === 'clock' ? 1399 : 1430)
  }
  expect(replay('none').size).toBe(1)
  for (const mode of ['unverified', 'clock', 'bridge', 'saturated'] as const) expect(replay(mode)).toBeNull()
})

it('lets one fresh independent first turn pass a deep expired prefix only once', () => {
  for (const depth of [1, 11, 12]) {
    const { pending, rows, reads } = issuedBatches(20, false, { queuedAt: 900, requestedAt: 0 })
    for (let n = 0; n < depth; n++) pending[n][1].expired = true
    for (const n of [12, 13]) Object.assign(pending[n][1], { hint: { observedAt: 2000 }, queuedAt: 2000, firstTurnUntil: 2550 })
    const take = () => inventoryBatches.codexTakeRootBatch(pending, 4, () => '', { complete: true, rows }, reads, 4,
      { now: 2100, input: { writableNeedDrain: false }, waiting: pending.length })
    const batch = take()
    expect([...batch.keys()]).toEqual([depth < 12 ? 'r0' : 'r12'])
    if (depth === 12) {
      reads.set(0, batch)
      expect([...take().keys()]).toEqual(['r0'])
    }
  }
})

it('refills the fourteenth lane only for the same short tail after a confirmed departure', () => {
  function refill(change: 'none' | 'replace' | 'missing' | 'stale' | 'blocked' | 'family') {
    const { pending, rows, reads } = issuedBatches(32, false, { queuedAt: 900, requestedAt: 0 })
    const scope = { domain: 'd', session: 1, providerEpoch: 1, stream: 1, bridge: { streamGeneration: 1 } }
    const input = { writableNeedDrain: false }
    const take = (now: number) => inventoryBatches.codexTakeRootBatch(pending, 4, () => '',
      { complete: true, rows }, reads, 4, { input, now, waiting: pending.length })
    const start = (at: number) => {
      const batch = take(at)
      expect(batch?.size, String(at)).toBe(1)
      Object.assign(batch.values().next().value, { scope, requestedAt: at + 5, statusRequestedAt: at })
      reads.set(reads.size, batch)
    }
    for (const at of [1000, 1410]) {
      for (let n = 0; n < 8; n++) start(n < 6 ? at : at + 260)
      const survivor = at === 1410 ? reads.get(7) : undefined
      if (survivor) reads.delete(7)
      for (const batch of reads.values()) inventoryBatches.codexObserveReply(input, batch, at + 400)
      reads.clear()
      if (survivor) reads.set(0, survivor)
    }
    for (let n = 1; n < 14; n++) start(n < 8 ? 1820 : 1825 + (n - 8) * 5)
    expect(pending.length).toBe(3)
    if (change !== 'missing') inventoryBatches.codexObserveReply(input, reads.get(0), 1860)
    reads.delete(0)
    if (change === 'replace') pending[1][1] = { ...pending[1][1] }
    if (change === 'stale') reads.set(1, new Map(reads.get(1)!))
    if (change === 'blocked') input.writableNeedDrain = true
    if (change === 'family') rows.get('r31')!.spawnParent = 'r17'
    return take(1860)
  }
  expect([...refill('none').keys()]).toEqual(['r29'])
  for (const change of ['replace', 'missing', 'stale', 'blocked', 'family'] as const) expect(refill(change)).toBeNull()
})

it('sends speculative Turn and Goal reads through the same background write gate', async () => {
  const turn = vi.fn()
  const goal = vi.fn()
  const hooks = runInNewContext('({' + part('readTurn: (threadId, observation, current) =>', '\n      }) : null') + '})', {
    requestCodexRpc: turn, refreshCodexThreadGoal: goal, warmScope: {}, CODEX_THREAD_TURN_STATUS_TIMEOUT_MS: 5000,
  })
  const observation = { statusRequestedAt: 0 }
  const valid = () => true
  const onRead = vi.fn()
  await hooks.readTurn(threadId, observation, valid)
  await hooks.readGoal(threadId, onRead)
  expect(turn).toHaveBeenCalledWith('thread/turns/list', expect.objectContaining({ threadId }), 5000,
    valid, { observation: expect.objectContaining({ coldCurrent: valid }) })
  expect(turn.mock.calls[0][4].observation).toBe(observation)
  expect(goal).toHaveBeenCalledWith(threadId, expect.objectContaining({ onRead, bulk: true }))
})

it('reserves two foreground slots in each busy queue after a switch to serial replies, then recovers', async () => {
  const origin = Date.now()
  const reads = new Map([[0, new Map()]])
  const { coldPool } = createFirstTurnScheduling({ reads, timers: { setTimeout, clearTimeout } })
  const pool = coldPool(origin - 2300, () => false)
  let serialEnd = 0
  const execute = async () => {
    let cursor = 0, active = 0
    const sizes: number[][] = [[], [], []]
    const completed = new Set<number>()
    await pool(10, 1484, async (stop: (next: number) => boolean) => {
      while (cursor < 1484 && !stop(cursor)) {
        const id = cursor++, now = Date.now() - origin
        active++
        if (now < 2100) sizes[0].push(active)
        if (now > 3700 && now < 5900) sizes[1].push(active)
        if (now > 8200) sizes[2].push(active)
        const serial = now >= 2100 && now < 6100
        if (serial) serialEnd = Math.max(now, serialEnd) + 24
        const delay = serial ? serialEnd - now : 120 + Math.max(0, serialEnd - now)
        await new Promise(resolve => setTimeout(resolve, delay))
        completed.add(id)
        active--
      }
    })
    expect(completed.size).toBe(1484)
    expect(active).toBe(0)
    return sizes.map(part => Math.max(...part))
  }
  const result = Promise.all([execute(), execute()])
  await vi.runAllTimersAsync()
  expect(await result).toEqual([[15, 8, 10], [15, 8, 10]])
})

it('coalesces only concurrent yields in the same inventory scan and keeps separate worker deadlines', async () => {
  const { coldPool } = createFirstTurnScheduling({})
  const scan = coldPool(Date.now(), () => false)
  const other = coldPool(Date.now(), () => false)
  const turns: Array<() => void> = []
  const schedule = (done: () => void) => turns.push(done)
  const first = scan.pause(schedule)
  expect(scan.pause(schedule)).toBe(first)
  const independent = other.pause(schedule)
  expect(independent).not.toBe(first)
  expect(turns).toHaveLength(2)
  turns.shift()!()
  await first
  const next = scan.pause(schedule)
  expect(next).not.toBe(first)
  expect(turns).toHaveLength(2)
  turns.splice(0).forEach(done => done())
  await Promise.all([independent, next])
  for (const section of [
    part('async function readCodexThreadGoals(', '\n}'),
    part('async function readCodexThreadTurnStatuses(', '\n}'),
  ]) {
    expect(section).toContain('let lastYield = Date.now()')
    expect(section).toContain('Date.now() - lastYield >= CODEX_INVENTORY_PROJECTION_SLICE_MS')
    expect(section).toContain('pool?.pause?.(setImmediate)')
  }
})

it('skips the redundant comparison only on the first publicly visible inventory', () => {
  const fingerprint = vi.fn(() => 'same')
  const update = runInNewContext(`(previousActivityInventory, activityInventory, previousInventoryFingerprint) => {
    let codexActivityGeneration = 41
    ${part('    const firstPublicKey =', '    if (!companionTaskKernel) codexPrimeActivitySemanticFingerprints()')}
    return codexActivityGeneration
  }`, { codexActivityInventorySemanticFingerprint: fingerprint,
    codexActivityPublicEntry: (value?: { key?: string }) => ({ key: value?.key || '' }) })
  const empty = new Map()
  const rows = new Map([[threadId, { key: 'task' }]])
  expect(update(empty, rows, 'same')).toBe(42)
  expect(fingerprint).not.toHaveBeenCalled()
  expect(update(empty, empty, 'same')).toBe(41)
  expect(update(empty, new Map([[threadId, {}]]), 'same')).toBe(41)
  expect(update(rows, rows, 'same')).toBe(41)
  expect(update(rows, rows, 'different')).toBe(42)
  expect(update(rows, empty, 'different')).toBe(42)
  expect(fingerprint).toHaveBeenCalledTimes(5)
})

it('compares exact per-lane snapshots without resampling desktop interactions or skipping private branches', () => {
  const bridge = { state: 'paused', companionInteractionEvidenceForParent: vi.fn(() => ({ sequence: 3 })) }
  const inventory = new Map<string, Record<string, unknown>>()
  const branches = [{ ref: 'child', status: 'active', observedAt: 1, unreadKnown: true, hasUnreadTurn: true }]
  const evidence = vi.fn(() => ({ branches }))
  const context = {
    codexActivityInventory: inventory, codexActivitySourceFingerprint: 'a', codexDesktopBridge: bridge,
    codexPrivateBranchEvidence: evidence,
    companionCodexInventoryMatchV7: (key: string) => ({ threadId: key, known: inventory.get(key) }),
    codexActivityPublicEntry: (entry: object) => ({ ...entry })
  }
  const { sample, capture } = runInNewContext(
    part('function sampleCodexActivityEvidence(', 'function codexPrimeActivitySemanticFingerprints(')
      + '\n;({ sample: sampleCodexActivityEvidence, capture: codexActivityInventorySemanticFingerprint })', context)
  const first = { key: 'a', activityRevision: 1, status: 'active', unread: true }
  const second = { key: 'b', status: 'idle' }
  inventory.set('a', first).set('b', second)
  const baseline = capture()
  first.activityRevision++
  branches[0].observedAt++
  inventory.clear()
  inventory.set('b', second).set('a', first)
  expect(capture(baseline)).toBe(baseline)
  expect(bridge.companionInteractionEvidenceForParent).not.toHaveBeenCalled()
  expect(sample(first).nativeInteraction).toEqual({ sequence: 3 })
  expect(bridge.companionInteractionEvidenceForParent).toHaveBeenCalledTimes(1)
  evidence.mockClear()
  first.status = 'idle'
  expect(capture(baseline)).not.toBe(baseline)
  expect(evidence).toHaveBeenCalledTimes(2)
  first.status = 'active'
  first.unread = false
  expect(capture(baseline)).not.toBe(baseline)
  first.unread = true
  branches[0].hasUnreadTurn = false
  expect(capture(baseline)).not.toBe(baseline)
  branches[0].hasUnreadTurn = true
  context.codexActivitySourceFingerprint = 'b'
  expect(capture(baseline)).not.toBe(baseline)
  context.codexActivitySourceFingerprint = 'a'
  bridge.state = 'connected'
  expect(capture(baseline)).not.toBe(baseline)
  bridge.state = 'paused'
  expect(capture(baseline)).toBe(baseline)
  inventory.delete('a')
  expect(capture(baseline)).not.toBe(baseline)
  inventory.set('c', { key: 'b', status: 'active' })
  const duplicate = capture()
  inventory.set('c', { key: 'b', status: 'idle' })
  expect(capture(duplicate)).not.toBe(duplicate)
})

it('reserves foreground capacity on a single early reply followed by a late peer, except for paired fast replies', async () => {
  async function replay(paired: boolean) {
    const origin = Date.now()
    const reads = new Map([[0, new Map()]])
    const { coldPool } = createFirstTurnScheduling({ reads, timers: { setTimeout, clearTimeout } })
    const pool = coldPool(origin - 2300, () => false)
    const run = async (left: boolean) => {
      let next = 0, count = 0, low = 0, peak = 0
      const completed = new Set<number>()
      await pool(10, 1484, async (stop: (index: number) => boolean) => {
        while (next < 1484 && !stop(next)) {
          const id = next++, t = Date.now() - origin
          count++
          if (t > 1400 && t < 1950) peak = Math.max(peak, count)
          if (t > 2600 && t < 3500) low = Math.max(low, count)
          const early = t === 2040 && id % 10 === 0 && (left || paired)
          const late = !left && t === 2040 && id % 10 === 1
          await new Promise(resolve => setTimeout(resolve, early ? 70 : late ? 150 : 120))
          completed.add(id)
          count--
        }
      })
      expect(completed.size).toBe(1484)
      expect(peak).toBeGreaterThan(10)
      return low
    }
    const joined = Promise.all([run(true), run(false)])
    await vi.runAllTimersAsync()
    return joined
  }
  expect(await replay(false)).toEqual([10, 10])
  expect(await replay(true)).toEqual([15, 15])
})
