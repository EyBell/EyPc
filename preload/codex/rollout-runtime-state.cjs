'use strict'

const { measureParse } = require('./resource-usage.cjs')

const { compareCodexTurnOrder } = require('../companion/branch-causality.cjs')
const { codexRolloutTurnStart } = require('./rollout-evidence.cjs')

/**
 * Reads a Codex rollout JSONL tail and answers whether the thread's live
 * runtime (as opposed to persisted Turn status) is active, completed, or
 * interrupted, and what edge last moved it there.
 *
 * `task_started`/`task_complete`/`turn_aborted` are hard phase boundaries.
 * Between boundaries, any live-stream event (agent message, reasoning, tool
 * call, patch apply) or response item (tool call, function
 * call, reasoning) counts as a live append that keeps the phase `active` --
 * this is what lets a caller tell "still streaming" apart from "the last
 * boundary was a completion and nothing has happened since."
 *
 * Pure text analysis with no host contact, on the same discipline as
 * rollout-evidence.cjs: an unparseable or oversized line is skipped, not
 * treated as evidence, and a malformed line must never make this reader
 * throw. `record` and `rolloutTimestampMs` are injected -- `codexRecord` is
 * among the hottest helpers in the entry, and `rolloutTimestampMs` is
 * itself already an extracted rollout-evidence.cjs port reached through the
 * entry's own delegation.
 */

const CODEX_ROLLOUT_RUNTIME_STATE_REVISION = 'codex-rollout-runtime-state-v1'
/** A rollout line is another process's output; refuse to read pathological ones. */
const MAX_ROLLOUT_RUNTIME_LINE_BYTES = 1_000_000

function createCodexRolloutRuntimeState(dependencies = {}) {
  const record = dependencies.record
  const rolloutTimestampMs = dependencies.rolloutTimestampMs
  if (typeof record !== 'function' || typeof rolloutTimestampMs !== 'function') {
    throw new TypeError('codex rollout runtime state requires record and rolloutTimestampMs')
  }

  // Only the live, paired notification can defer a loss-of-writer fallback.
  // It never grants activity, updates progress or extends a previous item.
  function closeCompaction(tracker, outcome) {
    const guard = tracker?.compaction
    if (!guard) return
    clearTimeout(guard.timer)
    delete tracker.compaction
    if (outcome && guard.current()) guard.recheck(outcome)
    // Never re-enter a file watcher or a terminal reducer mid-commit.
    if (guard.onRelease) queueMicrotask(guard.onRelease)
  }

  function protectCompaction(tracker) {
    const guard = tracker?.compaction
    if (!guard) return false
    if (!guard.current()) closeCompaction(tracker)
    else if (Date.now() >= guard.expiresAt) closeCompaction(tracker, 'expired')
    else return true
    return false
  }

  function compactionItem(tracker, turnId, itemId, started) {
    if (!tracker || typeof turnId !== 'string' || !turnId || turnId.length > 200
      || typeof itemId !== 'string' || !itemId || itemId.length > 512) return
    const guard = tracker.compaction
    if (guard?.turnId === turnId && guard.itemId === itemId) {
      if (!started) closeCompaction(tracker, 'completed')
      return
    }
    // A late start after completion, a duplicate start, and overlapping
    // items cannot keep a silent Turn alive indefinitely.
    const scope = dependencies.compactionScope?.(tracker, turnId)
    if (!scope) return
    if (tracker.compactionTurn !== turnId) {
      tracker.compactionTurn = turnId
      tracker.compactionSeen = new Set()
    }
    const seen = tracker.compactionSeen
    if (seen.has(itemId) || seen.size >= 32) return
    seen.add(itemId)
    if (!started || protectCompaction(tracker)) return
    const entry = { ...scope, turnId, itemId, expiresAt: Date.now() + scope.limitMs }
    tracker.compaction = entry
    entry.timer = setTimeout(() => {
      if (tracker.compaction === entry) closeCompaction(tracker, 'expired')
    }, scope.limitMs)
    entry.timer.unref?.()
    scope.started()
  }

  const liveEventTypes = new Set([
    'agent_message',
    'agent_reasoning',
    'mcp_tool_call_begin',
    'mcp_tool_call_end',
    'patch_apply_begin',
    'patch_apply_end',
  ])
  const liveResponseTypes = new Set([
    'custom_tool_call',
    'custom_tool_call_output',
    'function_call',
    'function_call_output',
    'reasoning'
  ])
  // Include every boundary handled below, in addition to the live types.
  const runtimeTypes = new RegExp('"(?:' + [
    ...liveEventTypes, ...liveResponseTypes, 'task_started', 'task_complete', 'turn_aborted', 'error', 'item_completed'
  ].join('|') + ')"')

  function codexRolloutRuntimeStateText(text, appendedBytes = 0, orderedTurn, observedTurnId = '', reader) {
    const state = {
      known: false,
      phase: 'unknown',
      edge: 'none',
      turnId: '',
      startedAt: 0,
      edgeAt: 0
    }
    if (typeof text !== 'string' || !text) return state
    if (observedTurnId) state.observedTurnId = observedTurnId
    let interruptedAt = 0
    // Every UTF-16 code unit needs at least one UTF-8 byte. Most old
    // edges can be ruled out without encoding their entire suffix.
    const appended = end => text.length - end < appendedBytes && Buffer.byteLength(text.slice(end)) < appendedBytes
    let lineEnd = -1
    let edgeEnd = 0
    let startEnd = -1
    let itemEnd = -1
    let itemAt = 0
    let sawTurnBoundary = false
    let identifiedItemAt = 0
    let retainedTerminal = null
    let pendingStartEnd = -1
    let failedTurnId = ''
    const noteAmbiguous = (turnId) => {
      if (!turnId || !state.turnId || turnId === state.turnId) return
      state.turnOrderUnclear = true
    }
    // Ids and start times decide. A late older terminal must not become current,
    // and a same-second pair without precision or predecessor stays unresolved.
    const foreignTurnOrder = (turnId, eventStart, previousEnd) => {
      if (turnId && state.turnId && turnId === state.turnId) return 'current'
      if (!turnId || !state.turnId) {
        if (state.known && Boolean(turnId) !== Boolean(state.turnId)) return 'unknown'
        return 'current'
      }
      if (!state.known) return 'newer'
      const usePreviousEnd = !state.startedAt && previousEnd?.precision && eventStart.precision
      const order = compareCodexTurnOrder(
        {
          causalDomain: 'codex-rollout-turn',
          causalKey: state.turnId,
          turnStartedAt: usePreviousEnd ? previousEnd.at : state.startedAt,
          turnStartedAtPrecisionMs: usePreviousEnd ? previousEnd.precision : state.turnStartedAtPrecisionMs
        },
        {
          causalDomain: 'codex-rollout-turn',
          causalKey: turnId,
          turnStartedAt: eventStart.at,
          turnStartedAtPrecisionMs: eventStart.precision
        }
      )
      return order === 'newer' || (order === 'older' && !usePreviousEnd) ? order : 'unknown'
    }
    const standalone = !reader && process.env?.EYPC_RESOURCE_PARSE !== '0'
    const lines = reader?.split ? reader.split(text, true) : text.split('\n')
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]
      lineEnd += line.length + 1
      if (!line || line.length > MAX_ROLLOUT_RUNTIME_LINE_BYTES) continue
      // Short rows are cheaper to parse directly. A runtime type consists
      // of ASCII letters and underscores, so only Unicode escapes can hide
      // its literal spelling. Never infer an event from a substring match.
      if (standalone && line.length >= 512 && !runtimeTypes.test(line) && !line.includes('\\u')) continue
      let parsed
      try { parsed = reader ? reader.parse(line, lines.length - i) : JSON.parse(line) } catch { continue }
      const source = record(parsed)
      const payload = record(source.payload)
      const turnId = typeof payload.turn_id === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/.test(payload.turn_id)
        ? payload.turn_id : ''
      const observedAt = rolloutTimestampMs(
        source.timestamp,
        payload.timestamp,
        payload.started_at,
        payload.completed_at
      )
      // A persisted completion can close an already observed live item.
      // Even in a truncated tail it cannot establish or renew a running Turn.
      if (source.type === 'event_msg' && payload.type === 'item_completed'
        && /^context_?compaction$/i.test(String(payload.item?.type || ''))) {
        const itemId = payload.item.id
        if (turnId && typeof itemId === 'string' && itemId.length > 0 && itemId.length <= 512
          && appendedBytes > 0 && appended(lineEnd)) {
          state.compactionEnd = { turnId, itemId }
        }
        continue
      }
      // A truncated prefix can leave the active phase undecided. An item
      // naming the observed Turn still supplies its own progress clock.
      if (turnId && turnId === observedTurnId && observedAt > 0 && (source.type === 'event_msg'
        && (payload.type === 'item_completed' || liveEventTypes.has(payload.type))
        || source.type === 'response_item' && liveResponseTypes.has(payload.type))) {
        state.observedTurnProgressAt = Math.max(state.observedTurnProgressAt || 0, observedAt)
      }
      if (source.type === 'event_msg' && payload.type === 'task_started') {
        const start = codexRolloutTurnStart(rolloutTimestampMs, source.timestamp, payload.timestamp, payload.started_at)
        const orderedSuccessor = turnId && turnId === orderedTurn?.id && orderedTurn.predecessorId
          && (!state.turnId || state.turnId === orderedTurn.predecessorId)
        const naturalOrder = foreignTurnOrder(turnId, start, retainedTerminal)
        const followsTerminal = turnId && retainedTerminal?.precision && start.precision && state.turnId
          && state.turnId !== turnId && compareCodexTurnOrder({
            causalDomain: 'codex-rollout-turn', causalKey: state.turnId,
            turnStartedAt: retainedTerminal.at, turnStartedAtPrecisionMs: retainedTerminal.precision
          }, { causalDomain: 'codex-rollout-turn', causalKey: turnId,
            turnStartedAt: start.at, turnStartedAtPrecisionMs: start.precision }) === 'newer'
        const startedRelation = (orderedSuccessor || followsTerminal) && naturalOrder !== 'older' ? 'newer' : naturalOrder
        if (startedRelation === 'older' || startedRelation === 'unknown') {
          if (startedRelation === 'unknown') {
            noteAmbiguous(turnId)
            if (start.at && turnId && state.turnId && turnId !== state.turnId) {
              state.pendingStart = { turnId, startedAt: start.at, turnStartedAtPrecisionMs: start.precision, edgeAt: observedAt }
              pendingStartEnd = lineEnd
            }
          }
          continue
        }
        if (startedRelation === 'newer') {
          // An ordered end/start pair belongs to this rollout, even when the
          // retained Host start came from a second-granular inventory row.
          if (orderedSuccessor || followsTerminal) state.predecessorId = orderedSuccessor ? orderedTurn.predecessorId : state.turnId
          else delete state.predecessorId
          delete state.pendingStart
        }
        failedTurnId = ''
        retainedTerminal = null
        sawTurnBoundary = true
        edgeEnd = lineEnd
        startEnd = lineEnd
        itemEnd = -1
        itemAt = 0
        state.known = true
        state.phase = 'active'
        state.edge = 'task-started'
        state.turnId = turnId
        state.startedAt = start.at
        state.turnStartedAtPrecisionMs = start.precision
        state.edgeAt = observedAt
        if (startedRelation === 'newer') delete state.turnOrderUnclear
        continue
      }
      if (source.type === 'event_msg' && payload.type === 'error') {
        const errorInfo = payload.codex_error_info
        const requestOnly = errorInfo === 'thread_rollback_failed' || errorInfo === 'ThreadRollbackFailed'
          || Boolean(errorInfo?.active_turn_not_steerable || errorInfo?.ActiveTurnNotSteerable)
        if (!requestOnly && payload.will_retry !== true && state.phase === 'active' && state.turnId
          && (!payload.turn_id || turnId === state.turnId) && observedAt > 0 && observedAt >= state.startedAt) {
          failedTurnId = state.turnId
        }
        continue
      }
      if (source.type === 'event_msg' && payload.type === 'task_complete') {
        const completeStart = codexRolloutTurnStart(rolloutTimestampMs, payload.started_at)
        const completeRelation = foreignTurnOrder(turnId, completeStart)
        if (completeRelation === 'older' || completeRelation === 'unknown') {
          if (completeRelation === 'unknown') noteAmbiguous(turnId)
          continue
        }
        retainedTerminal = turnId
          ? codexRolloutTurnStart(rolloutTimestampMs, source.timestamp, payload.timestamp, payload.completed_at)
          : null
        sawTurnBoundary = true
        edgeEnd = lineEnd
        state.known = true
        state.phase = payload.error != null || turnId && turnId === failedTurnId ? 'failed' : 'completed'
        state.edge = 'task-complete'
        if (turnId) {
          if (state.turnId !== turnId || !state.startedAt) {
            state.startedAt = completeStart.at
            state.turnStartedAtPrecisionMs = completeStart.precision
          }
          state.turnId = turnId
        }
        state.edgeAt = observedAt
        if (completeRelation === 'newer') {
          delete state.turnOrderUnclear
          delete state.predecessorId
          delete state.pendingStart
        }
        continue
      }
      if (source.type === 'event_msg' && payload.type === 'turn_aborted') {
        const explicitStart = codexRolloutTurnStart(rolloutTimestampMs, payload.started_at)
        if (!state.known && !turnId) continue
        const abortRelation = foreignTurnOrder(turnId, explicitStart)
        if (abortRelation === 'older' || abortRelation === 'unknown') {
          if (abortRelation === 'unknown') noteAmbiguous(turnId)
          continue
        }
        retainedTerminal = turnId
          ? codexRolloutTurnStart(rolloutTimestampMs, source.timestamp, payload.timestamp, payload.completed_at)
          : null
        sawTurnBoundary = true
        edgeEnd = lineEnd
        state.known = true
        state.phase = 'interrupted'
        state.edge = 'turn-aborted'
        interruptedAt = turnId ? rolloutTimestampMs(source.timestamp, payload.timestamp, payload.completed_at) : 0
        if (turnId) {
          if (explicitStart.at && explicitStart.at <= observedAt) {
            state.startedAt = explicitStart.at
            state.turnStartedAtPrecisionMs = explicitStart.precision
          } else if (state.turnId !== turnId) {
            state.startedAt = 0
            state.turnStartedAtPrecisionMs = 0
          }
          state.turnId = turnId
        }
        state.edgeAt = observedAt
        if (abortRelation === 'newer') {
          delete state.turnOrderUnclear
          delete state.predecessorId
          delete state.pendingStart
        }
        continue
      }
      const identifiedItem = source.type === 'event_msg' && payload.type === 'item_completed'
        && turnId && observedAt > 0
      if (identifiedItem) {
        if (sawTurnBoundary && !(state.phase === 'active' && state.startedAt && state.turnId === turnId)) continue
        state.turnId = turnId
        if (!sawTurnBoundary) identifiedItemAt = observedAt
      }
      const liveAppend = identifiedItem || (source.type === 'event_msg' && liveEventTypes.has(payload.type))
        || (source.type === 'response_item' && liveResponseTypes.has(payload.type))
      if (!liveAppend || state.phase === 'completed' || state.phase === 'interrupted' || state.phase === 'failed'
        || turnId && state.turnId && turnId !== state.turnId) continue
      if (identifiedItem) {
        itemEnd = lineEnd
        itemAt = observedAt
      }
      edgeEnd = lineEnd
      state.known = true
      state.phase = 'active'
      state.edge = 'live-append'
      state.edgeAt = observedAt
    }
    if (!sawTurnBoundary && identifiedItemAt > 0) state.turnActivityAt = identifiedItemAt
    if (state.phase === 'active' && itemAt > 0) state.latestTurnItemAt = itemAt
    if (state.edge === 'turn-aborted' && interruptedAt > 0) state.interruptedAt = interruptedAt
    if (state.pendingStart && appendedBytes > 0 && appended(pendingStartEnd)) {
      state.pendingStart.appended = true
    }
    if (retainedTerminal?.at === state.edgeAt && retainedTerminal?.precision) {
      state.terminalAtPrecisionMs = retainedTerminal.precision
    }
    if (state.known && appendedBytes > 0 && appended(edgeEnd)) {
      state.appended = true
      if (startEnd >= 0 && appended(startEnd)) state.startAppended = true
      if (state.phase === 'active' && itemEnd >= 0 && appended(itemEnd)) {
        state.appendedTurnItemAt = itemAt
      }
    }
    return state
  }

  // An early writer sample must already cover this exact start. A live
  // item without a start, a later start, or a terminal cannot use it.
  function matchesFirstTurnStart(text, turn, sampledAt) {
    if (!turn?.id || !(turn.startedAt > 0) || turn.interruptedAt || turn.completedAt
      || ![1, 1000].includes(turn.turnStartedAtPrecisionMs)) return false
    const runtime = codexRolloutRuntimeStateText(text)
    if (!runtime.known || runtime.phase !== 'active' || runtime.turnOrderUnclear || runtime.pendingStart
      || runtime.turnId !== turn.id || runtime.turnStartedAtPrecisionMs !== 1
      || !(runtime.startedAt > 0 && runtime.startedAt <= sampledAt)) return false
    return turn.turnStartedAtPrecisionMs === 1000
      ? Math.floor(runtime.startedAt / 1000) === Math.floor(turn.startedAt / 1000)
      : runtime.startedAt === turn.startedAt
  }

  function codexRolloutRuntimeForTurn(runtime, input = {}) {
    if (!runtime?.known) return null
    const appended = input.appended === true && runtime.appended === true
    const owner = input.owner
    const currentOwner = owner?.ownerClientId && !owner.ownerDisconnectedAt
    const ownerTurn = currentOwner && owner.canonicalLatestComplete === true
      ? owner.currentCanonicalTurn : null
    const known = input.known
    const sameTurn = Boolean(runtime.turnId) && known?.lastTurnId === runtime.turnId
    const orderedSuccessor = Boolean(runtime.predecessorId) && runtime.predecessorId === known?.lastTurnId
    if (runtime.phase === 'active') {
      const knownStart = Number(known?.lastTurnStartedAt) || 0
      if (runtime.turnActivityAt > 0 && (!sameTurn || !knownStart || runtime.turnActivityAt < knownStart)) return null
      if (!appended) {
        if (!input.writable || !sameTurn || !(runtime.startedAt > 0 || runtime.turnActivityAt > 0) || input.confirmedTerminal
          || !['interrupted', 'inProgress'].includes(known.lastTurnStatus)
          || known.idleConfirmed || known.appServerLiveActive || known.activeFlags?.length || currentOwner) return null
      } else if (input.confirmedTerminal || known?.lastTurnStatus === 'completed') {
        const terminalAt = Math.max(Number(known?.lastTurnCompletedAt) || 0, Number(known?.lastTurnStartedAt) || 0,
          input.cachedTurn?.id === known?.lastTurnId ? Number(input.cachedTurn?.interruptedAt) || 0 : 0)
        if (!runtime.startAppended || !orderedSuccessor && runtime.startedAt <= terminalAt) return null
      } else if (!sameTurn && (!runtime.startedAt
        || !orderedSuccessor && runtime.startedAt < (Number(known?.lastTurnStartedAt) || 0))) {
        return null
      }
    } else if (!appended && (!input.writable || !sameTurn || !runtime.edgeAt || currentOwner
      || known.appServerLiveActive || input.confirmedTerminal)) {
      return null
    }
    if (!runtime?.turnId) return ownerTurn?.turnRef ? null : runtime
    const sameOwnerTurn = Boolean(ownerTurn?.turnRef) && ownerTurn.turnRef === input.turnRef
    if (sameOwnerTurn && runtime.phase === 'active'
      && ['completed', 'interrupted', 'failed'].includes(ownerTurn.status)) return null
    const baseline = sameOwnerTurn ? ownerTurn
      : input.cachedTurn?.id === runtime.turnId ? input.cachedTurn
        : sameTurn ? { startedAt: known.lastTurnStartedAt, turnStartedAtPrecisionMs: known.turnStartedAtPrecisionMs } : null
    const startedAt = Number(baseline?.startedAt) || 0
    const retainExactStart = runtime.phase === 'active' && runtime.turnStartedAtPrecisionMs === 1
      && baseline?.turnStartedAtPrecisionMs === 1000 && Math.floor(runtime.startedAt / 1000) * 1000 === startedAt
    if (!startedAt || retainExactStart) return runtime
    return {
      ...runtime, startedAt,
      turnStartedAtPrecisionMs: baseline.turnStartedAtPrecisionMs
        || (startedAt === runtime.startedAt ? runtime.turnStartedAtPrecisionMs : undefined)
    }
  }

  function codexRolloutPendingRootStart(runtime, known) {
    const predecessorId = known?.lastTurnId
    const parserPending = runtime?.pendingStart?.appended === true
    const candidate = parserPending ? runtime.pendingStart
      : runtime?.phase === 'active' && runtime.startAppended ? runtime : null
    if (!predecessorId || !candidate?.turnId || candidate.turnId === predecessorId || candidate.predecessorId === predecessorId) return null
    const previous = { causalDomain: 'codex-rollout-turn', causalKey: predecessorId,
      turnStartedAt: known.lastTurnStartedAt, turnStartedAtPrecisionMs: known.turnStartedAtPrecisionMs }
    const next = { causalDomain: previous.causalDomain, causalKey: candidate.turnId,
      turnStartedAt: candidate.startedAt, turnStartedAtPrecisionMs: candidate.turnStartedAtPrecisionMs }
    const order = compareCodexTurnOrder(previous, next)
    if (order !== 'unknown' && !(parserPending && order === 'newer')) return null
    return { turnId: candidate.turnId, predecessorId, edgeAt: candidate.edgeAt }
  }

  function codexRolloutTerminalForInventory(runtime, turn) {
    if (!turn?.id || runtime?.turnId !== turn.id || runtime.turnOrderUnclear || !runtime.terminalAtPrecisionMs
      || !['turn-aborted', 'task-complete'].includes(runtime.edge)) return null
    const startedAt = runtime.startedAt || turn.startedAt
    const terminalAt = runtime.edge === 'turn-aborted' ? runtime.interruptedAt : runtime.edgeAt
    if (!(startedAt > 0) || !(terminalAt >= startedAt)) return null
    return { ...turn, startedAt, turnStartedAtPrecisionMs: runtime.turnStartedAtPrecisionMs || turn.turnStartedAtPrecisionMs,
      status: runtime.phase, completedAt: terminalAt, interruptedAt: runtime.phase === 'interrupted' ? terminalAt : undefined,
      terminalAtPrecisionMs: runtime.terminalAtPrecisionMs }
  }

  return {
    revision: CODEX_ROLLOUT_RUNTIME_STATE_REVISION,
    codexRolloutRuntimeStateText: measureParse(codexRolloutRuntimeStateText),
    matchesFirstTurnStart,
    compactionItem, protectCompaction, closeCompaction,
    codexRolloutRuntimeForTurn,
    codexRolloutPendingRootStart,
    codexRolloutTerminalForInventory
  }
}

module.exports = {
  CODEX_ROLLOUT_RUNTIME_STATE_REVISION,
  createCodexRolloutRuntimeState
}
