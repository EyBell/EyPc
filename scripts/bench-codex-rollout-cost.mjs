// node scripts/bench-codex-rollout-cost.mjs <reference checkout>
// No real sessions. Compare the shipped reducers after every synthetic write.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { compileFunction } from 'node:vm'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { performance } from 'node:perf_hooks'

const root = fileURLToPath(new URL('..', import.meta.url))
assert.ok(process.argv[2], 'Specify the reference checkout')
const prior = resolve(process.argv[2])
assert.notEqual(prior, resolve(root))
const MiB = 1024 ** 2
function subject(dir) {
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
  return {
    step(frame) {
      buffer = frame.data
      stat = { size: buffer.length, mtimeMs: ++sequence, ctimeMs: sequence, dev: 1, ino: frame.ino }
      const prev = vars.codexThreadPendingInputCache.get('synthetic')
      const state = decide('synthetic', stat, prev?.correlations, frame.append, frame.turn, prev)
      assert.ok(state)
      vars.codexThreadPendingInputCache.set('synthetic', state.inputEvidence)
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
const summary = {}
for (const [kind, base] of Object.entries({ tools: bulk, rotation: bulk, small: output(2, 'ordinary').repeat(12) })) {
  const rows = frames(base)
  if (kind === 'rotation') rows.forEach((frame, i) => { frame.ino = i + 1 })
  const ref = subject(prior), next = subject(root)
  for (const frame of rows) assert.deepStrictEqual(next.step(frame), ref.step(frame))
  const samples = { reference: [], candidate: [] }
  const latencies = { reference: [], candidate: [] }
  for (let round = 0; round < 5; ++round) {
    const pair = [['reference', ref], ['candidate', next]]
    for (const [key, impl] of round % 2 ? pair.reverse() : pair) {
      const start = process.cpuUsage()
      for (const row of rows) {
        const at = performance.now()
        impl.step(row)
        latencies[key].push(performance.now() - at)
      }
      const cpu = process.cpuUsage(start)
      samples[key].push((cpu.user + cpu.system) / 1000)
    }
  }
  const quantile = (arr, q) => +[...arr].sort((a, b) => a - b)[Math.ceil(arr.length * q) - 1].toFixed(3)
  summary[kind] = { frames: rows.length, firstBytes: rows[0].data.length,
    medianCpuMs: Object.values(samples).map(v => quantile(v, 0.5)),
    p95StepMs: Object.values(latencies).map(v => quantile(v, 0.95)),
    io: [ref.counters(), next.counters()] }
}
console.log(JSON.stringify(summary))
