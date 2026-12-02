import { createRequire } from 'node:module'
import { describe, expect, it } from 'vitest'

const require = createRequire(import.meta.url)
const { selectCodexGoalEvidenceV7 } = require('../../preload/companion/evidence-adapter-v7.cjs')
const { createCodexDesktopShadow } = require('../../preload/codex/desktop-shadow.cjs')
const { createCodexDesktopActivityResolution } = require('../../preload/codex/desktop-activity-resolution.cjs')
const { createCodexDesktopRequestProjection } = require('../../preload/codex/desktop-request-projection.cjs')
const { codexWaitingEvidenceVisible } = require('../../preload/codex/waiting-evidence.cjs').createCodexWaitingEvidence()

function harness(shadowFactory = createCodexDesktopShadow) {
  let sequence = 0
  const deps = {
    record: (value: any) => value && typeof value === 'object' ? value : {},
    timestampMs: (value: any) => typeof value === 'number' ? value : 0,
    waitingEvidenceVisible: codexWaitingEvidenceVisible,
    nextLiveEvidenceSequence: () => ++sequence
  }
  const projection = createCodexDesktopRequestProjection(deps)
  const shadow = shadowFactory({ ...deps,
    validThreadId: () => false, reduceWaitingEdge: () => ({}),
    activityStatus: (value: any) => value ? { status: value.type, activeFlags: value.activeFlags } : null,
    projectedRequest: projection.codexDesktopProjectedRequest,
    projectedRequests: projection.codexDesktopProjectedRequests
  })
  const question = { type: 'agentMessage', id: 'secret-id', questions: [{ title: 'secret prompt' }] }
  const reply = { type: 'steeringUserMessage', status: 'accepted', input: [{ type: 'text', text:
    '<send_user_message_question_reply>' + JSON.stringify({ questionItemId: JSON.stringify(['request_user_input_async', 'secret-id', 0]), question: 'secret prompt', answer: 'secret answer' }) + '</send_user_message_question_reply>' }] }
  const snapshot = (items: any[], previous?: any, status = 'inProgress', turnId: any = 'turn') => shadow.codexDesktopShadowFromSnapshot({ revision: 1, conversationState: {
    threadRuntimeStatus: { type: 'active', activeFlags: [] }, requests: [], turns: [{ turnId, status, items }]
  } }, previous)
  return { shadow, projection, question, reply, snapshot }
}

describe('Desktop Plan request classification', () => {
  it.each([
    [{ type: 'plan', method: 'item/plan/requestChoice' }, 'plan-choice'],
    [{ type: 'plan', method: 'item/plan/requestUserInput' }, 'plan-choice'],
    [{ type: 'planChoice' }, 'plan-choice'],
    [{ type: 'plan', method: 'item/plan/requestImplementation' }, 'plan-implementation']
  ])('projects a current %j request into the interaction lane', (input, kind) => {
    const { projection } = harness()
    const request = projection.codexDesktopProjectedRequest({ ...input, requestId: 'plan-request-fixture' }, 100)
    expect(projection.codexDesktopRequestKind(request)).toBe(kind)
    expect(projection.codexDesktopRequestFlag(request)).toBe('waitingOnUserInput')

    const bridge = {
      shadows: new Map([['parent', {
        requests: [request], requestSetRevision: 1, requestSetComplete: true,
        requestSetAuthority: 'provider-live', runtime: { type: 'idle', activeFlags: [] }
      }]]),
      sideShadows: new Map()
    }
    const evidence = projection.codexDesktopCompanionInteractionsForParent(
      bridge, 'parent', { key: 'codex-fixture' }, () => 'side-ref', () => true
    )
    expect(evidence.interactions).toEqual([expect.objectContaining({
      taskKey: 'codex-fixture', kind, state: 'opened', exact: true
    })])
    expect(JSON.stringify(evidence)).not.toContain('plan-request-fixture')
  })

  it('does not turn an unrelated Plan artifact into a waiting request', () => {
    const { projection } = harness()
    expect(projection.codexDesktopRequestFlag({ type: 'plan', method: 'item/plan/completed' })).toBe('')
    expect(projection.codexDesktopRequestKind({ type: 'plan', method: 'item/plan/completed' })).toBe('')
  })
})

describe('Desktop planImplementation Item lifecycle', () => {
  const thread = 'private-member'
  const turnId = 'private-turn'
  const item = (completed: any = false, id = turnId) => ({
    type: 'planImplementation', id: `implement-plan:${id}`, turnId: id, isCompleted: completed,
    get planContent(): string { throw Error('Plan body was read') }
  })
  const request = (id = turnId, member = thread) => ({
    method: 'item/plan/requestImplementation', id: `implement-plan:${id}`, params: {
      threadId: member, turnId: id, get planContent(): string { throw Error('request body was read') }
    }
  })
  const turn = (items: any[], fields = {}) => ({ turnId, turnStartedAtMs: 100, status: 'completed', items, ...fields })
  const history = (turns: any[], status = 'exhausted', generation = 1) => ({
    kind: 'canonical', history: { generation, islands: [{ newerBoundary: { status },
      entries: turns.map(value => ({ value: `turn:${value.turnId}` })) }],
      entitiesByKey: Object.fromEntries(turns.map(value => [`turn:${value.turnId}`, value])) }
  })
  function replay() {
    const { shadow, projection } = harness()
    const states = new Map()
    const profile = { available: true, ownerClientId: 'owner-a', generation: 1 }
    const bridge = {
      shadows: new Map(), sideShadows: new Map(), streamGeneration: 1, streamProtocolFor: () => profile,
      waitingStateFor(member: string) {
        if (!states.has(member)) states.set(member, { resolvedRequestSequences: new Map(), requestHistory: [] })
        return states.get(member)
      },
      recordWaitingResolutionOnShadow() {},
      resolveWaitingRequestObservations(member: string, values: any[], sequence: number, current: any) {
        return projection.codexDesktopResolveWaitingRequestObservations(bridge, member, values, sequence, current, 400, codexWaitingEvidenceVisible)
      }
    }
    function accept(member: string, current: any, previous: any) {
      projection.codexDesktopBindRequestScope(bridge, member, current, previous, profile.ownerClientId)
      projection.codexDesktopRetainCausallyOpenRequests(current, previous, false, bridge, member)
      const removed = projection.codexDesktopRemovedWaitingRequests(previous?.requests, current.requests)
      bridge.resolveWaitingRequestObservations(member, removed, 0, current)
      shadow.codexRememberDesktopRequestObservations(current.waitingState, current.requests)
      current.ownerClientId = profile.ownerClientId
      if (member === thread) bridge.shadows.set(member, current)
      else { current.parentThreadId = thread; bridge.sideShadows.set(member, current) }
      return current
    }
    function snapshot(fields: any, member = thread) {
      const previous = bridge.shadows.get(member) || bridge.sideShadows.get(member)
      const state = bridge.waitingStateFor(member)
      const current = shadow.codexDesktopShadowFromSnapshot({ revision: (previous?.revision || 0) + 1, conversationState: {
        id: member, threadRuntimeStatus: { type: 'idle', activeFlags: [] }, requests: [], turns: [], ...fields
      } }, previous, state)
      return accept(member, current, previous)
    }
    function patch(list: any[], member = thread) {
      const current = bridge.shadows.get(member) || bridge.sideShadows.get(member)
      const candidate = shadow.cloneCodexDesktopValue(current)
      for (const op of list) if (!shadow.codexApplyDesktopShadowPatch(candidate, op)) return false
      const previous = { ...current }
      shadow.commitCodexDesktopShadowCandidate(current, candidate)
      return accept(member, current, previous)
    }
    const evidence = () => projection.codexDesktopCompanionInteractionsForParent(bridge, thread, { key: 'root-task' }, () => 'side-ref', codexWaitingEvidenceVisible)?.interactions || []
    return { bridge, profile, snapshot, patch, evidence, projection }
  }

  it.each(['turns', 'canonical'])('keeps the native identity across %s field patches, raw request indexes and stale replays', mode => {
    const { snapshot, patch, evidence, projection, bridge } = replay()
    const fields = (items: any[], requests: any[] = []) => mode === 'turns'
      ? { turns: [turn(items)], requests } : { turnHistory: history([turn(items)]), requests }
    const prefix = mode === 'turns' ? ['turns', 0] : ['turnHistory', 'history', 'entitiesByKey', `turn:${turnId}`]
    const input = { method: 'item/tool/requestUserInput', id: 'private-input' }
    const approval = { method: 'item/fileChange/requestApproval', id: 'private-approval' }
    const first = snapshot(fields([], [input, approval]))
    patch([{ op: 'add', path: [...prefix, 'items', 0], value: item() }])
    const opened = evidence().find((value: any) => value.kind === 'plan-implementation')
    expect(opened).toMatchObject({ state: 'opened', exact: true, turnEpoch: 100, interactionRef: expect.stringMatching(/^[a-f0-9]{32}$/) })
    expect(opened.interactionRef).not.toBe(projection.codexDesktopRequestCorrelation(request()))
    const [itemOnly] = projection.codexDesktopOpenPlanItemRequests(first, bridge)
    expect(itemOnly).toMatchObject({ planTurnRef: projection.codexDesktopRequestCorrelation({ id: turnId }), observedSequence: opened.sequence })
    itemOnly.interactionState = 'cancelled'
    expect(projection.codexDesktopOpenPlanItemRequests(first, bridge)[0].interactionState).toBeUndefined()
    expect(first.requests.map((value: any) => projection.codexDesktopRequestKind(value))).toEqual(['user-input', 'approval'])
    const both = patch([{ op: 'add', path: ['requests', 1], value: request() }])
    expect(both.requests.map((value: any) => projection.codexDesktopRequestKind(value))).toEqual(['user-input', 'plan-implementation', 'approval'])
    expect(both.requests[1].observedSequence).toBe(opened.sequence)
    expect(projection.codexDesktopOpenPlanItemRequests(both, bridge)).toEqual([])
    expect(evidence().filter((value: any) => value.interactionRef === opened.interactionRef)).toHaveLength(1)
    const closed = patch([{ op: 'replace', path: [...prefix, 'items', 0, 'isCompleted'], value: true }])
    expect(closed.requests[1]).toMatchObject({ interactionState: 'resolved', observedSequence: opened.sequence })
    expect(projection.codexDesktopOpenPlanItemRequests(closed, bridge)).toEqual([])
    expect(codexWaitingEvidenceVisible(closed.waitingState, 'waitingOnUserInput', opened.sequence)).toBe(false)
    expect(evidence().map((value: any) => [value.kind, value.state])).toEqual([
      ['user-input', 'opened'], ['plan-implementation', 'resolved'], ['approval', 'opened']
    ])
    patch([{ op: 'remove', path: ['requests', 1] }])
    expect(first.requests.map((value: any) => projection.codexDesktopRequestKind(value))).toEqual(['user-input', 'approval'])
    const again = snapshot(fields([item()], [request()]))
    expect(again.requests[0].interactionState).toBe('resolved')
    expect(evidence().filter((value: any) => value.kind === 'plan-implementation')).toEqual([
      expect.objectContaining({ state: 'resolved', interactionRef: opened.interactionRef })])
    expect(JSON.stringify([again, evidence()])).not.toContain('private-')
  })

  it('reuses a native-first sequence and keeps an externally closed native request closed on an Item-only replay', () => {
    const { snapshot, bridge, evidence } = replay()
    const first = snapshot({ requests: [request()] })
    const sequence = first.requests[0].observedSequence
    const both = snapshot({ requests: [request()], turns: [turn([item()])] })
    expect(evidence()).toEqual([expect.objectContaining({ kind: 'plan-implementation', state: 'opened', sequence })])
    bridge.resolveWaitingRequestObservations(thread, both.requests, 0, both)
    snapshot({ turns: [] })
    snapshot({ turns: [turn([item()])] })
    expect(evidence().filter((value: any) => value.state === 'opened')).toEqual([])
  })

  it('accepts a completed-first snapshot and leaves the other member and other Plan request actionable', () => {
    const { snapshot, evidence, patch } = replay()
    snapshot({ turnHistory: history([turn([item(true)])]) })
    snapshot({ requests: [request(), request('other-turn')] })
    snapshot({ sideConversation: true, turns: [turn([item()])] }, 'side')
    expect(evidence().map((value: any) => [value.branchRef, value.state])).toEqual([
      ['root', 'resolved'], ['root', 'opened'], ['side-ref', 'opened']
    ])
    patch([{ op: 'replace', path: ['turns', 0, 'items', 0, 'isCompleted'], value: true }], 'side')
    expect(evidence().filter((value: any) => value.state === 'opened')).toEqual([expect.objectContaining({ branchRef: 'root' })])
  })

  it('accepts a full saved Item only on its own member and completed latest Turn', () => {
    for (const fields of [
      { turns: [turn([{ type: 'plan', id: 'artifact' }])] },
      { turns: [turn([{ type: 'planImplementation', turnId, isCompleted: false, id: 'wrong' }])] },
      { turns: [turn([item(false, 'wrong-turn')])] },
      { turns: [turn([item('false')])] },
      { turns: [turn([item()], { status: 'inProgress' })] },
      { turns: [turn([item()], { params: { threadId: 'wrong-member' } })] },
      { id: 'wrong-member', turns: [turn([item()])] },
      { turns: [turn([item()], { itemsView: 'notLoaded' })] },
      { turns: [turn([item()], { itemsPagination: { hasLoadedOldest: false } })] },
      { turnHistory: history([turn([item()])], 'available') },
      { turnHistory: history([turn([item()])]), turns: [turn([], { turnId: 'next', status: 'inProgress', turnStartedAtMs: 200 })] }
    ]) {
      const { snapshot, evidence } = replay()
      snapshot(fields)
      expect(evidence()).toEqual([])
    }
  })

  it('preserves a known pending Item on partial reads and rejects older history generations and older Turns', () => {
    const { snapshot, evidence, patch, bridge, projection } = replay()
    snapshot({ turnHistory: history([turn([item()])], 'exhausted', 3) })
    const opened = evidence()[0]
    const partial = snapshot({ turnHistory: history([turn([])], 'available', 3) })
    expect(evidence()[0]).toMatchObject({ state: 'opened', sequence: opened.sequence })
    expect(projection.codexDesktopOpenPlanItemRequests(partial, bridge)).toEqual([])
    snapshot({ turnHistory: history([turn([item(true)])], 'exhausted', 2) })
    expect(evidence()[0]).toMatchObject({ state: 'opened', sequence: opened.sequence })
    const newer = turn([], { turnId: 'next', status: 'inProgress', turnStartedAtMs: 200 })
    patch([{ op: 'add', path: ['turns', 0], value: newer }])
    expect(evidence().filter((value: any) => value.state === 'opened')).toEqual([])
    snapshot({ turnHistory: history([turn([item()])], 'exhausted', 4) })
    expect(evidence().filter((value: any) => value.state === 'opened')).toEqual([])
  })

  it.each([
    ['turns', 200], ['turns', 100], ['canonical', 100], ['canonical', 90]
  ] as const)('retires only the superseded instance in %s order at time %i and suppresses its late native replay', (source, startedAt) => {
    const { snapshot, patch, evidence, bridge, projection } = replay()
    const approval = { method: 'item/fileChange/requestApproval', id: 'approval' }
    const prior = turn([item()])
    const initial = snapshot({ ...(source === 'turns' ? { turns: [prior] } : { turnHistory: history([prior]) }), requests: [approval] })
    const opened = evidence().find((value: any) => value.kind === 'plan-implementation')
    const previousRevision = initial.requestSetRevision
    const next = turn([], { turnId: 'new-turn', status: 'inProgress', turnStartedAtMs: startedAt })
    const current = patch([source === 'turns' ? { op: 'add', path: ['turns', 1], value: next }
      : { op: 'replace', path: ['turnHistory'], value: history([prior, next]) }])
    const closed = evidence().find((value: any) => value.interactionRef === opened.interactionRef)
    expect(closed.state).toBe('resolved')
    expect(closed.sequence).toBeGreaterThan(opened.sequence)
    expect(closed.requestSetRevision).toBeGreaterThan(previousRevision)
    expect(projection.codexDesktopOpenPlanItemRequests(current, bridge)).toEqual([])
    const stale = patch([{ op: 'add', path: ['requests', 0], value: request() }])
    expect(stale.requests[0]).toMatchObject({ interactionState: 'resolved', resolutionSequence: closed.sequence })
    expect(evidence().filter((value: any) => value.state === 'opened')).toEqual([expect.objectContaining({ kind: 'approval' })])
  })

  it.each(['unrelated', 'conflicting'])('keeps an open Plan visible and withholds execution on %s Turn order until confirmed', ambiguity => {
    const { snapshot, evidence, bridge, projection } = replay()
    const prior = turn([item()])
    const next = turn([], { turnId: 'next', status: 'inProgress' })
    snapshot({ turns: [prior] })
    const opened = evidence()[0]
    const ambiguous = snapshot(ambiguity === 'unrelated' ? { turns: [next] }
      : { turns: [prior, next], turnHistory: history([next, prior]) })
    expect(evidence()).toEqual([expect.objectContaining({ interactionRef: opened.interactionRef, state: 'opened', sequence: opened.sequence })])
    expect(projection.codexDesktopOpenPlanItemRequests(ambiguous, bridge)).toEqual([])
    expect(ambiguous.waitingState.resolvedRequestSequences.has(opened.sequence)).toBe(false)
    const ordered = snapshot({ turns: [next], turnHistory: history([prior, next]) })
    const closed = evidence()[0]
    expect(evidence()).toEqual([expect.objectContaining({ interactionRef: opened.interactionRef, state: 'resolved' })])
    expect(closed.sequence).toBeGreaterThan(opened.sequence)
    expect(ordered.waitingState.resolvedRequestSequences.get(opened.sequence)).toBe(closed.sequence)
  })

  it.each(['turns', 'canonical'])('settles the exact same-Turn Item when %s is complete and the other source has a longer pending view', completedSource => {
    const { snapshot, evidence, bridge, projection } = replay()
    const pending = turn([item(), { type: 'plan' }])
    const completed = turn([item(true)])
    snapshot({ turns: [pending] })
    const opened = evidence()[0]
    const current = snapshot({ turns: [completedSource === 'turns' ? completed : pending],
      turnHistory: history([completedSource === 'canonical' ? completed : pending]), requests: [request()] })
    expect(current.requests[0]).toMatchObject({ observedSequence: opened.sequence, interactionState: 'resolved' })
    expect(projection.codexDesktopOpenPlanItemRequests(current, bridge)).toEqual([])
    expect(evidence()).toEqual([expect.objectContaining({ interactionRef: opened.interactionRef, state: 'resolved' })])
  })

  it('requires the canonical entity key, Turn and Item to identify the same Turn before opening or settling', () => {
    const { snapshot, patch, evidence, bridge, projection } = replay()
    const key = `turn:${turnId}`
    const mismatched = history([turn([item()], { turnId: 'other' })])
    mismatched.history.entitiesByKey['turn:other'] = turn([item()])
    snapshot({ turnHistory: mismatched })
    expect(evidence()).toEqual([])
    snapshot({ turnHistory: history([turn([item()])]) })
    const opened = evidence()[0]
    const wrong = patch([{ op: 'replace', path: ['turnHistory', 'history', 'entitiesByKey', key], value: turn([item(true)], { turnId: 'other' }) }])
    expect(evidence()).toEqual([expect.objectContaining({ state: 'opened', sequence: opened.sequence })])
    expect(projection.codexDesktopOpenPlanItemRequests(wrong, bridge)).toEqual([])
    patch([{ op: 'replace', path: ['turnHistory', 'history', 'entitiesByKey', key, 'turnId'], value: turnId }])
    expect(evidence()).toEqual([expect.objectContaining({ interactionRef: opened.interactionRef, state: 'resolved' })])
  })

  it('does not settle an ordinary question or a request with contradictory member or Turn bindings', () => {
    for (const other of [{ method: 'item/tool/requestUserInput', id: `implement-plan:${turnId}` },
      request(turnId, 'another-member'), { ...request(), params: { threadId: thread, turnId: 'different' } }]) {
      const { snapshot, evidence, bridge, projection } = replay()
      const state = snapshot({ turns: [turn([item(true)])], requests: [other] })
      const wrongMember = 'params' in other && other.params?.threadId !== thread
      expect(evidence()).toEqual(wrongMember ? [] : [expect.objectContaining({ state: 'opened' })])
      if (wrongMember) expect(state.requests[0].resolutionUnconfirmed).toBe(true)
      expect(state.requests[0].interactionState).toBeUndefined()
      expect(projection.codexDesktopOpenPlanItemRequests(state, bridge)).toEqual([])
    }
  })

  it('keeps native replacement and removal indexes stable after retaining a previously seen Plan', () => {
    const { snapshot, patch, evidence } = replay()
    snapshot({ turns: [turn([item()])], requests: [request()] })
    const held = patch([{ op: 'replace', path: ['requests'], value: [] }])
    expect(held.requests[0].retainedWhileIdle).toBe(true)
    const current = patch([
      { op: 'add', path: ['requests', 0], value: { method: 'item/fileChange/requestApproval', id: 'first' } },
      { op: 'add', path: ['requests', 1], value: request() },
      { op: 'remove', path: ['requests', 0] }
    ])
    expect(current.requests).toHaveLength(1)
    expect(current.requests[0].retainedWhileIdle).toBeUndefined()
    expect(evidence()).toEqual([expect.objectContaining({ kind: 'plan-implementation', state: 'opened' })])
  })

  it('isolates a rejected patch batch and drops Item-only evidence after disconnect or owner generation change', () => {
    const { snapshot, patch, evidence, bridge, profile, projection } = replay()
    const current = snapshot({ turns: [turn([item()])] })
    const opened = evidence()[0]
    const changed = { op: 'replace', path: ['turns', 0, 'items', 0, 'isCompleted'], value: true }
    expect(patch([changed, { op: 'remove', path: ['turns', 999] }])).toBe(false)
    expect(evidence()[0]).toMatchObject({ state: 'opened', sequence: opened.sequence })
    current.ownerDisconnectedAt = 1
    expect(evidence()).toEqual([])
    expect(projection.codexDesktopOpenPlanItemRequests(current, bridge)).toEqual([])
    delete current.ownerDisconnectedAt
    bridge.streamGeneration = 2
    expect(evidence()).toEqual([])
    expect(projection.codexDesktopOpenPlanItemRequests(current, bridge)).toEqual([])
    profile.generation = 2
    profile.ownerClientId = 'owner-b'
    snapshot({ turnHistory: history([turn([item()])], 'available') })
    expect(evidence()).toEqual([])
  })
})

describe('Desktop fallback interaction handoff', () => {
  function fallbackHarness() {
    let sequence = 0
    const projection = createCodexDesktopRequestProjection({
      record: (value: any) => value && typeof value === 'object' ? value : {},
      timestampMs: (value: any) => typeof value === 'number' ? value : 0,
      correlationSalt: 'ab'.repeat(16),
      nextLiveEvidenceSequence: () => ++sequence
    })
    const member = (overrides: Record<string, any> = {}) => ({
      taskKey: 'codex-a', branchRef: 'root', kind: 'user-input',
      turnEpoch: 1_790_000_000_000, waitingSince: 1_790_000_001_000,
      observedAt: 1_790_000_002_000, sequence: 1_790_000_002_000,
      authority: 'provider-snapshot', exact: true, ...overrides
    })
    const native = (interactions: any[] = [], overrides: Record<string, any> = {}) => {
      const requestSetRevision = ++sequence
      return {
        interactions: interactions.map((value) => ({
          revision: 'companion-interaction-evidence-v1', provider: 'codex',
          taskKey: 'codex-a', branchRef: 'root', interactionRef: 'cc'.repeat(16),
          kind: 'user-input', state: 'opened', sequence: requestSetRevision,
          requestSetRevision, turnEpoch: member().turnEpoch,
          authority: 'provider-live', exact: true, ...value
        })),
        interactionSets: [{
          revision: 'companion-interaction-evidence-v1', provider: 'codex',
          taskKey: 'codex-a', requestSetRevision, complete: true
        }],
        requestSetRevision,
        ...overrides
      }
    }
    const project = (members: any[], nativeEvidence: any = null) => (
      projection.codexDesktopProjectFallbackInteractions({ parentTaskKey: 'codex-a', members, nativeEvidence })
    )
    return { projection, member, native, project, allocations: () => sequence }
  }

  it('reuses one identity and live-counter sequence when only poll timestamps advance', () => {
    const { member, project, allocations } = fallbackHarness()
    const first = project([member()])
    const repeated = project([member({ observedAt: 1_790_000_099_000, sequence: 1_790_000_099_000 })])
    expect(first.interactions).toEqual([expect.objectContaining({
      sequence: 1, requestSetRevision: 1, state: 'opened'
    })])
    expect(repeated).toEqual(first)
    expect(allocations()).toBe(1)
    expect(first.requestSetRevision).toBe(1)
    expect(first.interactionSets).toEqual([])
    expect(JSON.stringify(first)).not.toContain('1790000099000')
  })

  it('closes the old fallback in the same batch as a complete native empty set', () => {
    const { member, native, project } = fallbackHarness()
    const first = project([member()])
    const evidence = native()
    const handedOff = project([member()], evidence)
    expect(handedOff.interactions).toEqual([expect.objectContaining({
      interactionRef: first.interactions[0].interactionRef,
      state: 'resolved', exact: true
    })])
    expect(handedOff.interactions[0].sequence).toBeGreaterThan(first.interactions[0].sequence)
    expect(handedOff.interactionSets).toEqual(evidence.interactionSets)
    expect(handedOff.requestSetRevision).toBe(handedOff.interactions[0].sequence)
    expect(project([member({ observedAt: 1_790_000_099_000 })]).interactions).toEqual(handedOff.interactions)
    expect(project([member()], evidence)).toEqual(handedOff)
  })

  it.each(['user-input', 'approval', 'plan-choice', 'plan-implementation'])('preserves a real native %s while retiring only the fallback', (kind) => {
    const { member, native, project } = fallbackHarness()
    const old = project([member()]).interactions[0]
    const evidence = native([{ kind }])
    const handedOff = project([member()], evidence)
    expect(handedOff.interactions).toEqual(expect.arrayContaining([
      evidence.interactions[0],
      expect.objectContaining({ interactionRef: old.interactionRef, state: 'resolved' })
    ]))
    expect(handedOff.interactions.filter((value: any) => value.state === 'opened')).toEqual(evidence.interactions)
  })

  it.each([
    ['partial', { interactions: [], interactionSets: [{ revision: 'companion-interaction-evidence-v1',
      provider: 'codex', taskKey: 'codex-a', requestSetRevision: 20, complete: false }] }],
    ['failed', { interactions: [], interactionSets: [{ revision: 'companion-interaction-evidence-v1',
      provider: 'codex', taskKey: 'codex-a', requestSetRevision: 20, complete: true }], health: 'unavailable' }],
    ['unknown', null],
    ['missing requests', { interactionSets: [{ revision: 'companion-interaction-evidence-v1',
      provider: 'codex', taskKey: 'codex-a', requestSetRevision: 20, complete: true }] }],
    ['malformed requests', { interactions: [{ taskKey: 'codex-a', kind: 'future-kind' }],
      interactionSets: [{ revision: 'companion-interaction-evidence-v1',
        provider: 'codex', taskKey: 'codex-a', requestSetRevision: 20, complete: true }] }]
  ])('retains fallback waiting on %s native evidence', (_label, nativeEvidence) => {
    const { member, project, allocations } = fallbackHarness()
    const first = project([member()])
    const next = project([member()], nativeEvidence)
    expect(next.interactions).toEqual(first.interactions)
    expect(next.interactionSets).toEqual([])
    expect(next.requestSetRevision).toBe(1)
    expect(allocations()).toBe(1)
  })

  it('merges a partial real request with the still-open fallback', () => {
    const { member, native, project } = fallbackHarness()
    const first = project([member()])
    const evidence = native([{ kind: 'approval' }], { interactionSets: [] })
    const next = project([member()], evidence)
    expect(next.interactions).toEqual(expect.arrayContaining([...first.interactions, ...evidence.interactions]))
    expect(next.interactions.every((value: any) => value.state === 'opened')).toBe(true)
  })

  it.each([null, { interactions: [], interactionSets: [] }])('retains omitted fallback candidates while authority is unknown or partial: %j', (nativeEvidence) => {
    const { member, project } = fallbackHarness()
    const first = project([member()])
    expect(project([], nativeEvidence)).toEqual(first)
    expect(project([member({ kind: '' })], nativeEvidence)).toEqual(first)
    expect(project([member({ kind: '', turnEpoch: member().turnEpoch + 10_000,
      waitingSince: member().waitingSince + 10_000 })], nativeEvidence)).toEqual(first)
  })

  it('keeps an omitted Side fallback when only the root has a complete request set', () => {
    const { member, native, project } = fallbackHarness()
    const side = member({ taskKey: 'codex-child:side-a', branchRef: 'side-a' })
    const first = project([member(), side])
    const next = project([member()], native())
    expect(next.interactions).toEqual(expect.arrayContaining([
      expect.objectContaining({ taskKey: 'codex-a', state: 'resolved' }),
      first.interactions.find((value: any) => value.taskKey === side.taskKey)
    ]))
  })

  it('never leaks cached fallback requests into another parent family', () => {
    const { projection, member, project } = fallbackHarness()
    const first = project([member()])
    const other = projection.codexDesktopProjectFallbackInteractions({
      parentTaskKey: 'codex-b', members: [member({ taskKey: 'codex-b' })]
    })
    expect(other.interactions).toEqual([expect.objectContaining({ taskKey: 'codex-b' })])
    expect(project([])).toEqual(first)
  })

  it('hands off only the complete member and keeps root and Side requests isolated', () => {
    const { member, native, project } = fallbackHarness()
    const side = member({ taskKey: 'codex-child:side-a', branchRef: 'side-a' })
    const first = project([member(), side])
    const evidence = native()
    const next = project([member(), side], evidence)
    expect(next.interactions).toEqual(expect.arrayContaining([
      expect.objectContaining({ taskKey: 'codex-a', state: 'resolved' }),
      first.interactions.find((value: any) => value.taskKey === side.taskKey)
    ]))
    const sideEvidence = native([], { interactionSets: [{ ...evidence.interactionSets[0],
      taskKey: side.taskKey, requestSetRevision: evidence.requestSetRevision + 1 }] })
    expect(project([member(), side], sideEvidence).interactions).toEqual(expect.arrayContaining([
      expect.objectContaining({ taskKey: side.taskKey, state: 'resolved' })
    ]))
    expect(project([member(), side]).interactions.every((value: any) => value.state === 'resolved')).toBe(true)
  })

  it('does not register a discarded fallback or inflate the generation behind native authority', () => {
    const { member, native, project, allocations } = fallbackHarness()
    const evidence = native([{ kind: 'approval' }])
    const before = allocations()
    const result = project([member()], evidence)
    expect(result.interactions).toEqual(evidence.interactions)
    expect(result.requestSetRevision).toBe(evidence.requestSetRevision)
    expect(allocations()).toBe(before)
    expect(project([member()]).interactions).toEqual([])
    expect(allocations()).toBe(before)
  })

  it('keeps native request-set revisions local to each member when a Side advances', () => {
    const { projection, member, native, project } = fallbackHarness()
    const old = native()
    const first = project([member()])
    const bridge = {
      shadows: new Map([['parent', { requests: [], requestSetRevision: old.requestSetRevision,
        requestSetComplete: true, runtime: { type: 'idle', activeFlags: [] } }]]),
      sideShadows: new Map([['side', { parentThreadId: 'parent', requests: [],
        requestSetRevision: 100, requestSetComplete: true, runtime: { type: 'idle', activeFlags: [] } }]])
    }
    const evidence = projection.codexDesktopCompanionInteractionsForParent(
      bridge, 'parent', { key: 'codex-a' }, () => 'side-a', () => true
    )
    expect(evidence.interactionSets.find((value: any) => value.taskKey === 'codex-a').requestSetRevision)
      .toBe(old.requestSetRevision)
    expect(project([member()], evidence).interactions).toEqual(first.interactions)
  })

  it('refuses an older Turn running event even when its observed sequence is newer', () => {
    const { member, project, native } = fallbackHarness()
    const first = project([member()])
    const clearSequence = native().requestSetRevision
    const result = project([member({ kind: '', turnEpoch: member().turnEpoch - 1_000, clearSequence })])
    expect(result.interactions).toEqual(first.interactions)
  })

  it('admits a new waiting instance or Turn but never reopens an older snapshot', () => {
    const { member, native, project } = fallbackHarness()
    const first = project([member()])
    project([member()], native())
    const later = member({ waitingSince: member().waitingSince + 100 })
    const newWait = project([later])
    const opened = newWait.interactions.filter((value: any) => value.state === 'opened')
    expect(opened).toEqual([expect.objectContaining({ state: 'opened' })])
    expect(opened[0].interactionRef).not.toBe(first.interactions[0].interactionRef)
    expect(project([member()])).toEqual(newWait)
    const newTurn = member({ turnEpoch: member().turnEpoch + 10_000, waitingSince: member().waitingSince + 10_000 })
    const latest = project([newTurn])
    expect(latest.interactions).toEqual(expect.arrayContaining([
      expect.objectContaining({ turnEpoch: newTurn.turnEpoch, state: 'opened' })
    ]))
    expect(project([later])).toEqual(latest)
  })

  it('does not let a replayed complete native set close a later fallback instance', () => {
    const { member, native, project } = fallbackHarness()
    project([member()])
    const complete = native()
    project([member()], complete)
    const later = member({ waitingSince: member().waitingSince + 100 })
    const first = project([later])
    const repeated = project([later], complete)
    expect(repeated.interactions).toEqual(first.interactions)
    expect(repeated.interactionSets).toEqual(complete.interactionSets)
    expect(repeated.requestSetRevision).toBe(first.requestSetRevision)
  })

  it('rejects a complete snapshot captured before the current fallback was observed', () => {
    const { member, native, project } = fallbackHarness()
    const stale = native()
    const first = project([member()])
    expect(project([member()], stale)).toEqual(first)
    const fresh = project([member()], native())
    expect(fresh.interactions).toEqual([expect.objectContaining({ state: 'resolved' })])
  })

  it('replays the same terminal and complete set when the first projected batch was never consumed', () => {
    const { member, native, project, allocations } = fallbackHarness()
    project([member()])
    const evidence = native()
    const discarded = project([member()], evidence)
    const before = allocations()
    expect(project([], evidence)).toEqual(discarded)
    expect(project([]).interactions).toEqual(discarded.interactions)
    expect(allocations()).toBe(before)
  })

  it.each([null, { interactions: [], interactionSets: [] }])('retires fallback on an exact newer running clear sequence without complete native authority: %j', (nativeEvidence) => {
    const { member, native, project, allocations } = fallbackHarness()
    const first = project([member()])
    const clearSequence = native().requestSetRevision
    const cleared = project([member({ kind: '', clearSequence })], nativeEvidence)
    expect(cleared.interactions).toEqual([expect.objectContaining({
      interactionRef: first.interactions[0].interactionRef, state: 'resolved',
      sequence: clearSequence, requestSetRevision: clearSequence
    })])
    expect(allocations()).toBe(clearSequence)
    expect(project([member()]).interactions).toEqual(cleared.interactions)
    expect(project([member({ kind: '', clearSequence })], nativeEvidence)).toEqual(cleared)
  })

  it.each([0, 1, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY])('keeps fallback open when running clear sequence %s is not strictly newer and valid', (clearSequence) => {
    const { member, project } = fallbackHarness()
    const first = project([member()])
    expect(project([member({ kind: '', clearSequence })])).toEqual(first)
  })

  it('does not clear an active waiting kind or another member through a running clear sequence', () => {
    const { member, native, project } = fallbackHarness()
    const side = member({ taskKey: 'codex-child:side-a', branchRef: 'side-a' })
    const first = project([member(), side])
    const clearSequence = native().requestSetRevision
    expect(project([member({ clearSequence })])).toEqual(first)
    const next = project([member({ kind: '', clearSequence })])
    expect(next.interactions).toEqual(expect.arrayContaining([
      expect.objectContaining({ taskKey: 'codex-a', state: 'resolved', sequence: clearSequence }),
      first.interactions.find((value: any) => value.taskKey === side.taskKey)
    ]))
  })

  it('keeps the two branches of one member distinct', () => {
    const { member, project } = fallbackHarness()
    const result = project([member(), member({ branchRef: 'side-a' })])
    expect(result.interactions).toHaveLength(2)
    expect(new Set(result.interactions.map((value: any) => value.interactionRef)).size).toBe(2)
    expect(project([member(), member({ branchRef: 'side-a' })])).toEqual(result)
  })

  it('clears only a revoked member and resets all temporary identities explicitly', () => {
    const { projection, member, native, project } = fallbackHarness()
    const side = member({ taskKey: 'codex-child:side-a', branchRef: 'side-a' })
    const first = project([member(), side])
    project([member()], native())
    projection.codexDesktopClearFallbackInteractions('codex-a')
    const next = project([member(), side])
    expect(next.interactions.find((value: any) => value.taskKey === side.taskKey))
      .toEqual(first.interactions.find((value: any) => value.taskKey === side.taskKey))
    expect(next.interactions.find((value: any) => value.taskKey === 'codex-a').interactionRef)
      .not.toBe(first.interactions.find((value: any) => value.taskKey === 'codex-a').interactionRef)
    projection.codexDesktopResetFallbackInteractions()
    const reset = project([member(), side])
    expect(reset.interactions.every((value: any) => !next.interactions.some((old: any) => (
      old.interactionRef === value.interactionRef
    )))).toBe(true)
  })
})

describe('Desktop root Goal source evidence', () => {
  function goalSnapshot(shadow: any, goal: any, previous?: any) {
    const state = shadow.codexDesktopShadowFromSnapshot({ revision: 1, conversationState: {
      threadRuntimeStatus: { type: 'active', activeFlags: [] }, requests: [], turns: [], threadGoal: goal
    } }, previous)
    state.ownerClientId = 'fixture-owner'
    return state
  }

  it.each(['active', 'paused', 'blocked', 'usageLimited', 'budgetLimited', 'complete'])('admits the finite owner Goal %s after an older no-Goal cache', (status) => {
    const { shadow } = harness()
    const state = goalSnapshot(shadow, { status, updatedAt: 100, objective: 'private objective' })
    const evidence = selectCodexGoalEvidenceV7(shadow.codexDesktopRootGoalEvidence(state), { goalStatus: 'none', goalUpdatedAt: 0 })
    expect(evidence).toMatchObject({ goalStatus: status, goalUpdatedAt: 100, goalFreshness: 'fresh' })
    expect(JSON.stringify(state)).not.toContain('private objective')
    const repeated = goalSnapshot(shadow, { status, updatedAt: 100 }, state)
    expect(shadow.codexDesktopRootGoalEvidence(repeated, null)).toEqual(evidence)
  })

  it('does not replace a newer Goal clock or a newer same-clock connector observation', () => {
    const { shadow } = harness()
    const state = goalSnapshot(shadow, { status: 'active', updatedAt: 100 })
    const evidence = shadow.codexDesktopRootGoalEvidence(state)
    const newer = { goalStatus: 'paused', goalUpdatedAt: 200, goalEvidenceSequence: 1 }
    const sameClock = { goalStatus: 'complete', goalUpdatedAt: 100, goalEvidenceSequence: evidence.goalEvidenceSequence + 1 }
    const cleared = { goalStatus: 'none', explicitlyCleared: true, goalUpdatedAt: 0 }
    for (const cached of [newer, sameClock, cleared]) expect(selectCodexGoalEvidenceV7(evidence, cached)).toBe(cached)
    expect(shadow.codexApplyDesktopShadowPatch(state, { op: 'replace', path: ['threadGoal'], value: { status: 'complete', updatedAt: 300 } })).toBe(true)
    expect(selectCodexGoalEvidenceV7(shadow.codexDesktopRootGoalEvidence(state), evidence)).toMatchObject({ goalStatus: 'complete', goalUpdatedAt: 300 })
  })

  it('abstains on invalid, missing, disconnected and Side Goal sources', () => {
    const { shadow } = harness()
    for (const goal of [null, undefined, {}, { status: 'active' }, { status: 'future', updatedAt: 100 }]) {
      expect(shadow.codexDesktopRootGoalEvidence(goalSnapshot(shadow, goal), null)).toBeNull()
    }
    const state = goalSnapshot(shadow, { status: 'active', updatedAt: 100 })
    delete state.ownerClientId
    expect(shadow.codexDesktopRootGoalEvidence(state, null)).toBeNull()
    state.ownerClientId = 'fixture-owner'
    state.ownerDisconnectedAt = 1
    expect(shadow.codexDesktopRootGoalEvidence(state, null)).toBeNull()
    delete state.ownerDisconnectedAt
    state.sideConversation = true
    expect(shadow.codexDesktopRootGoalEvidence(state, null)).toBeNull()
  })
})

describe('Desktop finite thread source evidence', () => {
  function sourceSnapshot(shadow: any, threadSource?: unknown, previous?: any) {
    return shadow.codexDesktopShadowFromSnapshot({ revision: 1, conversationState: {
      sideConversation: true, threadSource,
      threadRuntimeStatus: { type: 'idle', activeFlags: [] }, requests: [], turns: []
    } }, previous)
  }

  it('classifies snapshots without retaining raw source data or a previous owner classification', () => {
    const { shadow } = harness()
    const review = sourceSnapshot(shadow, 'guardian_review')
    review.ownerClientId = 'previous-owner'
    expect(review.threadSourceKind).toBe('guardian_review')
    expect(sourceSnapshot(shadow, 'vscode', review).threadSourceKind).toBe('human')
    expect(sourceSnapshot(shadow, undefined, review).threadSourceKind).toBe('unknown')
    expect(sourceSnapshot(shadow, {}, review).threadSourceKind).toBe('unknown')
    const machine = sourceSnapshot(shadow, { subAgent: { other: 'private-fixture-source' } }, review)
    expect(machine.threadSourceKind).toBe('machine')
    expect(machine).not.toHaveProperty('threadSource')
    expect(JSON.stringify(machine)).not.toContain('private-fixture-source')
  })

  it('accepts late exact source patches and clears the shadow classification on replacement or removal', () => {
    const { shadow } = harness()
    const state = sourceSnapshot(shadow)
    expect(shadow.codexApplyDesktopShadowPatch(state, { op: 'add', path: ['threadSource'], value: 'guardian_review' })).toBe(true)
    expect(state.threadSourceKind).toBe('guardian_review')
    expect(shadow.codexApplyDesktopShadowPatch(state, { op: 'replace', path: ['threadSource'], value: 'subagent' })).toBe(true)
    expect(state.threadSourceKind).toBe('machine')
    expect(shadow.codexApplyDesktopShadowPatch(state, { op: 'replace', path: ['threadSource'], value: 'guardian_review' })).toBe(true)
    expect(shadow.codexApplyDesktopShadowPatch(state, { op: 'remove', path: ['threadSource'] })).toBe(true)
    expect(state.threadSourceKind).toBe('unknown')
    expect(shadow.codexApplyDesktopShadowPatch(state, { op: 'replace', path: ['threadSource'], value: { subAgent: {} } })).toBe(true)
    expect(state.threadSourceKind).toBe('unknown')
    expect(shadow.codexApplyDesktopShadowPatch(state, { op: 'replace', path: ['threadSource', 'subAgent'], value: {} })).toBe(false)
    expect(state.threadSourceKind).toBe('unknown')
  })

  it('keeps the shadow usable with an unknown source when the classifier module is unavailable', () => {
    const filename = require.resolve('../../preload/codex/desktop-shadow.cjs')
    const moduleRequire = createRequire(filename)
    const context = { module: { exports: {} as any }, require: (name: string) => {
      if (name === './subagent-discovery.cjs') throw new Error('classifier-unavailable')
      return moduleRequire(name)
    } }
    require('node:vm').runInNewContext(require('node:fs').readFileSync(filename, 'utf8'), context)
    const { shadow } = harness(context.module.exports.createCodexDesktopShadow)
    expect(sourceSnapshot(shadow, 'guardian_review').threadSourceKind).toBe('unknown')
  })
})

describe('Desktop terminal source precedence', () => {
  const resolution = createCodexDesktopActivityResolution({
    timestampMs: (value: any) => typeof value === 'number' ? value : 0,
    validThreadId: () => true, isConfirmedTurnEvidence: () => true,
    waitingEvidenceVisible: () => true, desktopRequestFlag: () => '', desktopIsPlanImplementationRequest: () => false
  })
  const owner = { ownerClientId: 'owner', revision: 2, canonicalLatestComplete: true,
    currentCanonicalTurn: { turnRef: 'current-ref', startedAt: 100_526, status: 'inProgress' } }

  it.each(['completed', 'interrupted', 'failed'])('rejects a lower-fidelity %s result that conflicts with the same running owner Turn', (status) => {
    expect(resolution.codexDesktopTerminalConflictsWithOwner({ status, startedAt: 100_000 }, owner, 'current-ref')).toBe(true)
  })

  it('keeps source status and epoch paired, and never borrows a main epoch for a Side', () => {
    const known = { connectorLastTurnStatus: 'interrupted', connectorLastTurnStartedAt: 90_000, lastTurnStartedAt: 999_000 }
    expect(resolution.codexDesktopBranchInventoryTurn(owner, null, known, true, 'old-ref')).toEqual({})
    expect(resolution.codexDesktopBranchInventoryTurn(null, null, known, true)).toMatchObject({ lastTurnStatus: 'interrupted', turnStartedAt: 90_000 })
    expect(resolution.codexDesktopBranchInventoryTurn(null, { lastTurnStatus: 'completed', turnStartedAt: 80_000 }, known, false))
      .toMatchObject({ lastTurnStatus: 'completed', turnStartedAt: 80_000 })
  })

  it('allows matching owner terminals and a strictly newer independent Turn without mixing ids or clock precision', () => {
    const complete = { ...owner, currentCanonicalTurn: { ...owner.currentCanonicalTurn, status: 'completed' } }
    expect(resolution.codexDesktopTerminalConflictsWithOwner({ status: 'completed', startedAt: 100_000 }, complete, 'current-ref')).toBe(false)
    expect(resolution.codexDesktopTerminalConflictsWithOwner({ status: 'interrupted', startedAt: 110_000 }, owner, 'new-ref')).toBe(false)
    expect(resolution.codexDesktopTerminalConflictsWithOwner({ status: 'completed', startedAt: 100_526 }, complete, 'different-ref')).toBe(true)
    expect(resolution.codexDesktopTerminalConflictsWithOwner({ status: 'interrupted', startedAt: 90_000 }, { ...owner, ownerDisconnectedAt: 1 }, 'old-ref')).toBe(false)
  })

  it('uses the current own Turn epoch for live evidence instead of an old connector terminal epoch', () => {
    expect(resolution.codexDesktopBranchTurnFields({ shadow: owner }, {
      connectorLastTurnStatus: 'interrupted', connectorLastTurnStartedAt: 90_000
    }, { main: true, live: true, activeSequence: 3 })).toMatchObject({
      lastTurnStatus: 'inProgress', lastTurnEvidence: 'turn-started', turnStartedAt: 100_526, activeEvidenceSequence: 3
    })
  })

  it('keeps inventory identity when rejecting an independent terminal, without minting a replacement outcome', () => {
    const turn = { id: 'current', status: 'interrupted', startedAt: 100_000 }
    expect(resolution.codexDesktopInventoryTurnCandidate(turn, owner, null, 'current-ref')).toEqual({})
    expect(resolution.codexDesktopInventoryTurnCandidate(turn, owner, {
      lastTurnStatus: 'inProgress', lastTurnStartedAt: 100_526, lastTurnEvidence: 'turn-started'
    }, 'current-ref')).toMatchObject({ status: 'inProgress', startedAt: 100_526, evidence: 'turn-started' })
  })

  it('preserves a real turn-completed event when an inventory rejection races its Desktop projection', () => {
    expect(resolution.codexDesktopInventoryTurnCandidate({ status: 'interrupted', startedAt: 100_000 }, owner, {
      lastTurnId: 'current', lastTurnStatus: 'failed', lastTurnStartedAt: 100_526, lastTurnEvidence: 'turn-completed'
    }, 'current-ref')).toMatchObject({ status: 'failed', startedAt: 100_526, evidence: 'turn-completed' })
  })

  it.each(['targeted-after-exit', 'turn-completed'])('checks an already recorded %s terminal with its proper authority', (evidence) => {
    const terminal = { lastTurnStatus: 'interrupted', turnStartedAt: 100_526, lastTurnEvidence: evidence, terminalEvidenceSequence: 8 }
    const fields = resolution.codexDesktopBranchTurnFields({ shadow: owner }, {}, { terminal, main: true, idleConfirmed: true })
    if (evidence === 'targeted-after-exit') expect(fields.lastTurnStatus).toBeUndefined()
    else expect(fields).toMatchObject({ lastTurnStatus: 'interrupted', lastTurnEvidence: 'turn-completed' })
    const live = resolution.codexDesktopBranchTurnFields({ shadow: owner }, {}, {
      terminal, main: true, live: true, terminalStrictlyNewer: true, activeSequence: 7
    })
    expect(live.lastTurnStatus).toBe(evidence === 'targeted-after-exit' ? 'inProgress' : 'interrupted')
  })
})

describe('GPT async question evidence', () => {
  it('keeps anonymous identity and first-observation sequence stable across snapshots', () => {
    const { question, snapshot } = harness()
    const first = snapshot([question])
    const next = snapshot([question], first)
    expect(next.requests[0]).toMatchObject({ identityExact: true, asyncQuestion: true, observedSequence: first.requests[0].observedSequence, interactionRef: first.requests[0].interactionRef })
    expect(JSON.stringify(next)).not.toContain('secret')
  })

  it.each(['pending', 'rejected', undefined])('does not consume a %s steering reply', (status) => {
    const { question, reply, snapshot } = harness()
    expect(snapshot([question, { ...reply, status }]).requests).toHaveLength(1)
    expect(snapshot([question, reply]).requests).toHaveLength(0)
  })

  it.each(['turns', 'canonical'])('closes only older questions after an accepted normal insertion in %s', (mode) => {
    const { question, snapshot, shadow } = harness()
    const insertion = { type: 'steeringUserMessage', status: 'pending', input: [{ type: 'text', text: 'secret continuation' }] }
    const newer = { ...question, id: 'new-secret-id' }
    let state = snapshot([question, insertion, newer])
    let prefix: any[] = ['turns', 0]
    if (mode === 'canonical') {
      state = shadow.codexDesktopShadowFromSnapshot({ revision: 1, conversationState: {
        threadRuntimeStatus: { type: 'idle' }, requests: [], turns: [], turnHistory: { kind: 'canonical', history: {
          islands: [{ entries: [{ value: 'entity' }] }], entitiesByKey: {
            entity: { turnId: 'turn', status: 'completed', items: [question, insertion, newer] }
          }
        } }
      } })
      prefix = ['turnHistory', 'history', 'entitiesByKey', 'entity']
    }
    expect(state.requests).toHaveLength(2)
    const newerRef = state.requests[1].interactionRef
    expect(shadow.codexApplyDesktopShadowPatch(state, { op: 'replace', path: [...prefix, 'items', 1, 'status'], value: 'rejected' })).toBe(true)
    expect(state.requests).toHaveLength(2)
    expect(shadow.codexApplyDesktopShadowPatch(state, { op: 'replace', path: [...prefix, 'items', 1, 'status'], value: 'accepted' })).toBe(true)
    expect(state.requests).toHaveLength(1)
    expect(state.requests[0].interactionRef).toBe(newerRef)
    expect(JSON.stringify(state)).not.toContain('secret')
    expect(snapshot([question, { ...insertion, status: 'accepted' }], undefined, 'completed').requests).toHaveLength(0)
  })

  it('keeps other questions on exact partial replies, empty input and malformed reply envelopes', () => {
    const { question, reply, snapshot } = harness()
    const questions = { ...question, questions: [{}, {}] }
    expect(snapshot([questions, reply]).requests).toHaveLength(1)
    for (const text of ['', '  ', '<send_user_message_question_reply>invalid</send_user_message_question_reply>']) {
      expect(snapshot([questions, { type: 'steeringUserMessage', status: 'accepted', input: [{ type: 'text', text }] }]).requests).toHaveLength(2)
    }
  })

  it('ignores cancelled and unidentified turns', () => {
    const { question, snapshot } = harness()
    expect(snapshot([question], undefined, 'completed').requests).toHaveLength(1)
    expect(snapshot([question], undefined, 'interrupted').requests).toHaveLength(0)
    expect(snapshot([question], undefined, 'failed').requests).toHaveLength(0)
    expect(snapshot([question], undefined, 'inProgress', null).requests).toHaveLength(0)
  })

  it('retains a canonical unanswered question when the matching live turn completes', () => {
    const { question, shadow } = harness()
    const state = shadow.codexDesktopShadowFromSnapshot({ revision: 1, conversationState: {
      threadRuntimeStatus: { type: 'active', activeFlags: [] }, requests: [], turns: [],
      turnHistory: { kind: 'canonical', history: {
        islands: [{ entries: [{ value: 'entity' }] }],
        entitiesByKey: { entity: { turnId: 'turn', status: 'inProgress', items: [question] } }
      } }
    } })
    expect(state.requests).toHaveLength(1)
    expect(JSON.stringify(state)).not.toContain('secret')
    expect(shadow.codexApplyDesktopShadowPatch(state, { op: 'add', path: ['turns', 0], value: { turnId: 'turn', status: 'completed', items: [] } })).toBe(true)
    expect(state.requests).toHaveLength(1)
    expect(shadow.codexApplyDesktopShadowPatch(state, { op: 'replace', path: ['turnHistory', 'history', 'entitiesByKey', 'entity', 'status'], value: 'completed' })).toBe(true)
  })

  it('does not carry an older question into a newer active turn', () => {
    const { question, snapshot, shadow } = harness()
    const state = snapshot([question])
    expect(shadow.codexApplyDesktopShadowPatch(state, { op: 'add', path: ['turns', 1], value: { turnId: 'new-turn', status: 'inProgress', items: [] } })).toBe(true)
    expect(state.requests).toHaveLength(0)
  })

  it('keeps native request indexes independent of synthetic questions', () => {
    const { question, snapshot, shadow } = harness()
    const state = snapshot([question])
    const original = state.requests[0]
    expect(shadow.codexApplyDesktopShadowPatch(state, { op: 'add', path: ['requests', 0], value: { id: 'approval', method: 'item/fileChange/requestApproval' } })).toBe(true)
    expect(state.requests).toHaveLength(2)
    expect(shadow.codexApplyDesktopShadowPatch(state, { op: 'remove', path: ['requests', 0] })).toBe(true)
    expect(state.requests).toEqual([original])
    expect(shadow.codexApplyDesktopShadowPatch(state, { op: 'replace', path: ['turns', 0, 'items', 0, 'questions'], value: [] })).toBe(true)
    expect(state.requests).toHaveLength(0)
  })

  it.each(['turns', 'canonical'])('applies %s question and accepted-reply patches without recovery', (mode) => {
    const { question, reply, snapshot, shadow } = harness()
    const state = snapshot([{ ...question, questions: [] }])
    let prefix: any[] = ['turns', 0]
    if (mode === 'canonical') {
      shadow.codexApplyDesktopShadowPatch(state, { op: 'replace', path: ['turns'], value: [] })
      expect(shadow.codexApplyDesktopShadowPatch(state, { op: 'replace', path: ['turnHistory'], value: {
        kind: 'canonical', history: { islands: [{ entries: [{ value: 'secret-entity' }] }], entitiesByKey: {
          'secret-entity': { turnId: 'turn', status: 'inProgress', items: [{ ...question, questions: [] }] }
        } }
      } })).toBe(true)
      prefix = ['turnHistory', 'history', 'entitiesByKey', 'secret-entity']
    }
    const patch = (path: any[], value: any, op = 'replace') => shadow.codexApplyDesktopShadowPatch(state, { op, path: [...prefix, ...path], value })
    expect(patch(['items', 0, 'questions'], question.questions)).toBe(true)
    expect(state.requests).toHaveLength(1)
    const sequence = state.requests[0].observedSequence
    expect(patch(['items', 0, 'questions', 0, 'title'], 'secret wording')).toBe(true)
    expect(state.requests[0].observedSequence).toBe(sequence)
    expect(state.asyncRequestSetChanged).toBe(false)
    expect(patch(['items', 1], { ...reply, status: 'pending' }, 'add')).toBe(true)
    expect(state.requests).toHaveLength(1)
    expect(patch(['items', 1, 'status'], 'accepted')).toBe(true)
    expect(state.requests).toHaveLength(0)
    expect(JSON.stringify(state)).not.toContain('secret')
  })

  it('ignores progress metadata but still rejects malformed observed paths', () => {
    const { question, snapshot, shadow } = harness()
    const state = snapshot([question, { id: 'tool', type: 'commandExecution', status: 'inProgress' }])
    for (let index = 0; index < 50; index += 1) {
      expect(shadow.codexApplyDesktopShadowPatch(state, { op: 'replace', path: ['turns', 0, 'items', 1, 'status'], value: 'completed' })).toBe(true)
      expect(state.asyncRequestSetChanged).toBe(false)
    }
    expect(state.requests).toHaveLength(1)
    expect(shadow.codexApplyDesktopShadowPatch(state, { op: 'replace', path: ['turns', 0, 'items', 99], value: question })).toBe(false)
    expect(shadow.codexApplyDesktopShadowPatch(state, { op: 'replace', path: ['turns', 0, 'items', 0, 'questions'], value: 'invalid' })).toBe(false)
  })

  it('does not resurrect an older unanswered turn after the newest turn completed', () => {
    const { question, shadow } = harness()
    const state = shadow.codexDesktopShadowFromSnapshot({ revision: 1, conversationState: {
      threadRuntimeStatus: { type: 'idle', activeFlags: [] }, requests: [], turns: [],
      turnHistory: { kind: 'canonical', history: {
        islands: [{ entries: [{ value: 'old' }, { value: 'new' }] }],
        entitiesByKey: {
          old: { turnId: 'old', status: 'inProgress', items: [question] },
          new: { turnId: 'new', status: 'completed', items: [] }
        }
      } }
    } })
    expect(state.requests).toHaveLength(0)
  })

  it.each(['completed', 'interrupted', 'failed'])('keeps native Side input separate from a later %s generation', (status) => {
    const { question, shadow } = harness()
    const build = (items: any[] = []) => shadow.codexDesktopShadowFromSnapshot({ revision: 1, conversationState: {
      sideConversation: true, threadRuntimeStatus: { type: 'idle', activeFlags: [] }, requests: [], turns: [],
      turnHistory: { kind: 'canonical', history: {
        islands: [{ entries: [{ value: 'question' }, { value: 'aborted' }] }], entitiesByKey: {
          question: { turnId: 'question', status: 'inProgress', items: [question] },
          aborted: { turnId: 'aborted', status, items }
        }
      } }
    } })
    const current = build()
    expect(current.requests).toHaveLength(1)
    if (status === 'completed') expect(build([{ ...question, id: 'second-question' }]).requests).toHaveLength(2)
    expect(current.liveTurnRunning).toBe(false)
    const continuation = build([{ type: 'steeringUserMessage', status: 'accepted', input: [{ type: 'text', text: 'synthetic accepted continuation' }] }])
    expect(continuation.requests).toHaveLength(0)
  })

  it('does not retain answered async questions under the completed Plan exception', () => {
    const { question, reply, snapshot, projection } = harness()
    const previous = snapshot([question])
    const current = snapshot([reply], previous)
    expect(projection.codexDesktopRetainCausallyOpenRequests(current, previous, true)).toBe(false)
    expect(current.requests).toEqual([])
  })

  it('keeps a partial omission open and withholds the whole-member complete set', () => {
    const { question, shadow, projection } = harness()
    const opened = shadow.codexDesktopShadowFromSnapshot({ revision: 1, conversationState: {
      threadRuntimeStatus: { type: 'active', activeFlags: [] }, requests: [],
      turns: [{ turnId: 'turn', status: 'inProgress', items: [question] }]
    } })
    const native = projection.codexDesktopProjectedRequest({ method: 'item/tool/requestUserInput', id: 'native-block' }, 40)
    const partial = shadow.codexDesktopShadowFromSnapshot({ revision: 2, conversationState: {
      threadRuntimeStatus: { type: 'active', activeFlags: [] }, requests: [],
      turns: [{ turnId: 'turn', status: 'inProgress', items: [], itemsView: 'partial' }]
    } }, opened)
    expect(opened.asyncQuestionCoverage).toBe('unverified')
    expect(partial.asyncQuestionCoverage).toBe('partial')
    expect(partial.requests.map((request: any) => request.observedSequence)).toEqual([opened.requests[0].observedSequence])
    const unverified = shadow.codexDesktopShadowFromSnapshot({ revision: 3, conversationState: {
      threadRuntimeStatus: { type: 'active', activeFlags: [] }, requests: []
    } }, partial)
    expect(unverified.asyncQuestionCoverage).toBe('unverified')
    expect(unverified.requests.map((request: any) => request.observedSequence)).toEqual([opened.requests[0].observedSequence])
    expect(projection.codexDesktopRemovedWaitingRequests(
      [native, { ...opened.requests[0], asyncSettlement: undefined }], partial.requests)).toEqual([native])
    const bridge = { shadows: new Map([['thread-1', partial]]), sideShadows: new Map() }
    const evidence = projection.codexDesktopCompanionInteractionsForParent(
      bridge, 'thread-1', { key: 'codex-fixture' }, () => 'side-ref', () => true)
    expect(evidence.interactionSets).toEqual([])
    expect(evidence.nativeRequestSets).toEqual([expect.objectContaining({ taskKey: 'codex-fixture', complete: true })])
    expect(evidence.interactions).toEqual([expect.objectContaining({ state: 'opened', exact: true })])
    expect(JSON.stringify(partial)).not.toContain('secret')
  })

  it('publishes an exact runtime flag closure while async history is partial', () => {
    const { shadow, projection } = harness()
    const waitingState = { runtimeWaitingSequences: {}, inputClearSequence: 0 }
    const current = shadow.codexDesktopShadowFromSnapshot({ revision: 1, conversationState: {
      threadRuntimeStatus: { type: 'active', activeFlags: ['waitingOnUserInput'] }, requests: [],
      turns: [{ turnId: 'turn', status: 'inProgress', items: [], itemsView: 'partial' }]
    } }, null, waitingState)
    const bridge = { shadows: new Map([['thread-1', current]]), sideShadows: new Map() }
    const evidence = () => projection.codexDesktopCompanionInteractionsForParent(
      bridge, 'thread-1', { key: 'codex-fixture' }, () => 'side-ref', () => true)
    const opened = evidence().interactions[0]
    expect(opened).toMatchObject({ state: 'opened', kind: 'user-input' })
    current.runtime.activeFlags = []
    current.runtimeWaitingSequences = {}
    waitingState.inputClearSequence = opened.sequence + 1
    const closed = evidence()
    expect(closed.interactionSets).toEqual([])
    expect(closed.interactions).toEqual([expect.objectContaining({
      interactionRef: opened.interactionRef, state: 'resolved', exact: true, sequence: waitingState.inputClearSequence
    })])
  })

  it('answers a reused question ID only in its Turn and withholds conflicting member evidence', () => {
    const { question, reply, shadow, projection } = harness()
    const threadId = 'native-member'
    const turn = (turnId: string, status: string, items: any[], member = threadId) => ({
      turnId, status, items, itemsView: 'full', params: { threadId: member }
    })
    const sync = (revision: number, turns: any[], previous?: any) => shadow.codexDesktopShadowFromSnapshot({
      revision, conversationState: { id: threadId, sideConversation: true,
        threadRuntimeStatus: { type: 'idle', activeFlags: [] }, requests: [], turns }
    }, previous, null, threadId)
    const first = turn('first', 'inProgress', [question])
    const second = turn('second', 'completed', [question])
    const opened = sync(1, [first, second])
    expect(opened.requests).toHaveLength(2)
    const sequences = opened.requests.map((request: any) => request.observedSequence)
    const replied = sync(2, [{ ...first, items: [question, reply] }, second], opened)
    expect(replied.requests.map((request: any) => request.observedSequence)).toEqual([sequences[1]])
    expect(projection.codexDesktopRemovedWaitingRequests(opened.requests, replied.requests, replied)
      .map((request: any) => request.observedSequence)).toEqual([sequences[0]])
    const conflicting = sync(3, [turn('second', 'completed', [reply], 'other-member')], replied)
    expect(conflicting.asyncQuestionCoverage).toBe('partial')
    expect(conflicting.asyncQuestionAnswers).toEqual([])
    expect(conflicting.requests.map((request: any) => request.observedSequence)).toEqual([sequences[1]])
  })

  it('keeps an answer closure across a later turn and native patch without using the requests array', () => {
    const { question, reply, shadow, projection } = harness()
    const state = shadow.codexDesktopShadowFromSnapshot({ revision: 1, conversationState: {
      threadRuntimeStatus: { type: 'active', activeFlags: [] }, requests: [],
      turns: [{ turnId: 'turn', status: 'inProgress', items: [question] }]
    } })
    const detached = state.requests.map((request: any) => ({ ...request }))
    expect(shadow.codexApplyDesktopShadowPatch(state, { op: 'add', path: ['turns', 0, 'items', 1], value: reply })).toBe(true)
    expect(state.requests).toHaveLength(0)
    expect(state.asyncQuestionClosures).toEqual([detached[0].observedSequence])
    expect(shadow.codexApplyDesktopShadowPatch(state, { op: 'replace', path: ['turns', 0, 'status'], value: 'completed' })).toBe(true)
    expect(shadow.codexApplyDesktopShadowPatch(state, { op: 'add', path: ['requests', 0], value: {
      method: 'item/fileChange/requestApproval', id: 'native-approval' } })).toBe(true)
    expect(state.requests.map((request: any) => projection.codexDesktopRequestKind(request))).toEqual(['approval'])
    expect(state.asyncQuestionClosures).toEqual([detached[0].observedSequence])
    expect(Object.hasOwn(state.requests, 'asyncQuestionClosures')).toBe(false)
    expect(projection.codexDesktopRemovedWaitingRequests(detached, state.requests, state)).toEqual(detached)
    expect(state.asyncQuestionClosures).toEqual([])
  })

  it('merges a shorter live answer and new question by anonymous item identity', () => {
    const { question, reply, shadow, projection } = harness()
    const newer = { type: 'agentMessage', id: 'second-question', questions: [{}] }
    const history = { kind: 'canonical', history: {
      islands: [{ newerBoundary: { status: 'exhausted' }, entries: [{ value: 'turn:turn' }] }],
      entitiesByKey: { 'turn:turn': { turnId: 'turn', status: 'inProgress', items: [
        question, { type: 'agentMessage', id: 'filler-a' }, { type: 'agentMessage', id: 'filler-b' }] } } } }
    const opened = shadow.codexDesktopShadowFromSnapshot({ revision: 1, conversationState: {
      threadRuntimeStatus: { type: 'active', activeFlags: [] }, requests: [], turns: [], turnHistory: history } })
    const merged = shadow.codexDesktopShadowFromSnapshot({ revision: 2, conversationState: {
      threadRuntimeStatus: { type: 'active', activeFlags: [] }, requests: [],
      turns: [{ turnId: 'turn', status: 'inProgress', items: [reply, newer] }], turnHistory: history } }, opened)
    expect(merged.asyncQuestionCoverage).toBe('unverified')
    expect(merged.requests).toHaveLength(1)
    expect(merged.requests[0].observedSequence).not.toBe(opened.requests[0].observedSequence)
    expect(merged.asyncQuestionClosures).toEqual([opened.requests[0].observedSequence])
    expect(projection.codexDesktopRemovedWaitingRequests(
      opened.requests.map((request: any) => ({ ...request })), merged.requests, merged)).toHaveLength(1)
    const bridge = { shadows: new Map([['thread-1', merged]]), sideShadows: new Map() }
    expect(projection.codexDesktopCompanionInteractionsForParent(
      bridge, 'thread-1', { key: 'codex-fixture' }, () => 'side-ref', () => true).interactionSets).toEqual([])
  })

  it('publishes a complete interaction set only for a full async view', () => {
    const { question, shadow, projection } = harness()
    const full = shadow.codexDesktopShadowFromSnapshot({ revision: 1, conversationState: {
      threadRuntimeStatus: { type: 'active', activeFlags: [] }, requests: [ {
        method: 'item/tool/requestUserInput', id: 'native-block' }],
      turns: [{ turnId: 'turn', status: 'inProgress', items: [question], itemsView: 'full' }] } })
    expect(full.asyncQuestionCoverage).toBe('complete')
    const bridge = { shadows: new Map([['thread-1', full]]), sideShadows: new Map() }
    const evidence = projection.codexDesktopCompanionInteractionsForParent(
      bridge, 'thread-1', { key: 'codex-fixture' }, () => 'side-ref', () => true)
    expect(evidence.interactionSets).toEqual([expect.objectContaining({ taskKey: 'codex-fixture', complete: true })])
    expect(evidence.interactions.map((value: any) => value.kind).sort()).toEqual(['user-input', 'user-input'])
  })

  it('resolves only a rollout question that is already open when the desktop answer matches', () => {
    const { reply, shadow, projection } = harness()
    const threadId = 'member-1'
    const answered = shadow.codexDesktopShadowFromSnapshot({ revision: 1, conversationState: {
      threadRuntimeStatus: { type: 'idle', activeFlags: [] }, requests: [],
      turns: [{ turnId: 'turn', status: 'completed', items: [reply] }] } })
    const turnRef = projection.codexDesktopRequestCorrelation({ id: 'turn' })
    const edges = projection.codexDesktopRolloutQuestionEvidence(threadId, [
      { turnId: 'turn', callId: 'secret-id', slot: 0, state: 'opened' },
      { turnId: 'turn', callId: 'second-question', slot: 0, state: 'opened' }
    ], turnRef)
    const answers = projection.codexDesktopAsyncQuestionAnswers(threadId, answered)
    expect(answers).toEqual([expect.objectContaining({ turnRef, requestRef: edges[0].requestRef })])
    const member = { taskKey: 'codex-a', branchRef: 'root', turnRef, turnEpoch: 100 }
    const project = (fields: any) => projection.codexDesktopProjectFallbackInteractions({
      parentTaskKey: 'codex-a', members: [{ ...member, ...fields }] }).interactions
    expect(project({ desktopQuestionAnswers: answers })).toEqual([])
    const openedOnly = harness().projection
    const openedEdges = openedOnly.codexDesktopRolloutQuestionEvidence(threadId, [
      { turnId: 'turn', callId: 'secret-id', slot: 0, state: 'opened' }
    ], openedOnly.codexDesktopRequestCorrelation({ id: 'turn' }))
    expect(openedOnly.codexDesktopProjectFallbackInteractions({
      parentTaskKey: 'codex-a', members: [{ ...member, turnRef: openedEdges[0].turnRef, rolloutQuestionEdges: openedEdges }]
    }).interactions).toEqual([expect.objectContaining({ state: 'opened', exact: true, interactionRef: openedEdges[0].requestRef })])
    const resolved = project({ rolloutQuestionEdges: edges, desktopQuestionAnswers: answers })
    expect(resolved).toEqual([
      expect.objectContaining({ state: 'resolved', exact: true, authority: 'provider-live', interactionRef: edges[0].requestRef }),
      expect.objectContaining({ state: 'opened', exact: true, interactionRef: edges[1].requestRef })
    ])
    const conflicted = harness().projection
    const conflictEdges = conflicted.codexDesktopRolloutQuestionEvidence(threadId, [
      { turnId: 'turn', callId: 'secret-id', slot: 0, state: 'opened' }
    ], conflicted.codexDesktopRequestCorrelation({ id: 'turn' }))
    expect(conflicted.codexDesktopProjectFallbackInteractions({
      parentTaskKey: 'codex-a', members: [{ ...member, turnRef: conflictEdges[0].turnRef, rolloutQuestionEdges: conflictEdges,
        desktopQuestionAnswers: [{ requestRef: conflictEdges[0].requestRef, turnRef: 'different-turn' }] }]
    }).interactions).toEqual([expect.objectContaining({ state: 'opened', interactionRef: conflictEdges[0].requestRef })])
    expect(JSON.stringify(answered)).not.toContain('secret')
  })
})


describe('GPT live Turn activity', () => {
  const activity = createCodexDesktopActivityResolution({
    timestampMs: (value: any) => typeof value === 'number' ? value : 0,
    validThreadId: () => false, isConfirmedTurnEvidence: () => false,
    waitingEvidenceVisible: () => true,
    desktopRequestFlag: () => '', desktopIsPlanImplementationRequest: () => false
  }).codexDesktopShadowActivity

  it('uses a current live Turn snapshot despite idle runtime and still honors targeted suppression', () => {
    const { shadow } = harness()
    const current = shadow.codexDesktopShadowFromSnapshot({ revision: 1, conversationState: {
      threadRuntimeStatus: { type: 'idle', activeFlags: [] }, requests: [],
      turns: [{ turnId: 'current', status: 'inProgress', items: [] }]
    } })
    expect(activity(current).status).toBe('active')
    current.suppressUncorroboratedActive = true
    expect(activity(current).status).toBe('notLoaded')
    delete current.suppressUncorroboratedActive
    expect(shadow.codexApplyDesktopShadowPatch(current, { op: 'replace', path: ['turns', 0, 'status'], value: 'completed' })).toBe(true)
    expect(activity(current).status).toBe('idle')
  })

  it('does not revive an old inProgress turn from history or an older live overlay', () => {
    const { shadow } = harness()
    const current = shadow.codexDesktopShadowFromSnapshot({ revision: 1, conversationState: {
      threadRuntimeStatus: { type: 'idle', activeFlags: [] }, requests: [],
      turns: [{ turnId: 'old', status: 'inProgress', items: [] }, { turnId: 'new', status: 'completed', items: [] }],
      turnHistory: { kind: 'canonical', history: {
        islands: [{ entries: [{ value: 'old' }] }],
        entitiesByKey: { old: { turnId: 'old', status: 'inProgress', items: [] } }
      } }
    } })
    expect(activity(current).status).toBe('idle')
    expect(current.liveTurnRunning).toBe(false)
  })
})


describe('canonical activity causal boundary', () => {
  const resolver = createCodexDesktopActivityResolution({
    timestampMs: (value: any) => typeof value === 'number' ? value : 0,
    validThreadId: () => false, isConfirmedTurnEvidence: () => false,
    waitingEvidenceVisible: () => true,
    desktopRequestFlag: () => '', desktopIsPlanImplementationRequest: () => false
  })
  it('does not reopen the same or older completed turn through progress or question closure', () => {
    const known = { lastTurnStatus: 'completed', lastTurnStartedAt: 100 }
    const shadow = { currentCanonicalTurn: { turnRef: 'same', status: 'inProgress', startedAt: 100 },
      runtime: { type: 'active' }, suppressUncorroboratedActive: true }
    const activity = { status: 'active', activeFlags: [] }
    expect(resolver.codexDesktopCanonicalRunningWitness(shadow, known, true, 'same')).toBe(false)
    expect(resolver.codexDesktopHasResolvedCanonicalRun(shadow, 20, activity, known, 'same')).toBe(false)
    shadow.currentCanonicalTurn = { turnRef: 'new', status: 'inProgress', startedAt: 101 }
    expect(resolver.codexDesktopCanonicalRunningWitness(shadow, known, true, 'same')).toBe(true)
    expect(resolver.codexDesktopHasResolvedCanonicalRun(shadow, 20, activity, known, 'same')).toBe(true)
    expect(resolver.codexDesktopCanonicalRunningWitness(shadow, known, false, 'same')).toBe(false)
  })
})

describe('native ephemeral Side evidence', () => {
  const resolver = createCodexDesktopActivityResolution({
    timestampMs: (value: any) => typeof value === 'number' && Number.isFinite(value) ? value : 0,
    validThreadId: (value: any) => typeof value === 'string' && value.length > 0,
    isConfirmedTurnEvidence: () => true, waitingEvidenceVisible: () => true,
    desktopRequestFlag: (request: any) => request.flag || '', desktopIsPlanImplementationRequest: () => false
  })
  const decision = resolver.codexDesktopSideTerminalDecision
  const terminalShadow = (extra: any = {}) => ({
    sideConversation: true, ephemeral: true, ownerClientId: 'owner', revision: 3,
    runtime: { type: 'idle', activeFlags: [] }, canonicalLatestComplete: true,
    currentCanonicalTurn: { turnRef: 'turn-ref', status: 'completed', startedAt: 100 },
    requests: [], asyncTurns: [], nativeTurnSubmissions: [], ...extra
  })

  function ownerSnapshot(extra: any = {}, previous?: any) {
    const { shadow } = harness()
    const build = (fields: any = {}, prior: any = previous) => Object.assign(shadow.codexDesktopShadowFromSnapshot({
      revision: 3, conversationState: {
        sideConversation: true, ephemeral: true, threadRuntimeStatus: { type: 'idle', activeFlags: [] },
        requests: [], turns: [], turnHistory: { kind: 'canonical', history: {
          islands: [{ entries: [{ value: 'secret-entity' }], newerBoundary: { status: 'exhausted' } }],
          entitiesByKey: { 'secret-entity': { turnId: 'secret-turn', status: 'completed', turnStartedAtMs: 100, items: [] } }
        } }, ...extra, ...fields
      }
    }, prior), { ownerClientId: 'owner' })
    return { shadow, build, current: build() }
  }

  it('projects explicit capability and latest boundary without retaining native identifiers or Goal text', () => {
    const { shadow, current } = ownerSnapshot({ threadGoal: { status: 'paused', updatedAt: 90, objective: 'secret goal' } })
    expect(current.ephemeral).toBe(true)
    expect(current.canonicalLatestComplete).toBe(true)
    expect(current.currentCanonicalTurn).toMatchObject({ status: 'completed', startedAt: 100 })
    expect(shadow.codexDesktopSideGoalEvidence(current)).toMatchObject({ goalStatus: 'paused', goalFreshness: 'fresh', goalUpdatedAt: 90 })
    expect(JSON.stringify(current)).not.toContain('secret')
  })

  it('uses the member capability only with an explicit ephemeral flag and current owner', () => {
    const { shadow, current, build } = ownerSnapshot()
    expect(shadow.codexDesktopSideGoalEvidence(current)).toMatchObject({ goalStatus: 'none', goalFreshness: 'fresh' })
    for (const extra of [{ ephemeral: undefined }, { ephemeral: false }, { sideConversation: false }]) {
      expect(shadow.codexDesktopSideGoalEvidence(build(extra))).toBeNull()
    }
    expect(shadow.codexDesktopSideGoalEvidence({ ...current, ownerClientId: '' })).toBeNull()
    expect(shadow.codexDesktopSideGoalEvidence({ ...current, ownerDisconnectedAt: 101 })).toBeNull()
  })

  it('preserves semantic Goal sequence across repeated snapshots and explicit none', () => {
    const { shadow, current, build } = ownerSnapshot()
    const first = shadow.codexDesktopSideGoalEvidence(current)
    const next = build({}, current)
    expect(shadow.codexDesktopSideGoalEvidence(next)).toEqual(first)
    expect(shadow.codexApplyDesktopShadowPatch(next, { op: 'replace', path: ['threadGoal'], value: null })).toBe(true)
    expect(shadow.codexDesktopSideGoalEvidence(next)).toEqual(first)
    expect(shadow.codexApplyDesktopShadowPatch(next, { op: 'replace', path: ['threadGoal'], value: { status: 'active', updatedAt: 120, objective: 'secret goal' } })).toBe(true)
    const active = shadow.codexDesktopSideGoalEvidence(next)
    expect(active.goalEvidenceSequence).toBeGreaterThan(first.goalEvidenceSequence)
    expect(active).toMatchObject({ goalStatus: 'active', goalUpdatedAt: 120 })
    expect(shadow.codexApplyDesktopShadowPatch(next, { op: 'replace', path: ['threadGoal', 'objective'], value: 'secret changed' })).toBe(true)
    expect(shadow.codexDesktopSideGoalEvidence(next)).toEqual(active)
    expect(JSON.stringify(next)).not.toContain('secret')
  })

  it.each([undefined, 'bad', {}, { status: 'invented', updatedAt: 10 }, { status: 'active' }])('keeps malformed explicit Goal %j verifying', (threadGoal) => {
    const { shadow, current } = ownerSnapshot({ threadGoal })
    expect(shadow.codexDesktopSideGoalEvidence(current)).toMatchObject({ goalStatus: 'unknown', goalFreshness: 'verifying' })
    expect(shadow.codexApplyDesktopShadowPatch(current, { op: 'remove', path: ['threadGoal'] })).toBe(true)
    expect(shadow.codexDesktopSideGoalEvidence(current).goalStatus).toBe('none')
  })

  it('patches Goal lifecycle fields and preserves unknown ephemeral separately from false', () => {
    const { shadow, current } = ownerSnapshot({ threadGoal: { status: 'active', updatedAt: 100 } })
    for (const [path, value] of [[['threadGoal', 'status'], 'complete'], [['threadGoal', 'updatedAt'], 140]] as any[]) {
      expect(shadow.codexApplyDesktopShadowPatch(current, { op: 'replace', path, value })).toBe(true)
    }
    expect(shadow.codexDesktopSideGoalEvidence(current)).toMatchObject({ goalStatus: 'complete', goalUpdatedAt: 140 })
    expect(shadow.codexApplyDesktopShadowPatch(current, { op: 'remove', path: ['ephemeral'] })).toBe(true)
    expect(current.ephemeral).toBeUndefined()
    expect(shadow.codexDesktopSideGoalEvidence(current)).toBeNull()
    expect(shadow.codexApplyDesktopShadowPatch(current, { op: 'add', path: ['ephemeral'], value: false })).toBe(true)
    expect(current.ephemeral).toBe(false)
    expect(shadow.codexApplyDesktopShadowPatch(current, { op: 'replace', path: ['ephemeral'], value: 'true' })).toBe(false)
  })

  it('tracks final-island boundaries and entries through native patches', () => {
    const { shadow, current } = ownerSnapshot()
    const patch = (path: any[], value: any, op = 'replace') => shadow.codexApplyDesktopShadowPatch(current, { op, path: ['turnHistory', 'history', ...path], value })
    expect(patch(['islands', 0, 'newerBoundary', 'status'], 'available')).toBe(true)
    expect(current.canonicalLatestComplete).toBe(false)
    expect(decision(current).turn).toBeUndefined()
    expect(patch(['islands', 0, 'newerBoundary'], { status: 'exhausted' })).toBe(true)
    expect(decision(current).turn).toMatchObject({ status: 'completed', startedAt: 100 })
    expect(patch(['islands', 1], { entries: [], newerBoundary: { status: 'exhausted' } }, 'add')).toBe(true)
    expect(current.currentCanonicalTurn).toBeNull()
    expect(decision(current).turn).toBeUndefined()
    expect(patch(['entitiesByKey', 'new-secret'], { turnId: 'new-secret-turn', status: 'completed', turnStartedAtMs: 200, items: [] }, 'add')).toBe(true)
    expect(patch(['islands', 1, 'entries', 0], { value: 'new-secret' }, 'add')).toBe(true)
    expect(decision(current).turn.startedAt).toBe(200)
    expect(patch(['entitiesByKey', 'new-secret', 'turnStartedAtMs'], 210)).toBe(true)
    expect(decision(current).turn.startedAt).toBe(210)
    expect(JSON.stringify(current)).not.toContain('secret')
  })

  it('blocks pending submissions until the native terminal patch arrives', () => {
    const { shadow, current } = ownerSnapshot({ unconfirmedTurnSubmissions: [{ terminal: false, text: 'secret pending' }] })
    expect(decision(current).reason).toBe('pending-work')
    expect(shadow.codexApplyDesktopShadowPatch(current, { op: 'replace', path: ['unconfirmedTurnSubmissions', 0, 'terminal'], value: true })).toBe(true)
    expect(decision(current).turn).toBeDefined()
    expect(JSON.stringify(current)).not.toContain('secret')
    const malformed = ownerSnapshot({ unconfirmedTurnSubmissions: null }).current
    expect(decision(malformed).reason).toBe('pending-work')
  })

  it.each(['completed', 'interrupted', 'failed'])('admits owner canonical %s with a complete latest boundary', (status) => {
    expect(decision(terminalShadow({ currentCanonicalTurn: { turnRef: 'turn-ref', status, startedAt: 100 } }))).toEqual({
      turn: { turnRef: 'turn-ref', status, startedAt: 100 }, duplicate: false, reason: 'owner-canonical-terminal'
    })
  })

  it.each([
    { ephemeral: undefined }, { sideConversation: false },
    { ownerClientId: '' }, { ownerDisconnectedAt: 110 }, { revision: -1 },
    { canonicalLatestComplete: false }, { currentCanonicalTurn: { turnRef: 'x', status: 'completed', startedAt: 0 } },
    { runtime: { type: 'active', activeFlags: [] } }, { requests: [{ type: 'approval' }] },
    { asyncTurns: [{ turnRef: 'turn-ref', status: 'inProgress', startedAt: 100 }] },
    { asyncTurns: [{ turnRef: 'newer', status: 'completed', startedAt: 110 }] }
  ])('does not settle incomplete or active evidence %j', (extra) => {
    expect(decision(terminalShadow(extra)).turn).toBeUndefined()
  })

  it('admits an ordinary completed side when ephemeral is explicitly false', () => {
    expect(decision(terminalShadow({ ephemeral: false }))).toEqual({
      turn: { turnRef: 'turn-ref', status: 'completed', startedAt: 100 },
      duplicate: false, reason: 'owner-canonical-terminal'
    })
  })

  it('rejects older canonical, branch and terminal epochs and exact same-turn activity', () => {
    for (const options of [
      { previousShadow: terminalShadow({ currentCanonicalTurn: { turnRef: 'newer', status: 'completed', startedAt: 120 } }) },
      { terminal: { lastTurnStatus: 'completed', turnStartedAt: 120 } },
      { branchTurnStartedAt: 120 }, { branchTurnStartedAt: 100, branchLiveExact: true },
      { branchLiveExact: true }, { previousShadow: terminalShadow({ revision: 4 }) }
    ]) expect(decision(terminalShadow(), options).turn).toBeUndefined()
    expect(decision(terminalShadow(), { branchTurnStartedAt: 90, branchLiveExact: true }).turn).toBeDefined()
  })

  it('allows same-owner completion but refuses same/newer live work on an owner switch', () => {
    const previous = terminalShadow({ revision: 2, runtime: { type: 'active', activeFlags: [] },
      currentCanonicalTurn: { turnRef: 'turn-ref', status: 'inProgress', startedAt: 100 } })
    expect(decision(terminalShadow(), { previousShadow: previous }).turn).toBeDefined()
    expect(decision(terminalShadow({ ownerClientId: 'new-owner' }), { previousShadow: previous }).reason).toBe('previous-owner-live')
    expect(decision(terminalShadow({ revision: 2 }), { previousShadow: previous }).reason).toBe('stale-revision')
  })

  it('marks repeated terminal snapshots duplicate and refuses newer active evidence', () => {
    const terminal = { turnRef: 'turn-ref', lastTurnStatus: 'completed', turnStartedAt: 100, terminalEvidenceSequence: 20 }
    expect(decision(terminalShadow(), { terminal, branchLiveSequence: 10 }).duplicate).toBe(true)
    expect(decision(terminalShadow(), { terminal, branchLiveSequence: 21 }).reason).toBe('newer-active-evidence')
  })

  it('extracts the original refresh choices for uncorroborated active and settled Side snapshots', () => {
    const input = { known: { lastTurnStatus: 'completed', lastTurnStartedAt: 100 }, parentThreadId: 'parent',
      desktopRelation: 'parent', inventoryRelation: '', completeInventoryKnown: true, completeInventoryContains: false,
      parentTerminal: {}, branchTerminal: null, parentLiveSequence: 0 }
    const side = terminalShadow({ activityRevision: 3, activityEvidence: 'activity-event' })
    expect(resolver.codexDesktopSnapshotRefreshOptions('side', side, input)).toEqual({
      verifyStaleActive: true, settleSnapshotTerminal: true, queryThreadId: 'side', snapshotThreadId: 'side',
      snapshotActivityRevision: 3, forceQuery: true
    })
    expect(resolver.codexDesktopSnapshotRefreshOptions('side', side, { ...input, branchTerminal: {} })).toBeNull()
    const active = terminalShadow({ sideConversation: false, activityEvidence: 'initial-snapshot', activityRevision: 4,
      runtime: { type: 'active', activeFlags: [] } })
    expect(resolver.codexDesktopSnapshotRefreshOptions('parent', active, input).forceQuery).toBe(false)
    expect(resolver.codexDesktopSnapshotRefreshOptions('parent', active, { ...input, parentLiveSequence: 1 })).toBeNull()
    expect(resolver.codexDesktopSnapshotRefreshOptions('parent', active, { ...input, known: { ...input.known, connectorPlanImplementationOnly: true } })).toBeNull()
  })
})
