'use strict'

const crypto = require('node:crypto')
const fs = require('node:fs')
const http = require('node:http')
const os = require('node:os')
const path = require('node:path')
const { isKnownTaskPhase, isManualTaskPhase } = require('../task-phase.cjs')
const { CODEX_COMPLETION_NOTIFY_PATH, createCodexCompletionReceiver } = require('../codex/completion-notify.cjs')
const { codexDesktopAdmissionReason, codexTargetedReadReason } = require('../codex/runtime-diagnostics.cjs')

const SCHEMA = 'eypc-task-state-v1'
const HOST = '127.0.0.1'
const SNAPSHOT_PATH = '/v1/task-state'
const WATCH_PATH = `${SNAPSHOT_PATH}/watch`
const SOURCE_SNAPSHOT_PATH = '/v1/task-source/snapshot'
const SOURCE_OPEN_PATH = '/v1/task-source/open'
const SOURCE_STATUS_PATH = '/v1/task-source/open-status'
const DESCRIPTOR = 'host.json'
const REF = /^h:[a-f0-9]{16}$/
const HEARTBEAT_MS = 1_000
const MAX_WATCHERS = 8
const MAX_RECENT_ROWS = 128
const MAX_RECENT_EXPANSIONS = 12
const MAX_QUEUED_BYTES = 2 * 1024 * 1024
const RECEIPT_EVENTS = {
  'main-task-package-ack': ['main', 'delivery'],
  'main-task-presented': ['main', 'presentation'],
  'task-package-ack': ['float', 'delivery'],
  'float-badges-presented': ['float', 'badges'],
  'float-frame-presented': ['float', 'frame'],
  'float-task-presented': ['float', 'row']
}
const PIN_AUTHORITIES = new Set(['app-server', 'codexhost', 'claude-metadata', 'cursor-workspace', 'orca-tab', 'legacy-mirror'])
const PIN_SOURCES = new Set(['none', 'local', 'native'])
const ROW_GROUPS = new Set(['pinned', 'input', 'active', 'unknown', 'stopped', 'unread', 'completed'])
const FLOAT_TABS = new Set(['dynamic', 'completed', 'hidden', 'projects'])
const MEMBER_TURNS = new Set(['not-started', 'turn-running', 'turn-completed', 'turn-interrupted', 'turn-failed', 'unknown'])
const MEMBER_GOALS = new Set(['', 'unknown', 'none', 'active', 'paused', 'blocked', 'usageLimited', 'budgetLimited', 'complete'])
const MEMBER_THREADS = new Set(['unknown', 'active', 'idle', 'notLoaded', 'systemError'])
const TURN_ADMISSIONS = new Set(['admitted', 'held', 'expired', 'duplicate'])
const CONNECTION_MODES = new Set(['normal', 'disconnected'])
const SPAWN_STATES = new Set(['open', 'closed', 'absent', 'unknown'])
const MEMBER_REASONS = new Set(['child-missing', 'child-archived', 'source-changed', 'parent-missing', 'parent-archived',
  'parent-excluded', 'parent-changed', 'conflicting-parents', 'edge-missing', 'unverified', 'missing-index-row',
  'unverified-membership', 'unverified-project', 'unverified-turn'])
const INDEX_ISSUES = new Set(['none', 'incomplete', 'database-missing', 'database-changed', 'invalid-row',
  'row-limit', 'busy', 'locked', 'read-error', 'timeout', 'buffer-limit', 'query-killed', 'invalid-result', 'superseded'])
const ANONYMOUS_REF = /^h:[a-f0-9]{16}$/
const REQUEST_REF = /^[a-f0-9]{32}$/
const REQUEST_EDGES = new Set(['opened', 'resolved', 'cancelled', 'execution-started'])
const INVENTORY_OUTCOMES = new Set(['sampled', 'partial', 'complete', 'invalidated', 'first'])
const INVENTORY_SEGMENTS = new Set(['full', 'page', 'tail', 'targeted'])
const INVENTORY_COVERAGE = new Set(['complete', 'partial', 'unknown'])
const INVENTORY_DISPOSITIONS = new Set(['seeded', 'unchanged', 'changed', 'fallback', 'verified-index', 'verified-cache', 'deferred'])
const INVENTORY_STAGES = ['activity', 'archive', 'relation', 'turn']
const INVENTORY_REASON = /^[a-z][a-z0-9-]{0,63}$/
const MAX_INVENTORY_SEGMENTS = 8
const MAX_SAMPLE_MEMBERS = 32
const MAX_DURATION_MS = 3_600_000
const MAX_CAPTURED_REVISIONS = 256
const SOURCE_PAGE_SIZE = 256
const SOURCE_MAX_TASKS = 10_000
const SOURCE_MAX_OPERATIONS = 4_096
const SOURCE_SNAPSHOT_TTL_MS = 5_000
const OPERATION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const SOURCE_INPUT_FIELDS = ['operationId', 'taskRef', 'packageRevision', 'topologyRevision', 'semanticRevision']
const safeWhole = (value, max = 1_000_000) => Number.isSafeInteger(value) && value >= 0 && value <= max ? value : null
const inventorySegmentKey = (sample) => `${Object.hasOwn(sample, 'sourceGeneration') ? sample.sourceGeneration : 'legacy'}:${sample.segment}:${sample.segmentIndex}`

const taskStateDirectory = () => path.join(os.homedir(), '.eypc', 'task-state')
const isPrivate = (stat) => typeof process.getuid !== 'function'
  || stat.uid === process.getuid() && (stat.mode & 0o077) === 0
const revision = (value) => Number.isSafeInteger(value) && value >= 0 ? value : 0
const phase = (value) => isKnownTaskPhase(value) ? value : null
const freshness = (value) => value === 'fresh' ? 'fresh' : 'verifying'
const pinAuthority = (value) => PIN_AUTHORITIES.has(value) ? value : ''
const pinSourceValue = (value) => PIN_SOURCES.has(value) ? value : null
const BADGE_COUNTS = ['active', 'input', 'unread']
const badgeCounts = (value) => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const result = {}
  for (const key of BADGE_COUNTS) {
    if (!Object.hasOwn(value, key)) continue
    const count = value[key]
    if (Number.isSafeInteger(count) && count >= 0) result[key] = count
  }
  return Object.keys(result).length ? result : null
}
const memberStatus = (value) => {
  if (!value || typeof value !== 'object') return null
  return {
    phase: phase(value.phase),
    turn: MEMBER_TURNS.has(value.turn) ? value.turn : 'unknown',
    goal: MEMBER_GOALS.has(value.goal) ? value.goal : '',
    threadStatus: MEMBER_THREADS.has(value.threadStatus) ? value.threadStatus : 'unknown'
  }
}
const codexEnums = (value) => {
  const main = memberStatus(value?.main)
  if (!main) return null
  const sides = Array.isArray(value.sides) ? value.sides.map(memberStatus).filter(Boolean).slice(0, 8) : []
  return sides.length ? { main, sides } : { main }
}
const pinTotals = (tasks, pinnedKeys) => {
  const totals = { native: 0, local: 0, group: Array.isArray(pinnedKeys) ? pinnedKeys.length : 0 }
  for (const task of tasks) {
    if (task?.role === 'child') continue
    if (task?.localPin === true) totals.local += 1
    if (task?.providerPin === true) totals.native += 1
  }
  return totals
}

function readTaskStateEndpoint(directory = taskStateDirectory()) {
  let descriptor
  try {
    const parent = fs.lstatSync(directory)
    if (!parent.isDirectory() || !isPrivate(parent)) return null
    descriptor = fs.openSync(path.join(directory, DESCRIPTOR),
      fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0) | (fs.constants.O_NONBLOCK || 0))
    const stat = fs.fstatSync(descriptor)
    if (!stat.isFile() || !isPrivate(stat) || stat.size > 1024) return null
    const endpoint = JSON.parse(fs.readFileSync(descriptor, 'utf8'))
    return endpoint.schema === SCHEMA && /^[a-f0-9]{32}$/.test(endpoint.hostGeneration)
      && /^[a-f0-9]{64}$/.test(endpoint.token)
      && Number.isInteger(endpoint.port) && endpoint.port > 0 && endpoint.port <= 65535 ? endpoint : null
  } catch {
    return null
  } finally {
    if (descriptor !== undefined) fs.closeSync(descriptor)
  }
}

function projectPackage(value, taskRef, membersByRoot, activeBadgeKeys) {
  const refs = new Map()
  const tasks = value.tasks.map((task) => {
    const ref = taskRef(task.provider, task.key)
    refs.set(task.key, ref)
    const codex = codexEnums(task.codexStatus)
    const members = membersByRoot?.get(task.key)
    const memberTotal = members && safeWhole(members.totalCount) !== null && members.totalCount >= members.length
      ? members.totalCount : null
    const providerPinFreshness = task.providerPinFreshness === 'fresh' || task.providerPinFreshness === 'verifying'
      ? task.providerPinFreshness : ''
    const manualPhase = isManualTaskPhase(task.manualPhase) ? task.manualPhase : ''
    return {
      taskRef: ref,
      provider: task.provider,
      phase: phase(task.phase),
      ...(task.provider === 'codex' && task.phase === 'running' && task.pendingReply === true ? { pendingReply: true } : {}),
      ...(manualPhase ? { manualPhase } : {}),
      ...(typeof task.capabilities?.continueTask === 'boolean' ? { continueTask: task.capabilities.continueTask } : {}),
      semanticRevision: revision(task.semanticRevision),
      turnStartedAt: revision(task.turnStartedAt),
      terminalAt: revision(task.terminalAt),
      freshness: freshness(task.freshness),
      unread: task.unreadKnown ? task.unread === true : null,
      completedUnread: typeof task.completedUnread === 'boolean' ? task.completedUnread : null,
      planReady: task.planReady === true,
      hidden: task.hidden === true,
      paused: task.paused === true,
      localPin: task.localPin === true,
      providerPin: task.providerPin === true ? true : task.providerPin === false ? false : null,
      providerPinOrder: revision(task.providerPinOrder),
      providerPinAuthority: pinAuthority(task.providerPinAuthority),
      ...(providerPinFreshness ? { providerPinFreshness } : {}),
      ...(codex ? { codex } : {}),
      ...(members ? { codexMembers: members.filter(member => ANONYMOUS_REF.test(member.memberRef)).map(member => ({
        memberRef: member.memberRef,
        ...(ANONYMOUS_REF.test(member.turnRef) ? { turnRef: member.turnRef } : {}),
        root: member.root === true,
        phase: phase(member.phase),
        turn: MEMBER_TURNS.has(member.turn) ? member.turn : 'unknown',
        ...memberClocks(member),
        ...(Array.isArray(member.openRequestRefs) && member.openRequestRefs.length <= MAX_SAMPLE_MEMBERS
          && member.openRequestRefs.every(ref => REQUEST_REF.test(ref)) ? { openRequestRefs: member.openRequestRefs } : {}),
        unread: typeof member.unread === 'boolean' ? member.unread : null
      })), ...(memberTotal !== null ? { codexMemberTotal: memberTotal } : {}),
        ...(typeof members.continueDispatchAllowed === 'boolean'
          ? { continueDispatchAllowed: members.continueDispatchAllowed } : {})
      } : {})
    }
  })
  const references = (keys) => keys.map((key) => refs.get(key)).filter(Boolean)
  return {
    schema: value.schema,
    packageRevision: value.packageRevision,
    publishedAt: revision(value.publishedAt),
    enabled: value.enabled === true,
    complete: value.complete === true,
    usableProviders: value.usableProviders || [],
    freshness: freshness(value.freshness),
    providers: Object.fromEntries(Object.entries(value.providers).map(([provider, enabled]) => [
      provider, { enabled, status: value.providerHealth[provider]?.status || 'unavailable',
        ...(provider === 'orca' && /^orca-(not-running|starting|missing-cli|timeout|schema-mismatch|app-unavailable|truncated)$/.test(value.providerHealth.orca?.errorCode)
          ? { errorCode: value.providerHealth.orca.errorCode } : {}) }
    ])),
    tasks,
    views: {
      counts: { ...value.views.counts, ...pinTotals(value.tasks, value.views?.groups?.pinned) },
      ...(Array.isArray(activeBadgeKeys) ? { badgeMembers: {
        active: references(activeBadgeKeys),
        input: references(value.views.attentionKeys.input),
        // The unread shortcut falls back to parked pins when the count is
        // zero. Those pins must never become unread badge evidence.
        unread: value.views.counts.unread === 0 ? [] : references(value.views.attentionKeys.completedUnread)
      } } : {}),
      groups: Object.fromEntries(Object.entries(value.views.groups).map(([group, keys]) => [group, references(keys)])),
      cycleKeys: references(value.views.cycleKeys),
      attentionKeys: {
        input: references(value.views.attentionKeys.input),
        completedUnread: references(value.views.attentionKeys.completedUnread)
      }
    }
  }
}

function presentationReceipt(event, taskRef, observedAt, anonymize) {
  if (!Object.hasOwn(RECEIPT_EVENTS, event.event)) return null
  const [surface, kind] = RECEIPT_EVENTS[event.event]
  const details = event.details || {}
  if (surface === 'float' && event.scope !== 'float-bridge') return null
  if (kind === 'delivery' && !['received', 'applied'].includes(event.outcome)) return null
  const packageRevision = revision(event.packageRevision)
  const windowGeneration = revision(details.windowGeneration)
  if (!packageRevision || !windowGeneration) return null
  const receipt = {
    surface, kind, packageRevision, windowGeneration, observedAt,
    ...(typeof details.continueTask === 'boolean' ? { continueTask: details.continueTask } : {})
  }
  if (details.sampledAt !== undefined) {
    if (revision(details.sampledAt) && details.sampledAt <= observedAt) receipt.sampledAt = details.sampledAt
    else receipt.clockInvalid = true
  }
  if (surface === 'float' && revision(details.expansionId)) receipt.expansionId = details.expansionId
  if ((kind === 'row' || kind === 'frame') && typeof details.firstFrame === 'boolean') receipt.firstFrame = details.firstFrame
  if (surface === 'float' && ['row', 'frame', 'badges'].includes(kind)) receipt.evidence = 'dom'
  if (surface === 'float' && (kind === 'row' || kind === 'frame') && FLOAT_TABS.has(details.tab)) receipt.tab = details.tab
  if (kind === 'frame' || kind === 'badges') {
    if (!['visible', 'mismatch', 'unconfirmed', 'hidden'].includes(event.outcome)) return null
    receipt.outcome = event.outcome
    if (kind === 'badges') {
      if (!['ball', 'card', 'rail'].includes(details.layout)) return null
      receipt.layout = details.layout
      const counts = badgeCounts(details.counts)
      const expected = badgeCounts(details.expectedCounts)
      if (counts) receipt.counts = counts
      if (expected) receipt.expectedCounts = expected
      if (receipt.outcome === 'visible' && BADGE_COUNTS.some(key => !Number.isSafeInteger(counts?.[key])
        || !Number.isSafeInteger(expected?.[key]))) receipt.outcome = 'unconfirmed'
      if (receipt.outcome === 'visible' && BADGE_COUNTS.some(key => counts[key] !== expected[key])) receipt.outcome = 'mismatch'
      return receipt
    }
    if (!receipt.expansionId || receipt.firstFrame === undefined || !Array.isArray(details.rows)) return null
    if (revision(details.renderedRevision)) receipt.renderedRevision = details.renderedRevision
    const seen = new Set()
    receipt.rows = []
    for (const row of details.rows.slice(0, 40)) {
      if (typeof row?.key !== 'string' || !row.key || typeof row.provider !== 'string' || !row.provider
        || !phase(row.phase) || !revision(row.semanticRevision)
        || (receipt.tab && receipt.tab !== 'dynamic' ? row.group !== '' : !ROW_GROUPS.has(row.group))) continue
      const ref = anonymize(row.provider, row.key)
      if (!REF.test(ref) || seen.has(ref)) continue
      seen.add(ref)
      receipt.rows.push({ taskRef: ref, phase: row.phase, group: row.group, semanticRevision: row.semanticRevision })
    }
    receipt.completeRoster = details.completeRoster === true && receipt.rows.length === details.rows.length
    if (receipt.rows.length !== details.rows.length && receipt.outcome === 'visible') receipt.outcome = 'unconfirmed'
    return receipt
  }
  if (kind === 'row') {
    if (!REF.test(taskRef) || !['visible', 'mismatch'].includes(event.outcome)) return null
    const observedPin = pinSourceValue(details.pinSource)
    const expectedPin = pinSourceValue(details.expectedPinSource)
    return {
      ...receipt, taskRef, outcome: event.outcome,
      ...(typeof details.expectedContinueTask === 'boolean' ? { expectedContinueTask: details.expectedContinueTask } : {}),
      ...(typeof details.expectedPendingReply === 'boolean' ? { expectedPendingReply: details.expectedPendingReply } : {}),
      ...(typeof details.pendingReply === 'boolean' ? { pendingReply: details.pendingReply } : {}),
      phase: phase(event.phase) || phase(details.phase),
      expectedPhase: phase(details.expectedPhase),
      semanticRevision: revision(details.semanticRevision),
      ...(ROW_GROUPS.has(details.group) ? { group: details.group }
        : receipt.tab && receipt.tab !== 'dynamic' ? { group: '' } : {}),
      ...(ROW_GROUPS.has(details.expectedGroup) ? { expectedGroup: details.expectedGroup } : {}),
      ...(observedPin ? { pinSource: observedPin } : {}),
      ...(expectedPin ? { expectedPinSource: expectedPin } : {}),
      ...(typeof details.pinned === 'boolean' ? { pinned: details.pinned } : {}),
      ...(typeof details.expectedPinned === 'boolean' ? { expectedPinned: details.expectedPinned } : {})
    }
  }
  if (kind === 'delivery') receipt.outcome = event.outcome
  if (['visible', 'empty', 'hidden', 'not-in-viewport', 'not-displayed', 'background', 'expanded', 'folded', 'rows-unavailable']
    .includes(details.presentation)) receipt.presentation = details.presentation
  if (kind === 'presentation') {
    receipt.outcome = ['mismatch', 'unconfirmed'].includes(event.outcome)
      ? event.outcome : receipt.presentation || 'unconfirmed'
    receipt.activeCount = Number.isSafeInteger(details.activeCount) && details.activeCount >= 0 ? details.activeCount : null
    receipt.expectedActiveCount = revision(details.expected)
    const counts = badgeCounts(details.counts)
    const expectedCounts = badgeCounts(details.expectedCounts)
    if (counts) receipt.counts = counts
    if (expectedCounts) receipt.expectedCounts = expectedCounts
  }
  return receipt
}

function clockFields(msValue, secondValue, msKey, secondKey) {
  const ms = safeWhole(msValue, Number.MAX_SAFE_INTEGER)
  const second = safeWhole(secondValue, Math.floor(Number.MAX_SAFE_INTEGER / 1000))
  if (ms !== null && second !== null && Math.abs(ms - second * 1000) >= 1000) return null
  if (ms === null && second === null) return null
  return { ...(ms !== null ? { [msKey]: ms } : {}), ...(second !== null ? { [secondKey]: second } : {}) }
}

function secondClock(member, msKey, secondKey, precisionKey) {
  const explicit = safeWhole(member?.[secondKey], Math.floor(Number.MAX_SAFE_INTEGER / 1000))
  if (explicit !== null) return explicit
  if (member?.[precisionKey] !== 1000 && member?.precision !== 's') return null
  const ms = safeWhole(member?.[msKey], Number.MAX_SAFE_INTEGER)
  return ms === null ? null : Math.floor(ms / 1000)
}

function memberClocks(member) {
  const started = clockFields(member?.turnStartedAt,
    secondClock(member, 'turnStartedAt', 'turnStartedSecond', 'turnStartedAtPrecisionMs'), 'turnStartedAt', 'turnStartedSecond')
  const terminal = clockFields(member?.terminalAt,
    secondClock(member, 'terminalAt', 'terminalSecond', 'terminalAtPrecisionMs'), 'terminalAt', 'terminalSecond')
  return {
    turnStartedAt: member?.turnStartedAt === null ? null : started?.turnStartedAt ?? revision(member?.turnStartedAt),
    terminalAt: member?.terminalAt === null ? null : terminal?.terminalAt ?? revision(member?.terminalAt),
    ...([1, 1000].includes(member?.turnStartedAtPrecisionMs) ? { turnStartedAtPrecisionMs: member.turnStartedAtPrecisionMs } : {}),
    ...([1, 1000].includes(member?.terminalAtPrecisionMs) ? { terminalAtPrecisionMs: member.terminalAtPrecisionMs } : {}),
    ...(started?.turnStartedSecond !== undefined ? { turnStartedSecond: started.turnStartedSecond } : {}),
    ...(terminal?.terminalSecond !== undefined ? { terminalSecond: terminal.terminalSecond } : {})
  }
}

function acceptSampleMember(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const memberRef = ANONYMOUS_REF.test(value.memberRef) ? value.memberRef : ''
  const taskRef = ANONYMOUS_REF.test(value.taskRef) ? value.taskRef : ''
  if (!memberRef && !taskRef) return null
  const started = value.turnStartedAt === undefined && value.turnStartedSecond === undefined
    ? {} : clockFields(value.turnStartedAt, value.turnStartedSecond, 'turnStartedAt', 'turnStartedSecond')
  const terminal = value.terminalAt === undefined && value.terminalSecond === undefined
    ? {} : clockFields(value.terminalAt, value.terminalSecond, 'terminalAt', 'terminalSecond')
  if (!started || !terminal) return null
  const statusRequestedAt = safeWhole(value.statusRequestedAt, Number.MAX_SAFE_INTEGER)
  const statusReceivedAt = safeWhole(value.statusReceivedAt, Number.MAX_SAFE_INTEGER)
  const connectionSince = safeWhole(value.connectionSince, Number.MAX_SAFE_INTEGER)
  const observationClocks = Object.fromEntries(['nativeEventAt', 'callbackAt', 'parsedAt', 'decisionAt', 'packageRevision']
    .filter(key => safeWhole(value[key], Number.MAX_SAFE_INTEGER) > 0).map(key => [key, value[key]]))
  return {
    ...(memberRef ? { memberRef } : {}),
    ...(taskRef ? { taskRef } : {}),
    ...(ANONYMOUS_REF.test(value.turnRef) ? { turnRef: value.turnRef } : {}),
    ...(REQUEST_REF.test(value.requestRef) && REQUEST_EDGES.has(value.requestEdge)
      ? { requestRef: value.requestRef, requestEdge: value.requestEdge } : {}),
    ...(MEMBER_TURNS.has(value.turn) ? { turn: value.turn } : {}),
    ...(TURN_ADMISSIONS.has(value.admission) ? { admission: value.admission } : {}),
    ...observationClocks,
    ...(typeof value.root === 'boolean' ? { root: value.root } : {}),
    ...(statusRequestedAt > 0 && statusReceivedAt >= statusRequestedAt ? { statusRequestedAt, statusReceivedAt } : {}),
    ...(CONNECTION_MODES.has(value.connectionMode) ? {
      connectionMode: value.connectionMode,
      ...(connectionSince ? { connectionSince } : {})
    } : {}),
    ...(SPAWN_STATES.has(value.spawnStatus) ? { spawnStatus: value.spawnStatus } : {}),
    ...(MEMBER_REASONS.has(value.reason) ? { reason: value.reason } : {}),
    ...(ANONYMOUS_REF.test(value.edgeParentRef) ? { edgeParentRef: value.edgeParentRef } : {}),
    ...started, ...terminal
  }
}

function acceptInventory(event, observedAt) {
  if (!event || event.event !== 'codex-inventory-sample' || !INVENTORY_OUTCOMES.has(event.outcome)) return null
  const details = event.details && typeof event.details === 'object' && !Array.isArray(event.details) ? event.details : null
  if (!details || !INVENTORY_SEGMENTS.has(details.segment) || !INVENTORY_COVERAGE.has(details.coverage)) return null
  const readCount = safeWhole(details.readCount)
  const totalCount = safeWhole(details.totalCount)
  const segmentIndex = safeWhole(details.segmentIndex, 255)
  const segmentCount = safeWhole(details.segmentCount, 255)
  if (readCount === null || totalCount === null || totalCount < readCount
    || segmentIndex === null || segmentCount === null || segmentCount < 1 || segmentIndex >= segmentCount) return null
  if (typeof details.truncated !== 'boolean' || details.truncated !== (totalCount > readCount)) return null
  const sample = {
    observedAt, outcome: event.outcome, segment: details.segment, segmentIndex, segmentCount,
    readCount, totalCount, truncated: details.truncated, coverage: details.coverage,
    firstReadback: details.firstReadback === true || event.outcome === 'first'
  }
  const readGeneration = safeWhole(details.readGeneration)
  const sourceGeneration = safeWhole(details.sourceGeneration, Number.MAX_SAFE_INTEGER)
  const rootCount = safeWhole(details.rootCount)
  const memberCount = safeWhole(details.memberCount)
  const emittedAt = safeWhole(details.emittedAt, Number.MAX_SAFE_INTEGER)
  const queuedAt = safeWhole(details.queuedAt, Number.MAX_SAFE_INTEGER)
  const requestedAt = safeWhole(details.requestedAt, Number.MAX_SAFE_INTEGER)
  const packageRevision = safeWhole(event.packageRevision, Number.MAX_SAFE_INTEGER)
  if (readGeneration !== null) sample.readGeneration = readGeneration
  if (sourceGeneration !== null) sample.sourceGeneration = sourceGeneration
  if (rootCount !== null) sample.rootCount = rootCount
  if (memberCount !== null) sample.memberCount = memberCount
  if (emittedAt) sample.emittedAt = emittedAt
  for (const key of ['discoveredAt', 'enqueuedAt', 'receivedAt']) {
    if (revision(details[key])) sample[key] = details[key]
  }
  if (queuedAt) sample.queuedAt = queuedAt
  if (requestedAt && (!queuedAt || requestedAt >= queuedAt)) sample.requestedAt = requestedAt
  if (packageRevision) sample.packageRevision = packageRevision
  const durationMs = safeWhole(event.durationMs, MAX_DURATION_MS) ?? safeWhole(details.durationMs, MAX_DURATION_MS)
  if (durationMs !== null) sample.durationMs = durationMs
  if (INVENTORY_DISPOSITIONS.has(details.disposition)) sample.disposition = details.disposition
  if (INVENTORY_REASON.test(details.reason)) sample.reason = details.reason
  if (sample.reason === 'native-index' || (sample.segment === 'full' && segmentIndex === 2)) {
    if (INDEX_ISSUES.has(details.indexIssue)) sample.indexIssue = details.indexIssue
    for (const key of ['indexReadMs', 'indexWaitMs', 'firstRegistrations', 'confirmedAdditions',
      'rejectedAdditions', 'registrationGaps', 'emptyAdditions', 'firstOutputMs', 'lastOutputMs',
      'receivedBytes', 'chunks', 'timerLagMs', 'exitMs', 'cliMs',
      'ambiguousRoots', 'sourceProofs', 'heldEdgeCount', 'unresolvedProjectCount', 'recheckMs']) {
      const count = safeWhole(details[key], key === 'receivedBytes' ? 4 * 1024 * 1024 : undefined)
      if (count !== null) sample[key] = count
    }
    for (const key of ['registrationsMerged', 'attachmentVerified', 'attachmentRetried', 'deadlineFired', 'signaled']) {
      if (typeof details[key] === 'boolean') sample[key] = details[key]
    }
    for (const [name, keys] of [
      ['registrationIssues', ['indexMissing', 'rootMissing', 'rootTurn', 'memberMissing', 'rootChanged',
        'directChanged', 'attachmentUnverified', 'spawnUnverified', 'turnUnverified', 'turnMissing',
        'turnChanged', 'statusChanged', 'timeChanged']],
      ['warmRoots', ['candidates', 'turnReads', 'turnUsed', 'goalReads', 'failures', 'drainMs']]
    ]) {
      if (!details[name]) continue
      const values = {}
      for (const key of keys) {
        const count = safeWhole(details[name][key])
        if (count !== null) values[key] = count
      }
      if (Object.keys(values).length) sample[name] = values
    }
  }
  const dispatchReason = sample.reason === 'targeted-dispatch' && codexTargetedReadReason(details.dispatchReason)
  if (dispatchReason) sample.dispatchReason = dispatchReason
  const stage = INVENTORY_STAGES.includes(details.stage) ? details.stage
    : details.segment === 'full' ? INVENTORY_STAGES[segmentIndex] || '' : ''
  if (stage) sample.stage = stage
  if (ANONYMOUS_REF.test(details.taskRef)) sample.taskRef = details.taskRef
  if (MEMBER_TURNS.has(details.turn)) sample.turn = details.turn
  if (details.listReads) {
    const counts = Object.fromEntries(['activity', 'archive', 'index'].map(key => [key, safeWhole(details.listReads[key])]))
    if (Object.values(counts).every(value => value !== null)) sample.listReads = counts
  }
  if (Array.isArray(details.members)) {
    const members = details.members.slice(0, MAX_SAMPLE_MEMBERS).map(acceptSampleMember).filter(Boolean)
    if (members.length) sample.members = members
  }
  return sample
}

// Freeze each receipt at its actual publication, including events queued
// before the remaining providers recover.
function packageMilestones(previous, value) {
  if (!value.enabled || (previous.firstUsable && previous.firstComplete)) return previous
  const sources = value.usableProviders
  const firstUsable = previous.firstUsable || (sources?.length ? {
    packageRevision: value.packageRevision,
    providers: sources,
    taskCount: value.tasks.filter(task => sources.includes(task.provider)).length,
    observedAt: Date.now()
  } : null)
  const firstComplete = previous.firstComplete || (value.complete ? {
    packageRevision: value.packageRevision, taskCount: value.tasks.length, observedAt: Date.now()
  } : null)
  return { firstUsable, firstComplete }
}

function startCompanionTaskStateBridge({
  kernel, artifact, sessionId, taskRef, codexHome, onCodexCompletion, openCodexTarget,
  directory = taskStateDirectory(), report = () => {}
}) {
  const startedAt = Date.now()
  const hostGeneration = crypto.randomBytes(16).toString('hex')
  const token = crypto.randomBytes(32).toString('hex')
  const credential = Buffer.from(`Bearer ${token}`)
  const watchers = new Map()
  const sockets = new Set()
  const recent = new Map()
  const recentRows = new Map()
  const firstFrames = new Map()
  const windowGenerations = { main: 0, float: 0 }
  const capturedByRevision = new Map()
  const sourceSnapshots = new Map()
  const sourceOperations = new Map()
  const inventorySegments = []
  let sequence = 0
  let milestones = { firstUsable: null, firstComplete: null }
  const projectionByPackage = new WeakMap()
  let latestInventory = null
  let firstReadbackAt = 0
  let captureArmed = false
  let heartbeat = null
  let closed = false
  const receiveCompletion = typeof onCodexCompletion === 'function' && typeof codexHome === 'function'
    ? createCodexCompletionReceiver({ codexHome, onCompletion: (event, receivedAt) => !closed && onCodexCompletion(event, receivedAt) })
    : null
  let unsubscribe = () => {}
  let host = {
    sessionId,
    startedAt,
    status: 'starting',
    windowGeneration: 0,
    handshakeAt: null,
    coreVersion: artifact?.coreVersion || '',
    hostAssetId: artifact?.hostAssetId || '',
    rendererAssetId: artifact?.rendererAssetId || '',
    builtAt: artifact?.builtAt || ''
  }

  function rememberCapture(packageValue) {
    const rev = packageValue?.packageRevision
    if (!Number.isSafeInteger(rev) || rev < 0 || capturedByRevision.has(rev)) return
    capturedByRevision.set(rev, Date.now())
    if (capturedByRevision.size > MAX_CAPTURED_REVISIONS) capturedByRevision.delete(capturedByRevision.keys().next().value)
  }

  function publicInventorySample(sample) {
    const { firstReadback, ...rest } = sample
    return rest
  }

  function inventoryView() {
    if (!latestInventory && !firstReadbackAt) return null
    return {
      firstReadbackAt,
      ...(latestInventory ? { latest: publicInventorySample(latestInventory) } : {}),
      segments: inventorySegments.map(publicInventorySample)
    }
  }

  function snapshot(packageValue, runtime, first, includeReceipts = false, members, generations = { ...windowGenerations }) {
    let projected = packageValue && typeof packageValue === 'object' ? projectionByPackage.get(packageValue) : null
    if (!projected) {
      projected = projectPackage(packageValue, taskRef, members ?? kernel.getCodexDiagnosticMembers?.(packageValue),
        kernel.getActiveBadgeKeys?.(packageValue))
      if (packageValue && typeof packageValue === 'object') projectionByPackage.set(packageValue, projected)
    }
    const capturedAt = capturedByRevision.get(projected.packageRevision)
    const packaged = Number.isSafeInteger(capturedAt) && capturedAt > 0 ? { ...projected, capturedAt } : projected
    const inventory = inventoryView()
    return {
      type: 'snapshot', host: runtime, ...first, package: packaged, consumerWindowGenerations: generations,
      ...(inventory ? { inventory } : {}),
      ...(includeReceipts ? { consumerReceipts: [...recent.values(), ...recentRows.values(), ...firstFrames.values()] } : {})
    }
  }

  function sourceTaskRef(task) {
    if (typeof taskRef !== 'function' || !task || typeof task.key !== 'string') return ''
    const value = taskRef(task.provider, task.key)
    return REF.test(value) ? value : ''
  }

  function sourceSnapshotFor(workerGeneration) {
    const packageValue = kernel.getLatest()
    const providerStatus = packageValue?.providerHealth?.codex?.status
    const sourceStatus = providerStatus === 'ready' || providerStatus === 'degraded'
      ? providerStatus : 'unavailable'
    const complete = sourceStatus === 'ready' && packageValue?.complete === true
    const roots = sourceStatus === 'unavailable' ? [] : (Array.isArray(packageValue?.tasks) ? packageValue.tasks : [])
      .filter(task => task?.provider === 'codex' && task.hidden !== true && task.role !== 'child')
    if (roots.length > SOURCE_MAX_TASKS) return null
    const tasks = roots.map(task => ({
      taskRef: sourceTaskRef(task),
      phase: phase(task.phase) || 'unknown',
      unread: task.unreadKnown ? task.unread === true : null,
      semanticRevision: revision(task.semanticRevision),
      canOpen: complete && task.capabilities?.open === true
    }))
    if (tasks.some(task => !task.taskRef) || new Set(tasks.map(task => task.taskRef)).size !== tasks.length) return null
    return {
      workerGeneration,
      packageRevision: revision(packageValue?.packageRevision),
      topologyRevision: revision(packageValue?.topologyRevision),
      sourceStatus,
      complete,
      tasks,
      capturedAt: performance.now()
    }
  }

  function sourcePage(input) {
    if (!input || typeof input !== 'object' || Array.isArray(input)
      || typeof input.workerGeneration !== 'string' || !OPERATION_ID.test(input.workerGeneration)) return null
    const request = input.request
    const first = request && typeof request === 'object' && !Array.isArray(request)
      && Object.keys(request).length === 0
    let captured
    let offset = 0
    if (first) {
      const now = performance.now()
      for (const [key, snapshot] of sourceSnapshots) {
        if (now - snapshot.capturedAt >= SOURCE_SNAPSHOT_TTL_MS) sourceSnapshots.delete(key)
      }
      sourceSnapshots.delete(input.workerGeneration)
      captured = sourceSnapshotFor(input.workerGeneration)
      if (!captured) return null
      sourceSnapshots.set(input.workerGeneration, captured)
      while (sourceSnapshots.size > 64) sourceSnapshots.delete(sourceSnapshots.keys().next().value)
    } else if (request && typeof request === 'object' && !Array.isArray(request)
      && Object.keys(request).length === 4
      && request.workerGeneration === input.workerGeneration
      && Number.isSafeInteger(request.packageRevision) && request.packageRevision >= 0
      && Number.isSafeInteger(request.topologyRevision) && request.topologyRevision >= 0
      && Number.isSafeInteger(request.offset) && request.offset >= 0 && request.offset % SOURCE_PAGE_SIZE === 0) {
      captured = sourceSnapshots.get(input.workerGeneration)
      if (!captured || performance.now() - captured.capturedAt >= SOURCE_SNAPSHOT_TTL_MS
        || captured.packageRevision !== request.packageRevision
        || captured.topologyRevision !== request.topologyRevision) return null
      offset = request.offset
    } else return null
    if (offset > captured.tasks.length) return null
    const page = captured.tasks.slice(offset, offset + SOURCE_PAGE_SIZE)
    return {
      workerGeneration: captured.workerGeneration,
      bridgeGeneration: hostGeneration,
      packageRevision: captured.packageRevision,
      topologyRevision: captured.topologyRevision,
      sourceStatus: captured.sourceStatus,
      // Completeness belongs to the frozen source. A short page ends pagination.
      complete: captured.complete,
      tasks: page
    }
  }

  function sourceTargetFields(input) {
    if (!input || typeof input !== 'object' || Array.isArray(input)
      || Object.keys(input).length !== SOURCE_INPUT_FIELDS.length
      || SOURCE_INPUT_FIELDS.some(field => !Object.hasOwn(input, field))
      || typeof input.operationId !== 'string' || !OPERATION_ID.test(input.operationId)
      || typeof input.taskRef !== 'string' || !REF.test(input.taskRef)
      || ![input.packageRevision, input.topologyRevision, input.semanticRevision]
        .every(value => Number.isSafeInteger(value) && value >= 0)) return null
    return input
  }

  function sourceTaskForTarget(input, packageValue) {
    const providerStatus = packageValue?.providerHealth?.codex?.status
    if (providerStatus !== 'ready' || packageValue?.complete !== true
      || revision(packageValue.packageRevision) !== input.packageRevision
      || revision(packageValue.topologyRevision) !== input.topologyRevision) return null
    return (Array.isArray(packageValue.tasks) ? packageValue.tasks : []).find(task => (
      task?.provider === 'codex' && task.hidden !== true && task.role !== 'child'
      && sourceTaskRef(task) === input.taskRef
      && revision(task.semanticRevision) === input.semanticRevision
      && task.capabilities?.open === true
    )) || null
  }

  function sourceReceipt(entry) {
    return { outcome: entry?.outcome || 'unknown' }
  }

  async function sourceOpen(input) {
    const target = sourceTargetFields(input)
    if (!target) return { outcome: 'rejected' }
    const previous = sourceOperations.get(target.operationId)
    if (previous) {
      if (previous.taskRef !== target.taskRef || previous.packageRevision !== target.packageRevision
        || previous.topologyRevision !== target.topologyRevision || previous.semanticRevision !== target.semanticRevision) {
        return { outcome: 'rejected' }
      }
      return { outcome: previous.outcome === 'visible' ? 'dispatched' : previous.outcome }
    }
    const snapshot = kernel.getLatest()
    const task = sourceTaskForTarget(target, snapshot)
    if (!task || typeof openCodexTarget !== 'function') return { outcome: 'rejected' }
    // Never evict a current operation and accidentally dispatch it twice.
    if (sourceOperations.size >= SOURCE_MAX_OPERATIONS) {
      for (const [id, prior] of sourceOperations) {
        if (prior.packageRevision !== target.packageRevision) sourceOperations.delete(id)
      }
      if (sourceOperations.size >= SOURCE_MAX_OPERATIONS) return { outcome: 'rejected' }
    }
    const entry = { ...target, outcome: 'unknown' }
    sourceOperations.set(target.operationId, entry)
    try {
      const result = await openCodexTarget({ key: task.key }, {
        operationId: target.operationId,
        source: 'ezagent-platform-source',
        isCurrent: () => {
          if (closed) return false
          const latest = kernel.getLatest()
          return latest === snapshot || sourceTaskForTarget(target, latest)?.key === task.key
        }
      })
      if (entry.outcome === 'unknown') {
        entry.outcome = ['opened', 'dispatched'].includes(result?.outcome)
          ? 'dispatched' : ['unavailable', 'indeterminate'].includes(result?.outcome) ? 'unknown' : 'rejected'
      }
    } catch {
      // Preserve a matching observation received while the open was pending.
    }
    return { outcome: entry.outcome === 'visible' ? 'dispatched' : entry.outcome }
  }

  function sourceStatus(input) {
    const target = sourceTargetFields(input)
    if (!target) return { outcome: 'rejected' }
    const entry = sourceOperations.get(target.operationId)
    if (!entry || SOURCE_INPUT_FIELDS.some(field => entry[field] !== target[field])) return { outcome: 'rejected' }
    return sourceReceipt(entry)
  }

  function updateSourceOperation(event, ref) {
    const operationId = typeof event?.operationId === 'string' ? event.operationId : ''
    const entry = sourceOperations.get(operationId)
    if (!entry || event.provider !== 'codex' || ref !== entry.taskRef || entry.outcome === 'rejected') return
    if (event.event === 'codex-open-target-visible' && event.outcome === 'observed') entry.outcome = 'visible'
    if (event.event === 'codex-open-target-visible' && event.outcome === 'wrong-target') entry.outcome = 'rejected'
    // Native read confirmation is not proof that this target was visible.
  }

  const encode = (event, cursor) => `${JSON.stringify({ schema: SCHEMA, hostGeneration, sequence: cursor, ...event })}\n`

  function send(response, data) {
    if (response.destroyed) return
    if (response.writableLength > MAX_QUEUED_BYTES) {
      response.destroy()
      return
    }
    response.write(data)
  }

  function enqueue(buildEvent) {
    const cursor = ++sequence
    if (!watchers.size) return
    setImmediate(() => {
      if (closed) return
      let data
      for (const [response, after] of watchers) {
        if (cursor <= after) continue
        try { data ??= encode(buildEvent(), cursor) } catch (error) {
          unavailable(error)
          return
        }
        send(response, data)
      }
    })
  }

  function publish(packageValue) {
    const runtime = host
    const first = milestones
    const members = watchers.size && !(packageValue && projectionByPackage.has(packageValue))
      ? kernel.getCodexDiagnosticMembers?.(packageValue) : null
    const generations = { ...windowGenerations }
    enqueue(() => snapshot(packageValue, runtime, first, false, members, generations))
  }

  function recordReceipt(event, ref) {
    if (closed || !event || typeof event !== 'object') return
    if (sourceOperations.size && event.operationId) updateSourceOperation(event, ref)
    if (event.event === 'shortcut-local-read' && event.provider === 'orca') {
      if (!watchers.size || !REF.test(ref) || !['applied', 'stale', 'unconfirmed'].includes(event.outcome)) return
      const details = event.details || {}
      const shortcutRead = {
        provider: 'orca', taskRef: ref, outcome: event.outcome,
        packageRevision: revision(event.packageRevision), observedAt: Date.now()
      }
      for (const field of ['selectedAt', 'dispatchedAt', 'switchRequestedAt', 'switchReturnedAt', 'raiseReturnedAt', 'foregroundCheckedAt', 'settledAt']) {
        if (revision(details[field])) shortcutRead[field] = details[field]
      }
      if (['confirmed', 'unconfirmed', 'background', 'target-changed', 'stale', 'navigation-failed', 'window-unavailable',
        'identity-unavailable'].includes(details.foreground)) shortcutRead.foreground = details.foreground
      for (const field of ['operationRef', 'completionRef']) {
        if (ANONYMOUS_REF.test(details[field])) shortcutRead[field] = details[field]
      }
      for (const field of ['paneNavigated', 'raised']) {
        if (typeof details[field] === 'boolean') shortcutRead[field] = details[field]
      }
      const inventory = { ...inventoryView(), shortcutRead }
      enqueue(() => ({ type: 'inventory', inventory }))
      return
    }
    if (event.event === 'codex-task-sync') {
      const details = event.details
      const reason = codexDesktopAdmissionReason(details?.stage, details?.reason)
      if (!reason || !watchers.size || !ANONYMOUS_REF.test(event.taskRef)) return
      const streamAdmission = {
        stage: details.stage, reason, taskRef: event.taskRef, observedAt: Date.now(),
        memberRef: ANONYMOUS_REF.test(details.memberRef) ? details.memberRef : event.taskRef,
        streamRevision: revision(details.streamRevision),
        ...(revision(details.receivedAt) ? { receivedAt: details.receivedAt } : {})
      }
      const inventory = { ...inventoryView(), streamAdmission }
      enqueue(() => ({ type: 'inventory', inventory }))
      return
    }
    if (event.event === 'codex-inventory-sample') {
      const sample = acceptInventory(event, Date.now())
      if (!sample) return
      if (sample.reason === 'targeted-response') {
        // A response can still be empty or superseded. It does not replace
        // the dispatch or advance coverage for any member.
        if (watchers.size) {
          const inventory = { ...inventoryView(), latest: publicInventorySample(sample) }
          enqueue(() => ({ type: 'inventory', inventory }))
        }
        return
      }
      if (['stream-evidence', 'rollout-evidence', 'rollout-observation', 'notify-wake'].includes(sample.reason)) {
        if (!watchers.size) return
        const inventory = { ...inventoryView(), hotUpdateEvidence: publicInventorySample(sample) }
        enqueue(() => ({ type: 'inventory', inventory }))
        return
      }
      if (sample.firstReadback && !firstReadbackAt) firstReadbackAt = sample.emittedAt || sample.observedAt
      latestInventory = sample
      const key = inventorySegmentKey(sample)
      const existing = inventorySegments.find((item) => inventorySegmentKey(item) === key)
      const keepsStartup = existing?.firstReadback === true && existing.coverage === 'complete'
        && (sample.disposition === 'deferred' || sample.coverage !== 'complete')
      if (!keepsStartup) {
        const next = inventorySegments.filter((item) => inventorySegmentKey(item) !== key)
        next.push(sample)
        while (next.length > MAX_INVENTORY_SEGMENTS && next.some((item) => item.firstReadback !== true)) {
          const removable = next.findIndex((item) => item.firstReadback !== true)
          next.splice(removable, 1)
        }
        while (next.length > MAX_INVENTORY_SEGMENTS) next.shift()
        inventorySegments.splice(0, inventorySegments.length, ...next)
      }
      const inventory = inventoryView()
      if (inventory) enqueue(() => ({ type: 'inventory', inventory }))
      return
    }
    if (!Object.hasOwn(RECEIPT_EVENTS, event.event)) return
    const receipt = presentationReceipt(event, ref, Date.now(), taskRef)
    if (!receipt || receipt.packageRevision > kernel.getLatest().packageRevision) return
    const fields = ['hostAssetId', 'rendererAssetId', 'builtAt']
    if (fields.every(key => host[key] && event.details?.[key] === host[key])) {
      for (const key of fields) receipt[key] = host[key]
    }
    const { surface, kind, packageRevision, windowGeneration } = receipt
    if (windowGeneration < windowGenerations[surface]) return
    if (windowGeneration > windowGenerations[surface]) {
      windowGenerations[surface] = windowGeneration
      if (surface === 'float') firstFrames.clear()
      for (const [key, value] of recent) if (value.surface === surface) recent.delete(key)
      for (const [key, value] of recentRows) if (value.surface === surface) recentRows.delete(key)
    }
    const occluded = surface === 'float' && kind === 'delivery' && receipt.outcome === 'applied'
      && ['folded', 'background'].includes(receipt.presentation)
    // Keep the last occlusion alongside the latest normal application so a
    // snapshot can order previously reported rows after the window reopens.
    const suffix = occluded ? 'applied-occluded' : kind === 'delivery' ? receipt.outcome
      : surface === 'float' && kind === 'row' ? `${receipt.taskRef}:${receipt.expansionId || 0}:${receipt.tab || ''}:${receipt.firstFrame}`
        : receipt.taskRef || ''
    const key = `${surface}:${kind}:${suffix}`
    if (kind === 'frame' && receipt.firstFrame) {
      // A new expansion can show a *lower* revision. Keep that failure
      // independent from the most recent normal row and frame updates.
      if (firstFrames.has(receipt.expansionId)) return
      firstFrames.set(receipt.expansionId, receipt)
      if (firstFrames.size > MAX_RECENT_EXPANSIONS) firstFrames.delete(firstFrames.keys().next().value)
    } else {
      const receiptMap = kind === 'row' ? recentRows : recent
      if (kind !== 'frame' && kind !== 'row' && (receiptMap.get(key)?.packageRevision || 0) > packageRevision) return
      receiptMap.delete(key)
      receiptMap.set(key, receipt)
    }
    receipt.receiptSequence = sequence + 1
    if (recentRows.size > MAX_RECENT_ROWS) recentRows.delete(recentRows.keys().next().value)
    enqueue(() => ({ type: 'receipt', receipt }))
  }

  function acknowledgeHost(status, windowGeneration) {
    if (closed) return
    host = { ...host, status, windowGeneration, handshakeAt: Date.now() }
    publish(kernel.getLatest())
  }

  const server = http.createServer({ maxHeaderSize: 4096, headersTimeout: 3000, requestTimeout: 3000 }, (request, response) => {
    const completion = receiveCompletion && request.method === 'POST' && request.url === CODEX_COMPLETION_NOTIFY_PATH
    const state = request.method === 'GET' && [SNAPSHOT_PATH, WATCH_PATH].includes(request.url)
    const source = request.method === 'POST' && [SOURCE_SNAPSHOT_PATH, SOURCE_OPEN_PATH, SOURCE_STATUS_PATH].includes(request.url)
    if (closed || !completion && !state && !source) {
      response.writeHead(404, { Connection: 'close' }).end()
      return
    }
    const provided = Buffer.from(request.headers.authorization || '')
    if (provided.length !== credential.length || !crypto.timingSafeEqual(provided, credential)) {
      response.writeHead(403, { Connection: 'close' }).end()
      return
    }
    if (completion) {
      void receiveCompletion(request, response)
      return
    }
    if (source) {
      const chunks = []
      let size = 0
      request.on('data', chunk => {
        size += chunk.length
        if (size > 16 * 1024) request.destroy()
        else chunks.push(chunk)
      })
      request.on('end', () => {
        let input
        try { input = JSON.parse(Buffer.concat(chunks).toString('utf8')) } catch { input = null }
        void Promise.resolve().then(() => request.url === SOURCE_SNAPSHOT_PATH ? sourcePage(input)
          : request.url === SOURCE_OPEN_PATH ? sourceOpen(input) : sourceStatus(input))
          .then(result => {
            if (!result) return response.writeHead(409, { Connection: 'close' }).end()
            response.writeHead(200, { 'Cache-Control': 'no-store', 'Content-Type': 'application/json', Connection: 'close' })
            response.end(JSON.stringify(result))
          })
          .catch(() => response.writeHead(503, { Connection: 'close' }).end())
      })
      return
    }
    const watch = request.url === WATCH_PATH
    if (watch && watchers.size >= MAX_WATCHERS) {
      response.writeHead(503, { Connection: 'close' }).end()
      return
    }
    let current
    try { current = encode(snapshot(kernel.getLatest(), host, milestones, true), sequence) } catch (error) {
      unavailable(error)
      return
    }
    response.on('error', () => response.destroy())
    response.writeHead(200, {
      'Cache-Control': 'no-store',
      'Content-Type': watch ? 'application/x-ndjson' : 'application/json',
      Connection: 'close'
    })
    if (!watch) {
      response.end(current)
      return
    }
    watchers.set(response, sequence)
    response.once('close', () => {
      watchers.delete(response)
      if (!watchers.size) {
        clearInterval(heartbeat)
        heartbeat = null
      }
    })
    send(response, current)
    if (!heartbeat) {
      heartbeat = setInterval(() => {
        const data = encode({ type: 'heartbeat' }, sequence)
        for (const watcher of watchers.keys()) send(watcher, data)
      }, HEARTBEAT_MS)
    }
  })
  server.on('connection', (socket) => {
    sockets.add(socket)
    socket.unref()
    socket.once('close', () => sockets.delete(socket))
  })

  function close() {
    if (closed) return
    closed = true
    unsubscribe()
    clearInterval(heartbeat)
    server.close()
    for (const socket of sockets) socket.destroy()
    sourceSnapshots.clear()
    sourceOperations.clear()
  }

  function unavailable(error) {
    close()
    report('unavailable', error?.code || 'endpoint-unavailable')
  }

  server.on('error', unavailable)
  unsubscribe = kernel.onPackage((packageValue) => {
    if (captureArmed) rememberCapture(packageValue)
    milestones = packageMilestones(milestones, packageValue)
    publish(packageValue)
  })
  captureArmed = true
  server.listen(0, HOST, () => {
    if (closed) return
    const temporary = path.join(directory, `${hostGeneration}.tmp`)
    try {
      fs.mkdirSync(directory, { recursive: true, mode: 0o700 })
      const parent = fs.lstatSync(directory)
      if (!parent.isDirectory() || !isPrivate(parent)) throw new Error('invalid endpoint directory')
      fs.writeFileSync(temporary, JSON.stringify({ schema: SCHEMA, hostGeneration, port: server.address().port, token }), { mode: 0o600, flag: 'wx' })
      try { fs.renameSync(temporary, path.join(directory, DESCRIPTOR)) } finally {
        if (fs.existsSync(temporary)) fs.unlinkSync(temporary)
      }
      report('listening', '')
    } catch (error) {
      unavailable(error)
    }
  })
  server.unref()
  return { close, acknowledgeHost, recordReceipt, isWatching: () => !closed && watchers.size > 0 }
}

module.exports = {
  SCHEMA, HOST, SNAPSHOT_PATH, WATCH_PATH, SOURCE_SNAPSHOT_PATH, SOURCE_OPEN_PATH, SOURCE_STATUS_PATH,
  readTaskStateEndpoint, startCompanionTaskStateBridge, packageMilestones
}
