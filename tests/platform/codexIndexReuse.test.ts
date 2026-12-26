import { execFile, spawn } from 'node:child_process'
import * as fs from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, posix } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { expect, it, vi } from 'vitest'

const { createCodexSubagentDiscovery } = createRequire(import.meta.url)('../../preload/codex/subagent-discovery.cjs')
const id = (n: number) => '00000000-0000-4000-8000-' + n.toString(16).padStart(12, '0')
const bin = '/usr/bin/sqlite3'
const cli = it.skipIf(process.platform !== 'darwin' || !fs.existsSync(bin))

function fixture(shared = false, fixedWalHint = false) {
  const dir = fs.mkdtempSync(join(tmpdir(), 'index-cli-wal-'))
  const db = new DatabaseSync(join(dir, 'state_5.sqlite'))
  db.exec(`PRAGMA journal_mode=WAL;
    CREATE TABLE threads(id TEXT PRIMARY KEY, archived INTEGER, thread_source TEXT, model_provider TEXT,
      project_id TEXT, preview TEXT, updated_at INTEGER, updated_at_ms INTEGER, recency_at_ms INTEGER,
      attached_thread_parent_id TEXT, is_pinned INTEGER);
    CREATE TABLE thread_spawn_edges(child_thread_id TEXT PRIMARY KEY, parent_thread_id TEXT, status TEXT);
    CREATE TABLE thread_read_receipts(thread_id TEXT PRIMARY KEY, revision INTEGER, first_unread_turn TEXT, last_published_turn TEXT);
    BEGIN IMMEDIATE`)
  const insert = db.prepare("INSERT INTO threads VALUES (?,0,'user','p',?,'v',4,4000,4000,NULL,0)")
  for (let i = 130; i >= 0; i--) insert.run(id(i), i === 68 ? '雪,"[x]"\n\\' : null)
  db.exec('COMMIT')
  let onOutput: (() => void) | undefined
  let queries = 0
  let launches = 0
  let pipes = 0
  let rejectNextPipe = false
  const localFs = fixedWalHint ? { ...fs, statSync: new Proxy(fs.statSync, {
    apply(target, self, args) {
      if (String(args[0]).endsWith('-wal')) return { dev: 1n, ino: 2n, size: 3n, mtimeNs: 4n, ctimeNs: 5n }
      return Reflect.apply(target, self, args)
    }
  }) } : fs
  const reader = createCodexSubagentDiscovery({
    fs: localFs, path: posix, validThreadId: Boolean, sqliteBin: bin,
    execFile: new Proxy(execFile, {
      apply(target, self, args) { launches++; queries++; return Reflect.apply(target, self, args) }
    }),
    spawn: shared ? (cmd: string, args: string[]) => {
      pipes++
      if (rejectNextPipe) {
        rejectNextPipe = false
        throw new Error('synthetic-reader-unavailable')
      }
      const proc = spawn(cmd, args)
      proc.stdin.write = new Proxy(proc.stdin.write, {
        apply(target, self, args) { queries++; return Reflect.apply(target, self, args) }
      })
      proc.stdout.on('data', () => {
        const next = onOutput
        onOutput = undefined
        next?.()
      })
      return proc
    } : undefined
  })
  return {
    dir, db, insert, reader, queries: () => queries,
    counts: () => ({ pipes, launches }),
    rejectPipe() { rejectNextPipe = true },
    afterProbe(fn: () => void) { onOutput = fn },
    async read(previous?: unknown, forceFull = false) {
      const observation = { progress: {} as Record<string, number | boolean>, joined: false }
      const sample = await reader.codexReadInventoryIndex(dir, () => true, { previous, observation, forceFull })
      expect(sample?.complete).toBe(true)
      expect(observation.joined).toBe(false)
      expect(observation.progress.indexFallback).toBeUndefined()
      return { sample, progress: observation.progress }
    },
    close() { reader.closeInventoryReader(); db.close(); fs.rmSync(dir, { recursive: true, force: true }) }
  }
}

cli('keeps the full projection across WAL commits, nulls, group boundaries, removal and reorder', async () => {
  const f = fixture()
  try {
    const first = (await f.read()).sample
    const seeded = (await f.read(first, true)).sample
    expect(seeded.rows.get(id(68))).toBe(first.rows.get(id(68)))
    f.db.exec('BEGIN IMMEDIATE')
    f.db.prepare('UPDATE threads SET attached_thread_parent_id=?, is_pinned=1 WHERE id=?').run(id(2), id(63))
    f.db.prepare('INSERT INTO thread_spawn_edges VALUES (?,?,?)').run(id(64), id(1), 'open')
    f.db.prepare('INSERT INTO thread_read_receipts VALUES (?,?,?,?)').run(id(128), 7, 't', 't')
    const pending = await f.read(seeded)
    expect(pending.progress.indexGroups).toBe(3)
    expect(pending.sample.rows).toBe(seeded.rows)
    f.db.exec('COMMIT')
    const { sample } = await f.read(pending.sample)
    expect([...sample.delta.changedIds]).toEqual([id(63), id(64), id(128)])
    expect(sample.rows.get(id(63))).toMatchObject({ pinned: 1, attachedParent: id(2), updatedMs: 4000 })
    expect(sample.rows.get(id(64))).toMatchObject({ spawnParent: id(1), spawnStatus: 'open' })
    expect(sample.rows.get(id(128))).toMatchObject({ unread: 1, readRevision: 7 })
    expect(sample.rows.get(id(68))).toBe(first.rows.get(id(68)))
    expect(pending.sample.rows.get(id(63)).attachedParent).toBeNull()
    f.db.prepare('DELETE FROM threads WHERE id=?').run(id(0))
    f.insert.run(id(999), ',"[]\n雪')
    f.db.exec('DELETE FROM thread_spawn_edges; UPDATE thread_read_receipts SET first_unread_turn=NULL')
    const moved = (await f.read(sample)).sample
    expect([...moved.delta.removedIds]).toEqual([id(0)])
    expect([...moved.delta.changedIds]).toEqual([id(64), id(128), id(999)])
    expect(moved.rows.get(id(64)).spawnParent).toBeNull()
    expect(moved.rows.get(id(128)).unread).toBe(0)
    expect([...moved.rows]).toEqual([...(await f.read(moved, true)).sample.rows])
  } finally { f.close() }
})

cli('binds a full seed to its serialized values even when the previous object changed in place', async () => {
  const f = fixture()
  try {
    const first = (await f.read()).sample
    const change = f.db.prepare('UPDATE threads SET is_pinned=? WHERE id=?')
    change.run(1, id(65))
    first.rows.get(id(65)).pinned = 1
    const refreshed = (await f.read(first, true)).sample
    expect(refreshed.rows.get(id(65)).pinned).toBe(1)
    change.run(0, id(65))
    const next = await f.read(refreshed)
    expect(next.progress.indexRowsReturned).toBe(64)
    expect(next.sample.rows.get(id(65)).pinned).toBe(0)
    expect([...next.sample.delta.changedIds]).toEqual([id(65)])
  } finally { f.close() }
})

cli('starts a fresh full projection when a newer database replaces the WAL source', async () => {
  const f = fixture(true)
  try {
    const first = (await f.read()).sample
    const warm = (await f.read(first)).sample
    const file = join(f.dir, 'state_6.sqlite')
    f.db.prepare('VACUUM INTO ?').run(file)
    const replacement = new DatabaseSync(file)
    try {
      replacement.exec('PRAGMA journal_mode=WAL')
      replacement.prepare('UPDATE threads SET archived=1 WHERE id=?').run(id(63))
      const next = await f.read(warm)
      expect(next.sample.identity).not.toBe(first.identity)
      expect(next.sample.delta).toBeUndefined()
      expect(next.sample.rows.get(id(0))).not.toBe(first.rows.get(id(0)))
      expect(next.sample.rows.get(id(63)).archived).toBe(1)
      expect((await f.read(next.sample)).progress.indexGroups).toBe(3)
    } finally { replacement.close() }
  } finally { f.close() }
})

cli('does not consume a commit after the version probe or let attachments stand in for the next read', async () => {
  const f = fixture(true)
  try {
    const first = (await f.read()).sample
    const initial = await f.read(first)
    expect(initial.progress.sharedReader).toBe(true)
    f.afterProbe(() => f.db.prepare('UPDATE threads SET attached_thread_parent_id=? WHERE id=?').run(id(7), id(3)))
    const edge = await f.read(initial.sample)
    expect(edge.progress.versionReused).toBe(true)
    expect(edge.sample.rows.get(id(3)).attachedParent).toBeNull()
    const sides = await f.reader.codexReadAttachedSides(f.dir, () => true)
    expect(sides.parents.get(id(3))).toBe(id(7))
    const next = await f.read(edge.sample)
    expect(next.progress.indexRowsReturned).toBe(64)
    expect(next.sample.rows.get(id(3)).attachedParent).toBe(id(7))
    expect((await f.read(next.sample)).progress.versionReused).toBe(true)
    f.reader.codexResetSubagentDiscovery()
    const reset = await f.read(next.sample)
    expect(reset.sample.delta).toBeUndefined()
    expect(reset.progress.versionReused).toBeUndefined()
  } finally { f.close() }
})

it('rejects every missing or inherited flat alias even if its inherited value is identical', async () => {
  const raw = { a: id(0), b: 0, c: 'user', d: 'p', e: null, f: 1, g: 4, h: 4000,
    i: 4000, j: null, k: null, l: null, m: null, n: 0, o: 0 }
  let input: Record<string, unknown> = raw
  const reader = createCodexSubagentDiscovery({
    fs: { readdirSync: () => ['state_5.sqlite'], statSync: () => ({ dev: 1, ino: 2 }) },
    path: posix, validThreadId: Boolean, DatabaseSync: class {
      prepare() { return { all: () => [input] } }
      close() {}
    }
  })
  const read = (previous?: unknown) => reader.codexReadInventoryIndex('/fixture', () => true, { previous })
  const before = await read()
  expect(before.rows.size).toBe(1)
  for (const key of Object.keys(raw)) {
    input = Object.assign(Object.create(raw), raw)
    delete input[key]
    expect(await read()).toBeNull()
    expect(await read(before)).toBeNull()
  }
})

cli('issues one statement per fresh WAL projection, and never folds forced reads or roster witnesses', async () => {
  const f = fixture(true)
  try {
    f.db.exec(`ALTER TABLE threads ADD COLUMN rollout_path TEXT;
      CREATE TABLE backfill_state(id INTEGER PRIMARY KEY, status TEXT);
      INSERT INTO backfill_state VALUES(1, 'complete')`)
    const first = await f.read()
    const warm = await f.read(first.sample)
    expect(warm.progress.sharedReader).toBe(true)
    expect(f.queries()).toBe(2)
    f.db.prepare('INSERT INTO thread_read_receipts VALUES (?,1,?,?)').run(id(2), 't', 't')
    const changed = await f.read(warm.sample)
    expect(changed.sample.rows.get(id(2)).unread).toBe(1)
    expect(f.queries()).toBe(3)
    const idle = await f.read(changed.sample)
    expect(idle.progress.versionReused).toBe(true)
    expect(f.queries()).toBe(4)
    const forced = await Promise.all([f.read(idle.sample, true), f.read(idle.sample, true)])
    expect(forced.every(({ sample }) => !sample.delta)).toBe(true)
    expect(f.queries()).toBe(6)
    const witness = () => f.reader.codexReadInventoryIndex(f.dir, () => true, { rosterWitness: true, joinPending: true })
    const results = await Promise.all([witness(), witness()])
    expect(results.every(s => s.rows.get(id(2)).rolloutPath === null)).toBe(true)
    expect(f.queries()).toBe(8)
  } finally { f.close() }
})

cli('still sees writes with identical WAL stats and does not share an in-flight edge', async () => {
  const f = fixture(true, true)
  try {
    const initial = await f.read((await f.read()).sample)
    const update = f.db.prepare('UPDATE threads SET attached_thread_parent_id=? WHERE id=?')
    update.run(id(8), id(65))
    const changed = await f.read(initial.sample)
    expect(changed.sample.rows.get(id(65)).attachedParent).toBe(id(8))
    expect(f.queries()).toBe(4)
    let next: ReturnType<typeof f.read> | undefined
    f.afterProbe(() => {
      update.run(null, id(65))
      next = f.read(changed.sample)
    })
    const edge = await f.read(changed.sample)
    expect(edge.progress.versionReused).toBe(true)
    expect(edge.progress.indexInputBytes).toBe(Buffer.byteLength('PRAGMA data_version'))
    const newer = await next
    expect(newer?.sample.rows.get(id(65)).attachedParent).toBeNull()
    expect(f.queries()).toBe(6)
    f.reader.closeInventoryReader()
    const reopened = await f.read(newer?.sample)
    expect(reopened.progress.versionReused).toBeUndefined()
    expect(reopened.progress.indexGroups).toBe(3)
  } finally { f.close() }
})

cli('keeps independent probes on their own pipes across same-stat WAL commits, overflow and reset', async () => {
  const f = fixture(true, true)
  try {
    let warm = (await f.read((await f.read()).sample)).sample
    const receipt = f.db.prepare('INSERT OR REPLACE INTO thread_read_receipts VALUES (?,?,?,?)')
    for (const unread of [1, 0, 1]) {
      let later: ReturnType<typeof f.read> | undefined
      f.afterProbe(() => {
        receipt.run(id(65), unread, unread ? 't' : null, 't')
        later = f.read(warm)
      })
      const before = await f.read(warm)
      const after = await later
      expect(before.progress.versionReused).toBe(true)
      expect(before.sample.rows.get(id(65)).unread).toBe(1 - unread)
      expect(after?.progress.sharedReader).toBe(true)
      expect(after?.progress.versionReused).toBeUndefined()
      expect(after?.sample.rows.get(id(65)).unread).toBe(unread)
      warm = after?.sample
    }
    expect(f.queries()).toBe(8)
    expect(f.counts()).toEqual({ pipes: 2, launches: 1 })
    const burst = await Promise.all([f.read(warm), f.read(warm), f.read(warm)])
    expect(burst.map(r => Boolean(r.progress.sharedReader))).toEqual([true, true, false])
    expect(burst.every(r => r.sample.rows.get(id(65)).unread === 1)).toBe(true)
    expect(f.queries()).toBe(11)
    expect(f.counts()).toEqual({ pipes: 2, launches: 2 })
    const read = () => f.reader.codexReadInventoryIndex(f.dir, () => true, { previous: burst[2].sample })
    const pending = [read(), read()]
    f.reader.codexResetSubagentDiscovery()
    expect(await Promise.all(pending)).toEqual([null, null])
    expect((await f.read(burst[2].sample)).sample.delta).toBeUndefined()
  } finally { f.close() }
})

cli('probes both unchanged snapshots afresh and drops the other witness on a changed group', async () => {
  const f = fixture(true, true)
  try {
    const warm = (await f.read((await f.read()).sample)).sample
    const pair = (previous: unknown) => Promise.all([f.read(previous), f.read(previous)])
    const seed = await pair(warm)
    expect(seed.map(r => Boolean(r.progress.versionReused))).toEqual([true, false])
    const unchanged = await pair(seed[1].sample)
    expect(unchanged.every(r => r.progress.versionReused)).toBe(true)
    expect(f.queries()).toBe(6)
    // Both pipes now have their own version for the same map. Commit after
    // the first probe while its response is still in flight to the caller.
    let later: ReturnType<typeof f.read> | undefined
    f.afterProbe(() => {
      f.db.prepare('UPDATE threads SET archived=1 WHERE id=?').run(id(63))
      later = f.read(unchanged[1].sample)
    })
    const edge = await f.read(unchanged[1].sample)
    expect(edge.sample.rows.get(id(63)).archived).toBe(0)
    const changed = await later
    expect(changed?.sample.rows.get(id(63)).archived).toBe(1)
    expect(changed?.progress.versionReused).toBeUndefined()
    expect(f.queries()).toBe(9)
    const next = await pair(changed?.sample)
    expect(next.map(r => Boolean(r.progress.versionReused))).toEqual([true, false])
    expect(next.every(r => r.sample.rows.get(id(63)).archived === 1)).toBe(true)
    expect(f.queries()).toBe(11)
  } finally { f.close() }
})

cli('falls back independently and backs off after an overlapping pipe fails to start', async () => {
  const f = fixture(true)
  try {
    let warm = (await f.read((await f.read()).sample)).sample
    f.rejectPipe()
    for (const pinned of [1, 0]) {
      f.db.prepare('UPDATE threads SET is_pinned=? WHERE id=?').run(pinned, id(2))
      const [first, second] = await Promise.all([f.read(warm), f.read(warm)])
      expect(first.progress.sharedReader).toBe(true)
      expect(second.progress.sharedReader).toBeUndefined()
      expect(second.sample.rows).toEqual(first.sample.rows)
      expect(second.sample.rows.get(id(2)).pinned).toBe(pinned)
      warm = second.sample
    }
    expect(f.counts()).toEqual({ pipes: 2, launches: 3 })
  } finally { f.close() }
})

cli('separates concurrent root receipts, rejects retired callers and takes a fresh post-dispatch read', async () => {
  const f = fixture()
  try {
    const add = f.db.prepare('INSERT INTO thread_read_receipts VALUES (?,1,?,?)')
    for (let i = 0; i < 5; i++) add.run(id(i), i % 2 ? 'turn' : null, 't' + i)
    f.db.prepare('UPDATE threads SET attached_thread_parent_id=? WHERE id=?').run(id(0), id(3))
    f.db.prepare('INSERT INTO thread_spawn_edges VALUES (?,?,?)').run(id(4), id(1), 'open')
    const read = (ids: number[], valid = true) => f.reader.codexReadRootCompletionReceipts(f.dir, ids.map(id), () => valid)
    const [a, b, retired, side] = await Promise.all([read([0, 1]), read([1, 2]), read([2], false), read([3, 4])])
    expect(f.queries()).toBe(1)
    expect([...a.keys()].sort()).toEqual([id(0), id(1)])
    expect([...b.keys()].sort()).toEqual([id(1), id(2)])
    expect(a.get(id(1))).not.toBe(b.get(id(1)))
    expect(b.get(id(1)).unread).toBe(true)
    expect(retired).toBeNull()
    expect(side.size).toBe(0)
    const inflight = read([0])
    await Promise.resolve()
    expect(f.queries()).toBe(2)
    f.db.prepare('UPDATE thread_read_receipts SET first_unread_turn=? WHERE thread_id=?').run('turn', id(0))
    const fresh = await read([0])
    await inflight
    expect(fresh.get(id(0)).unread).toBe(true)
    expect(f.queries()).toBe(3)
    const old = read([0])
    f.reader.codexResetSubagentDiscovery()
    const current = read([1])
    expect(await old).toBeNull()
    expect((await current).get(id(1)).turnId).toBe('t1')
  } finally { f.close() }
})

cli('falls back to the independent SELECT when the version function is shadowed', async () => {
  const f = fixture(true)
  try {
    const first = (await f.read()).sample
    f.db.exec('CREATE TABLE pragma_data_version(data_version INTEGER)')
    f.db.prepare('UPDATE threads SET is_pinned=1 WHERE id=?').run(id(0))
    const next = await f.read(first)
    expect(next.sample.rows.get(id(0)).pinned).toBe(1)
    expect(next.progress.versionReused).toBeUndefined()
    expect(next.progress.indexGroups).toBe(3)
  } finally { f.close() }
})

cli('isolates oversized receipt output and does not mix two discovery owners', async () => {
  const f = fixture()
  let otherQueries = 0
  const other = createCodexSubagentDiscovery({
    fs, path: posix, validThreadId: Boolean, sqliteBin: bin,
    execFile: new Proxy(execFile, {
      apply(target, self, args) { otherQueries++; return Reflect.apply(target, self, args) }
    })
  })
  try {
    const add = f.db.prepare('INSERT INTO thread_read_receipts VALUES (?,1,NULL,?)')
    add.run(id(0), 'x'.repeat(70000))
    add.run(id(1), 'small')
    const read = (i: number, reader = f.reader) => reader.codexReadRootCompletionReceipts(f.dir, [id(i)], () => true)
    const [huge, small, separate] = await Promise.all([read(0), read(1), read(1, other)])
    expect(huge).toBeNull()
    expect(otherQueries).toBe(1)
    expect(small.get(id(1)).turnId).toBe('small')
    expect(small).toEqual(new Map([[id(1), { ...separate.get(id(1)), requestedAt: expect.any(Number) }]]))
    expect(f.queries()).toBe(3)
  } finally { other.closeInventoryReader(); f.close() }
})

cli('keeps the next commit after a grouped snapshot and refreshes an emptied table', async () => {
  const f = fixture(true)
  try {
    const warm = (await f.read((await f.read()).sample)).sample
    const set = f.db.prepare('UPDATE threads SET project_id=? WHERE id=?')
    set.run('first', id(64))
    f.afterProbe(() => set.run('second', id(64)))
    const first = await f.read(warm)
    expect(first.sample.rows.get(id(64)).project).toBe('first')
    const second = await f.read(first.sample)
    expect(second.sample.rows.get(id(64)).project).toBe('second')
    f.db.exec('DELETE FROM threads')
    const empty = await f.reader.codexReadInventoryIndex(f.dir, () => true, { previous: second.sample })
    expect(empty.complete).toBe(true)
    expect(empty.rows.size).toBe(0)
    f.insert.run(id(11), 'restored')
    const restored = await f.read(empty)
    expect(restored.sample.rows.size).toBe(1)
    expect(restored.sample.rows.get(id(11)).project).toBe('restored')
  } finally { f.close() }
})

cli('keeps a cancelled probe from disabling the next generation for sixty seconds', async () => {
  const f = fixture(true)
  try {
    const warm = await f.read((await f.read()).sample)
    const pending = f.reader.codexReadInventoryIndex(f.dir, () => true, { previous: warm.sample })
    f.reader.codexResetSubagentDiscovery()
    expect(await pending).toBeNull()
    const fresh = await f.read()
    const reopened = await f.read(fresh.sample)
    expect(reopened.progress.sharedReader).toBe(true)
    expect(reopened.progress.versionReused).toBeUndefined()
    expect(f.counts()).toEqual({ pipes: 2, launches: 2 })
  } finally { f.close() }
})

cli('uses both pipes across attachment, recent and index reads without advancing either witness', async () => {
  const f = fixture(true, true)
  try {
    const warm = (await f.read((await f.read()).sample)).sample
    const attach = () => f.reader.codexReadAttachedSides(f.dir, () => true)
    const update = f.db.prepare('UPDATE threads SET attached_thread_parent_id=? WHERE id=?')
    update.run(id(1), id(65))
    const [sides, first] = await Promise.all([attach(), f.read(warm)])
    expect(sides.parents.get(id(65))).toBe(id(1))
    expect(first.sample.rows.get(id(65)).attachedParent).toBe(id(1))
    expect(first.progress.sharedReader).toBe(true)
    update.run(id(2), id(65))
    const [second, latest] = await Promise.all([f.read(first.sample), attach()])
    expect(latest.parents.get(id(65))).toBe(id(2))
    expect(second.sample.rows.get(id(65)).attachedParent).toBe(id(2))
    const changed = Date.now()
    f.db.prepare('UPDATE threads SET updated_at_ms=? WHERE id=?').run(changed, id(4))
    const [recent, active] = await Promise.all([f.reader.codexRecentRootWakes(f.dir, second.sample, () => true), attach()])
    expect(recent).toEqual([id(4)])
    expect(active.verified).toBe(true)
    expect((await f.read(second.sample)).sample.rows.get(id(4)).updatedMs).toBe(changed)
    expect(f.counts()).toEqual({ pipes: 2, launches: 1 })
  } finally { f.close() }
})

cli('dispatches each receipt batch at the original microtask, sees WAL edges and isolates the third read', async () => {
  const f = fixture(true, true)
  try {
    const add = f.db.prepare('INSERT OR REPLACE INTO thread_read_receipts VALUES (?,1,?,?)')
    add.run(id(0), null, 'a')
    add.run(id(1), null, 'b')
    const read = (ids: unknown[], current = true) => f.reader.codexReadRootCompletionReceipts(f.dir, ids, () => current)
    const warm = (await f.read((await f.read()).sample)).sample
    const idle = f.reader.codexReadAttachedSides(f.dir, () => true)
    const batched = Promise.all([read([id(0)]), read([id(1)]), read([id(1)], false)])
    await Promise.resolve()
    expect(f.queries()).toBe(4)
    expect(f.counts()).toEqual({ pipes: 2, launches: 1 })
    const third = read([id(0)])
    await Promise.resolve()
    expect(f.counts()).toEqual({ pipes: 2, launches: 2 })
    const [a, b, retired] = await batched
    expect([...a.keys()]).toEqual([id(0)])
    expect([...b.keys()]).toEqual([id(1)])
    expect(retired).toBeNull()
    expect((await idle).verified).toBe(true)
    expect((await third).get(id(0)).unread).toBe(false)
    f.afterProbe(() => add.run(id(0), 'c', 'c'))
    expect((await read([id(0)])).get(id(0)).turnId).toBe('a')
    expect((await read([id(0)])).get(id(0))).toMatchObject({ unread: true, turnId: 'c' })
    expect((await f.read(warm)).sample.rows.get(id(0)).unread).toBe(1)
    const count = f.queries()
    expect((await read([id(0) + "';\n.print invalid", [id(0)], null])).size).toBe(0)
    expect(f.queries()).toBe(count)
    const stale = read([id(0)])
    await Promise.resolve()
    f.reader.codexResetSubagentDiscovery()
    expect(await stale).toBeNull()
    expect(f.queries()).toBe(count + 1)
  } finally { f.close() }
})

cli('retains independent retry and isolation when a shared receipt exceeds its byte limit', async () => {
  const f = fixture(true)
  try {
    const add = f.db.prepare('INSERT INTO thread_read_receipts VALUES (?,1,NULL,?)')
    add.run(id(0), 'x'.repeat(70000))
    add.run(id(1), 'valid')
    const read = (n: number) => f.reader.codexReadRootCompletionReceipts(f.dir, [id(n)], () => true)
    const [huge, small] = await Promise.all([read(0), read(1)])
    expect(huge).toBeNull()
    expect(small.get(id(1)).turnId).toBe('valid')
    expect(f.queries()).toBe(3)
  } finally { f.close() }
})

cli('rechecks receipt file identity and preserves the one-shot path after a real launch failure', async () => {
  const f = fixture(true)
  try {
    f.db.prepare('INSERT INTO thread_read_receipts VALUES (?,1,NULL,?)').run(id(0), 't')
    const read = () => f.reader.codexReadRootCompletionReceipts(f.dir, [id(0)], () => true)
    f.afterProbe(() => fs.writeFileSync(join(f.dir, 'state_6.sqlite'), ''))
    expect(await read()).toBeNull()
    fs.unlinkSync(join(f.dir, 'state_6.sqlite'))
    f.reader.closeInventoryReader()
    f.rejectPipe()
    expect((await read()).get(id(0)).turnId).toBe('t')
    expect((await read()).get(id(0)).turnId).toBe('t')
    expect(f.counts()).toEqual({ pipes: 2, launches: 2 })
  } finally { f.close() }
})

cli('skips disabled receipt pipes and never grants a failed batch a fresh deadline', async () => {
  const f = fixture(true)
  const clock = vi.spyOn(Date, 'now')
  try {
    const read = () => f.reader.codexReadRootCompletionReceipts(f.dir, [id(0)], () => true)
    vi.stubEnv('EYPC_RESOURCE_READER', '0')
    expect((await read()).size).toBe(0)
    expect(f.counts()).toEqual({ pipes: 0, launches: 1 })
    vi.unstubAllEnvs()
    f.afterProbe(() => {
      clock.mockReturnValue(Date.now() + 1600)
      f.reader.closeInventoryReader()
    })
    expect(await read()).toBeNull()
    expect(f.counts()).toEqual({ pipes: 1, launches: 1 })
  } finally { clock.mockRestore(); vi.unstubAllEnvs(); f.close() }
})

cli('does not evict a version probe when a receipt dispatches before two independent index reads', async () => {
  const f = fixture(true)
  try {
    const warm = (await f.read((await f.read()).sample)).sample
    const receipt = f.reader.codexReadRootCompletionReceipts(f.dir, [id(0)], () => true)
    await Promise.resolve()
    const [a, b] = await Promise.all([f.read(warm), f.read(warm)])
    expect((await receipt).size).toBe(0)
    expect(a.progress.versionReused).toBe(true)
    expect(b.progress.sharedReader).toBe(true)
    expect((await f.read(b.sample)).progress.versionReused).toBe(true)
    expect(f.counts()).toEqual({ pipes: 3, launches: 1 })
  } finally { f.close() }
})

function extendFixture(f: ReturnType<typeof fixture>, size: number) {
  f.db.exec('BEGIN IMMEDIATE')
  for (let i = 131; i < size; i++) f.insert.run(id(i), null)
  f.db.exec('COMMIT')
}

cli('seeks fresh boundaries after inserts, deletions, receipt changes and same-stat WAL writes', async () => {
  const f = fixture(true, true)
  try {
    extendFixture(f, 1024)
    f.db.exec('ALTER TABLE threads ADD COLUMN lo TEXT; ALTER TABLE threads ADD COLUMN hi TEXT')
    const warm = await f.read((await f.read()).sample)
    expect(warm.progress.indexGroups).toBe(16)
    f.db.prepare('DELETE FROM threads WHERE id IN (?,?)').run(id(0), id(64))
    f.db.prepare("INSERT INTO threads (id, archived, thread_source) VALUES (?,0,'user')").run(id(1999))
    f.db.prepare('INSERT INTO thread_read_receipts VALUES (?,3,?,?)').run(id(65), 't', 't')
    f.db.prepare('INSERT INTO thread_spawn_edges VALUES (?,?,?)').run(id(1023), id(2), 'open')
    const moved = await f.read(warm.sample)
    expect([...moved.sample.delta.removedIds]).toEqual([id(0), id(64)])
    expect([...moved.sample.delta.changedIds]).toEqual([id(65), id(1023), id(1999)])
    expect(moved.sample.rows.size).toBe(1023)
    expect(moved.sample.rows.get(id(1023)).spawnParent).toBe(id(2))
    expect(moved.sample.rows.get(id(65)).unread).toBe(1)
    expect(warm.sample.rows.get(id(65)).unread).toBe(0)
    f.afterProbe(() => f.db.exec('UPDATE thread_read_receipts SET first_unread_turn=NULL'))
    const before = await f.read(moved.sample)
    expect(before.progress.versionReused).toBe(true)
    const latest = await f.read(before.sample)
    expect(latest.progress.indexRowsReturned).toBe(64)
    expect(latest.sample.rows.get(id(65)).unread).toBe(0)
    expect([...(await f.read(latest.sample, true)).sample.rows]).toEqual([...latest.sample.rows])
  } finally { f.close() }
})

cli('preserves the bounded fallback without an id index and rejects a repeated final join', async () => {
  const f = fixture(true)
  try {
    extendFixture(f, 1024)
    const first = await f.read()
    f.db.exec('CREATE TABLE loose AS SELECT * FROM threads; DROP TABLE threads; ALTER TABLE loose RENAME TO threads')
    const loose = await f.read(first.sample)
    expect(loose.sample.rows).toBe(first.sample.rows)
    f.db.exec('CREATE UNIQUE INDEX by_id ON threads(id); DROP TABLE thread_spawn_edges; CREATE TABLE thread_spawn_edges(child_thread_id TEXT, parent_thread_id TEXT, status TEXT)')
    const indexed = await f.read(loose.sample)
    expect(indexed.sample.rows.size).toBe(1024)
    const edge = f.db.prepare("INSERT INTO thread_spawn_edges VALUES (?,?,'open')")
    edge.run(id(1023), id(3))
    edge.run(id(1023), id(4))
    const next = await f.reader.codexReadInventoryIndex(f.dir, () => true, { previous: indexed.sample })
    expect(next).toBeNull()
  } finally { f.close() }
})

cli('rejects a NULL lower bound and never reuses the first slot for it', async () => {
  const f = fixture(true)
  try {
    extendFixture(f, 1024)
    const first = await f.read()
    f.insert.run(null, null)
    expect(await f.reader.codexReadInventoryIndex(f.dir, () => true, { previous: first.sample })).toBeNull()
  } finally { f.close() }
})

cli('accepts exactly 8192 rows and requires full confirmation for an extra row', async () => {
  const f = fixture(true)
  try {
    extendFixture(f, 8192)
    const warm = await f.read((await f.read()).sample)
    expect(warm.progress.indexGroups).toBe(128)
    f.insert.run(id(8192), null)
    const observation = { issue: '', progress: {} as Record<string, unknown> }
    const over = await f.reader.codexReadInventoryIndex(f.dir, () => true, { previous: warm.sample, observation })
    expect(observation.progress.indexFallback).toBe(true)
    expect(observation.issue).toBe('row-limit')
    expect(over.complete).toBe(false)
    expect(over.rows.size).toBe(8192)
    expect(over.rows.has(id(8192))).toBe(false)
  } finally { f.close() }
})
