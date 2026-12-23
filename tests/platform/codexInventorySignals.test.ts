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
