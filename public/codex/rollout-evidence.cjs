'use strict'

const { measureParse } = require('./resource-usage.cjs')

const { COMPANION_V7_REVISIONS } = require('../companion/contracts-v7.cjs')
const { compareCodexTurnOrder } = require('../companion/branch-causality.cjs')

/**
 * Reads a Codex rollout JSONL tail and answers two questions about the thread:
 * is it waiting on the user, and does it hold a ready Plan.
 *
 * Pure text analysis with no host contact — no filesystem, no caches, no
 * timers. The caller decides how much tail to read and progressively widens it
 * until one of these returns `known: true`; that widening policy, and the byte
 * budgets it uses, stay with the caller.
 *
 * Both readers fold a line stream into a small state, and both must treat an
 * unparseable or oversized line as absent rather than as evidence. Extracting
 * them together keeps that shared discipline in one file: a rollout line is
 * untrusted input written by another process, and a reader that throws on a
 * malformed line would take down whichever scan invoked it.
 *
 * The value coercers are injected rather than imported. They are among the
 * hottest helpers in the entry — `codexRecord` alone has 211 call sites — so
 * they stay there, where a load failure cannot reach them.
 */

const CODEX_ROLLOUT_EVIDENCE_REVISION = COMPANION_V7_REVISIONS.rolloutEvidence

/** A rollout line is another process's output; refuse to read pathological ones. */
const MAX_ROLLOUT_LINE_BYTES = 1_000_000
/** Correlation ids come from the same untrusted stream. */
const MAX_CALL_ID_LENGTH = 200
const MAX_ASYNC_QUESTION_SLOTS = 100
const MAX_ASYNC_QUESTION_EDGES = 400
const ASYNC_QUESTION_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/
const ASYNC_QUESTION_TERMINALS = new Set(['aborted', 'failed', 'superseded'])
// A question, its delivery receipt, a reply and a compaction record do not
// prove that work continued. Only a later work item in this very Turn does.
const ASYNC_EXECUTION_ITEMS = new Set(['commandexecution', 'filechange', 'mcptoolcall', 'collabagenttoolcall',
  'reasoning', 'websearch', 'dynamictoolcall', 'imagegeneration'])
/** Structural mutation also proves execution when native attribution is absent. */
const PLAN_EXECUTION_ITEM_TYPES = new Set(['filechange'])
const PLAN_EXECUTION_EVENT_TYPES = new Set(['patch_apply_begin', 'patch_apply_end'])
const PLAN_CLEAR_REASONS = new Set(['cancel', 'execution-start', 'archive', 'removal'])
const QUESTION_CARD_MARKER = ':::question_for_user'
const QUESTION_CARD_OPEN = /^ {0,3}:::question_for_user(?:\{(?:recommend=([1-9]\d*))?\})?[ \t]*$/
const QUESTION_CARD_CLOSE = /^ {0,3}:::[ \t]*$/
const MARKDOWN_FENCE = /^ {0,3}(`{3,}|~{3,})(.*)$/

// A match only permits parsing. Input accepts the user role for response
// messages. Shared input rows also feed runtime, so limit that filter to the
// uncached prefix. The reader falls back to JSON for any Unicode escape.
const inputTypes = /"(?:task_started|task_complete|turn_aborted|error|item_completed|user_message|user|function_call|function_call_output|custom_tool_call|custom_tool_call_output)"/
const planTypes = new RegExp('"(?:task_started|task_complete|turn_aborted|item_completed|' +
  [...PLAN_EXECUTION_EVENT_TYPES].join('|') + ')"')
const mayAffectInput = (line, shared) => shared || inputTypes.test(line)
const mayAffectPlan = line => planTypes.test(line)

// Codex may wrap a synchronous question in an exec tool. The "completed"
// field belongs to the call record, not its reply. Recognize only a sole
// awaited invocation with literal arguments, never evaluate rollout code.
function blockingExecQuestion(payload) {
  const input = payload.input
  if (payload.name !== 'exec' || (payload.status != null && payload.status !== 'completed')
    || typeof input !== 'string' || input.length > 262144 || !input.includes('message_user__request_user_input')) return false
  const code = input.trim().replace(/^\/\/[ \t]*@exec:[^\r\n]*\r?\n\s*/, '')
  const head = /^(text\s*\(\s*)?await\s+tools\.message_user__request_user_input\s*\(\s*/.exec(code)
  if (!head) return false
  const end = head[1] ? /^\)\s*\)\s*;?$/ : /^\)\s*;?$/
  // The exec argument uses JS object keys, single or double quotes and
  // optional trailing commas. Reduce to the shape, discarding string values.
  const token = /(?:[a-zA-Z_]\w*(?=\s*:)|"(?:[^"\\\r\n]|\\.)*"|'(?:[^'\\\r\n]|\\.)*'|[{}\[\]:,])\s*/y
  let at = head[0].length
  let shape = ''
  for (let count = 0; count < 512; count++) {
    if (code[at] === ')') break
    token.lastIndex = at
    const match = token.exec(code)
    if (!match) return false
    at = token.lastIndex
    const value = match[0].trimEnd()
    if (value === ',' && (code[at] === '}' || code[at] === ']')) continue
    if (value[0] === '"' || value[0] === "'") {
      shape += code[at] === ':' ? JSON.stringify(value.slice(1, -1)) : value.length > 2 ? 'true' : 'false'
    } else {
      shape += /^[a-zA-Z_]/.test(value) ? JSON.stringify(value) : value
    }
  }
  if (!end.test(code.slice(at))) return false
  try {
    const { questions } = JSON.parse(shape)
    return Array.isArray(questions) && questions.length > 0 && questions.length <= 3
      && questions.every(q => q?.question === true && Array.isArray(q.options)
        && q.options.length >= 2 && q.options.length <= 3 && q.options.every(option => option?.label === true))
  } catch { return false }
}

function readCodexAsyncQuestionReplies(value) {
  if (typeof value !== 'string' || value.length > 262144) return []
  const match = value.trim().match(/^<send_user_message_question_reply>([\s\S]*)<\/send_user_message_question_reply>$/)
  if (!match) return []
  let payload
  try { payload = JSON.parse(match[1]) } catch { return [] }
  const replies = []
  for (const reply of (Array.isArray(payload) ? payload : [payload]).slice(0, MAX_ASYNC_QUESTION_SLOTS)) {
    if (typeof reply?.question !== 'string' || typeof reply.answer !== 'string') continue
    let key
    try { key = JSON.parse(reply.questionItemId) } catch { continue }
    if (!Array.isArray(key) || key.length !== 3 || key[0] !== 'request_user_input_async') continue
    const [, callId, slot] = key
    if (typeof callId === 'string' && ASYNC_QUESTION_ID.test(callId)
      && Number.isInteger(slot) && slot >= 0 && slot < MAX_ASYNC_QUESTION_SLOTS) replies.push({ callId, slot })
  }
  return replies
}

function hasCodexQuestionCard(value) {
  if (typeof value !== 'string' || !value.includes(QUESTION_CARD_MARKER)) return false
  let fence = ''
  let card = null
  let valid = false
  for (const line of value.split(/\r?\n/)) {
    const code = MARKDOWN_FENCE.exec(line)
    if (fence) {
      if (code?.[1][0] === fence[0] && code[1].length >= fence.length && !code[2].trim()) fence = ''
      continue
    }
    if (code) {
      if (card) return false
      fence = code[1]
      continue
    }
    if (/^ {0,3}:::question_for_user(?=[{\s]|$)/.test(line)) {
      const opening = QUESTION_CARD_OPEN.exec(line)
      if (!opening || card || valid) return false
      card = { recommendation: Number(opening[1]) || 0, lines: [] }
    } else if (card && QUESTION_CARD_CLOSE.test(line)) {
      if (!validQuestionCardBody(card)) return false
      valid = true
      card = null
    } else if (card) {
      card.lines.push(line)
    }
  }
  return valid && !card
}

function validQuestionCardBody({ recommendation, lines }) {
  const body = lines.join('\n').trim()
  if (!body) return false
  const [prompt, ...rest] = body.split('\n')
  const option = /^ {0,3}(\d{1,9})[.)][ \t]+\S/
  const block = /^ {0,3}(?:#{1,6}(?:[ \t]|$)|>|[-*+][ \t]+|:::)/
  const heading = /^ {0,3}#{1,6}[ \t]+\S/.test(prompt)
  if (!heading && (block.test(prompt) || option.test(prompt))) return false
  let choices = 0
  let hasPromptDescription = false
  let promptDescriptionEnded = false
  for (const line of rest) {
    if (!line.trim()) {
      if (!choices && hasPromptDescription) promptDescriptionEnded = true
      continue
    }
    const match = option.exec(line)
    if (match) {
      if (!choices && Number(match[1]) !== 1) return false
      choices++
      continue
    }
    if (block.test(line) || (choices ? !/^(?: {3,}|\t)/.test(line) : promptDescriptionEnded)) return false
    if (!choices) hasPromptDescription = true
  }
  return recommendation <= choices
}

function codexRolloutTurnStart(timestampMs, ...values) {
  for (const value of values) {
    const at = timestampMs(value)
    if (!at) continue
    const numeric = ['number', 'string'].includes(typeof value) ? Number(value) : NaN
    let precision = 0
    if (numeric === at || Number.isFinite(numeric) && !Number.isInteger(numeric)) precision = 1
    else if (numeric * 1000 === at) precision = 1000
    else if (typeof value === 'string' && /T\d\d:\d\d:\d\d/.test(value)) precision = /\d\d\.\d+/.test(value) ? 1 : 1000
    return { at, precision }
  }
  return { at: 0, precision: 0 }
}

function createCodexRolloutEvidence(dependencies = {}) {
  const record = dependencies.record
  const timestampMs = dependencies.timestampMs
  if (typeof record !== 'function' || typeof timestampMs !== 'function') {
    throw new TypeError('codex rollout evidence requires record and timestampMs')
  }

  /**
   * First usable timestamp across the candidates, tolerating both epoch numbers
   * and ISO strings — rollout writers use either depending on the field.
   */
  function codexRolloutTimestampMs(...values) {
    for (const value of values) {
      const numeric = timestampMs(value)
      if (numeric) return numeric
      if (typeof value === 'string') {
        const parsed = Date.parse(value)
        if (Number.isFinite(parsed) && parsed > 0) return parsed
      }
    }
    return 0
  }

  function codexReliableTurnId(payload) {
    const turnId = payload?.turn_id
    return typeof turnId === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/.test(turnId) ? turnId : ''
  }

  function codexRolloutPendingUserInputStateText(text, initialCorrelations, knownTurnId = '', previousQuestions, previousTerminal,
    previousIdentityOverflow, previousFinalAnswer, previousBlocking, reader) {
    const calls = new Map()
    // Synchronous request_user_input has a call id but no async question
    // slot. Preserve its own closure even when a later call is already open.
    const blockingEdges = new Map()
    // The wire format is part of the key. A custom tool output cannot
    // settle a function call, even when both have the same call_id.
    const callKey = (id, exec) => (exec ? 'exec:' : 'function:') + id
    const noteBlocking = (callId, owner, state) => {
      if (!owner?.turnId || !owner.since) return
      const key = JSON.stringify([owner.turnId, callKey(callId, owner.exec)])
      const previous = blockingEdges.get(key)
      if (previous && previous.state !== 'opened') return
      if (!previous && blockingEdges.size >= MAX_ASYNC_QUESTION_EDGES) {
        const closed = [...blockingEdges].find(([, value]) => value.state !== 'opened')
        if (!closed) return
        blockingEdges.delete(closed[0])
      }
      blockingEdges.set(key, { turnId: owner.turnId, callId, state, blocking: true, at: owner.since,
        ...(owner.exec || previous?.exec ? { exec: true } : {}) })
    }
    if (knownTurnId && Array.isArray(previousBlocking)) for (const entry of previousBlocking) {
      if (entry?.turnId === knownTurnId && entry.blocking === true) {
        const owner = { turnId: knownTurnId, since: entry.at, exec: entry.exec === true }
        noteBlocking(entry.callId, owner, entry.state)
        if (entry.state === 'opened') calls.set(callKey(entry.callId, owner.exec), { ...owner, callId: entry.callId })
      }
    }
    const asyncQuestionEdges = new Map()
    const settledQuestions = new Map()
    if (initialCorrelations instanceof Set) {
      for (const callId of initialCorrelations) {
        if (typeof callId === 'string' && callId.length <= MAX_CALL_ID_LENGTH
          && !calls.has(callKey(callId, true)) && !calls.has(callKey(callId, false))) {
          calls.set(callKey(callId, false), { turnId: knownTurnId, since: 0, callId })
        }
      }
    }
    let known = calls.size > 0
    let edge = 'none'
    let waitingSince = 0
    let currentTurnId = ''
    let currentStart = null
    let questionTurnId = ''
    let questionTurnLive = Boolean(knownTurnId)
    let failedTurnId = ''
    let questionTerminal = null
    let questionFinalAnswer = null
    let asyncQuestionOverflow = false
    let asyncQuestionTurnStarted = false
    let settledIdentityOverflow = false
    const recomputeSince = () => {
      waitingSince = 0
      for (const owner of calls.values()) {
        if (owner.since && (!waitingSince || owner.since < waitingSince)) waitingSince = owner.since
      }
    }
    if (calls.size) recomputeSince()
    const clearOwned = (turnId, includeUnscoped, continuationAt) => {
      for (const [callId, owner] of calls) {
        if (owner.turnId !== turnId && !(includeUnscoped && !owner.turnId)) continue
        // Overlapping tails can include the earlier prompt that led to this question.
        if (continuationAt && continuationAt < owner.since) continue
        noteBlocking(owner.callId, owner, 'cancelled')
        calls.delete(callId)
      }
      recomputeSince()
    }
    const questionTimeOrder = (leftAt, leftPrecision, rightAt, rightPrecision) => {
      const left = Number(leftAt) || 0
      const right = Number(rightAt) || 0
      if (left <= 0 || right <= 0) return 'unknown'
      const width = value => value === 1 || value === 1000 ? value : 0
      const leftWidth = width(leftPrecision)
      const rightWidth = width(rightPrecision)
      const pointOrder = () => left === right || right > left ? 'before' : 'after'
      if (!leftWidth && !rightWidth) return pointOrder()
      const leftSpan = leftWidth || 1
      const rightSpan = rightWidth || 1
      if (leftSpan === 1 && rightSpan === 1) return pointOrder()
      if (left + leftSpan <= right) return 'before'
      if (right + rightSpan <= left) return 'after'
      return 'unknown'
    }
    const trimSettledQuestions = () => {
      while (settledQuestions.size > MAX_ASYNC_QUESTION_EDGES) {
        settledQuestions.delete(settledQuestions.keys().next().value)
        settledIdentityOverflow = true
        asyncQuestionOverflow = true
      }
    }
    const rememberSettled = (prefix) => {
      if (settledQuestions.has(prefix)) return
      settledQuestions.set(prefix, true)
      trimSettledQuestions()
    }
    const trimAsyncQuestionEdges = () => {
      while (asyncQuestionEdges.size > MAX_ASYNC_QUESTION_EDGES) {
        let victimKeys = null
        const seen = new Set()
        for (const entry of asyncQuestionEdges.values()) {
          const prefix = JSON.stringify([entry.turnId, entry.callId, entry.slot])
          if (seen.has(prefix) || !settledQuestions.has(prefix)) continue
          seen.add(prefix)
          victimKeys = []
          for (const [key, candidate] of asyncQuestionEdges) {
            if (candidate.turnId === entry.turnId && candidate.callId === entry.callId && candidate.slot === entry.slot) {
              victimKeys.push(key)
            }
          }
          break
        }
        asyncQuestionOverflow = true
        if (!victimKeys?.length) {
          asyncQuestionEdges.delete(Array.from(asyncQuestionEdges.keys()).at(-1))
          continue
        }
        for (const key of victimKeys) asyncQuestionEdges.delete(key)
      }
    }
    const noteAsyncQuestion = (turnId, callId, slot, state, at, precision = 0, continued = false) => {
      if (!at) return
      const prefix = JSON.stringify([turnId, callId, slot])
      const key = `${prefix}:${state}`
      if (state === 'opened' && settledQuestions.has(prefix)) return
      if (asyncQuestionEdges.has(key) || asyncQuestionEdges.has(`${prefix}:resolved`)
        || asyncQuestionEdges.has(`${prefix}:cancelled`)) return
      if (state === 'opened' && settledIdentityOverflow) return
      if (state === 'resolved' || state === 'cancelled') rememberSettled(prefix)
      const stored = { turnId, callId, slot, state, at }
      if (continued && state === 'opened') stored.executionContinued = true
      if (precision === 1 || precision === 1000) stored.precision = precision
      asyncQuestionEdges.set(key, stored)
      trimAsyncQuestionEdges()
    }
    const orderAgainstTerminal = (entry) => {
      const boundary = questionTerminal.finalAnswer || questionTerminal
      if (questionTerminal.finalAnswer && entry.at === boundary.at) return 'unknown'
      return questionTimeOrder(entry.at, entry.precision || 0, boundary.at, boundary.precision)
    }
    const settleOpenEdges = () => {
      if (!questionTerminal) return
      for (const entry of [...asyncQuestionEdges.values()]) {
        if (entry.turnId !== questionTerminal.turnId || entry.state !== 'opened') continue
        if (!asyncQuestionEdges.has(JSON.stringify([entry.turnId, entry.callId, entry.slot]) + ':opened')) continue
        if (orderAgainstTerminal(entry) !== 'before') continue
        noteAsyncQuestion(entry.turnId, entry.callId, entry.slot, 'cancelled', questionTerminal.at, questionTerminal.precision)
      }
    }
    const rememberTerminal = (turnId, kind, at, precision, finalAnswer) => {
      if (!turnId || !(at > 0) || !ASYNC_QUESTION_TERMINALS.has(kind)) return
      if (questionTurnId && turnId !== questionTurnId) return
      const nextPrecision = precision === 1 || precision === 1000 ? precision : 0
      if (kind === 'superseded' && (finalAnswer?.turnId !== turnId
        || questionTimeOrder(finalAnswer.at, finalAnswer.precision, at, nextPrecision) !== 'before')) return
      if (questionTerminal?.turnId === turnId
        && questionTimeOrder(questionTerminal.at, questionTerminal.precision, at, nextPrecision) !== 'before') return
      questionTerminal = { turnId, kind, at, precision: nextPrecision, ...(kind === 'superseded' ? { finalAnswer } : {}) }
      settleOpenEdges()
    }
    const adoptPreviousTerminal = () => {
      if (!previousTerminal || typeof previousTerminal !== 'object' || !knownTurnId) return
      const turnId = typeof previousTerminal.turnId === 'string' && previousTerminal.turnId
        ? previousTerminal.turnId : knownTurnId
      if (turnId !== knownTurnId) return
      rememberTerminal(turnId, previousTerminal.kind, Number(previousTerminal.at) || 0,
        previousTerminal.precision || 0, previousTerminal.finalAnswer)
    }
    const setQuestionTurn = (turnId) => {
      if (!turnId || turnId === questionTurnId) return
      questionTurnId = turnId
      asyncQuestionEdges.clear()
      settledQuestions.clear()
      asyncQuestionOverflow = false
      asyncQuestionTurnStarted = false
      settledIdentityOverflow = false
      if (questionTerminal && questionTerminal.turnId !== turnId) questionTerminal = null
      questionFinalAnswer = null
      if (turnId !== knownTurnId) return
      if (previousFinalAnswer?.turnId === turnId) questionFinalAnswer = previousFinalAnswer
      if (!questionTerminal) adoptPreviousTerminal()
      for (const entry of previousQuestions || []) {
        if (entry?.turnId === turnId) noteAsyncQuestion(turnId, entry.callId, entry.slot, entry.state, entry.at, entry.precision || 0, entry.executionContinued)
      }
      if (previousIdentityOverflow === true) {
        settledIdentityOverflow = true
        asyncQuestionOverflow = true
      }
      settleOpenEdges()
    }
    if (knownTurnId) setQuestionTurn(knownTurnId)
    const lines = typeof text === 'string' ? (reader?.split ? reader.split(text) : text.split(/\r?\n/)) : []
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]
      if (!line || line.length > MAX_ROLLOUT_LINE_BYTES) continue
      let parsed
      try { parsed = reader ? reader.parse(line, lines.length - i, mayAffectInput) : JSON.parse(line) } catch { continue }
      if (parsed === undefined) continue
      const source = record(parsed)
      const payload = record(source.payload)
      const eventTurnId = codexReliableTurnId(payload)
      const isUserContinuation = (source.type === 'event_msg' && payload.type === 'user_message')
        || (source.type === 'response_item' && payload.type === 'message' && payload.role === 'user')
      const isTurnStart = source.type === 'event_msg' && payload.type === 'task_started'
      const isTurnEnd = source.type === 'event_msg' && (payload.type === 'task_complete' || payload.type === 'turn_aborted')
      if (isTurnStart) {
        const { at, precision } = codexRolloutTurnStart(codexRolloutTimestampMs, source.timestamp, payload.started_at)
        const start = { causalDomain: 'codex-rollout-turn', causalKey: eventTurnId,
          turnStartedAt: at, turnStartedAtPrecisionMs: precision }
        if (currentStart?.turnStartedAt && at && currentTurnId && eventTurnId && currentTurnId !== eventTurnId
          && compareCodexTurnOrder(currentStart, start) !== 'newer') continue
        // A repeated start for the same live Turn is not a response. A
        // real restart after a terminal still opens a new lifecycle.
        const repeatStart = eventTurnId && eventTurnId === (currentTurnId || knownTurnId)
          && questionTurnLive && blockingEdges.size > 0
        if (eventTurnId) {
          setQuestionTurn(eventTurnId)
          if (questionFinalAnswer && at && at !== questionFinalAnswer.at
            && questionTimeOrder(questionFinalAnswer.at, questionFinalAnswer.precision, at, precision) === 'before') {
            questionFinalAnswer = null
          }
          if (questionTerminal?.turnId === eventTurnId && at && questionTerminal.at !== at
            && questionTimeOrder(questionTerminal.at, questionTerminal.precision, at, precision) === 'before') {
            questionTerminal = null
            for (const [key, entry] of [...asyncQuestionEdges]) {
              if (entry.at !== at && questionTimeOrder(entry.at, entry.precision || 0, at, precision) === 'before') {
                asyncQuestionEdges.delete(key)
              }
            }
            settledQuestions.clear()
            settledIdentityOverflow = false
            for (const entry of asyncQuestionEdges.values()) {
              if (entry.state === 'resolved' || entry.state === 'cancelled') {
                settledQuestions.set(JSON.stringify([entry.turnId, entry.callId, entry.slot]), true)
              }
            }
            asyncQuestionOverflow = false
            trimSettledQuestions()
            trimAsyncQuestionEdges()
          }
          currentTurnId = eventTurnId
          currentStart = start
          questionTurnLive = true
          failedTurnId = ''
          asyncQuestionTurnStarted = at > 0 && precision === 1
        }
        if (repeatStart) continue
        blockingEdges.clear()
        calls.clear()
        waitingSince = 0
        known = true
        edge = 'resume'
        continue
      }
      const activeTurnId = currentTurnId || knownTurnId
      if (eventTurnId && activeTurnId && eventTurnId !== activeTurnId) continue
      if (source.type === 'event_msg' && payload.type === 'error') {
        const errorInfo = payload.codex_error_info
        const requestOnly = errorInfo === 'thread_rollback_failed' || errorInfo === 'ThreadRollbackFailed'
          || Boolean(errorInfo?.active_turn_not_steerable || errorInfo?.ActiveTurnNotSteerable)
        const at = codexRolloutTimestampMs(source.timestamp, payload.timestamp)
        if (!requestOnly && payload.will_retry !== true && questionTurnLive && activeTurnId
          && (!eventTurnId || eventTurnId === activeTurnId) && at > 0
          && (!currentStart?.turnStartedAt || at >= currentStart.turnStartedAt)) failedTurnId = activeTurnId
        continue
      }
      if (source.type === 'event_msg' && payload.type === 'item_completed' && eventTurnId) {
        const item = record(payload.item)
        if (questionTurnId === eventTurnId && asyncQuestionEdges.size && questionTurnLive
          && !questionTerminal && ASYNC_EXECUTION_ITEMS.has(String(item.type || '').toLowerCase())) {
          const stamp = codexRolloutTurnStart(codexRolloutTimestampMs, source.timestamp)
          for (const entry of asyncQuestionEdges.values()) {
            if (entry.state !== 'opened' || entry.executionContinued || entry.turnId !== eventTurnId
              || settledQuestions.has(JSON.stringify([eventTurnId, entry.callId, entry.slot]))) continue
            if (stamp.at > entry.at && questionTimeOrder(entry.at, entry.precision, stamp.at, stamp.precision) === 'before') {
              entry.executionContinued = true
            }
          }
        }
        if ((item.type === 'AgentMessage' || item.type === 'agentMessage')
          && typeof item.id === 'string' && ASYNC_QUESTION_ID.test(item.id)
          && !item.external_delivery && !item.externalDelivery) {
          if (Array.isArray(item.questions) && item.questions.length) {
            setQuestionTurn(eventTurnId)
            const stamp = codexRolloutTurnStart(codexRolloutTimestampMs, source.timestamp)
            for (let slot = 0; slot < Math.min(item.questions.length, MAX_ASYNC_QUESTION_SLOTS); slot++) {
              noteAsyncQuestion(eventTurnId, item.id, slot, 'opened', stamp.at, stamp.precision)
            }
            settleOpenEdges()
          } else if (questionTurnId === eventTurnId && asyncQuestionEdges.size > 0
            && item.phase === 'final_answer' && item.delivery == null && (item.questions == null || Array.isArray(item.questions))) {
            const stamp = codexRolloutTurnStart(codexRolloutTimestampMs, source.timestamp)
            if (stamp.at > 0 && (!questionFinalAnswer || questionTimeOrder(questionFinalAnswer.at, questionFinalAnswer.precision,
              stamp.at, stamp.precision) === 'before')) questionFinalAnswer = { turnId: eventTurnId, ...stamp }
          }
        }
      }
      if (source.type === 'response_item' && isUserContinuation && Array.isArray(payload.content) && payload.content.length === 1
        && payload.content[0]?.type === 'input_text') {
        const replies = readCodexAsyncQuestionReplies(payload.content[0].text)
        const turnId = codexReliableTurnId(payload.internal_chat_message_metadata_passthrough) || eventTurnId
        if (replies.length && turnId && (!activeTurnId || turnId === activeTurnId)) {
          setQuestionTurn(turnId)
          const stamp = codexRolloutTurnStart(codexRolloutTimestampMs, source.timestamp)
          for (const { callId, slot } of replies) noteAsyncQuestion(turnId, callId, slot, 'resolved', stamp.at, stamp.precision)
        }
        if (replies.length) continue
      }
      if (source.type === 'event_msg' && payload.type === 'turn_aborted' && eventTurnId) {
        const stamp = codexRolloutTurnStart(codexRolloutTimestampMs, source.timestamp, payload.timestamp, payload.completed_at)
        rememberTerminal(eventTurnId, 'aborted', stamp.at, stamp.precision)
      }
      if (isUserContinuation || isTurnEnd) {
        if (isTurnEnd && payload.type === 'task_complete') {
          const failed = payload.error != null || Boolean(eventTurnId && eventTurnId === failedTurnId)
          if (failed) {
            const stamp = codexRolloutTurnStart(codexRolloutTimestampMs, source.timestamp, payload.timestamp, payload.completed_at)
            rememberTerminal(eventTurnId || activeTurnId, 'failed', stamp.at, stamp.precision)
          } else if (eventTurnId && questionFinalAnswer?.turnId === eventTurnId) {
            // The final answer supplies the cutoff. Questions presented later
            // in this Turn retain their own lifecycle.
            const stamp = codexRolloutTurnStart(codexRolloutTimestampMs, source.timestamp, payload.timestamp, payload.completed_at)
            rememberTerminal(eventTurnId, 'superseded', stamp.at, stamp.precision, questionFinalAnswer)
          }
        }
        if (isTurnEnd) questionTurnLive = false
        const target = eventTurnId || activeTurnId
        if (isTurnEnd && target) for (const request of blockingEdges.values()) {
          if (request.turnId === target && request.state === 'opened') {
            noteBlocking(request.callId, { turnId: target, since: request.at, exec: request.exec }, 'cancelled')
          }
        }
        if (!target) calls.clear()
        else clearOwned(target, target === activeTurnId, isUserContinuation && codexRolloutTimestampMs(source.timestamp))
        if (!calls.size) waitingSince = 0
        known = true
        edge = isTurnEnd ? 'terminal' : 'resume'
        continue
      }
      if (source.type !== 'response_item') continue
      const callId = typeof payload.call_id === 'string' && payload.call_id.length <= MAX_CALL_ID_LENGTH
        ? payload.call_id
        : ''
      if (!callId) continue
      const exec = payload.type === 'custom_tool_call' && blockingExecQuestion(payload)
      const customReply = payload.type === 'custom_tool_call_output'
      const direct = payload.type === 'function_call' && payload.name === 'request_user_input'
      if (!(exec || direct || customReply || payload.type === 'function_call_output')) continue
      const metadata = payload.internal_chat_message_metadata_passthrough
      const nestedTurn = codexReliableTurnId(metadata)
      if (payload.turn_id != null && !eventTurnId || metadata?.turn_id != null && !nestedTurn
        || nestedTurn && nestedTurn !== (eventTurnId || activeTurnId)) continue
      const key = callKey(callId, exec || customReply)
      const since = codexRolloutTimestampMs(source.timestamp)
      if (exec || direct) {
        const owner = { turnId: eventTurnId || activeTurnId, since, exec, callId }
        const prior = blockingEdges.get(JSON.stringify([owner.turnId, key]))
        if (exec && (!since || !questionTurnLive || !(currentTurnId || nestedTurn || eventTurnId))
          || currentTurnId && !questionTurnLive
          || currentStart?.turnStartedAt && since && since < currentStart.turnStartedAt
          || prior && prior.state !== 'opened' || calls.get(key)?.since) continue
        calls.set(key, owner)
        // Never attribute an unscoped historical tail to a newer inventory turn.
        if (exec || eventTurnId || currentTurnId || previousBlocking && questionTurnLive) noteBlocking(callId, owner, 'opened')
        if (!waitingSince) waitingSince = since
        known = true
        edge = 'waiting'
      } else {
        const owner = calls.get(key)
        if (owner) {
          if (eventTurnId && owner.turnId && owner.turnId !== eventTurnId || since && since < owner.since) continue
          noteBlocking(callId, owner, 'resolved')
          calls.delete(key)
          edge = 'resume'
        } else if (customReply || calls.has(callKey(callId, true))) continue
        if (!calls.size) waitingSince = 0
        else recomputeSince()
        known = true
      }
    }
    let asyncQuestionUnordered = false
    if (questionTerminal) {
      for (const entry of asyncQuestionEdges.values()) {
        if (entry.state === 'opened' && entry.turnId === questionTerminal.turnId
          && !settledQuestions.has(JSON.stringify([entry.turnId, entry.callId, entry.slot]))
          && orderAgainstTerminal(entry) === 'unknown') {
          asyncQuestionUnordered = true
          break
        }
      }
    }
    return {
      known, pending: calls.size > 0, correlations: new Set([...calls.values()].map(owner => owner.callId)), edge, waitingSince,
      ...(blockingEdges.size ? { blockingQuestionEdges: [...blockingEdges.values()] } : {}),
      turnId: currentTurnId || knownTurnId,
      asyncQuestionOverflow, asyncQuestionTurnStarted, asyncQuestionUnordered,
      asyncQuestionIdentityOverflow: settledIdentityOverflow === true,
      ...(questionFinalAnswer ? { asyncQuestionFinalAnswer: questionFinalAnswer } : {}),
      ...(questionTerminal ? { asyncQuestionTerminal: questionTerminal } : {}),
      ...(asyncQuestionEdges.size ? { asyncQuestionEdges: [...asyncQuestionEdges.values()] } : {})
    }
  }

  function codexRolloutHasPendingUserInputText(text) {
    return codexRolloutPendingUserInputStateText(text).pending
  }

  // A late thread/status notification can echo a wait without its call id.
  // Only a real transition of the *same* previously open call can close it.
  // A tail containing a historical response or a different Turn is not enough.
  function blockingInputTransition(previous, input, known) {
    if (!input?.turnId || input.turnId !== known.lastTurnId || known.lastTurnStatus !== 'inProgress'
      || !known.activeFlags?.length || !input.blockingQuestionEdges?.length) return
    // A question and a separate approval may be outstanding simultaneously.
    // Replaying an unchanged start must not reset the live approval.
    if (input.pending && known.activeFlags.includes('waitingOnApproval')
      && input.blockingQuestionEdges.some(edge => edge.turnId === input.turnId && edge.state === 'opened')) {
      return 'with-approval'
    }
    if (!previous?.length || input.edge !== 'resume' || input.pending
      || !['app-server-live', 'persisted-decision'].includes(known.statusAuthority)) return
    const open = previous.filter(edge => edge.turnId === input.turnId && edge.state === 'opened'
      && edge.blocking && edge.at > 0 && edge.at === known.connectorWaitingSince)
    if (open.length && input.blockingQuestionEdges.some(edge =>
      edge.turnId === input.turnId && edge.blocking && edge.state === 'resolved'
      && open.some(old => old.callId === edge.callId && old.at === edge.at && old.exec === edge.exec))) return 'answered'
  }

  function codexRolloutPendingPlanStateText(text, reader) {
    if (typeof text !== 'string' || !text) {
      return {
        known: false,
        pending: false,
        planReady: false,
        planLifecycleState: 'unknown',
        planLifecycleRevision: 0,
        planClearReason: '',
        turnMode: 'unknown'
      }
    }
    let sawPlanCompletion = false
    let planReady = false
    let planLifecycleState = 'unknown'
    let planLifecycleRevision = 0
    let planClearReason = ''
    let turnMode = 'unknown'
    let currentTurnStartedAt = 0
    let currentTurnId = ''
    let planTurnId = ''
    let turnOrdinal = 0
    let planTurnOrdinal = 0
    let planEstablishedAt = 0
    let finalQuestion = null
    let questionCard = null
    const completedPlanIds = new Set()
    const clearExecutedPlan = (source, payload) => {
      const executionAt = codexRolloutTimestampMs(source.timestamp, payload.started_at, payload.completed_at)
      // Append order must establish a later default Turn, even when clocks tie.
      // A replayed older Turn/mutation cannot consume the current artifact.
      if (!planReady || turnMode !== 'default' || turnOrdinal <= planTurnOrdinal
        || currentTurnStartedAt && planEstablishedAt && currentTurnStartedAt < planEstablishedAt
        || executionAt && executionAt < Math.max(currentTurnStartedAt, planEstablishedAt)) return
      planReady = false
      planLifecycleState = 'cleared'
      planClearReason = 'execution-start'
      planLifecycleRevision = Math.max(
        planLifecycleRevision + 1,
        currentTurnStartedAt,
        executionAt
      )
    }
    const lines = reader?.split ? reader.split(text) : text.split(/\r?\n/)
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]
      if (!line || line.length > MAX_ROLLOUT_LINE_BYTES) continue
      let parsed
      try { parsed = reader ? reader.parse(line, lines.length - i, mayAffectPlan) : JSON.parse(line) } catch { continue }
      if (parsed === undefined) continue
      const source = record(parsed)
      const payload = record(source.payload)
      if (source.type !== 'event_msg') continue
      const turnId = typeof payload.turn_id === 'string' && payload.turn_id.length <= MAX_CALL_ID_LENGTH ? payload.turn_id : ''
      if (payload.type === 'task_started') {
        finalQuestion = null
        questionCard = null
        turnOrdinal += 1
        currentTurnId = turnId
        const mode = String(payload.collaboration_mode_kind || payload.collaborationModeKind || '').toLowerCase()
        turnMode = mode === 'plan' ? 'plan' : mode === 'default' ? 'default' : 'unknown'
        currentTurnStartedAt = codexRolloutTimestampMs(source.timestamp, payload.started_at)
        // Native implementation attribution consumes the latest same-thread
        // Plan even when implementation uses commands/MCP rather than patches.
        // Ordinary composer/queue/feedback turns remain non-consuming.
        if (record(payload.turn_attribution).turn_trigger === 'plan_implementation') {
          clearExecutedPlan(source, payload)
        }
        continue
      }
      if (payload.type === 'turn_aborted') {
        if (turnId === finalQuestion?.turnId) finalQuestion = null
        if (turnId === questionCard?.turnId) questionCard = null
        // Interruption is activity evidence only. It does not say whether the
        // native Plan card was cancelled, retained for later, or is about to
        // be executed. Keep an already-established lifecycle intact.
        turnMode = 'unknown'
        continue
      }
      if (payload.type === 'task_complete' && turnId === finalQuestion?.turnId) {
        questionCard = finalQuestion
      }
      if (PLAN_EXECUTION_EVENT_TYPES.has(payload.type)) {
        if (!turnId || !currentTurnId || turnId === currentTurnId) clearExecutedPlan(source, payload)
        continue
      }
      if (payload.type !== 'item_completed') continue
      const item = record(payload.item)
      const itemType = String(item.type || '').toLowerCase().replace(/[^a-z0-9]/g, '')
      if (itemType === 'agentmessage' && turnId && (!currentTurnId || turnId === currentTurnId)) {
        if (item.phase != null && item.phase !== 'final_answer') continue
        finalQuestion = line.includes(QUESTION_CARD_MARKER) && !item.external_delivery && !item.externalDelivery
          && !(Array.isArray(item.questions) && item.questions.length)
          && typeof item.id === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/.test(item.id)
          && Array.isArray(item.content) && hasCodexQuestionCard(item.content
            .filter((part) => part?.type === 'Text' && typeof part.text === 'string')
            .map((part) => part.text).join('\n'))
          ? { turnId, itemId: item.id } : null
      } else if (itemType === 'plan') {
        if (turnId && currentTurnId && turnId !== currentTurnId) continue
        // Repeated completion of one exact artifact is not a new Plan, including
        // replay after execution. Do not inspect/hash Plan prose for identity.
        const planId = typeof item.id === 'string' && item.id.length <= MAX_CALL_ID_LENGTH ? item.id : ''
        if (planId && completedPlanIds.has(planId)) continue
        if (planId) completedPlanIds.add(planId)
        planTurnOrdinal = turnOrdinal
        planTurnId = turnId || currentTurnId
        planEstablishedAt = codexRolloutTimestampMs(source.timestamp, payload.completed_at) || currentTurnStartedAt
        sawPlanCompletion = true
        planReady = true
        planLifecycleState = 'ready'
        planClearReason = ''
        planLifecycleRevision = Math.max(
          planLifecycleRevision ? planLifecycleRevision + 1 : 0,
          currentTurnStartedAt || planEstablishedAt
        )
      } else if (PLAN_EXECUTION_ITEM_TYPES.has(itemType)) {
        if (!turnId || !currentTurnId || turnId === currentTurnId) clearExecutedPlan(source, payload)
      }
    }
    return {
      // A later generic/default Turn can be a supplementary user message, so
      // task_started or AgentMessage alone cannot destroy the independent Plan
      // lifecycle. Native implementation attribution or a structural file
      // mutation is exact execution evidence.
      known: sawPlanCompletion,
      // A completed Plan establishes an actionable artifact. It does not
      // prove that a current input interaction is still open.
      pending: false,
      planReady,
      planLifecycleState,
      planLifecycleRevision,
      planClearReason,
      planTurnId,
      ...(currentTurnId ? { latestStartedTurnId: currentTurnId } : {}),
      ...(questionCard ? { questionCard } : {}),
      turnMode
    }
  }

  function codexRolloutNormalizedPlanLifecycle(value, lastTurn) {
    const source = record(value)
    const turn = record(lastTurn)
    const cleared = source.planLifecycleState === 'cleared' && PLAN_CLEAR_REASONS.has(source.planClearReason)
    const ready = !cleared && (source.planReady === true || source.pending === true)
    const revision = Number(source.planLifecycleRevision)
      || ((ready || cleared) && turn.status === 'completed' ? timestampMs(turn.startedAt) : 0)
    return {
      known: source.known === true,
      planReady: ready,
      planLifecycleState: cleared ? 'cleared' : ready ? 'ready' : 'unknown',
      planLifecycleRevision: revision,
      planClearReason: cleared ? source.planClearReason : '',
      turnMode: source.turnMode === 'plan' || source.turnMode === 'default' ? source.turnMode : 'unknown'
    }
  }

  function codexRolloutPlanClearPatch(current, value) {
    const source = codexRolloutNormalizedPlanLifecycle(value, current)
    const previousRevision = Number(record(current).planLifecycleRevision) || 0
    if (source.planLifecycleState !== 'cleared' || source.planClearReason !== 'execution-start'
      || source.planLifecycleRevision <= previousRevision) return null
    return {
      planReady: false,
      planLifecycleState: 'cleared',
      planLifecycleRevision: source.planLifecycleRevision,
      planClearReason: 'execution-start',
      planImplementationOnly: false,
      connectorPlanReady: false,
      connectorPlanLifecycleRevision: source.planLifecycleRevision,
      connectorPlanImplementationOnly: false,
      turnMode: 'default',
      connectorTurnMode: 'default'
    }
  }

  function codexMergeProjectedPlanLifecycle(projectionValue, previousValue) {
    const projection = record(projectionValue)
    const previous = record(previousValue)
    const projectionRevision = Number(projection.planLifecycleRevision) || 0
    const previousRevision = Number(previous.planLifecycleRevision) || 0
    const previousClear = previous.planLifecycleState === 'cleared' && PLAN_CLEAR_REASONS.has(previous.planClearReason)
    const projectedClear = projection.planLifecycleState === 'cleared' && PLAN_CLEAR_REASONS.has(projection.planClearReason)
    const previousKnown = previousClear || previous.planReady === true
    const projectedKnown = projectedClear || projection.planReady === true
    const acceptProjection = projectedKnown && (!previousKnown || projectionRevision > previousRevision
      || projectionRevision === previousRevision && projectedClear && !previousClear)
    const current = acceptProjection ? projection : previous
    const cleared = acceptProjection ? projectedClear : previousClear
    const ready = !cleared && current.planReady === true
    return {
      planReady: ready,
      planLifecycleState: cleared ? 'cleared' : ready ? 'ready' : 'unknown',
      planLifecycleRevision: cleared || ready ? Number(current.planLifecycleRevision) || 0 : 0,
      planClearReason: cleared ? current.planClearReason : ''
    }
  }

  return {
    revision: CODEX_ROLLOUT_EVIDENCE_REVISION,
    codexRolloutTimestampMs,
    blockingInputTransition,
    codexRolloutPendingUserInputStateText: measureParse(codexRolloutPendingUserInputStateText),
    codexRolloutHasPendingUserInputText,
    codexRolloutPendingPlanStateText: measureParse(codexRolloutPendingPlanStateText),
    codexRolloutNormalizedPlanLifecycle,
    codexRolloutPlanClearPatch,
    codexMergeProjectedPlanLifecycle
  }
}

module.exports = {
  CODEX_ROLLOUT_EVIDENCE_REVISION,
  readCodexAsyncQuestionReplies,
  MAX_ROLLOUT_LINE_BYTES,
  MAX_CALL_ID_LENGTH,
  codexRolloutTurnStart,
  createCodexRolloutEvidence
}
