'use strict'

const {
  COMPANION_V7_REVISIONS,
  COMPANION_INTERACTION_KINDS_V1,
  normalizeCompanionInteractionEvidenceV1,
  normalizeCompanionInteractionSetEvidenceV1
} = require('../companion/contracts-v7.cjs')
const { codexDesktopRequestStartedAtMs } = require('./desktop-protocol.cjs')
const { compareCodexTurnOrder } = require('../companion/branch-causality.cjs')

/**
 * How the desktop plan bridge classifies a live Codex request: a stable
 * correlation identity, a best-effort timestamp, and whether the request is
 * currently waiting on the user (input or approval).
 *
 * `codexDesktopProjectedRequest`/`codexDesktopProjectedRequests` fold a raw
 * request payload against the previous observation of "the same" request —
 * matched by correlation id when the source supplies one, otherwise by
 * `(type, method, startedAt)` — so a request's `observedSequence` and
 * `startedAt` survive across repeated observations instead of resetting on
 * every poll.
 * A bounded owner lookup can revalidate an async question against a current
 * snapshot; lookup failure never decides that the question has been answered.
 *
 * `record`, `timestampMs` and `nextLiveEvidenceSequence` are injected on the
 * rollout-evidence precedent: `codexRecord`/`codexTimestampMs` are among the
 * hottest helpers in the entry, and `codexNextLiveEvidenceSequence` closes
 * over the entry's live-evidence counter, so all three stay there. `crypto`
 * is injected on the node-runtime precedent.
 */

const CODEX_DESKTOP_REQUEST_PROJECTION_REVISION = COMPANION_V7_REVISIONS.desktopRequestProjection
const OWNER_REQUEST_LIMIT = 8
const OWNER_BACKGROUND_LIMIT = 4
const OWNER_RESERVED_FOR_ACTIVITY = 2
const OWNER_SIDE_LIMIT = 4
const OWNER_QUEUE_LIMIT = 32
const OWNER_ATTEMPT_LIMIT = 1_000
const OWNER_BROADCAST_GRACE_MS = 250
const OWNER_BACKGROUND_QUEUE_MS = 1_000
const OWNER_RESPONSE_MS = 5_000
const OWNER_BACKGROUND_BACKOFF_MS = 30_000
const OWNER_ATTEMPTS_PER_SIGNATURE = 2
const PLAN_IMPLEMENTATION_METHOD = 'item/plan/requestImplementation'
const PLAN_ITEM_HISTORY_LIMIT = 400

function createCodexDesktopRequestProjection(dependencies = {}) {
  const record = dependencies.record
  const timestampMs = dependencies.timestampMs
  const nextLiveEvidenceSequence = dependencies.nextLiveEvidenceSequence
  if (typeof record !== 'function' || typeof timestampMs !== 'function' || typeof nextLiveEvidenceSequence !== 'function') {
    throw new TypeError('codex desktop request projection requires record, timestampMs and nextLiveEvidenceSequence')
  }
  const crypto = dependencies.crypto || require('node:crypto')
  const suppliedSalt = dependencies.correlationSalt
  const correlationSalt = Buffer.isBuffer(suppliedSalt) && suppliedSalt.length >= 16
    ? Buffer.from(suppliedSalt)
    : typeof suppliedSalt === 'string' && /^[a-f0-9]{32,128}$/i.test(suppliedSalt)
      ? Buffer.from(suppliedSalt, 'hex')
      : crypto.randomBytes(16)
  const ownerRefreshes = new WeakMap()
  const streamObservations = new WeakMap()
  const planItemMembers = new WeakMap()
  const pendingResolutions = new WeakMap()
  const sampledRequestEdges = new WeakMap()
  const fallbackMembers = new Map()
  const now = typeof dependencies.now === 'function' ? dependencies.now : () => Date.now()
  const startTimer = dependencies.setTimeout || setTimeout
  const stopTimer = dependencies.clearTimeout || clearTimeout

  function pendingOwnerSignature(shadow) {
    const requests = (shadow?.requests || []).filter((request) => request.asyncQuestion === true
      && request.identityExact === true
      && !['resolved', 'cancelled', 'execution-started'].includes(request.interactionState)
      && dependencies.waitingEvidenceVisible?.(shadow.waitingState, codexDesktopRequestFlag(request), request.observedSequence) !== false)
    return requests.length ? {
      value: requests.map((request) => request.observedSequence).sort((left, right) => left - right).join(','),
      observedAt: Math.max(...requests.map((request) => timestampMs(request.observedAt)))
    } : null
  }

  function recordOwnerRefresh(threadId, outcome, entry, reason) {
    dependencies.recordDiagnostic?.({ level: 'info', scope: 'task-recovery', event: 'desktop-owner-snapshot',
      provider: 'codex', taskRef: threadId, outcome,
      details: { mode: entry.mode, pendingCount: entry.shadow?.requests?.filter((request) => request.asyncQuestion).length || 0,
        ...(typeof entry.ownerMatched === 'boolean' ? { ownerMatched: entry.ownerMatched } : {}) } })
    dependencies.recordSyncStage?.(entry.parentId, outcome === 'requested' ? 'owner-requested' : 'owner-resolved', {
      outcome, turnStartedAt: entry.turnStartedAt, priority: entry.priority ? 'targeted' : 'background', reason
    }, threadId)
  }

  function coversOwnerTurn(turnStartedAt, turnId, observedStart, observedRef) {
    if (turnStartedAt && observedStart !== turnStartedAt) return observedStart > turnStartedAt
    return !turnId || observedRef === codexDesktopRequestCorrelation({ id: turnId })
  }

  function inventoryOwnerSatisfied(bridge, entry, shadow) {
    const stream = bridge.streamProtocolFor?.(entry.threadId)
    if (!shadow?.ownerClientId || shadow.ownerDisconnectedAt || stream?.available !== true
      || stream.generation !== bridge.streamGeneration || stream.ownerClientId !== shadow.ownerClientId
      || !Number.isSafeInteger(stream.trustedRevision) || stream.trustedRevision !== shadow.revision) return false
    return coversOwnerTurn(entry.turnStartedAt, entry.turnId,
      timestampMs(shadow.currentCanonicalTurn?.startedAt), shadow.currentCanonicalTurn?.turnRef)
  }

  function pendingOwnerSatisfied(bridge, entry, shadow, requestedSetRevision) {
    return entry.mode === 'pending' && shadow?.requestSetComplete === true
      && shadow.requestSetRevision > requestedSetRevision && inventoryOwnerSatisfied(bridge, entry, shadow)
  }

  function ownerDemand(bridge, entry) {
    const { threadId, parentId } = entry
    if (!bridge.inventory.has(parentId)
      || bridge.parentThreadIdFor && bridge.parentThreadIdFor(threadId) !== parentId) return null
    const context = bridge.ownerEvidenceFor ? bridge.ownerEvidenceFor(threadId, parentId) : { known: entry.known }
    const known = context?.known
    if (!known) return null
    const shadow = bridge.shadows.get(threadId) || bridge.sideShadows.get(threadId)
    const side = threadId !== parentId
    const member = context.member
    const appActivity = side ? context.appServerSide : known
    const appLive = appActivity?.appServerLiveActive === true
    const ownStatus = side ? member?.status : known.connectorStatus
    const ownTurnStatus = side ? member?.lastTurnStatus : known.connectorLastTurnStatus
    const rootStart = timestampMs(known.connectorLastTurnStartedAt)
    const rootTurnId = known.connectorLastTurnId || ''
    const directRoot = !side && known.status === 'active' && (known.lastTurnEvidence === 'turn-started' || appLive)
    const turnStartedAt = side
      ? timestampMs(appLive && context.liveTurn?.startedAt || member?.turnStartedAt)
      : timestampMs(directRoot && known.lastTurnStartedAt) || rootStart
    const turnId = side ? (appLive && context.liveTurn?.id || member?.turnId || '')
      : (directRoot && known.lastTurnId || rootTurnId)
    const parentTurn = !side || (!turnStartedAt && !turnId)
      ? [rootStart, rootTurnId, timestampMs(known.lastTurnStartedAt), known.lastTurnId] : null
    const basis = JSON.stringify([parentId, member?.spawnEdgeBasis, turnStartedAt, turnId, parentTurn])
    if (entry.mode === 'pending') {
      const pending = pendingOwnerSignature(shadow)
      if (!pending?.observedAt || now() - pending.observedAt < 20_000
        || codexDesktopRuntimeHasWaitingFlags({ activeFlags: side ? member?.activeFlags : known.connectorActiveFlags })) return null
      return { signature: `${basis}:pending:${pending.value}`, priority: 2, turnStartedAt, turnId, shadow }
    }
    const waiting = codexDesktopRuntimeHasWaitingFlags({ activeFlags: side ? member?.activeFlags : known.connectorActiveFlags })
    const currentShadow = shadow && !shadow.ownerDisconnectedAt
    if (context.machine && turnId && member?.closedSpawnTurnId === turnId && member.spawnEdgeStatus === 'closed'
      && ownStatus !== 'active' && !appLive && !waiting
      && !(currentShadow && (shadow.runtime?.type === 'active' || shadow.requests?.length
        || shadow.nativeTurnSubmissions?.some(settled => settled !== true)))) return null
    const terminal = context.terminal
    const terminalStart = timestampMs(terminal?.turnStartedAt)
    const terminalCurrent = terminalStart > 0 && coversOwnerTurn(turnStartedAt, turnId, terminalStart, terminal.turnRef)
    const ambiguous = ownStatus === 'notLoaded' && ownTurnStatus === 'interrupted' && Boolean(turnStartedAt || turnId)
    const openRollout = ambiguous && context.openRollout === true
    if (terminalCurrent && !appLive && !directRoot && !waiting
      && !(openRollout && terminal.lastTurnEvidence === 'targeted-after-exit' && terminal.lastTurnStatus === 'interrupted')
      && !(member?.activeEvidenceSequence > terminal.terminalEvidenceSequence)) return null
    const active = appLive || directRoot || ownStatus === 'active' || ownTurnStatus === 'inProgress' || openRollout
    const recoverSide = side && !active && !context.machine && !shadow
      && (entry.recoveryRequested || known.lastTurnStatus === 'completed' && bridge.sideRecoveryPending?.has(threadId))
    if (!active && !recoverSide && !ambiguous) return null
    const priority = active ? 2 : recoverSide ? 1 : 0
    return { signature: `${basis}:${priority}:${appLive ? appActivity.appServerLiveSequence || 0 : 0}`,
      priority, recoverSide, turnStartedAt, turnId, shadow }
  }

  function ownerEntryObsolete(bridge, entry) {
    if (bridge.closed || bridge.state !== 'connected' || bridge.socket !== entry.socket
      || bridge.streamGeneration !== entry.generation) return 'connection-changed'
    const current = ownerDemand(bridge, entry)
    if (!current || current.signature !== entry.signature) return 'target-changed'
    if (pendingOwnerSatisfied(bridge, entry, current.shadow, entry.requestedSetRevision)) return 'stream-current'
    if (entry.mode === 'pending' && current.shadow !== entry.shadow) return 'target-changed'
    if (entry.mode === 'inventory' && inventoryOwnerSatisfied(bridge, entry, current.shadow)) return 'stream-current'
    return ''
  }

  function discardOwnerEntry(state, entry, reason) {
    if (state.queue.get(entry.threadId) === entry) state.queue.delete(entry.threadId)
    if (entry.requestId) {
      state.pending.delete(entry.requestId)
      stopTimer(entry.timer)
    }
    entry.outcome = 'discarded'
    recordOwnerRefresh(entry.threadId, 'discarded', entry, reason)
  }

  function recoverOwnerSide(bridge, state, entry, dueAt = now()) {
    const key = `inventory:${entry.threadId}`
    const attempt = state.attempted.get(key)
    if (!entry.recoverSide || attempt?.signature !== entry.signature) return
    const current = () => ownerRefreshes.get(bridge) === state && state.attempted.get(key) === attempt
      && !ownerEntryObsolete(bridge, entry)
    delete attempt.sideRead
    if (!current()) return
    const wakeAt = dueAt > now() ? dueAt : null
    if (wakeAt != null || bridge.sideTerminalReadAvailable?.(entry.threadId) === false) {
      attempt.sideRead = { entry, wakeAt }
      return
    }
    void bridge.recoverUnloadedSideTerminal?.(entry.parentId, entry.threadId, undefined, current)
  }

  function expireOwnerResponse(bridge, state, entry) {
    if (state.pending.get(entry.requestId) !== entry) return
    state.pending.delete(entry.requestId)
    stopTimer(entry.timer)
    const reason = ownerEntryObsolete(bridge, entry)
    entry.outcome = reason ? 'discarded' : 'expired'
    recordOwnerRefresh(entry.threadId, entry.outcome, entry, reason || 'response-deadline')
    if (!reason) {
      armOwnerRetry(state, entry)
      if (!entry.priority) state.backgroundRetryAt = now() + OWNER_BACKGROUND_BACKOFF_MS
      if (entry.recoverSide) recoverOwnerSide(bridge, state, entry)
    }
    drainOwnerQueue(bridge, state)
  }

  function armOwnerRetry(state, entry) {
    const attempt = state.attempted.get(`${entry.mode}:${entry.threadId}`)
    if (!attempt || attempt.signature !== entry.signature || attempt.count >= OWNER_ATTEMPTS_PER_SIGNATURE) return
    attempt.retryAt = now() + OWNER_BACKGROUND_BACKOFF_MS
    attempt.retry = entry
  }

  function drainOwnerQueue(bridge, state) {
    if (state.draining || ownerRefreshes.get(bridge) !== state) return
    state.draining = true
    try {
      for (const attempt of state.attempted.values()) {
        const sideRead = attempt.sideRead
        if (sideRead?.wakeAt != null && sideRead.wakeAt <= now()) recoverOwnerSide(bridge, state, sideRead.entry)
        const entry = attempt.retry
        if (!entry || attempt.retryAt > now()) continue
        delete attempt.retry
        if (!ownerEntryObsolete(bridge, entry)) {
          refreshOwner(bridge, entry.threadId, entry.known, entry.mode, entry.parentId, entry.recoveryRequested)
        }
      }
      while (state.queue.size && ownerRefreshes.get(bridge) === state) {
        const at = now()
        const pending = [...state.pending.values()]
        const lowerPriorityCount = pending.filter((item) => item.priority < 2).length
        const sideCount = pending.filter((item) => item.recoverSide).length
        let entry = null
        for (const candidate of state.queue.values()) {
          const reason = at >= candidate.expiresAt ? 'queue-deadline'
            : !candidate.priority && at < state.backgroundRetryAt ? 'background-backoff' : ownerEntryObsolete(bridge, candidate)
          if (reason) { discardOwnerEntry(state, candidate, reason); continue }
          if (at < candidate.readyAt || pending.length >= OWNER_REQUEST_LIMIT
            || candidate.priority < 2 && lowerPriorityCount >= OWNER_REQUEST_LIMIT - OWNER_RESERVED_FOR_ACTIVITY
            || candidate.recoverSide && sideCount >= OWNER_SIDE_LIMIT) continue
          if (!entry || entry.priority < candidate.priority) entry = candidate
        }
        if (!entry) break
        const { threadId } = entry
        state.queue.delete(threadId)
        const requestId = crypto.randomUUID()
        entry.responseDeadline = now() + OWNER_RESPONSE_MS
        const attemptKey = `${entry.mode}:${threadId}`
        const previous = state.attempted.get(attemptKey)
        state.attempted.delete(attemptKey)
        entry.requestedSetRevision = entry.shadow?.requestSetRevision || 0
        state.attempted.set(attemptKey, {
          signature: entry.signature, mode: entry.mode, threadId, parentId: entry.parentId,
          turnStartedAt: entry.turnStartedAt, turnId: entry.turnId,
          requestedSetRevision: entry.requestedSetRevision,
          count: (previous?.signature === entry.signature ? previous.count : 0) + 1,
          retryAt: entry.responseDeadline + OWNER_BACKGROUND_BACKOFF_MS
        })
        while (state.attempted.size > OWNER_ATTEMPT_LIMIT) state.attempted.delete(state.attempted.keys().next().value)
        entry.requestId = requestId
        state.pending.set(requestId, entry)
        entry.timer = startTimer(() => expireOwnerResponse(bridge, state, entry), OWNER_RESPONSE_MS)
        entry.timer?.unref?.()
        entry.outcome = 'requested'
        recordOwnerRefresh(threadId, 'requested', entry)
        if (bridge.send({ type: 'request', method: 'thread-owner-discovery', requestId,
          sourceClientId: bridge.clientId, version: 1, params: { hostId: 'local', conversationId: threadId } })) continue
        stopTimer(entry.timer)
        state.pending.delete(requestId)
        entry.outcome = 'unavailable'
        armOwnerRetry(state, entry)
        if (!entry.priority) state.backgroundRetryAt = now() + OWNER_BACKGROUND_BACKOFF_MS
        recordOwnerRefresh(threadId, 'unavailable', entry, 'send-unavailable')
        if (entry.recoverSide) recoverOwnerSide(bridge, state, entry)
      }
    } finally {
      state.draining = false
      if (state.wakeTimer != null) stopTimer(state.wakeTimer)
      state.wakeTimer = null
      if (ownerRefreshes.get(bridge) === state) {
        const at = now()
        const deadlines = Array.from(state.queue.values(), entry => entry.readyAt > at ? entry.readyAt : entry.expiresAt)
        for (const attempt of state.attempted.values()) {
          if (attempt.sideRead?.wakeAt != null) deadlines.push(attempt.sideRead.wakeAt)
          if (attempt.retry) deadlines.push(attempt.retryAt)
        }
        if (deadlines.length) {
          const next = Math.min(...deadlines)
          state.wakeTimer = startTimer(() => drainOwnerQueue(bridge, state), Math.max(0, next - at))
          state.wakeTimer?.unref?.()
        }
      }
    }
  }

  function refreshOwner(bridge, threadId, known, mode, verifiedParentId, recoverSide = false) {
    const shadow = bridge?.shadows?.get(threadId) || bridge?.sideShadows?.get(threadId)
    const parentId = verifiedParentId || shadow?.parentThreadId || threadId
    if (bridge?.closed || bridge?.state !== 'connected' || !bridge.socket) return false
    const entry = { threadId, parentId, known, mode, recoveryRequested: recoverSide,
      socket: bridge.socket, generation: bridge.streamGeneration, outcome: 'queued' }
    const demand = ownerDemand(bridge, entry)
    Object.assign(entry, demand)
    if (!demand || mode === 'inventory' && inventoryOwnerSatisfied(bridge, entry, entry.shadow)) {
      const previous = ownerRefreshes.get(bridge)
      const removed = previous?.attempted.delete(`${mode}:${threadId}`)
      codexDesktopReconcileOwnerTarget(bridge, threadId)
      if (removed) drainOwnerQueue(bridge, previous)
      return false
    }
    let state = ownerRefreshes.get(bridge)
    if (state && (state.socket !== bridge.socket || state.generation !== bridge.streamGeneration)) {
      codexDesktopClearOwnerRefreshes(bridge)
      state = null
    }
    if (!state) {
      state = { pending: new Map(), attempted: new Map(), queue: new Map(), backgroundRetryAt: 0,
        socket: bridge.socket, generation: bridge.streamGeneration, wakeTimer: null }
      ownerRefreshes.set(bridge, state)
    }
    const attemptKey = `${mode}:${threadId}`
    const current = state.queue.get(threadId) || [...state.pending.values()].find((item) => item.threadId === threadId)
    if (current) {
      const reason = ownerEntryObsolete(bridge, current)
      if (reason) discardOwnerEntry(state, current, reason)
      else if (mode === 'pending' && current.mode === 'inventory' && !current.requestId) {
        discardOwnerEntry(state, current, 'superseded')
      } else return !current.requestId && current.mode === mode
    }
    const queueLimit = entry.priority === 2 ? OWNER_QUEUE_LIMIT : OWNER_QUEUE_LIMIT - OWNER_REQUEST_LIMIT
    const at = now()
    const attempt = state.attempted.get(attemptKey)
    if (attempt?.signature === entry.signature) {
      if (pendingOwnerSatisfied(bridge, entry, entry.shadow, attempt.requestedSetRevision)) return false
      const sideRead = attempt.sideRead
      if (sideRead && (sideRead.wakeAt == null || sideRead.wakeAt <= at)) recoverOwnerSide(bridge, state, sideRead.entry)
      if (attempt.count >= OWNER_ATTEMPTS_PER_SIGNATURE || at < attempt.retryAt) return false
    }
    if (state.queue.size >= queueLimit) return false
    if (!entry.priority && (at < state.backgroundRetryAt
      || [...state.queue.values(), ...state.pending.values()].filter((item) => !item.priority).length >= OWNER_BACKGROUND_LIMIT)) return false
    entry.readyAt = entry.priority ? at : at + OWNER_BROADCAST_GRACE_MS
    entry.expiresAt = at + (entry.priority ? OWNER_RESPONSE_MS * 2 : OWNER_BACKGROUND_QUEUE_MS)
    state.queue.set(threadId, entry)
    dependencies.recordSyncStage?.(parentId, 'owner-queued', {
      outcome: 'queued', turnStartedAt: entry.turnStartedAt, priority: entry.priority ? 'targeted' : 'background'
    }, threadId)
    drainOwnerQueue(bridge, state)
    return !['unavailable', 'discarded'].includes(entry.outcome)
  }

  function codexDesktopRefreshInventoryOwner(bridge, threadId, known, verifiedParentId, recoverSide) {
    return refreshOwner(bridge, threadId, known, 'inventory', verifiedParentId, recoverSide)
  }

  /** Revalidate evidence, never infer that plain-active or elapsed time answered it. */
  function codexDesktopRefreshPendingOwner(bridge, threadId, known) {
    return refreshOwner(bridge, threadId, known, 'pending')
  }

  function codexDesktopHandleOwnerDiscoveryResponse(bridge, message) {
    const state = ownerRefreshes.get(bridge)
    const entry = message?.type === 'response' ? state?.pending.get(message.requestId) : null
    if (!entry) return false
    if (now() >= entry.responseDeadline) {
      expireOwnerResponse(bridge, state, entry)
      return true
    }
    state.pending.delete(message.requestId)
    stopTimer(entry.timer)
    const shadow = bridge.shadows.get(entry.threadId) || bridge.sideShadows.get(entry.threadId)
    const reason = ownerEntryObsolete(bridge, entry)
    if (message.method !== 'thread-owner-discovery' || message.resultType !== 'success'
      || typeof message.handledByClientId !== 'string' || !message.handledByClientId || message.handledByClientId.length > 512
      || reason) {
      const failed = message.method === 'thread-owner-discovery' && message.resultType === 'error'
      if (!reason) {
        armOwnerRetry(state, entry)
        if (!entry.priority) state.backgroundRetryAt = now() + OWNER_BACKGROUND_BACKOFF_MS
        if (entry.recoverSide && failed && message.error === 'no-client-found') recoverOwnerSide(bridge, state, entry)
      }
      recordOwnerRefresh(entry.threadId, 'discarded', entry, reason || (failed ? 'owner-unavailable' : 'invalid-response'))
      drainOwnerQueue(bridge, state)
      return true
    }
    entry.ownerMatched = shadow?.ownerClientId === message.handledByClientId
    const sent = bridge.followAny(entry.threadId, true, [message.handledByClientId])
    armOwnerRetry(state, entry)
    recordOwnerRefresh(entry.threadId, sent ? 'targeted' : 'unavailable', entry)
    if (entry.recoverSide) recoverOwnerSide(bridge, state, entry, sent ? entry.responseDeadline : now())
    drainOwnerQueue(bridge, state)
    return true
  }

  function codexDesktopReconcileOwnerTarget(bridge, threadId, forget = false) {
    const state = ownerRefreshes.get(bridge)
    if (!state) return
    let discarded = false
    for (const entry of [...state.pending.values(), ...state.queue.values()]) {
      if (entry.threadId !== threadId && !(forget && entry.parentId === threadId)) continue
      const reason = forget ? 'target-changed' : ownerEntryObsolete(bridge, entry)
      if (!reason) continue
      discardOwnerEntry(state, entry, reason)
      discarded = true
    }
    if (forget) {
      state.attempted.delete(`inventory:${threadId}`)
      state.attempted.delete(`pending:${threadId}`)
      for (const [key, attempt] of state.attempted) if (attempt.parentId === threadId) state.attempted.delete(key)
    }
    for (const mode of ['pending', 'inventory']) {
      const key = `${mode}:${threadId}`
      const attempt = state.attempted.get(key)
      if (!attempt) continue
      const shadow = bridge.shadows.get(threadId) || bridge.sideShadows.get(threadId)
      if (mode === 'pending' ? pendingOwnerSatisfied(bridge, attempt, shadow, attempt.requestedSetRevision)
        : inventoryOwnerSatisfied(bridge, attempt, shadow)) {
        if (mode === 'inventory') state.attempted.delete(key)
        else {
          // This complete set satisfies the request while it remains trusted.
          // Losing the owner later starts a new budget, even for the same Turn.
          attempt.count = 0
          attempt.retryAt = 0
          delete attempt.retry
        }
        discarded = true
        continue
      }
      const remaining = attempt.retry || attempt.sideRead?.entry
      if (remaining && ownerEntryObsolete(bridge, remaining)) {
        state.attempted.delete(key)
        discarded = true
      }
    }
    if (discarded || forget) drainOwnerQueue(bridge, state)
  }

  function codexDesktopClearOwnerRefreshes(bridge) {
    streamObservations.delete(bridge)
    const state = ownerRefreshes.get(bridge)
    if (!state) return
    ownerRefreshes.delete(bridge)
    if (state.wakeTimer != null) stopTimer(state.wakeTimer)
    for (const entry of [...state.pending.values(), ...state.queue.values()]) discardOwnerEntry(state, entry, 'connection-changed')
  }

  function recordStreamProjection(bridge, threadId, shadow, waitingEvidenceVisible) {
    if (typeof dependencies.recordDiagnostic !== 'function') return
    let observations = streamObservations.get(bridge)
    if (!observations) { observations = new Map(); streamObservations.set(bridge, observations) }
    const details = {
      ownerRef: anonymousInteractionRef('stream-owner', shadow.ownerClientId),
      canonicalStatus: shadow.currentCanonicalTurn?.status || 'unknown',
      canonicalStartedAt: Number(shadow.currentCanonicalTurn?.startedAt) || 0,
      pendingCount: (shadow.requests || []).filter((request) => request.asyncQuestion
        && !['resolved', 'cancelled', 'execution-started'].includes(request.interactionState)).length,
      visibleCount: (shadow.requests || []).filter((request) => {
        const flag = codexDesktopRequestFlag(request)
        return flag && waitingEvidenceVisible(shadow.waitingState, flag, request.observedSequence)
      }).length,
      inputClearSequence: Number(shadow.waitingState?.inputClearSequence) || 0
    }
    const fingerprint = JSON.stringify(details)
    if (observations.get(threadId) === fingerprint) return
    observations.delete(threadId)
    observations.set(threadId, fingerprint)
    while (observations.size > 1_000) observations.delete(observations.keys().next().value)
    dependencies.recordDiagnostic({ level: 'debug', scope: 'task-evidence', event: 'desktop-stream-projection',
      provider: 'codex', taskRef: threadId, outcome: 'observed', details: { ...details, streamRevision: Number(shadow.revision) || 0 } })
  }

  function anonymousInteractionRef(...parts) {
    const hash = crypto.createHash('sha256')
      .update(correlationSalt)
      .update('\0interaction-v1')
    for (const part of parts) hash.update('\0').update(String(part || ''))
    return hash.digest('hex').slice(0, 32)
  }

  function fallbackMember(taskKey, parentTaskKey) {
    let member = fallbackMembers.get(taskKey)
    if (!member) {
      member = { parentTaskKey, branches: new Map(), nativeRevision: 0, nativeTurnEpoch: 0 }
      fallbackMembers.set(taskKey, member)
    }
    return member
  }

  // The independent stdio reader observes requests but never answers them.
  // Bind to the admitted member and to its live Turn before accepting an id.
  // Only anonymous edges survive this function. The existing member store
  // is cleared with inventory removal and process/session replacement.
  function observeServerRequest(message, context) {
    const params = record(message.params)
    const closing = message.method === 'serverRequest/resolved'
    const kind = closing ? '' : codexDesktopRequestKind(message)
    const name = message.method.toLowerCase()
    const legacy = legacyApproval(name)
    const memberScoped = legacy || name === 'mcpserver/elicitation/request' && params.turnId === null
    if (!closing && !kind) return false
    const threadId = legacy ? params.conversationId ?? params.threadId : params.threadId
    if (!context.validThreadId(threadId) || params.conversationId != null && params.conversationId !== threadId) return true
    const bridge = context.bridge()
    const correlation = codexDesktopRequestCorrelation(closing ? { id: params.requestId } : message)
    const turnRef = typeof params.turnId === 'string' ? codexDesktopRequestCorrelation({ id: params.turnId }) : ''
    const method = typeof params.requestMethod === 'string' ? params.requestMethod.slice(0, 120) : ''
    if (params.turnId != null && !turnRef) return true
    if (closing) {
      if (correlation) bridge.resolveServerRequest(threadId, correlation, { turnRef, method })
      else bridge.scheduleWaitingEdgeRefresh(threadId)
    }
    if (!correlation) return true
    const parent = bridge.parentThreadIdFor(threadId)
    const known = context.inventory.get(parent)
    if (!known?.key || context.external?.isExternalThreadId?.(threadId)) return true
    const root = parent === threadId
    const sideTurn = !root && context.sideActivity(parent, threadId)?.turn
    const current = root ? known.lastTurnId : sideTurn?.id
    const running = (root ? known.lastTurnStatus : sideTurn?.status) === 'inProgress'
    if (!current || !running && !closing
      || params.turnId != null && params.turnId !== current
      || !closing && !turnRef && !(memberScoped && (root ? known.appServerLiveActive : sideTurn))) return true
    const key = root ? known.key : 'codex-child:' + context.privateBranchRef(parent, threadId)
    // A full Desktop owner (when supplied by an older host) already
    // contributes its own instances. Do not count its echo on a second lane.
    const shadow = root ? bridge.shadows.get(threadId) : bridge.sideShadows.get(threadId)
    if (!closing && shadow && !shadow.ownerDisconnectedAt && shadow.requests?.some(request =>
      request.identityExact && request.correlation === correlation && (!turnRef || request.requestTurnRef === turnRef))) return true
    const member = fallbackMember(key, known.key)
    if (member.parentTaskKey !== known.key) return true
    const scope = codexDesktopRequestCorrelation({ id: current })
    const requests = member.serverRequests ||= new Map()
    const id = scope + ':' + correlation
    const previous = requests.get(id)
    // Completion closes synchronous work. An outstanding non-blocking
    // question can still receive its own answer after this Turn has ended.
    if (!running && (!previous || previous.blocking)) return true
    // The native resolved notification normally has no Turn. Never
    // spend an ambiguous terminal on the latest use of a recycled id.
    if (closing && !turnRef && [...requests].some(([key, edge]) =>
      edge.turnRef !== scope && key.endsWith(':' + correlation))) return true
    if (closing && previous && method && method !== previous.method) return true
    if (previous && (!closing || previous.requestEdge !== 'opened')) return true
    if (!previous && closing && !turnRef) return true
    if (requests.size >= 256 && !previous) {
      const expired = [...requests].find(([, edge]) => edge.turnRef !== scope || edge.requestEdge !== 'opened')
      if (!expired) return true
      requests.delete(expired[0])
    }
    requests.set(id, previous ? { ...previous, requestEdge: 'resolved' } : {
      turnRef: scope, requestRef: anonymousInteractionRef('stdio-request', key, scope, correlation),
      method: closing ? method : message.method, requestEdge: closing ? 'resolved' : 'opened',
      blocking: !(name === 'item/tool/requestuserinput' && params.isBlocking === false), kind, at: now()
    })
    if (closing && previous?.blocking && root && known.statusAuthority === 'app-server-live') {
      // A summary flag echoes the concrete request. Clear only that class
      // and only after the last matching waiter in this member has gone.
      const flag = previous.kind === 'approval' ? 'waitingOnApproval' : 'waitingOnUserInput'
      if (![...requests.values()].some(edge => edge.turnRef === scope && edge.blocking
        && edge.requestEdge === 'opened' && (edge.kind === 'approval') === (previous.kind === 'approval'))) {
        for (const field of ['activeFlags', 'connectorActiveFlags', 'rolloutFallbackActiveFlags']) {
          if (known[field]?.includes(flag)) known[field] = known[field].filter(value => value !== flag)
        }
        if (!known.activeFlags?.length) delete known.waitingSince
        if (!known.connectorActiveFlags?.length) delete known.connectorWaitingSince
      }
    }
    if (previous || !closing) context.emit([known], false)
    return true
  }

  function liveServerEdges(taskKey, turnRef) {
    const requests = fallbackMembers.get(taskKey)?.serverRequests
    if (!requests || !turnRef) return []
    return [...requests.values()].filter(edge => edge.turnRef === turnRef && edge.kind)
  }

  function activityWithRequests(value, ids, trackers, cache) {
    if (value?.lastTurnStatus !== 'inProgress' || !value.lastTurnId || value.readStateOnly
      || value.status !== 'active' || value.statusAuthority === 'desktop-live') return null
    const tracker = trackers.get(ids.get(value.key))
    const input = tracker && !tracker.parentThreadId && cache.get(tracker.candidate)
    const pending = input?.turnId === value.lastTurnId && input.pending && input.blockingQuestionEdges?.some(edge =>
      edge.turnId === value.lastTurnId && edge.state === 'opened' && edge.at >= (value.lastTurnStartedAt || 0))
    const requests = fallbackMembers.get(value.key)?.serverRequests
    if (!pending && !requests?.size) return null
    let open = pending
    const flags = new Set(value.activeFlags)
    let since = value.waitingSince || (pending && input.waitingSince) || 0
    if (pending) flags.add('waitingOnUserInput')
    if (requests) for (const edge of liveServerEdges(value.key, codexDesktopRequestCorrelation({ id: value.lastTurnId }))) {
      if (edge.requestEdge !== 'opened') continue
      open = true
      flags.add(edge.kind === 'approval' ? 'waitingOnApproval' : 'waitingOnUserInput')
      since ||= edge.at
    }
    return open ? { ...value, activeFlags: [...flags], waitingSince: since } : null
  }

  function codexDesktopClearFallbackInteractions(taskKey) {
    return fallbackMembers.delete(taskKey)
  }

  function codexDesktopResetFallbackInteractions() {
    fallbackMembers.clear()
  }

  function projectQuestionCard(member, value, requestSet, interactions) {
    if (value.turnRef && (member.questionTurn || value.questionCardRef)) {
      const turn = { causalDomain: 'codex-member-question', causalKey: value.turnRef,
        turnPredecessorKey: value.turnPredecessorRef, turnStartedAt: value.turnEpoch,
        turnStartedAtPrecisionMs: value.turnStartedAtPrecisionMs }
      const order = member.questionTurn ? compareCodexTurnOrder(member.questionTurn, turn) : 'newer'
      if (order === 'newer') {
        if (member.question) {
          const sequence = nextLiveEvidenceSequence()
          interactions.push({ ...member.question, state: 'resolved', sequence, requestSetRevision: sequence,
            authority: 'provider-live' })
          member.question = null
        }
        member.questionTurn = turn
      }
      if ((order === 'newer' || order === 'same') && value.questionCardRef && !member.question) {
        const sequence = nextLiveEvidenceSequence()
        member.question = {
          revision: COMPANION_V7_REVISIONS.interaction, provider: 'codex',
          taskKey: value.taskKey, branchRef: value.branchRef,
          interactionRef: anonymousInteractionRef('question-card', value.taskKey, value.turnRef, value.questionCardRef),
          kind: 'user-input', state: 'opened', sequence, turnEpoch: value.turnEpoch, requestSetRevision: sequence,
          authority: 'provider-snapshot', exact: true
        }
      }
    }
    if (member.question) {
      interactions.push({ ...member.question, requestSetRevision: requestSet?.requestSetRevision
        || Math.max(member.nativeRevision, member.question.requestSetRevision) })
    }
  }

  function asyncQuestionInstanceRef(threadId, turnRef, correlation) {
    return anonymousInteractionRef('codex-async-question', threadId, turnRef, correlation)
  }

  function codexDesktopRolloutQuestionEvidence(threadId, edges, currentTurnRef, previous = []) {
    if (!threadId || !Array.isArray(edges)) return []
    const edgeKey = edge => JSON.stringify([edge.turnId, edge.callId, edge.blocking === true, edge.exec === true, edge.slot, edge.state])
    const prior = new Set(previous.map(edgeKey))
    const evidence = []
    for (const edge of edges) {
      if (prior.has(edgeKey(edge))) continue
      const { turnId, callId, slot, state } = edge
      const blocking = edge.blocking === true
      if ((!blocking && (!Number.isSafeInteger(slot) || slot < 0)) || !['opened', 'resolved', 'cancelled'].includes(state)) continue
      const turnRef = codexDesktopRequestCorrelation({ id: turnId })
      const itemRef = codexDesktopRequestCorrelation({ id: callId })
      if (!turnRef || !itemRef || currentTurnRef && currentTurnRef !== turnRef) continue
      if (blocking) {
        evidence.push({ turnRef, requestRef: anonymousInteractionRef(edge.exec ? 'codex-exec-input' : 'codex-side-input', threadId, turnRef, itemRef),
          requestEdge: state, blocking: true })
        continue
      }
      const correlation = codexDesktopRequestCorrelation({ id: `async:${itemRef}:${slot}` })
      evidence.push({ turnRef, requestRef: asyncQuestionInstanceRef(threadId, turnRef, correlation), requestEdge: state,
        ...(state === 'opened' && edge.executionContinued === true ? { executionContinued: true } : {}) })
    }
    return evidence
  }

  function codexDesktopAsyncQuestionAnswers(threadId, shadow) {
    if (!threadId) return []
    const evidence = []
    const seen = new Set()
    const settlements = [
      ...(Array.isArray(shadow?.asyncQuestionAnswers) ? shadow.asyncQuestionAnswers : []),
      ...(Array.isArray(shadow?.asyncQuestionFinalizations) ? shadow.asyncQuestionFinalizations : [])
    ]
    for (const answer of settlements) {
      if (typeof answer?.turnRef !== 'string' || !answer.turnRef || typeof answer.correlation !== 'string' || !answer.correlation) continue
      const requestRef = asyncQuestionInstanceRef(threadId, answer.turnRef, answer.correlation)
      const key = `${answer.turnRef}\0${requestRef}`
      if (seen.has(key)) continue
      seen.add(key)
      evidence.push({ turnRef: answer.turnRef, requestRef, ...(answer.state === 'cancelled' ? { state: 'cancelled' } : {}) })
    }
    return evidence
  }

  function codexDesktopSideQuestionEdges(context, shadow, input) {
    const { side, parentThreadId, turnFields } = context || {}
    const turn = side?.latestTurn
    if (!parentThreadId || side?.parentThreadId !== parentThreadId || !side.verifiedAttachedParent
      || side.verifiedAttachedParent !== side.nativeAttachedParent || !turn?.id || turn.id !== input?.turnId
      || !turn.startedAt || !Array.isArray(input.blockingQuestionEdges)) return []
    const runtime = input.runtime
    const live = !turn.interruptedAt && !turn.completedAt && (!shadow?.ownerClientId || shadow.ownerDisconnectedAt)
      && !['completed', 'failed'].includes(turnFields?.lastTurnStatus)
      && !(turnFields?.lastTurnStatus === 'interrupted' && turnFields.terminalAt)
      && (turn.status === 'inProgress' || turn.status === 'interrupted' && side.status === 'notLoaded'
        && runtime?.phase === 'active' && runtime.turnId === turn.id && !runtime.turnOrderUnclear)
      && !(runtime?.turnId === turn.id && ['completed', 'interrupted', 'failed'].includes(runtime.phase))
    return input.blockingQuestionEdges.filter(edge => edge.turnId === turn.id && edge.at >= turn.startedAt
      && edge.blocking === true && (edge.state !== 'opened' || live))
  }

  function codexDesktopQuestionEvidence(threadId, shadow, input, turnRef, context) {
    const desktopScoped = shadow?.requestScope?.turnRef === turnRef && !shadow.ownerDisconnectedAt
    const rolloutScoped = codexDesktopRequestCorrelation({ id: input?.turnId }) === turnRef
    const desktopCoverage = desktopScoped ? shadow.asyncQuestionCoverage : undefined
    const rolloutCovered = rolloutScoped ? input?.asyncQuestionCovered : undefined
    const revision = Math.max(desktopScoped ? Number(shadow.asyncQuestionCoverageRevision) || 0 : 0,
      desktopScoped ? Number(shadow.requestClassificationRevision) || 0 : 0,
      rolloutScoped ? Number(input?.requestCoverageRevision) || 0 : 0)
    const incomplete = desktopScoped && Boolean(shadow.requestCoverageReason)
      || desktopCoverage === 'partial' || desktopCoverage !== 'complete' && (
      rolloutCovered === false || desktopCoverage === 'unverified' && rolloutCovered !== true)
    const rolloutQuestionEdges = rolloutScoped ? codexDesktopRolloutQuestionEvidence(threadId, input?.asyncQuestionEdges, turnRef) : []
    const fields = context?.turnFields
    const clearBlockingQuestions = fields && (['completed', 'failed'].includes(fields.lastTurnStatus)
      || fields.lastTurnStatus === 'interrupted' && fields.terminalAt > 0
      || desktopScoped && shadow.requestSetComplete === true && !!shadow.ownerClientId)
    if (rolloutScoped && context) {
      const blocking = context.root
        ? input?.blockingQuestionEdges?.filter(edge => edge.turnId === input.turnId && edge.blocking
          && (!fields.turnStartedAt || edge.at >= fields.turnStartedAt)
          && (edge.state !== 'opened' || input.pending && !clearBlockingQuestions && !shadow?.ownerClientId))
        : codexDesktopSideQuestionEdges(context, shadow, input)
      if (blocking?.length) rolloutQuestionEdges.push(...codexDesktopRolloutQuestionEvidence(threadId, blocking, turnRef))
    }
    if (context?.taskKey) {
      for (const edge of liveServerEdges(context.taskKey, turnRef)) {
        const { requestRef, requestEdge, kind, blocking } = edge
        rolloutQuestionEdges.push({ turnRef, requestRef, requestEdge, kind, blocking })
      }
    }
    const desktopQuestionAnswers = desktopScoped ? codexDesktopAsyncQuestionAnswers(threadId, shadow) : []
    return {
      ...(revision ? { requestCoverageIncomplete: incomplete, requestCoverageRevision: revision } : {}),
      ...(rolloutQuestionEdges.length ? { rolloutQuestionEdges } : {}),
      ...(clearBlockingQuestions ? { clearBlockingQuestions: true } : {}),
      ...(desktopQuestionAnswers.length ? { desktopQuestionAnswers } : {})
    }
  }

  function rememberDesktopAnswer(member, answer) {
    const requestRef = typeof answer?.requestRef === 'string' && answer.requestRef.length > 0 && answer.requestRef.length <= 128
      ? answer.requestRef : ''
    const turnRef = typeof answer?.turnRef === 'string' && answer.turnRef.length > 0 && answer.turnRef.length <= 128
      ? answer.turnRef : ''
    if (!requestRef || !turnRef) return
    const answers = member.desktopAnswers ||= new Map()
    const previous = answers.get(requestRef)
    if (previous && previous.turnRef !== turnRef) answers.set(requestRef, { turnRef: previous.turnRef, conflict: true })
    else if (!previous) answers.set(requestRef, { turnRef, conflict: false,
      state: answer.state === 'cancelled' ? 'cancelled' : 'resolved' })
  }

  // Distinguish a non-blocking Question from synchronous input all the way
  // to the kernel. Bind it to the same anonymous member/Turn as the activity.
  function asyncExecution(taskKey, turnRef, continued) {
    const asyncTurnKey = turnRef && dependencies.causalKey?.('codex', taskKey, turnRef)
    return asyncTurnKey ? { asyncTurnKey, ...(continued === true ? { executionContinued: true } : {}) } : {}
  }

  function projectRolloutQuestions(member, value, requestSet, interactions) {
    const edges = Array.isArray(value.rolloutQuestionEdges) ? value.rolloutQuestionEdges : []
    const desktopAnswers = Array.isArray(value.desktopQuestionAnswers) ? value.desktopQuestionAnswers : []
    if (!member.rolloutQuestions && !edges.length && !desktopAnswers.length) return
    const entries = member.rolloutQuestions ||= new Map()
    const rolloutTurns = member.rolloutQuestionTurns ||= new Map()
    const answers = member.desktopAnswers ||= new Map()
    for (const answer of desktopAnswers) rememberDesktopAnswer(member, answer)
    const turn = { causalDomain: 'codex-member-question', causalKey: value.turnRef,
      turnPredecessorKey: value.turnPredecessorRef, turnStartedAt: value.turnEpoch,
      turnStartedAtPrecisionMs: value.turnStartedAtPrecisionMs }
    const order = value.turnRef
      ? member.rolloutQuestionTurn ? compareCodexTurnOrder(member.rolloutQuestionTurn, turn) : 'newer'
      : 'unknown'
    if (order === 'newer') {
      for (const [key, entry] of entries) {
        if (entry.state === 'opened') entries.set(key, { ...entry, state: 'resolved', sequence: nextLiveEvidenceSequence() })
      }
      member.rolloutQuestionTurn = turn
    }
    if (order === 'newer' || order === 'same') {
      if (value.clearBlockingQuestions && member.serverRequests) {
        for (const edge of member.serverRequests.values()) {
          if (edge.turnRef === value.turnRef && edge.blocking && edge.requestEdge === 'opened') edge.requestEdge = 'cancelled'
        }
      }
      for (const edge of edges) {
        const previous = entries.get(edge.requestRef)
        if (edge.turnRef !== value.turnRef || previous && previous.state !== 'opened') continue
        if (previous && edge.requestEdge === 'opened') {
          if (!edge.blocking && edge.executionContinued && previous.asyncTurnKey && !previous.executionContinued
            && rolloutTurns.get(edge.requestRef) === edge.turnRef) {
            entries.set(edge.requestRef, { ...previous, executionContinued: true })
          }
          continue
        }
        const knownTurn = rolloutTurns.get(edge.requestRef)
        if (knownTurn && knownTurn !== edge.turnRef) {
          answers.set(edge.requestRef, { turnRef: knownTurn, conflict: true })
          continue
        }
        if (edge.turnRef) rolloutTurns.set(edge.requestRef, edge.turnRef)
        if (edge.blocking) (member.blockingQuestions ||= new Set()).add(edge.requestRef)
        entries.set(edge.requestRef, {
          revision: COMPANION_V7_REVISIONS.interaction, provider: 'codex',
          taskKey: value.taskKey, branchRef: value.branchRef, interactionRef: edge.requestRef,
          kind: edge.kind || 'user-input', state: edge.requestEdge, sequence: nextLiveEvidenceSequence(), turnEpoch: value.turnEpoch,
          ...(!edge.blocking && edge.requestEdge === 'opened'
            ? asyncExecution(value.taskKey, edge.turnRef, edge.executionContinued) : {}),
          authority: 'provider-snapshot', exact: true
        })
      }
      for (const [key, entry] of entries) {
        if (value.clearBlockingQuestions && member.blockingQuestions?.has(key)
          && rolloutTurns.get(key) === value.turnRef && entry.state === 'opened') {
          entries.set(key, { ...entry, state: 'cancelled', sequence: nextLiveEvidenceSequence() })
          continue
        }
        const answer = answers.get(key)
        const rolloutTurn = rolloutTurns.get(key)
        if (!answer || answer.conflict || entry.state !== 'opened' || !rolloutTurn) continue
        if (answer.turnRef !== rolloutTurn || answer.turnRef !== value.turnRef) {
          if (answer.turnRef !== rolloutTurn) answers.set(key, { turnRef: rolloutTurn, conflict: true })
          continue
        }
        entries.set(key, {
          ...entry, state: answer.state, sequence: nextLiveEvidenceSequence(),
          authority: 'provider-live', exact: true
        })
      }
    }
    for (const [key, entry] of entries) {
      const index = interactions.findIndex((item) => item.taskKey === value.taskKey
        && item.branchRef === value.branchRef && item.interactionRef === key)
      const native = interactions[index]
      if (native && native.state !== 'opened') {
        entries.set(key, native)
        continue
      }
      const revision = requestSet?.requestSetRevision || Math.max(member.nativeRevision, entry.sequence)
      if (!native) interactions.push({ ...entry, requestSetRevision: revision })
      else if (entry.state === 'opened' && entry.executionContinued && entry.asyncTurnKey === native.asyncTurnKey) {
        interactions[index] = { ...native, executionContinued: true }
      } else if (entry.state !== 'opened') interactions[index] = { ...entry,
        sequence: Math.max(entry.sequence, native.sequence), requestSetRevision: revision }
    }
    for (const [key, entry] of entries) {
      if (entries.size <= 256) break
      if (entry.state !== 'opened') {
        entries.delete(key)
        member.blockingQuestions?.delete(key)
      }
    }
  }

  function codexDesktopProjectFallbackInteractions(input = {}) {
    const source = record(input)
    const parentTaskKey = typeof source.parentTaskKey === 'string' ? source.parentTaskKey : ''
    if (!parentTaskKey || parentTaskKey.length > 256 || /[\r\n\0]/.test(parentTaskKey)) {
      return { interactions: [], interactionSets: [], requestSetRevision: 0 }
    }
    const native = record(source.nativeEvidence)
    const interactions = []
    const invalidMembers = new Set()
    const nativeRequestsKnown = Array.isArray(native.interactions)
    for (const value of nativeRequestsKnown ? native.interactions : []) {
      const interaction = normalizeCompanionInteractionEvidenceV1(value, 'codex')
      if (interaction) interactions.push(interaction)
      else invalidMembers.add(typeof value?.taskKey === 'string' ? value.taskKey : '')
    }
    const completeSets = new Map()
    const nativeSets = new Map()
    if (nativeRequestsKnown && (native.health === undefined || native.health === 'ready')
      && !invalidMembers.has('')) {
      for (const [sets, byMember] of [[native.interactionSets, completeSets], [native.nativeRequestSets, nativeSets]]) {
        for (const value of Array.isArray(sets) ? sets : []) {
          const requestSet = normalizeCompanionInteractionSetEvidenceV1(value, 'codex')
          if (!requestSet || invalidMembers.has(requestSet.taskKey)) continue
          const member = fallbackMember(requestSet.taskKey, parentTaskKey)
          if (member.parentTaskKey !== parentTaskKey) continue
          if (requestSet.requestSetRevision < member.nativeRevision
            || requestSet.requestSetRevision > member.nativeRevision
              && [...member.branches.values()].some((branch) => [...branch.instances.values()]
              .some((interaction) => interaction.state === 'opened'
                && interaction.sequence > requestSet.requestSetRevision))) continue
          const previous = byMember.get(requestSet.taskKey)
          if (!previous || requestSet.requestSetRevision > previous.requestSetRevision) {
            byMember.set(requestSet.taskKey, requestSet)
          }
        }
      }
    }
    // Verified native coverage can replace coarse waits for its member.
    // Whole-member coverage is tracked separately for the V7 request set.
    const handoffSets = new Map([...nativeSets, ...completeSets].filter(([taskKey, requestSet]) => (
      requestSet.requestSetRevision > fallbackMember(taskKey, parentTaskKey).nativeRevision
    )))
    const members = (Array.isArray(source.members) ? source.members : []).map(record)
      .filter((member) => typeof member.taskKey === 'string' && member.taskKey.length > 0
        && member.taskKey.length <= 256 && !/[\r\n\0]/.test(member.taskKey)
        && (member.branchRef === undefined || typeof member.branchRef === 'string'
          && member.branchRef.length > 0 && member.branchRef.length <= 128 && !/[\r\n\0]/.test(member.branchRef)))
      .map((member) => ({
        ...member,
        branchRef: member.branchRef || 'root',
        turnEpoch: timestampMs(member.turnEpoch) || 0,
        waitingSince: timestampMs(member.waitingSince) || 0
      }))
    function retire(branch, clearSequence = 0, keepKinds) {
      for (const [key, interaction] of branch.instances) {
        if (interaction.state !== 'opened' || clearSequence && clearSequence <= interaction.sequence
          || keepKinds?.includes(interaction.kind)) continue
        const sequence = clearSequence || nextLiveEvidenceSequence()
        const terminal = { ...interaction, state: 'resolved', sequence, requestSetRevision: sequence,
          authority: 'provider-live', exact: true }
        branch.instances.set(key, terminal)
        if (keepKinds) continue
        const boundary = branch.closedBoundary
        if (!boundary || branch.turnEpoch > boundary.turnEpoch
          || branch.turnEpoch === boundary.turnEpoch && branch.waitingSince > boundary.waitingSince) {
          branch.closedBoundary = { turnEpoch: branch.turnEpoch, waitingSince: branch.waitingSince }
        }
      }
    }
    for (const value of members) {
      const member = fallbackMember(value.taskKey, parentTaskKey)
      if (member.parentTaskKey !== parentTaskKey) continue
      projectQuestionCard(member, value, completeSets.get(value.taskKey), interactions)
      projectRolloutQuestions(member, value, completeSets.get(value.taskKey), interactions)
      // Priority selects a display phase, never the membership of the request
      // set. A coarse flag fills a gap only when no exact instance owns it.
      const kinds = COMPANION_INTERACTION_KINDS_V1.includes(value.kind) ? [value.kind] : []
      if (value.kind === 'approval' && value.activeFlags?.includes('waitingOnUserInput')) kinds.push('user-input')
      value.uncovered = kinds.filter(kind => !interactions.some(item => item.taskKey === value.taskKey
        && item.branchRef === value.branchRef && item.state === 'opened' && item.kind === kind
        && !item.asyncTurnKey && (!item.turnEpoch || !value.turnEpoch || item.turnEpoch === value.turnEpoch)))
      if (!value.kind && Number.isSafeInteger(value.clearSequence) && value.clearSequence > 0) {
        const branch = member.branches.get(value.branchRef)
        if (branch && value.turnEpoch >= branch.turnEpoch) retire(branch, value.clearSequence)
      }
      if (!COMPANION_INTERACTION_KINDS_V1.includes(value.kind) && !handoffSets.has(value.taskKey)) continue
      let branch = member.branches.get(value.branchRef)
      if (!branch) {
        branch = { turnEpoch: 0, waitingSince: 0, closedBoundary: member.nativeRevision
          ? { turnEpoch: member.nativeTurnEpoch || Number.MAX_SAFE_INTEGER, waitingSince: Number.MAX_SAFE_INTEGER }
          : null, instances: new Map() }
        member.branches.set(value.branchRef, branch)
      }
      if (value.turnEpoch < branch.turnEpoch
        || value.turnEpoch === branch.turnEpoch && value.waitingSince < branch.waitingSince) continue
      if (value.turnEpoch > branch.turnEpoch || value.waitingSince > branch.waitingSince) retire(branch)
      else if (value.kind) retire(branch, 0, value.uncovered)
      branch.turnEpoch = value.turnEpoch
      branch.waitingSince = value.waitingSince
    }
    for (const [taskKey, requestSet] of handoffSets) {
      const member = fallbackMember(taskKey, parentTaskKey)
      member.nativeRevision = requestSet.requestSetRevision
      member.nativeTurnEpoch = Math.max(member.nativeTurnEpoch,
        ...interactions.filter((value) => value.taskKey === taskKey).map((value) => value.turnEpoch),
        ...[...member.branches.values()].map((branch) => branch.turnEpoch))
      for (const branch of member.branches.values()) {
        const boundary = branch.closedBoundary
        if (!boundary || branch.turnEpoch > boundary.turnEpoch
          || branch.turnEpoch === boundary.turnEpoch && branch.waitingSince > boundary.waitingSince) {
          branch.closedBoundary = { turnEpoch: branch.turnEpoch, waitingSince: branch.waitingSince }
        }
        retire(branch)
      }
    }
    for (const value of members) {
      if (!COMPANION_INTERACTION_KINDS_V1.includes(value.kind) || handoffSets.has(value.taskKey)) continue
      const member = fallbackMember(value.taskKey, parentTaskKey)
      if (member.parentTaskKey !== parentTaskKey) continue
      const branch = member.branches.get(value.branchRef)
      if (value.turnEpoch !== branch.turnEpoch || value.waitingSince !== branch.waitingSince) continue
      const boundary = branch.closedBoundary
      if (boundary && (value.turnEpoch < boundary.turnEpoch
        || value.turnEpoch === boundary.turnEpoch && value.waitingSince <= boundary.waitingSince)) continue
      for (const kind of value.uncovered) {
        const instanceKey = JSON.stringify([value.turnEpoch, value.waitingSince, kind])
        if (branch.instances.has(instanceKey)) continue
        const sequence = nextLiveEvidenceSequence()
        branch.instances.set(instanceKey, {
          revision: COMPANION_V7_REVISIONS.interaction, provider: 'codex',
          taskKey: value.taskKey, branchRef: value.branchRef,
          interactionRef: anonymousInteractionRef('fallback-v1', value.taskKey, value.branchRef, instanceKey, sequence),
          kind, state: 'opened', sequence, turnEpoch: value.turnEpoch,
          requestSetRevision: sequence,
          authority: value.authority === 'provider-live' ? 'provider-live' : 'provider-snapshot',
          exact: value.exact === true
        })
      }
    }
    for (const member of fallbackMembers.values()) {
      if (member.parentTaskKey !== parentTaskKey) continue
      for (const branch of member.branches.values()) {
        for (const interaction of branch.instances.values()) {
          interactions.push({ ...interaction })
        }
      }
    }
    const interactionSets = [...completeSets.values()]
    return {
      interactions,
      interactionSets,
      requestSetRevision: Math.max(0,
        ...interactions.flatMap((value) => [value.sequence, value.requestSetRevision]),
        ...interactionSets.map((value) => value.requestSetRevision))
    }
  }

  function codexDesktopRequestTimestamp(value) {
    const source = record(value)
    const params = record(source.params)
    return codexDesktopRequestStartedAtMs(params.startedAtMs)
      || codexDesktopRequestStartedAtMs(source.startedAtMs)
      || timestampMs(source.startedAt)
      || timestampMs(source.createdAt)
      || timestampMs(source.timestamp)
      || timestampMs(params.startedAt)
      || timestampMs(params.createdAt)
      || timestampMs(params.timestamp)
  }

  function codexDesktopRequestCorrelation(value) {
    const source = record(value)
    // serverRequest/resolved names the envelope id. Tool, callback, item
    // and MCP elicitation ids belong to different namespaces.
    if (source.requestId != null && source.id != null && source.requestId !== source.id) return ''
    const identity = source.requestId ?? source.id
    if (!(typeof identity === 'string' && identity.length > 0 && identity.length <= 512)
      && !Number.isSafeInteger(identity)) return ''
    const hash = crypto.createHash('sha256')
    if (typeof identity === 'number') hash.update('codex-integer-request-id\0')
    return hash
      .update(correlationSalt)
      .update('\0')
      .update(String(identity))
      .digest('hex')
      .slice(0, 32)
  }

  function legacyApproval(method) {
    return method === 'execcommandapproval' || method === 'applypatchapproval'
  }

  function standaloneElicitation(request) {
    return request.method?.toLowerCase() === 'mcpserver/elicitation/request' && !request.nativeTurnRef
  }

  function requestIdentity(source) {
    const params = record(source.params)
    const type = typeof source.type === 'string' ? source.type.slice(0, 80) : ''
    const method = typeof source.method === 'string' ? source.method.slice(0, 120) : ''
    const name = method.toLowerCase()
    const member = legacyApproval(name) ? params.conversationId ?? params.threadId : params.threadId
    const turn = name === 'mcpserver/elicitation/request' && params.turnId === null
      ? null : params.turnId || source.turnId
    const ref = id => typeof id === 'string' ? codexDesktopRequestCorrelation({ id }) : ''
    const nativeMemberRef = ref(member)
    // A retry can keep the item id but receive a new approval callback.
    // This discriminator prevents replay of an old terminal. It cannot
    // by itself establish the id of a server request.
    const callbackRef = name === 'item/commandexecution/requestapproval' || name === 'execcommandapproval'
      ? ref(params.approvalId) : ''
    return {
      type, method, suppliedCorrelation: codexDesktopRequestCorrelation(source),
      suppliedStartedAt: codexDesktopRequestTimestamp(source), nativeTurnRef: ref(turn), nativeMemberRef, callbackRef,
      invalidMember: member != null && (!nativeMemberRef || params.threadId != null && params.threadId !== member)
    }
  }

  function sameRequest(previous, identity) {
    return Boolean(previous) && previous.type === identity.type && previous.method === identity.method
      && (previous.callbackRef || '') === identity.callbackRef
      && Boolean(previous.invalidMember) === identity.invalidMember
      && (!identity.nativeTurnRef || !previous.nativeTurnRef || previous.nativeTurnRef === identity.nativeTurnRef)
      && (!identity.nativeMemberRef || !previous.nativeMemberRef || previous.nativeMemberRef === identity.nativeMemberRef)
      && (!identity.suppliedStartedAt || !previous.startedAt || previous.startedAt === identity.suppliedStartedAt)
      && (identity.suppliedCorrelation ? previous.correlation === identity.suppliedCorrelation : !previous.identityExact)
  }

  function codexDesktopProjectedRequest(value, observedAt = Date.now(), previous = null, identity = requestIdentity(record(value))) {
    const source = record(value)
    const { type, method, suppliedCorrelation, suppliedStartedAt, nativeTurnRef, nativeMemberRef, callbackRef } = identity
    const sameInstance = sameRequest(previous, identity)
    const correlation = suppliedCorrelation
      || (sameInstance ? previous.correlation : '')
    const observedSequence = sameInstance && Number.isInteger(previous?.observedSequence)
      ? previous.observedSequence
      : nextLiveEvidenceSequence()
    const interactionRef = suppliedCorrelation
      || (sameInstance && typeof previous?.interactionRef === 'string' ? previous.interactionRef : '')
      || anonymousInteractionRef(type, method, suppliedStartedAt, observedSequence)
    const projection = {
      type,
      method,
      observedAt: timestampMs(observedAt) || Date.now(),
      observedSequence,
      interactionRef,
      identityExact: Boolean(suppliedCorrelation),
      scopeObserved: true,
      ...(sameInstance ? {
        requestOwnerEpoch: previous.requestOwnerEpoch,
        requestTurnRef: previous.requestTurnRef,
        turnEpoch: previous.turnEpoch,
        requestKind: previous.requestKind
      } : {})
    }
    if (correlation) projection.correlation = correlation
    if (nativeTurnRef) projection.nativeTurnRef = nativeTurnRef
    if (nativeMemberRef) projection.nativeMemberRef = nativeMemberRef
    if (identity.invalidMember) projection.invalidMember = true
    if (callbackRef) projection.callbackRef = callbackRef
    if (method === 'item/tool/requestUserInput' && source.params?.isBlocking === false) projection.nonBlockingInput = true
    if (method === PLAN_IMPLEMENTATION_METHOD && typeof source.params?.turnId === 'string'
      && source.params.turnId && source.id === `implement-plan:${source.params.turnId}`
      && suppliedCorrelation && (source.requestId == null || source.requestId === source.id)
      && typeof source.params.threadId === 'string' && source.params.threadId) {
      projection.planTurnRef = codexDesktopRequestCorrelation({ id: source.params.turnId })
      projection.planMemberRef = codexDesktopRequestCorrelation({ id: source.params.threadId })
    }
    const startedAt = suppliedStartedAt || (sameInstance ? timestampMs(previous?.startedAt) : 0)
    if (startedAt) projection.startedAt = startedAt
    if (sameInstance
      && previous.type === projection.type
      && previous.method === projection.method
      && !suppliedStartedAt
      && !startedAt
      && timestampMs(previous.observedAt)) projection.observedAt = previous.observedAt
    if (sameInstance && ['resolved', 'cancelled', 'execution-started'].includes(previous?.interactionState)) {
      projection.interactionState = previous.interactionState
      if (Number.isInteger(previous.resolutionSequence) && previous.resolutionSequence > 0) {
        projection.resolutionSequence = previous.resolutionSequence
      }
    }
    return projection
  }

  function codexDesktopProjectedRequests(values, previous = []) {
    const observations = Array.isArray(previous) ? [...previous] : []
    const used = new Set()
    const observedAt = Date.now()
    return values.map((value) => {
      const source = record(value)
      const identity = requestIdentity(source)
      const matchIndex = observations.findIndex((item, index) => !used.has(index)
        && !item.asyncQuestion && sameRequest(item, identity))
      if (matchIndex >= 0) used.add(matchIndex)
      return codexDesktopProjectedRequest(source, observedAt, matchIndex >= 0 ? observations[matchIndex] : null, identity)
    })
  }

  function codexDesktopIsPlanImplementationRequest(request) {
    return String(request?.method || '').toLowerCase() === 'item/plan/requestimplementation'
  }

  function codexDesktopIsPlanChoiceRequest(request) {
    const type = String(request?.type || '').toLowerCase()
    const method = String(request?.method || '').toLowerCase()
    return method === 'item/plan/requestuserinput'
      || method === 'item/plan/requestchoice'
      || !method && type === 'planchoice'
  }

  function codexDesktopRequestKind(request) {
    if (codexDesktopIsPlanImplementationRequest(request)) return 'plan-implementation'
    if (codexDesktopIsPlanChoiceRequest(request)) return 'plan-choice'
    if (codexDesktopRequestFlag(request) === 'waitingOnApproval') return 'approval'
    if (codexDesktopRequestFlag(request) === 'waitingOnUserInput') return 'user-input'
    return ''
  }

  function codexDesktopRequestFlag(request) {
    const type = String(request?.type || '').toLowerCase()
    const method = String(request?.method || '').toLowerCase()
    if (codexDesktopIsPlanImplementationRequest(request)
      || codexDesktopIsPlanChoiceRequest(request)
      || method === 'item/tool/requestuserinput'
      || method === 'item/tool/requestoptionpicker'
      || method === 'requestuserinput'
      || !method && (type === 'userinput' || type === 'optionpicker' || type === 'setupcodex')) return 'waitingOnUserInput'
    if (method === 'item/commandexecution/requestapproval'
      || method === 'item/filechange/requestapproval'
      || method === 'item/permissions/requestapproval'
      || method === 'mcpserver/elicitation/request'
      || legacyApproval(method)
      || method === 'requestapproval' && (type === 'approval' || type === 'commandexecution' || type === 'filechange' || type === 'permissions')
      || !method && type === 'elicitation') return 'waitingOnApproval'
    return ''
  }

  function codexDesktopRefreshRequestCoverage(shadow, previous) {
    const unknownRequest = (shadow.requests || []).some(request => !codexDesktopRequestFlag(request))
    const unknownFlag = shadow.runtime?.type === 'active' && shadow.runtime.activeFlagSlots?.includes(null) === true
    const previousReason = previous?.requestCoverageReason || ''
    const reason = unknownRequest
      ? unknownFlag ? 'request-and-runtime-unsupported' : 'request-unsupported'
      : unknownFlag ? 'runtime-flag-unsupported' : ''
    shadow.nativeRequestCoverageIncomplete = unknownRequest
    shadow.nativeRequestCoverageRecovered = previous?.nativeRequestCoverageIncomplete === true && !unknownRequest
    shadow.requestCoverageReason = reason
    if (reason !== previousReason) {
      shadow.requestSetRevision = nextLiveEvidenceSequence()
      shadow.requestClassificationRevision = shadow.requestSetRevision
    } else if (previous?.requestClassificationRevision) {
      shadow.requestClassificationRevision = previous.requestClassificationRevision
    }
    if (reason || previousReason) shadow.requestSetComplete = !reason
    return reason
  }

  function codexDesktopBindRequestScope(bridge, threadId, shadow, previous, owner, liveRequestSet = false) {
    const prior = previous?.requestScope
    const sameOwner = prior?.owner === owner && prior.generation === bridge.streamGeneration && !previous.ownerDisconnectedAt
    const liveTurn = shadow.asyncTurns?.at(-1)
    const turn = liveTurn?.turnRef ? liveTurn : shadow.currentCanonicalTurn
    const scope = {
      owner, generation: bridge.streamGeneration,
      ownerEpoch: sameOwner ? prior.ownerEpoch : nextLiveEvidenceSequence(),
      turnRef: turn?.turnRef || (sameOwner ? prior.turnRef : ''),
      turnEpoch: turn?.startedAt || (sameOwner && !turn?.turnRef ? prior.turnEpoch : 0) || 0
    }
    shadow.requestScope = scope
    if (shadow.requestCoverageReason && scope.turnRef !== prior?.turnRef) {
      shadow.requestClassificationRevision = nextLiveEvidenceSequence()
    }
    if (prior && (!sameOwner || prior.turnRef && scope.turnRef && prior.turnRef !== scope.turnRef)) {
      for (const flag of shadow.runtime?.activeFlags || []) shadow.runtimeWaitingSequences[flag] = nextLiveEvidenceSequence()
    }
    const state = shadow.waitingState
    if (!state) return false
    const resolutions = pendingResolutions.get(state)
    const held = new Set()
    const matching = new Set()
    const heldFlags = new Set()
    const memberRef = codexDesktopRequestCorrelation({ id: threadId })
    for (const request of shadow.requests || []) {
      const observed = request.scopeObserved === true
      delete request.scopeObserved
      delete request.resolutionUnconfirmed
      if (observed || !request.requestOwnerEpoch) {
        // MCP can initiate elicitation outside a Turn. An empty binding
        // must stay empty when the member moves to a new ambient Turn.
        const standalone = standaloneElicitation(request)
        const requestTurnRef = standalone ? '' : request.nativeTurnRef || scope.turnRef
        const kind = JSON.stringify([codexDesktopRequestKind(request), request.type, request.method])
        if (request.requestOwnerEpoch && (request.requestOwnerEpoch !== scope.ownerEpoch
          || request.requestTurnRef !== requestTurnRef || request.requestKind !== kind)) {
          request.observedAt = now()
          request.observedSequence = nextLiveEvidenceSequence()
          delete request.interactionState
          delete request.resolutionSequence
        }
        request.requestOwnerEpoch = scope.ownerEpoch
        request.requestTurnRef = requestTurnRef
        request.requestKind = kind
        if (standalone) request.turnEpoch = 0
        else if (requestTurnRef === scope.turnRef && scope.turnEpoch) request.turnEpoch = scope.turnEpoch
      }
      const resolution = request.asyncQuestion || !request.identityExact ? null : resolutions?.get(request.correlation)
      const flag = codexDesktopRequestFlag(request)
      if (request.invalidMember || request.nativeMemberRef && request.nativeMemberRef !== memberRef) {
        request.resolutionUnconfirmed = true
        held.add(request.observedSequence)
        if (flag) heldFlags.add(flag)
        continue
      }
      if (!resolution || resolution.ownerEpoch && resolution.ownerEpoch !== request.requestOwnerEpoch
        || resolution.turnRef && resolution.turnRef !== request.requestTurnRef
        || resolution.turnAtReceipt && request.requestTurnRef && resolution.turnAtReceipt !== request.requestTurnRef
        || resolution.method && resolution.method !== request.method) continue
      matching.add(request.correlation)
      if (!flag) continue
      if (request.startedAt > resolution.observedAt
        || liveRequestSet && observed && resolution.absentScope === prior && prior?.ownerEpoch === scope.ownerEpoch
          && prior.turnRef === scope.turnRef) {
        resolutions.delete(request.correlation)
        continue
      }
      if (request.interactionState || state.resolvedRequestSequences?.has(request.observedSequence)) {
        if (request.resolutionSequence === resolution.sequence) heldFlags.add(flag)
        continue
      }
      if (resolution.turnRef && resolution.method && resolution.ownerEpoch && request.nativeTurnRef === resolution.turnRef) {
        bridge.resolveWaitingRequestObservations(threadId, [request], resolution.sequence, shadow)
      } else {
        request.resolutionUnconfirmed = true
        held.add(request.observedSequence)
      }
      heldFlags.add(flag)
    }
    // A verified empty request set followed by a live insertion proves a new
    // opening even when a provider reuses the request id without a timestamp.
    for (const [correlation, resolution] of resolutions || []) {
      if (!shadow.nativeRequestCoverageIncomplete && !matching.has(correlation)) resolution.absentScope = scope
    }
    state.unconfirmedRequestSequences = held
    shadow.unconfirmedRuntimeRequestFlags = [...heldFlags]
    return held.size > 0
  }

  function codexDesktopResolveServerRequest(bridge, threadId, correlation, { turnRef = '', method = '' } = {}, limit) {
    const shadow = bridge.shadows.get(threadId) || bridge.sideShadows.get(threadId)
    const scope = shadow?.requestScope
    const state = bridge.waitingStateFor(threadId)
    const profile = bridge.streamProtocolFor(threadId)
    const current = scope && !shadow.ownerDisconnectedAt && profile?.available === true
      && scope.generation === bridge.streamGeneration && profile.ownerClientId === scope.owner
    const memberRef = codexDesktopRequestCorrelation({ id: threadId })
    const matchesIdentity = request => !request?.asyncQuestion && request?.identityExact === true
      && request.correlation === correlation
      && (!turnRef || request.requestTurnRef === turnRef) && (!method || request.method === method)
    const matchesScope = request => matchesIdentity(request) && request.requestOwnerEpoch === scope?.ownerEpoch
    const liveMatches = (shadow?.requests || []).filter(matchesScope)
    const matches = !liveMatches.length && current && shadow.nativeRequestCoverageIncomplete && turnRef && method
      ? state.requestHistory.filter(request => matchesScope(request) && request.nativeTurnRef === turnRef)
      : liveMatches
    const match = matches.length === 1 && codexDesktopRequestFlag(matches[0]) ? matches[0] : null
    if (current && match && !match.invalidMember && (!match.nativeMemberRef || match.nativeMemberRef === memberRef)
      && (!match.resolutionUnconfirmed || turnRef && method && match.nativeTurnRef === turnRef)
      && !state.requestHistory.some(request => matchesIdentity(request)
        && request.observedSequence !== match.observedSequence)) {
      if (match.interactionState || state.resolvedRequestSequences.has(match.observedSequence)) return false
      return Boolean(bridge.resolveWaitingRequestObservations(threadId, [match], 0, shadow))
    }
    if (!matches.length) {
      let resolutions = pendingResolutions.get(state)
      if (!resolutions) { resolutions = new Map(); pendingResolutions.set(state, resolutions) }
      if (!resolutions.has(correlation)) {
        resolutions.set(correlation, {
          turnRef, method, ownerEpoch: current ? scope.ownerEpoch : 0,
          turnAtReceipt: !turnRef && current ? scope.turnRef : '',
          sequence: nextLiveEvidenceSequence(), observedAt: now()
        })
      }
      if (resolutions.size > limit) resolutions.delete(resolutions.keys().next().value)
    }
    bridge.scheduleWaitingEdgeRefresh(threadId, { preserveOwner: true })
    return false
  }

  function codexDesktopRequestInstanceRef(threadId, shadow, request, kind = codexDesktopRequestKind(request)) {
    if (!kind || !request?.interactionRef || !Number.isSafeInteger(request.observedSequence)) return ''
    if (request.asyncQuestion === true && request.nativeTurnRef && request.correlation) {
      // The same native message item can be recovered from this member's rollout.
      return asyncQuestionInstanceRef(threadId, request.nativeTurnRef, request.correlation)
    }
    return anonymousInteractionRef('codex-desktop-request', threadId,
      request.requestOwnerEpoch || shadow.requestScope?.ownerEpoch,
      request.requestTurnRef ?? (request.planTurnRef || shadow.requestScope?.turnRef),
      kind, request.interactionRef, request.observedSequence)
  }

  function codexDesktopSampleRequestEdges(bridge, threadId, shadow, previous, terminalOnly) {
    const state = shadow.waitingState
    if (!state) return []
    let sampled = sampledRequestEdges.get(state)
    if (!sampled) { sampled = new Map(); sampledRequestEdges.set(state, sampled) }
    const earlier = new Set((previous?.requests || []).map(request => request.observedSequence))
    const edges = []
    const candidates = [...(shadow.requests || []), ...(shadow.interactionTerminals || []),
      ...(currentPlanItemMember(shadow, bridge)?.projected || [])]
    for (const request of candidates) {
      if (request.identityExact !== true || request.resolutionUnconfirmed) continue
      const requestEdge = request.interactionState || 'opened'
      if (requestEdge === 'opened' && (terminalOnly || earlier.has(request.observedSequence)
        || dependencies.waitingEvidenceVisible?.(state, codexDesktopRequestFlag(request), request.observedSequence) === false)) continue
      const requestRef = codexDesktopRequestInstanceRef(threadId, shadow, request)
      const turnRef = request.requestTurnRef ?? (request.planTurnRef || shadow.requestScope?.turnRef)
      const key = `${requestRef}:${requestEdge}`
      if (!requestRef || !turnRef || sampled.has(key)) continue
      sampled.set(key, true)
      edges.push({ requestRef, requestEdge, turnRef })
      if (edges.length === 32) break
    }
    while (sampled.size > 800) sampled.delete(sampled.keys().next().value)
    return edges
  }

  function codexDesktopRuntimeHasWaitingFlags(runtime) {
    return (Array.isArray(runtime?.activeFlags) ? runtime.activeFlags : [])
      .some((flag) => flag === 'waitingOnUserInput' || flag === 'waitingOnApproval')
  }

  function codexDesktopRuntimeIsPlainActive(runtime) {
    return runtime?.type === 'active' && !runtime.activeFlagSlots?.includes(null) && !codexDesktopRuntimeHasWaitingFlags(runtime)
  }

  function codexDesktopRuntimeBecamePlainActive(previousRuntime, currentRuntime) {
    return Boolean(previousRuntime?.type)
      && codexDesktopRuntimeIsPlainActive(currentRuntime)
      && !codexDesktopRuntimeIsPlainActive(previousRuntime)
  }

  function codexDesktopRemovedWaitingRequests(previousRequests, currentRequests, evidence) {
    const currentSequences = new Set((Array.isArray(currentRequests) ? currentRequests : [])
      .map((request) => request?.observedSequence)
      .filter(Number.isInteger))
    const supplied = Array.isArray(evidence) ? evidence : evidence?.asyncQuestionClosures
    const closures = new Set(Array.isArray(supplied) ? supplied.filter(Number.isInteger) : [])
    const scope = evidence?.requestScope
    const previous = Array.isArray(previousRequests) ? previousRequests : []
    // A newly covered collection can settle a known instance omitted by an earlier partial frame.
    const omitted = evidence?.nativeRequestCoverageRecovered && scope?.turnRef
      ? (evidence.waitingState?.requestHistory || []).filter(request => (
        request.identityExact === true && !request.asyncQuestion && request.requestOwnerEpoch === scope.ownerEpoch
        && request.requestTurnRef === scope.turnRef
      ))
      : []
    const nativeRemovals = evidence?.nativeRequestRemovals
    const candidates = omitted.length ? [...new Map([...omitted, ...previous]
      .map(request => [request?.observedSequence, request])).values()] : previous
    const removed = candidates.filter((request) => {
      if (request?.resolutionUnconfirmed || currentSequences.has(request?.observedSequence)) return false
      if (request?.asyncQuestion !== true) {
        return evidence?.nativeRequestCoverageIncomplete !== true || nativeRemovals?.has(request?.observedSequence)
      }
      return ['answered', 'terminal', 'superseded'].includes(request.asyncSettlement)
        || closures.has(request.observedSequence)
        || ['resolved', 'cancelled', 'execution-started'].includes(request.interactionState)
    })
    if (evidence && !Array.isArray(evidence) && Array.isArray(evidence.asyncQuestionClosures)) evidence.asyncQuestionClosures = []
    if (nativeRemovals) delete evidence.nativeRequestRemovals
    return removed
  }

  function canonicalPlanTurn(history, key) {
    const turn = history.entities[key]
    return turn?.turnRef && turn.entityTurnRef === turn.turnRef ? turn : null
  }

  function comparePlanTurns(left, right, overlays, history, memberRef) {
    if (!left.turnRef || !right.turnRef) return 0
    function order(turns) {
      const refs = turns.map(turn => turn?.memberRef && turn.memberRef !== memberRef ? '' : turn?.turnRef)
      const leftIndex = refs.indexOf(left.turnRef)
      const rightIndex = refs.indexOf(right.turnRef)
      if (leftIndex < 0 || rightIndex < 0) return 0
      if (refs.lastIndexOf(left.turnRef) < rightIndex) return -1
      if (refs.lastIndexOf(right.turnRef) < leftIndex) return 1
      return null
    }
    const live = order(overlays)
    const canonical = history ? order(history.order.map(key => canonicalPlanTurn(history, key))) : 0
    if (live === null || canonical === null || live && canonical && live !== canonical) return 0
    return live || canonical || (left.startedAt > 0 && right.startedAt > 0 ? Math.sign(left.startedAt - right.startedAt) : 0)
  }

  function currentPlanItemMember(shadow, bridge) {
    const member = planItemMembers.get(shadow?.waitingState)
    if (!member || member.shadow !== shadow || member.bridge !== bridge || shadow.ownerDisconnectedAt) return null
    const profile = bridge.streamProtocolFor(member.threadId)
    return profile?.available === true && member.owner === shadow.ownerClientId && member.owner === profile.ownerClientId
      && member.generation === bridge.streamGeneration && member.generation === profile.generation ? member : null
  }

  function codexDesktopOpenPlanItemRequests(shadow, bridge) {
    const member = currentPlanItemMember(shadow, bridge)
    const request = member?.open
    if (!request || !member.confirmedOpen || request.interactionState || shadow.requestSetComplete !== true
      || (shadow.requests || []).some(value => value.interactionRef === request.interactionRef)
      || (shadow.interactionTerminals || []).some(value => value.interactionRef === request.interactionRef)
      || shadow.waitingState?.resolvedRequestSequences?.has(request.observedSequence)
      || dependencies.waitingEvidenceVisible?.(shadow.waitingState, 'waitingOnUserInput', request.observedSequence) === false) return []
    return [{ ...request }]
  }

  function reconcilePlanItems(shadow, previousState, bridge, threadId) {
    const profile = bridge?.streamProtocolFor?.(threadId)
    if (!profile?.ownerClientId || profile.available !== true || profile.generation !== bridge.streamGeneration
      || shadow.ownerDisconnectedAt || shadow.ownerClientId && shadow.ownerClientId !== profile.ownerClientId) return
    const state = shadow.waitingState
    const memberRef = codexDesktopRequestCorrelation({ id: threadId })
    if (!state || !memberRef || shadow.memberRef && shadow.memberRef !== memberRef) return
    let member = planItemMembers.get(state)
    const sameOwner = member?.bridge === bridge && member.owner === profile.ownerClientId
      && member.generation === profile.generation && member.memberRef === memberRef
    if (!sameOwner) {
      member = { bridge, threadId, owner: profile.ownerClientId, generation: profile.generation, memberRef,
        latest: member?.memberRef === memberRef ? member.latest : null, open: null,
        entries: new Map(member?.memberRef === memberRef
          ? [...member.entries].filter(([, entry]) => entry.interactionState) : []) }
      planItemMembers.set(state, member)
    }
    member.shadow = shadow
    member.projected = []
    member.confirmedOpen = false
    const history = shadow.asyncCanonical
    const currentGeneration = member.historyGeneration == null || history?.generation != null && history.generation >= member.historyGeneration
    if (currentGeneration && history?.generation != null) member.historyGeneration = history.generation
    const canonical = currentGeneration && history?.latestComplete ? canonicalPlanTurn(history, history.islands.at(-1)?.entries.at(-1)) : null
    const overlays = shadow.asyncTurns || []
    const live = overlays.at(-1)
    const orderedHistory = canonical ? history : null
    let current = live || canonical
    if (live && canonical && live.turnRef !== canonical.turnRef) {
      const order = comparePlanTurns(live, canonical, overlays, orderedHistory, memberRef)
      current = order > 0 ? live : order < 0 ? canonical : null
    }
    if (current?.memberRef && current.memberRef !== memberRef) current = null
    const signals = new Map()
    if (current?.turnRef && current.status) {
      if (member.latest && member.latest.turnRef !== current.turnRef
        && comparePlanTurns(current, member.latest, overlays, orderedHistory, memberRef) <= 0) current = null
      if (current) {
        const old = member.open
        if (old && old.planTurnRef !== current.turnRef) {
          signals.set(old.interactionRef, { turn: { turnRef: old.planTurnRef, startedAt: old.turnEpoch }, completed: true })
        }
        member.latest = { turnRef: current.turnRef, startedAt: current.startedAt || (member.latest?.turnRef === current.turnRef ? member.latest.startedAt : 0) }
      }
    }
    const native = (shadow.requests || []).filter(request => !request.asyncQuestion)
    const bound = request => request.method === PLAN_IMPLEMENTATION_METHOD && request.planMemberRef === memberRef
    const previous = (previousState?.requests || []).filter(bound)
    const tracked = new Set([...previous, ...native.filter(bound)].map(request => request.planTurnRef))
    for (const entry of member.entries.values()) if (!entry.interactionState) tracked.add(entry.planTurnRef)
    function observe(turn, latest) {
      if (!turn?.turnRef || !latest && !tracked.has(turn.turnRef)
        || turn.memberRef && turn.memberRef !== memberRef || turn.partialItems || turn.itemsView === 'partial') return
      const item = turn.items.findLast(value => value.type === 'planImplementation')
      if (!item?.itemRef || item.itemRef !== item.expectedRef || item.turnRef !== turn.turnRef || typeof item.isCompleted !== 'boolean') return
      if (!item.isCompleted && (!latest || turn.status !== 'completed' || current?.status !== 'completed'
        || shadow.nativeTurnSubmissions?.some(terminal => terminal !== true)
        || live?.turnRef === turn.turnRef && live.status !== 'completed'
        || canonical?.turnRef === turn.turnRef && canonical.status !== 'completed')) return
      if (item.isCompleted || !signals.has(item.itemRef)) signals.set(item.itemRef, { turn, completed: item.isCompleted })
    }
    observe(canonical, Boolean(current?.turnRef && current.turnRef === canonical?.turnRef))
    observe(live, Boolean(current?.turnRef && current.turnRef === live?.turnRef))
    tracked.delete(canonical?.turnRef)
    tracked.delete(live?.turnRef)
    if (tracked.size) {
      for (const turn of shadow.asyncTurns || []) if (tracked.has(turn.turnRef)) observe(turn, false)
      for (const key of canonical ? history.order : []) {
        const turn = canonicalPlanTurn(history, key)
        if (tracked.has(turn?.turnRef)) observe(turn, false)
      }
    }
    for (const request of native.filter(bound)) {
      const entry = member.entries.get(request.interactionRef)
      if (entry?.planTurnRef === request.planTurnRef && !signals.has(request.interactionRef)) {
        signals.set(request.interactionRef, { turn: { turnRef: request.planTurnRef, startedAt: entry.turnEpoch }, nativeOnly: true })
      }
    }
    for (const [ref, signal] of signals) {
      const { turn } = signal
      const matches = native.filter(request => request.interactionRef === ref)
      if (matches.some(request => !bound(request) || request.planTurnRef !== turn.turnRef)) continue
      const remembered = [...previous, ...(state.requestHistory || [])].filter(request =>
        bound(request) && request.interactionRef === ref && request.planTurnRef === turn.turnRef)
      const prior = remembered.find(request => request.interactionState || state.resolvedRequestSequences?.has(request.observedSequence))
        || member.entries.get(ref) || remembered[0]
      const knownTerminal = (shadow.interactionTerminals || []).find(request =>
        request.method === PLAN_IMPLEMENTATION_METHOD && request.interactionRef === ref && request.interactionState)
      const request = matches[0] || prior || {
        type: '', method: PLAN_IMPLEMENTATION_METHOD, interactionRef: ref, correlation: ref, identityExact: true,
        observedAt: now(), observedSequence: nextLiveEvidenceSequence()
      }
      const first = prior && prior.observedSequence < request.observedSequence ? prior : request
      for (const match of matches) {
        match.observedAt = first.observedAt
        match.observedSequence = first.observedSequence
        match.turnEpoch = turn.startedAt || prior?.turnEpoch || 0
      }
      const entry = { ...request, observedAt: first.observedAt, observedSequence: first.observedSequence,
        planMemberRef: memberRef, planTurnRef: turn.turnRef, turnEpoch: turn.startedAt || prior?.turnEpoch || 0 }
      const terminal = knownTerminal || (prior?.interactionState ? prior : request)
      const resolution = terminal.resolutionSequence || state.resolvedRequestSequences?.get(first.observedSequence)
      if (signal.completed || terminal.interactionState || resolution) {
        const sequence = resolution || nextLiveEvidenceSequence()
        entry.interactionState = terminal.interactionState || 'resolved'
        entry.resolutionSequence = sequence
        if (!state.resolvedRequestSequences?.has(first.observedSequence)) {
          bridge.resolveWaitingRequestObservations(threadId, [entry], sequence, shadow)
        }
        for (const match of matches) {
          match.interactionState = entry.interactionState
          match.resolutionSequence = sequence
        }
        if (member.open?.interactionRef === ref) member.open = null
        member.projected.push(entry)
      } else if (!signal.nativeOnly) {
        member.open = entry
        member.confirmedOpen = true
      }
      member.entries.delete(ref)
      member.entries.set(ref, entry)
    }
    while (member.entries.size > PLAN_ITEM_HISTORY_LIMIT) member.entries.delete(member.entries.keys().next().value)
    if (member.open && !native.some(request => request.interactionRef === member.open.interactionRef)) member.projected.push(member.open)
    for (const entry of member.projected) {
      shadow.requestSetRevision = Math.max(shadow.requestSetRevision || 0, entry.resolutionSequence || entry.observedSequence)
    }
  }

  function codexDesktopRetainCausallyOpenRequests(shadow, previousState, completedPlanContext = false, bridge, threadId) {
    if (shadow && bridge) reconcilePlanItems(shadow, previousState, bridge, threadId)
    if (!shadow || !previousState) return false
    if (codexDesktopRuntimeBecamePlainActive(previousState.runtime, shadow.runtime)) {
      // An omitted Plan carried across an idle frame expires on execution.
      // A request still present in the native collection has its own lifetime.
      shadow.requests = (shadow.requests || []).filter(request => !request.retainedWhileIdle)
      return false
    }
    const retained = codexDesktopRemovedWaitingRequests(previousState.requests, shadow.requests)
      .filter((request) => {
        if (request?.asyncQuestion === true || request?.planTurnRef && shadow.waitingState?.resolvedRequestSequences?.has(request.observedSequence)
          || ['resolved', 'cancelled', 'execution-started'].includes(request?.interactionState)
          || !codexDesktopRequestFlag(request)) return false
        if (request.requestOwnerEpoch && shadow.requestScope?.ownerEpoch !== request.requestOwnerEpoch) return false
        const kind = codexDesktopRequestKind(request)
        return kind === 'plan-choice' || kind === 'plan-implementation'
          || request.identityExact === true && completedPlanContext
      })
    if (!retained.length) return false
    shadow.requests = [...(shadow.requests || []), ...retained.map(request => ({ ...request, retainedWhileIdle: true }))]
    const planItems = planItemMembers.get(shadow.waitingState)?.projected || []
    shadow.requestSetRevision = planItems.length
      ? Math.max(previousState.requestSetRevision || 0, ...planItems.map(entry => entry.resolutionSequence || entry.observedSequence))
      : previousState.requestSetRevision
    shadow.requestSetComplete = !shadow.requestCoverageReason && previousState.requestSetComplete
    shadow.requestSetAuthority = previousState.requestSetAuthority
    return true
  }

  function codexDesktopResolveWaitingRequestObservations(bridge, threadId, requests, sequence, shadow, resolvedLimit, visible) {
    const candidates = (Array.isArray(requests) ? requests : [])
      .filter((request) => codexDesktopRequestFlag(request) && Number.isInteger(request?.observedSequence))
    if (!candidates.length) return 0
    const state = bridge.waitingStateFor(threadId)
    const observations = candidates.filter(request => !state.resolvedRequestSequences.has(request.observedSequence))
    if (!observations.length) return 0
    const resolvedSequence = Number.isInteger(sequence) && sequence > 0
      ? sequence
      : nextLiveEvidenceSequence()
    const terminals = shadow && new Map((shadow.interactionTerminals || []).map(value => [value.observedSequence, value]))
    for (const request of observations) {
      state.resolvedRequestSequences.delete(request.observedSequence)
      state.resolvedRequestSequences.set(request.observedSequence, resolvedSequence)
      if (!terminals || !request.interactionRef) continue
      request.interactionState = request.asyncSettlement === 'superseded' ? 'cancelled' : 'resolved'
      request.resolutionSequence = resolvedSequence
      terminals.delete(request.observedSequence)
      terminals.set(request.observedSequence, { ...request })
    }
    if (terminals) {
      while (terminals.size > resolvedLimit) terminals.delete(terminals.keys().next().value)
      shadow.interactionTerminals = [...terminals.values()]
      shadow.requestSetRevision = Math.max(Number(shadow.requestSetRevision) || 0, resolvedSequence)
      shadow.requestSetComplete = shadow.requestSetComplete !== false && !shadow.requestCoverageReason
      shadow.requestSetAuthority = 'provider-live'
    }
    while (state.resolvedRequestSequences.size > resolvedLimit) {
      const oldest = state.resolvedRequestSequences.keys().next().value
      if (!Number.isInteger(oldest)) break
      state.resolvedRequestSequences.delete(oldest)
    }
    const clearedFlags = resolvedRuntimeFlags(observations, shadow, state, visible)
    if (clearedFlags.length) bridge.clearWaitingEvidence(threadId, clearedFlags, { sequence: resolvedSequence })
    bridge.recordWaitingResolutionOnShadow(shadow, resolvedSequence)
    return resolvedSequence
  }

  function resolvedRuntimeFlags(observations, shadow, state, visible) {
    // A matching closure can retire a prior coarse flag only when no other
    // instance still supports it. A newer explicit flag has its own sequence.
    const scope = shadow?.requestScope
    return [...new Set(observations
      .filter(request => request.identityExact === true && !request.nonBlockingInput && (request.asyncQuestion === true
        || scope && shadow.requestSetComplete === true && request.requestOwnerEpoch === scope.ownerEpoch
          && request.requestTurnRef === scope.turnRef
          && shadow.runtime?.activeFlags?.includes(codexDesktopRequestFlag(request))))
      .map(codexDesktopRequestFlag))]
      .filter((flag) => !(shadow?.requests || []).some((request) => (
        codexDesktopRequestFlag(request) === flag && visible(state, flag, request.observedSequence)
      )))
  }

  function codexDesktopResumedWaitingEvidence(previousRuntime, currentRuntime, currentRequests, previousRequests) {
    if (!codexDesktopRuntimeBecamePlainActive(previousRuntime, currentRuntime)) return null
    const prior = Array.isArray(previousRequests) ? previousRequests : []
    const previouslyWaiting = new Set(prior
      .map(codexDesktopRequestFlag)
      .filter(Boolean))
    if (codexDesktopRuntimeHasWaitingFlags(previousRuntime)) {
      for (const flag of previousRuntime.activeFlags) previouslyWaiting.add(flag)
    }
    const requests = Array.isArray(currentRequests) ? currentRequests : []
    const exactFlags = new Set(requests.filter(request => request.identityExact === true)
      .map(codexDesktopRequestFlag))
    const flags = [...new Set(requests
      .map(codexDesktopRequestFlag)
      .filter(Boolean))]
      .filter((flag) => previouslyWaiting.has(flag) && !exactFlags.has(flag))
    const previousInstances = new Set(prior.map(request => request.observedSequence))
    const residues = requests.filter(request => request.identityExact !== true
      && previousInstances.has(request.observedSequence) && exactFlags.has(codexDesktopRequestFlag(request)))
    return { flags, residues }
  }

  function codexDesktopCompanionInteractionsForParent(bridge, parentThreadId, known, privateBranchRef, waitingEvidenceVisible) {
    if (!known?.key) return null
    const shadowEntries = []
    const own = bridge.shadows.get(parentThreadId)
    if (own) shadowEntries.push([parentThreadId, own])
    for (const [childThreadId, shadow] of bridge.sideShadows) {
      if (shadow.parentThreadId === parentThreadId) shadowEntries.push([childThreadId, shadow])
    }
    const requestSetRevision = Math.max(
      0,
      ...shadowEntries.flatMap(([, shadow]) => [
        Number(shadow.requestSetRevision) || 0,
        Number(shadow.activityEventSequence) || 0,
        ...Object.values(record(shadow.runtimeWaitingSequences)).map((value) => Number(value) || 0)
      ])
    )
    if (!requestSetRevision) return null
    const byInstance = new Map()
    const interactionSets = []
    const nativeRequestSets = []
    for (const [threadId, shadow] of shadowEntries) {
      const requestSetRevision = Math.max(0, Number(shadow.requestSetRevision) || 0,
        Number(shadow.activityEventSequence) || 0,
        ...Object.values(record(shadow.runtimeWaitingSequences)).map((value) => Number(value) || 0))
      recordStreamProjection(bridge, threadId, shadow, waitingEvidenceVisible)
      const branchRef = threadId === parentThreadId
        ? 'root'
        : privateBranchRef(parentThreadId, threadId)
      // Requests belong to the member that presents them. Parent activity and
      // complete request sets cannot resolve an unanswered Side instance.
      const taskKey = threadId === parentThreadId ? known.key : `codex-child:${branchRef}`
      const turnEpoch = threadId === parentThreadId
        ? Number(known.lastTurnStartedAt) || 0
        : Number(shadow.currentCanonicalTurn?.startedAt) || 0
      const derivedHistoryUnproven = shadow.asyncQuestionCoverage === 'partial' || shadow.asyncQuestionCoverage === 'unverified'
      if (shadow.requestSetComplete === true && (shadow.waitingState?.unconfirmedRequestSequences?.size || 0) === 0) {
        const sets = derivedHistoryUnproven ? nativeRequestSets : interactionSets
        sets.push({ revision: COMPANION_V7_REVISIONS.interaction, provider: 'codex', taskKey, requestSetRevision, complete: true })
      }
      const candidates = [
        ...(Array.isArray(shadow.requests) ? shadow.requests : []),
        ...(Array.isArray(shadow.interactionTerminals) ? shadow.interactionTerminals : [])
      ]
      const planMember = currentPlanItemMember(shadow, bridge)
      if (planMember) candidates.push(...planMember.projected)
      const visibleRequestFlags = new Set()
      for (const request of candidates) {
        if (request.resolutionUnconfirmed) continue
        const kind = codexDesktopRequestKind(request)
        const interactionRef = codexDesktopRequestInstanceRef(threadId, shadow, request, kind)
        if (!kind || !interactionRef) continue
        const terminal = ['resolved', 'cancelled', 'execution-started'].includes(request.interactionState)
        if (!terminal) {
          const flag = codexDesktopRequestFlag(request)
          if (!flag || !waitingEvidenceVisible(shadow.waitingState, flag, request.observedSequence)) continue
          // An asynchronous prompt cannot account for a separate blocking
          // waitingOnUserInput signal reported by the native runtime.
          if (!request.asyncQuestion && !request.nonBlockingInput) visibleRequestFlags.add(flag)
        }
        const sequence = terminal
          ? Number(request.resolutionSequence) || Number(request.observedSequence) || 0
          : Number(request.observedSequence) || 0
        if (!Number.isSafeInteger(sequence) || sequence <= 0) continue
        const evidence = {
          revision: COMPANION_V7_REVISIONS.interaction,
          provider: 'codex',
          taskKey,
          branchRef,
          interactionRef,
          kind,
          state: terminal ? request.interactionState : 'opened',
          ...(!terminal && (request.asyncQuestion || request.nonBlockingInput) && kind === 'user-input' && request.identityExact === true
            ? asyncExecution(taskKey, request.nativeTurnRef, request.executionContinued) : {}),
          sequence,
          turnEpoch: standaloneElicitation(request) ? 0 : Number(request.turnEpoch) || turnEpoch,
          requestSetRevision,
          authority: terminal
            ? 'provider-live'
            : shadow.requestSetAuthority === 'provider-live' ? 'provider-live' : 'provider-snapshot',
          exact: request.identityExact === true
        }
        const instanceKey = `${branchRef}\0${interactionRef}`
        const previous = byInstance.get(instanceKey)
        if (!previous || evidence.sequence > previous.sequence
          || evidence.sequence === previous.sequence && terminal && previous.state === 'opened') {
          byInstance.set(instanceKey, evidence)
        }
      }
      for (const flag of ['waitingOnUserInput', 'waitingOnApproval']) {
        const state = shadow.waitingState
        const observed = Number(shadow.runtimeWaitingSequences?.[flag] || state?.runtimeWaitingSequences?.[flag]) || 0
        if (!observed) continue
        const cleared = Number(flag === 'waitingOnApproval' ? state?.approvalClearSequence : state?.inputClearSequence) || 0
        const resolved = cleared >= observed
        if (!resolved && (!shadow.runtime?.activeFlags?.includes(flag) || visibleRequestFlags.has(flag)
          || shadow.unconfirmedRuntimeRequestFlags?.includes(flag) || !waitingEvidenceVisible(state, flag, observed))) continue
        const interactionRef = crypto.createHash('sha256')
          .update('codex-runtime-interaction-v1')
          .update('\0')
          .update(branchRef)
          .update('\0')
          .update(flag)
          .update('\0')
          .update(String(observed))
          .digest('hex')
          .slice(0, 32)
        byInstance.set(`${branchRef}\0${interactionRef}`, {
          revision: COMPANION_V7_REVISIONS.interaction,
          provider: 'codex',
          taskKey,
          branchRef,
          interactionRef,
          kind: flag === 'waitingOnApproval' ? 'approval' : 'user-input',
          state: resolved ? 'resolved' : 'opened',
          sequence: resolved ? cleared : observed,
          turnEpoch,
          requestSetRevision,
          authority: resolved || shadow.activityEvidence === 'activity-event' ? 'provider-live' : 'provider-snapshot',
          exact: true
        })
      }
    }
    return {
      taskKey: known.key,
      requestSetRevision,
      interactions: [...byInstance.values()],
      interactionSets,
      ...(nativeRequestSets.length ? { nativeRequestSets } : {})
    }
  }


  return {
    revision: CODEX_DESKTOP_REQUEST_PROJECTION_REVISION,
    codexDesktopRefreshInventoryOwner,
    codexDesktopRefreshPendingOwner,
    codexDesktopHandleOwnerDiscoveryResponse,
    codexDesktopReconcileOwnerTarget,
    codexDesktopClearOwnerRefreshes,
    codexDesktopProjectFallbackInteractions,
    codexDesktopRolloutQuestionEvidence,
    codexDesktopSideQuestionEdges,
    codexDesktopAsyncQuestionAnswers,
    codexDesktopQuestionEvidence,
    observeServerRequest,
    activityWithRequests,
    codexDesktopClearFallbackInteractions,
    codexDesktopResetFallbackInteractions,
    codexDesktopCompanionInteractionsForParent,
    codexDesktopOpenPlanItemRequests,
    codexDesktopRequestTimestamp,
    codexDesktopRequestCorrelation,
    codexDesktopProjectedRequest,
    codexDesktopProjectedRequests,
    codexDesktopIsPlanImplementationRequest,
    codexDesktopRequestKind,
    codexDesktopRequestFlag,
    codexDesktopRefreshRequestCoverage,
    codexDesktopBindRequestScope,
    codexDesktopResolveServerRequest,
    codexDesktopSampleRequestEdges,
    codexDesktopRuntimeHasWaitingFlags,
    codexDesktopRuntimeBecamePlainActive,
    codexDesktopRemovedWaitingRequests,
    codexDesktopRetainCausallyOpenRequests,
    codexDesktopResolveWaitingRequestObservations,
    codexDesktopResumedWaitingEvidence
  }
}

module.exports = {
  CODEX_DESKTOP_REQUEST_PROJECTION_REVISION,
  createCodexDesktopRequestProjection
}
