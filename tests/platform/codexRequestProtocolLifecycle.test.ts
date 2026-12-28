import { createRequire } from 'node:module'
import { describe, expect, it } from 'vitest'

const require = createRequire(import.meta.url)
const { codexDesktopStreamMessageDecision } = require('../../preload/codex/desktop-protocol.cjs')
const { createCodexDesktopRequestProjection } = require('../../preload/codex/desktop-request-projection.cjs')
const { createCodexDesktopShadow } = require('../../preload/codex/desktop-shadow.cjs')
const { codexWaitingEvidenceVisible: visible } = require('../../preload/codex/waiting-evidence.cjs').createCodexWaitingEvidence()

const threadId = 'fixture-member'
const turnId = 'fixture-turn'
const owner = 'fixture-owner'
const command = 'item/commandExecution/requestApproval'
const input = 'item/tool/requestUserInput'
const mcp = 'mcpServer/elicitation/request'
const startedAtMs = 1_900_000_000_123

function fixture() {
  let sequence = 0
  const deps = {
    record: (value: any) => value && typeof value === 'object' ? value : {},
    timestampMs: (value: unknown) => typeof value === 'number' && value > 0 ? value : 0,
    nextLiveEvidenceSequence: () => ++sequence,
    waitingEvidenceVisible: visible,
    causalKey: (_provider: string, _task: string, ref: string) => ref
  }
  const p = createCodexDesktopRequestProjection(deps)
  const s = createCodexDesktopShadow({ ...deps, validThreadId: validMember,
    reduceWaitingEdge: () => ({}), activityStatus: (runtime: any) => ({ status: runtime.type, activeFlags: runtime.activeFlags }),
    projectedRequest: p.codexDesktopProjectedRequest, projectedRequests: p.codexDesktopProjectedRequests })
  const state = { inputClearSequence: 0, resolvedRequestSequences: new Map(), requestHistory: [] }
  const bridge = {
    shadows: new Map(), sideShadows: new Map(), streamGeneration: 1,
    streamProtocolFor: () => ({ available: true, ownerClientId: owner }),
    waitingStateFor: () => state, scheduleWaitingEdgeRefresh() {}, recordWaitingResolutionOnShadow() {},
    clearWaitingEvidence(_member: string, flags: string[], { sequence }: { sequence: number }) {
      if (flags.includes('waitingOnUserInput')) state.inputClearSequence = sequence
    },
    resolveWaitingRequestObservations(member: string, requests: any[], seq: number, shadow: any) {
      return p.codexDesktopResolveWaitingRequestObservations(bridge, member, requests, seq, shadow, 400, visible)
    }
  }
  const decide = (change: any) => codexDesktopStreamMessageDecision({
    type: 'broadcast', method: 'thread-stream-state-changed', sourceClientId: owner, version: 13,
    params: { hostId: 'local', conversationId: threadId, change }
  }, { clientId: 'observer', validThreadId: validMember, previousShadow: bridge.shadows.get(threadId) })
  function validMember(id: string) { return id === threadId }
  function snapshot(requests: any[], activeFlags: string[] = [], activeTurn = turnId) {
    const previous = bridge.shadows.get(threadId)
    const change = { type: 'snapshot', revision: (previous?.revision || 0) + 1,
      conversationState: { threadRuntimeStatus: { type: 'active', activeFlags }, requests,
        turns: [{ turnId: activeTurn, status: 'inProgress', items: [] }] } }
    expect(decide(change).kind).toBe('snapshot')
    const current = s.codexDesktopShadowFromSnapshot(change, previous, state, threadId)
    current.ownerClientId = owner
    p.codexDesktopRefreshRequestCoverage(current, previous)
    p.codexDesktopBindRequestScope(bridge, threadId, current, previous, owner)
    const removed = p.codexDesktopRemovedWaitingRequests(previous?.requests, current.requests, current)
    bridge.resolveWaitingRequestObservations(threadId, removed, 0, current)
    s.codexRememberDesktopRequestObservations(state, current.requests)
    bridge.shadows.set(threadId, current)
    return current
  }
  const hash = (id: string | number) => p.codexDesktopRequestCorrelation({ id })
  const resolve = (requestId: string | number, scope = {}) => p.codexDesktopResolveServerRequest(
    bridge, threadId, p.codexDesktopRequestCorrelation({ requestId }), scope, 400)
  const interactions = () => p.codexDesktopCompanionInteractionsForParent(
    bridge, threadId, { key: 'codex-fixture' }, () => 'side', visible).interactions
  return { p, s, snapshot, hash, resolve, interactions, decide }
}

describe('Codex native requests and Desktop delivery', () => {
  it.each([command, 'item/fileChange/requestApproval', 'item/permissions/requestApproval', mcp,
    'execCommandApproval', 'applyPatchApproval', input])('opens and resolves %s by typed envelope id', method => {
    const { snapshot, interactions, resolve, hash } = fixture()
    const legacy = method === 'execCommandApproval' || method === 'applyPatchApproval'
    const params = legacy ? { conversationId: threadId, callId: 'fixture-call' }
      : { threadId, turnId: method === mcp ? null : turnId, itemId: 'fixture-item' }
    const request = { method, id: 0, params }
    const current = snapshot([request])
    expect(current.requests[0]).toMatchObject({ nativeMemberRef: hash(threadId), identityExact: true })
    if (method === mcp || legacy) expect(current.requests[0]).not.toHaveProperty('nativeTurnRef')
    expect(interactions()).toEqual([expect.objectContaining({
      kind: method === input ? 'user-input' : 'approval', state: 'opened', exact: true
    })])
    expect(resolve('0')).toBe(false)
    expect(resolve(0)).toBe(true)
    expect(resolve(0)).toBe(false)
    snapshot([request])
    expect(interactions()).toEqual([expect.objectContaining({ state: 'resolved' })])
    expect(JSON.stringify(interactions())).not.toContain('fixture-member')
  })

  it.each(['item/tool/call', 'account/chatgptAuthTokens/refresh', 'attestation/generate',
    'item/autoApprovalReview/started', 'autoApprovalReview/strictReviewRequired', 'future/requestApproval'])(
    'keeps %s unsupported even with a misleading type', method => {
      const { snapshot, p } = fixture()
      const current = snapshot([{ id: 1, method, type: 'userInput' }, { id: 2, method: command }])
      expect(current.requestCoverageReason).toBe('request-unsupported')
      expect(current.requests.map(p.codexDesktopRequestKind)).toEqual(['', 'approval'])
      expect(p.codexDesktopRequestKind({ method, type: 'elicitation' })).toBe('')
      expect(p.codexDesktopRequestKind({ method, type: 'planChoice' })).toBe('')
    })

  it('does not reopen a standalone MCP elicitation when the ambient turn changes', () => {
    const { snapshot, resolve, interactions } = fixture()
    const request = { method: mcp, id: 'fixture-server-id', params: { threadId, turnId: null, mode: 'url',
      elicitationId: 'fixture-elicitation', get url(): string { throw Error('URL read') } } }
    const first = snapshot([request]).requests[0]
    expect(resolve('fixture-server-id')).toBe(true)
    const replay = snapshot([request], [], 'other-turn').requests[0]
    expect(replay.observedSequence).toBe(first.observedSequence)
    expect(interactions()).toEqual([expect.objectContaining({ state: 'resolved' })])
  })

  it('keeps Desktop-only aliases and explicit method precedence', () => {
    const { p } = fixture()
    const kind = p.codexDesktopRequestKind
    expect(kind({ method: 'item/tool/requestOptionPicker' })).toBe('user-input')
    expect(kind({ type: 'setupCodex' })).toBe('user-input')
    expect(kind({ type: 'elicitation' })).toBe('approval')
    expect(kind({ method: command, type: 'userInput' })).toBe('approval')
    expect(kind({ method: 'requestApproval' })).toBe('')
  })

  it('never resolves an interaction from an item, callback, call, or elicitation id', () => {
    const { p } = fixture()
    for (const fields of [{ callId: 'x' }, { params: { id: 'x', callId: 'x', itemId: 'x', approvalId: 'x',
      elicitationId: 'x', requestId: 'x' } }, { id: 1, requestId: '1' }, { id: Number.MAX_SAFE_INTEGER + 1 }]) {
      const request = p.codexDesktopProjectedRequest({ ...fields, method: command })
      expect(request.identityExact).toBe(false)
      expect(request).not.toHaveProperty('correlation')
    }
  })

  it('keeps callbacks separate and refuses an ambiguous bare resolution after reuse', () => {
    const { snapshot, resolve, interactions } = fixture()
    const request = (approvalId: string) => ({ method: command, id: 7,
      params: { threadId, turnId, itemId: 'fixture-command', approvalId, startedAtMs } })
    const first = snapshot([request('fixture-a')]).requests[0]
    expect(resolve(7)).toBe(true)
    const retry = snapshot([request('fixture-b')]).requests[0]
    expect(retry.observedSequence).not.toBe(first.observedSequence)
    expect(resolve(7)).toBe(false)
    expect(interactions()).toEqual([expect.objectContaining({ state: 'opened' })])
    expect(JSON.stringify(retry)).not.toContain('fixture-')
  })

  it('does not settle a foreign legacy member even with an explicit turn and method', () => {
    const { snapshot, resolve, interactions, hash } = fixture()
    const method = 'applyPatchApproval'
    snapshot([{ method, id: 7, params: { conversationId: 'foreign', turnId } }])
    expect(resolve(7, { turnRef: hash(turnId), method })).toBe(false)
    expect(interactions()).toEqual([])
  })

  it('uses the protocol millisecond timestamp for snapshots and nested patches', () => {
    const { snapshot, s, decide } = fixture()
    const current = snapshot([{ method: command, id: 1, params: { threadId, turnId, startedAtMs } }])
    expect(current.requests[0].startedAt).toBe(startedAtMs)
    const patch = (value: number) => ({ op: 'replace', path: ['requests', 0, 'params', 'startedAtMs'], value })
    const decision = (value: number) => decide({ type: 'patches', baseRevision: 1, revision: 2, patches: [patch(value)] })
    expect(decision(-1).kind).toBe('recover')
    expect(decision(startedAtMs + 1).kind).toBe('patches')
    expect(s.codexApplyDesktopShadowPatch(current, patch(startedAtMs + 1))).toBe(true)
    expect(current.requests[0].startedAt).toBe(startedAtMs + 1)
  })

  it('preserves an independent runtime input flag after a non-blocking request resolves', () => {
    const { snapshot, interactions, resolve } = fixture()
    snapshot([{ id: 9, method: input, params: { threadId, turnId, isBlocking: false } }], ['waitingOnUserInput'])
    expect(interactions()).toHaveLength(2)
    expect(resolve(9)).toBe(true)
    expect(interactions().filter((entry: any) => entry.state === 'opened')).toHaveLength(1)
  })

  it('distinguishes explicit non-blocking input without claiming execution or a timeout', () => {
    const { snapshot, interactions, hash } = fixture()
    snapshot([false, true].map((isBlocking, id) => ({ method: input, id,
      params: { threadId, turnId, isBlocking, autoResolutionMs: 1 } })))
    const [question, blocking] = interactions()
    expect(question).toMatchObject({ kind: 'user-input', state: 'opened', asyncTurnKey: hash(turnId) })
    expect(question).not.toHaveProperty('executionContinued')
    expect(blocking).not.toHaveProperty('asyncTurnKey')
  })
})
