import { createRequire } from 'node:module'
import { posix } from 'node:path'
import { describe, expect, it, vi } from 'vitest'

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

  it('skips only complete short rows before large UTF-8 records at each 4096-byte boundary', () => {
    const v = file()
    const row = output(large)
    for (const length of [1, 4095, 4096, 4097, 8191, 8192, 8193]) {
      const prefix = ('{}\r\n'.repeat(2048)).slice(0, length - 1) + '\n'
      const text = prefix + row + prefix + row.slice(0, -1)
      v.write(text)
      expect(v.read() === prefix + output('') + prefix + row.slice(0, -1)).toBe(true)
      expect(v.read({}) === text).toBe(true)
      v.write(text + '\n')
      expect(v.read() === prefix + output('') + prefix + output('')).toBe(true)
      expect(v.read({ decisionAppend: 1 }) === prefix + output('') + prefix + row).toBe(true)
    }
  })

  it('keeps a hot window through verified rotations and retries every failed replacement', () => {
    const size = 4 * 1024 ** 2
    const stat = { dev: 1, ino: 1, size: size + 1, mtimeMs: 1, ctimeMs: 1 }
    let failure = ''
    let opened = 0, closed = 0
    const reads: string[] = []
    const paths = createCodexNativeStatePaths({ process, path: posix, os: {}, fs: {
      openSync(name: string) {
        if (failure === 'open') throw new Error('open')
        opened++
        return name
      },
      closeSync() { closed++ },
      readSync(name: string, dst: Buffer, offset: number, count: number, pos: number) {
        reads.push(name)
        if (failure === 'read') throw new Error('read')
        dst.write('\n' + name + stat.ino + '\n', offset + count - 4)
        return pos === 1 && failure !== 'short' ? count : count - 1
      },
      fstatSync() {
        if (failure === 'stat') throw new Error('stat')
        return failure === 'race' ? { ...stat, ctimeMs: 2 } : stat
      }
    } })
    function read(name: string, ino: number, sample: object = { decisionAppend: 0 }) {
      stat.ino = ino
      return paths.readRolloutTail(name, stat, size, sample)
    }
    expect(read('a', 1)).toBe('a1\n')
    expect(read('b', 2)).toBe('b2\n')
    const counts = vi.spyOn(require('../../preload/codex/resource-usage.cjs'), 'count')
    const reasons: Record<string, string> = {
      open: 'tailOpenError', read: 'tailReadError', short: 'tailShort', stat: 'tailStatError', race: 'tailChanged'
    }
    try {
      for (failure of Object.keys(reasons)) {
        counts.mockClear()
        const sample = { decisionAppend: 0 }
        expect(read('b', 3, sample)).toBe('')
        expect(sample).not.toHaveProperty('start')
        expect(sample).not.toHaveProperty('readStart')
        expect(counts.mock.calls.filter(([key]) => key !== 'tailReads' && key !== 'tailBytes'))
          .toEqual([['tailErrors'], [reasons[failure]]])
      }
    } finally {
      counts.mockRestore()
    }
    failure = ''
    expect(read('b', 3)).toBe('b3\n')
    expect(read('a', 1)).toBe('a1\n')
    expect(reads).toEqual(['a', 'b', 'b', 'b', 'b', 'b', 'b'])
    expect(closed).toBe(opened)
    paths.clearRolloutTailSamples()
    expect(read('a', 1)).toBe('a1\n')
    expect(reads).toHaveLength(8)
  })

  it('rejects unrelated large rows before conversion without skipping eligible fields or raw data', () => {
    const v = file()
    const row = (type: string, field: string) => JSON.stringify({
      type: 'response_item', payload: { type, [field]: large, call_id: '后🌱' }
    }) + '\r\n'
    const prefix = row('message', 'content') + row('message', 'text').replace('response_item', 'event_msg')
    const eligible = [row('function_call_output', 'output'), row('custom_tool_call_output', 'output'),
      row('function_call', 'arguments'), row('custom_tool_call', 'input'), row('reasoning', 'encrypted_content')]
    v.write(prefix + eligible.join(''))
    const convert = vi.spyOn(Buffer.prototype, 'toString')
    const parse = vi.spyOn(JSON, 'parse')
    let text, parses, conversions
    try {
      text = v.read()
      parses = parse.mock.calls.length
      conversions = convert.mock.calls.filter(([encoding]) => encoding === 'latin1').length
    } finally {
      parse.mockRestore()
      convert.mockRestore()
    }
    expect(text === prefix + eligible.map(line => line.replace(JSON.stringify(large), '""')).join('')).toBe(true)
    expect([parses, conversions]).toEqual([5, 5])
    expect(v.read({}) === prefix + eligible.join('')).toBe(true)
    v.write(output(large) + eligible.join(''))
    expect(v.read().startsWith(output(''))).toBe(true)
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

describe('one rollout reduction across tail windows', () => {
  const record = (value: any) => value && typeof value === 'object' ? value : {}
  const evidence = createCodexRolloutEvidence({ record, timestampMs: Number })
  const runtime = createCodexRolloutRuntimeState({ record, rolloutTimestampMs: evidence.codexRolloutTimestampMs })
  const event = (type: string, offset: number, extra = {}) => JSON.stringify({
    timestamp: stamp + offset, type: 'event_msg', payload: { type, turn_id: 'a', ...extra }
  })
  const start = event('task_started', 0)
  const item = event('agent_message', 1, { text: '行一\n行二🌱' })
  const end = event('task_complete', 2)
  function reduce(text: string, append: number, reader?: ReturnType<typeof createLineReader>) {
    return {
      input: evidence.codexRolloutPendingUserInputStateText(text, undefined, 'a', undefined, undefined, false, undefined, undefined, reader),
      runtime: runtime.codexRolloutRuntimeStateText(text, append, undefined, 'a', reader),
      plan: evidence.codexRolloutPendingPlanStateText(text, reader)
    }
  }

  it('splits once and parses each position once across CRLF, LF and narrower Plan windows', () => {
    const reader = createLineReader()
    const suffix = item + '\r\n' + end
    const text = start + '\r\n' + item + '\n' + suffix
    const parse = vi.spyOn(JSON, 'parse')
    const split = vi.spyOn(String.prototype, 'split')
    let splits, parses, result, plan
    try {
      result = reduce(text, 1, reader)
      plan = evidence.codexRolloutPendingPlanStateText(suffix, reader)
      splits = split.mock.calls.length
      parses = parse.mock.calls.length
    } finally {
      split.mockRestore()
      parse.mockRestore()
      reader.finish()
    }
    expect(result).toEqual(reduce(text, 1))
    expect(plan).toEqual(evidence.codexRolloutPendingPlanStateText(suffix))
    expect([splits, parses]).toEqual([1, 4])
  })

  it('reuses the widened rows, rejects changed and mid-line suffixes, and clears all views on finish', () => {
    const reader = createLineReader()
    const tail = item + '\r\n' + end
    const full = start + '\n' + tail
    const first = reader.split(tail)
    const value = reader.parse(first[0], 2)
    const wider = reader.split(full)
    expect(reader.split(full)).toBe(wider)
    expect(reader.parse(reader.split(full, true)[1], 2)).toBe(value)
    for (const sample of [tail.slice(1), tail.replace('行二', '修改'), tail + '\n', '', '\r\n', '\r\r\n', '\r']) {
      expect(reader.split(sample)).toEqual(sample.split(/\r?\n/))
      expect(reader.split(sample, true)).toEqual(sample.split('\n'))
    }
    const changed = item.replace('行二', '修改')
    expect(reader.parse(changed, 2)).toEqual(JSON.parse(changed))
    expect(() => reader.parse(changed.slice(0, -1), 2)).toThrow(SyntaxError)
    const last = reader.parse(item, 2)
    reader.finish()
    expect(reader.split(full)).not.toBe(wider)
    expect(reader.parse(item, 2)).not.toBe(last)
    reader.finish()
  })

  it('preserves ordered duplicates, invalid rows, unterminated records and UTF-8 append boundaries', () => {
    const call = JSON.stringify({ type: 'response_item', timestamp: stamp + 1,
      payload: { type: 'function_call', name: 'request_user_input', call_id: 'tool', turn_id: 'a' } })
    const reply = output('一\n二🌱')
    const plan = event('item_completed', 2, { item: { type: 'Plan', id: 'p' } })
    const body = [start, '', 'null', '{"x":', item, item, call, plan, plan].join('\r\n') + '\n'
    const reader = createLineReader()
    for (const tail of [reply + call, call + '\n' + reply, end, end.slice(0, -1), item + '\r', '中文🌱\n' + item]) {
      const text = body + tail
      const bytes = Buffer.byteLength(tail)
      for (const append of [0, 1, bytes - 1, bytes, bytes + 1, Buffer.byteLength(text)]) {
        const result = reduce(text, append, reader)
        expect(result).toEqual(reduce(text, append))
        if (tail === reply + call) expect(result.input.pending).toBe(true)
        if (tail === call + '\n' + reply) expect(result.input.pending).toBe(false)
      }
    }
    reader.finish()
  })

  it('skips irrelevant large rows only for standalone runtime and fully checks escaped or ambiguous names', () => {
    const pad = '中🌱'.repeat(256)
    const noise = event('token_count', 1, { text: pad })
    const escaped = event('task_started', 0, { text: pad }).replace('task_started', '\\u0074ask_started')
    const duplicate = noise.replace('"type":"token_count"', '"type":"token_count","type":"task_complete"')
    const bad = event('task_complete', 2, { text: pad }).slice(0, -1)
    const text = [noise, escaped, noise, bad, duplicate, noise].join('\r\n')
    const spy = vi.spyOn(JSON, 'parse')
    let result, count
    try {
      result = runtime.codexRolloutRuntimeStateText(text, 1, undefined, 'a')
      count = spy.mock.calls.length
    } finally {
      spy.mockRestore()
    }
    expect(count).toBe(3)
    expect(result).toMatchObject({ phase: 'completed', turnId: 'a' })
    expect(result.appended).toBeUndefined()
    const cases = [text, escaped, bad, noise, duplicate,
      ...['task_started', 'task_complete', 'turn_aborted', 'error', 'item_completed', 'agent_message',
        'agent_reasoning', 'mcp_tool_call_begin', 'mcp_tool_call_end', 'patch_apply_begin', 'patch_apply_end']
        .map(type => event(type, 2, { text: pad })),
      ...['custom_tool_call', 'custom_tool_call_output', 'function_call', 'function_call_output', 'reasoning']
        .map(type => JSON.stringify({ timestamp: stamp + 2, type: 'response_item', payload: { type, turn_id: 'a', text: pad } }))]
    for (const row of cases) {
      const body = start + '\n' + row + (row.includes('"error"') ? '\n' + end : '')
      const reader = createLineReader()
      try {
        expect(runtime.codexRolloutRuntimeStateText(body, 1, undefined, 'a'))
          .toEqual(runtime.codexRolloutRuntimeStateText(body, 1, undefined, 'a', reader))
      } finally { reader.finish() }
    }
  })

  it('rejects distant compaction edges without sizing old suffixes and checks exact UTF-8 boundaries', () => {
    const edge = event('item_completed', 1, { item: { type: 'context_compaction', id: 'c' } })
    // The runtime retains CR on the event line. The suffix begins at LF.
    const tail = '\n' + item + '\n' + '叶🌱'.repeat(1000)
    const text = start + '\n' + (edge + '\n').repeat(12) + edge + '\r' + tail
    const byteLength = vi.spyOn(Buffer, 'byteLength')
    let state, calls
    try {
      state = runtime.codexRolloutRuntimeStateText(text, 1)
      calls = byteLength.mock.calls.length
    } finally {
      byteLength.mockRestore()
    }
    expect(calls).toBe(0)
    expect(state.compactionEnd).toBeUndefined()
    const bytes = Buffer.byteLength(tail)
    for (const append of [tail.length + 1, bytes - 1, bytes]) {
      expect(runtime.codexRolloutRuntimeStateText(text, append).compactionEnd).toBeUndefined()
    }
    expect(runtime.codexRolloutRuntimeStateText(text, bytes + 1).compactionEnd).toEqual({ turnId: 'a', itemId: 'c' })
  })

  it('keeps separate raw and CR-stripped size guards and the original parse cache limit', () => {
    const reader = createLineReader()
    for (const length of [999_999, 1_000_000, 1_000_001]) {
      const text = start.padEnd(length) + '\r\n'
      const state = reduce(text, 2, reader)
      expect(state).toEqual(reduce(text, 2))
      expect(state.input.known).toBe(length <= 1_000_000)
      expect(state.runtime.known).toBe(length < 1_000_000)
      reader.finish()
    }
    expect(reader.parse(item, 8192)).toBe(reader.parse(item, 8192))
    expect(reader.parse(item, 8193)).not.toBe(reader.parse(item, 8193))
    reader.finish()
  })
})
