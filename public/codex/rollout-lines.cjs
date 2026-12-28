'use strict'

// One synchronous reduction only. The three readers often inspect the same
// suffix at several limits. A hit requires the *actual* complete line at the
// same position from the end, never just equal file length or timestamp.
// No line, request or parsed object survives into another sample.
const usage = require('./resource-usage.cjs')
const { isUtf8 } = require('node:buffer')
const canValidateUtf8 = typeof isUtf8 === 'function'

// All three decisions need both an envelope type and a payload type.
// Count possible keys, not matches for interesting values. With only two
// keys a token_count cannot also be a live item. Duplicate or escaped
// names always take the normal parser. Keep the raw line for byte offsets.
function inertDecisionLine(line) {
  if (line.length < 256) return false
  const first = line.indexOf('"type"')
  if (first < 0 || line.startsWith('"type":"response_item"', first)) return false
  const second = line.indexOf('"type"', first + 6)
  if (second >= 0 && (!line.startsWith('"type":"token_count"', second)
    || line.includes('"type"', second + 6))) return false
  return !line.includes('\\u')
}

function createLineReader(decisions = false) {
  if (process.env?.EYPC_RESOURCE_PARSE === '0') return undefined
  const limit = 8192
  let cache = []
  let input, raw, rows
  let hits = 0
  let checkMetadata = decisions
  let filterTypes = false
  return {
    split(text, keepCR = false) {
      if (text === input && rows) return keepCR ? raw : rows
      if (rows) {
        const start = input.length - text.length
        if (start > 0 && input.charCodeAt(start - 1) === 10 && input.slice(start) === text) {
          // Only share a complete, LF-aligned suffix. Count the original CRs.
          let first = raw.length, remaining = text.length + 1
          while (remaining > 0) remaining -= raw[--first].length + 1
          return (keepCR ? raw : rows).slice(first)
        }
        // A wider Plan window becomes the next input/runtime window only
        // when its suffix is unchanged. Other views still parse independently.
        const prefix = -start
        if (prefix <= 0 || text.charCodeAt(prefix - 1) !== 10 || text.slice(prefix) !== input) {
          return keepCR || !text.includes('\r') ? text.split('\n') : text.split(/\r?\n/)
        }
      }
      input = text
      raw = rows = text.split('\n')
      // Gate only the cost of the optional check. If this sample misses
      // metadata later in the stream, those rows simply use JSON.parse.
      if (decisions) {
        const prefix = text.slice(0, 16384)
        checkMetadata = prefix.includes('"token_count"') || prefix.includes('"turn_context"')
        // Without metadata, an extra scan only pays off when at least a
        // full cache of old rows would otherwise be decoded repeatedly.
        filterTypes = checkMetadata || rows.length >= 2 * limit
      }
      // The first index is the largest. Avoid a sparse array for long windows.
      if (!cache.length && rows.length > 1024) cache = new Array(Math.min(limit, rows.length) + 1)
      if (text.includes('\r')) {
        rows = raw.slice()
        for (let i = 0; i < rows.length - 1; i++) {
          if (rows[i].endsWith('\r')) rows[i] = rows[i].slice(0, -1)
        }
      }
      return keepCR ? raw : rows
    },
    parse(line, fromEnd, accepts) {
      const shared = fromEnd <= limit
      if (shared) {
        // Runtime uses the raw byte offsets. A CR before LF is JSON whitespace.
        if (raw !== rows && raw[raw.length - fromEnd] === line) line = rows[rows.length - fromEnd]
        const prior = cache[fromEnd]
        if (prior && prior.line === line) {
          hits++
          return prior.value
        }
      }
      // A miss for one reducer must not hide a row from another reducer.
      if (filterTypes && accepts && !accepts(line, shared) && !line.includes('\\u')) return undefined
      const value = checkMetadata && (shared || !accepts) && inertDecisionLine(line) ? undefined : JSON.parse(line)
      if (shared) cache[fromEnd] = { line, value }
      return value
    },
    finish() {
      if (hits) usage.count('sharedLines', hits)
      input = raw = rows = undefined
      cache = []
      checkMetadata = decisions
      filterTypes = false
      hits = 0
    }
  }
}
function createRolloutLines() {
  return { reader: () => createLineReader(true) }
}

// A growing JSONL file repeatedly exposes the same large tool output to the
// input, plan and runtime reducers. Store only byte offsets inside validated
// JSON strings. Never memoize parsed payloads, calls or state across samples.
const opaqueFields = new Map([
  ['function_call_output', 'output'], ['custom_tool_call_output', 'output'],
  ['function_call', 'arguments'], ['custom_tool_call', 'input'], ['reasoning', 'encrypted_content']
])
const opaqueHeads = [...new Set(opaqueFields.values())].map(field => '"' + field + '":"')
const MIN_OPAQUE_BYTES = 4096

function opaqueRange(bytes, start, end) {
  // Preserve both line-length guards (UTF-16 units with/without CR). Even
  // malformed or over-limit records must remain ignored by the same readers.
  if (end - start > 1_000_000) return
  // A valid UTF-8 line has identical JSON punctuation, escapes and ASCII
  // names in a one-byte view. Only those tokens and byte offsets are used
  // here. Reducers always receive UTF-8, including ids after the omitted span.
  const span = bytes.subarray(start, end)
  // Only reject here. A candidate still needs the full UTF-8, JSON, field
  // and quote checks below. Search within this line, never the next one.
  if (!span.includes('"response_item"') || !opaqueHeads.some(head => span.includes(head))) return
  if (canValidateUtf8 && !isUtf8(span)) return
  const line = bytes.toString(canValidateUtf8 ? 'latin1' : 'utf8', start, end)
  if (line.includes('<send_user_message_question_reply>')) return
  let row
  try { row = JSON.parse(line) } catch { return }
  if (row?.type !== 'response_item') return
  const field = opaqueFields.get(row.payload?.type)
  if (!field || typeof row.payload[field] !== 'string') return
  // An awaited question is evidence, even when its literal options are long.
  if (field === 'input' && row.payload.name === 'exec' && row.payload.input.includes('message_user__request_user_input')) return
  // A literal unescaped key in a valid JSON document cannot occur inside
  // another string. Leave other encodings and duplicate names untouched.
  const key = '"' + field + '"'
  const head = key + ':"'
  const at = line.indexOf(head)
  if (at < 0 || line.indexOf(key) !== at || line.indexOf(key, at + 1) >= 0) return
  if (line.includes(canValidateUtf8 ? '\xef\xbf\xbd' : '\ufffd')) return
  const from = start + (canValidateUtf8 ? at + head.length : Buffer.byteLength(line.slice(0, at + head.length)))
  // Locate the first unescaped closing quote. Do not swallow later fields
  // (e.g. a call_id after output). Bound work on escape-heavy tool output.
  let quote = at + head.length - 1
  for (let count = 0; ; count++) {
    if (count >= 256) return
    quote = line.indexOf('"', quote + 1)
    if (quote < 0) return
    let back = quote
    while (line[back - 1] === '\\') back--
    if ((quote - back) % 2 === 0) break
  }
  const to = canValidateUtf8 ? start + quote : end - Buffer.byteLength(line.slice(quote))
  if (to - from < MIN_OPAQUE_BYTES || bytes[to] !== 34) return
  return { start, end, from, to }
}

function indexOpaqueRanges(entry, prior) {
  const ranges = []
  const { buffer, size } = entry
  const shift = prior ? size - buffer.length - (prior.size - prior.buffer.length) : 0
  const old = prior?.ranges || []
  let pos = 0, hits = 0, misses = 0
  let start = size === buffer.length ? 0 : buffer.indexOf(10) + 1
  if (!start && size > buffer.length) return ranges
  // Linear bounded walk. The final unterminated line is never shortened.
  for (let end; start < buffer.length && hits < 512; start = end + 1) {
    while (pos < old.length && old[pos].start < start + shift) pos++
    const previous = old[pos]
    // Prove the complete line and its terminating LF together. Only then
    // can the checked range replace a second search for the next newline.
    if (previous?.start === start + shift && previous.end - shift < buffer.length &&
        buffer.compare(prior.buffer, previous.start, previous.end + 1, start, previous.end - shift + 1) === 0) {
      end = previous.end - shift
      if (previous.from === undefined) {
        if (misses++ < 512) ranges.push({ start, end })
        continue
      }
      ranges.push({ start, end, from: previous.from - shift, to: previous.to - shift })
      hits++
      continue
    }
    end = buffer.indexOf(10, start)
    if (end < 0) break
    if (end - start < MIN_OPAQUE_BYTES) {
      // Every line through the last LF in this span is too small, even
      // when the next line extends beyond it. Resume at that line's start.
      // Limit the reverse scan to dense runs of short events.
      if (end - start < 256) end = buffer.lastIndexOf(10, start + MIN_OPAQUE_BYTES - 1)
      continue
    }
    const range = opaqueRange(buffer, start, end)
    if (range) {
      ranges.push(range)
      hits++
    } else if (misses++ < 512) {
      // Remember only that these exact bytes could not be shortened. A
      // changed, partial or newly appended record must be inspected afresh.
      ranges.push({ start, end })
    }
  }
  return ranges
}

function decisionTailText(entry, start, appended, prior, sample = {}) {
  // An equal-width Plan pass can reuse this exact decode unless it would
  // shorten an opaque record that the runtime had to keep for byte offsets.
  sample.planCompatible = true
  const { buffer } = entry
  if (buffer.length - start < MIN_OPAQUE_BYTES || process.env?.EYPC_RESOURCE_PARSE === '0') {
    return buffer.toString('utf8', start)
  }
  const ranges = entry.ranges ||= indexOpaqueRanges(entry, prior)
  const parts = []
  let offset = start, elided = 0
  for (const range of ranges) {
    if (range.from === undefined || range.start < start) continue
    // The runtime reducer locates new edges by byte distance from EOF. Keep
    // the whole append and any line straddling its boundary exactly as read.
    if (range.end >= buffer.length - appended) {
      sample.planCompatible = false
      break
    }
    parts.push(buffer.toString('utf8', offset, range.from))
    elided += range.to - range.from
    offset = range.to
  }
  if (!parts.length) return buffer.toString('utf8', start)
  parts.push(buffer.toString('utf8', offset))
  usage.count('elidedBytes', elided)
  return parts.join('')
}

module.exports = { createLineReader, createRolloutLines, decisionTailText }
