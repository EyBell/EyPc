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

  describe('blocking input through exec', () => {
    const body = '{questions:[{header:"Pick",id:"q",question:"Which?",options:[' +
      '{label:"A",description:"One"},{label:"B",description:"Two"}]}]}'
    const ask = 'await tools.message_user__request_user_input(' + body + ')'
    const wrapped = '// @exec: {"yield_time_ms": 1000}\ntext(' + ask + ')\n'
    const row = (type: string, data: object = {}, offset = 1) => JSON.stringify({
      timestamp: stamp + offset, type: 'response_item', payload: { type, call_id: 'call_q',
        internal_chat_message_metadata_passthrough: { turn_id: 'a' }, ...data }
    })
    const call = (input = wrapped, extra: object = {}) => row('custom_tool_call', {
      status: 'completed', name: 'exec', input, ...extra
    })
    const reply = (extra: object = {}) => row('custom_tool_call_output', { output: 'ok', ...extra }, 1444620)
    const read = (...rows: string[]) => reduce([start, ...rows].join('\n'), 0, createLineReader(true)).input
    const wrongTurn = { internal_chat_message_metadata_passthrough: { turn_id: 'different' } }

    it('keeps the completed exec call pending until its own same-turn output', () => {
      const state = read(call(), item, reply({ call_id: 'other' }), reply(wrongTurn), row('function_call_output'))
      expect(state).toMatchObject({ pending: true, turnId: 'a', waitingSince: stamp + 1, edge: 'waiting' })
      expect(state.blockingQuestionEdges).toMatchObject([{ callId: 'call_q', state: 'opened', turnId: 'a' }])
      expect(JSON.stringify(state)).not.toContain('Which?')
      expect(read(call(), reply(), call(), reply())).toMatchObject({ pending: false, waitingSince: 0,
        blockingQuestionEdges: [{ callId: 'call_q', state: 'resolved' }] })
      expect(read(call(), reply(), call(ask, { call_id: 'second' }), reply()).correlations).toEqual(new Set(['second']))
      expect(read(call(), end)).toMatchObject({ pending: false, blockingQuestionEdges: [{ state: 'cancelled' }] })
      expect(read(call(), event('turn_aborted', 2))).toMatchObject({ pending: false })
      expect(read(call(), event('task_started', 2, { turn_id: 'b' }))).toMatchObject({ pending: false, turnId: 'b' })
      expect(read(call(), reply(), call())).toMatchObject({ pending: false })
      expect(read(call(), end, call()).pending).toBe(false)
      expect(read(call(), event('user_message', 2)).pending).toBe(false)
    })

    it('keeps direct and exec request identities separate, including replays of the same id', () => {
      const classic = row('function_call', { name: 'request_user_input' })
      const answer = row('function_call_output')
      expect(read(classic, answer, classic).pending).toBe(false)
      expect(read(classic, row('function_call_output', wrongTurn)).pending).toBe(true)
      expect(read(classic, event('user_message', 2))).toMatchObject({
        pending: false, blockingQuestionEdges: [{ state: 'cancelled' }]
      })
      expect(read(classic, start, item).pending).toBe(true)
      expect(read(classic, end, classic).pending).toBe(false)
      expect(read(classic, call(), reply()).pending).toBe(true)
      expect(read(call(), classic, answer).pending).toBe(true)
      expect(read(call(), classic, reply(), answer)).toMatchObject({
        pending: false, blockingQuestionEdges: [{ state: 'resolved' }, { state: 'resolved' }]
      })
    })

    it('restores both synchronous request owners when only the appended tail remains', () => {
      const state = read(row('function_call', { name: 'request_user_input' }), call(undefined, { call_id: 'second' }))
      const append = (text: string) => evidence.codexRolloutPendingUserInputStateText(text, state.correlations,
        'a', undefined, undefined, false, undefined, state.blockingQuestionEdges, createLineReader(true))
      expect(append(reply({ call_id: 'second' }))).toMatchObject({
        pending: true, waitingSince: stamp + 1, blockingQuestionEdges: [{ state: 'opened' }, { state: 'resolved' }]
      })
      expect(append(row('function_call_output', {}, -1)).correlations).toEqual(state.correlations)
      expect(append(row('function_call_output', { turn_id: 'b' })).correlations).toEqual(state.correlations)
    })

    it('separates legacy function responses and ignores unrelated calls and non-executing examples', () => {
      const classic = row('function_call', { name: 'request_user_input' })
      expect(read(classic, reply()).pending).toBe(true)
      expect(read(classic, row('function_call_output')).pending).toBe(false)
      for (const input of [JSON.stringify(ask), '// ' + ask, '/* ' + ask + ' */', 'if (false) ' + ask, 'return; ' + ask,
        'text(' + JSON.stringify(ask) + ')', ask.replace('input(', 'input_async('), ask.replace('await ', ''),
        ask.slice(0, -1), ask.replace(body, '{questions:[]}'), ask.replace(body, 'other()'),
        ask.replace(body, '{questions:[{question:run()}]}'), ask + ' + unreachable', 'text(' + ask + '); text(1)',
        '// @exec: {} ' + ask, '// @exec: {}\n' + JSON.stringify(ask), ' '.repeat(128) + 'log(' + ask + ')']) {
        expect(read(call(input)).pending).toBe(false)
      }
      for (const extra of [wrongTurn, { turn_id: 'other' }, { name: 'other' }, { status: 'failed' }, { call_id: '' },
        { input: {} }, { input: null }, { call_id: 'a'.repeat(201) }]) expect(read(call(wrapped, extra)).pending).toBe(false)
    })

    it('accepts only current-turn literal calls in a clipped input window', () => {
      const parse = (input: string) => evidence.codexRolloutPendingUserInputStateText(input, undefined, 'a')
      const formatted = '  text( ' + ask.replace(/"/g, "'").replace(']}]}', ',],},],}') + ' );\r\n'
      const inline = 'await tools.message_user__request_user_input(' + JSON.stringify({
        questions: [{ id: 'q', header: 'Pick', question: 'a \\" ]}) // b', options: [{ label: '1' }, { label: '2' }] }]
      }) + ')'
      for (const req of [call(), call(formatted), call(inline)]) {
        expect(parse(req)).toMatchObject({ pending: true, turnId: 'a', waitingSince: stamp + 1 })
      }
      expect(parse(call(wrapped, wrongTurn)).pending).toBe(false)
      const unscoped = call(wrapped, { internal_chat_message_metadata_passthrough: undefined })
      expect(parse(unscoped).pending).toBe(false)
      expect(read(unscoped).pending).toBe(true)
      expect(read(call(wrapped, { internal_chat_message_metadata_passthrough: { turn_id: 'bad key' } })).pending).toBe(false)
      expect(read(call(wrapped, { turn_id: 'a', ...wrongTurn })).pending).toBe(false)
      expect(read(call(), reply({ turn_id: 'a', ...wrongTurn })).pending).toBe(true)
    })

    it('keeps large literal questions in cached decision tails, without retaining ordinary scripts', () => {
      const v = file()
      const wide = call(wrapped.replace('Which?', '待选🌱'.repeat(1200)))
      const other = call('x'.repeat(5000), { call_id: 'script' })
      v.write([start, other, wide, ''].join('\r\n'))
      for (const append of [0, 1, 2]) {
        const text = v.read({ decisionAppend: append })
        expect(text.includes('x'.repeat(5000))).toBe(false)
        expect(reduce(text, 0, createLineReader(true)).input.pending).toBe(true)
      }
      v.write([start, other, wide, reply(), ''].join('\r\n'), 2)
      expect(reduce(v.read(), 0).input).toMatchObject({ pending: false, blockingQuestionEdges: [{ state: 'resolved' }] })
    })

    it('reassembles a wrapped question across a verified tail boundary and resolves by call id', () => {
      const previous = read(call())
      const next = (text: string) => evidence.codexRolloutPendingUserInputStateText(text, previous.correlations, 'a',
        undefined, undefined, false, undefined, previous.blockingQuestionEdges, createLineReader(true))
      const replay = event('user_message', 0) + '\n' + call()
      expect(next(replay)).toMatchObject({ pending: true, waitingSince: stamp + 1 })
      expect(next(event('user_message', 2)).pending).toBe(false)
      expect(next(reply(wrongTurn))).toMatchObject({ pending: true, waitingSince: stamp + 1 })
      expect(next(row('function_call_output')).pending).toBe(true)
      expect(next(reply())).toMatchObject({ pending: false, blockingQuestionEdges: [{ state: 'resolved' }] })
      const rows = [...Array(8200)].map(() => item)
      expect(read(call(), ...rows).pending).toBe(true)
      expect(read(call(), reply(), ...rows).pending).toBe(false)
    })
  })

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
    const next = call.replace('"call_id":"tool"', '"call_id":"next"')
    const reply = output('一\n二🌱')
    const plan = event('item_completed', 2, { item: { type: 'Plan', id: 'p' } })
    const body = [start, '', 'null', '{"x":', item, item, call, plan, plan].join('\r\n') + '\n'
    const reader = createLineReader()
    for (const tail of [reply + next, reply + call, call + '\n' + reply, end, end.slice(0, -1), item + '\r', '中文🌱\n' + item]) {
      const text = body + tail
      const bytes = Buffer.byteLength(tail)
      for (const append of [0, 1, bytes - 1, bytes, bytes + 1, Buffer.byteLength(text)]) {
        const result = reduce(text, append, reader)
        expect(result).toEqual(reduce(text, append))
        if (tail === reply + next) expect(result.input.pending).toBe(true)
        if (tail === reply + call) expect(result.input.pending).toBe(false)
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
