// node scripts/bench-codex-rollout-cost.mjs <reference checkout>
// No real sessions. Compare the shipped reducers after every synthetic write.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { compileFunction } from 'node:vm'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { performance } from 'node:perf_hooks'

const root = process.cwd()
assert.ok(process.argv[2], 'Specify the reference checkout')
const prior = resolve(process.argv[2])
assert.notEqual(prior, resolve(root))
const MiB = 1024 ** 2
function subject(dir, targeted = false) {
  const require = createRequire(resolve(dir, 'preload/index.js'))
  let buffer, stat, reads = 0, readBytes = 0, sequence = 0
  const fs = {
    openSync: () => 1, closeSync() {}, fstatSync: () => stat,
    readSync(fd, dest, offset, length, position) {
      reads++; readBytes += length
      return buffer.copy(dest, offset, position, position + length)
    }
  }
  const paths = require('./codex/native-state-paths.cjs').createCodexNativeStatePaths({
    process, fs, path: require('node:path'), os: require('node:os')
  })
  const record = v => v && typeof v === 'object' ? v : {}
  const timestampMs = v => Number(v) || 0
  const evidence = require('./codex/rollout-evidence.cjs').createCodexRolloutEvidence({ record, timestampMs })
  const runtime = require('./codex/rollout-runtime-state.cjs').createCodexRolloutRuntimeState({
    record, rolloutTimestampMs: evidence.codexRolloutTimestampMs
  })
  const vars = {
    codexNativeStatePathsModule: paths, codexReadRolloutTail: paths.readRolloutTail,
    codexRolloutRuntimeStateText: runtime.codexRolloutRuntimeStateText,
    codexRolloutEvidence: evidence, codexThreadPendingInputCache: new Map(),
    codexRolloutPendingUserInputStateText: evidence.codexRolloutPendingUserInputStateText,
    codexRolloutPendingPlanStateText: evidence.codexRolloutPendingPlanStateText,
    rolloutLines: require('./codex/rollout-lines.cjs').createRolloutLines(),
    codexTimestampMs: timestampMs, codexNextLiveEvidenceSequence: () => ++sequence,
    CODEX_ROLLOUT_PENDING_INPUT_TAIL_BYTES: 4 * MiB,
    CODEX_ROLLOUT_PENDING_PLAN_TAIL_BYTES: [MiB / 4, MiB, 4 * MiB]
  }
  const src = readFileSync(resolve(dir, 'preload/index.js'), 'utf8')
  const start = src.indexOf('function codexRolloutDecisionState(')
  const end = src.indexOf('function codexApplyRolloutLiveActive(', start)
  assert.ok(start > 0 && end > start)
  const decide = compileFunction(src.slice(start, end) + '\nreturn codexRolloutDecisionState',
    Object.keys(vars))(...Object.values(vars))
  let lastRuntime, terminal
  if (targeted) {
    const first = src.indexOf('function codexTargetedRootTerminal(')
    const last = src.indexOf('function codexThreadPersistedPlanLifecycle(', first)
    assert.ok(first > 0 && last > first)
    const env = { ...vars, codexDesktopBridge: null, codexRolloutRuntimeState: runtime,
      codexRolloutProof: () => stat, codexSameRolloutProof: (a, b) => a === b,
      codexRolloutRuntimeStateText: (...args) => (lastRuntime = runtime.codexRolloutRuntimeStateText(...args)) }
    terminal = compileFunction(src.slice(first, last) + '\nreturn codexTargetedRootTerminal',
      Object.keys(env))(...Object.values(env))
  }
  return {
    step(frame) {
      buffer = frame.data
      const version = frame.version ?? ++sequence
      stat = { size: buffer.length, mtimeMs: version, ctimeMs: version, dev: 1, ino: frame.ino }
      if (targeted) {
        stat.candidate = 'fixture'
        lastRuntime = null
        const result = terminal({ id: 'fixture' }, { id: frame.turn, status: 'completed', completedAt: ts + 9,
          statusRequestedAt: ts + 10 })
        assert.ok(lastRuntime)
        return { result, runtime: lastRuntime }
      }
      const prev = vars.codexThreadPendingInputCache.get('synthetic')
      const state = decide('synthetic', stat, prev?.correlations, frame.append, frame.turn, prev)
      assert.ok(state)
      vars.codexThreadPendingInputCache.set('synthetic', state.inputEvidence)
      return state
    },
    checked(frame) {
      const state = this.step(frame)
      if (!targeted) {
        // The old reader did not retain the change clock. Supply only that
        // fixture fact to the old result, and require it on the new path.
        for (const evidence of [state.inputEvidence, state.planEvidence]) {
          if (!evidence) continue
          if (dir === prior && !Object.hasOwn(evidence, 'ctimeMs')) return { ...state,
            inputEvidence: { ctimeMs: stat.ctimeMs, ...state.inputEvidence },
            planEvidence: state.planEvidence && { ctimeMs: stat.ctimeMs, ...state.planEvidence } }
          assert.equal(evidence.ctimeMs, stat.ctimeMs)
        }
      }
      return state
    },
    counters: () => ({ reads, readBytes })
  }
}

const ts = 1712345678000
const row = (type, payload, delta = 0) => JSON.stringify({ timestamp: ts + delta, type, payload }) + '\n'
const event = (type, turn, delta, data = {}) => row('event_msg', { type, turn_id: turn, ...data }, delta)
const output = (i, output) => row('response_item', { type: 'function_call_output', call_id: 'call-' + i, output })
const bulk = Array.from({ length: 81 }, (_, i) => output(i, ('接口返回-' + i + '🍃').repeat(3700))).join('')
const edits = [event('task_started', 'a', 1), row('response_item', {
  type: 'function_call', name: 'request_user_input', turn_id: 'a', call_id: 'call-100', arguments: 'x'.repeat(14000)
}, 2), output(100, '答'.repeat(3000)), event('item_completed', 'a', 3, { item: { type: 'Plan', id: 'p' } }),
event('task_complete', 'a', 4), event('task_started', 'b', 5), event('agent_reasoning', 'b', 6),
event('turn_aborted', 'b', 7), event('task_started', 'c', 8), event('task_complete', 'c', 9)]
function frames(base) {
  let data = Buffer.from(base)
  return edits.map((line, i) => {
    data = Buffer.concat([data, Buffer.from(line)])
    return { data, append: Buffer.byteLength(line), turn: i < 5 ? 'a' : i < 8 ? 'b' : 'c', ino: 1 }
  })
}
const spread = Array.from({ length: 850 }, (_, i) =>
  row('event_msg', { type: 'agent_message', turn_id: 'a', message: ('阶段' + i).repeat(52) }, i)
  + row('response_item', { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '编号🌳'.repeat(104) }] }, i)
  + row('response_item', { type: 'reasoning', encrypted_content: 'B'.repeat(2550) }, i)
  + output(i, 'sample'.repeat(126))).join('')
const plain = Array.from({ length: 4710 }, (_, i) => row('event_msg', {
  type: 'agent_reasoning', turn_id: 'a', text: 't'.repeat(841)
}, i)).join('')
const escapes = Array.from({ length: 510 }, (_, i) => output(i, 'a"Z\\'.repeat(1600))).join('')
const summary = {}
const rounds = 12 // Equal numbers of reference-first and candidate-first samples.
const changedBulk = Buffer.from(bulk.replaceAll('接口返回-', '工具数据-'))
assert.equal(changedBulk.length, Buffer.byteLength(bulk))
for (const [kind, base] of Object.entries({ spread, plain, plainCRLF: plain.replaceAll('\n', '\r\n'), escapes, tools: bulk, rotation: bulk,
  changedRotation: bulk, terminal: bulk, small: output(2, 'ordinary').repeat(12) })) {
  const rows = frames(base)
  if (kind === 'rotation' || kind === 'changedRotation') rows.forEach((frame, i) => {
    frame.ino = i + 1
    // Also force cold validation at identical offsets on every rotation.
    if (kind === 'changedRotation' && i % 2) changedBulk.copy(frame.data)
  })
  const ref = subject(prior, kind === 'terminal'), next = subject(root, kind === 'terminal')
  for (const frame of rows) assert.deepStrictEqual(next.checked(frame), ref.checked(frame))
  const samples = { reference: [], candidate: [] }
  const latencies = { reference: [], candidate: [] }
  const thread = { reference: [], candidate: [] }
  for (let round = 0; round < rounds; ++round) {
    const pair = [['reference', ref], ['candidate', next]]
    for (const [key, impl] of round % 2 ? pair.reverse() : pair) {
      const start = process.cpuUsage()
      const main = process.threadCpuUsage?.()
      for (const row of rows) {
        const at = performance.now()
        impl.step(row)
        latencies[key].push(performance.now() - at)
      }
      const cpu = process.cpuUsage(start)
      samples[key].push((cpu.user + cpu.system) / 1000)
      if (main) {
        const delta = process.threadCpuUsage(main)
        thread[key].push((delta.user + delta.system) / 1000)
      }
    }
  }
  const quantile = (arr, q) => +[...arr].sort((a, b) => a - b)[Math.ceil(arr.length * q) - 1].toFixed(3)
  const medians = groups => Object.values(groups).map(values => {
    values.sort((a, b) => a - b)
    return +((values[rounds / 2 - 1] + values[rounds / 2]) / 2).toFixed(3)
  })
  summary[kind] = { frames: rows.length, rounds, firstBytes: rows[0].data.length,
    medianCpuMs: medians(samples),
    ...(thread.reference.length ? { medianThreadCpuMs: medians(thread) } : {}),
    p95StepMs: Object.values(latencies).map(v => quantile(v, 0.95)),
    io: [ref.counters(), next.counters()] }
}

// Several task windows alternate with a hot one. Exact 4 MiB files keep
// the decision, narrower plan reads and raw LRU pressure reproducible.
function interleaved(dir) {
  const instance = subject(dir)
  const states = []
  const file = Buffer.alloc(4 * MiB, 32)
  const tail = Buffer.from('\n' + event('task_started', 'a', 1))
  tail.copy(file, file.length - tail.length)
  const slots = [1, 2]
  for (let next = 3; next <= 12; next++) slots.push(1, next)
  slots.push(1)
  for (const ino of slots) {
    states.push(instance.checked({ data: file, ino, version: ino, append: tail.length, turn: 'a' }))
  }
  return { states, io: instance.counters() }
}
const before = interleaved(prior)
const after = interleaved(root)
assert.deepStrictEqual(after.states, before.states)
summary.interleaved = { frames: before.states.length, io: [before.io, after.io] }
// Exercise the real targeted file-proof producer interleaved with the
// watcher. The same bytes are observed twice at every step. Never elide a
// changed version simply because its length and modification time match.
function mixedProofs(dir) {
  const src = readFileSync(resolve(dir, 'preload/index.js'), 'utf8')
  const proof = compileFunction(src.slice(src.indexOf('function codexRolloutProof('),
    src.indexOf('function codexSameRolloutProof(')) + '\nreturn codexRolloutProof',
    ['codexThreadRolloutCandidate'])(() => ({ candidate: 'mixed', stat }))
  const { createCodexNativeStatePaths } = createRequire(resolve(dir, 'preload/index.js'))('./codex/native-state-paths.cjs')
  const size = 4 * MiB
  const data = Buffer.alloc(size, 32)
  const prefix = Buffer.from(event('task_started', 'a', 1))
  const len = prefix.length
  data[size - len - 1] = 10
  const stat = { dev: 1, ino: 1, size, mtimeMs: ts, ctimeMs: ts }
  let reads = 0, bytes = 0, calls = 0
  const reader = createCodexNativeStatePaths({ process, path: {}, os: {}, fs: {
    openSync: () => 1, closeSync() {}, fstatSync: () => stat,
    readSync(_, out, offset, length, start) {
      reads++
      bytes += length
      return data.copy(out, offset, start, start + length)
    }
  } })
  for (let i = 0; i < 8; i++) {
    const live = event('task_started', i % 2 ? 'a' : 'b', 1)
    data.write(live, size - len)
    stat.ctimeMs++
    for (let n = 0; n < 4; n++) {
      const sample = n % 2 ? stat : proof()
      const value = reader.readRolloutTail('mixed', sample, size, { decisionAppend: 0 })
      assert.equal(value.slice(-len), live)
      calls++
    }
  }
  return { calls, reads, bytes }
}
summary.mixedProofs = [mixedProofs(prior), mixedProofs(root)]
console.log(JSON.stringify(summary))
