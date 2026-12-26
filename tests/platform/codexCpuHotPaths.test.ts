import * as fs from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, posix } from 'node:path'
import { runInNewContext } from 'node:vm'
import { describe, expect, it, vi } from 'vitest'

const require = createRequire(import.meta.url)
const { createCodexSubagentDiscovery } = require('../../preload/codex/subagent-discovery.cjs')
const { createCodexNativeRegistry } = require('../../preload/codex/native-registry.cjs')
const { cloneCodexDesktopValue } = require('../../preload/codex/desktop-shadow.cjs')
const id = '027941ac-0d52-4000-8000-000000000001'
const other = '027941ac-0d52-4000-8000-000000000002'

function inventory() {
  let inode = 2
  let reads = 0
  let rows: unknown[] = []
  const subject = createCodexSubagentDiscovery({
    path: posix, validThreadId: Boolean,
    fs: { readdirSync: () => ['state_5.sqlite'], statSync: () => ({ dev: 1, ino: inode }) },
    DatabaseSync: class {
      prepare() { return { all() { reads++; return rows } } }
      close() {}
    }
  })
  return {
    read: (input: unknown[], previous?: unknown, options: object = {}) => {
      rows = input
      return subject.codexReadInventoryIndex('/fixture', () => true, { previous, ...options })
    },
    replace: () => inode++,
    reset: () => subject.codexResetSubagentDiscovery(),
    reads: () => reads
  }
}

const baseRow = {
  a: id, b: 0, c: 'user', d: 'provider', e: 'project', f: 1, g: 4, h: 4000, i: 4000,
  j: null, k: null, l: null, m: 0, n: 0, o: 0
}

describe('native inventory identity and freshness', () => {
  it('observes a committed WAL delta without a timestamp change and never leaks an uncommitted row', async () => {
    const { DatabaseSync } = require('node:sqlite') as typeof import('node:sqlite')
    const directory = fs.mkdtempSync(join(tmpdir(), 'eypc-sync-wal-'))
    const db = new DatabaseSync(join(directory, 'state_5.sqlite'))
    try {
      db.exec(`PRAGMA journal_mode=WAL;
        CREATE TABLE threads(id TEXT PRIMARY KEY, archived INTEGER, thread_source TEXT,
          model_provider TEXT, project_id TEXT, preview TEXT, updated_at INTEGER, updated_at_ms INTEGER,
          recency_at_ms INTEGER, attached_thread_parent_id TEXT, is_pinned INTEGER);
        CREATE TABLE thread_spawn_edges(child_thread_id TEXT, parent_thread_id TEXT, status TEXT);
        CREATE TABLE thread_read_receipts(thread_id TEXT, revision INTEGER, first_unread_turn TEXT);`)
      const insert = db.prepare("INSERT INTO threads VALUES (?,0,'user','p','a','visible',4,4000,4000,NULL,0)")
      insert.run(id)
      insert.run(other)
      const reader = createCodexSubagentDiscovery({ path: posix, validThreadId: Boolean, DatabaseSync,
        fs: { readdirSync: fs.readdirSync, statSync: fs.statSync } })
      const read = (previous?: unknown) => reader.codexReadInventoryIndex(directory, () => true, { previous })
      const first = await read()
      db.exec('BEGIN IMMEDIATE')
      db.prepare('UPDATE threads SET is_pinned=1, attached_thread_parent_id=? WHERE id=?').run(other, id)
      db.prepare('INSERT INTO thread_read_receipts VALUES (?,1,?)').run(id, 'turn')
      const pending = await read(first)
      expect(pending.rows.get(id)).toBe(first.rows.get(id))
      db.exec('COMMIT')
      const committed = await read(pending)
      expect(committed.rows.get(id)).toMatchObject({
        updatedMs: 4000, pinned: 1, attachedParent: other, readRevision: 1, unread: 1
      })
      expect(committed.rows.get(other)).toBe(first.rows.get(other))
      expect(first.rows.get(id)).toMatchObject({ pinned: 0, attachedParent: null, unread: 0 })
      db.prepare('DELETE FROM threads WHERE id=?').run(id)
      expect((await read(committed)).rows.has(id)).toBe(false)
    } finally {
      db.close()
      fs.rmSync(directory, { recursive: true, force: true })
    }
  })

  it('always reads again, shares equal rows only within the database, and drops missing members', async () => {
    const api = inventory()
    const first = await api.read([baseRow, { ...baseRow, a: other }])
    const next = await api.read([{ ...baseRow }], first)
    expect(api.reads()).toBe(2)
    expect(next.rows).not.toBe(first.rows)
    expect(next.rows.get(id)).toBe(first.rows.get(id))
    expect(next.rows.has(other)).toBe(false)
    api.replace()
    const replaced = await api.read([baseRow], next)
    expect(replaced.rows.get(id)).not.toBe(next.rows.get(id))
    const superseded = api.read([baseRow], replaced)
    api.reset()
    expect(await superseded).toBeNull()
  })

  it.each([
    ['b', 'archived', 1], ['c', 'kind', 'subagent'], ['d', 'provider', 'next'], ['e', 'project', 'new'],
    ['f', 'visible', 0], ['g', 'updatedSecond', 7], ['h', 'updatedMs', 4001], ['i', 'recency', 4500],
    ['j', 'attachedParent', other], ['k', 'spawnParent', other], ['l', 'spawnStatus', 'closed'],
    ['m', 'readRevision', 1], ['n', 'unread', 1], ['o', 'pinned', 1]
  ] as const)('recognizes an isolated %s change including null transitions', async (alias, field, value) => {
    const api = inventory()
    const previous = await api.read([baseRow])
    const next = await api.read([{ ...baseRow, [alias]: value }], previous)
    expect(next.rows.get(id)).not.toBe(previous.rows.get(id))
    expect(next.rows.get(id)[field]).toBe(value)
    expect(previous.rows.get(id)[field]).toBe(baseRow[alias])
    const restored = await api.read([baseRow], next)
    expect(restored.rows.get(id)).toEqual(previous.rows.get(id))
  })

  it('only replaces changed rows and cannot leak a partial read into a prior snapshot', async () => {
    const api = inventory()
    const second = { ...baseRow, a: other }
    const first = await api.read([baseRow, second])
    const unchanged = Object.freeze(first.rows.get(id))
    const prior = Object.freeze(first.rows.get(other))
    const updated = { ...second, h: 9010, n: 1, o: 1 }
    const incomplete: Partial<typeof baseRow> = { ...updated }
    delete incomplete.o
    expect(await api.read([baseRow, incomplete], first)).toBeNull()
    const next = await api.read([{ ...baseRow }, updated], first)
    expect(next.rows.get(id)).toBe(unchanged)
    expect(next.rows.get(other)).not.toBe(prior)
    expect(next.rows.get(other)).toEqual({ ...prior, updatedMs: 9010, unread: 1, pinned: 1 })
    expect(prior).toMatchObject({ updatedMs: 4000, unread: 0, pinned: 0 })
    expect(api.reads()).toBe(3)
  })

  it('never accepts stale IDs, incomplete fields, over-limit coverage or witness path leakage', async () => {
    const api = inventory()
    const prev = await api.read([baseRow])
    const invalid = { ...baseRow } as Partial<typeof baseRow>
    delete invalid.m
    for (const bad of [[invalid], [baseRow, baseRow], [{ ...baseRow, a: 'broken' }], [{ ...baseRow, b: 2 }]]) {
      expect(await api.read(bad, prev)).toBeNull()
    }
    const witness = await api.read([{ ...baseRow, j: '/fixture/session', k: null, l: null, m: null, n: 0, o: 0, p: 0 }],
      prev, { rosterWitness: true })
    expect(witness.rows.get(id).rolloutPath).toBe('/fixture/session')
    const fresh = await api.read([baseRow], witness)
    expect(fresh.rows.get(id)).not.toHaveProperty('rolloutPath')
    const big = Array.from({ length: 8193 }, (_, n) => ({ ...baseRow, a: n.toString(16).padStart(8, '0') + id.slice(8) }))
    expect((await api.read(big, prev)).complete).toBe(false)
  })
})

describe('native project snapshot reuse', () => {
  function setup() {
    let stamp = 1, changed = 1, projections = 0
    let tableMissing = false
    let changes: Record<string, unknown> = {}
    let count = 0
    let primary = '/fixture/root.json'
    let file = '', backup = ''
    const registry = createCodexNativeRegistry({
      fs: {
        statSync: () => ({ isFile: () => true, dev: 3, ino: 2, birthtimeMs: 7, size: 10, mtimeMs: stamp, ctimeMs: changed }),
        readFileSync: (name: string) => (name.endsWith('.bak') ? backup : file) || JSON.stringify({
          'local-projects': {}, 'thread-project-assignments': {}, 'project-order': [],
          'projectless-thread-ids': [id], 'pinned-thread-ids': [other]
        })
      },
      getPrimaryPath: () => primary, codexError: (code: string) => Object.assign(new Error(code), { code }),
      codexRecord: (x: unknown) => x || {}, codexNativeString: (x: unknown) => typeof x === 'string' ? x : '',
      validCodexThreadId: Boolean, codexNormalizeNativeRoot: (s: string) => { projections++; return s },
      DatabaseSync: class {
        prepare() {
          return { all() {
            count++
            if (tableMissing) throw new Error('no such table: settings')
            return Object.entries({
              'local-projects': { p: { name: 'A', id: 'p', rootPaths: ['/p'] } },
              'thread-project-assignments': { [id]: { projectId: 'p' } },
              'project-order': ['p', 'p'], 'projectless-thread-ids': [other, other],
              'pinned-thread-ids': [other, id], ...changes
            }).map(([key, value]) => ({ key, value: JSON.stringify(value) }))
          } }
        }
        close() {}
      }
    })
    return {
      count: () => count,
      projections: () => projections,
      settings(text: string, bak = '', path = primary) { file = text; backup = bak; primary = path },
      replace(data: Record<string, unknown>) { changes = data; changed++ },
      setMissing(missing: boolean) { tableMissing = missing; stamp++ },
      change(data: Record<string, unknown>) { changes = data; stamp++ },
      read: (includeThreadPins = false) => registry.readCodexNativeRegistry({ refresh: true, includeThreadPins }),
      direct: () => registry.readCodexNativeRegistry()
    }
  }

  it('checks the database on every change but only projects the same validated settings once', async () => {
    const api = setup()
    const first = await api.read()
    const projections = api.projections()
    first.projects[0].roots.length = 0
    api.change({})
    const next = await api.read()
    expect(api.count()).toBe(2)
    expect(next.projects[0].roots).toEqual(['/p'])
    expect(api.projections()).toBe(projections)
    api.replace({ 'local-projects': { p: { name: 'C', id: 'p', rootPaths: ['/z'] } } })
    expect((await api.read()).projects[0].roots).toEqual(['/z'])
    expect(api.count()).toBe(3)
    api.replace({ 'project-order': 3 })
    await expect(api.read()).rejects.toThrow('protocol-error')
  })

  it('rejects a same-length rewrite with preserved mtime even on a primed database', async () => {
    const api = setup()
    await api.read()
    api.replace({ 'thread-project-assignments': { [other]: { projectId: 'p' } } })
    const next = await api.read()
    expect([...next.assignments.keys()]).toEqual([other])
    expect(api.count()).toBe(2)
  })

  it('validates fallback text on every read and isolates backups, bindings, pins and mutable maps', async () => {
    const api = setup()
    api.setMissing(true)
    const text = JSON.stringify({
      'local-projects': { p: { name: 'A', id: 'p', rootPaths: ['/a'] } },
      'thread-project-assignments': { [id]: { projectId: 'p' } },
      'project-order': ['p'], 'pinned-thread-ids': [id], 'projectless-thread-ids': []
    })
    const replacement = text.replace('/a', '/b')
    api.settings(text)
    const first = await api.read()
    const projected = api.projections()
    first.projects[0].roots.push('/c')
    first.assignments.clear()
    expect(api.direct().projects[0].roots).toEqual(['/a'])
    expect(api.direct().assignments.get(id)).toBe('p')
    expect(api.projections()).toBe(projected)
    expect([...((await api.read(true)).pinnedThreadOrder.keys())]).toEqual([id])
    api.settings(replacement)
    expect(api.direct().projects[0].roots).toEqual(['/b'])
    api.settings('{', text)
    expect(api.direct().projects[0].roots).toEqual(['/a'])
    api.settings('{', '{')
    expect(() => api.direct()).toThrow('protocol-error')
    const count = api.projections()
    api.settings(text, '', '/fixture/elsewhere.json')
    expect((await api.read()).projects[0].roots).toEqual(['/a'])
    expect(api.projections()).toBeGreaterThan(count)
    api.setMissing(false)
    expect((await api.read()).projects[0].roots).toEqual(['/p'])
  })

  it('falls back to the file when the settings table disappears and recovers on replacement', async () => {
    const api = setup()
    const first = await api.read()
    api.setMissing(true)
    const fallback = await api.read(true)
    expect(fallback.projects).toEqual([])
    expect([...fallback.projectlessThreadIds]).toEqual([id])
    expect([...fallback.pinnedThreadOrder.keys()]).toEqual([other])
    expect(api.direct().projects).toEqual([])
    api.setMissing(false)
    expect(await api.read()).toEqual(first)
    expect(api.count()).toBe(3)
  })

  it('validates pins when requested even if the project projection was already cached', async () => {
    const api = setup()
    api.change({ 'pinned-thread-ids': {} })
    expect((await api.read()).projects).toHaveLength(1)
    await expect(api.read(true)).rejects.toThrow('protocol-error')
    expect(api.count()).toBe(1)
  })

  it('isolates caller mutations and rechecks the settings signature and pin mode', async () => {
    const api = setup()
    const [a, b] = await Promise.all([api.read(), api.read()])
    expect(api.count()).toBe(1)
    const fingerprint = b.fingerprint
    a.projects[0].roots[0] = 'bad'
    a.projects[0].name = 'bad'
    a.projectById.clear()
    a.assignments.clear()
    a.projectlessThreadIds.clear()
    a.pinnedThreadOrder.set(id, 42)
    for (const record of [b, api.direct(), await api.read()]) {
      expect(record.projects[0]).toBe(record.projectById.get('p'))
      expect(record.projects[0]).toMatchObject({ name: 'A', roots: ['/p'] })
      expect(record.assignments.get(id)).toBe('p')
      expect([...record.projectlessThreadIds]).toEqual([other])
      expect(record.pinnedThreadOrder.size).toBe(0)
    }
    expect([...(await api.read(true)).pinnedThreadOrder.keys()]).toEqual([other, id])
    api.change({ 'local-projects': { p: { name: 'B', id: 'p', rootPaths: ['/p'] } } })
    expect((await api.read()).fingerprint).not.toBe(fingerprint)
    expect(api.count()).toBe(2)
    api.change({ 'thread-project-assignments': [] })
    await expect(api.read()).rejects.toThrow('protocol-error')
  })
})

it('keeps cross-realm objects, cycles, shared members and revision isolation in patch candidates', () => {
  const original = runInNewContext(`(() => {
    const member = { status: 'pending' }
    const graph = { list: [member], members: new Set([member]), graph: new Map([[member, new Date(125)]]) }
    graph.self = graph
    return graph
  })()`)
  const copy = cloneCodexDesktopValue(original)
  expect(copy.self).toBe(copy)
  expect(copy.list[0]).not.toBe(original.list[0])
  expect(copy.members.has(copy.list[0])).toBe(true)
  expect(copy.graph.get(copy.list[0]).getTime()).toBe(125)
  copy.list[0].status = 'completed'
  expect(original.list[0].status).toBe('pending')
})

describe('rollout decision filters', () => {
  const { createRolloutLines } = require('../../preload/codex/rollout-lines.cjs')
  const { createCodexRolloutEvidence } = require('../../preload/codex/rollout-evidence.cjs')
  const { createCodexRolloutRuntimeState } = require('../../preload/codex/rollout-runtime-state.cjs')
  const record = (value: unknown) => value && typeof value === 'object' ? value : {}
  const evidence = createCodexRolloutEvidence({ record, timestampMs: Number })
  const runtime = createCodexRolloutRuntimeState({ record, rolloutTimestampMs: evidence.codexRolloutTimestampMs })
  const stamp = 1712345678000
  const row = (type: string, payload: object, n = 0) => JSON.stringify({ timestamp: stamp + n, type, payload })
  const event = (type: string, fields = {}, n = 0) => row('event_msg', { type, turn_id: 'a', ...fields }, n)
  const pad = '样本🌿'.repeat(128)
  const noise = event('token_count', { pad })
  const start = event('task_started')
  const call = row('response_item', { type: 'function_call', turn_id: 'a', call_id: 'q', name: 'request_user_input' }, 1)
  const answer = row('response_item', { type: 'function_call_output', turn_id: 'a', call_id: 'q' }, 2)
  const plan = event('item_completed', { item: { type: 'Plan', id: 'p' } }, 3)

  function reduce(text: string, append: number, reader?: any) {
    // Cold inventory asks for Plan before input. A negative result belongs
    // only to its reducer unless the entire record is provably irrelevant.
    const cold = evidence.codexRolloutPendingPlanStateText(text, reader)
    const input = evidence.codexRolloutPendingUserInputStateText(text, undefined, 'a', undefined, undefined, false, undefined, undefined, reader)
    const state = runtime.codexRolloutRuntimeStateText(text, append, undefined, 'a', reader)
    const warm = evidence.codexRolloutPendingPlanStateText(text, reader)
    reader?.finish()
    return { cold, input, state, warm }
  }

  it('avoids parsing inert records without moving UTF-8 append edges or losing a blocking call after Plan', () => {
    const tail = '\r\n' + noise + '\n' + row('turn_context', { pad })
    const text = start + '\n' + call + tail
    // Runtime keeps CR on the preceding row. Its suffix starts at LF.
    const bytes = Buffer.byteLength(tail.slice(1))
    const reader = createRolloutLines().reader()
    const parse = vi.spyOn(JSON, 'parse')
    let result, count
    try {
      result = reduce(text, bytes, reader)
      count = parse.mock.calls.length
    } finally { parse.mockRestore() }
    expect(result).toEqual(reduce(text, bytes))
    expect(count).toBe(2)
    expect(result.input.pending).toBe(true)
    expect(result.state.appended).toBeUndefined()
    expect(reduce(text, bytes + 1, reader).state.appended).toBe(true)
    expect(reduce(text + '\n' + answer, 1, reader).input.pending).toBe(false)
  })

  it('parses duplicate or escaped types, ignores malformed records and does not cache an equal-width replacement', () => {
    const reader = createRolloutLines().reader()
    const changed = noise.replace('token_count', 'task_started').replace('"pad"', '"id"')
    const duplicate = noise.replace('"token_count"', '"token_count","type":"task_complete"')
    const hidden = noise.replace('"token_count"', '"token_count","t\\u0079pe":"turn_\\u0061borted"')
    const alternate = noise.replace('"token_count"', '"token_count","type":"item_completed","item":{"type":"Plan","id":"p"}')
    expect(Buffer.byteLength(changed)).toBe(Buffer.byteLength(noise))
    expect(reader.parse(noise, 1)).toBeUndefined()
    expect(reader.parse(changed, 1)).toEqual(JSON.parse(changed))
    for (const line of [noise, changed, duplicate, hidden, alternate, duplicate.slice(0, -1)]) {
      const text = start + '\r\n' + line
      expect(reduce(text, 1, reader)).toEqual(reduce(text, 1))
    }
    expect(reduce(start + '\n' + hidden, 1, reader).state.phase).toBe('interrupted')
    expect(reduce(start + '\n' + duplicate, 1, reader).state.phase).toBe('completed')
    expect(reduce(alternate, 1, reader).warm.planReady).toBe(true)
  })

  it('keeps the full parser for late metadata and picks up a following same-turn request', () => {
    const prefix = event('agent_message', { message: 'x'.repeat(17000) })
    const text = [start, prefix, noise, call].join('\n')
    const result = reduce(text, 1, createRolloutLines().reader())
    expect(result).toEqual(reduce(text, 1))
    expect(result.input.pending).toBe(true)
    expect(result.state.appended).toBe(true)
  })

  it('preserves old-prefix calls, user replies, Plan execution and late foreign terminals beyond the parse cache', () => {
    const suffix = '\n'.repeat(16384)
    const late = event('task_complete', { turn_id: 'older', started_at: stamp - 1000 }, 4)
    const continuation = row('response_item', { type: 'message', role: 'user', content: [] }, 5)
    const next = event('task_started', { turn_id: 'b', collaboration_mode_kind: 'default' }, 6)
    const patch = event('patch_apply_begin', { turn_id: 'b' }, 7)
    const cases = [[start, call, late], [start, call, answer], [start, call, continuation],
      [start, call, continuation.replace('"user"', '"\\u0075ser"')], [start, plan, next, patch],
      [start, plan, next, patch.replace('patch_apply_begin', 'patch_apply_end')]]
    const results = cases.map(rows => {
      const text = rows.join('\n') + suffix
      const current = reduce(text, 1, createRolloutLines().reader())
      expect(current).toEqual(reduce(text, 1))
      return current
    })
    expect(results.map(r => r.input.pending)).toEqual([true, false, false, false, false, false])
    expect(results[0].state.phase).toBe('active')
    expect(results.slice(-2).every(r => r.warm.planClearReason === 'execution-start')).toBe(true)
  })
})

describe('bounded fallback evidence windows', () => {
  const { createCodexNativeStatePaths } = require('../../preload/codex/native-state-paths.cjs')
  const huge = '行🍃\\a\\"b\\'.repeat(5) + '多字节'.repeat(2100)
  const line = (output: string, id = 'answer') => JSON.stringify({ type: 'response_item', timestamp: 1712345678,
    payload: { type: 'function_call_output', output, call_id: id, turn_id: 'turn' } })

  function sampleFile(value: string) {
    let data = Buffer.from(value)
    let stat = { dev: 2, ino: 2, mtimeMs: 1, ctimeMs: 2, size: data.length }
    const reads: number[] = []
    let bad: 'short' | 'stale' | undefined
    const native = createCodexNativeStatePaths({
      process, path: posix, os: {}, fs: {
        openSync: () => 1, closeSync() {},
        readSync(_: number, target: Buffer, offset: number, length: number, position: number) {
          reads.push(length)
          return data.copy(target, offset, position, position + length - (bad === 'short' ? 1 : 0))
        },
        fstatSync: () => bad === 'stale' ? { ...stat, ctimeMs: stat.ctimeMs + 1 } : stat
      }
    })
    return {
      read(limit = data.length, sample: object = { decisionAppend: 0 }) {
        return native.readRolloutTail('sample', stat, limit, sample)
      },
      stat: () => stat,
      readProof: (proof: object) => native.readRolloutTail('sample', proof, data.length, { decisionAppend: 0 }),
      write(value: string, patch: Partial<typeof stat> = {}) {
        data = Buffer.from(value)
        stat = { ...stat, size: data.length, ctimeMs: stat.ctimeMs + 1, ...patch }
      },
      fail(reason?: typeof bad) { bad = reason },
      clear: () => native.clearRolloutTailSamples(),
      reads
    }
  }


  it('shares one verified read across targeted and file observations but invalidates a preserved-mtime rewrite', () => {
    const source = fs.readFileSync('preload/index.js', 'utf8')
    const body = source.slice(source.indexOf('function codexRolloutProof('), source.indexOf('function codexCachedTurnReusable('))
    const first = 'old\n'
    const v = sampleFile(first)
    const sandbox: any = { codexThreadRolloutCandidate: () => ({ candidate: 'sample', stat: v.stat() }) }
    runInNewContext(body, sandbox)
    const once = sandbox.codexRolloutProof({})
    for (let i = 0; i < 10; i++) {
      expect(v.readProof(once)).toBe(first)
      expect(v.read()).toBe(first)
    }
    expect(v.reads).toEqual([4])
    v.write('new\n')
    const changed = sandbox.codexRolloutProof({})
    expect(sandbox.codexSameRolloutProof(once, changed)).toBe(false)
    expect(v.readProof(changed)).toBe('new\n')
    expect(v.read()).toBe('new\n')
    expect(v.reads).toEqual([4, 4])
    v.write('end\n')
    expect(v.read()).toBe('end\n')
    v.clear()
    expect(v.readProof(changed)).toBe('')
    expect(v.readProof(sandbox.codexRolloutProof({}))).toBe('end\n')
  })

  it('prevents an obsolete staged inventory and an old first-writer proof from surviving a rewrite', async () => {
    const { createInventoryWork } = require('../../preload/codex/inventory-work.cjs')
    const { createFirstTurnScheduling } = require('../../preload/codex/first-turn-scheduling.cjs')
    const candidate = 'sample'
    const proof = { candidate, ino: 2, dev: 1, mtimeMs: 123, ctimeMs: 123, size: 40 }
    const tracker = { ...proof, signature: '40:123' }
    const turn = { id: 'turn', status: 'inProgress' }
    const seed = { ...proof, turnId: turn.id }
    const cache = new Map()
    let file = { candidate, stat: { ...proof } }
    const prepared = { runtime: 'active' }
    const worker = createInventoryWork({
      prepare: (_row: object, _turn: object, draft: any) => draft.stage(cache, candidate, { ...proof }),
      resolve: () => file, trackerFor: () => tracker, inputFor: () => seed, reduce: () => prepared
    })
    const stage = () => worker.warm([{ id }], new Map([[id, turn]]), () => false, () => true)
    const scheduler = createFirstTurnScheduling({ probe: async () => new Map() })
    const check = scheduler.prefetchWriter({ id, proof, deadline: Date.now() + 5000, valid: () => true, timings: {} })
    const commit = await stage()
    expect(check.current(file, turn)).toBe(true)
    expect(commit().get(tracker)(file.stat, turn.id, undefined)).toBe(prepared)
    expect(cache.has(candidate)).toBe(true)
    cache.clear()
    const later = await stage()
    file = { candidate, stat: { ...proof, ctimeMs: 124 } }
    const replay = later().get(tracker)
    expect(cache.has(candidate)).toBe(false)
    expect(replay(file.stat, turn.id, undefined)).toBeNull()
    expect(check.current(file, turn)).toBe(false)
    expect((await stage())().has(tracker)).toBe(false)
  })

  it('shares a full Plan decode only when appended opaque lines would match the Plan view', () => {
    const text = line(huge) + '\n'
    const v = sampleFile(text)
    const same = { decisionAppend: 0 }
    expect(v.read(undefined, same)).toBe(line('') + '\n')
    expect(same).toMatchObject({ planCompatible: true })
    const different = { decisionAppend: 1 }
    expect(v.read(undefined, different)).toBe(text)
    expect(different).toMatchObject({ planCompatible: false })
    v.write(text + '🚦\r\n')
    const exact = { decisionAppend: Buffer.byteLength('🚦\r\n') }
    expect(v.read(undefined, exact)).toBe(v.read())
    expect(exact).toMatchObject({ planCompatible: true })
    const overlap = { decisionAppend: exact.decisionAppend + 1 }
    expect(v.read(undefined, overlap)).toBe(text + '🚦\r\n')
    expect(overlap).toMatchObject({ planCompatible: false })
  })

  it('promotes checked hits under pressure without increasing the two-window budget', () => {
    const reads: string[] = []
    const size = 4 * 1024 * 1024
    const stat = { dev: 1, ino: 1, size, mtimeMs: 1, ctimeMs: 1 }
    const reader = createCodexNativeStatePaths({
      process, path: posix, os: {}, fs: {
        openSync: (name: string) => name, closeSync() {}, fstatSync: () => stat,
        readSync(name: string, target: Buffer) {
          reads.push(name)
          target.fill(10)
          target.write(name, size - 2)
          return size
        }
      }
    })
    for (const name of ['a', 'b', 'a', 'c', 'a', 'b']) {
      expect(reader.readRolloutTail(name, stat, size).slice(-2)).toBe(name + '\n')
    }
    expect(reads).toEqual(['a', 'b', 'c', 'b'])
    stat.ctimeMs++
    reader.readRolloutTail('b', stat, size)
    expect(reads.at(-1)).toBe('b')
    expect(reads).toHaveLength(5)
  })

  it('evicts the old inode of an interleaved writer before an unrelated hot tail', () => {
    const MiB = 1024 ** 2
    const stat = { dev: 1, ino: 1, mtimeMs: 1, ctimeMs: 1, size: 0 }
    const reads: string[] = []
    const source = line(huge, 'b')
    const changed = source.replace('response_item', 'different_tag')
    const reader = createCodexNativeStatePaths({ process, path: posix, os: {}, fs: {
      openSync: (key: string) => key, closeSync() {}, fstatSync: () => stat,
      readSync(key: string, dst: Buffer, offset: number, length: number) {
        reads.push(key)
        const body = key === 'b' && stat.ino === 2 ? changed : line(huge, key)
        const suffix = Buffer.from('\n' + body + '\n')
        suffix.copy(dst, offset + length - suffix.length)
        return length
      }
    } })
    function read(key: string, ino = 1) {
      const size = key === 'a' ? 4 * MiB : MiB
      stat.size = size + 1
      stat.ino = ino
      return reader.readRolloutTail(key, stat, size, { decisionAppend: 0 })
    }
    for (const key of ['a', 'b', 'c', 'd', 'e']) expect(read(key)).toBe(line('', key) + '\n')
    expect(read('b', 2) === changed + '\n').toBe(true)
    expect(read('a')).toBe(line('', 'a') + '\n')
    expect(reads).toEqual(['a', 'b', 'c', 'd', 'e', 'b'])
    expect(read('b', 3)).toBe(line('', 'b') + '\n')
    expect(reads).toHaveLength(7)
  })

  it('keeps byte-checked misses separate from the 512 useful range slots', () => {
    const miss = line('"'.repeat(2300)) + '\n'
    const raw = miss.repeat(515)
    const valid = line(huge) + '\n'
    const v = sampleFile(raw + valid)
    expect(v.read() === raw + line('') + '\n').toBe(true)
    v.write(raw + valid + valid)
    expect(v.read() === raw + (line('') + '\n').repeat(2)).toBe(true)
    // Same number of bytes, same offset, different result.
    const replacement = line('a'.repeat(4600)) + '\n'
    expect(Buffer.byteLength(replacement)).toBe(Buffer.byteLength(miss))
    v.write(replacement + miss + valid)
    expect(v.read()).toBe(line('') + '\n' + miss + line('') + '\n')
  })

  it('shares only identical LF rows within a reduction and preserves the runtime CR', () => {
    const { createLineReader } = require('../../preload/codex/rollout-lines.cjs')
    const reader = createLineReader()
    const batch = 'a\nb\n'
    const rows = reader.split(batch)
    expect(reader.split(batch, true)).toBe(rows)
    for (const value of ['a\nc\n', 'a\r\nb\r\n', 'a\rb\r', '\r\n', '\n', '']) {
      expect(reader.split(value)).toEqual(value.split(/\r?\n/))
      expect(reader.split(value, true)).toEqual(value.split('\n'))
    }
    expect(reader.split(batch, true)).toBe(rows)
  })

  it('only elides opaque contents, keeps later identifiers and unaltered raw reads', () => {
    const data = line(huge) + '\r\n'
    const view = sampleFile(data)
    expect(view.read()).toBe(line('') + '\r\n')
    expect(view.read(undefined, {})).toBe(data)
    expect(view.read(undefined, { decisionAppend: 1 })).toBe(data)
    expect(view.reads).toEqual([Buffer.byteLength(data)])
    view.clear()
    expect(view.read()).toBe(line('') + '\r\n')
    expect(view.reads).toHaveLength(2)
  })

  it('keeps boundaries, malformed records, markers and over-limit lines intact', () => {
    const row = line(huge)
    const bad = row.slice(0, -1) + '\n'
    const raw = [line('<send_user_message_question_reply>' + huge), line('x'.repeat(1000001)),
      row.replace('response_item', 'event_msg'), line('\uFFFD' + huge), line('"'.repeat(5000)),
      row.replace('"output":', '"output":null,"output":')].join('\n') + '\n'
    expect(sampleFile(bad + raw + row).read()).toBe(bad + raw + row)
    const v = sampleFile(row)
    expect(v.read()).toBe(row)
    v.write(row + '\n')
    expect(v.read(undefined, { decisionAppend: 1 })).toBe(row + '\n')
    expect(v.read()).toBe(line('') + '\n')
  })

  it('does not reuse ranges after a rewrite, truncation, rotation or growing rewrite', () => {
    const original = line(huge) + '\n'
    const changed = original.replace('response_item', 'different_tag')
    const v = sampleFile(original)
    expect(v.read()).toBe(line('') + '\n')
    v.write(changed)
    expect(v.read()).toBe(changed)
    v.write(original + 'tail')
    expect(v.read()).toBe(line('') + '\ntail')
    v.write(changed + 'tail extended')
    expect(v.read()).toBe(changed + 'tail extended')
    v.write('x\n')
    expect(v.read()).toBe('x\n')
    v.write(original, { ino: 3 })
    expect(v.read()).toBe(line('') + '\n')
    v.write(changed, { ino: 4 })
    expect(v.read()).toBe(changed)
  })

  it('widens only the same checked generation, preserving byte coverage and failed reads', () => {
    const prefix = '行🍃\n'
    const body = line(huge) + '\n'
    const text = prefix + body
    const v = sampleFile(text)
    const length = Buffer.byteLength(body) + 2
    const sample = { decisionAppend: 0 }
    expect(v.read(length, sample)).toBe(line('') + '\n')
    expect(sample).toMatchObject({ start: Buffer.byteLength(prefix), readStart: Buffer.byteLength(prefix) - 2 })
    for (const failure of ['short', 'stale'] as const) {
      v.fail(failure)
      const failed = { decisionAppend: 0 }
      expect(v.read(undefined, failed)).toBe('')
      expect(failed).not.toHaveProperty('start')
    }
    v.fail()
    expect(v.read(undefined, {})).toBe(text)
    const delta = Buffer.byteLength(text) - length
    expect(v.reads).toEqual([length, delta, delta, delta])
    v.write(text + '!\n')
    expect(v.read()).toBe(prefix + line('') + '\n!\n')
    expect(v.reads.at(-1)).toBe(Buffer.byteLength(text + '!\n'))
  })
})

// Exercise the real pending map, drain and deadline paths without a live Host.
describe('targeted inventory startup bursts', () => {
  function queueFixture() {
    const { createFirstTurnScheduling } = require('../../preload/codex/first-turn-scheduling.cjs')
    const { createCodexInventoryThreadTopology } = require('../../preload/codex/inventory-thread-topology.cjs')
    const source = fs.readFileSync('preload/index.js', 'utf8')
    const code = (from: string, until: string) => source.slice(source.indexOf('function ' + from + '('), source.indexOf('function ' + until + '('))
    const work: Array<() => void> = []
    const pending = new Map<string, any>()
    const inFlight = new Map()
    const deadlines: Array<() => void> = []
    const dispatched: string[][] = []
    const releases: Array<() => void> = []
    const expired: string[] = []
    const parents = new Map<string, string>()
    const scheduler = createFirstTurnScheduling({ reads: inFlight, scopeCurrent: () => true })
    let checks = 0
    const enqueue = (task: () => void) => work.push(task)
    const context: any = {
      validCodexThreadId: Boolean, codexInventoryMembershipEnabled: () => true,
      codexTargetedInventoryPending: pending, codexTargetedInventoryReads: inFlight,
      codexSnapshotScopeCurrent: () => true, currentCodexInventoryScope: () => ({}),
      codexRetiredThreadIds: new Map(), codexSubagentDiscovery: null, resourceUsage: null,
      codexEnsureDesktopBridge: () => { checks++ }, codexSideParentThreadId: (key: string) => parents.get(key),
      codexNativeInventorySample: null, codexFirstTurns: scheduler, codexActivityInventory: new Map(),
      codexWatchedRolloutCandidates: new Map(), codexTargetedInventoryFences: new Map(),
      codexRolloutDecisionTrackers: new Map(), CODEX_WATCHED_ROLLOUT_LIMIT: 100,
      CODEX_TARGETED_INVENTORY_BATCH_LIMIT: 4, CODEX_TARGETED_INVENTORY_BATCH_SIZE: 4,
      CODEX_INVENTORY_RECHECK_DEADLINE_MS: 1000, queueMicrotask: enqueue,
      setTimeout: (f: () => void) => { deadlines.push(f); return {} },
      recordCodexTargetedInventoryDispatch: (key: string) => expired.push(key),
      codexInventoryThreadTopologyModule: createCodexInventoryThreadTopology({
        record: Object, validThreadId: Boolean, nativeString: String
      }),
      recoverCodexTargetedInventory: (batch: Map<string, any>) => {
        dispatched.push([...batch.keys()])
        for (const item of batch.values()) item.requestedAt = Date.now()
        return new Promise<void>(resolve => releases.push(resolve))
      }
    }
    runInNewContext(code('queueCodexTargetedInventoryRead', 'codexHotUpdateConnectionEvidence')
      + code('drainCodexTargetedInventoryReads', 'codexForgetExternallyArchivedThread'), context)
    return {
      pending, dispatched, expired, parents, checks: () => checks, deadlines,
      queue: (key: string, background = true) => context.queueCodexTargetedInventoryRead(key, undefined, Date.now(), background),
      flush: () => { while (work.length) work.shift()!() },
      finish: async () => { while (releases.length) { releases.shift()!(); await new Promise<void>(resolve => setImmediate(resolve)) } }
    }
  }

  it('drains a burst once and retains all background deadlines and foreground slots', async () => {
    const f = queueFixture()
    for (let k = 0; k < 96; k++) {
      f.parents.set('side' + k, 'root' + Math.floor(k / 24))
      expect(f.queue('side' + k)).toBe(true)
    }
    f.flush()
    expect(f.checks()).toBe(1)
    expect(f.dispatched.map(batch => batch.length)).toEqual([4, 4])
    expect(f.deadlines).toHaveLength(96)
    expect(f.queue('hot', false)).toBe(true)
    expect(f.queue('side95', false)).toBe(true)
    f.flush()
    expect(f.dispatched.slice(2).flat().sort()).toEqual(['hot', 'side95'])
    expect(f.dispatched).toHaveLength(4)
    for (const expire of f.deadlines) expire()
    expect(f.expired).toHaveLength(87)
    expect(f.expired).not.toContain('side95')
    await f.finish()
    expect(f.pending.size).toBe(0)
    expect(f.dispatched.flat()).toHaveLength(97)
    expect(new Set(f.dispatched.flat()).size).toBe(97)
  })

  it('clears the scheduled flag before draining, including after an empty or reset queue', async () => {
    const f = queueFixture()
    f.queue('old')
    f.pending.clear()
    f.flush()
    f.queue('new', false)
    f.flush()
    expect(f.dispatched).toEqual([['new']])
    await f.finish()
  })
})

describe('targeted ancestry reads in one recovery', () => {
  function setup() {
    const parent = id
    const ids = Array.from({ length: 12 }, (_, i) => id.slice(0, -4) + String(i + 20).padStart(4, '0'))
    let inode = 1
    const pending: Array<{ selected: string[]; timeout: number; complete: (err?: Error, raw?: string) => void }> = []
    const subject = createCodexSubagentDiscovery({
      path: posix, validThreadId: Boolean, sqliteBin: 'fixture',
      fs: { readdirSync: () => ['state_5.sqlite'], statSync: () => ({ dev: 1, ino: inode }) },
      execFile: (_bin: string, args: string[], options: { timeout: number }, cb: (err: Error | null, result: string) => void) => {
        expect(args[0]).toBe('-readonly')
        const selected = ids.filter(key => args[3].includes(key))
        const raw = JSON.stringify(selected.map(key => ({ id: key, parent, childArchived: 0, parentArchived: 0 })))
        pending.push({ selected, timeout: options.timeout, complete: (err, data) => cb(err || null, data ?? raw) })
      }
    })
    const proofs = new Map()
    const read = (i: number, valid = () => true, group = proofs, mayBatch = true) => subject.codexTargetedSpawnMember({
      id: ids[i], parentThreadId: parent, threadSource: 'subagent'
    }, '/synthetic', valid, group, mayBatch)
    return {
      parent, ids, pending, proofs, read, subject,
      replace: () => { inode++ }, tick: () => new Promise<void>(resolve => setImmediate(resolve))
    }
  }

  it('dispatches single-target recoveries immediately without a microtask', async () => {
    const { read, pending, ids } = setup()
    const work = read(0, () => true, new Map(), false)
    expect(pending.map(p => p.selected)).toEqual([[ids[0]]])
    pending[0].complete()
    expect((await work).id).toBe(ids[0])
  })

  it('submits one initial lookup per synchronous group and a fresh independent closing proof', async () => {
    const { read, pending, proofs, ids, tick, subject } = setup()
    const work = [read(0), read(1), read(2), read(3)]
    await tick()
    expect(pending.map(p => p.selected)).toEqual([ids.slice(0, 4)])
    const follow = read(0)
    const otherGroup = read(4, () => true, new Map())
    await tick()
    expect(pending.map(p => p.selected)).toEqual([ids.slice(0, 4), [ids[0]], [ids[4]]])
    for (const job of pending) job.complete()
    expect((await Promise.all([...work, follow, otherGroup])).every(Boolean)).toBe(true)
    expect([...proofs.keys()].sort()).toEqual(ids.slice(0, 4))
    const verify = subject.codexTargetedSpawnEdges('/synthetic', ids.slice(0, 4), () => true)
    await tick()
    expect(pending).toHaveLength(4)
    pending[3].complete(undefined, '[]')
    expect([...(await verify).parents.values()]).toEqual([null, null, null, null])
  })

  it('keeps a revoked sibling out without suppressing a current member', async () => {
    const { pending, read, proofs, ids, tick } = setup()
    let current = true
    const first = read(0, () => current)
    const second = read(1)
    current = false
    await tick()
    for (const job of pending) job.complete()
    expect(await first).toBeNull()
    expect((await second).id).toBe(ids[1])
    expect([...proofs.keys()]).toEqual([ids[1]])
  })

  it.each(['rotate', 'reset'])('rejects stale shared reads after %s and starts independently', async mode => {
    const { pending, read, proofs, ids, subject, replace, tick } = setup()
    const old = [read(0), read(1)]
    if (mode === 'reset') subject.codexResetSubagentDiscovery()
    else replace()
    const next = read(2)
    await tick()
    for (const job of pending) job.complete()
    expect(await Promise.all(old)).toEqual([null, null])
    expect((await next).id).toBe(ids[2])
    expect([...proofs.keys()]).toEqual([ids[2]])
  })

  it('never reuses data across a database change during I/O or a late revocation', async () => {
    const { read, pending, replace, proofs, tick, ids } = setup()
    const stale = [read(0), read(1)]
    await tick()
    replace()
    pending[0].complete()
    expect(await Promise.all(stale)).toEqual([null, null])
    let current = true
    const next = [read(2, () => current), read(3)]
    await tick()
    current = false
    pending[1].complete()
    const result = await Promise.all(next)
    expect(result[0]).toBeNull()
    expect(result[1].id).toBe(ids[3])
    expect([...proofs.keys()]).toEqual([ids[3]])
  })

  it('bounds a recovery group and never fans out after a timeout', async () => {
    const { read, pending, proofs, tick, ids } = setup()
    const work = ids.map((_, index) => read(index))
    await tick()
    expect(pending.map(p => p.selected.length)).toEqual([4, 4, 4])
    for (const p of pending) p.complete(Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' }))
    expect(await Promise.all(work)).toEqual(ids.map(() => null))
    expect(pending).toHaveLength(3)
    expect(proofs.size).toBe(0)
  })

  it('falls back independently within the same deadline for a malformed shared response', async () => {
    const { pending, read, proofs, ids, tick } = setup()
    const first = read(0), second = read(1)
    await tick()
    expect(pending).toHaveLength(1)
    pending[0].complete(undefined, '[')
    await tick()
    expect(pending).toHaveLength(3)
    for (const task of pending.slice(1)) {
      expect(task.timeout).toBeGreaterThan(0)
      expect(task.timeout).toBeLessThanOrEqual(1500)
      task.complete(undefined, task.selected[0] === ids[0] ? 'not-json' : undefined)
    }
    expect(await first).toBeNull()
    expect((await second).id).toBe(ids[1])
    expect([...proofs.keys()]).toEqual([ids[1]])
  })
})
