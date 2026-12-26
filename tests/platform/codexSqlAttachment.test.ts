import { it, expect, vi } from 'vitest'
import { EventEmitter } from 'node:events'
import { createRequire } from 'node:module'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { tmpdir } from 'node:os'
import { DatabaseSync } from 'node:sqlite'

const require = createRequire(import.meta.url)
const id = (i: number) => '00000000-0000-4000-8000-' + String(i).padStart(12, '0')
const [child, a, b] = [1, 2, 3].map(id)

// Count launches at the injected driver boundary. No OS child or real state.
async function replay(mode: 'busy' | 'switch' | 'inode' | 'failure' | 'expired' | 'reset' | 'legacy' | 'serial' = 'serial') {
  const dir = fs.mkdtempSync(path.join(tmpdir(), 'sql-attachment-'))
  const file = path.join(dir, 'state_5.sqlite')
  const writer = new DatabaseSync(file)
  let starts = 0, reads = 0, joins = 0
  const run = (db: DatabaseSync, sql: string) => {
    ++reads
    if (sql.includes('receipt.last_published_turn')) ++joins
    return JSON.stringify(db.prepare(sql).all())
  }
  const { createCodexSubagentDiscovery } = require('../../preload/codex/subagent-discovery.cjs')
  let replaced = false
  const source = createCodexSubagentDiscovery({
    fs: { ...fs, statSync(name: string, options?: { bigint: true }) {
      const stat = options ? fs.statSync(name, options) : fs.statSync(name)
      return replaced && name === file && typeof stat.ino === 'bigint' ? { ...stat, ino: stat.ino + 1n } : stat
    } }, path, validThreadId: Boolean, sqliteBin: '/usr/bin/sqlite3',
    execFile(_bin: string, args: string[], _opts: unknown, done: Function) {
      ++starts
      const db = new DatabaseSync(file, { readOnly: true })
      try { done(null, run(db, args[3])) } catch (e) { done(e) } finally { db.close() }
    },
    spawn(_bin: string, args: string[]) {
      ++starts
      const db = new DatabaseSync(args.at(-1)!, { readOnly: true })
      const stdout = Object.assign(new EventEmitter(), { setEncoding() {} })
      const stdin = Object.assign(new EventEmitter(), {
        destroy() {},
        write(text: string) {
          if ((mode === 'failure' || mode === 'expired') && joins === 1) {
            if (mode === 'expired') vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 1501)
            queueMicrotask(() => stdin.emit('error'))
            return
          }
          try {
            const raw = run(db, text.split(';\n.print')[0])
            queueMicrotask(() => stdout.emit('data', (raw === '[]' ? '' : raw + '\n') + '\n__eypc_index_end__\n'))
          } catch { queueMicrotask(() => stdin.emit('error')) }
        }
      })
      return Object.assign(new EventEmitter(), { stdin, stdout, stderr: new EventEmitter(), kill: () => db.close() })
    }
  })
  try {
    writer.exec(`PRAGMA journal_mode=WAL;
      CREATE TABLE threads(id TEXT PRIMARY KEY, attached_thread_parent_id TEXT, archived INT, thread_source TEXT, updated_at_ms INT, recency_at_ms INT);
      CREATE TABLE thread_read_receipts(thread_id TEXT PRIMARY KEY, last_published_turn TEXT, first_unread_turn TEXT);
      CREATE TABLE thread_spawn_edges(child_thread_id TEXT);
      INSERT INTO threads VALUES ('${child}','${a}',0,'user',0,0);
      INSERT INTO thread_read_receipts VALUES ('${child}','t1','t1')`)
    const { dev, ino } = fs.statSync(file)
    await source.codexRecentRootWakes(dir, { complete: true, identity: [file, dev, ino].join('\0'), rows: new Map() }, () => true)
    const sample = () => source.codexReadAttachedSides(dir, () => true)
    const before = await sample()
    expect(before.receipts.get(child).unread).toBe(true)
    writer.exec(`UPDATE threads SET attached_thread_parent_id='${b}';
      UPDATE thread_read_receipts SET first_unread_turn=NULL`)
    const pending = sample()
    if (mode === 'expired') {
      expect((await pending).verified).toBe(false)
      return { starts, reads, joins }
    }
    if (mode === 'switch' || mode === 'inode') {
      if (mode === 'inode') replaced = true
      else fs.writeFileSync(path.join(dir, 'state_6.sqlite'), '')
      expect((await pending).verified).toBe(false)
      return { starts, reads, joins }
    }
    if (mode === 'reset') {
      source.codexResetSubagentDiscovery()
      expect(await pending).toBeNull()
      return { starts, reads, joins }
    }
    const latest = mode === 'busy' ? await sample() : null
    const after = await pending
    expect(after.parents.get(child)).toBe(b)
    expect(after.receipts.get(child).unread).toBe(false)
    expect(after.topologyRevision).not.toBe(before.topologyRevision)
    if (latest) expect(latest.verified).toBe(true)
    if (mode === 'legacy') {
      writer.exec('DROP TABLE thread_read_receipts')
      const legacy = await sample()
      expect(legacy.verified).toBe(true)
      expect(legacy.receipts.get(child)).toEqual(after.receipts.get(child))
      return { starts, reads, joins }
    }
    writer.exec('UPDATE thread_read_receipts SET last_published_turn=NULL')
    expect((await sample()).receipts.size).toBe(0)
    writer.exec('UPDATE threads SET archived=1')
    expect((await sample()).retired.has(child)).toBe(true)
    writer.exec('DELETE FROM threads')
    expect((await sample()).retired.size).toBe(0)
    source.closeInventoryReader()
    expect((await sample()).verified).toBe(true)
    return { starts, reads, joins }
  } finally {
    if (mode === 'expired') vi.restoreAllMocks()
    source.closeInventoryReader()
    writer.close()
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

it.skipIf(process.platform !== 'darwin')('keeps independent WAL samples and reuses only the idle reader', async () => {
  expect(await replay()).toEqual({ starts: 2, reads: 7, joins: 6 })
  expect(await replay('busy')).toEqual({ starts: 3, reads: 8, joins: 7 })
})

it.skipIf(process.platform !== 'darwin')('rejects a newer state file or reset during the SELECT', async () => {
  expect(await replay('inode')).toEqual({ starts: 1, reads: 3, joins: 2 })
  expect(await replay('switch')).toEqual({ starts: 1, reads: 3, joins: 2 })
  expect(await replay('reset')).toEqual({ starts: 1, reads: 3, joins: 2 })
})

it.skipIf(process.platform !== 'darwin')('retries the join after channel failure, retains legacy receipts only on fallback', async () => {
  expect(await replay('failure')).toEqual({ starts: 6, reads: 7, joins: 6 })
  expect(await replay('legacy')).toEqual({ starts: 3, reads: 6, joins: 4 })
})

it.skipIf(process.platform !== 'darwin')('does not restart an expired attachment read with a legacy SELECT', async () => {
  expect(await replay('expired')).toEqual({ starts: 1, reads: 2, joins: 1 })
})
