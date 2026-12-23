import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import vm from 'node:vm'
import { describe, expect, it, vi } from 'vitest'

const require = createRequire(import.meta.url)

// Exercise the exact preload owner with content-free host doubles. The
// integration suite independently guards waiting/Plan/runtime state semantics.
function harness() {
  const source = fs.readFileSync(path.resolve('preload/index.js'), 'utf8')
  const clearBegin = source.indexOf('function codexClearPublishedRolloutStart(')
  const clearEnd = source.indexOf('\nfunction codexFinishRolloutObservation(', clearBegin)
  const begin = source.indexOf('function codexRefreshRolloutDecisionTracker(')
  const end = source.indexOf('\nfunction codexRefreshRolloutDecisionTrackers(', begin)
  const known = { key: 'root', lastTurnId: 'first-turn' }
  const state = { input: { pending: true, correlations: new Set(['question']), turnId: known.lastTurnId },
    plan: { pending: false }, runtime: { phase: 'active' } }
  const tracker: any = { candidate: 'synthetic', signature: '100:1', size: 100, inputCorrelations: new Set() }
  let stat = { isFile: () => true, size: 100, mtimeMs: 1, ctimeMs: undefined as number | undefined, dev: 1, ino: 2 }
  const parse = vi.fn(() => state)
  const apply = vi.fn((..._args: any[]) => true)
  const pendingStart = vi.fn()
  const queueRead = vi.fn()
  const getActivityCheckpoint = vi.fn()
  const sandbox: any = { fs: { statSync: () => stat }, codexRolloutDecisionTrackers: new Map([['thread', tracker]]),
    codexActivityInventory: new Map([['thread', known]]),
    codexCausalDomain: 'test-domain', codexRolloutRuntimeState: { codexRolloutPendingRootStart: pendingStart },
    companionTaskStateBridge: null, companionTaskKernel: { getActivityCheckpoint },
    companionCausalKey: (_provider: string, key: string, turn: string) => `${key}/${turn}`,
    codexDesktopRequestCorrelation: ({ id }: { id: string }) => id,
    queueCodexTargetedInventoryRead: queueRead,
    codexTimestampMs: (value: number) => value, codexRolloutDecisionState: parse, codexApplyRolloutDecisionState: apply }
  vm.runInNewContext(`${source.slice(clearBegin, clearEnd)}\n${source.slice(begin, end)}`, sandbox)
  return { tracker, state, known, parse, apply, pendingStart, queueRead, getActivityCheckpoint, refresh: sandbox.codexRefreshRolloutDecisionTracker,
    stat(value: Partial<typeof stat>) { stat = { ...stat, ...value } } }
}

describe('rollout decision cache', () => {
  it('parses once for 1,000 unchanged process probes and reapplies live evidence every time', () => {
    const h = harness()
    for (let i=0;i<1000;i++) h.refresh('thread', { force: true, observeRuntime: true })
    expect(h.parse).toHaveBeenCalledTimes(1)
    expect(h.apply).toHaveBeenCalledTimes(1000)
    expect(h.apply.mock.calls[999][1]).toBe(h.state)
    expect(h.apply.mock.calls[999][3]).toMatchObject({ observeRuntime: true })
  })
  it('invalidates on append, same-size rewrite, truncation, and size change with unchanged timestamp', () => {
    const h = harness();h.refresh('thread',{force:true})
    for (const stat of [{size:110},{mtimeMs:2},{size:90},{size:100}]) {
      h.stat(stat);h.refresh('thread',{force:true})
    }
    expect(h.parse).toHaveBeenCalledTimes(5)
    expect(h.tracker.signature).toBe('100:2')
  })
  it('rechecks an equal-size rewrite when only ctime changes and rejects a race during the read', () => {
    const h = harness()
    h.stat({ ctimeMs: 20 })
    h.refresh('thread', { force: true })
    h.refresh('thread', { force: true })
    expect(h.parse).toHaveBeenCalledTimes(1)
    h.stat({ ctimeMs: 21 })
    h.parse.mockImplementationOnce(() => { h.stat({ ctimeMs: 22 }); return h.state })
    const count = h.apply.mock.calls.length
    expect(h.refresh('thread', {})).toBe(false)
    expect(h.apply).toHaveBeenCalledTimes(count)
    h.refresh('thread', {})
    expect(h.parse).toHaveBeenCalledTimes(3)
    expect(h.apply).toHaveBeenCalledTimes(count + 1)
  })

  it('reapplies cached state after close/reopen without reparsing or delaying the existing reducer', () => {
    const h=harness();h.refresh('thread',{force:true,observeRuntime:true})
    h.tracker.rolloutLiveSequence=0;h.tracker.externalOpen=false
    h.refresh('thread',{force:true,observeRuntime:true})
    expect(h.parse).toHaveBeenCalledTimes(1)
    expect(h.apply).toHaveBeenCalledTimes(2)
    expect(h.apply.mock.calls[1][1].input.pending).toBe(true)
  })
  it('reparses an unchanged tail when its native Turn changes without seeding old pending requests', () => {
    const h = harness()
    h.refresh('thread', { force: true })
    h.known.lastTurnId = 'next-turn'
    const next = { ...h.state, input: { pending: false, correlations: new Set<string>(), turnId: 'next-turn' } }
    h.parse.mockReturnValueOnce(next)
    h.refresh('thread', { emit: false })
    expect(h.parse).toHaveBeenCalledTimes(2)
    expect(h.parse).toHaveBeenLastCalledWith('synthetic', expect.any(Object), undefined, 0, 'next-turn', undefined, undefined)
    expect(h.tracker.inputTurnId).toBe('next-turn')
    expect(h.apply.mock.calls[1][1]).toBe(next)
    expect(h.refresh('thread')).toBe(false)
  })
  it('does not advance the signature on a parsing failure and retries the same changed file', () => {
    const h=harness();h.refresh('thread',{force:true});h.stat({size:120,mtimeMs:2})
    h.parse.mockImplementationOnce(()=>{throw new Error('read-failed')})
    expect(h.refresh('thread',{})).toBe(false)
    expect(h.tracker.signature).toBe('100:1')
    h.refresh('thread',{})
    expect(h.parse).toHaveBeenCalledTimes(3)
    expect(h.tracker.signature).toBe('120:2')
  })
  it('retries an unverified tail without applying it as an empty pending sample', () => {
    const h = harness()
    h.parse.mockImplementationOnce(() => null as unknown as typeof h.state)
    expect(h.refresh('thread')).toBe(false)
    expect(h.tracker.signature).toBe('100:1')
    expect(h.apply).not.toHaveBeenCalled()
    expect(h.refresh('thread')).toBe(true)
    expect(h.tracker.signature).toBe('100:1')
    expect(h.parse).toHaveBeenCalledTimes(2)
    expect(h.apply).toHaveBeenCalledTimes(1)
  })
  it('keeps unchanged event callbacks cheap and forwards changed appends immediately', () => {
    const h=harness();h.refresh('thread',{force:true});h.parse.mockClear();h.apply.mockClear()
    expect(h.refresh('thread',{})).toBe(false)
    expect(h.parse).not.toHaveBeenCalled();expect(h.apply).not.toHaveBeenCalled()
    h.stat({size:101});h.refresh('thread',{emit:false})
    expect(h.parse).toHaveBeenCalledTimes(1)
    expect(h.apply.mock.calls[0][2]).toBe(false)
    expect(h.apply.mock.calls[0][3]).toMatchObject({observeRuntime:true})
  })
  it('retains an ambiguous append and replays the same file only with its ordered pair', () => {
    const h = harness()
    h.refresh('thread')
    h.stat({ size: 120, mtimeMs: 2 })
    h.pendingStart.mockReturnValueOnce({ turnId: 'next-turn', predecessorId: 'first-turn', edgeAt: 200 })
    h.refresh('thread')
    expect(h.queueRead).toHaveBeenCalledExactlyOnceWith('thread', undefined, expect.any(Number))
    expect(h.refresh('thread', { orderedRootTurn: { id: 'next-turn', predecessorId: 'other-turn' } })).toBe(false)
    expect(h.parse).toHaveBeenCalledTimes(2)

    const pair = { id: 'next-turn', predecessorId: 'first-turn' }
    const runtime = { phase: 'active', turnId: pair.id, predecessorId: pair.predecessorId }
    h.parse.mockReturnValueOnce({ ...h.state, runtime })
    h.apply.mockImplementationOnce(() => { h.known.lastTurnId = pair.id; return true })
    expect(h.refresh('thread', { orderedRootTurn: pair, emit: false })).toBe(true)
    expect(h.parse).toHaveBeenLastCalledWith('synthetic', expect.any(Object), expect.any(Set), 0, 'first-turn', undefined, pair)
    expect(h.apply.mock.calls.at(-1)?.[1].runtime).toMatchObject({ ...runtime, appended: true, startAppended: true })
    expect(h.tracker.rolloutPendingRootStart).toMatchObject({ turnId: pair.id, predecessorId: pair.predecessorId })
    h.getActivityCheckpoint.mockReturnValue({ causalDomain: 'test-domain', causalKey: 'root/next-turn', phase: 'running' })
    h.refresh('thread', { force: true })
    expect(h.tracker.rolloutPendingRootStart).toBeUndefined()
  })
  it('keeps matching progress and the native start when a truncated same-second pair needs ordering', () => {
    const { createCodexRolloutRuntimeState } = require('../../preload/codex/rollout-runtime-state.cjs')
    const reader = createCodexRolloutRuntimeState({
      record: (value: unknown) => value ?? {}, rolloutTimestampMs: (...stamps: number[]) => {
        const stamp = stamps.find(value => Number.isFinite(value) && value > 0) || 0
        return stamp < 10_000_000_000 ? stamp * 1000 : stamp
      }
    })
    const epoch = 1_701_000_100_000
    const a = { lastTurnId: 'first-turn', lastTurnStartedAt: epoch + 120, turnStartedAtPrecisionMs: 1 }
    const b = { id: 'next-turn', predecessorId: a.lastTurnId, startedAt: epoch, turnStartedAtPrecisionMs: 1000 }
    const event = (type: string, timestamp: number, turnId: string) =>
      JSON.stringify({ type: 'event_msg', timestamp, payload: { type, turn_id: turnId } }) + '\n'
    const truncated = event('task_complete', epoch / 1000, a.lastTurnId)
    const append = event('task_started', epoch + 172, b.id) + event('item_completed', epoch + 1004, b.id)
    const parse = (orderedTurn?: typeof b) =>
      reader.codexRolloutRuntimeStateText(truncated + append, Buffer.byteLength(append), orderedTurn, b.id)
    const ambiguous = parse()
    expect(ambiguous).toMatchObject({ turnId: a.lastTurnId, phase: 'completed', observedTurnId: b.id, observedTurnProgressAt: epoch + 1004 })
    expect(reader.codexRolloutPendingRootStart(ambiguous, a)).toMatchObject({ turnId: b.id, predecessorId: a.lastTurnId })

    const resolved = parse(b)
    expect(reader.codexRolloutRuntimeForTurn(resolved, { known: a, cachedTurn: b, appended: true }))
      .toMatchObject({ turnId: b.id, predecessorId: a.lastTurnId, startedAt: epoch + 172, turnStartedAtPrecisionMs: 1 })
    expect(reader.codexRolloutRuntimeForTurn({ ...resolved, startedAt: epoch, turnStartedAtPrecisionMs: 1000 }, { known: a, appended: true }))
      .toMatchObject({ turnId: b.id, predecessorId: a.lastTurnId })
  })
  it('requires the exact member terminal kind when two outcomes share the stopped phase', () => {
    const { createCodexInventoryTurnFields } = require('../../preload/codex/inventory-turn-fields.cjs')
    const fields = createCodexInventoryTurnFields({ timestampMs: Number })
    const before = { causalKey: 'turn', causalDomain: 'source', phase: 'running', phaseRevision: 1 }
    const after = { ...before, phase: 'stopped', phaseRevision: 2 }
    expect(fields.codexTargetedTurnAdmission({ status: 'interrupted' }, 'turn', 'source', before, after, true, 'turn-failed')).toBe('held')
    expect(fields.codexTargetedTurnAdmission({ status: 'failed' }, 'turn', 'source', before, after, true, 'turn-failed')).toBe('admitted')
  })
})
