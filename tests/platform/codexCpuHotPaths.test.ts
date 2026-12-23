import * as fs from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, posix } from 'node:path'
import { runInNewContext } from 'node:vm'
import { describe, expect, it } from 'vitest'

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
    let stamp = 1
    let tableMissing = false
    let changes: Record<string, unknown> = {}
    let count = 0
    const primary = '/fixture/root.json'
    const registry = createCodexNativeRegistry({
      fs: {
        statSync: () => ({ isFile: () => true, dev: 3, ino: 2, birthtimeMs: 7, size: 10, mtimeMs: stamp, ctimeMs: stamp }),
        readFileSync: () => JSON.stringify({
          'local-projects': {}, 'thread-project-assignments': {}, 'project-order': [],
          'projectless-thread-ids': [id], 'pinned-thread-ids': [other]
        })
      },
      getPrimaryPath: () => primary, codexError: (code: string) => Object.assign(new Error(code), { code }),
      codexRecord: (x: unknown) => x || {}, codexNativeString: (x: unknown) => typeof x === 'string' ? x : '',
      validCodexThreadId: Boolean, codexNormalizeNativeRoot: (s: string) => s,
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
      setMissing(missing: boolean) { tableMissing = missing; stamp++ },
      change(data: Record<string, unknown>) { changes = data; stamp++ },
      read: (includeThreadPins = false) => registry.readCodexNativeRegistry({ refresh: true, includeThreadPins }),
      direct: () => registry.readCodexNativeRegistry()
    }
  }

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
