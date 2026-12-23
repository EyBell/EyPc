// node scripts/bench-codex-sync-cost.mjs <reference checkout>
// Synthetic fixtures. Optionally append --sqlite to time real CLI reads from
// a private temporary database as well. Never reads the user's task database.
// Append --query-count to --sqlite to count independent and shared CLI reads.
// Add --query-stress for twelve alternating rounds, including individual batch times.
// Append --profile-index to --sqlite for sqlite3 .timer / VM-step counters.
import assert from 'node:assert/strict'
import { execFile, spawnSync } from 'node:child_process'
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
    fs: fileSystem, path: posix, validThreadId: Boolean, sqliteBin: fixture.bin,
    execFile(command, args, options, done) {
      if (fixture.profile) fixture.statement = args[3]
      return execFile(command, args, options, done)
    }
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
    const profile = process.argv.includes('--profile-index')
    const left = { dir, bin, profile }, right = { dir, bin, profile }
    const baseline = subject(reference, left)
    const candidate = subject(current, right)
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
    if (profile) summary.independent = profileIndex(left, right, count)
    if (process.platform === 'darwin' && bin === '/usr/bin/sqlite3') {
      summary.attachments = await benchAttachments(dir, db, bin)
      if (process.argv.includes('--query-stress')) {
        summary.walRounds = []
        for (let round = 0; round < 12; round++) {
          summary.walRounds.push(await benchWalQueries(dir, db, bin, round))
        }
      } else if (process.argv.includes('--query-count')) summary.walQueries = await benchWalQueries(dir, db, bin)
    }
  } finally {
    db.close()
    fileSystem.rmSync(dir, { recursive: true, force: true })
  }
}
console.log(JSON.stringify(summary, null, 2))

// Real macOS CLI processes, independent SELECT before and after each commit.
// Count launches, not just queries. process.cpuUsage excludes SQLite children.
async function benchAttachments(dir, db, bin) {
  const { spawn } = await import('node:child_process')
  const file = resolve(dir, 'state_5.sqlite')
  const { dev, ino } = fileSystem.statSync(file)
  const child = id(0)
  db.exec('ALTER TABLE thread_read_receipts ADD COLUMN last_published_turn TEXT')
  db.prepare('INSERT INTO thread_read_receipts VALUES (?,1,NULL,?)').run(child, 'turn')
  const attach = db.prepare('UPDATE threads SET attached_thread_parent_id=? WHERE id=?')
  const mark = db.prepare('UPDATE thread_read_receipts SET first_unread_turn=? WHERE thread_id=?')
  function change(bit) {
    db.exec('BEGIN IMMEDIATE')
    attach.run(id(1 + bit), child)
    mark.run(bit ? 'turn' : null, child)
    db.exec('COMMIT')
  }
  const timings = { reference: [], candidate: [] }
  for (let round = 0; round < 5; round++) {
    const pair = [['reference', reference], ['candidate', current]]
    for (const [key, root] of round % 2 ? pair.reverse() : pair) {
      const load = createRequire(resolve(root, 'preload/index.js'))
      let starts = 0
      const reader = load('./codex/subagent-discovery.cjs').createCodexSubagentDiscovery({
        fs: fileSystem, path: posix, validThreadId: Boolean, sqliteBin: bin,
        spawn(...args) { starts++; return spawn(...args) },
        execFile(...args) { starts++; return execFile(...args) }
      })
      try {
        change(0)
        await reader.codexRecentRootWakes(dir, { complete: true, identity: [file, dev, ino].join('\0'), rows: new Map() }, () => true)
        const elapsed = []
        let cpuMs = 0
        for (let step = 0; step < 24; step++) {
          const bit = step % 2
          if (step) change(bit)
          const at = performance.now()
          const start = process.cpuUsage()
          const sample = await reader.codexReadAttachedSides(dir, () => true)
          const cost = process.cpuUsage(start)
          elapsed.push(performance.now() - at)
          cpuMs += (cost.user + cost.system) / 1000
          assert.equal(sample.verified, true)
          assert.equal(sample.parents.get(child), id(1 + bit))
          assert.equal(sample.receipts.get(child).unread, Boolean(bit))
          assert.equal(sample.receipts.get(child).turnId, 'turn')
        }
        timings[key].push({ starts, samples: elapsed.length, cpuMs: +cpuMs.toFixed(3),
          p95Ms: +elapsed.sort((a, b) => a - b)[Math.ceil(0.95 * elapsed.length) - 1].toFixed(3) })
      } finally { reader.closeInventoryReader() }
    }
  }
  return timings
}

// Replay the final pair of grouped SELECTs against the same committed WAL
// snapshot. The normal benchmark above checks each intervening commit.
// .timer is SQLite statement CPU and excludes process launch and Node.
function profileIndex(left, right, count) {
  const result = { reference: [], candidate: [] }
  for (let round = 0; round < rounds; round++) {
    const pair = [['reference', left], ['candidate', right]]
    for (const [name, { dir, bin, statement }] of round % 2 ? pair.reverse() : pair) {
      assert.ok(statement.startsWith('WITH prior('), 'expected independent grouped read')
      const child = spawnSync(bin, ['-init', '/dev/null', '-batch', '-bail', '-readonly', '-json',
        resolve(dir, 'state_5.sqlite')], {
        encoding: 'utf8', timeout: 10000, maxBuffer: 4 * 1024 * 1024,
        input: '.timer on\n.stats vmstep\n' + (statement + ';\n').repeat(count)
      })
      assert.equal(child.status, 0)
      const timers = [...child.stdout.matchAll(/^Run Time: .*user ([\d.]+) sys ([\d.]+)/gm)]
      const steps = [...child.stdout.matchAll(/^VM-steps: (\d+)/gm)]
      assert.equal(timers.length, count)
      assert.equal(steps.length, count)
      const cpuMs = timers.reduce((sum, t) => sum + Number(t[1]) + Number(t[2]), 0) * 1000
      result[name].push({ cpuMs: +cpuMs.toFixed(3), vmSteps: steps.reduce((n, m) => n + Number(m[1]), 0) })
    }
  }
  return result
}

// Count statements at the real CLI boundary, independently of resource-usage.
// Alternate order. Each reader must observe the same committed snapshot.
async function benchWalQueries(dir, db, bin, round = 0) {
  const { spawn } = await import('node:child_process')
  function open(root) {
    const load = createRequire(resolve(root, 'preload/index.js'))
    let queries = 0, starts = 0, previous
    const reader = load('./codex/subagent-discovery.cjs').createCodexSubagentDiscovery({
      fs: fileSystem, path: posix, validThreadId: Boolean, sqliteBin: bin,
      spawn(...args) {
        starts++
        const child = spawn(...args)
        const write = child.stdin.write.bind(child.stdin)
        child.stdin.write = (text, ...rest) => {
          assert.equal(text.split(';').length, 2)
          queries++
          return write(text, ...rest)
        }
        return child
      },
      execFile(...args) { queries++; starts++; return execFile(...args) }
    })
    const stats = {}
    return {
      stats, close: reader.closeInventoryReader,
      async measure(kind) {
        const before = queries, launched = starts
        const read = (options = {}) => reader.codexReadInventoryIndex(dir, () => true, { previous, ...options })
        const cpuStart = process.cpuUsage()
        const at = performance.now()
        function record(samples) {
          const elapsed = performance.now() - at
          const cost = process.cpuUsage(cpuStart)
          const item = stats[kind] ||= { queries: 0, starts: 0, samples: 0, cpuMs: 0, ms: [] }
          item.cpuMs += (cost.user + cost.system) / 1000
          item.queries += queries - before
          item.starts += starts - launched
          item.samples += samples
          item.ms.push(elapsed)
        }
        if (kind === 'receipts') {
          const results = await Promise.all([61, 62, 63, 64].map(i =>
            reader.codexReadRootCompletionReceipts(dir, [id(i)], () => true)))
          record(results.length)
          return results.map((result, n) => {
            assert.equal(result.size, 1)
            const row = result.get(id(61 + n))
            assert.ok(Number.isFinite(row.requestedAt))
            return [row.turnId, row.unread]
          })
        }
        const pending = read({ forceFull: kind === 'force' })
        const second = kind === 'joined' ? read({ joinPending: true }) : kind === 'concurrent' ? read() : null
        const sample = await pending
        const other = await second
        record(second ? 2 : 1)
        if (second) assert.deepStrictEqual(other, sample)
        assert.ok(sample?.complete && sample.rows.size === rows.length)
        previous = other || sample
        return sample
      }
    }
  }
  const referenceReader = open(reference), candidateReader = open(current)
  const update = db.prepare('UPDATE threads SET updated_at_ms=? WHERE id=?')
  let tick = 7000
  const pair = round % 2 ? [candidateReader, referenceReader] : [referenceReader, candidateReader]
  async function check(kind) {
    const [first, second] = pair.reverse()
    const a = await first.measure(kind)
    const b = await second.measure(kind)
    assert.deepStrictEqual(a, b)
    assert.equal(a.rows.get(id(0)).updatedMs, tick)
  }
  try {
    update.run(tick, id(0))
    await check('cold')
    await check('prime')
    for (let i = 0; i < 24; i++) {
      update.run(++tick, id(0))
      await check('changed')
      await check('unchanged')
      if (i % 4 === 0) {
        update.run(++tick, id(0))
        await check('joined')
        update.run(++tick, id(0))
        await check('concurrent')
        await check('force')
      }
    }
    const upsert = db.prepare('INSERT OR REPLACE INTO thread_read_receipts VALUES (?,?,?,?)')
    for (let step = 0; step < 12; step++) {
      const expected = [61, 62, 63, 64].map(i => {
        const unread = (i + step) % 2 === 0
        const turn = `synthetic-${step}-${i}`
        upsert.run(id(i), step, unread ? turn : null, turn)
        return [turn, unread]
      })
      for (const reader of pair.reverse()) assert.deepStrictEqual(await reader.measure('receipts'), expected)
    }
    for (const { stats } of pair) for (const item of Object.values(stats)) {
      const sorted = item.ms.sort((a, b) => a - b)
      item.p50Ms = +sorted[Math.floor(sorted.length / 2)].toFixed(3)
      item.p95Ms = +sorted[Math.ceil(sorted.length * 0.95) - 1].toFixed(3)
      item.cpuMs = +item.cpuMs.toFixed(3)
      if (process.argv.includes('--query-stress')) item.ms = sorted.map(ms => +ms.toFixed(4))
      else delete item.ms
    }
    return { reference: referenceReader.stats, candidate: candidateReader.stats }
  } finally {
    referenceReader.close()
    candidateReader.close()
  }
}
