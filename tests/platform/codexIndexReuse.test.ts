import { spawn } from 'node:child_process'
import * as fs from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, posix } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { expect, it } from 'vitest'

const { createCodexSubagentDiscovery } = createRequire(import.meta.url)('../../preload/codex/subagent-discovery.cjs')
const id = (n: number) => '00000000-0000-4000-8000-' + n.toString(16).padStart(12, '0')
const bin = '/usr/bin/sqlite3'
const cli = it.skipIf(process.platform !== 'darwin' || !fs.existsSync(bin))

function fixture(shared = false) {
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
  const reader = createCodexSubagentDiscovery({
    fs, path: posix, validThreadId: Boolean, sqliteBin: bin,
    spawn: shared ? (cmd: string, args: string[]) => {
      const proc = spawn(cmd, args)
      proc.stdout.on('data', () => {
        const next = onOutput
        onOutput = undefined
        next?.()
      })
      return proc
    } : undefined
  })
  return {
    dir, db, insert, reader,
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
    expect(await read(before)).toBeNull()
  }
})
