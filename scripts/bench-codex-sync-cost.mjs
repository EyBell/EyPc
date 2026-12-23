// node scripts/bench-codex-sync-cost.mjs <reference checkout>
// Synthetic fixtures. Optionally append --sqlite to time real CLI reads from
// a private temporary database as well. Never reads the user's task database.
import assert from 'node:assert/strict'
import * as fileSystem from 'node:fs'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { posix, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { compileFunction } from 'node:vm'

const current = fileURLToPath(new URL('..', import.meta.url))
assert.ok(process.argv[2], 'Specify the root of an unmodified reference checkout.')
const reference = resolve(process.argv[2])
assert.notEqual(reference, resolve(current))
const id = i => '027941ac-0d52-4000-8000-' + i.toString(16).padStart(12, '0')
const rows = Array.from({ length: 4610 }, (_, i) => ({
  a: id(i), b: 0, c: 'user', d: 'provider', e: 'p' + (i % 60), f: 1,
  g: 1700000000, h: 1700000000000, i: 1700000000000, j: null,
  k: null, l: null, m: null, n: 0, o: 0
}))
const patch = (i, fields) => rows.map((row, k) => k === i ? { ...row, ...fields } : row)
const inputs = [
  rows, rows, patch(4, { h: 1700000000001, n: 1 }), rows,
  patch(5, { o: 1 }), rows, patch(6, { b: 1 }), rows,
  patch(7, { j: id(8), c: 'subagent' }), rows, rows.slice(1), rows
].map(data => JSON.stringify(data))
const projects = Array.from({ length: 60 }, (_, i) => 'p' + i)
const settings = Object.entries({
  'local-projects': Object.fromEntries(projects.map(p => [p, { id: p, name: p, rootPaths: ['/' + p] }])),
  'project-order': projects,
  'thread-project-assignments': Object.fromEntries(rows.slice(0, 4000).map(r => [r.a, { projectId: r.e }])),
  'projectless-thread-ids': rows.slice(4000).map(r => r.a)
}).map(([key, value]) => ({ key, value: JSON.stringify(value) }))
const graph = rows.slice(0, 160).map(row => ({ id: row.a, turn: { state: 'running', at: row.h } }))

function subject(root, fixture = null) {
  const require = createRequire(resolve(root, 'preload/index.js'))
  const { createCodexSubagentDiscovery } = require('./codex/subagent-discovery.cjs')
  const { createCodexNativeRegistry } = require('./codex/native-registry.cjs')
  const { cloneCodexDesktopValue } = require('./codex/desktop-shadow.cjs')
  let payload, previous
  let reads = 0
  let settingsReads = 0
  const fs = { readdirSync: () => ['state_5.sqlite'], statSync: () => ({
    dev: 1, ino: 2, size: 10, mtimeMs: 2, birthtimeMs: 1, isFile: () => true
  }) }
  const discovery = createCodexSubagentDiscovery(fixture ? {
    fs: fileSystem, path: posix, validThreadId: Boolean, sqliteBin: fixture.bin
  } : {
    fs, path: posix, validThreadId: Boolean, sqliteBin: '/fixture/sqlite',
    execFile(_bin, _args, _opts, done) { reads++; done(null, payload) }
  })
  const registry = createCodexNativeRegistry({
    fs, getPrimaryPath: () => '/fixture/state.json', codexRecord: x => x || {},
    codexNativeString: x => typeof x === 'string' ? x : '', validCodexThreadId: Boolean,
    codexNormalizeNativeRoot: x => x, codexError: code => new Error(code),
    DatabaseSync: class {
      prepare() { return { all() { settingsReads++; return settings } } }
      close() {}
    }
  })
  // Use the production comparison loop with an in-memory recorder for every side effect.
  const source = readFileSync(resolve(root, 'preload/index.js'), 'utf8')
  const start = source.indexOf('function codexApplyNativeInventoryIndex(')
  const end = source.indexOf('function codexPrimeNativeInventory(', start)
  assert.ok(start > 0 && end > start)
  const events = []
  // Include the checkout's own meter in the timed path. Older references
  // predate it. Keep diagnostic output separate from task side effects.
  const hooks = {
    resourceUsage: fileSystem.existsSync(resolve(root, 'preload/codex/resource-usage.cjs'))
      ? require('./codex/resource-usage.cjs').createResourceUsage({ record() {} }) : null,
    codexVerifiedOfficialThreadIds: new Set(rows.map(r => r.a)),
    codexTargetedInventoryFences: new Map(), codexRetiredThreadIds: new Map(),
    codexActivityInventory: new Map(rows.map(r => [r.a, { key: r.a }])),
    codexLocalArchiveRecoverySuppressions: new Set(), codexWatchedRolloutCandidates: new Map(),
    codexSideParentThreadId: () => null, codexSubagentDiscovery: discovery, codexInventoryRelationRevision: 0,
    codexForgetExternallyArchivedThread: (key, archive) => archive.archivedKeys.add(key),
    queueCodexTargetedInventoryRead: key => !!events.push(['target', key]),
    publishCodexInventoryArchive: archive => events.push(['archive', ...archive.archivedKeys]),
    emitCodexActivityDelta: roots => events.push(['uncertain', ...roots.map(r => r.key)]),
    requestCodexPinReconciliation: () => events.push(['pins']),
    codexWakeNativeSideRecovery: () => events.push(['recovery']),
    scheduleCodexNativeInventoryCoverage: changed => events.push(['coverage', changed])
  }
  const apply = compileFunction(source.slice(start, end) + '\nreturn codexApplyNativeInventoryIndex',
    Object.keys(hooks))(...Object.values(hooks))
  return {
    async inventory(index) {
      events.length = 0
      payload = inputs[index % inputs.length]
      // The stub only returns flat rows. A grouped query against that stub
      // would inject a spurious fallback read. Real SQLite keeps its normal path.
      const sample = await discovery.codexReadInventoryIndex(fixture?.dir || '/fixture', () => true, {
        previous, forceFull: !fixture
      })
      assert.ok(sample?.complete)
      const result = apply(sample, previous, 1)
      previous = sample
      return { result, events, sample }
    },
    registry: () => registry.readCodexNativeRegistry({ refresh: true, includeThreadPins: false }),
    clone: () => cloneCodexDesktopValue(graph),
    counts: () => ({ reads, settingsReads })
  }
}

const before = subject(reference)
const after = subject(current)
const rounds = 5
const summary = { node: process.version, rows: rows.length, rounds, scenarios: {} }
for (const [key, count] of Object.entries({ inventory: inputs.length * 2, registry: 12, clone: 12 })) {
  for (let i = 0; i < inputs.length; i++) {
    assert.deepStrictEqual(await after[key](i), await before[key](i))
  }
  const samples = { reference: [], candidate: [] }
  for (let round = 0; round < rounds; round++) {
    const pair = [['reference', before], ['candidate', after]]
    for (const [name, instance] of round % 2 ? pair.reverse() : pair) {
      const start = process.cpuUsage()
      for (let i = 0; i < count; i++) await instance[key](i)
      const cpu = process.cpuUsage(start)
      samples[name].push((cpu.user + cpu.system) / 1000)
    }
  }
  const median = list => [...list].sort((a, b) => a - b)[Math.floor(rounds / 2)]
  const oldMs = median(samples.reference)
  const newMs = median(samples.candidate)
  summary.scenarios[key] = { count, oldMs, newMs, reductionPercent: +(100 - newMs * 100 / oldMs).toFixed(2), samples }
}
assert.deepStrictEqual(before.counts(), after.counts())
assert.equal(after.counts().reads, inputs.length * (1 + rounds * 2))
summary.queriesEach = after.counts()

if (process.argv.includes('--sqlite')) {
  const { DatabaseSync } = await import('node:sqlite')
  const bin = ['/usr/bin/sqlite3', '/opt/homebrew/bin/sqlite3', '/usr/local/bin/sqlite3'].find(p => fileSystem.existsSync(p))
  assert.ok(bin, 'sqlite3 CLI not found')
  const dir = fileSystem.mkdtempSync(resolve(tmpdir(), 'eypc-bench-wal-'))
  const db = new DatabaseSync(resolve(dir, 'state_5.sqlite'))
  try {
    db.exec(`PRAGMA journal_mode=WAL;
      CREATE TABLE threads(id TEXT PRIMARY KEY, archived INTEGER, thread_source TEXT, model_provider TEXT,
        project_id TEXT, preview TEXT, updated_at INTEGER, updated_at_ms INTEGER, recency_at_ms INTEGER,
        attached_thread_parent_id TEXT, is_pinned INTEGER);
      CREATE TABLE thread_spawn_edges(child_thread_id TEXT PRIMARY KEY, parent_thread_id TEXT, status TEXT);
      CREATE TABLE thread_read_receipts(thread_id TEXT PRIMARY KEY, revision INTEGER, first_unread_turn TEXT);
      BEGIN IMMEDIATE;`)
    const insert = db.prepare("INSERT INTO threads VALUES (?,0,'user','provider',?,'v',4,4000,4000,NULL,0)")
    for (const row of rows) insert.run(row.a, row.e)
    db.exec('COMMIT')
    const baseline = subject(reference, { dir, bin })
    const candidate = subject(current, { dir, bin })
    const update = db.prepare('UPDATE threads SET updated_at_ms=? WHERE id=?')
    for (let i = 0; i < 4; i++) {
      update.run(5000 + i, rows[0].a)
      assert.deepStrictEqual(await baseline.inventory(0), await candidate.inventory(0))
    }
    const count = 12
    const timings = { reference: [], candidate: [] }
    for (let r = 0; r < rounds; r++) {
      const pair = [['reference', baseline], ['candidate', candidate]]
      for (const [name, instance] of r % 2 ? pair.reverse() : pair) {
        let cpuMs = 0, wallMs = 0
        for (let i = 0; i < count; i++) {
          const updated = 6000 + r * count + i
          update.run(updated, rows[0].a)
          const started = performance.now()
          const cpu = process.cpuUsage()
          const { result, sample, events } = await instance.inventory(0)
          const usage = process.cpuUsage(cpu)
          cpuMs += (usage.user + usage.system) / 1000
          wallMs += performance.now() - started
          assert.equal(sample.rows.get(rows[0].a).updatedMs, updated)
          assert.equal(sample.rows.size, rows.length)
          assert.deepStrictEqual(result, { changed: 1, targeted: 1, lostCoverage: false })
          assert.deepStrictEqual(events, [['target', rows[0].a]])
        }
        timings[name].push({ cpuMs: +cpuMs.toFixed(3), wallMs: +wallMs.toFixed(3) })
      }
    }
    summary.sqlite = { count, timings }
  } finally {
    db.close()
    fileSystem.rmSync(dir, { recursive: true, force: true })
  }
}
console.log(JSON.stringify(summary, null, 2))
