'use strict'

// One host, one bounded window. Only fixed metric names and numeric values
// cross the diagnostics boundary. No idle interval, file names or task ids.
const { setTimeout } = require('node:timers')
const enabled = process.env?.EYPC_RESOURCE_METER !== '0'
const counters = new Set([
  'file', 'directory', 'stat', 'watchError', 'rollout', 'rebuild', 'connected', 'replay', 'manual', 'readState',
  'mergedWake', 'mergedTarget', 'mergedSql', 'pendingPeak', 'dropped', 'expired', 'superseded',
  'connectionChange', 'connectionFailed', 'reconnect', 'verified', 'disconnected', 'uncertain',
  'recentReads', 'indexReads', 'indexError', 'indexRows', 'changed', 'targeted', 'missing',
  'archive', 'membership', 'receipt', 'pin', 'activity', 'metadata', 'newRow',
  'sqlStarts', 'sqlQueries', 'sameVersion', 'sqlRows', 'sqlBytes', 'sqlErrors', 'sqlTimeouts', 'sqlDecodeMs',
  'tailReads', 'tailBytes', 'elidedBytes', 'tailHit', 'tailErrors', 'parseCalls', 'parseMs', 'sharedLines', 'preparedTrackers',
  'tailShort', 'tailChanged', 'tailOpenError', 'tailReadError', 'tailStatError', 'tailBufferError',
  'probeStarts', 'probePaths', 'probeErrors', 'directoryShared', 'slices', 'slicePeak',
  'stateWrites', 'stateWriteMs', 'orcaReady', 'orcaMissing', 'orcaTimeout', 'orcaUnavailable'
])
const durations = new Set(['sql', 'index', 'dispatch', 'projection', 'decisions', 'probe'])
let sink, mode, timer, since, initialCpu, initialWrites, writeTiming, allowed
let totals = Object.create(null)
function cpu() {
  try { return process.cpuUsage?.() } catch {}
}
function flush() {
  const values = totals
  totals = Object.create(null)
  timer = null
  const end = cpu()
  if (initialCpu && end) values.processCpuMs = Math.round((end.user - initialCpu.user + end.system - initialCpu.system) / 1000)
  try {
    const endWrites = writeTiming?.()
    if (initialWrites && endWrites) {
      const writes = {}
      for (const key of ['physicalWrites', 'bytesWritten', 'discarded', 'merged', 'syncWrites', 'drainMs']) {
        const diff = endWrites[key] - initialWrites[key]
        if (Number.isFinite(diff) && diff >= 0) writes[key] = Math.round(diff)
      }
      values.diagnostics = writes
    }
    sink({ level: 'info', scope: 'task-recovery', event: 'resource-usage', outcome: 'sampled',
      durationMs: Math.max(0, Date.now() - since), details: values })
  } catch {}
}
function bucket() {
  if (!timer) {
    if (allowed && !allowed()) return null
    since = Date.now()
    initialCpu = cpu()
    initialWrites = writeTiming?.()
    timer = setTimeout(flush, 60_000)
    timer.unref?.()
  }
  const key = mode?.()
  const name = key === 'paused' ? 'incremental' : key === 'connected' ? 'connected'
    : ['failed', 'not-running', 'incompatible'].includes(key) ? 'degraded' : 'unknown'
  return totals[name] ||= Object.create(null)
}
function count(key, value = 1) {
  if (!enabled || !sink || !counters.has(key) || !Number.isFinite(value) || value < 0) return
  const row = bucket()
  if (!row) return
  row[key] = key === 'pendingPeak' || key === 'slicePeak' ? Math.max(row[key] || 0, value) : (row[key] || 0) + value
}
function elapsed(key, ms) {
  if (!enabled || !sink || !durations.has(key) || !Number.isFinite(ms)) return
  const row = bucket()
  if (!row) return
  // Wall-clock bucket upper bounds in ms: 8, 80, 250, 1000, 2500, +inf.
  const bins = (row.ms ||= Object.create(null))[key] ||= [0, 0, 0, 0, 0, 0]
  bins[ms <= 8 ? 0 : ms <= 80 ? 1 : ms <= 250 ? 2 : ms <= 1000 ? 3 : ms <= 2500 ? 4 : 5]++
}
function changes(row, before) {
  if (!enabled || !sink) return
  if (!before) { count('newRow'); return }
  if (row.archived !== before.archived) count('archive')
  if (row.attachedParent !== before.attachedParent || row.spawnParent !== before.spawnParent || row.spawnStatus !== before.spawnStatus) count('membership')
  if (row.readRevision !== before.readRevision || row.unread !== before.unread) count('receipt')
  if (row.pinned !== before.pinned) count('pin')
  if (row.updatedMs !== before.updatedMs || row.updatedSecond !== before.updatedSecond || row.recency !== before.recency) count('activity')
  if (row.kind !== before.kind || row.provider !== before.provider || row.project !== before.project || row.visible !== before.visible) count('metadata')
}
function createResourceUsage({ record, state, timing, settings }) {
  allowed = settings && (() => {
    const config = settings()
    return config?.enabled !== false && config?.level !== 'error'
  })
  writeTiming = timing
  sink = record
  mode = state
  function orca(result) {
    if (!result) return
    count(result.status === 'ready' ? 'orcaReady' : result.errorCode === 'orca-missing-cli'
      ? 'orcaMissing' : result.errorCode === 'orca-timeout' ? 'orcaTimeout' : 'orcaUnavailable')
  }
  return { count, elapsed, changes, orca }
}
function measureParse(parse) {
  if (!enabled) return parse
  return function (...args) {
    if (!sink) return parse(...args)
    const start = Date.now()
    try { return parse(...args) } finally {
      count('parseCalls')
      count('parseMs', Date.now() - start)
    }
  }
}
module.exports = { createResourceUsage, count, elapsed, measureParse }
