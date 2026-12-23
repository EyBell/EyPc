import http from 'node:http'
import { once } from 'node:events'
import { readFileSync, statSync } from 'node:fs'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import bridge from '../preload/companion/task-state-bridge.cjs'
import { EYPC_CORE_VERSION } from './eypc-core-version.mjs'
import { createCaptureParts, readCaptureParts } from './eypc-state-capture-parts.mjs'
import { checkExperience, pendingExperience, readExperience } from './eypc-visible-latency.mjs'

const require = createRequire(import.meta.url)
const { SCHEMA, HOST, SNAPSHOT_PATH, WATCH_PATH, readTaskStateEndpoint } = bridge
const MAX_FRAME_LENGTH = 16 * 1024 * 1024
const HOST_TIMEOUT_MS = 5_000
const MAX_MANIFEST_BYTES = 1024 * 1024
const MAX_REPLAY_BYTES = 64 * 1024 * 1024
const MAX_TRANSITIONS = 256
const MAX_ROSTER_ROOTS = 10_000
const MAX_REPLAY_EVENTS = 5_000
const REF = /^h:[a-f0-9]{16}$/
const REQUEST_REF = /^[a-f0-9]{32}$/
const REQUEST_EDGES = new Set(['opened', 'resolved', 'cancelled', 'execution-started'])
const HOST_GENERATION = /^[a-f0-9]{32}$/
const TRANSITION_ID = /^[A-Za-z0-9:_-]{1,64}$/
const MEMBER = /^(?:main|side|side:[0-7])$/
const PHASES = new Set(['running', 'waiting-input', 'waiting-approval', 'completed', 'stopped', 'unknown'])
const WAITING_PHASES = new Set(['waiting-input', 'waiting-approval'])
const TURNS = new Set(['not-started', 'turn-running', 'turn-completed', 'turn-interrupted', 'turn-failed', 'unknown'])
const GROUPS = new Set(['pinned', 'input', 'active', 'unknown', 'stopped', 'unread', 'completed'])
const PROVIDERS = new Set(['codex', 'claude', 'cursor', 'orca'])
const PINS = new Set(['none', 'local', 'native'])
const BADGES = ['active', 'input', 'unread']
const NON_VISIBLE = new Set(['hidden', 'folded', 'background', 'not-displayed', 'not-in-viewport', 'rows-unavailable', 'empty', 'expanded', 'unconfirmed'])
const ERROR_TURNS = new Set(['turn-failed'])
const SEGMENT_ID = /^[a-z0-9-]{1,32}$/
const SLO_MIN_SAMPLES = 20
const CONNECTION_MODES = new Set(['normal', 'disconnected'])
const HOT_UPDATE_LIMITS_MS = { normal: 2_000, disconnected: 5_000 }
const TARGETED_DISPATCH_LIMIT_MS = 1_000
const SAMPLE_SEGMENTS = new Set(['full', 'page', 'tail', 'targeted'])
const PENDING_REASONS = new Set(['endpoint-unavailable', 'host-timeout', 'host-disconnected', 'host-unavailable', 'endpoint-mismatch', 'invalid-response', 'watch-behind', 'host-changed', 'window-changed', 'host-build-unverified', 'host-build-mismatch', 'capture-parts-gap', 'capture-parts-limit', 'capture-parts-range', 'capture-window-unverified'])
const args = process.argv.slice(2)
const watch = args.includes('--watch')
const summary = args.includes('--summary')
const checkVersion = args.includes('--check-version')
const checkTransitions = args.includes('--check-transitions')
const experienceCapture = args.includes('--experience-capture')
const directory = args.find((arg) => arg.startsWith('--dir='))?.slice('--dir='.length)
const expectFile = args.find((arg) => arg.startsWith('--expect='))?.slice('--expect='.length)
const replayFile = args.find((arg) => arg.startsWith('--replay='))?.slice('--replay='.length)
const capturePartsDir = args.find((arg) => arg.startsWith('--capture-parts='))?.slice('--capture-parts='.length)
const partsArg = args.find((arg) => arg.startsWith('--parts='))?.slice('--parts='.length)
const taskRefsArg = args.find((arg) => arg.startsWith('--task-refs='))
const taskRefs = taskRefsArg ? new Set(taskRefsArg.slice('--task-refs='.length).split(',')) : null
const knownArg = (arg) => arg === '--watch' || arg === '--summary' || arg === '--check-version' || arg === '--check-transitions'
  || arg === '--experience-capture'
  || /^--dir=.+$/.test(arg) || /^--expect=.+$/.test(arg) || /^--replay=.+$/.test(arg)
  || /^--capture-parts=.+$/.test(arg) || /^--parts=.+$/.test(arg) || arg.startsWith('--task-refs=')

function projectWatchSnapshot(event) {
  if (!taskRefs || event.type !== 'snapshot' || !Array.isArray(event.package?.tasks)) return event
  const { badgeMembers, ...views } = event.package.views || {}
  return { ...event, taskScope: [...taskRefs],
    package: { ...event.package, views, tasks: event.package.tasks.filter(task => taskRefs.has(task.taskRef)) } }
}

function summarize(event) {
  if (event.type !== 'snapshot') return event
  const { tasks, views, ...snapshot } = event.package
  const providers = Object.fromEntries(Object.keys(snapshot.providers).map((provider) => [provider, {
    roots: 0, nativePins: 0, localPins: 0, verifyingPins: 0
  }]))
  const { active, input, unread, native, local, group } = views.counts
  const pinEvidenceAvailable = [native, local, group].every(Number.isSafeInteger)
  for (const task of tasks) {
    const counts = providers[task.provider]
    if (!counts) continue
    counts.roots += 1
    if (task.providerPin === true) counts.nativePins += 1
    if (task.localPin === true) counts.localPins += 1
    if (task.providerPinFreshness === 'verifying') counts.verifyingPins += 1
  }
  return {
    ...event,
    package: {
      ...snapshot,
      rootCount: tasks.length,
      badgeCounts: { active, input, unread },
      groupCounts: Object.fromEntries(Object.entries(views.groups).map(([group, keys]) => [group, keys.length])),
      cycleCount: views.cycleKeys.length,
      pinCounts: pinEvidenceAvailable ? { native, local, group } : null,
      pinEvidenceByProvider: pinEvidenceAvailable ? providers : null
    },
    ...(Array.isArray(event.consumerReceipts) ? {
      consumerReceipts: event.consumerReceipts.filter((receipt) => receipt.packageRevision === snapshot.packageRevision)
    } : {})
  }
}

async function write(value) {
  if (!process.stdout.write(`${JSON.stringify(value)}\n`)) await once(process.stdout, 'drain')
}

function connect(endpoint, streaming) {
  return new Promise((resolveResponse, reject) => {
    const request = http.get({
      hostname: HOST,
      port: endpoint.port,
      path: streaming ? WATCH_PATH : SNAPSHOT_PATH,
      headers: { Authorization: `Bearer ${endpoint.token}` },
      agent: false,
      timeout: HOST_TIMEOUT_MS
    }, resolveResponse)
    request.on('error', reject)
    request.on('timeout', () => request.destroy(new Error('host-timeout')))
  })
}

async function observe(endpoint, readEndpoint, accept, streaming) {
  const response = await connect(endpoint, streaming)
  let sequence = -1
  let buffer = ''
  let idleTimer
  let probing = false
  let stopReason = ''

  function scheduleIdleProbe() {
    if (!streaming || probing) return
    clearTimeout(idleTimer)
    idleTimer = setTimeout(probeIdleStream, HOST_TIMEOUT_MS)
  }

  async function probeIdleStream() {
    if (sequence < 0) {
      stopReason = 'host-timeout'
      response.destroy()
      return
    }
    probing = true
    let snapshotSequence = -1
    let reason
    try {
      reason = await observe(endpoint, readEndpoint, (event) => { snapshotSequence = event.sequence }, false)
    } catch (error) {
      reason = error.message === 'host-timeout' ? 'host-timeout' : 'host-disconnected'
    }
    probing = false
    if (response.destroyed) return
    if (reason || snapshotSequence > sequence) {
      stopReason = reason || 'watch-behind'
      response.destroy()
      return
    }
    scheduleIdleProbe()
  }

  try {
    if (response.statusCode !== 200) return response.statusCode === 403 ? 'endpoint-mismatch' : 'host-unavailable'
    if (streaming) {
      response.setTimeout(0)
      scheduleIdleProbe()
    } else {
      response.setTimeout(HOST_TIMEOUT_MS, () => response.destroy(new Error('host-timeout')))
    }
    response.setEncoding('utf8')
    for await (const chunk of response) {
      scheduleIdleProbe()
      buffer += chunk
      let newline
      while ((newline = buffer.indexOf('\n')) >= 0) {
        if (newline > MAX_FRAME_LENGTH) return 'invalid-response'
        const event = JSON.parse(buffer.slice(0, newline))
        buffer = buffer.slice(newline + 1)
        if (event.schema !== SCHEMA || event.hostGeneration !== endpoint.hostGeneration) return 'endpoint-mismatch'
        if (readEndpoint()?.hostGeneration !== endpoint.hostGeneration) return 'host-changed'
        if (event.type === 'heartbeat') continue
        if (!Number.isSafeInteger(event.sequence) || event.sequence <= sequence
          || (sequence < 0 ? event.type !== 'snapshot' : !['snapshot', 'receipt', 'inventory'].includes(event.type))) return 'invalid-response'
        sequence = event.sequence
        await accept(event)
        if (event.type === 'inventory') continue
        if (!streaming) return ''
      }
      if (buffer.length > MAX_FRAME_LENGTH) return 'invalid-response'
    }
    return stopReason || 'host-disconnected'
  } catch (error) {
    if (error.code === 'EYPC_CAPTURE_WRITE') throw error
    if (stopReason) return stopReason
    if (error.message === 'host-timeout') return error.message
    return error instanceof SyntaxError ? 'invalid-response' : 'host-disconnected'
  } finally {
    clearTimeout(idleTimer)
    response.destroy()
  }
}

async function readSnapshot(readEndpoint) {
  const endpoint = readEndpoint()
  if (!endpoint) return { reason: 'endpoint-unavailable' }
  let event
  let reason
  try {
    reason = await observe(endpoint, readEndpoint, (snapshot) => { event = snapshot }, false)
  } catch (error) {
    reason = error.message === 'host-timeout' ? 'host-timeout' : 'host-disconnected'
  }
  return { event, reason }
}

function versionIdentity(value) {
  const { coreVersion, hostAssetId, rendererAssetId, builtAt } = value ?? {}
  if (![coreVersion, hostAssetId, rendererAssetId, builtAt].every((field) => typeof field === 'string' && field.trim())
    || !Number.isFinite(Date.parse(builtAt))) return null
  return { coreVersion, hostAssetId, rendererAssetId, builtAt }
}

function readVersionIdentity(read) {
  try { return versionIdentity(read()) } catch { return null }
}

function compareVersions(left, right) {
  if (!left || !right) return 'unverified'
  if (left.coreVersion !== right.coreVersion || left.hostAssetId !== right.hostAssetId
    || left.rendererAssetId !== right.rendererAssetId) return 'mismatch'
  return left.builtAt === right.builtAt ? 'match' : 'same-content'
}

function loadedVersionIdentity(host) {
  return host?.status === 'host-loaded' && Number.isSafeInteger(host.handshakeAt) && host.handshakeAt > 0
    ? versionIdentity(host) : null
}

async function checkLoadedVersion(readEndpoint) {
  const { event, reason } = await readSnapshot(readEndpoint)
  const { handshakeAt, windowGeneration } = event?.host ?? {}
  const loaded = loadedVersionIdentity(event?.host)
  const artifact = readVersionIdentity(() => require('../build/runtime-identity.cjs'))
  const lastSuccessfulBuild = readVersionIdentity(() => {
    const state = JSON.parse(readFileSync(new URL('../.codex/build-hook/state.json', import.meta.url), 'utf8'))
    return state.version === 1 ? state.success?.identity : null
  })
  const comparison = compareVersions(loaded, artifact)
  return {
    schema: 'eypc-core-version-check-v1',
    status: loaded && artifact && artifact.coreVersion !== EYPC_CORE_VERSION ? 'mismatch' : comparison,
    sourceCoreVersion: EYPC_CORE_VERSION,
    host: event ? {
      status: loaded ? 'host-loaded' : 'unconfirmed',
      hostGeneration: event.hostGeneration,
      windowGeneration: windowGeneration ?? null,
      handshakeAt: handshakeAt ?? null,
      identity: loaded
    } : { status: 'unavailable', reason },
    artifact,
    lastSuccessfulBuild,
    artifactVsLastSuccessfulBuild: compareVersions(artifact, lastSuccessfulBuild)
  }
}

function usageError(message) {
  process.stderr.write(`${message}\n`)
  process.exitCode = 2
}

function boundedJson(file, maxBytes) {
  const bytes = readFileSync(resolve(file))
  if (bytes.length > maxBytes) throw new Error('too-large')
  return JSON.parse(bytes.toString('utf8'))
}

function assertKeys(value, allowed) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('shape')
  for (const key of Object.keys(value)) if (!allowed.has(key)) throw new Error('key')
}

function safeCount(value) {
  return Number.isSafeInteger(value) && value >= 0
}

function readSegments(segments) {
  if (!Array.isArray(segments) || !segments.length || segments.length > 16) throw new Error('manifest')
  const seen = new Set()
  for (const segment of segments) {
    assertKeys(segment, new Set(['id', 'startAt', 'endAt']))
    if (!SEGMENT_ID.test(segment.id) || seen.has(segment.id) || !safeCount(segment.startAt) || !safeCount(segment.endAt)
      || segment.endAt < segment.startAt) throw new Error('manifest')
    seen.add(segment.id)
  }
  return seen
}

function readForbidden(forbidden) {
  if (!Array.isArray(forbidden) || !forbidden.length || forbidden.length > 8) throw new Error('manifest')
  const seen = new Set()
  for (const status of forbidden) {
    if (typeof status !== 'string' || seen.has(status) || (!PHASES.has(status) && !TURNS.has(status))) throw new Error('manifest')
    seen.add(status)
  }
}

function readManifest(file) {
  const manifest = boundedJson(file, MAX_MANIFEST_BYTES)
  assertKeys(manifest, new Set(['schema', 'hostGeneration', 'hostIdentity', 'deadlineMs', 'sloP95Ms', 'hotUpdate', 'segments', 'transitions', 'presentation', 'roster', 'nativeHistory']))
  if (manifest.schema !== 'eypc-task-transition-manifest-v1' || !HOST_GENERATION.test(manifest.hostGeneration)
    || !safeCount(manifest.deadlineMs)) throw new Error('manifest')
  if (manifest.hostIdentity !== undefined) {
    assertKeys(manifest.hostIdentity, new Set(['coreVersion', 'hostAssetId', 'rendererAssetId', 'builtAt']))
    if (!versionIdentity(manifest.hostIdentity)) throw new Error('manifest')
  }
  if (manifest.sloP95Ms !== undefined && (!safeCount(manifest.sloP95Ms) || manifest.sloP95Ms < 1)) throw new Error('manifest')
  if (manifest.hotUpdate !== undefined && typeof manifest.hotUpdate !== 'boolean') throw new Error('manifest')
  const segmentIds = manifest.segments === undefined ? new Set() : readSegments(manifest.segments)
  if (!Array.isArray(manifest.transitions) || manifest.transitions.length > MAX_TRANSITIONS) throw new Error('manifest')
  const seen = new Set()
  for (const transition of manifest.transitions) {
    assertKeys(transition, new Set(['id', 'taskRef', 'member', 'memberRef', 'memberPhase', 'turnRef', 'phase', 'turn',
      'turnStartedAt', 'terminalAt', 'semanticRevision', 'expectAt', 'expectAtPrecisionMs', 'hostReceivedAt', 'admittedAt', 'deadlineMs',
      'unread', 'memberUnread', 'planReady', 'continueTask', 'continueDispatchAllowed', 'forbidden', 'precisionMs', 'segment',
      'connectionMode', 'nativeEventRef', 'statusRequestedAt', 'statusReceivedAt', 'queuedAt', 'requestedAt',
      'requestRef', 'requestEdge', 'requestClosedAt', 'experience']))
    if (!TRANSITION_ID.test(transition.id) || seen.has(transition.id) || !REF.test(transition.taskRef)
      || !PHASES.has(transition.phase) || !safeCount(transition.expectAt)) throw new Error('manifest')
    if (transition.expectAtPrecisionMs !== undefined && (![1, 1000].includes(transition.expectAtPrecisionMs)
      || transition.expectAtPrecisionMs === 1000 && transition.expectAt % 1000 !== 0)) throw new Error('manifest')
    if (transition.member !== undefined && !MEMBER.test(transition.member)) throw new Error('manifest')
    for (const field of ['memberRef', 'turnRef', 'nativeEventRef']) {
      if (transition[field] !== undefined && !REF.test(transition[field])) throw new Error('manifest')
    }
    if (transition.requestRef !== undefined && (!REQUEST_REF.test(transition.requestRef)
      || !transition.memberRef || !transition.turnRef)) throw new Error('manifest')
    if (transition.requestEdge !== undefined && (!transition.requestRef || !REQUEST_EDGES.has(transition.requestEdge))) throw new Error('manifest')
    if (transition.requestClosedAt !== undefined && (!transition.requestRef || requestEdge(transition) !== 'opened'
      || !safeCount(transition.requestClosedAt) || transition.requestClosedAt <= transition.expectAt)) throw new Error('manifest')
    if (transition.member === 'side' && !transition.memberRef && !transition.turnRef && !(transition.turnStartedAt > 0)) {
      throw new Error('manifest')
    }
    if (transition.memberPhase !== undefined && !PHASES.has(transition.memberPhase)) throw new Error('manifest')
    if (transition.turn !== undefined && !TURNS.has(transition.turn)) throw new Error('manifest')
    for (const key of ['turnStartedAt', 'terminalAt', 'semanticRevision', 'hostReceivedAt', 'admittedAt', 'deadlineMs']) {
      if (transition[key] !== undefined && !safeCount(transition[key])) throw new Error('manifest')
    }
    for (const key of ['unread', 'memberUnread', 'planReady', 'continueTask', 'continueDispatchAllowed']) {
      if (transition[key] !== undefined && typeof transition[key] !== 'boolean') throw new Error('manifest')
    }
    if (transition.forbidden !== undefined) readForbidden(transition.forbidden)
    if (transition.precisionMs !== undefined && (!safeCount(transition.precisionMs) || transition.precisionMs > 60_000)) throw new Error('manifest')
    if (transition.segment !== undefined && !segmentIds.has(transition.segment)) throw new Error('manifest')
    if (transition.connectionMode !== undefined && !CONNECTION_MODES.has(transition.connectionMode)) throw new Error('manifest')
    for (const key of ['statusRequestedAt', 'statusReceivedAt', 'queuedAt', 'requestedAt']) {
      if (transition[key] !== undefined && (!Number.isSafeInteger(transition[key]) || transition[key] <= 0)) throw new Error('manifest')
    }
    if (transition.statusReceivedAt !== undefined && transition.statusRequestedAt !== undefined
      && transition.statusReceivedAt < transition.statusRequestedAt) throw new Error('manifest')
    if (transition.requestedAt !== undefined && transition.queuedAt !== undefined
      && transition.requestedAt < transition.queuedAt) throw new Error('manifest')
    if (transition.experience !== undefined) readExperience(transition, { REF, GROUPS, PHASES, assertKeys, safeCount })
    seen.add(transition.id)
  }
  if (manifest.presentation !== undefined) readPresentation(manifest.presentation)
  if (manifest.roster !== undefined) readRoster(manifest.roster)
  // Independent observations bound a state even when the corresponding
  // transition is not itself being scored in this replay. Never derive these
  // bounds from the EyPc package being checked.
  if (manifest.nativeHistory !== undefined) {
    if (!Array.isArray(manifest.nativeHistory) || manifest.nativeHistory.length > MAX_TRANSITIONS) throw new Error('manifest')
    const refs = new Set()
    for (const entry of manifest.nativeHistory) {
      assertKeys(entry, new Set(['evidenceRef', 'source', 'taskRef', 'memberRef', 'turnRef', 'phase',
        'memberPhase', 'turn', 'expectAt', 'expectAtPrecisionMs', 'throughAt', 'requestRef', 'requestEdge',
        'unread', 'memberUnread', 'planReady', 'continueTask', 'continueDispatchAllowed']))
      if (!REF.test(entry.evidenceRef) || refs.has(entry.evidenceRef)
        || !['native-event', 'manual', 'recording'].includes(entry.source)
        || !REF.test(entry.taskRef) || !REF.test(entry.memberRef) || !REF.test(entry.turnRef)
        || !PHASES.has(entry.phase) || entry.memberPhase !== undefined && !PHASES.has(entry.memberPhase)
        || entry.turn !== undefined && !TURNS.has(entry.turn)
        || !positiveClock(entry.expectAt) || ![1, 1000].includes(entry.expectAtPrecisionMs)
        || entry.expectAtPrecisionMs === 1000 && entry.expectAt % 1000 !== 0
        || entry.throughAt !== undefined && (!positiveClock(entry.throughAt)
          || entry.throughAt < entry.expectAt + entry.expectAtPrecisionMs - 1)
        || entry.requestRef !== undefined && !REQUEST_REF.test(entry.requestRef)
        || entry.requestEdge !== undefined && (!entry.requestRef || !REQUEST_EDGES.has(entry.requestEdge))) throw new Error('manifest')
      for (const key of ['unread', 'memberUnread', 'planReady', 'continueTask', 'continueDispatchAllowed']) {
        if (entry[key] !== undefined && typeof entry[key] !== 'boolean') throw new Error('manifest')
      }
      refs.add(entry.evidenceRef)
    }
  }
  if (!manifest.transitions.length && !manifest.presentation && !manifest.roster) throw new Error('manifest')
  return manifest
}

function validSet(values, allowed, minimum, maximum) {
  return Array.isArray(values) && values.length >= minimum && values.length <= maximum
    && new Set(values).size === values.length && values.every(allowed)
}

function readRoster(roster) {
  assertKeys(roster, new Set(['packageRevision', 'providers', 'groups', 'roots', 'activeBadgeRefs']))
  if (!safeCount(roster.packageRevision) || roster.packageRevision < 1
    || !validSet(roster.providers, provider => PROVIDERS.has(provider), 1, PROVIDERS.size)
    || !validSet(roster.groups, group => GROUPS.has(group), 1, GROUPS.size)
    || !Array.isArray(roster.roots) || roster.roots.length > MAX_ROSTER_ROOTS) throw new Error('manifest')
  const roots = new Set()
  const members = new Set()
  for (const row of roster.roots) {
    assertKeys(row, new Set(['taskRef', 'provider', 'groups', 'memberRefs']))
    if (!REF.test(row.taskRef) || roots.has(row.taskRef) || !roster.providers.includes(row.provider)
      || !validSet(row.groups, group => roster.groups.includes(group), 1, roster.groups.length)) throw new Error('manifest')
    roots.add(row.taskRef)
    if (row.memberRefs === undefined) continue
    if (row.provider !== 'codex' || !validSet(row.memberRefs, ref => REF.test(ref) && !members.has(ref), 1, 32)) throw new Error('manifest')
    for (const ref of row.memberRefs) members.add(ref)
  }
  if (roster.activeBadgeRefs !== undefined && !validSet(roster.activeBadgeRefs, ref => roots.has(ref), 0, roots.size)) throw new Error('manifest')
}

function readPresentation(presentation) {
  assertKeys(presentation, new Set(['packageRevision', 'main', 'float']))
  if (!safeCount(presentation.packageRevision) || presentation.packageRevision < 1) throw new Error('manifest')
  if (!presentation.main && !presentation.float) throw new Error('manifest')
  if (presentation.main) {
    assertKeys(presentation.main, new Set(['windowGeneration', 'counts', 'continueTask']))
    if (!safeCount(presentation.main.windowGeneration) || presentation.main.windowGeneration < 1) throw new Error('manifest')
    assertKeys(presentation.main.counts, new Set(BADGES))
    if (BADGES.some((key) => !safeCount(presentation.main.counts[key]))) throw new Error('manifest')
    if (presentation.main.continueTask !== undefined && typeof presentation.main.continueTask !== 'boolean') throw new Error('manifest')
  }
  if (presentation.float) {
    assertKeys(presentation.float, new Set(['windowGeneration', 'rows']))
    if (!safeCount(presentation.float.windowGeneration) || presentation.float.windowGeneration < 1
      || !Array.isArray(presentation.float.rows) || !presentation.float.rows.length || presentation.float.rows.length > 128) throw new Error('manifest')
    for (const row of presentation.float.rows) {
      assertKeys(row, new Set(['taskRef', 'group', 'phase', 'pinSource', 'pinned', 'continueTask', 'turnRef']))
      if (!REF.test(row.taskRef) || !GROUPS.has(row.group) || !PHASES.has(row.phase) || !PINS.has(row.pinSource)) throw new Error('manifest')
      if (row.pinned !== undefined && typeof row.pinned !== 'boolean') throw new Error('manifest')
      if (row.continueTask !== undefined && typeof row.continueTask !== 'boolean') throw new Error('manifest')
      if (row.turnRef !== undefined && !REF.test(row.turnRef)) throw new Error('manifest')
    }
  }
}

function readReplay(file) {
  const text = boundedJsonText(file)
  const events = []
  let unavailable = null
  let disconnectAfter = null
  for (const line of text.split('\n')) {
    if (!line.trim()) continue
    if (events.length >= MAX_REPLAY_EVENTS) throw new Error('replay')
    const event = JSON.parse(line)
    if (!event || typeof event !== 'object' || event.schema !== SCHEMA || !HOST_GENERATION.test(event.hostGeneration)
      || !safeCount(event.sequence) || !['snapshot', 'receipt', 'heartbeat', 'inventory', 'unavailable'].includes(event.type)) throw new Error('replay')
    if (event.type === 'inventory' && (!event.inventory || typeof event.inventory !== 'object' || Array.isArray(event.inventory))) throw new Error('replay')
    if (event.type === 'heartbeat') continue
    if (event.type === 'unavailable') {
      unavailable = PENDING_REASONS.has(event.reason) ? event.reason : 'host-unavailable'
      if (event.reason === 'host-disconnected' && disconnectAfter === null) disconnectAfter = event.sequence
      continue
    }
    events.push(event)
  }
  return { events, unavailable, disconnectAfter }
}

function boundedJsonText(file) {
  const bytes = readFileSync(resolve(file))
  if (bytes.length > MAX_REPLAY_BYTES) throw new Error('too-large')
  return bytes.toString('utf8')
}

function percentile(samples, rank = 0.95) {
  if (!samples.length) return null
  const sorted = [...samples].sort((left, right) => left - right)
  return sorted[Math.ceil(sorted.length * rank) - 1]
}

function elapsedMs(from, to) {
  return safeCount(from) && safeCount(to) && to >= from ? to - from : null
}

function outOfOrder(...values) {
  const clocks = values.map(positiveClock).filter(value => value !== null)
  return clocks.some((value, index) => index > 0 && value < clocks[index - 1])
}

function requestEdge(expected) {
  return expected.requestEdge || 'opened'
}

function requestPresence(task, expected) {
  if (!Array.isArray(task?.codexMembers)) return null
  const members = identifiedMembers(task, expected)
  if (members.length !== 1 || !validSet(members[0].openRequestRefs, ref => REQUEST_REF.test(ref), 0, 32)) return null
  return members[0].openRequestRefs.includes(expected.requestRef)
}

function publishClock(pkg) {
  if (!pkg || typeof pkg !== 'object') return null
  if (safeCount(pkg.capturedAt) && pkg.capturedAt > 0) return pkg.capturedAt
  return safeCount(pkg.publishedAt) ? pkg.publishedAt : null
}

function publishedClock(pkg) {
  if (!pkg || typeof pkg !== 'object') return null
  if (safeCount(pkg.publishedAt) && pkg.publishedAt > 0) return pkg.publishedAt
  return safeCount(pkg.capturedAt) && pkg.capturedAt > 0 ? pkg.capturedAt : null
}

function hotPublishedAt(pkg) {
  return pkg && safeCount(pkg.publishedAt) && pkg.publishedAt > 0 ? pkg.publishedAt : null
}

function targetSignature(task, expected) {
  if (!task || task.taskRef !== expected.taskRef) return 'absent'
  const member = Array.isArray(task.codexMembers)
    ? task.codexMembers.find((candidate) => (!expected.memberRef || candidate.memberRef === expected.memberRef)
      && (!expected.turnRef || candidate.turnRef === expected.turnRef))
    : null
  const projected = memberProjection(task, expected.member || 'main')
  return JSON.stringify([
    task.phase ?? null, task.unread ?? null, task.planReady ?? null, task.continueTask ?? null,
    task.continueDispatchAllowed ?? null, member?.phase ?? null, member?.turn ?? null, member?.unread ?? null,
    projected?.phase ?? null, projected?.turn ?? null,
    expected.requestRef ? requestPresence(task, expected) : null
  ])
}

function forbiddenHit(task, expected) {
  if (!task) return false
  const same = expected.turnRef && Array.isArray(task.codexMembers)
    ? task.codexMembers.find((candidate) => candidate.turnRef === expected.turnRef) : null
  const projected = memberProjection(task, expected.member || 'main')
  const statuses = [same?.turn, same?.phase, projected?.turn, projected?.phase, task.phase]
  const forbidden = Array.isArray(expected.forbidden) ? expected.forbidden : []
  return forbidden.some((status) => statuses.includes(status)) || Boolean(same && ERROR_TURNS.has(same.turn))
}

function clockClose(actual, expected, precision, actualSecond) {
  if (!safeCount(expected)) return true
  if (safeCount(actualSecond)) return Math.floor(expected / 1000) === actualSecond
  return safeCount(actual) && (safeCount(precision) && precision > 0 ? Math.abs(actual - expected) <= precision : actual === expected)
}

function memberProjection(task, member) {
  const codex = task?.codex
  if (!codex || typeof codex !== 'object') return null
  if (member === 'main') return codex.main && typeof codex.main === 'object' ? codex.main : null
  const side = /^side:([0-7])$/.exec(member || '')
  if (!side || !Array.isArray(codex.sides)) return null
  const value = codex.sides[Number(side[1])]
  return value && typeof value === 'object' ? value : null
}

function identifiedMembers(task, expected) {
  return task.codexMembers.filter(candidate =>
    (!expected.memberRef || candidate.memberRef === expected.memberRef)
    && (!expected.turnRef || candidate.turnRef === expected.turnRef)
    && (expected.member !== 'side' || candidate.root === false)
    && (expected.member !== 'main' || candidate.root === true))
}

function memberTimeStatus(member, expected) {
  let unavailable = false
  for (const [msKey, secondKey] of [['turnStartedAt', 'turnStartedSecond'], ['terminalAt', 'terminalSecond']]) {
    if (!safeCount(expected[msKey])) continue
    const actual = member?.[msKey]
    const second = member?.[secondKey]
    if ((actual === undefined || actual === null) && (second === undefined || second === null)) {
      unavailable = true
      continue
    }
    if (!clockClose(actual, expected[msKey], expected.precisionMs, second)) return 'mismatch'
  }
  return unavailable ? 'unavailable' : 'match'
}

function compareTransition(task, expected) {
  if (!task || task.taskRef !== expected.taskRef) return 'absent'
  if (safeCount(expected.semanticRevision) && task.semanticRevision !== expected.semanticRevision) return 'absent'
  const exactMember = expected.memberRef || expected.turnRef || expected.member === 'side'
  let member
  let identifiedTime = 'match'
  if (expected.memberRef || expected.turnRef) {
    if (!Array.isArray(task.codexMembers)) return 'unavailable'
    const matching = identifiedMembers(task, expected)
    if (!matching.length) {
      return safeCount(task.codexMemberTotal) && task.codexMemberTotal > task.codexMembers.length ? 'coverage' : 'absent'
    }
    const timed = matching.filter((candidate) => memberTimeStatus(candidate, expected) === 'match')
    if (matching.length > 1 && timed.length !== 1) {
      if (timed.length > 1) return 'unavailable'
      return matching.some((candidate) => memberTimeStatus(candidate, expected) === 'mismatch') ? 'mismatch' : 'unavailable'
    }
    member = timed[0] || matching[0]
    identifiedTime = memberTimeStatus(member, expected)
    if (identifiedTime === 'mismatch') return 'mismatch'
  } else if (exactMember) {
    if (!Array.isArray(task.codexMembers)) return 'unavailable'
    const matching = identifiedMembers(task, expected).filter(candidate =>
      (!safeCount(expected.turnStartedAt) || clockClose(candidate.turnStartedAt, expected.turnStartedAt, expected.precisionMs, candidate.turnStartedSecond))
      && (!safeCount(expected.terminalAt) || clockClose(candidate.terminalAt, expected.terminalAt, expected.precisionMs, candidate.terminalSecond)))
    if (!matching.length) {
      return safeCount(task.codexMemberTotal) && task.codexMemberTotal > task.codexMembers.length ? 'coverage' : 'absent'
    }
    if (matching.length > 1) return 'unavailable'
    member = matching[0]
  } else {
    for (const key of ['turnStartedAt', 'terminalAt']) {
      if (!clockClose(task[key], expected[key], expected.precisionMs)) return 'absent'
    }
    member = memberProjection(task, expected.member || 'main')
  }
  if (expected.member && !member) return 'unavailable'
  if (expected.requestRef) {
    const present = requestPresence(task, expected)
    if (present === null) return 'unavailable'
    if (present !== (requestEdge(expected) === 'opened')) return 'mismatch'
  }
  const checks = [
    [task.phase, expected.phase], [task.unread, expected.unread],
    [task.planReady, expected.planReady], [task.continueTask, expected.continueTask],
    [task.continueDispatchAllowed, expected.continueDispatchAllowed],
    [member?.phase, expected.memberPhase], [member?.turn, expected.turn], [member?.unread, expected.memberUnread]
  ]
  let unavailable = identifiedTime === 'unavailable'
  for (const [actual, wanted] of checks) {
    if (wanted === undefined) continue
    if (actual === undefined || actual === null) unavailable = true
    else if (actual !== wanted) return 'mismatch'
  }
  return unavailable ? 'unavailable' : 'match'
}

function packagePin(task) {
  if (!task || typeof task !== 'object') return {}
  if (task.providerPin === true) return { pinSource: 'native', pinned: true }
  if (task.localPin === true) return { pinSource: 'local', pinned: true }
  if (task.providerPin === false && task.localPin === false) return { pinSource: 'none', pinned: false }
  return {}
}

function dedupeEvents(events) {
  const seen = new Set()
  const unique = []
  for (const event of events) {
    const identity = `${event.hostGeneration}:${event.type}:${event.sequence}`
    if (seen.has(identity)) continue
    seen.add(identity)
    unique.push(event)
  }
  return unique
}

function snapshotsOf(events, host) {
  return events.filter((event) => event.type === 'snapshot' && event.hostGeneration === host
    && event.package && Array.isArray(event.package.tasks))
}

function receiptItems(events) {
  const items = []
  for (const event of events) {
    if (event.type === 'snapshot' && Array.isArray(event.consumerReceipts)) {
      for (const receipt of event.consumerReceipts) {
        const stamped = positiveClock(receipt?.receiptSequence)
        items.push({ hostGeneration: event.hostGeneration, sequence: event.sequence, receipt,
          receiptSequence: stamped !== null && stamped <= event.sequence ? stamped : null })
      }
    } else if (event.type === 'receipt' && event.receipt && typeof event.receipt === 'object') {
      items.push({ hostGeneration: event.hostGeneration, sequence: event.sequence,
        receiptSequence: event.sequence, receipt: event.receipt })
    }
  }
  return items.filter((item) => item.receipt && typeof item.receipt === 'object' && safeCount(item.receipt.packageRevision))
}

function receiptOrder(left, right) {
  if (left.receiptSequence !== null && right.receiptSequence !== null) return left.receiptSequence - right.receiptSequence
  // An older snapshot bounds when its receipts could have occurred. Within
  // legacy snapshots, delivery and row arrays have no shared sequence order.
  if (left.receiptSequence !== null && left.receiptSequence > right.sequence) return 1
  if (right.receiptSequence !== null && right.receiptSequence > left.sequence) return -1
  const leftAt = positiveClock(left.receipt.observedAt)
  const rightAt = positiveClock(right.receipt.observedAt)
  return leftAt !== null && rightAt !== null ? leftAt - rightAt : 0
}

function latestItem(items) {
  return items.reduce((best, item) => !best || receiptOrder(item, best) >= 0 ? item : best, null)
}

function floatOccluded(item) {
  const receipt = item.receipt
  if (receipt.kind === 'delivery' && receipt.outcome === 'applied'
    && (receipt.presentation === 'folded' || receipt.presentation === 'background')) return true
  return receipt.kind === 'presentation' && NON_VISIBLE.has(receipt.outcome)
}

function mainMismatchFields(receipt) {
  const fields = []
  const actual = receipt.counts
  const expected = receipt.expectedCounts
  if (actual && typeof actual === 'object' && expected && typeof expected === 'object') {
    for (const key of BADGES) {
      if (!safeCount(actual[key]) || !safeCount(expected[key]) || actual[key] === expected[key]) continue
      fields.push({ field: key, expected: expected[key], actual: actual[key] })
    }
  }
  if (safeCount(receipt.activeCount) && safeCount(receipt.expectedActiveCount)
    && receipt.activeCount !== receipt.expectedActiveCount && !fields.some((field) => field.field === 'active')) {
    fields.push({ field: 'active', expected: receipt.expectedActiveCount, actual: receipt.activeCount })
  }
  return fields
}

function firstRowDelay(windowed, rows, published) {
  const wanted = new Set(rows.map((row) => row.taskRef))
  const first = windowed.filter((item) => item.receipt.kind === 'row' && wanted.has(item.receipt.taskRef)
    && (item.receipt.outcome === 'visible' || item.receipt.presentation === 'visible'))
    .reduce((best, item) => !best || receiptOrder(item, best) < 0 ? item : best, null)
  if (!first) return {}
  return { firstVisibleMs: elapsedMs(published, first.receipt.observedAt) }
}

function eventClock(event) {
  const clock = publishClock(event?.package)
  if (clock !== null) return clock
  if (safeCount(event?.observedAt)) return event.observedAt
  const sample = event?.type === 'inventory' ? event.inventory?.latest : null
  if (safeCount(sample?.emittedAt) && sample.emittedAt > 0) return sample.emittedAt
  if (safeCount(sample?.observedAt) && sample.observedAt > 0) return sample.observedAt
  return null
}

function inventoryGap(inventory) {
  const latest = inventory?.latest
  if (!latest || typeof latest !== 'object') return false
  if (latest.disposition === 'deferred') return true
  const segments = Array.isArray(inventory.segments) ? inventory.segments : []
  const latestGeneration = safeCount(latest.sourceGeneration) ? latest.sourceGeneration : null
  if (segments.some((sample) => safeCount(sample?.sourceGeneration)
    && (latestGeneration === null || sample.sourceGeneration > latestGeneration))) return true
  return latest.truncated === true || latest.coverage === 'partial'
    || safeCount(latest.totalCount) && safeCount(latest.readCount) && latest.totalCount > latest.readCount
}

function latestInventory(events, host, expected) {
  let inventory = null
  for (const event of events) {
    if (event.hostGeneration !== host || (event.type !== 'snapshot' && event.type !== 'inventory') || !event.inventory) continue
    const clock = eventClock(event)
    if (clock !== null && clock < expected.expectAt) continue
    inventory = event.inventory
  }
  return inventory
}

function turnStartRange(member) {
  if (safeCount(member?.turnStartedSecond) && member.turnStartedSecond > 0
    && member.turnStartedSecond <= Math.floor((Number.MAX_SAFE_INTEGER - 999) / 1000)) {
    return [member.turnStartedSecond * 1000, member.turnStartedSecond * 1000 + 999]
  }
  const start = positiveClock(member?.turnStartedAt)
  if (start === null || ![1, 1000].includes(member.turnStartedAtPrecisionMs)
    || start > Number.MAX_SAFE_INTEGER - member.turnStartedAtPrecisionMs + 1) return null
  return [start, start + member.turnStartedAtPrecisionMs - 1]
}

function earlierTurnReappeared(expected, events, readClock, nextChangeAt) {
  if (!expected.memberRef || !expected.turnRef) return false
  let baseline = null
  let matched = null
  let lastClock = 0
  for (const event of events) {
    if (Array.isArray(event.taskScope) && !event.taskScope.includes(expected.taskRef)) continue
    const clock = readClock(event)
    if (clock === null) continue
    if (matched && (clock < lastClock || nextChangeAt !== null && clock >= nextChangeAt)) break
    lastClock = clock
    const task = event.package.tasks.find(candidate => candidate?.taskRef === expected.taskRef)
    const members = Array.isArray(task?.codexMembers)
      ? task.codexMembers.filter(member => member?.memberRef === expected.memberRef) : []
    const member = members.length === 1 ? members[0] : null
    if (clock < expected.expectAt) {
      const range = turnStartRange(member)
      baseline = member?.turnRef && member.turnRef !== expected.turnRef && range ? { turnRef: member.turnRef, range } : null
      continue
    }
    if (!baseline) return false
    if (!matched) {
      const range = turnStartRange(member)
      if (member?.turnRef === expected.turnRef && range && baseline.range[1] < range[0]
        && compareTransition(task, expected) === 'match') matched = { signature: targetSignature(task, expected) }
      continue
    }
    if (!member?.turnRef) break
    if (member.turnRef === baseline.turnRef) {
      const range = turnStartRange(member)
      return Boolean(range && range[0] <= baseline.range[1] && range[1] >= baseline.range[0])
    }
    if (member.turnRef !== expected.turnRef || targetSignature(task, expected) !== matched.signature) break
  }
  return false
}

function sawRollback(expected, events, deadlineMs, readClock = eventClock, nextChangeAt = null) {
  if (!expected.turnRef && !Array.isArray(expected.forbidden)) return false
  const limit = expected.expectAt + deadlineMs
  let failed = false
  for (const event of events) {
    if (Array.isArray(event.taskScope) && !event.taskScope.includes(expected.taskRef)) continue
    const clock = readClock(event)
    if (clock === null || clock < expected.expectAt || clock > limit) continue
    const task = event.package.tasks.find((candidate) => candidate?.taskRef === expected.taskRef)
    const compared = compareTransition(task, expected)
    if (!task || compared === 'absent' || compared === 'coverage') continue
    const same = expected.turnRef && Array.isArray(task.codexMembers)
      ? task.codexMembers.find((candidate) => candidate.turnRef === expected.turnRef) : null
    const projected = memberProjection(task, expected.member || 'main')
    const statuses = [same?.turn, same?.phase, projected?.turn, projected?.phase, task.phase]
    const forbidden = Array.isArray(expected.forbidden) ? expected.forbidden : []
    const exactError = forbidden.some((status) => statuses.includes(status))
      || Boolean(same && ERROR_TURNS.has(same.turn))
    if (exactError) failed = true
    else if (failed && compared === 'match') return true
  }
  return earlierTurnReappeared(expected, events, readClock, nextChangeAt)
}


function packageRevisionOf(event) {
  const revision = event?.package?.packageRevision
  return Number.isSafeInteger(revision) && revision >= 0 ? revision : null
}

function openRevisionGap(events, host, openAt, closeAt) {
  const bounds = new Map()
  for (const item of receiptItems(events)) {
    const receipt = item.receipt
    if (item.hostGeneration !== host || receipt.kind !== 'delivery' || receipt.outcome !== 'applied') continue
    if (!safeCount(receipt.packageRevision) || !safeCount(receipt.observedAt) || receipt.observedAt <= 0) continue
    const prior = bounds.get(receipt.packageRevision)
    if (prior === undefined || receipt.observedAt < prior) bounds.set(receipt.packageRevision, receipt.observedAt)
  }
  const packages = []
  for (const event of snapshotsOf(events, host)) {
    const at = hotPublishedAt(event.package)
    const revision = packageRevisionOf(event)
    if (at === null || revision === null) continue
    packages.push({ at, revision, sequence: event.sequence })
  }
  packages.sort((left, right) => left.at - right.at || left.sequence - right.sequence)
  let missingRevision = null
  let receiptBoundAt = null
  let incomparable = false
  const overlaps = (lower, upper) => upper >= openAt && lower < closeAt
  const note = (revision, bound) => {
    if (missingRevision !== null && revision >= missingRevision) return
    missingRevision = revision
    receiptBoundAt = bound
  }
  for (let index = 1; index < packages.length; index += 1) {
    const left = packages[index - 1]
    const right = packages[index]
    if (!overlaps(left.at, right.at)) continue
    if (right.revision < left.revision) {
      incomparable = true
      continue
    }
    for (let revision = left.revision + 1; revision < right.revision; revision += 1) {
      const bound = bounds.get(revision)
      // Only a comparable applied receipt can rule out a missing revision.
      // Stop at the first unknown, regardless of how large the revision jump is.
      if (bound !== undefined && bound >= left.at && bound < openAt) continue
      note(revision, bound !== undefined && bound >= left.at ? bound : null)
      break
    }
  }
  const last = packages[packages.length - 1]
  if (last && last.at < closeAt) {
    for (const [revision, bound] of bounds) {
      if (revision <= last.revision || bound < openAt || !overlaps(last.at, bound)) continue
      note(revision, bound)
    }
  }
  return missingRevision === null && !incomparable ? null : { missingRevision, receiptBoundAt, incomparable }
}

function checkTransitionsAgainst(manifest, events, disconnectAfter = null, incompleteReplay = false) {
  const sameHost = snapshotsOf(events, manifest.hostGeneration)
  const foreign = events.some((event) => event.hostGeneration !== manifest.hostGeneration)
  const hotUpdate = manifest.hotUpdate === true
  const nativeEvents = new Set()
  const items = []
  const samples = []
  const lowerSamples = []
  const groupedSamples = { normal: [], disconnected: [], disconnect: [] }
  const groupedLower = { normal: [], disconnected: [], disconnect: [] }
  const stageSamples = { nativeToHost: [], hostToAdmission: [], admissionToPackage: [] }
  let timely = 0
  let missing = 0
  let timeout = 0
  let mismatched = 0
  let pending = 0
  let pendingReason = ''
  let rolledBack = 0
  let intermediate = 0
  let duplicates = 0
  let dispatchTimeouts = 0
  let closedBeforePublication = 0
  let outputsMatch = true
  const segmentSamples = new Map((manifest.segments || []).map((segment) => [segment.id, []]))
  const segmentReads = Object.fromEntries((manifest.segments || []).map((segment) => [segment.id, 0]))
  if (manifest.segments) {
    for (const event of sameHost) {
      const clock = eventClock(event)
      if (clock === null) continue
      for (const segment of manifest.segments) {
        if (clock >= segment.startAt && clock <= segment.endAt) segmentReads[segment.id] += 1
      }
    }
  }
  for (const expected of manifest.transitions) {
    const item = { id: expected.id, taskRef: expected.taskRef, status: 'missing', reason: 'missing', latencyMs: null,
      ...(expected.requestRef ? { requestRef: expected.requestRef, requestEdge: requestEdge(expected) } : {}) }
    const readClock = hotUpdate || expected.requestRef ? event => hotPublishedAt(event?.package) : eventClock
    const closingAt = expected.requestClosedAt
    const requestScoped = expected.requestRef || ![expected.phase, expected.memberPhase].some(phase => WAITING_PHASES.has(phase))
    const measured = !hotUpdate || expected.expectAt > 0 && expected.memberRef && expected.turnRef
      && requestScoped && CONNECTION_MODES.has(expected.connectionMode)
    if (!measured) {
      if (hotUpdate && dispatchTimedOut(events, manifest.hostGeneration, expected)) {
        item.status = 'dispatch-timeout'
        item.reason = 'dispatch-timeout'
      } else {
        item.status = 'pending'
        item.reason = 'evidence-unverified'
      }
    } else if (!sameHost.length) {
      if (hotUpdate && dispatchTimedOut(events, manifest.hostGeneration, expected)) {
        item.status = 'dispatch-timeout'
        item.reason = 'dispatch-timeout'
      } else if (foreign) {
        item.status = 'pending'
        item.reason = 'host-changed'
      } else if (inventoryGap(latestInventory(events, manifest.hostGeneration, expected))) {
        item.status = 'pending'
        item.reason = 'coverage-insufficient'
      }
    } else {
      let matched = null
      let sawMismatch = false
      let sawWrongPackage = false
      let sawUnavailable = false
      let sawCoverage = false
      let sawTimeConflict = false
      let hadOpportunity = false
      let confirmedClosed = false
      let delayedClose = false
      let sawFieldGap = false
      let firstWrong = null
      let firstClose = null
      let reopenEvent = null
      let delayedEvent = null
      let baseline = null
      let previousSignature = null
      let previousForbidden = false
      for (const event of sameHost) {
        if (Array.isArray(event.taskScope) && !event.taskScope.includes(expected.taskRef)) {
          sawCoverage = true
          continue
        }
        const clock = readClock(event)
        const task = event.package.tasks.find((candidate) => candidate?.taskRef === expected.taskRef)
        if (outOfOrder(event.package.publishedAt, event.package.capturedAt)) {
          sawTimeConflict ||= Boolean(task)
          continue
        }
        if (clock !== null && clock < expected.expectAt) {
          if (hotUpdate || closingAt !== undefined) {
            baseline = event
            previousSignature = targetSignature(task, expected)
            previousForbidden = forbiddenHit(task, expected)
          }
          continue
        }
        if ((hotUpdate || expected.requestRef) && !clock) {
          sawUnavailable ||= Boolean(task)
          continue
        }
        if (closingAt !== undefined) {
          const present = requestPresence(task, expected)
          if (clock >= closingAt) {
            if (present === true) {
              if (confirmedClosed) reopenEvent ||= event
              else if (!delayedEvent) {
                delayedClose = true
                delayedEvent = event
              }
            } else if (present === false) {
              if (!confirmedClosed) firstClose = event
              confirmedClosed = true
            } else {
              sawFieldGap = true
              sawCoverage = true
            }
            continue
          }
          if (present === false || (present === null && !task && event.package.complete === true)) {
            hadOpportunity = true
            firstWrong ||= event
            continue
          }
          if (present === null) {
            sawFieldGap = true
            sawCoverage = true
          } else hadOpportunity = true
        }
        const compared = compareTransition(task, expected)
        if (compared === 'match') {
          if (outOfOrder(expected.expectAt, expected.hostReceivedAt, expected.admittedAt, event.package.publishedAt, clock)) {
            sawTimeConflict = true
            continue
          }
          matched ||= { event, task }
          if (closingAt === undefined) break
          continue
        }
        if (matched) continue
        if (hotUpdate) {
          const signature = targetSignature(task, expected)
          const forbiddenNow = forbiddenHit(task, expected)
          if ((signature !== previousSignature && compared === 'mismatch') || (forbiddenNow && !previousForbidden)) {
            sawMismatch = true
            sawWrongPackage = true
          }
          previousSignature = signature
          previousForbidden = forbiddenNow
        } else if (compared === 'mismatch') {
          sawMismatch = true
          sawWrongPackage = true
        }
        if (compared === 'unavailable') sawUnavailable = true
        if (compared === 'coverage') sawCoverage = true
      }
      const before = baseline?.package.tasks.find((task) => task?.taskRef === expected.taskRef)
      const provedAbsentBefore = requestPresence(before, expected) === false || !before && baseline?.package.complete === true
      const gap = closingAt === undefined ? null : openRevisionGap(events, manifest.hostGeneration, expected.expectAt, closingAt)
      if (gap?.incomparable) sawTimeConflict = true
      const noteClose = () => {
        if (!firstClose) return
        const closeLatency = elapsedMs(closingAt, readClock(firstClose))
        if (closeLatency !== null) item.closeLatencyMs = closeLatency
        const closeRevision = packageRevisionOf(firstClose)
        if (closeRevision !== null) item.closePackageRevision = closeRevision
      }
      if (reopenEvent) {
        item.status = 'mismatch'
        item.reason = 'request-reopened'
        const revision = packageRevisionOf(reopenEvent)
        if (revision !== null) item.packageRevision = revision
        noteClose()
      } else if ((hotUpdate || closingAt !== undefined) && (!baseline || compareTransition(before, expected) === 'match')) {
        item.status = 'pending'
        item.reason = 'transition-baseline-unverified'
      } else if (closingAt !== undefined && firstWrong) {
        item.reason = 'request-missing-in-window'
        const revision = packageRevisionOf(firstWrong)
        if (revision !== null) item.packageRevision = revision
      } else if (closingAt !== undefined && gap?.missingRevision !== null && gap?.missingRevision !== undefined) {
        item.status = 'pending'
        item.reason = 'request-window-unverified'
        item.missingRevision = gap.missingRevision
        if (gap.receiptBoundAt !== null) item.receiptBoundAt = gap.receiptBoundAt
      } else if (closingAt !== undefined && sawFieldGap) {
        item.status = 'pending'
        item.reason = 'request-window-unverified'
      } else if (closingAt !== undefined && delayedClose && !confirmedClosed) {
        item.status = 'pending'
        item.reason = 'request-close-delayed'
        if (matched) {
          const latency = elapsedMs(expected.expectAt, readClock(matched.event))
          if (latency !== null) item.latencyMs = latency
        }
        const held = packageRevisionOf(delayedEvent)
        if (held !== null) item.packageRevision = held
      } else if (closingAt !== undefined && sawTimeConflict) {
        item.status = 'pending'
        item.reason = 'time-order'
      } else if (closingAt !== undefined && !confirmedClosed) {
        item.status = 'pending'
        item.reason = 'request-window-unverified'
      } else if (!matched) {
        if (sawTimeConflict) {
          item.status = 'pending'
          item.reason = 'time-order'
        } else if (closingAt !== undefined && confirmedClosed && hadOpportunity) {
          item.reason = 'request-missing-in-window'
        } else if (closingAt !== undefined && provedAbsentBefore && confirmedClosed && !sawCoverage && !sawUnavailable
          && !incompleteReplay && !safeCount(disconnectAfter) && (expected.expectAtPrecisionMs || 1) === 1) {
          item.status = 'closed-before-publication'
          item.reason = 'request-closed-before-publication'
        } else if (closingAt !== undefined && !hadOpportunity && !sawMismatch) {
          item.status = 'pending'
          item.reason = 'request-window-unverified'
        } else if (hotUpdate && !sawMismatch && dispatchTimedOut(events, manifest.hostGeneration, expected)) {
          item.status = 'dispatch-timeout'
          item.reason = 'dispatch-timeout'
        } else if (sawMismatch) {
          item.status = 'mismatch'
          item.reason = 'field-mismatch'
        } else if (sawCoverage || inventoryGap(latestInventory(events, manifest.hostGeneration, expected))) {
          item.status = 'pending'
          item.reason = 'coverage-insufficient'
        } else if (sawUnavailable) {
          item.status = 'pending'
          item.reason = 'field-unavailable'
        }
      } else {
        const evidence = segmentProof(events, manifest.hostGeneration, expected, hotUpdate ? matched.event : null)
        const native = hotUpdate ? nativeEventEvidence(events, manifest.hostGeneration, expected, matched.event) : null
        if (hotUpdate && native.keys?.some(key => nativeEvents.has(key))) {
          duplicates += 1
          items.push({ ...item, status: 'duplicate', reason: 'same-native-event' })
          continue
        }
        if (sawWrongPackage) { item.intermediate = true; intermediate += 1 }
        if (evidence === 'timeout') {
          item.status = 'dispatch-timeout'
          item.reason = 'dispatch-timeout'
        } else if (evidence === 'mismatch') {
          item.status = 'mismatch'
          item.reason = 'field-mismatch'
        } else if (evidence === 'unverified') {
          item.status = 'pending'
          item.reason = 'evidence-unverified'
        } else if (hotUpdate && !native.keys) {
          item.status = 'pending'
          item.reason = native.reason
        } else {
        const observedAt = readClock(matched.event)
        const latency = elapsedMs(expected.expectAt, observedAt)
        if (latency === null) {
          item.status = 'pending'
          item.reason = 'time-unavailable'
        } else {
          const deadline = safeCount(expected.deadlineMs) ? expected.deadlineMs : manifest.deadlineMs
          const latencyMin = Math.max(0, latency - ((expected.expectAtPrecisionMs || 1) - 1))
          const member = memberProjection(matched.task, expected.member || 'main')
          const currentPhase = member && typeof member.phase === 'string' ? member.phase : matched.task.phase
          if (matched.task.phase !== currentPhase) outputsMatch = false
          item.latencyMs = latency
          if (hotUpdate || expected.requestRef) item.packageRevision = matched.event.package.packageRevision
          noteClose()
          if (delayedClose) item.closeDelayed = true
          if (latencyMin !== latency) item.latencyRangeMs = [latencyMin, latency]
          if (hotUpdate) for (const key of native.keys) nativeEvents.add(key)
          samples.push(latency)
          lowerSamples.push(latencyMin)
          const sampleGroup = hotUpdate ? expected.connectionMode
            : safeCount(disconnectAfter) && matched.event.sequence > disconnectAfter ? 'disconnect' : 'normal'
          groupedSamples[sampleGroup].push(latency)
          groupedLower[sampleGroup].push(latencyMin)
          item.stagesMs = {
            nativeToHost: elapsedMs(expected.expectAt, expected.hostReceivedAt),
            hostToAdmission: elapsedMs(expected.hostReceivedAt, expected.admittedAt),
            admissionToPackage: elapsedMs(expected.admittedAt, observedAt)
          }
          for (const [stage, duration] of Object.entries(item.stagesMs)) {
            if (duration !== null) stageSamples[stage].push(duration)
          }
          const named = manifest.segments?.find((segment) => segment.id === expected.segment)
          if (named && observedAt >= named.startAt && observedAt <= named.endAt) segmentSamples.get(named.id)?.push(latency)
          else if (!expected.segment && manifest.segments) {
            for (const segment of manifest.segments) {
              if (observedAt >= segment.startAt && observedAt <= segment.endAt) segmentSamples.get(segment.id).push(latency)
            }
          }
          if (latencyMin > deadline) {
            item.status = 'timeout'
            item.reason = 'timeout'
          } else if (latency > deadline) {
            item.status = 'pending'
            item.reason = 'time-precision'
          } else {
            item.status = 'timely'
            item.reason = 'ok'
          }
        }
        }
      }
    }
    const deadline = safeCount(expected.deadlineMs) ? expected.deadlineMs : manifest.deadlineMs
    const nextChangeAt = manifest.transitions.reduce((next, candidate) =>
      candidate.taskRef === expected.taskRef && candidate.memberRef && candidate.memberRef === expected.memberRef
      && candidate.expectAt > expected.expectAt && (next === null || candidate.expectAt < next) ? candidate.expectAt : next, null)
    if (sawRollback(expected, sameHost, deadline, readClock, nextChangeAt)) {
      item.rollback = true
      if (item.status === 'timely') {
        item.status = 'rollback'
        item.reason = 'rollback'
      }
    }
    if (item.status === 'timely') timely += 1
    else if (item.status === 'closed-before-publication') closedBeforePublication += 1
    else if (item.status === 'timeout') timeout += 1
    else if (item.status === 'dispatch-timeout') dispatchTimeouts += 1
    else if (item.status === 'missing') missing += 1
    else if (item.status === 'mismatch') mismatched += 1
    else if (item.status === 'rollback') rolledBack += 1
    else {
      pending += 1
      pendingReason ||= item.reason
    }
    items.push(item)
  }
  const scoredSamples = !hotUpdate && safeCount(disconnectAfter) ? groupedSamples.normal : samples
  const scoredLower = !hotUpdate && safeCount(disconnectAfter) ? groupedLower.normal : lowerSamples
  const groupStatus = (values, lowers, limit = manifest.sloP95Ms) => {
    const upper = percentile(values)
    const lower = percentile(lowers)
    if (!values.length) return { observed: 0, p95Ms: null, status: hotUpdate ? 'insufficient' : 'absent' }
    const status = !safeCount(limit) ? 'pass'
      : lower !== null && lower > limit ? 'fail'
      : values.length < SLO_MIN_SAMPLES ? 'insufficient'
      : upper > limit ? 'time-precision' : 'pass'
    return { observed: values.length, p95Ms: upper, ...(lower !== upper ? { p95LowerMs: lower } : {}), status }
  }
  const groups = hotUpdate ? Object.fromEntries(Object.entries(HOT_UPDATE_LIMITS_MS).map(([mode, limitMs]) => [
    mode, { limitMs, minimum: SLO_MIN_SAMPLES, ...groupStatus(groupedSamples[mode], groupedLower[mode], limitMs) }
  ])) : safeCount(disconnectAfter) ? {
    normal: groupStatus(groupedSamples.normal, groupedLower.normal),
    disconnect: groupStatus(groupedSamples.disconnect, groupedLower.disconnect)
  } : null
  const p95Ms = percentile(scoredSamples)
  const p95LowerMs = percentile(scoredLower)
  const hotStatus = hotUpdate && ['fail', 'insufficient', 'time-precision', 'pass']
    .find((status) => Object.values(groups).some(group => group.status === status))
  const slo = !hotUpdate && safeCount(manifest.sloP95Ms) && manifest.sloP95Ms > 0 ? {
    limitMs: manifest.sloP95Ms, p95Ms, observed: scoredSamples.length, minimum: SLO_MIN_SAMPLES,
    ...(p95LowerMs !== p95Ms ? { p95LowerMs } : {}),
    status: groups
      ? ['fail', 'insufficient', 'time-precision', 'pass'].find((status) => status === groups.normal.status || status === groups.disconnect.status) || 'pass'
      : p95LowerMs !== null && p95LowerMs > manifest.sloP95Ms ? 'fail'
      : scoredSamples.length < SLO_MIN_SAMPLES ? 'insufficient' : p95Ms > manifest.sloP95Ms ? 'time-precision' : 'pass'
  } : null
  let status = 'pass'
  let reason = 'ok'
  if (mismatched) { status = 'mismatch'; reason = 'field-mismatch' }
  else if (rolledBack) { status = 'fail'; reason = 'rollback' }
  else if (hotUpdate && intermediate) { status = 'fail'; reason = 'intermediate-error' }
  else if (dispatchTimeouts) { status = 'fail'; reason = 'dispatch-timeout' }
  else if (timeout) { status = 'fail'; reason = 'timeout' }
  else if (missing) { status = 'fail'; reason = 'missing' }
  else if (pending) { status = 'pending'; reason = pendingReason }
  else if ((hotStatus || slo?.status) === 'fail') { status = 'fail'; reason = 'slo' }
  else if ((hotStatus || slo?.status) === 'insufficient') { status = 'pending'; reason = 'slo-insufficient' }
  else if ((hotStatus || slo?.status) === 'time-precision') { status = 'pending'; reason = 'time-precision' }
  return {
    status, reason, expected: manifest.transitions.length, timely, missing, timeout, mismatched, pending, rolledBack,
    observed: scoredSamples.length, p95Ms, p50Ms: percentile(scoredSamples, 0.5), maxMs: scoredSamples.length ? Math.max(...scoredSamples) : null,
    outputsMatch, items,
    ...(closedBeforePublication ? { closedBeforePublication } : {}),
    ...(hotUpdate ? { duplicates, intermediate } : {}),
    ...(dispatchTimeouts ? { dispatchTimeouts } : {}),
    ...(slo ? { slo } : {}),
    ...(groups ? { groups } : {}),
    ...(manifest.segments ? { segments: manifest.segments.map((segment) => {
      const values = segmentSamples.get(segment.id) || []
      return { id: segment.id, reads: segmentReads[segment.id], observed: values.length, p95Ms: percentile(values),
        p50Ms: percentile(values, 0.5), maxMs: values.length ? Math.max(...values) : null }
    }) } : {}),
    stages: Object.fromEntries(Object.entries(stageSamples).map(([stage, values]) => [
      stage, { observed: values.length, p95Ms: percentile(values) }
    ]))
  }
}

function packageMatchesSurface(event, surface, expected) {
  const taskPackage = event?.package
  if (!taskPackage || !Array.isArray(taskPackage.tasks)) return false
  if (surface === 'main') {
    const counts = taskPackage.views?.counts
    return !!counts && BADGES.every((key) => counts[key] === expected.counts[key])
  }
  return expected.rows.every((row) => {
    const task = taskPackage.tasks.find((candidate) => candidate?.taskRef === row.taskRef)
    return !!task && task.phase === row.phase
  })
}

function firstCorrectPackage(events, host, revision, surface, expected) {
  const revisions = snapshotsOf(events, host).filter((event) => event.package.packageRevision === revision)
  let intermediate = false
  for (const event of revisions) {
    if (packageMatchesSurface(event, surface, expected)) return { event, intermediate }
    intermediate = true
  }
  return { event: revisions[0] || null, intermediate }
}

function checkRoster(manifest, events) {
  const { roster, hostGeneration } = manifest
  const event = snapshotsOf(events, hostGeneration).find(item => item.package.packageRevision === roster.packageRevision
    && !Array.isArray(item.taskScope))
  const pkg = event?.package
  const groups = pkg?.views?.groups
  if (!pkg || pkg.complete !== true || roster.groups.some(group => !Array.isArray(groups?.[group])
    || groups[group].some(ref => !REF.test(ref))) || pkg.providers && roster.providers.some(provider =>
    pkg.providers[provider]?.enabled !== true || ['disabled', 'unavailable'].includes(pkg.providers[provider].status))) {
    return { status: 'pending', reason: 'roster-coverage-unverified' }
  }

  const expected = new Map(roster.roots.map(root => [root.taskRef, root]))
  const tasks = new Map()
  const duplicateRoots = new Set()
  for (const task of pkg.tasks) {
    if (!REF.test(task?.taskRef)) return { status: 'pending', reason: 'roster-coverage-unverified' }
    if (tasks.has(task.taskRef) && (expected.has(task.taskRef) || roster.providers.includes(task.provider))) duplicateRoots.add(task.taskRef)
    tasks.set(task.taskRef, task)
  }
  const observed = new Map()
  for (const group of roster.groups) {
    for (const ref of groups[group]) {
      const task = tasks.get(ref)
      if (task && !roster.providers.includes(task.provider) && !expected.has(ref)) continue
      let seen = observed.get(ref)
      if (!seen) { seen = new Set(); observed.set(ref, seen) }
      if (seen.has(group)) duplicateRoots.add(ref)
      seen.add(group)
    }
  }
  const missingRoots = [...expected.keys()].filter(ref => !tasks.has(ref))
  const extraRoots = [...observed.keys()].filter(ref => !expected.has(ref))
  const wrongGroups = []
  const wrongProviders = []
  const missingMembers = []
  const extraMembers = []
  const duplicateMembers = []
  const unverifiedMembers = []
  for (const [taskRef, root] of expected) {
    const task = tasks.get(taskRef)
    if (!task) continue
    if (task.provider !== root.provider) wrongProviders.push({ taskRef, expected: root.provider,
      actual: PROVIDERS.has(task.provider) ? task.provider : null })
    const actualGroups = [...(observed.get(taskRef) || [])].sort()
    const expectedGroups = [...root.groups].sort()
    if (actualGroups.join(',') !== expectedGroups.join(',')) wrongGroups.push({ taskRef, expected: expectedGroups, actual: actualGroups })
    if (!root.memberRefs) continue
    const refs = Array.isArray(task.codexMembers) ? task.codexMembers.map(member => member?.memberRef) : null
    if (!Array.isArray(refs) || task.codexMemberTotal !== refs.length || refs.some(ref => !REF.test(ref))) {
      unverifiedMembers.push(taskRef)
      continue
    }
    const actual = new Set(refs)
    const wanted = new Set(root.memberRefs)
    for (const memberRef of wanted) if (!actual.has(memberRef)) missingMembers.push({ taskRef, memberRef })
    for (const memberRef of actual) if (!wanted.has(memberRef)) extraMembers.push({ taskRef, memberRef })
    for (const memberRef of actual) if (refs.indexOf(memberRef) !== refs.lastIndexOf(memberRef)) duplicateMembers.push({ taskRef, memberRef })
  }
  const activeBadge = roster.activeBadgeRefs && checkActiveBadge(pkg, roster, tasks)
  const mismatch = activeBadge?.status === 'mismatch'
    || [missingRoots, extraRoots, duplicateRoots, wrongGroups, wrongProviders, missingMembers, extraMembers, duplicateMembers]
    .some(items => (items.length || items.size) > 0)
  const pending = unverifiedMembers.length ? 'member-coverage-unverified' : activeBadge?.status === 'pending' ? activeBadge.reason : ''
  const status = mismatch ? 'mismatch' : pending ? 'pending' : 'pass'
  return { status, reason: mismatch ? 'roster-mismatch' : pending || 'ok',
    packageRevision: roster.packageRevision, missingRoots, extraRoots, duplicateRoots: [...duplicateRoots], wrongGroups, wrongProviders,
    missingMembers, extraMembers, duplicateMembers, unverifiedMembers, ...(activeBadge ? { activeBadge } : {}) }
}

function checkActiveBadge(pkg, roster, tasks) {
  const refs = pkg.views?.badgeMembers?.active
  const count = pkg.views?.counts?.active
  if (!Array.isArray(refs) || !safeCount(count) || refs.some(ref => !REF.test(ref))) {
    return { status: 'pending', reason: 'badge-members-unverified' }
  }
  const expected = new Set(roster.activeBadgeRefs)
  const actual = new Set(refs.filter(ref => !tasks.has(ref) || roster.providers.includes(tasks.get(ref).provider)))
  const missing = [...expected].filter(ref => !actual.has(ref))
  const extra = [...actual].filter(ref => !expected.has(ref))
  const countMismatch = count !== refs.length || new Set(refs).size !== refs.length
  const mismatch = missing.length || extra.length || countMismatch
  return { status: mismatch ? 'mismatch' : 'pass', reason: mismatch ? 'badge-members-mismatch' : 'ok', missing, extra, countMismatch }
}

function checkSurface(manifest, events, surface) {
  const presentation = manifest.presentation
  const expected = presentation?.[surface]
  if (!expected) return null
  const revision = presentation.packageRevision
  const correct = firstCorrectPackage(events, manifest.hostGeneration, revision, surface, expected)
  const receipts = receiptItems(events)
  const currentWindow = correct.event?.consumerWindowGenerations?.[surface]
  if (safeCount(currentWindow) && currentWindow > 0 && currentWindow !== expected.windowGeneration) {
    return { status: 'pending', reason: 'window-changed', applied: false, visible: false, ...(correct.intermediate ? { intermediate: true } : {}) }
  }
  const sameHost = receipts.filter((item) => item.hostGeneration === manifest.hostGeneration && item.receipt.surface === surface && item.receipt.packageRevision === revision)
  const applied = (items) => items.some((item) => item.receipt.kind === 'delivery' && item.receipt.outcome === 'applied')
  const visible = (items) => items.some((item) => item.receipt.outcome === 'visible' || item.receipt.presentation === 'visible')
  if (!sameHost.length) {
    const reason = events.some((event) => event.hostGeneration === manifest.hostGeneration) ? 'receipt-missing'
      : events.length ? 'host-changed' : 'receipt-missing'
    return { status: 'pending', reason, applied: false, visible: false }
  }
  const windowed = sameHost.filter((item) => item.receipt.windowGeneration === expected.windowGeneration)
  if (!windowed.length) return { status: 'pending', reason: 'window-changed', applied: false, visible: false }
  const stages = { status: 'pass', reason: 'ok', applied: applied(windowed), visible: visible(windowed) }
  const selected = correct.event
  if (!selected) return { ...stages, status: 'pending', reason: 'package-missing', ...(correct.intermediate ? { intermediate: true } : {}) }
  const presentations = windowed.filter((item) => item.receipt.kind === 'presentation')
  const latestPresentation = latestItem(presentations)
  const timeOf = (kind, outcome) => latestItem(windowed.filter(({ receipt }) =>
    receipt.kind === kind && receipt.outcome === outcome))?.receipt.observedAt
  const published = publishedClock(selected.package)
  const timeConflict = outOfOrder(selected.package.publishedAt, selected.package.capturedAt)
    || windowed.some(({ receipt }) => outOfOrder(published, receipt.observedAt))
  stages.receivedMs = elapsedMs(published, timeOf('delivery', 'received'))
  stages.appliedMs = elapsedMs(published, timeOf('delivery', 'applied'))
  if (surface === 'main') {
    const hiding = latestPresentation && presentations.find(item => NON_VISIBLE.has(item.receipt.outcome)
      && receiptOrder(item, latestPresentation) >= 0)
    if (hiding) {
      return { ...stages, status: 'pending', reason: hiding.receipt.outcome, visible: hiding.receipt.presentation === 'visible' }
    }
    const presented = latestPresentation?.receipt
    if (presented?.presentation === 'visible' && presented.outcome === 'mismatch') {
      const fields = mainMismatchFields(presented)
      return {
        ...stages, status: 'mismatch', reason: 'field-mismatch',
        ...(fields.length ? { fields } : {}),
        visibleMs: elapsedMs(published, latestPresentation.receipt.observedAt),
        ...(correct.intermediate ? { intermediate: true } : {})
      }
    }
    const visiblePresentation = latestPresentation?.receipt.outcome === 'visible' ? latestPresentation : null
    if (!visiblePresentation) {
      const delivery = latestItem(windowed.filter((item) => item.receipt.kind === 'delivery'))
      return { ...stages, status: 'pending', reason: delivery?.receipt.outcome === 'received' ? 'received' : delivery ? 'applied' : 'not-visible' }
    }
    const main = { ...stages, visibleMs: elapsedMs(published, visiblePresentation.receipt.observedAt),
      ...compareMain(visiblePresentation.receipt, selected.package, expected.counts),
      ...(correct.intermediate ? { intermediate: true } : {}) }
    const checked = applyButton(main, visiblePresentation.receipt, expected.continueTask)
    return timeConflict && checked.status === 'pass' ? { ...checked, status: 'pending', reason: 'time-order', visibleMs: null } : checked
  }
  const seen = firstRowDelay(windowed, expected.rows, published)
  const intermediate = correct.intermediate ? { intermediate: true } : {}
  const occlusion = latestItem(windowed.filter(floatOccluded))
  const rows = expected.rows.map(row => ({ row, receipt: latestItem(windowed.filter(item => item.receipt.kind === 'row'
    && item.receipt.taskRef === row.taskRef && (!occlusion || receiptOrder(item, occlusion) > 0)))?.receipt }))
  if (occlusion && rows.some(({ receipt }) => !receipt)) {
    const presentation = occlusion.receipt.kind === 'delivery' ? occlusion.receipt.presentation : occlusion.receipt.outcome
    return { ...stages, status: 'pending', reason: presentation, visible: false, ...seen, ...intermediate }
  }
  stages.visible = rows.every(({ receipt }) => receipt?.outcome === 'visible' || receipt?.outcome === 'mismatch')
  let rowStatus = 'pass'
  let rowReason = 'ok'
  const rowTimes = []
  const dispatch = []
  for (const { row, receipt } of rows) {
    const rowVerdict = compareRow(receipt, selected.package, row)
    if (rowVerdict === 'mismatch') return { ...stages, status: 'mismatch', reason: 'field-mismatch', ...seen, ...intermediate }
    if (rowVerdict !== 'match') {
      rowStatus = 'pending'
      rowReason = rowVerdict
    } else {
      rowTimes.push(elapsedMs(published, receipt.observedAt))
      if (row.continueTask !== undefined) dispatch.push(checkContinueDispatch(selected.package, row))
    }
  }
  const actionVerdict = dispatch.find(action => action.status === 'mismatch') || dispatch.find(action => action.status === 'pending')
  const actionDetails = dispatch.length ? { dispatch } : {}
  if (actionVerdict?.status === 'mismatch') return { ...stages, status: 'mismatch', reason: actionVerdict.reason, ...seen, ...actionDetails, ...intermediate }
  return rowStatus === 'pass'
    ? { ...stages, ...(timeConflict || actionVerdict ? { status: 'pending', reason: timeConflict ? 'time-order' : actionVerdict.reason } : {}),
      visibleMs: rowTimes.every(value => value !== null) && !timeConflict ? Math.max(...rowTimes) : null, ...seen, ...actionDetails, ...intermediate }
    : { ...stages, status: 'pending', reason: rowReason, ...seen, ...actionDetails, ...intermediate }
}

function compareMain(receipt, taskPackage, expected) {
  const actual = receipt.counts
  const packaged = taskPackage.views?.counts
  if (!actual || typeof actual !== 'object' || !packaged || typeof packaged !== 'object') return { status: 'pending', reason: 'field-unavailable' }
  for (const key of BADGES) {
    if (!safeCount(actual[key]) || !safeCount(packaged[key])) return { status: 'pending', reason: 'field-unavailable' }
    if (actual[key] !== expected[key] || actual[key] !== packaged[key]) return { status: 'mismatch', reason: 'field-mismatch' }
  }
  return { status: 'pass', reason: 'ok' }
}

function compareRow(receipt, taskPackage, expected) {
  if (!receipt) return 'receipt-missing'
  if (receipt.outcome === 'mismatch') return 'mismatch'
  if (receipt.outcome !== 'visible') return receipt.outcome === 'received' ? 'received' : receipt.kind === 'delivery' ? 'applied' : 'not-visible'
  const task = taskPackage.tasks.find((candidate) => candidate?.taskRef === expected.taskRef)
  const groups = taskPackage.views?.groups
  const membership = groups && typeof groups === 'object' && Array.isArray(groups[expected.group])
    ? groups[expected.group].includes(expected.taskRef) : undefined
  const pin = packagePin(task)
  if (!task || typeof receipt.phase !== 'string' || typeof task.phase !== 'string' || membership === undefined
    || typeof receipt.group !== 'string' || typeof receipt.pinSource !== 'string' || pin.pinSource === undefined) return 'field-unavailable'
  if (receipt.phase !== expected.phase || task.phase !== expected.phase || receipt.group !== expected.group || !membership
    || receipt.pinSource !== expected.pinSource || pin.pinSource !== expected.pinSource) return 'mismatch'
  if (expected.pinned !== undefined && (typeof receipt.pinned !== 'boolean' || pin.pinned === undefined)) return 'field-unavailable'
  if (expected.pinned !== undefined && (receipt.pinned !== expected.pinned || pin.pinned !== expected.pinned)) return 'mismatch'
  if (typeof expected.continueTask === 'boolean') {
    if (typeof receipt.continueTask !== 'boolean') return 'field-unavailable'
    if (typeof task.continueTask !== 'boolean') return 'field-unavailable'
    if (receipt.continueTask !== expected.continueTask || task.continueTask !== expected.continueTask) return 'mismatch'
  }
  return 'match'
}

function checkContinueDispatch(pkg, row) {
  const identity = { taskRef: row.taskRef, ...(row.turnRef ? { turnRef: row.turnRef } : {}) }
  const task = pkg.tasks.find(candidate => candidate?.taskRef === row.taskRef)
  if (typeof task?.continueDispatchAllowed !== 'boolean') return { ...identity, status: 'pending', reason: 'dispatch-unverified' }
  if (row.turnRef || row.continueTask) {
    const roots = Array.isArray(task.codexMembers) ? task.codexMembers.filter(member => member?.root === true) : []
    if (!row.turnRef || roots.length !== 1 || !REF.test(roots[0].turnRef)) return { ...identity, status: 'pending', reason: 'dispatch-turn-unverified' }
    if (roots[0].turnRef !== row.turnRef) return { ...identity, status: 'mismatch', reason: 'dispatch-turn-mismatch' }
  }
  const allowed = task.continueDispatchAllowed
  return { ...identity, allowed, ...(allowed === row.continueTask ? { status: 'pass', reason: 'ok' }
    : { status: 'mismatch', reason: 'dispatch-mismatch' }) }
}
function applyButton(result, receipt, expected) {
  if (typeof expected !== 'boolean') return result
  if (typeof receipt?.continueTask !== 'boolean') return { ...result, status: 'pending', reason: 'button-unavailable', button: 'unavailable' }
  if (receipt.continueTask !== expected) return { ...result, status: 'mismatch', reason: 'field-mismatch', button: 'mismatch' }
  return { ...result, button: 'match' }
}

function observationCounts(manifest, events) {
  const snapshots = snapshotsOf(events, manifest.hostGeneration)
  return {
    snapshots: snapshots.length,
    receipts: receiptItems(events).filter((item) => item.hostGeneration === manifest.hostGeneration).length,
    inventory: events.filter((event) => event.hostGeneration === manifest.hostGeneration && event.inventory
      && (event.type === 'snapshot' || event.type === 'inventory')).length
  }
}

function positiveClock(value) {
  return Number.isSafeInteger(value) && value > 0 ? value : null
}

function projectSampleMember(member) {
  if (!member || typeof member !== 'object' || Array.isArray(member)) return null
  const memberRef = REF.test(member.memberRef) ? member.memberRef : ''
  const taskRef = REF.test(member.taskRef) ? member.taskRef : ''
  if (!memberRef && !taskRef) return null
  const statusRequestedAt = positiveClock(member.statusRequestedAt)
  const statusReceivedAt = positiveClock(member.statusReceivedAt)
  const decisionAt = positiveClock(member.decisionAt)
  const packageRevision = positiveClock(member.packageRevision)
  const paired = statusRequestedAt !== null && statusReceivedAt !== null && statusReceivedAt >= statusRequestedAt
  return {
    ...(memberRef ? { memberRef } : {}),
    ...(taskRef ? { taskRef } : {}),
    ...(REF.test(member.turnRef) ? { turnRef: member.turnRef } : {}),
    ...(paired ? { statusRequestedAt, statusReceivedAt } : {}),
    ...(['admitted', 'held', 'expired', 'duplicate'].includes(member.admission) ? { admission: member.admission } : {}),
    ...(decisionAt !== null ? { decisionAt } : {}),
    ...(packageRevision !== null ? { packageRevision } : {}),
    ...(CONNECTION_MODES.has(member.connectionMode) ? { connectionMode: member.connectionMode } : {})
  }
}

function targetedSamples(inventory) {
  const raw = []
  if (Array.isArray(inventory?.segments)) raw.push(...inventory.segments)
  if (inventory?.latest && typeof inventory.latest === 'object') raw.push(inventory.latest)
  return raw.filter((sample) => sample?.segment === 'targeted' || sample?.segment === 'targeted-dispatch')
}

const LIVE_REASONS = new Set(['stream-evidence', 'rollout-evidence', 'rollout-observation'])

function hotEvidenceSamples(inventory) {
  const value = inventory?.hotUpdateEvidence
  const raw = Array.isArray(value) ? value : value && typeof value === 'object' ? [value] : []
  return raw.filter((sample) => sample && typeof sample === 'object' && !Array.isArray(sample)
    && sample.segment === 'targeted' && LIVE_REASONS.has(sample.reason))
}

function connectionSinceCounts(member, expected, packageEvent) {
  if (!packageEvent || !member || !Object.hasOwn(member, 'connectionSince')) return true
  const since = positiveClock(member.connectionSince)
  return since !== null && since <= expected.expectAt
}

function modeEvidenceCounts(sample, member, packageEvent, expected) {
  const publishedAt = hotPublishedAt(packageEvent?.package)
  if (publishedAt === null) return false
  const expectAt = expected.expectAt
  if (LIVE_REASONS.has(sample?.reason)) {
    if (sample.reason === 'rollout-observation' && (member?.admission !== 'admitted'
      || member.packageRevision !== packageEvent.package.packageRevision)) return false
    const emittedAt = positiveClock(sample.emittedAt)
    const sourceMode = sample.reason === 'stream-evidence' ? 'normal' : 'disconnected'
    return member?.connectionMode === sourceMode && emittedAt !== null && emittedAt >= expectAt && emittedAt <= publishedAt
  }
  if (Object.hasOwn(member, 'admission') && member.packageRevision !== packageEvent.package.packageRevision) return false
  const receivedAt = positiveClock(member?.statusReceivedAt)
  if (receivedAt !== null) return receivedAt >= expectAt && receivedAt <= publishedAt
  const revision = Number.isSafeInteger(sample?.packageRevision) && sample.packageRevision >= 0 ? sample.packageRevision : null
  const observed = positiveClock(sample?.observedAt)
  return revision !== null && revision === packageEvent.package.packageRevision
    && observed !== null && observed >= expectAt && observed <= publishedAt
}

function expectsDispatch(expected) {
  return expected.queuedAt !== undefined || expected.requestedAt !== undefined
}

function dispatchTimedOut(events, host, expected) {
  return expectsDispatch(expected) && segmentProof(events, host, expected, null) === 'timeout'
}

function boundTarget(sample, expected) {
  const dispatch = sample?.segment === 'targeted-dispatch'
    || sample?.segment === 'targeted' && sample.reason === 'targeted-dispatch'
  if (sample?.segment !== 'targeted' && !dispatch) return null
  if (REF.test(sample.taskRef) && sample.taskRef !== expected.taskRef) return null
  const listed = (Array.isArray(sample.members) ? sample.members : []).map(projectSampleMember).filter(Boolean)
  const members = listed.filter((member) => {
    if (expected.memberRef && member.memberRef !== expected.memberRef) return false
    if (!expected.memberRef && member.taskRef && member.taskRef !== expected.taskRef) return false
    if (!dispatch && expected.turnRef && member.turnRef !== expected.turnRef) return false
    return true
  })
  if (listed.length && !members.length) return null
  if (!REF.test(sample.taskRef) && !members.length) return null
  if (dispatch && (!members.length || (expected.queuedAt !== undefined && positiveClock(sample.queuedAt) !== expected.queuedAt))) return null
  return { members }
}

function preferProof(current, next) {
  if (current === 'timeout' || next === 'timeout') return 'timeout'
  if (current === 'match' || next === 'match') return 'match'
  if (current === 'mismatch' || next === 'mismatch') return 'mismatch'
  return 'unverified'
}

function clockProof(member, expected) {
  if (!positiveClock(member.statusRequestedAt) || !positiveClock(member.statusReceivedAt)
    || member.statusReceivedAt < member.statusRequestedAt) return 'unverified'
  if (expected.statusRequestedAt !== undefined && member.statusRequestedAt !== expected.statusRequestedAt) return 'mismatch'
  if (expected.statusReceivedAt !== undefined && member.statusReceivedAt !== expected.statusReceivedAt) return 'mismatch'
  return 'match'
}

function dispatchProof(sample, expected) {
  const queuedAt = positiveClock(sample.queuedAt)
  const requestedAt = positiveClock(sample.requestedAt)
  const requestedOk = requestedAt !== null && (queuedAt === null || requestedAt >= queuedAt)
  if (expected.queuedAt !== undefined && queuedAt !== expected.queuedAt) return queuedAt === null ? 'unverified' : 'mismatch'
  if (queuedAt !== null && (requestedOk && requestedAt - queuedAt > TARGETED_DISPATCH_LIMIT_MS
    || !requestedOk && sample.readCount === 0 && sample.durationMs >= TARGETED_DISPATCH_LIMIT_MS)) return 'timeout'
  if (expected.requestedAt !== undefined && (!requestedOk || requestedAt !== expected.requestedAt)) return requestedOk ? 'mismatch' : 'unverified'
  if (expected.queuedAt !== undefined && !requestedOk) return 'unverified'
  return 'match'
}

function segmentProof(events, host, expected, packageEvent = null) {
  const wantsMode = expected.connectionMode !== undefined
  const wantsClock = expected.statusRequestedAt !== undefined || expected.statusReceivedAt !== undefined
  const wantsDispatch = expected.queuedAt !== undefined || expected.requestedAt !== undefined
  if (!wantsMode && !wantsClock && !wantsDispatch) return 'skip'
  let mode = 'unverified'
  let clocks = 'unverified'
  let dispatch = 'unverified'
  let sawTargeted = false
  const sameMember = (member, item) => item.memberRef === member.memberRef && item.turnRef === member.turnRef && item.taskRef === member.taskRef
  const consider = (sample, live) => {
    const bound = boundTarget(sample, expected)
    if (!bound) return
    sawTargeted = true
    if (wantsDispatch && !live) dispatch = preferProof(dispatch, dispatchProof(sample, expected))
    for (const raw of Array.isArray(sample.members) ? sample.members : []) {
      const member = projectSampleMember(raw)
      if (!member || !bound.members.some((item) => sameMember(member, item))) continue
      if (expected.requestRef && (raw.requestRef !== expected.requestRef || raw.requestEdge !== requestEdge(expected))) continue
      const admitted = !Object.hasOwn(raw, 'admission') || raw.admission === 'admitted'
      if (wantsMode && admitted && (!packageEvent || modeEvidenceCounts(sample, raw, packageEvent, expected) && connectionSinceCounts(raw, expected, packageEvent))) {
        mode = preferProof(mode, member.connectionMode === undefined ? 'unverified' : member.connectionMode === expected.connectionMode ? 'match' : 'mismatch')
      }
      if (wantsClock && !live) clocks = preferProof(clocks, clockProof(member, expected))
    }
  }
  for (const event of events) {
    if (event.hostGeneration !== host || (event.type !== 'snapshot' && event.type !== 'inventory') || !event.inventory) continue
    const clock = eventClock(event)
    if (clock === null || clock >= expected.expectAt) {
      for (const sample of targetedSamples(event.inventory)) consider(sample, false)
    }
    if (!packageEvent) continue
    for (const sample of hotEvidenceSamples(event.inventory)) {
      const emittedAt = positiveClock(sample.emittedAt)
      if (emittedAt === null || emittedAt < expected.expectAt) continue
      consider(sample, true)
    }
  }
  if (!sawTargeted) return 'unverified'
  const parts = [wantsMode ? mode : 'match', wantsClock ? clocks : 'match', wantsDispatch ? dispatch : 'match']
  if (parts.includes('timeout')) return 'timeout'
  if (parts.includes('mismatch')) return 'mismatch'
  if (parts.includes('unverified')) return 'unverified'
  return 'match'
}

function nativeEventEvidence(events, host, expected, packageEvent) {
  const packageRevision = packageRevisionOf(packageEvent)
  if (packageRevision === null || packageRevision < 1) return { reason: 'native-event-unverified' }
  const candidates = new Set()
  for (const event of events) {
    if (event.hostGeneration !== host || !event.inventory) continue
    for (const sample of hotEvidenceSamples(event.inventory)) {
      for (const member of Array.isArray(sample.members) ? sample.members : []) {
        if (member?.memberRef !== expected.memberRef || member.turnRef !== expected.turnRef
          || sample.taskRef !== expected.taskRef && member.taskRef !== expected.taskRef
          || expected.requestRef && (member.requestRef !== expected.requestRef || member.requestEdge !== requestEdge(expected))
          || !expected.requestRef && member.requestRef
          || Object.hasOwn(member, 'admission') && member.admission !== 'admitted'
          || !modeEvidenceCounts(sample, member, packageEvent, expected)
          || !connectionSinceCounts(member, expected, packageEvent)) continue
        const nativeAt = positiveClock(member.nativeEventAt)
        if (Object.hasOwn(member, 'nativeEventAt') && nativeAt === null) continue
        if (nativeAt !== null && (nativeAt < expected.expectAt
          || nativeAt >= expected.expectAt + (expected.expectAtPrecisionMs || 1))) continue
        const direction = expected.requestRef ? requestEdge(expected) === 'opened' ? 'opened' : 'closed' : ''
        candidates.add(JSON.stringify([host, expected.taskRef, expected.memberRef, expected.turnRef,
          expected.requestRef || null, direction, expected.requestRef ? null : nativeAt || sample.emittedAt]))
      }
    }
  }
  if (!candidates.size) return { reason: 'native-event-unverified' }
  if (candidates.size > 1) return { reason: 'native-event-ambiguous' }
  const keys = [`event:${[...candidates][0]}`]
  if (!expected.requestRef) keys.push(`package:${JSON.stringify([host, expected.taskRef, expected.memberRef,
    expected.turnRef, packageRevision])}`)
  return { keys }
}

function targetedSummary(inventory) {
  const sample = [...targetedSamples(inventory)].reverse()[0]
  if (!sample) return null
  const queuedAt = positiveClock(sample.queuedAt)
  const requestedAt = positiveClock(sample.requestedAt)
  const requestedOk = requestedAt !== null && (queuedAt === null || requestedAt >= queuedAt)
  const members = (Array.isArray(sample.members) ? sample.members : []).slice(0, 32).map(projectSampleMember).filter(Boolean)
  const view = {
    ...(queuedAt !== null ? { queuedAt } : {}),
    ...(requestedOk ? { requestedAt } : {}),
    ...(members.length ? { members } : {})
  }
  return Object.keys(view).length ? view : { unverified: true }
}

function inventorySummary(events, host) {
  const latest = [...events].reverse().find((event) => event.hostGeneration === host && event.inventory
    && (event.type === 'snapshot' || event.type === 'inventory'))
  if (!latest) return null
  const sample = latest.inventory.latest && typeof latest.inventory.latest === 'object' ? latest.inventory.latest : {}
  const targeted = targetedSummary(latest.inventory)
  return {
    firstReadbackAt: safeCount(latest.inventory.firstReadbackAt) ? latest.inventory.firstReadbackAt : 0,
    readCount: safeCount(sample.readCount) ? sample.readCount : null,
    totalCount: safeCount(sample.totalCount) ? sample.totalCount : null,
    coverage: typeof sample.coverage === 'string' ? sample.coverage : 'unknown',
    ...(typeof sample.stage === 'string' ? { stage: sample.stage } : {}),
    ...(safeCount(sample.durationMs) ? { durationMs: sample.durationMs } : {}),
    ...(typeof sample.disposition === 'string' ? { disposition: sample.disposition } : {}),
    ...(typeof sample.reason === 'string' ? { reason: sample.reason } : {}),
    ...(safeCount(sample.sourceGeneration) ? { sourceGeneration: sample.sourceGeneration } : {}),
    ...(safeCount(sample.readGeneration) ? { readGeneration: sample.readGeneration } : {}),
    ...(sample.listReads && ['activity', 'archive', 'index'].every(key => safeCount(sample.listReads[key]))
      ? { listReads: { activity: sample.listReads.activity, archive: sample.listReads.archive, index: sample.listReads.index } } : {}),
    ...(REF.test(sample.taskRef) ? { taskRef: sample.taskRef } : {}),
    ...(TURNS.has(sample.turn) ? { turn: sample.turn } : {}),
    ...(targeted ? { targeted } : {})
  }
}

function checkExpectedHostBuild(manifest, events) {
  const builds = snapshotsOf(events, manifest.hostGeneration).map(event =>
    compareVersions(loadedVersionIdentity(event.host), manifest.hostIdentity))
  if (builds.includes('mismatch')) return 'mismatch'
  if (!builds.length || builds.includes('unverified')) return 'unverified'
  return builds.includes('same-content') ? 'same-content' : 'match'
}

function evaluateTransitions(manifest, events, disconnectAfter = null, incompleteReplay = false, isReplay = false) {
  const hostBuild = manifest.hostIdentity ? checkExpectedHostBuild(manifest, events) : undefined
  if (hostBuild === 'mismatch' || hostBuild === 'unverified') {
    const reason = hostBuild === 'mismatch' ? 'host-build-mismatch' : 'host-build-unverified'
    return { ...pendingCheck(manifest, reason), verdict: hostBuild === 'mismatch' ? 'mismatch' : 'pending', hostBuild }
  }
  const unique = dedupeEvents(events)
  const transitions = manifest.transitions.length || manifest.hotUpdate ? checkTransitionsAgainst(manifest, unique, disconnectAfter, incompleteReplay) : {
    status: 'pass', reason: 'ok', expected: 0, timely: 0, missing: 0, timeout: 0, mismatched: 0, pending: 0,
    observed: 0, p95Ms: null, outputsMatch: true, items: []
  }
  const display = manifest.presentation ? {
    ...(manifest.presentation.main ? { main: checkSurface(manifest, unique, 'main') } : {}),
    ...(manifest.presentation.float ? { float: checkSurface(manifest, unique, 'float') } : {})
  } : null
  const roster = manifest.roster ? checkRoster(manifest, unique) : null
  const nativeTransitions = (manifest.nativeHistory || []).map(entry => ({
    ...entry, verified: true, hostGeneration: manifest.hostGeneration,
    fromAt: entry.expectAt + entry.expectAtPrecisionMs - 1
  }))
  const experience = manifest.transitions.some(transition => transition.experience)
    ? checkExperience(manifest, unique, { compareTransition, snapshotsOf, receiptItems, receiptOrder, openRevisionGap,
      nativeEventEvidence, transitionResults: transitions, nativeTransitions, nativeStateIntervals: nativeTransitions,
      loadedVersionIdentity, safeCount, disconnectAfter, incompleteReplay, isReplay }) : null
  const parts = [transitions, roster, display?.main, display?.float, experience].filter(Boolean)
  const selected = parts.find((part) => part.status === 'mismatch')
    || parts.find((part) => part.status === 'fail')
    || parts.find((part) => part.status === 'pending')
    || { status: 'pass', reason: 'ok' }
  return {
    schema: SCHEMA,
    type: 'transition-check',
    verdict: selected.status === 'fail' ? 'fail' : selected.status,
    reason: selected.reason,
    hostGeneration: manifest.hostGeneration,
    ...(hostBuild ? { hostBuild } : {}),
    expected: transitions.expected,
    timely: transitions.timely,
    ...(transitions.closedBeforePublication ? { closedBeforePublication: transitions.closedBeforePublication } : {}),
    missing: transitions.missing,
    timeout: transitions.timeout,
    ...(transitions.dispatchTimeouts ? { dispatchTimeouts: transitions.dispatchTimeouts } : {}),
    mismatched: transitions.mismatched,
    pending: transitions.pending,
    ...(manifest.hotUpdate ? { duplicates: transitions.duplicates || 0, intermediate: transitions.intermediate || 0 } : {}),
    observed: transitions.observed,
    p95Ms: transitions.p95Ms,
    p50Ms: transitions.p50Ms ?? null,
    maxMs: transitions.maxMs ?? null,
    reads: observationCounts(manifest, unique),
    capture: { deadlineMs: manifest.deadlineMs, exceeded: transitions.timeout },
    ...(transitions.slo ? { slo: transitions.slo } : {}),
    ...(transitions.groups ? { groups: transitions.groups } : {}),
    ...(transitions.segments ? { segments: transitions.segments } : {}),
    ...(inventorySummary(unique, manifest.hostGeneration) ? { inventory: inventorySummary(unique, manifest.hostGeneration) } : {}),
    ...(transitions.stages ? { stages: transitions.stages } : {}),
    outputsMatch: transitions.outputsMatch,
    ...(display ? { display } : {}),
    ...(roster ? { roster } : {}),
    ...(experience ? { experience } : {}),
    items: transitions.items
  }
}

function pendingCheck(manifest, reason) {
  const pendingReason = PENDING_REASONS.has(reason) ? reason : 'host-unavailable'
  return {
    schema: SCHEMA, type: 'transition-check', verdict: 'pending', reason: pendingReason,
    hostGeneration: manifest.hostGeneration, expected: manifest.transitions.length, timely: 0, missing: 0, timeout: 0,
    mismatched: 0, pending: manifest.transitions.length, observed: 0, p95Ms: null, outputsMatch: true,
    reads: { snapshots: 0, receipts: 0, inventory: 0 },
    ...(manifest.roster ? { roster: { status: 'pending', reason: pendingReason } } : {}),
    ...(manifest.transitions.some(transition => transition.experience)
      ? { experience: pendingExperience(manifest, pendingReason) } : {}),
    capture: { deadlineMs: manifest.deadlineMs, exceeded: 0 },
    items: manifest.transitions.map((transition) => ({
      id: transition.id, taskRef: transition.taskRef, status: 'pending', reason: pendingReason, latencyMs: null
    }))
  }
}

async function main() {
  if (args.includes('--help')) {
    process.stdout.write('Usage: node scripts/read-eypc-task-state.mjs [--watch] [--summary] [--dir=<endpoint-directory>]\n'
      + '       node scripts/read-eypc-task-state.mjs --watch --task-refs=<ref[,ref...]> [--dir=<endpoint-directory>]\n'
      + '       node scripts/read-eypc-task-state.mjs --watch --experience-capture [--capture-parts=<new-directory>] [--dir=<endpoint-directory>]\n'
      + '       node scripts/read-eypc-task-state.mjs --check-version [--dir=<endpoint-directory>]\n'
      + '       node scripts/read-eypc-task-state.mjs --check-transitions --expect=<manifest.json> [--replay=<events.ndjson|parts-directory>] [--parts=<first>-<last>] [--dir=<endpoint-directory>]\n')
    return
  }
  if (args.some((arg) => !knownArg(arg))) {
    process.stderr.write('Unknown option. Use --help.\n')
    process.exitCode = 2
    return
  }
  if (taskRefs && (!watch || summary || checkVersion || checkTransitions || taskRefs.size > MAX_TRANSITIONS
    || [...taskRefs].some(ref => !REF.test(ref)))) {
    usageError('Use --task-refs with --watch and anonymous task references.')
    return
  }
  if (experienceCapture && (!watch || summary || taskRefs || checkVersion || checkTransitions)) {
    usageError('Use --experience-capture with --watch and full snapshots.')
    return
  }
  if (capturePartsDir && (!watch || !experienceCapture)) {
    usageError('Use --capture-parts with --watch --experience-capture and a new directory.')
    return
  }
  const partRange = partsArg && /^([1-9]\d*)-([1-9]\d*)$/.exec(partsArg)
  if (partsArg && (!partRange || !replayFile || !checkTransitions)) {
    usageError('Use --parts=<first>-<last> with a segmented --replay.')
    return
  }
  if (checkVersion && (watch || summary || checkTransitions || expectFile || replayFile)) {
    usageError('Use --check-version with optional --dir only.')
    return
  }
  if (checkTransitions && (watch || summary) || checkTransitions !== Boolean(expectFile) || Boolean(replayFile) !== checkTransitions && Boolean(replayFile)) {
    usageError('Use --check-transitions only with --expect and optional --replay or --dir.')
    return
  }
  const readEndpoint = () => readTaskStateEndpoint(directory ? resolve(directory) : undefined)
  if (checkVersion) {
    const result = await checkLoadedVersion(readEndpoint)
    await write(result)
    if (!['match', 'same-content'].includes(result.status)) process.exitCode = 1
    return
  }
  if (checkTransitions) {
    let manifest
    try { manifest = readManifest(expectFile) } catch {
      usageError('Invalid transition manifest.')
      return
    }
    if (replayFile) {
      let replay
      let segmented = false
      try {
        segmented = statSync(resolve(replayFile)).isDirectory()
        if (partsArg && !segmented) {
          usageError('Use --parts only with a segmented replay directory.')
          return
        }
        replay = segmented ? readCaptureParts(replayFile, partRange
          ? { first: Number(partRange[1]), last: Number(partRange[2]) } : null,
        { schema: SCHEMA, maxBytes: MAX_REPLAY_BYTES, maxEvents: MAX_REPLAY_EVENTS,
          taskRefs: [...manifest.transitions.map(transition => transition.taskRef),
            ...(manifest.presentation?.float?.rows || []).map(row => row.taskRef),
            ...(manifest.roster?.roots || []).map(row => row.taskRef)],
          fullRevisions: manifest.roster ? [manifest.roster.packageRevision] : [] }) : readReplay(replayFile)
      } catch (error) {
        if (segmented) {
          const reason = PENDING_REASONS.has(error.code) ? error.code : 'capture-parts-gap'
          const result = pendingCheck(manifest, reason)
          if (Number.isSafeInteger(error.part)) result.capture.invalidPart = error.part
          await write(result)
          process.exitCode = 1
          return
        }
        usageError('Invalid transition replay.')
        return
      }
      if (segmented && replay.firstPart > 1) {
        const selected = replay.events.slice(1)
        if (manifest.presentation || manifest.roster || manifest.transitions.some(expected =>
          replay.firstSelectedObservedAt === null || replay.firstSelectedObservedAt >= expected.expectAt
          || !selected.some(event => event.type === 'snapshot' && event.hostGeneration === manifest.hostGeneration
            && positiveClock(event.package?.publishedAt) !== null && event.package.publishedAt < expected.expectAt))) {
          replay.incomplete = true
        }
      }
      const result = !replay.events.length && replay.unavailable
        ? pendingCheck(manifest, replay.unavailable) : evaluateTransitions(manifest, replay.events, replay.disconnectAfter,
          Boolean(replay.unavailable || replay.incomplete), true)
      if (segmented) {
        result.capture.parts = { first: replay.firstPart, last: replay.lastPart, total: replay.parts,
          status: replay.incomplete ? 'incomplete' : 'complete', projected: true,
          ...(replay.stopReason ? { stopReason: replay.stopReason } : {}) }
        if (replay.incomplete && result.verdict === 'pass') {
          result.verdict = 'pending'
          result.reason = 'capture-window-unverified'
        }
      }
      await write(result)
      if (result.verdict !== 'pass') process.exitCode = 1
      return
    }
    const { event, reason } = await readSnapshot(readEndpoint)
    const result = event ? evaluateTransitions(manifest, [event]) : pendingCheck(manifest, reason)
    await write(result)
    if (result.verdict !== 'pass') process.exitCode = 1
    return
  }
  let captureParts = null
  if (capturePartsDir) {
    try { captureParts = createCaptureParts(capturePartsDir) } catch (error) {
      usageError(error.code === 'EEXIST' ? 'Capture directory already exists.' : 'Cannot create capture directory.')
      return
    }
    const finishCapture = () => {
      try {
        captureParts.finish()
        process.exit(0)
      } catch {
        process.stderr.write('Cannot finish capture parts.\n')
        process.exit(1)
      }
    }
    process.once('SIGINT', finishCapture)
    process.once('SIGTERM', finishCapture)
  }
  const output = async (value) => {
    if (!captureParts) return write(value)
    const host = value.host && typeof value.host === 'object'
      ? Object.fromEntries(Object.entries(value.host).filter(([key]) => key !== 'sessionId')) : value.host
    try { captureParts.append({ ...value, ...(value.host ? { host } : {}), captureObservedAt: Date.now() }) } catch (error) {
      error.captureReason = error.code
      error.code = 'EYPC_CAPTURE_WRITE'
      throw error
    }
  }
  let lastFailure = ''
  let lastEvent
  const capturedHosts = new Set()
  do {
    const endpoint = readEndpoint()
    let reason = endpoint ? 'host-disconnected' : 'endpoint-unavailable'
    let receivedSnapshot = false
    if (endpoint) {
      try {
        reason = await observe(endpoint, readEndpoint, async (event) => {
          receivedSnapshot ||= event.type === 'snapshot'
          if (watch && lastEvent?.hostGeneration === event.hostGeneration && lastEvent.sequence >= event.sequence) return
          const captureStartedAt = experienceCapture && event.type === 'snapshot' && !capturedHosts.has(event.hostGeneration) ? Date.now() : null
          if (captureStartedAt) {
            if (capturedHosts.size >= 64) {
              const error = new Error('Too many capture hosts.')
              error.code = 'EYPC_CAPTURE_WRITE'
              throw error
            }
            capturedHosts.add(event.hostGeneration)
          }
          lastFailure = ''
          lastEvent = { hostGeneration: event.hostGeneration, sequence: event.sequence }
          const projected = summary ? summarize(event) : projectWatchSnapshot(event)
          await output(captureStartedAt ? { ...projected, experienceCaptureStartedAt: captureStartedAt } : projected)
        }, watch)
      } catch (error) {
        if (error.code === 'EYPC_CAPTURE_WRITE') throw error
        reason = error.message === 'host-timeout' ? 'host-timeout' : 'host-disconnected'
      }
    }
    if (!reason) return
    if (watch && receivedSnapshot && ['host-timeout', 'host-disconnected', 'watch-behind'].includes(reason)) {
      if (captureParts && lastEvent) await output({ schema: SCHEMA, type: 'unavailable', reason, ...lastEvent })
      await delay(400)
      continue
    }
    if (reason !== lastFailure) {
      if (captureParts && lastEvent) await output({ schema: SCHEMA, type: 'unavailable', reason, ...lastEvent })
      else if (!captureParts) await output({ schema: SCHEMA, type: 'unavailable', reason })
    }
    lastFailure = reason
    lastEvent = undefined
    if (watch) await delay(400)
  } while (watch)
  process.exitCode = 1
}

process.stdout.on('error', (error) => { process.exit(error.code === 'EPIPE' ? 0 : 1) })
try { await main() } catch (error) {
  if (error.code !== 'EYPC_CAPTURE_WRITE') throw error
  process.stderr.write(error.captureReason === 'capture-parts-limit'
    ? 'Capture parts reached the size or count limit. The capture is incomplete.\n'
    : 'Capture parts could not be written. The capture is incomplete.\n')
  process.exitCode = 1
}
