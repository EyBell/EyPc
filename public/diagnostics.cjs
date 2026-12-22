"use strict"
const { trace: freezeTrace } = require('./freeze-trace.cjs')

const DIAGNOSTICS_REVISION = 'eypc-runtime-diagnostics-v3'
const DEFAULT_DIAGNOSTICS_ENABLED = true
// Keep the installation-diagnostics window verbose by default. Persisted user
// choices still win, including a quieter info/error level or a disabled sink.
const DEFAULT_DIAGNOSTICS_LEVEL = 'debug'
const DEFAULT_MAX_FILE_BYTES = 8 * 1024 * 1024
const DEFAULT_MAX_TOTAL_BYTES = 64 * 1024 * 1024
const DEFAULT_RETENTION_MS = 14 * 24 * 60 * 60 * 1000
const CLEANUP_INTERVAL_MS = 60 * 60 * 1000
const RECENT_LIMIT = 100
const DETAILS_DEPTH_LIMIT = 4
const DETAILS_KEY_LIMIT = 60
const DETAILS_ARRAY_LIMIT = 40
const DETAILS_STRING_LIMIT = 4096
const DEFAULT_MAX_QUEUE_EVENTS = 512
const DEFAULT_MAX_QUEUE_BYTES = 2 * 1024 * 1024
const AGGREGATE_EVENT = 'same-state-no-op'
const AGGREGATE_LIMIT = 100

const PACKAGE_EVIDENCE_EVENTS = new Set([
  'process-start',
  'runtime-identity-handshake',
  'cold-preflight-v7',
  'codex-inventory-scope',
  'codex-inventory-guard',
  'codex-inventory-index',
  'codex-inventory-read',
  'provider-cache-publication',
  'host-commit',
  'group-counts-changed',
  'main-task-package-ack',
  'main-task-presented',
  'task-package-send',
  'task-package-ack'
])
const PRESENTATION_DETAIL_KEYS = new Set([
  'windowGeneration', 'hostAssetId', 'rendererAssetId', 'builtAt',
  'complete', 'freshness', 'codex', 'codexHealth', 'group', 'expectedGroup', 'presentation',
  'semanticRevision', 'expectedSemanticRevision', 'expectedPhase', 'phase',
  'pinSource', 'expectedPinSource', 'pinned', 'expectedPinned',
  'countStatus', 'activeCount', 'expected', 'revision', 'consumer'
])

function diagnosticWritePriority(event) {
  if (event.level === 'error' || event.event === 'resource-usage' || PACKAGE_EVIDENCE_EVENTS.has(event.event) && event.outcome !== 'no-op'
    || event.event.startsWith('codex-open-') && Number.isInteger(event.details?.pair)) return 2
  return event.event === 'float-task-presented'
    || event.event === 'codex-task-sync' && ['cold-rollout', 'package-published'].includes(event.details?.stage) ? 1 : 0
}

const LEVEL_WEIGHT = Object.freeze({ error: 0, info: 1, debug: 2 })
const FORBIDDEN_KEY_PARTS = Object.freeze([
  'prompt', 'command', 'argv', 'argument', 'transcript', 'conversation',
  'content', 'body', 'message', 'response', 'stdout', 'stderr', 'reasoning',
  'thought', 'stack', 'token', 'secret', 'credential', 'password', 'apikey',
  'authorization', 'cookie', 'payload', 'toolinput', 'tooloutput'
])

function finite(value, fallback = 0) {
  return Number.isFinite(Number(value)) ? Math.max(0, Math.round(Number(value))) : fallback
}

function boundedString(value, limit = DETAILS_STRING_LIMIT) {
  return String(value == null ? '' : value).slice(0, limit)
}

function normalizeLevel(value, fallback = DEFAULT_DIAGNOSTICS_LEVEL) {
  if (value === 'error' || value === 'debug' || value === 'info') return value
  // v1 call sites used "warn". In v2 it is an informational operational event.
  if (value === 'warn') return 'info'
  return fallback
}

function normalizeSettings(value) {
  const source = value && typeof value === 'object' ? value : {}
  return {
    enabled: source.enabled !== false,
    level: normalizeLevel(source.level),
    userConfigured: source.userConfigured === true,
    defaultsRevision: 3
  }
}

function explicitLevel(value) {
  return value === 'error' || value === 'info' || value === 'debug'
}

function forbiddenKey(key) {
  const normalized = String(key || '').replace(/[^a-z0-9]/gi, '').toLowerCase()
  return FORBIDDEN_KEY_PARTS.some((part) => normalized.includes(part))
}

function sanitizePresentationDetails(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  const result = {}
  for (const key of PRESENTATION_DETAIL_KEYS) {
    if (!Object.hasOwn(value, key)) continue
    const item = value[key]
    if (typeof item === 'boolean' || typeof item === 'number' && Number.isFinite(item)) {
      result[key] = item
      continue
    }
    if (typeof item === 'string' && item.length <= 120 && !/[\r\n]/.test(item)) result[key] = item
  }
  return Object.keys(result).length ? result : undefined
}

function sanitizeDetails(value, depth = 0, seen = new Set()) {
  if (value == null || typeof value === 'boolean') return value
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  if (typeof value === 'string') return boundedString(value)
  if (typeof value === 'bigint') return boundedString(value)
  if (typeof value !== 'object' || depth >= DETAILS_DEPTH_LIMIT || seen.has(value)) return undefined
  seen.add(value)
  if (Array.isArray(value)) {
    const result = value
      .slice(0, DETAILS_ARRAY_LIMIT)
      .map((item) => sanitizeDetails(item, depth + 1, seen))
      .filter((item) => item !== undefined)
    seen.delete(value)
    return result
  }
  const result = {}
  for (const key of Object.keys(value).slice(0, DETAILS_KEY_LIMIT)) {
    if (forbiddenKey(key)) continue
    const sanitized = sanitizeDetails(value[key], depth + 1, seen)
    if (sanitized !== undefined) result[boundedString(key, 120)] = sanitized
  }
  seen.delete(value)
  return result
}

function createRuntimeDiagnostics(dependencies = {}) {
  const fs = dependencies.fs
  const path = dependencies.path
  const now = typeof dependencies.now === 'function' ? dependencies.now : Date.now
  const random = typeof dependencies.random === 'function' ? dependencies.random : Math.random
  const directory = typeof dependencies.directory === 'string' ? dependencies.directory : ''
  const maxFileBytes = finite(dependencies.maxFileBytes, DEFAULT_MAX_FILE_BYTES)
  const maxTotalBytes = finite(dependencies.maxTotalBytes, DEFAULT_MAX_TOTAL_BYTES)
  const retentionMs = finite(dependencies.retentionMs, DEFAULT_RETENTION_MS)
  const maxQueueEvents = finite(dependencies.maxQueueEvents, DEFAULT_MAX_QUEUE_EVENTS)
  const maxQueueBytes = finite(dependencies.maxQueueBytes, DEFAULT_MAX_QUEUE_BYTES)
  const processId = finite(dependencies.processId, typeof process === 'object' ? process.pid : 0)
  const startedAt = now()
  const sessionId = `${startedAt.toString(36)}-${processId.toString(36)}-${Math.floor(random() * 0xffffff).toString(36)}`
  const recent = []
  const totals = { events: 0, filtered: 0, debug: 0, info: 0, error: 0, slow: 0, writeFailures: 0 }
  const writeTiming = { drainCount: 0, syncWrites: 0, drainMs: 0, maxDrainMs: 0, physicalWrites: 0, bytesWritten: 0, discarded: 0, merged: 0 }
  // EYPC_RESOURCE_LOG=0 keeps one append per event and does not coalesce. Timing counters are read-only.
  const originalResourceLog = globalThis.process?.env?.EYPC_RESOURCE_LOG === '0'
  let settings = normalizeSettings(dependencies.settings)
  let activePath = ''
  let activeBytes = 0
  let fileSequence = 0
  let eventSequence = 0
  let lastEventAt = 0
  let lastCleanupAt = 0
  let storage = { fileCount: 0, totalBytes: 0 }
  let pendingWrites = []
  let pendingBytes = 0
  let drainScheduled = false

  function ensureDirectory() {
    if (!fs || !directory) return false
    try {
      fs.mkdirSync(directory, { recursive: true, mode: 0o700 })
      fs.chmodSync?.(directory, 0o700)
      return true
    } catch {
      totals.writeFailures += 1
      return false
    }
  }

  function diagnosticFiles() {
    if (!fs || !path || !directory) return []
    let names = []
    try { names = fs.readdirSync(directory) } catch { return [] }
    return names
      .filter((name) => /^runtime-[0-9]+-[0-9]+\.jsonl$/.test(name))
      .map((name) => {
        const filePath = path.join(directory, name)
        try {
          const stat = fs.statSync(filePath)
          return { name, path: filePath, size: finite(stat.size), mtimeMs: finite(stat.mtimeMs) }
        } catch { return null }
      })
      .filter(Boolean)
      .sort((left, right) => left.mtimeMs - right.mtimeMs || left.name.localeCompare(right.name))
  }

  function cleanup() {
    if (!fs || !path || !directory || !ensureDirectory()) return false
    const cleanupAt = now()
    const cutoff = cleanupAt - retentionMs
    let files = diagnosticFiles()
    for (const file of files) {
      if (file.mtimeMs >= cutoff || file.path === activePath) continue
      try { fs.unlinkSync(file.path) } catch {}
    }
    files = diagnosticFiles()
    let totalBytes = files.reduce((sum, file) => sum + file.size, 0)
    for (const file of files) {
      if (totalBytes <= maxTotalBytes || file.path === activePath) continue
      try {
        fs.unlinkSync(file.path)
        totalBytes -= file.size
      } catch {}
    }
    files = diagnosticFiles()
    storage = { fileCount: files.length, totalBytes: files.reduce((sum, file) => sum + file.size, 0) }
    lastCleanupAt = cleanupAt
    return true
  }

  function clear() {
    if (!fs || !path || !directory) {
      return { outcome: 'unavailable', removedFiles: 0, failedFiles: 0, remainingFiles: storage.fileCount, remainingBytes: storage.totalBytes }
    }
    // A clear is an explicit user operation: queued pre-clear evidence must not
    // reappear after the owned files have been removed.
    pendingWrites = []
    pendingBytes = 0
    drainScheduled = false
    const files = diagnosticFiles()
    let removedFiles = 0
    let failedFiles = 0
    for (const file of files) {
      try {
        fs.unlinkSync(file.path)
        removedFiles += 1
      } catch {
        failedFiles += 1
      }
    }
    const remaining = diagnosticFiles()
    const retainedActive = remaining.find((file) => file.path === activePath) || null
    activePath = retainedActive?.path || ''
    activeBytes = retainedActive?.size || 0
    storage = {
      fileCount: remaining.length,
      totalBytes: remaining.reduce((sum, file) => sum + file.size, 0)
    }
    recent.splice(0, recent.length)
    totals.events = 0
    totals.filtered = 0
    totals.debug = 0
    totals.info = 0
    totals.error = 0
    totals.slow = 0
    totals.writeFailures = failedFiles
    Object.assign(writeTiming, { drainCount: 0, syncWrites: 0, drainMs: 0, maxDrainMs: 0, physicalWrites: 0, bytesWritten: 0, discarded: 0, merged: 0 })
    lastEventAt = 0
    return {
      outcome: failedFiles === 0 ? (removedFiles ? 'cleared' : 'empty') : removedFiles ? 'partial' : 'failed',
      removedFiles,
      failedFiles,
      remainingFiles: storage.fileCount,
      remainingBytes: storage.totalBytes
    }
  }

  function nextFile() {
    if (!fs || !path || !directory || !ensureDirectory()) return false
    activePath = path.join(directory, `runtime-${now()}-${++fileSequence}.jsonl`)
    activeBytes = 0
    cleanup()
    return true
  }

  function writeNow(event, line, bytes, eventCount = 1, mergedCount = 0) {
    if (!activePath || activeBytes + bytes > maxFileBytes) {
      if (!nextFile()) {
        writeTiming.discarded += eventCount
        return false
      }
    }
    try {
      fs.appendFileSync(activePath, line, { encoding: 'utf8', mode: 0o600 })
      activeBytes += bytes
      storage.totalBytes += bytes
      storage.fileCount = Math.max(1, storage.fileCount)
      writeTiming.physicalWrites += 1
      writeTiming.bytesWritten += bytes
      writeTiming.merged += mergedCount
      if (activeBytes === bytes || storage.totalBytes > maxTotalBytes || now() - lastCleanupAt >= CLEANUP_INTERVAL_MS) cleanup()
      return true
    } catch {
      totals.writeFailures += 1
      writeTiming.discarded += eventCount
      return false
    }
  }

  function writeQueued(queue) {
    let ok = true
    let parts = []
    let bytes = 0
    let events = 0
    let merged = 0
    const commit = () => {
      if (!bytes) return
      const payload = parts.join('')
      const size = bytes
      const count = events
      const mergedCount = merged
      parts = []
      bytes = 0
      events = 0
      merged = 0
      if (!writeNow(null, payload, size, count, mergedCount)) ok = false
    }
    for (const item of queue) {
      const count = item.represented || 1
      const extra = count > 1 ? count : 0
      const remaining = activePath ? maxFileBytes - activeBytes : maxFileBytes
      // Isolate startup/version evidence from a later failed append, and
      // bound the amount any one synchronous append can monopolize.
      if (bytes && (bytes + item.bytes > Math.min(remaining, 128 * 1024) || item.event.event === 'process-start')) commit()
      const room = activePath ? maxFileBytes - activeBytes : maxFileBytes
      if (item.bytes > room) {
        if (!writeNow(item.event, item.line, item.bytes, count, extra)) ok = false
        continue
      }
      parts.push(item.line)
      bytes += item.bytes
      events += count
      merged += extra
      if (item.event.event === 'process-start') commit()
    }
    commit()
    return ok
  }

  function drainWrites() {
    drainScheduled = false
    if (!pendingWrites.length) return true
    const queue = pendingWrites
    const bytes = pendingBytes
    pendingWrites = []
    pendingBytes = 0
    const started = performance.now()
    const freezeSpan = freezeTrace.begin('main.drain-writes', { count: queue.length, bytes })
    try {
      if (originalResourceLog) {
        let ok = true
        for (const item of queue) {
          const count = item.represented || 1
          if (!writeNow(item.event, item.line, item.bytes, count, count > 1 ? count : 0)) ok = false
        }
        return ok
      }
      return writeQueued(queue)
    } finally {
      const elapsed = performance.now() - started
      writeTiming.drainCount += 1
      writeTiming.syncWrites += queue.length
      writeTiming.drainMs += elapsed
      writeTiming.maxDrainMs = Math.max(writeTiming.maxDrainMs, elapsed)
      freezeTrace.end(freezeSpan)
    }
  }

  function scheduleDrain() {
    if (drainScheduled) return
    drainScheduled = true
    const run = () => { drainWrites() }
    if (typeof dependencies.schedule === 'function') dependencies.schedule(run)
    else if (typeof setImmediate === 'function') setImmediate(run)
    else Promise.resolve().then(run)
  }

  function aggregateKey(event) {
    if (originalResourceLog || event.level !== 'debug' || event.event !== AGGREGATE_EVENT || event.outcome !== 'ignored') return ''
    if (diagnosticWritePriority(event) !== 0) return ''
    if (event.taskRef || event.operationId || event.traceId || event.code || event.errorCode || event.details) return ''
    return `${event.scope}\0${event.cache || ''}`
  }

  function sameAggregate(origin, latest) {
    const ignored = new Set(['at', 'iso', 'seq', 'merged'])
    const keys = new Set([...Object.keys(origin), ...Object.keys(latest)])
    for (const key of keys) {
      if (!ignored.has(key) && origin[key] !== latest[key]) return false
    }
    return true
  }

  function aggregatedEvent(origin, latest, represented) {
    if (represented <= 1) return origin
    return {
      ...origin,
      at: latest.at,
      iso: latest.iso,
      seq: latest.seq,
      ...(Number.isFinite(latest.count) ? { count: latest.count } : {}),
      ...(Number.isFinite(latest.packageRevision) ? { packageRevision: latest.packageRevision } : {}),
      ...(typeof latest.cache === 'string' ? { cache: latest.cache } : {}),
      merged: represented
    }
  }

  function noteDiscard(itemOrCount) {
    const count = typeof itemOrCount === 'number' ? itemOrCount : itemOrCount.represented || 1
    totals.writeFailures += 1
    writeTiming.discarded += count
  }

  function rememberAggregate(item, latest, represented) {
    const event = aggregatedEvent(item.origin, latest, represented)
    const line = `${JSON.stringify(event)}\n`
    const bytes = Buffer.byteLength(line)
    const nextPending = pendingBytes - item.bytes + bytes
    if (nextPending > maxQueueBytes) return false
    pendingBytes = nextPending
    item.represented = represented
    item.last = latest
    item.event = event
    item.line = line
    item.bytes = bytes
    return true
  }

  function enqueueWrite(event) {
    const key = aggregateKey(event)
    const tail = pendingWrites[pendingWrites.length - 1]
    if (key && tail && tail.aggregateKey === key && tail.represented < AGGREGATE_LIMIT && sameAggregate(tail.origin, event)
      && rememberAggregate(tail, event, tail.represented + 1)) return true
    const line = `${JSON.stringify(event)}\n`
    const bytes = Buffer.byteLength(line)
    const priority = diagnosticWritePriority(event)
    while (pendingWrites.length >= maxQueueEvents || pendingBytes + bytes > maxQueueBytes) {
      let replace = -1
      if (priority && bytes <= maxQueueBytes) {
        replace = pendingWrites.findIndex(item => item.priority === 0)
        if (replace < 0 && priority === 2) replace = pendingWrites.findLastIndex(item => item.priority === 1)
      }
      if (replace < 0) {
        noteDiscard(1)
        return false
      }
      noteDiscard(pendingWrites[replace])
      pendingBytes -= pendingWrites[replace].bytes
      pendingWrites.splice(replace, 1)
    }
    const item = { event, line, bytes, priority }
    if (key) {
      item.aggregateKey = key
      item.origin = event
      item.last = event
      item.represented = 1
    }
    pendingWrites.push(item)
    pendingBytes += bytes
    scheduleDrain()
    return true
  }

  function flush() {
    return Promise.resolve(drainWrites())
  }

  function buildEvent(input, forced = false) {
    const at = now()
    const level = normalizeLevel(input.level, 'error')
    if (!forced && (!settings.enabled || LEVEL_WEIGHT[level] > LEVEL_WEIGHT[settings.level])) {
      totals.filtered += 1
      return null
    }
    const durationMs = finite(input.durationMs)
    const details = input.event === 'float-task-presented'
      ? sanitizePresentationDetails(input.details)
      : sanitizeDetails(input.details)
    const errorCode = input.errorCode || input.code
    return {
      v: 3,
      at,
      iso: new Date(at).toISOString(),
      seq: ++eventSequence,
      sessionId,
      processId,
      level,
      scope: boundedString(input.scope || 'runtime', 160),
      event: boundedString(input.event || 'event', 160),
      outcome: boundedString(input.outcome || 'observed', 160),
      ...(input.code ? { code: boundedString(input.code, 240) } : {}),
      ...(errorCode ? { errorCode: boundedString(errorCode, 240) } : {}),
      ...(durationMs ? { durationMs } : {}),
      ...(Number.isFinite(input.count) ? { count: finite(input.count) } : {}),
      ...(typeof input.cache === 'string' ? { cache: boundedString(input.cache, 160) } : {}),
      ...(typeof input.provider === 'string' ? { provider: boundedString(input.provider, 80) } : {}),
      ...(typeof input.phase === 'string' ? { phase: boundedString(input.phase, 160) } : {}),
      ...(typeof input.reason === 'string' ? { reason: boundedString(input.reason, 240) } : {}),
      ...(typeof input.evidence === 'string' ? { evidence: boundedString(input.evidence, 240) } : {}),
      ...(typeof input.taskRef === 'string' ? { taskRef: boundedString(input.taskRef, 1024) } : {}),
      ...(typeof input.operationId === 'string' ? { operationId: boundedString(input.operationId, 160) } : {}),
      ...(typeof input.traceId === 'string' ? { traceId: boundedString(input.traceId, 160) } : {}),
      ...(typeof input.source === 'string' ? { source: boundedString(input.source, 160) } : {}),
      ...(typeof input.beforePhase === 'string' ? { beforePhase: boundedString(input.beforePhase, 80) } : {}),
      ...(typeof input.afterPhase === 'string' ? { afterPhase: boundedString(input.afterPhase, 80) } : {}),
      ...(typeof input.beforeUnread === 'boolean' ? { beforeUnread: input.beforeUnread } : {}),
      ...(typeof input.afterUnread === 'boolean' ? { afterUnread: input.afterUnread } : {}),
      ...(finite(input.turnStartedAt) ? { turnStartedAt: finite(input.turnStartedAt) } : {}),
      ...(finite(input.statusEnteredAt) ? { statusEnteredAt: finite(input.statusEnteredAt) } : {}),
      ...(finite(input.terminalAt) ? { terminalAt: finite(input.terminalAt) } : {}),
      ...(finite(input.observationGeneration) ? { observationGeneration: finite(input.observationGeneration) } : {}),
      ...(finite(input.semanticRevision) ? { semanticRevision: finite(input.semanticRevision) } : {}),
      ...(finite(input.packageRevision) ? { packageRevision: finite(input.packageRevision) } : {}),
      ...(details && Object.keys(details).length ? { details } : {})
    }
  }

  function appendEvent(event) {
    if (!event) return null
    totals.events += 1
    totals[event.level] += 1
    if (event.durationMs >= 250) totals.slow += 1
    lastEventAt = event.at
    recent.push(event)
    if (recent.length > RECENT_LIMIT) recent.splice(0, recent.length - RECENT_LIMIT)
    enqueueWrite(event)
    return event
  }

  function record(input = {}) {
    if (!explicitLevel(input.level)) {
      if (settings.enabled) {
        appendEvent(buildEvent({
          level: 'error',
          scope: 'runtime-diagnostics',
          event: 'diagnostics-level-missing',
          outcome: 'rejected',
          code: 'level-required',
          details: {
            requestedScope: boundedString(input.scope || 'runtime', 160),
            requestedEvent: boundedString(input.event || 'event', 160)
          }
        }, true))
      }
      return null
    }
    return appendEvent(buildEvent(input, false))
  }

  function forceRecord(input = {}) {
    return appendEvent(buildEvent(input, true))
  }

  function configure(value) {
    const previous = settings
    const next = normalizeSettings(value)
    if (previous.enabled && !next.enabled) {
      forceRecord({
        level: 'info', scope: 'runtime-diagnostics', event: 'configuration', outcome: 'disabled',
        details: { previous, next }
      })
    }
    settings = next
    if (next.enabled && (!previous.enabled || previous.level !== next.level)) {
      forceRecord({
        level: 'info', scope: 'runtime-diagnostics', event: 'configuration', outcome: previous.enabled ? 'level-changed' : 'enabled',
        details: { previous, next }
      })
    }
    return snapshot()
  }

  function snapshot() {
    return {
      revision: DIAGNOSTICS_REVISION,
      status: !settings.enabled ? 'disabled' : totals.writeFailures ? 'degraded' : fs && directory ? 'ok' : 'unavailable',
      updatedAt: lastEventAt,
      sessionId,
      processId,
      settings: { ...settings },
      directory,
      activeFile: activePath,
      totals: { ...totals },
      storage: {
        fileCount: storage.fileCount,
        totalBytes: storage.totalBytes,
        maxFileBytes,
        maxTotalBytes,
        retentionDays: Math.round(retentionMs / (24 * 60 * 60 * 1000)),
        writeTiming: { ...writeTiming }
      },
      recent: recent.slice(-30).map((event) => ({ ...event, ...(event.details ? { details: sanitizeDetails(event.details) } : {}) }))
    }
  }

  cleanup()
  if (settings.enabled) {
    record({
      level: 'info', scope: 'runtime-diagnostics', event: 'process-start', outcome: 'started',
      details: { revision: DIAGNOSTICS_REVISION, settings, directory, startedAt }
    })
    // The freeze recorder fails open; this line is the only proof it runs.
    const freezeStatusTimer = setTimeout(() => {
      const status = freezeTrace.snapshot?.()
      record({ level: 'info', scope: 'freeze-trace', event: 'worker-status', outcome: status?.status || 'not-started', ...(status?.errorCode ? { code: status.errorCode } : {}) })
    }, 5000)
    freezeStatusTimer?.unref?.()
  }
  return { revision: DIAGNOSTICS_REVISION, record, configure, getSettings: () => ({ ...settings }), getWriteTiming: () => ({ ...writeTiming }), snapshot, cleanup, clear, ensureDirectory, flush }
}


module.exports = {
  DIAGNOSTICS_REVISION,
  DEFAULT_DIAGNOSTICS_ENABLED,
  DEFAULT_DIAGNOSTICS_LEVEL,
  DEFAULT_MAX_FILE_BYTES,
  DEFAULT_MAX_TOTAL_BYTES,
  DEFAULT_RETENTION_MS,
  DEFAULT_MAX_QUEUE_EVENTS,
  DEFAULT_MAX_QUEUE_BYTES,
  normalizeSettings,
  createRuntimeDiagnostics
}
