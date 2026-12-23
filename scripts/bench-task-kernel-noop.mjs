// Run with node bench-task-kernel-noop.mjs [absolute reference kernel path].
// Synthetic data only. Both kernels use this checkout's dependencies.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { isAbsolute } from 'node:path'
import { fileURLToPath } from 'node:url'
import { compileFunction } from 'node:vm'

const target = fileURLToPath(new URL('../preload/companion/task-kernel.cjs', import.meta.url))
const require = createRequire(target)
const { createEvidenceNodeV7, createEvidenceBatchV7 } = require('./evidence-adapter-v7.cjs')
const { COMPANION_EVIDENCE_CHANNELS_V7: lanes, COMPANION_V7_REVISIONS: revisions } = require('./contracts-v7.cjs')

function loadKernel(filename) {
  assert.ok(isAbsolute(filename))
  const module = { exports: {} }
  compileFunction(readFileSync(filename, 'utf8'), ['require', 'module'], { filename })(require, module)
  return module.exports.createCompanionTaskKernel
}

const kernels = new Map()
if (process.argv[2]) kernels.set('reference', loadKernel(process.argv[2]))
kernels.set('current', loadKernel(target))
const providers = { codex: true, claude: false, cursor: false, orca: false }
// --large models 57 visible changes in 902 commits without real records.
const large = process.argv.includes('--large')
const roots = large ? 960 : 240
const warmup = 40
const rounds = large ? 7 : 5

function node(index, partial, completed = false) {
  const key = 'bench-' + index
  return createEvidenceNodeV7({
    provider: 'codex', key, causalKey: 'turn-' + index, causalDomain: key,
    metadataPartial: partial,
    metadata: { kind: 'codex-thread', revisionAt: 100, createdAt: 50, lastQuestionAt: 100,
      displayName: 'Memory task ' + index, actionAlias: 'ct_bench_' + index },
    observation: completed
      ? { kind: 'turn-completed', authority: 'terminal', exact: true, sequence: 200, turnStartedAt: 100,
          statusEnteredAt: 200, terminalAt: 200, unreadKnown: true, unread: true, unreadSequence: 200 }
      : { kind: 'turn-running', authority: 'live-turn', exact: true, sequence: 100,
          turnStartedAt: 100, statusEnteredAt: 100 },
    capabilities: ['open']
  })
}

function draft(revision, generation, nodes) {
  const snapshot = revision === 1
  const laneGenerations = snapshot ? Object.fromEntries(lanes.map(lane => [lane, 1])) : { activity: generation }
  if (!snapshot && nodes[0].unread.known) laneGenerations.unread = generation
  return {
    schema: revisions.draft, sourceTaskStateRevision: revisions.taskState, draftRevision: revision,
    producer: snapshot ? 'host-preflight' : 'host-evidence', enabled: true, complete: true, providers,
    sourceGenerations: { codex: generation }, sourceLaneGenerations: { codex: laneGenerations },
    providerHealth: { codex: { status: 'ready', generation, errorCode: '' } },
    evidenceBatches: { codex: createEvidenceBatchV7({
      provider: 'codex', nodes, laneGenerations, health: 'ready',
      snapshotLanes: snapshot ? lanes : [], completeLanes: snapshot ? lanes : [], relationsComplete: snapshot
    }) }
  }
}

function measure(create, inputs, changes) {
  let refs = 0
  let noops = 0
  let reused = 0
  const kernel = create({
    initialConfiguration: { enabled: true, providers }, now: () => 1000,
    setTimeout: () => null, clearTimeout: () => {},
    diagnosticTaskRef(provider, key) {
      refs++
      return createHash('sha256').update(provider + ':' + key).digest('hex').slice(0, 24)
    },
    record(entry) {
      if (entry.event === 'host-commit' && entry.outcome === 'no-op') noops++
      if (entry.cache === 'projection-reused') reused++
    }
  })
  const initial = kernel.publishEvidence(draft(1, 1, Array.from({ length: roots }, (_, i) => node(i, false))))
  assert.equal(initial.tasks.length, roots)
  assert.equal(initial.views.counts.active, roots)
  for (let i = 0; i < warmup; i++) kernel.publishEvidence(inputs[i])
  refs = noops = reused = 0
  const latencies = { changed: [], unchanged: [] }
  let seen = kernel.getPackage().packageRevision
  const start = process.cpuUsage()
  for (let i = warmup; i < inputs.length; i++) {
    const begin = performance.now()
    const next = kernel.publishEvidence(inputs[i])
    const elapsed = performance.now() - begin
    latencies[next.packageRevision === seen ? 'unchanged' : 'changed'].push(elapsed)
    seen = next.packageRevision
  }
  const cpu = process.cpuUsage(start)
  assert.equal(latencies.changed.length, changes)
  const result = kernel.getPackage()
  assert.equal(noops, inputs.length - warmup - changes)
  assert.equal(result.packageRevision, initial.packageRevision + changes)
  assert.equal(result.views.counts.unread, changes)
  assert.equal(result.views.counts.active, roots - changes)
  assert.equal(result.sourceLaneGenerations.codex.activity, inputs.at(-1).sourceGenerations.codex)
  assert.equal(result.providerHealth.codex.generation, inputs.at(-1).sourceGenerations.codex)
  assert.equal(kernel.getCodexDiagnosticMembers(result).size, roots)
  kernel.close()
  return { cpuMs: (cpu.user + cpu.system) / 1000, refs, noops, reused, latencies }
}

// Deliberately outside the timed section. Check intermediate states, including
// replays after completion, so a dropped delta cannot hide behind a final count.
function compareEveryRevision() {
  const instances = [...kernels.values()].map(create => create({
    initialConfiguration: { enabled: true, providers }, now: () => 1000,
    setTimeout: () => null, clearTimeout: () => {},
    diagnosticTaskRef: (provider, key) => provider + ':' + key
  }))
  const size = 24
  let generation = 1
  try {
    for (let i = 0; i <= 1200; i++) {
      const repeated = i > 0 && i % 11 === 0
      const stale = i > 2 && i % 17 === 0
      if (i && !repeated && !stale) generation++
      const seq = stale ? generation - 1 : generation
      const index = (i * 7) % size
      const snapshots = instances.map(kernel => {
        const items = i ? [node(index, true, i % 13 === 0)] : Array.from({ length: size }, (_, n) => node(n, false))
        const input = draft(i + 1, seq, items)
        if (i % 19 === 0) input.focusedKey = 'bench-' + index
        kernel.publishEvidence(input)
        const pkg = kernel.getPackage()
        return {
          pkg, members: kernel.getCodexDiagnosticMembers(pkg), counters: kernel.diagnostics(),
          checkpoints: Array.from({ length: size }, (_, n) => kernel.getActivityCheckpoint('bench-' + n))
        }
      })
      // publishEvidence alone does not verify a provider's membership cache.
      // Older kernels predate this field. Require it on the candidate and
      // keep the comparison of all existing fields (including checkpoints).
      assert.deepStrictEqual(snapshots[1].pkg.usableProviders, [], 'unexpected provider admission at step ' + i)
      if (!Object.hasOwn(snapshots[0].pkg, 'usableProviders')) {
        snapshots[0].pkg = { ...snapshots[0].pkg, usableProviders: [] }
      }
      assert.deepStrictEqual(snapshots[1], snapshots[0], 'task synchronization diverged at step ' + i)
    }
    return 1201
  } finally { for (const kernel of instances) kernel.close() }
}

// Exercise endpoint retention, side revocation and return, a complete
// family, equal-size replacement and whole-family removal outside timing.
function compareMembership() {
  const row = (key, complete = false) => createEvidenceNodeV7({
    provider: 'codex', key, family: key === 's' ? 'codex:r' : 'codex:' + key, role: key === 's' ? 'child' : 'root',
    standaloneEligible: key !== 's', causalKey: 'turn-' + key, causalDomain: 'fixture',
    metadata: { kind: key === 's' ? 'topology-child' : 'codex-thread', topologyComplete: complete, revisionAt: 100 },
    observation: { kind: 'turn-running', authority: 'live-turn', exact: true, sequence: 100, turnStartedAt: 100, statusEnteredAt: 100 }
  })
  const edge = (generation) => ({ childKey: 's', parentKey: 'r', provider: 'codex', family: 'codex:r',
    relation: 'side-thread', authority: 'fixture', exact: true, generation })

  const instances = [...kernels.values()].map(create => create({ initialConfiguration: { enabled: true, providers }, now: () => 1000,
      setTimeout: () => null, clearTimeout() {}, diagnosticTaskRef: (_, k) => k }))
  let n = 0
  const step = (keys, extra = {}, complete = false) => {
    ++n
    const generations = Object.fromEntries(lanes.map((lane) => [lane, n]))
    const snapshots = instances.map(kernel => {
      const batch = createEvidenceBatchV7({ provider: 'codex', laneGenerations: generations, health: 'ready',
        nodes: keys.map(k => row(k, complete)), snapshotLanes: n === 1 ? lanes : [], completeLanes: n === 1 ? lanes : [],
        relationsComplete: n === 1, ...extra })
      const pkg = kernel.publishEvidence({ schema: revisions.draft, sourceTaskStateRevision: revisions.taskState, draftRevision: n,
        producer: n === 1 ? 'host-preflight' : 'host-evidence', enabled: true, complete: true, providers,
        sourceGenerations: { codex: n }, sourceLaneGenerations: { codex: generations }, evidenceBatches: { codex: batch },
        providerHealth: { codex: { status: 'ready', generation: n, errorCode: '' } } })
      assert.ok(pkg)
      return { pkg, diag: kernel.diagnostics(), members: kernel.getCodexDiagnosticMembers(pkg),
        checkpoints: ['r','s','cold','new'].map(k => kernel.getActivityCheckpoint(k)) }
    })
    assert.deepStrictEqual(snapshots[1], snapshots[0], 'step ' + n)
    return snapshots[1]
  }
  try {
    const first = step(['r','s','cold'], { relations: [edge(1)] })
    assert.equal(first.members.get('r').length, 2)
    assert.equal(step(['cold']).pkg.packageRevision, first.pkg.packageRevision)
    assert.equal(step(['s']).members.get('r').length, 2)
    assert.equal(step([], { removedRelationChildKeys: ['s'] }).members.get('r').length, 1)
    assert.equal(step([], { relations: [edge(5)] }).members.get('r').length, 2)
    assert.equal(step(['r'], {}, true).checkpoints[1], null)
    assert.equal(step(['s'], { relations: [edge(7)] }).members.get('r').length, 2)
    const replaced = step(['new'], { removedKeys: { membership: ['cold'] } })
    assert.equal(replaced.checkpoints[2], null)
    assert.ok(replaced.checkpoints[3])
    assert.deepEqual(step([], { removedKeys: { membership: ['r'] } }).checkpoints.slice(0, 2), [null, null])
    assert.equal(first.members.get('r').length, 2)
  } finally { for (const kernel of instances) kernel.close() }
  return n
}

const summary = { membershipSteps: kernels.size === 2 ? compareMembership() : 0, node: process.version, roots, warmup, rounds, equalSteps: kernels.size === 2 ? compareEveryRevision() : 0, scenarios: [] }
for (const mode of large ? ['mixed'] : ['advancing', 'replay', 'mixed']) {
  // Model the observed ratio only. Completions use distinct roots
  // outside the eight hot running tasks, with no recordings or host data.
  const commits = mode === 'mixed' ? (large ? 902 : 908) : mode === 'replay' ? 2400 : 120
  const changes = mode === 'mixed' ? (large ? 57 : 26) : 0
  const interval = large ? 16 : 35
  const inputs = Array.from({ length: commits + warmup }, (_, i) => {
    const offset = i - warmup
    const completed = mode === 'mixed' && offset >= 0 && offset % interval === 0
    const index = completed ? 8 + offset / interval : mode === 'replay' ? 0 : i % 8
    return draft(i + 2, mode === 'replay' ? 2 : i + 2, [node(index, !large, completed)])
  })
  const results = new Map([...kernels.keys()].map(name => [name, []]))
  for (let round = 0; round < rounds; round++) {
    const order = [...kernels]
    if (round % 2) order.reverse()
    for (const [name, create] of order) results.get(name).push(measure(create, inputs, changes))
  }
  for (const [name, samples] of results) {
    const times = samples.map(sample => +sample.cpuMs.toFixed(2)).sort((a, b) => a - b)
    const { refs, noops, reused } = samples[0]
    // Time synchronous evidence-to-package reduction, not IPC or display.
    const latencyMs = {}
    for (const group of ['changed', 'unchanged']) {
      const values = samples.flatMap(s => s.latencies[group]).sort((a, b) => a - b)
      if (!values.length) continue
      const percentile = p => +values[Math.ceil(values.length * p) - 1].toFixed(4)
      latencyMs[group] = { n: values.length, p50: percentile(0.5), p95: percentile(0.95), p99: percentile(0.99) }
    }
    summary.scenarios.push({ mode, name, commits, changes, medianCpuMs: times[Math.floor(rounds / 2)], times, refs, noops, reused, latencyMs })
  }
}
console.log(JSON.stringify(summary, null, 2))
