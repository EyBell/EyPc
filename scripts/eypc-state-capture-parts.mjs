import { createHash, randomBytes } from 'node:crypto'
import { closeSync, mkdirSync, openSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

const FORMAT = 'eypc-experience-parts-v1'
const MAX_PART_BYTES = 24 * 1024 * 1024
const MAX_PART_EVENTS = 2_000
const MAX_PARTS = 128
const MAX_INDEX_BYTES = 1024 * 1024
const MAX_REFS = 10_000
const HOST_GENERATION = /^[a-f0-9]{32}$/
const DIGEST = /^[a-f0-9]{64}$/
const TASK_REF = /^h:[a-f0-9]{16}$/

function captureError(code, part) {
  const error = new Error(code)
  error.code = code
  if (part !== undefined) error.part = part
  return error
}

function boundedRead(file, limit, part) {
  try {
    if (statSync(file).size > limit) throw captureError('capture-parts-limit', part)
    const data = readFileSync(file)
    if (data.length > limit) throw captureError('capture-parts-limit', part)
    return data
  } catch (error) {
    if (error.code?.startsWith('capture-')) throw error
    throw captureError('capture-parts-gap', part)
  }
}

function partName(number) {
  return `part-${String(number).padStart(6, '0')}.ndjson`
}

function writeLine(descriptor, value) {
  writeFileSync(descriptor, `${JSON.stringify(value)}\n`)
}

export function createCaptureParts(directory) {
  const root = resolve(directory)
  mkdirSync(root, { mode: 0o700 })
  const index = openSync(join(root, 'index.ndjson'), 'wx', 0o600)
  writeLine(index, { schema: FORMAT, type: 'start', captureId: randomBytes(16).toString('hex') })
  let part = null
  let count = 0
  let finished = false

  function closePart() {
    if (!part) return
    closeSync(part.descriptor)
    writeLine(index, { type: 'part', number: part.number, bytes: part.bytes, events: part.events,
      sha256: part.hash.digest('hex'), first: part.first, last: part.last })
    part = null
  }

  function append(event) {
    if (finished) throw captureError('capture-parts-closed')
    const data = Buffer.from(`${JSON.stringify(event)}\n`)
    if (data.length > MAX_PART_BYTES) {
      finish('capture-parts-limit')
      throw captureError('capture-parts-limit')
    }
    if (part && (part.bytes + data.length > MAX_PART_BYTES || part.events >= MAX_PART_EVENTS)) closePart()
    if (!part) {
      if (count >= MAX_PARTS) {
        finish('capture-parts-limit')
        throw captureError('capture-parts-limit')
      }
      count += 1
      part = { number: count, descriptor: openSync(join(root, partName(count)), 'wx', 0o600),
        bytes: 0, events: 0, hash: createHash('sha256'), first: null, last: null }
    }
    writeFileSync(part.descriptor, data)
    part.hash.update(data)
    part.bytes += data.length
    part.events += 1
    if (event.type !== 'unavailable') {
      const position = { hostGeneration: event.hostGeneration, sequence: event.sequence }
      part.first ||= position
      part.last = position
    }
  }

  function finish(reason = '') {
    if (finished) return
    closePart()
    writeLine(index, { type: 'end', parts: count, ...(reason ? { reason } : {}) })
    closeSync(index)
    finished = true
  }

  return { append, finish }
}

export function readCaptureParts(directory, range, { schema, maxBytes, maxEvents, taskRefs, fullRevisions }) {
  const root = resolve(directory)
  let rows
  try {
    rows = boundedRead(join(root, 'index.ndjson'), MAX_INDEX_BYTES).toString('utf8').trimEnd()
      .split('\n').map(line => JSON.parse(line))
  } catch (error) {
    if (error.code?.startsWith('capture-')) throw error
    throw captureError('capture-parts-gap')
  }
  const start = rows[0]
  const end = rows.at(-1)
  if (start?.schema !== FORMAT || start.type !== 'start' || !HOST_GENERATION.test(start.captureId)
    || end?.type !== 'end' || !Number.isSafeInteger(end.parts) || end.parts < 1 || end.parts > MAX_PARTS
    || end.reason !== undefined && end.reason !== 'capture-parts-limit') {
    throw captureError('capture-parts-gap')
  }
  const parts = new Map()
  for (const row of rows.slice(1, -1)) {
    if (row?.type !== 'part' || !Number.isSafeInteger(row.number) || row.number < 1 || row.number > end.parts
      || !Number.isSafeInteger(row.bytes) || row.bytes < 1 || row.bytes > MAX_PART_BYTES
      || !Number.isSafeInteger(row.events) || row.events < 1 || row.events > MAX_PART_EVENTS
      || !DIGEST.test(row.sha256)) throw captureError('capture-parts-gap')
    const previous = parts.get(row.number)
    if (previous && JSON.stringify(previous) !== JSON.stringify(row)) throw captureError('capture-parts-gap', row.number)
    parts.set(row.number, row)
  }
  for (let number = 1; number <= end.parts; number += 1) {
    if (!parts.has(number)) throw captureError('capture-parts-gap', number)
  }
  const firstPart = range?.first ?? 1
  const lastPart = range?.last ?? end.parts
  if (!Number.isSafeInteger(firstPart) || !Number.isSafeInteger(lastPart)
    || firstPart < 1 || lastPart < firstPart || lastPart > end.parts) throw captureError('capture-parts-range')
  const requiredRefs = new Set(taskRefs)
  if (requiredRefs.size > MAX_REFS) throw captureError('capture-parts-limit')
  let origin = null
  let previous = null
  let incomplete = Boolean(end.reason)
  let disconnectAfter = null
  let lastHost = ''
  let lastObservedAt = 0
  let firstSelectedObservedAt = null
  const positions = new Map()
  for (let number = 1; number <= end.parts; number += 1) {
    const entry = parts.get(number)
    if (!entry) throw captureError('capture-parts-gap', number)
    const data = boundedRead(join(root, partName(number)), MAX_PART_BYTES, number)
    if (data.length !== entry.bytes || createHash('sha256').update(data).digest('hex') !== entry.sha256
      || data.at(-1) !== 10) throw captureError('capture-parts-gap', number)
    const lines = data.toString('utf8').trimEnd().split('\n')
    if (lines.length !== entry.events) throw captureError('capture-parts-gap', number)
    let first = null
    let last = null
    for (const line of lines) {
      let event
      try { event = JSON.parse(line) } catch { throw captureError('capture-parts-gap', number) }
      if (!event || typeof event !== 'object' || Array.isArray(event) || event.schema !== schema
        || !HOST_GENERATION.test(event.hostGeneration) || !Number.isSafeInteger(event.sequence) || event.sequence < 0
        || !Number.isSafeInteger(event.captureObservedAt) || event.captureObservedAt < 1
        || !['snapshot', 'receipt', 'heartbeat', 'inventory', 'unavailable'].includes(event.type)
        || event.type === 'inventory' && (!event.inventory || typeof event.inventory !== 'object' || Array.isArray(event.inventory))) {
        throw captureError('capture-parts-gap', number)
      }
      if (event.captureObservedAt < lastObservedAt) incomplete = true
      lastObservedAt = event.captureObservedAt
      if (number >= firstPart && number <= lastPart && firstSelectedObservedAt === null) {
        firstSelectedObservedAt = event.captureObservedAt
      }
      if (event.type === 'unavailable') {
        incomplete = true
        if (disconnectAfter === null) disconnectAfter = event.sequence
        continue
      }
      const position = { hostGeneration: event.hostGeneration, sequence: event.sequence }
      first ||= position
      last = position
      const prior = positions.get(event.hostGeneration)
      if (prior !== undefined && event.sequence <= prior) {
        if (previous?.hostGeneration === event.hostGeneration && previous.sequence === event.sequence && previous.line === line) continue
        throw captureError('capture-parts-gap', number)
      }
      if (prior !== undefined && event.sequence !== prior + 1 || lastHost && lastHost !== event.hostGeneration) incomplete = true
      positions.set(event.hostGeneration, event.sequence)
      lastHost = event.hostGeneration
      previous = { ...position, line }
      const isOrigin = !origin && event.type === 'snapshot' && Number.isSafeInteger(event.experienceCaptureStartedAt)
        && event.experienceCaptureStartedAt > 0
      if (isOrigin) origin = event
      if (isOrigin || number >= firstPart && number <= lastPart) {
        const receipts = [...(Array.isArray(event.consumerReceipts) ? event.consumerReceipts : []),
          ...(event.receipt ? [event.receipt] : [])]
        for (const receipt of receipts) {
          if (!Array.isArray(receipt?.rows)) continue
          for (const row of receipt.rows) {
            if (TASK_REF.test(row?.taskRef)) requiredRefs.add(row.taskRef)
            if (requiredRefs.size > MAX_REFS) throw captureError('capture-parts-limit')
          }
        }
      }
    }
    if (JSON.stringify(first) !== JSON.stringify(entry.first) || JSON.stringify(last) !== JSON.stringify(entry.last)) {
      throw captureError('capture-parts-gap', number)
    }
  }
  if (!origin) throw captureError('capture-parts-gap')
  const scopedRefs = [...requiredRefs]
  const revisionSet = new Set(fullRevisions)
  const project = (event) => {
    if (event.type !== 'snapshot' || !Array.isArray(event.package?.tasks)
      || revisionSet.has(event.package.packageRevision)) return event
    const taskScope = Array.isArray(event.taskScope) ? event.taskScope.filter(ref => requiredRefs.has(ref)) : scopedRefs
    return { ...event, taskScope,
      package: { ...event.package, tasks: event.package.tasks.filter(task => requiredRefs.has(task?.taskRef)) } }
  }
  const events = []
  const selected = new Set()
  let selectedBytes = 0
  const retain = (event) => {
    const projected = project(event)
    selectedBytes += Buffer.byteLength(JSON.stringify(projected)) + 1
    if (selectedBytes > maxBytes || events.length >= maxEvents) throw captureError('capture-parts-limit')
    events.push(projected)
  }
  if (firstPart > 1) {
    retain(origin)
    selected.add(`${origin.hostGeneration}:${origin.sequence}`)
  }
  for (let number = firstPart; number <= lastPart; number += 1) {
    const entry = parts.get(number)
    const data = boundedRead(join(root, partName(number)), MAX_PART_BYTES, number)
    if (data.length !== entry.bytes || createHash('sha256').update(data).digest('hex') !== entry.sha256) {
      throw captureError('capture-parts-gap', number)
    }
    for (const line of data.toString('utf8').trimEnd().split('\n')) {
      const event = JSON.parse(line)
      if (event.type === 'unavailable' || event.type === 'heartbeat') continue
      const identity = `${event.hostGeneration}:${event.sequence}`
      if (selected.has(identity)) continue
      selected.add(identity)
      retain(event)
    }
  }
  return { events, disconnectAfter, incomplete: incomplete || lastPart < end.parts,
    firstPart, lastPart, parts: end.parts, stopReason: end.reason, firstSelectedObservedAt, originSequence: origin.sequence }
}
