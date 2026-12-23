import { createRequire } from 'node:module'
import { posix } from 'node:path'
import { describe, expect, it } from 'vitest'

const require = createRequire(import.meta.url)
const { createCodexNativeStatePaths } = require('../../preload/codex/native-state-paths.cjs')
const { createCodexRolloutEvidence } = require('../../preload/codex/rollout-evidence.cjs')
const { createCodexRolloutRuntimeState } = require('../../preload/codex/rollout-runtime-state.cjs')
const { createLineReader } = require('../../preload/codex/rollout-lines.cjs')
const stamp = 1712345678000
const large = '🍃中"\\'.repeat(120) + '工具'.repeat(1600)
const output = (text: string, id = 'tool') => JSON.stringify({ timestamp: stamp + 1, type: 'response_item',
  payload: { type: 'function_call_output', prefix: '前🌱', output: text, call_id: id, turn_id: 'a' } }) + '\r\n'

function file() {
  let data: Buffer = Buffer.alloc(0)
  let version = 0
  let stat = { size: 0, dev: 1, ino: 1, mtimeMs: 1, ctimeMs: 0 }
  let failure = ''
  const identities = new WeakMap<Buffer, number>()
  const targets: number[] = []
  const clean: boolean[] = []
  const paths = createCodexNativeStatePaths({ process, path: posix, os: {}, fs: {
    openSync: () => 1, closeSync() {},
    readSync(_: number, dst: Buffer, offset: number, count: number, pos: number) {
      if (!identities.has(dst)) identities.set(dst, targets.length)
      targets.push(identities.get(dst)!)
      clean.push(dst.equals(Buffer.alloc(dst.length)))
      return data.copy(dst, offset, pos, pos + count - Number(failure === 'short'))
    },
    fstatSync: () => failure === 'stale' ? { ...stat, ino: stat.ino + 1 } : stat
  } })
  return {
    targets, clean, paths,
    write(value: string | Buffer, ino = 1) {
      data = typeof value === 'string' ? Buffer.from(value) : value
      stat = { ...stat, ino, size: data.length, ctimeMs: ++version }
    },
    read(sample: object = { decisionAppend: 0 }, limit = stat.size, error = '') {
      failure = error
      return paths.readRolloutTail('fixture', stat, limit, sample)
    }
  }
}

describe('tool output byte validation', () => {
  it('checks the LF and every byte on rotation even at identical absolute offsets', () => {
    const v = file()
    const line = output(large)
    v.write(line)
    expect(v.read()).toBe(output(''))
    v.write(line, 2)
    expect(v.read()).toBe(output(''))
    const joined = line.slice(0, -1) + 'x\n'
    v.write(joined, 3)
    expect(v.read()).toBe(joined)
    v.write(output(large, '换行后🌱'), 4)
    expect(v.read()).toBe(output('', '换行后🌱'))
    const invalid = Buffer.from(line)
    invalid[invalid.indexOf('工具')] = 0xff
    v.write(invalid, 5)
    expect(v.read() === invalid.toString()).toBe(true)
    v.write(line.slice(0, -1), 6)
    expect(v.read() === line.slice(0, -1)).toBe(true)
  })

  it('never shortens invalid strings, replacement characters, reply markers or duplicate fields', () => {
    const raw = [output(large + '\ufffd'), output(large + '<send_user_message_question_reply>'),
      output(large).replace('工具', '\u0000'), output(large).replace('工具', '\\g'),
      output(large).replace('"output":', '"output":42,"output":'), output('x'.repeat(1_000_001))].join('')
    const v = file()
    v.write(raw)
    expect(v.read() === raw).toBe(true)
    v.write(raw + output(large))
    expect(v.read() === raw + output('')).toBe(true)
  })

  it('clears displaced storage within 8 MiB and discards unverified reads', () => {
    const v = file()
    const size = 4 * 1024 ** 2
    expect(v.paths.rolloutTailCacheBytes).toBe(2 * size)
    const body = output('x'.repeat(260000)).repeat(16)
    const block = ' '.repeat(size - Buffer.byteLength(body) - 1) + '\n' + body
    for (let i = 0; i < 4; i++) {
      v.write(block)
      expect(v.read().endsWith(output(''))).toBe(true)
      expect(v.read({}) === block).toBe(true)
    }
    expect(new Set(v.targets).size).toBe(2)
    expect(v.clean.every(Boolean)).toBe(true)
    v.write(block.replaceAll('"tool"', '"next"'))
    for (const error of ['short', 'stale']) {
      const sample = { decisionAppend: 0 }
      expect(v.read(sample, size, error)).toBe('')
      expect(sample).not.toHaveProperty('start')
    }
    expect(v.read().endsWith(output('', 'next'))).toBe(true)
    v.paths.clearRolloutTailSamples()
    const used = new Set(v.targets)
    v.read()
    expect(used.has(v.targets.at(-1)!)).toBe(false)
  })

  it('widens a verified window to 8 MiB and never recycles an oversized pair', () => {
    const v = file()
    const size = 4 * 1024 ** 2
    const tail = output('数'.repeat(80000)).repeat(17)
    const half = ' '.repeat(size - Buffer.byteLength(tail) - 1) + '\n' + tail
    v.write(half + half)
    const short = v.read({ decisionAppend: 0 }, size)
    expect(short).toBe(output('').repeat(17))
    expect(v.read().endsWith(short)).toBe(true)
    expect(v.read({}) === half + half).toBe(true)
    for (let i = 0; i < 3; ++i) {
      v.write(half + half, 2)
      expect(v.read().endsWith(short)).toBe(true)
    }
    expect(new Set(v.targets).size).toBe(5)
  })

  it('matches raw input, Plan and runtime evidence at append and UTF-8 window boundaries', () => {
    const record = (value: any) => value || {}
    const evidence = createCodexRolloutEvidence({ record, timestampMs: Number })
    const runtime = createCodexRolloutRuntimeState({ record, rolloutTimestampMs: evidence.codexRolloutTimestampMs })
    const start = JSON.stringify({ type: 'event_msg', timestamp: stamp, payload: { type: 'task_started', turn_id: 'a' } }) + '\r\n'
    const call = JSON.stringify({ type: 'response_item', timestamp: stamp, payload: {
      type: 'function_call', name: 'request_user_input', arguments: large, call_id: 'tool', turn_id: 'a' } }) + '\n'
    const plan = JSON.stringify({ type: 'event_msg', timestamp: stamp + 2,
      payload: { type: 'item_completed', turn_id: 'a', item: { type: 'Plan', id: 'p' } } }) + '\n'
    const base = start + call + output(large) + plan
    const v = file()
    v.write('跨界🌱\n' + base)
    for (const append of [0, 1, Buffer.byteLength(plan), Buffer.byteLength(plan) + 1, Buffer.byteLength(base)]) {
      const limit = Buffer.byteLength(base) + 3
      const sample = { decisionAppend: append }
      const text = v.read(sample, limit)
      expect(sample).toMatchObject({ readStart: Buffer.byteLength('跨界🌱\n') - 3, start: Buffer.byteLength('跨界🌱\n') })
      const reduce = (s: string, reader?: any) => ({
        input: evidence.codexRolloutPendingUserInputStateText(s, undefined, 'a', undefined, undefined, false, undefined, undefined, reader),
        runtime: runtime.codexRolloutRuntimeStateText(s, append, undefined, 'a', reader),
        plan: evidence.codexRolloutPendingPlanStateText(s, reader)
      })
      if (append > Buffer.byteLength(plan)) expect(text.includes(output(large))).toBe(true)
      const state = reduce(text, createLineReader())
      expect(state).toEqual(reduce(base))
      expect(state.input.pending).toBe(false)
      expect(state.plan.planReady).toBe(true)
    }
  })
})
