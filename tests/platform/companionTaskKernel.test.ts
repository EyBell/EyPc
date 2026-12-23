import { createRequire } from 'node:module'
import { createHash } from 'node:crypto'
import http from 'node:http'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

const require = createRequire(import.meta.url)
const { createCodexDesktopRequestProjection } = require('../../preload/codex/desktop-request-projection.cjs')
const { createCompanionTaskKernel: createCompanionTaskKernelRaw } = require('../../preload/companion/task-kernel.cjs') as {
  createCompanionTaskKernel(options?: Record<string, unknown>): any
}
const { startCompanionTaskStateBridge } = require('../../preload/companion/task-state-bridge.cjs') as {
  startCompanionTaskStateBridge(options: Record<string, unknown>): {
    close(): void
    recordReceipt(event: Record<string, unknown>, taskRef?: string): void
  }
}
const {
  codexBranchObservationV7,
  createEvidenceNodeV7,
  createEvidenceBatchV7,
  createInteractionEvidenceV7,
  createInteractionSetV7
} = require('../../preload/companion/evidence-adapter-v7.cjs') as Record<string, (...args: any[]) => any>
const {
  createCompanionHostRegistry,
  loadProviderRegistry,
  providerPinPolicy
} = require('../../preload/companion/provider-registry.cjs') as Record<string, (...args: any[]) => any>
const providerManifest = require('../../preload/companion/provider-manifest.json') as Record<string, any>
const codexOnlyProviders = { codex: true, claude: false }
const claudeOnlyProviders = { codex: false, claude: true }

function createCompanionTaskKernel(options: Record<string, unknown> = {}) {
  return createCompanionTaskKernelRaw({ now: () => 1_000, ...options })
}

function nativeOpened(confirmsRead = false) {
  return {
    outcome: 'opened',
    confirmsRead,
    handoff: {
      revision: 'companion-open-handoff-v1',
      handoffId: 'coh_kernel_native_0001',
      stage: 'native-confirmed',
      sourceRelease: 'unknown',
      nativeVisible: true,
      controlOwner: 'target-native',
      confirmsRead
    }
  }
}

function task(overrides: Record<string, unknown> = {}) {
  return {
    key: 'codex-a',
    provider: 'codex',
    kind: 'codex-thread',
    phase: 'running',
    cycleTier: 'active',
    dynamicGroup: 'active',
    actionAlias: 'ct_codex_a_1234567890',
    revisionAt: 100,
    membershipRevision: 100,
    phaseRevision: 100,
    unreadRevision: 100,
    visibilityRevision: 100,
    statusEnteredAt: 100,
    lastQuestionAt: 100,
    createdAt: 50,
    displayOrder: 0,
    cycleOrder: 0,
    attentionOrder: 0,
    hidden: false,
    unread: false,
    planImplementation: false,
    planReady: false,
    planLifecycleRevision: 0,
    paused: false,
    turnMode: 'unknown',
    idleConfirmed: false,
    localPin: false,
    dynamicEligible: true,
    capabilities: { open: true, archive: false, pause: false, resume: false, executePlan: false },
    ...overrides
  }
}

function evidenceNode(value: Record<string, any>, lanes: Record<string, number> = {}) {
  const phase = value.phase
  const activityKind = phase === 'running' ? 'turn-running'
    : phase === 'waiting-input' || phase === 'waiting-approval' ? 'turn-completed'
        : phase === 'completed' ? 'turn-completed'
          : phase === 'stopped' ? value.error === true ? 'turn-failed' : 'turn-interrupted'
            : 'unknown'
  const capabilities = Object.entries(value.capabilities || {})
    .filter(([, enabled]) => enabled === true)
    .map(([name]) => name === 'executePlan' ? 'execute-plan' : name)
  const planState = value.planLifecycleState === 'cleared'
    ? 'cleared'
    : value.planReady === true || value.planImplementation === true ? 'ready' : 'unknown'
  return {
    key: value.key,
    provider: value.provider,
    family: value.family || `${value.provider}:${value.key}`,
    role: value.role === 'child' ? 'child' : 'root',
    membership: 'present',
    activity: {
      kind: activityKind,
      causalKey: typeof value.causalKey === 'string' ? value.causalKey : '',
      sequence: Number(value.phaseRevision) || Number(value.statusEnteredAt) || Number(lanes.activity) || Number(value.revisionAt) || 1,
      exact: value.freshness !== 'verifying',
      observedAt: Number(value.observedAt) || 0,
      statusEnteredAt: Number(value.statusEnteredAt) || 0,
      turnStartedAt: Number(value.turnStartedAt) || 0,
      terminalAt: Number(value.terminalAt) || 0
    },
    unread: {
      known: value.unreadKnown !== false && typeof value.unread === 'boolean',
      value: value.unread === true,
      sequence: Number(lanes.unread) || Number(value.unreadRevision) || 0
    },
    planArtifact: {
      revision: 'companion-plan-artifact-v1',
      state: planState === 'ready'
        ? 'available'
        : planState === 'cleared'
          ? value.planClearReason === 'cancel' ? 'cancelled'
            : value.planClearReason === 'archive' || value.planClearReason === 'removal' ? 'removed'
              : value.planClearReason === 'execution-start' ? 'executing' : 'consumed'
          : 'unknown',
      sequence: Number(value.planLifecycleRevision) || 0,
      actionable: planState === 'ready',
      reason: ['cancel', 'execution-start', 'archive', 'removal'].includes(value.planClearReason) ? value.planClearReason : ''
    },
    metadata: { ...value, partial: false },
    capabilities,
    standaloneEligible: value.standaloneEligible !== false,
    error: value.error === true
  }
}

function interactionEvidence(value: Record<string, any>, authority = 'provider-live') {
  if (value.phase !== 'waiting-input' && value.phase !== 'waiting-approval') return []
  const kind = value.phase === 'waiting-approval'
    ? 'approval'
    : value.planImplementation === true ? 'plan-implementation' : 'user-input'
  const sequence = Number(value.phaseRevision) || Number(value.statusEnteredAt) || Number(value.revisionAt) || 1
  return [{
    revision: 'companion-interaction-evidence-v1',
    provider: value.provider,
    taskKey: value.key,
    branchRef: value.role === 'child' ? 'child' : 'root',
    interactionRef: createHash('sha256').update(`${value.provider}\0${value.key}\0${kind}\0${sequence}`).digest('hex').slice(0, 32),
    kind,
    state: 'opened',
    sequence,
    turnEpoch: Number(value.turnStartedAt) || 0,
    requestSetRevision: sequence,
    authority,
    exact: value.freshness !== 'verifying'
  }]
}

function interactionSetEvidence(value: Record<string, any>) {
  const requestSetRevision = Number(value.phaseRevision) || Number(value.statusEnteredAt) || Number(value.revisionAt) || 1
  return {
    revision: 'companion-interaction-evidence-v1',
    provider: value.provider,
    taskKey: value.key,
    requestSetRevision,
    complete: true
  }
}

function interaction(overrides: Record<string, any> = {}) {
  const sequence = Number(overrides.sequence) || 100
  return {
    revision: 'companion-interaction-evidence-v1',
    provider: 'codex',
    taskKey: 'codex-a',
    branchRef: 'root',
    interactionRef: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    kind: 'user-input',
    state: 'opened',
    sequence,
    turnEpoch: sequence,
    requestSetRevision: Number(overrides.requestSetRevision) || sequence,
    authority: 'provider-live',
    exact: true,
    ...overrides
  }
}

function draft(tasks: unknown[], revision = 1, overrides: Record<string, unknown> = {}) {
  const configuredProviders = (overrides.providers as { codex?: boolean; claude?: boolean; cursor?: boolean; orca?: boolean } | undefined) || {}
  const providers = {
    codex: configuredProviders.codex !== false,
    claude: configuredProviders.claude !== false,
    cursor: configuredProviders.cursor === true,
    orca: configuredProviders.orca === true
  }
  const incomingGenerations = (overrides.sourceGenerations as { codex?: number; claude?: number; cursor?: number; orca?: number } | undefined) || {}
  const sourceGenerations = {
    codex: incomingGenerations.codex ?? revision,
    claude: incomingGenerations.claude ?? revision,
    cursor: incomingGenerations.cursor ?? 0,
    orca: incomingGenerations.orca ?? 0
  }
  const sourceLaneGenerations = (overrides.sourceLaneGenerations as Record<string, unknown> | undefined)
    || {
      codex: { membership: sourceGenerations.codex || 0, activity: sourceGenerations.codex || 0, interaction: sourceGenerations.codex || 0, unread: sourceGenerations.codex || 0, planArtifact: sourceGenerations.codex || 0, metadata: sourceGenerations.codex || 0, topology: sourceGenerations.codex || 0 },
      claude: { membership: sourceGenerations.claude || 0, activity: sourceGenerations.claude || 0, interaction: sourceGenerations.claude || 0, unread: sourceGenerations.claude || 0, planArtifact: sourceGenerations.claude || 0, metadata: sourceGenerations.claude || 0, topology: sourceGenerations.claude || 0 },
      cursor: { membership: sourceGenerations.cursor || 0, activity: sourceGenerations.cursor || 0, interaction: sourceGenerations.cursor || 0, unread: sourceGenerations.cursor || 0, planArtifact: sourceGenerations.cursor || 0, metadata: sourceGenerations.cursor || 0, topology: sourceGenerations.cursor || 0 },
      orca: { membership: sourceGenerations.orca || 0, activity: sourceGenerations.orca || 0, interaction: sourceGenerations.orca || 0, unread: sourceGenerations.orca || 0, planArtifact: sourceGenerations.orca || 0, metadata: sourceGenerations.orca || 0, topology: sourceGenerations.orca || 0 }
    }
  const producer = typeof overrides.producer === 'string' ? overrides.producer : 'host-evidence'
  const relations = Array.isArray(overrides.relations) ? overrides.relations : []
  const evidenceBatches = Object.fromEntries(['codex', 'claude', 'cursor', 'orca'].map((provider) => {
    const lanes = (sourceLaneGenerations[provider] || {}) as Record<string, number>
    const snapshot = producer === 'host-preflight'
    const providerRelations = relations.filter((relation: any) => relation?.provider === provider)
    return [provider, {
      revision: 'companion-provider-evidence-batch-v3',
      provider,
      channels: Object.fromEntries(['membership', 'activity', 'interaction', 'unread', 'planArtifact', 'metadata', 'topology'].map((channel) => [channel, {
        mode: snapshot ? 'snapshot' : 'delta',
        complete: snapshot,
        generation: Number(lanes[channel]) || 0,
        removedKeys: []
      }])),
      nodes: (tasks as Record<string, any>[]).filter((value) => value.provider === provider).map((value) => evidenceNode(value, lanes)),
      interactions: (Array.isArray(overrides.interactions) ? overrides.interactions as Record<string, any>[] : (tasks as Record<string, any>[]).flatMap((value) => interactionEvidence(value)))
        .filter((value) => value.provider === provider),
      interactionSets: (tasks as Record<string, any>[])
        .filter((value) => value.provider === provider)
        .map(interactionSetEvidence),
      relations: providerRelations,
      relationMode: snapshot ? 'snapshot' : 'delta',
      relationsComplete: snapshot,
      removedRelationChildKeys: [],
      health: providers[provider as keyof typeof providers] ? 'ready' : 'unavailable'
    }]
  }))
  return {
    schema: 'companion-task-evidence-draft-v7',
    producer: 'host-evidence',
    sourceTaskStateRevision: 'task-state-v12',
    draftRevision: revision,
    acceptedAt: 1_000 + revision,
    enabled: true,
    complete: true,
    focusedKey: '',
    tasks,
    evidenceBatches,
    ...overrides,
    providers,
    sourceGenerations,
    sourceLaneGenerations,
    providerHealth: {
      codex: { status: providers.codex ? 'ready' : 'disabled', generation: sourceGenerations.codex, errorCode: '' },
      claude: { status: providers.claude ? 'ready' : 'disabled', generation: sourceGenerations.claude, errorCode: '' },
      cursor: { status: providers.cursor ? 'ready' : 'disabled', generation: sourceGenerations.cursor, errorCode: '' },
      orca: { status: providers.orca ? 'ready' : 'disabled', generation: sourceGenerations.orca, errorCode: '' }
    }
  }
}

function publishInitialHostSnapshot(kernel: Record<string, any>, tasks: unknown[], relations: unknown[] = []) {
  const snapshot = kernel.publishEvidence(draft(tasks, 1, {
    producer: 'host-preflight',
    providers: kernel.getPackage().providers,
    relations
  }))
  expect(snapshot).toMatchObject({ complete: true })
  return snapshot
}

function publishCodexParentEvidenceV7(
  kernel: Record<string, any>,
  generation: number,
  parents: Array<{ key: string; complete?: boolean; branches: Record<string, any>[] }>
) {
  const nodes: Record<string, any>[] = []
  const relations: Record<string, any>[] = []
  let order = 0
  for (const parent of parents) {
    const family = `codex:${parent.key}`
    parent.branches.forEach((branch, branchIndex) => {
      const isRoot = branch.branchKind === 'main' || (branch.branchKind !== 'side' && branchIndex === 0)
      const nodeKey = isRoot ? parent.key : `codex-child:${branch.ref}`
      const observation = codexBranchObservationV7(branch)
      const node = createEvidenceNodeV7({
        provider: 'codex',
        key: nodeKey,
        family,
        role: isRoot ? 'root' : 'child',
        observation,
        causalKey: `codex:${nodeKey}:${Number(observation.turnStartedAt) || Number(observation.sequence) || generation}`,
        observedAt: Number(observation.sequence) || generation,
        metadata: {
          kind: isRoot ? 'codex-thread' : 'topology-child',
          actionAlias: isRoot ? 'ct_codex_a_1234567890' : '',
          capabilityToken: isRoot ? 'ct_codex_a_1234567890' : '',
          revisionAt: Math.max(1, Number(observation.sequence) || generation),
          membershipRevision: generation,
          visibilityRevision: generation,
          metadataRevision: generation,
          lastQuestionAt: Math.max(1, Number(observation.turnStartedAt) || Number(observation.sequence) || generation),
          createdAt: Math.max(1, Number(observation.turnStartedAt) || Number(observation.sequence) || generation),
          displayOrder: order,
          cycleOrder: order,
          attentionOrder: order,
          hidden: false,
          idleConfirmed: !(observation.candidates || []).some((candidate: Record<string, any>) => candidate.kind === 'turn-running'),
          localPin: false,
          dynamicEligible: true,
          ...(isRoot ? { displayName: 'Kernel task', originalTitle: 'Kernel task' } : {})
        },
        capabilities: isRoot ? ['open'] : [],
        standaloneEligible: isRoot
      })
      if (node) nodes.push(node)
      if (!isRoot) {
        relations.push({
          childKey: nodeKey,
          parentKey: parent.key,
          provider: 'codex',
          family,
          relation: 'side-thread',
          authority: 'test-provider-fixture',
          exact: parent.complete === true,
          generation
        })
      }
      order += 1
    })
  }
  const lanes = {
    membership: generation,
    activity: generation,
    interaction: generation,
    unread: generation,
    planArtifact: generation,
    metadata: generation,
    topology: generation
  }
  const base = draft([], generation, {
    providers: { codex: true, claude: false },
    sourceGenerations: { codex: generation, claude: 0 },
    sourceLaneGenerations: {
      codex: lanes,
      claude: { membership: 0, activity: 0, interaction: 0, unread: 0, planArtifact: 0, metadata: 0, topology: 0 }
    }
  }) as Record<string, any>
  return kernel.publishEvidence({
    ...base,
    evidenceBatches: {
      ...base.evidenceBatches,
      codex: createEvidenceBatchV7({
        provider: 'codex',
        nodes,
        relations,
        laneGenerations: lanes,
        snapshotLanes: ['membership', 'activity', 'interaction', 'unread', 'planArtifact', 'metadata', 'topology'],
        completeLanes: ['membership', 'activity', 'interaction', 'unread', 'planArtifact', 'metadata', 'topology'],
        relationsComplete: true,
        health: 'ready'
      })
    }
  })
}

function claudeActivityObservation(input: {
  kind: 'turn-running' | 'turn-completed' | 'turn-interrupted'
  sequence: number
  turnStartedAt: number
  terminalAt?: number
}) {
  const terminalAt = input.kind === 'turn-running' ? 0 : Number(input.terminalAt) || input.sequence
  return {
    kind: input.kind,
    authority: 'live-turn',
    exact: true,
    sequence: input.sequence,
    observedAt: input.sequence,
    statusEnteredAt: input.sequence,
    turnStartedAt: input.turnStartedAt,
    terminalAt,
    candidates: [{
      kind: input.kind,
      authority: 'live-turn',
      exact: true,
      sequence: input.sequence,
      observedAt: input.sequence,
      statusEnteredAt: input.sequence,
      turnStartedAt: input.turnStartedAt,
      terminalAt
    }]
  }
}

/** Live Claude batches are delta (no membership/topology snapshot), matching applyClaudeStateToCompanionKernel. */
function publishClaudeSessionEvidenceV7(
  kernel: Record<string, any>,
  generation: number,
  input: {
    phase: 'running' | 'stopped' | 'completed'
    turnStartedAt: number
    lastStopAt?: number
    lastActivityAt?: number
    children?: Array<{
      key: string
      active: boolean
      startedAt: number
      stoppedAt?: number
    }>
    omitChildren?: boolean
    topologyComplete?: boolean
  }
) {
  const parentKey = 'claude:local-a'
  const family = parentKey
  const turnStartedAt = input.turnStartedAt
  const lastStopAt = Number(input.lastStopAt) || 0
  const lastActivityAt = Number(input.lastActivityAt) || Math.max(turnStartedAt, lastStopAt)
  const parentKind = input.phase === 'running' ? 'turn-running'
    : input.phase === 'completed' ? 'turn-completed'
      : 'turn-interrupted'
  const parentSequence = Math.max(turnStartedAt, lastStopAt, lastActivityAt)
  const nodes: Record<string, any>[] = []
  const relations: Record<string, any>[] = []
  const parentNode = createEvidenceNodeV7({
    provider: 'claude',
    key: parentKey,
    family,
    role: 'root',
    observation: claudeActivityObservation({
      kind: parentKind,
      sequence: parentSequence,
      turnStartedAt,
      terminalAt: parentKind === 'turn-running' ? 0 : lastStopAt || lastActivityAt
    }),
    causalKey: `claude:${parentKey}:${turnStartedAt}`,
    observedAt: parentSequence,
    metadata: {
      kind: 'claude-session',
      actionAlias: 'local-a',
      revisionAt: parentSequence,
      membershipRevision: generation,
      visibilityRevision: generation,
      metadataRevision: generation,
      lastQuestionAt: parentSequence,
      createdAt: turnStartedAt,
      displayOrder: 0,
      cycleOrder: 0,
      attentionOrder: 0,
      hidden: false,
      idleConfirmed: parentKind !== 'turn-running',
      topologyComplete: input.topologyComplete === true || (!input.omitChildren && input.topologyComplete !== false),
      localPin: false,
      dynamicEligible: true,
      displayName: 'Claude 任务',
      originalTitle: 'Claude 任务'
    },
    capabilities: ['open'],
    standaloneEligible: true
  })
  if (parentNode) nodes.push(parentNode)
  const children = input.omitChildren ? [] : input.children || []
  children.forEach((child, index) => {
    const childRevision = Math.max(child.startedAt, Number(child.stoppedAt) || 0)
    const childRunning = child.active === true
    const childKind = childRunning ? 'turn-running' : 'turn-completed'
    const node = createEvidenceNodeV7({
      provider: 'claude',
      key: child.key,
      family,
      role: 'child',
      observation: claudeActivityObservation({
        kind: childKind,
        sequence: childRevision,
        turnStartedAt: child.startedAt,
        terminalAt: childRunning ? 0 : Math.max(Number(child.stoppedAt) || 0, childRevision)
      }),
      causalKey: `claude:${child.key}:${child.startedAt}`,
      observedAt: childRevision,
      metadata: {
        kind: 'topology-child',
        revisionAt: childRevision,
        membershipRevision: childRevision,
        visibilityRevision: childRevision,
        metadataRevision: childRevision,
        lastQuestionAt: child.startedAt,
        createdAt: child.startedAt,
        displayOrder: index + 1,
        cycleOrder: index + 1,
        attentionOrder: index + 1,
        hidden: false,
        idleConfirmed: !childRunning,
        localPin: false,
        dynamicEligible: true
      },
      capabilities: [],
      standaloneEligible: false
    })
    if (node) nodes.push(node)
    relations.push({
      childKey: child.key,
      parentKey,
      provider: 'claude',
      family,
      relation: 'subagent',
      authority: 'claude-hook',
      exact: true,
      generation
    })
  })
  const lanes = {
    membership: generation,
    activity: generation,
    interaction: generation,
    unread: generation,
    planArtifact: generation,
    metadata: generation,
    topology: generation
  }
  const base = draft([], generation, {
    providers: { codex: false, claude: true },
    sourceGenerations: { codex: 0, claude: generation },
    sourceLaneGenerations: {
      codex: { membership: 0, activity: 0, interaction: 0, unread: 0, planArtifact: 0, metadata: 0, topology: 0 },
      claude: lanes
    }
  }) as Record<string, any>
  return kernel.publishEvidence({
    ...base,
    evidenceBatches: {
      ...base.evidenceBatches,
      claude: createEvidenceBatchV7({
        provider: 'claude',
        nodes,
        relations,
        laneGenerations: lanes,
        health: 'ready'
      })
    }
  })
}

afterEach(() => vi.useRealTimers())

describe('Codex fallback handoff through the Kernel', () => {
  function fallbackKernelHarness() {
    let sequence = 0
    let revision = 0
    const nextSequence = () => ++sequence
    const projection = createCodexDesktopRequestProjection({
      record: (value: any) => value && typeof value === 'object' ? value : {},
      timestampMs: (value: any) => typeof value === 'number' ? value : 0,
      nextLiveEvidenceSequence: nextSequence
    })
    const kernel = createCompanionTaskKernel({
      initialConfiguration: { enabled: true, providers: codexOnlyProviders }
    })
    const member = (overrides: Record<string, any> = {}) => ({
      taskKey: 'codex-a', branchRef: 'root', kind: 'user-input',
      turnEpoch: 1_790_000_000_000, waitingSince: 1_790_000_001_000,
      observedAt: 1_790_000_002_000, ...overrides
    })
    const native = (kinds: string[] = []) => {
      const requestSetRevision = nextSequence()
      return {
        interactions: kinds.map((kind, index) => interaction({
          kind, interactionRef: String(index + 1).repeat(32), sequence: requestSetRevision,
          requestSetRevision, turnEpoch: member().turnEpoch
        })),
        interactionSets: [{
          revision: 'companion-interaction-evidence-v1', provider: 'codex',
          taskKey: 'codex-a', requestSetRevision, complete: true
        }]
      }
    }
    const publish = (members: any[], nativeEvidence: any = null, discard = false) => {
      const bundle = projection.codexDesktopProjectFallbackInteractions({
        parentTaskKey: 'codex-a', members, nativeEvidence
      })
      if (discard) return bundle
      const next = draft([
        task({ phase: 'running', phaseRevision: 100, turnStartedAt: member().turnEpoch }),
        task({ key: 'codex-child:side-a', phase: 'running', phaseRevision: 100,
          turnStartedAt: member().turnEpoch })
      ], ++revision, {
        providers: codexOnlyProviders,
        interactions: bundle.interactions,
        sourceLaneGenerations: {
          codex: { membership: 1, activity: 100, interaction: bundle.requestSetRevision,
            unread: 100, planArtifact: 0, metadata: 100, topology: 0 }
        }
      })
      next.evidenceBatches.codex.interactionSets = bundle.interactionSets
      next.evidenceBatches.codex.channels.interaction = {
        mode: 'snapshot', complete: true, generation: bundle.requestSetRevision, removedKeys: []
      }
      expect(kernel.publishEvidence(next)).not.toBeNull()
      return bundle
    }
    return { kernel, member, native, publish }
  }

  it('keeps low-counter fallback waiting through omitted, unknown and partial snapshots over newer plain-running activity', () => {
    const { kernel, member, publish } = fallbackKernelHarness()
    const first = publish([member()])
    expect(first.interactions[0].sequence).toBe(1)
    expect(kernel.getPackage().tasks.find((value: any) => value.key === 'codex-a').phase).toBe('waiting-input')
    for (const nativeEvidence of [null, { interactions: [], interactionSets: [] }]) {
      expect(publish([], nativeEvidence)).toEqual(first)
      expect(kernel.getPackage().tasks.find((value: any) => value.key === 'codex-a').phase).toBe('waiting-input')
      expect(kernel.diagnostics().openInteractionCount).toBe(1)
    }
    kernel.close()
  })

  it('hands an empty complete root set over atomically while an omitted Side remains waiting', () => {
    const { kernel, member, native, publish } = fallbackKernelHarness()
    publish([member(), member({ taskKey: 'codex-child:side-a', branchRef: 'side-a' })])
    expect(kernel.diagnostics().openInteractionCount).toBe(2)
    const next = publish([], native())
    expect(next.interactions).toEqual(expect.arrayContaining([
      expect.objectContaining({ taskKey: 'codex-a', state: 'resolved' }),
      expect.objectContaining({ taskKey: 'codex-child:side-a', state: 'opened' })
    ]))
    expect(kernel.getPackage().tasks.find((value: any) => value.key === 'codex-a').phase).toBe('running')
    expect(kernel.getPackage().tasks.find((value: any) => value.key === 'codex-child:side-a').phase).toBe('waiting-input')
    expect(kernel.diagnostics()).toMatchObject({ openInteractionCount: 1, interactionTombstoneCount: 1 })
    publish([member()])
    expect(kernel.diagnostics().openInteractionCount).toBe(1)
    kernel.close()
  })

  it('still clears Kernel waiting when the first handoff projection was not accepted and the same native snapshot is retried', () => {
    const { kernel, member, native, publish } = fallbackKernelHarness()
    publish([member()])
    const evidence = native()
    const discarded = publish([member()], evidence, true)
    expect(kernel.getPackage().tasks.find((value: any) => value.key === 'codex-a').phase).toBe('waiting-input')
    expect(publish([member()], evidence)).toEqual(discarded)
    expect(kernel.getPackage().tasks.find((value: any) => value.key === 'codex-a').phase).toBe('running')
    expect(kernel.diagnostics()).toMatchObject({ openInteractionCount: 0, interactionTombstoneCount: 1 })
    kernel.close()
  })

  it.each([null, { interactions: [], interactionSets: [] }])('accepts an exact newer plain-running clear sequence with missing or partial native evidence: %j', (nativeEvidence) => {
    const { kernel, member, native, publish } = fallbackKernelHarness()
    publish([member()])
    const clearSequence = native().interactionSets[0].requestSetRevision
    const discarded = publish([member({ kind: '', clearSequence })], nativeEvidence, true)
    expect(kernel.getPackage().tasks.find((value: any) => value.key === 'codex-a').phase).toBe('waiting-input')
    expect(publish([member({ kind: '', clearSequence })], nativeEvidence)).toEqual(discarded)
    expect(kernel.getPackage().tasks.find((value: any) => value.key === 'codex-a').phase).toBe('running')
    publish([member()])
    expect(kernel.diagnostics()).toMatchObject({ openInteractionCount: 0, interactionTombstoneCount: 1 })
    kernel.close()
  })

  it.each([
    ['user-input', 'waiting-input'],
    ['approval', 'waiting-approval'],
    ['plan-choice', 'waiting-input'],
    ['plan-implementation', 'waiting-input']
  ])('keeps real native %s actionable during and after fallback retirement', (kind, phase) => {
    const { kernel, member, native, publish } = fallbackKernelHarness()
    publish([member()])
    const evidence = native([kind])
    const next = publish([member()], evidence)
    expect(next.requestSetRevision).toBeLessThan(100)
    expect(kernel.getPackage().sourceLaneGenerations.codex.interaction).toBe(next.requestSetRevision)
    expect(kernel.getPackage().tasks.find((value: any) => value.key === 'codex-a').phase).toBe(phase)
    expect(kernel.diagnostics()).toMatchObject({ openInteractionCount: 1, interactionTombstoneCount: 1 })
    publish([], evidence)
    expect(kernel.getPackage().tasks.find((value: any) => value.key === 'codex-a').phase).toBe(phase)
    expect(kernel.diagnostics().openInteractionCount).toBe(1)
    kernel.close()
  })
})

describe('CompanionTaskKernel', () => {
  it('records admitted member causes anonymously without changing or replaying state', () => {
    const events: any[] = []
    const kernel = createCompanionTaskKernel({ record: (event: any) => events.push(event),
      diagnosticTaskRef: (_provider: string, key: string) => key === 'private-root' ? 'h:root' : 'h:child' })
    const receipt = kernel.attach({ enabled: true, providers: { codex: true, claude: false } })
    const family = 'codex:diagnostic-family'
    const input = draft([
      task({ key: 'private-root', family, role: 'root', phase: 'completed', unreadKnown: true, unread: false }),
      task({ key: 'private-child', family, role: 'child', kind: 'topology-child', phase: 'stopped', unreadKnown: true, unread: false })
    ], 1, { providers: { codex: true, claude: false }, relations: [{ childKey: 'private-child', parentKey: 'private-root',
      provider: 'codex', family, relation: 'subagent', authority: 'test-exact-identity', exact: true, generation: 1 }] })
    const result = kernel.syncPackage({ lease: receipt.lease, draft: input })
    expect(result.tasks[0]).toMatchObject({ phase: 'stopped', unread: false })
    const trace = events.filter(event => event.event === 'root-member-resolution')
    expect(trace).toHaveLength(1)
    expect(trace[0].details).toMatchObject({ rootPhase: 'completed', memberCount: 2, omittedCount: 0,
      members: expect.arrayContaining([
        expect.objectContaining({ ref: 'h:root', root: true, phase: 'completed' }),
        expect.objectContaining({ ref: 'h:child', parentRef: 'h:root', phase: 'stopped', relation: 'subagent', exact: true })
      ]) })
    expect(JSON.stringify(trace[0].details)).not.toContain('private-')
    kernel.syncPackage({ lease: receipt.lease, draft: input })
    expect(events.filter(event => event.event === 'root-member-resolution')).toHaveLength(1)
  })

  it('retains a later same-turn millisecond end and distinguishes a missing diagnostic time', () => {
    const kernel = createCompanionTaskKernel()
    kernel.attach({ enabled: true, providers: { codex: true, claude: false } })
    const stamp = (revision: number, terminalAt: number, precision?: number, phase = 'completed') => {
      const input = draft([task({
        phase, turnStartedAt: 5_000, statusEnteredAt: 5_000, terminalAt,
        phaseRevision: 10, causalKey: 'turn-1'
      })], revision, { providers: { codex: true, claude: false } }) as Record<string, any>
      const activity = input.evidenceBatches.codex.nodes[0].activity
      activity.causalDomain = 'native-domain'
      activity.authority = 'terminal'
      activity.exact = true
      if (precision) activity.terminalAtPrecisionMs = precision
      return input
    }
    kernel.publishEvidence(stamp(1, 0))
    expect(kernel.getPackage().tasks[0].terminalAt).toBe(0)
    const missing = kernel.getCodexDiagnosticMembers(kernel.getPackage()).get('codex-a')
    expect(missing.totalCount).toBe(1)
    expect(missing[0].terminalAt).toBeNull()
    expect(missing[0].terminalAtPrecisionMs).toBeNull()
    expect(missing[0].turnStartedAt).toBe(5_000)
    expect(missing[0].turnStartedAtPrecisionMs).toBeNull()

    kernel.publishEvidence(stamp(2, 5_000))
    expect(kernel.getPackage().tasks[0].terminalAt).toBe(0)
    kernel.publishEvidence(stamp(3, 5_000, 1000, 'stopped'))
    expect(kernel.getPackage().tasks[0].terminalAt).toBe(0)

    kernel.publishEvidence(stamp(4, 5_000, 1000))
    expect(kernel.getPackage().tasks[0].terminalAt).toBe(5_000)
    const filled = kernel.getCodexDiagnosticMembers(kernel.getPackage()).get('codex-a')
    expect(filled.totalCount).toBe(1)
    expect(filled[0].terminalAt).toBe(5_000)
    expect(filled[0].terminalAtPrecisionMs).toBe(1000)
    kernel.close()
  })
  it('keeps canonical selectors and production fallback ownership inside the V7 Kernel', () => {
    const kernelSource = readFileSync(resolve(process.cwd(), 'preload/companion/task-kernel.cjs'), 'utf8')
    const hostSource = readFileSync(resolve(process.cwd(), 'preload/index.js'), 'utf8')
    const domainSource = readFileSync(resolve(process.cwd(), 'src/domain/companionTaskPackage.ts'), 'utf8')
    const controllerSource = readFileSync(resolve(process.cwd(), 'src/runtime/codexController.ts'), 'utf8')
    const floatSource = readFileSync(resolve(process.cwd(), 'src/FloatApp.vue'), 'utf8')

    expect(kernelSource).toContain('function derivedCycleTier(task)')
    expect(kernelSource).toContain('function derivedDynamicGroup(task)')
    expect(kernelSource).toContain('function buildViews(tasks, counts)')
    expect(kernelSource).toMatch(/function reduceActivityCandidatesV7\(activity\b/)
    expect(kernelSource).toContain('const activityCandidate = reduceActivityCandidatesV7(activity,')
    expect(kernelSource).not.toContain('function reduceCodexTaskEvidenceV4(')
    expect(kernelSource).not.toContain('function reduceCodexParentBranchEvidenceV4(')
    expect(kernelSource).not.toContain('function reduceClaudeTaskEvidenceV4(')
    expect(controllerSource).not.toContain('buildCompanionTaskPackageDraft')
    expect(domainSource).not.toContain('buildCompanionTaskPackageDraft')
    expect(domainSource).not.toContain('function canonicalPhase(')
    expect(domainSource).not.toContain('function dynamicGroupByKey(')
    expect(domainSource).not.toContain('function cycleTier(')
    expect(controllerSource).not.toContain('allowLegacyCompanionAdapters')
    expect(controllerSource).not.toContain('companionTaskActionTarget')
    expect(controllerSource).not.toContain('syncCompanionNavigation')
    expect(controllerSource).not.toContain('syncCompanionTaskActions')
    expect(controllerSource).not.toContain('cycleOrderedTasks')
    expect(controllerSource).not.toContain('runDirectTaskCommand')
    expect(floatSource).toContain('const statusGroups = dynamicStatus.value.groups')
    const floatSelectors = [...floatSource.matchAll(/(?<![.\w])(cycleTier|dynamicGroup|cycleKeys)\s*:\s*([^,}]+)/g)]
    expect(floatSelectors.map(([, field, value]) => [field, value.trim()])).toEqual([['dynamicGroup', 'group.key']])
    expect(hostSource).not.toContain('function companionCycleTier(')
    expect(hostSource).not.toContain('function companionDynamicGroup(')
    expect(hostSource).toContain('claudeSessionObservationV7(session, unread')
    expect(hostSource).not.toContain('return reduceClaudeTaskEvidenceV4({ phase: value, unread: unread === true })')
    expect([...hostSource.matchAll(/cycleTier:\s*([^,\n]+)/g)].map((match) => match[1].trim()).every((value) => value === "'none'")).toBe(true)
    expect([...hostSource.matchAll(/dynamicGroup:\s*([^,\n]+)/g)].map((match) => match[1].trim()).every((value) => value === "'none'")).toBe(true)

    expect(kernelSource).not.toMatch(/if \(basePhase === 'running'\)/)
    expect(kernelSource).toMatch(/'waiting-approval': 3/)
    expect(kernelSource).toMatch(/'waiting-input': 2/)
    expect(kernelSource).toMatch(/\n  running: 1\n/)
    const cursorEvidence = hostSource.slice(
      hostSource.indexOf('function companionCursorEvidenceV7'),
      hostSource.indexOf('let companionPreflightDraftSequence')
    )
    expect(cursorEvidence).toContain('kind: observation.interactionKind')
    expect(cursorEvidence).toContain("branchRef: 'root'")
    expect(cursorEvidence).toContain('companionProviderProjectFields(session)')
    const claudeEvidence = hostSource.slice(
      hostSource.indexOf('function companionClaudeEvidenceV7'),
      hostSource.indexOf('function companionCursorEvidenceV7')
    )
    expect(claudeEvidence).toContain('companionProviderProjectFields(session)')
  })

  it('keeps the Plan lifecycle across a supplementary default Turn, interruption and pause until an explicit execution-start edge', async () => {
    const persisted: Array<Record<string, unknown>> = []
    const kernel = createCompanionTaskKernel({
      persistPlanPause: (value: Record<string, unknown>) => { persisted.push(value); return true },
      initialConfiguration: { enabled: true, providers: { codex: true, claude: false }, dynamicTaskWindowHours: 1 }
    })
    kernel.attach({ enabled: true, providers: { codex: true, claude: false }, dynamicTaskWindowHours: 1 })
    const sync = (value: Record<string, unknown>, revision: number) => kernel.publishEvidence(
      draft([task(value)], revision, { providers: { codex: true, claude: false } })
    )

    expect(sync({ turnMode: 'plan', phase: 'running', planReady: false }, 1).tasks[0]).toMatchObject({ phase: 'running', planReady: false })
    const unreadPlan = sync({
      turnMode: 'plan',
      phase: 'waiting-input',
      planImplementation: true,
      planReady: true,
      planLifecycleRevision: 200,
      unreadKnown: true,
      unread: true,
      capabilities: { open: true, archive: false, pause: true, resume: true, executePlan: false }
    }, 2)
    expect(unreadPlan.tasks[0]).toMatchObject({ phase: 'waiting-input', unread: true, planReady: true, planLifecycleRevision: 200 })
    expect(unreadPlan.views.groups.input).toEqual(['codex-a'])

    const ready = sync({
      turnMode: 'plan',
      phase: 'waiting-input',
      planImplementation: true,
      planReady: true,
      planLifecycleRevision: 200,
      unreadKnown: true,
      unread: false,
      capabilities: { open: true, archive: false, pause: true, resume: true, executePlan: false }
    }, 3)
    expect(ready.tasks[0]).toMatchObject({
      phase: 'waiting-input',
      dynamicGroup: 'input',
      cycleTier: 'attention',
      planReady: true,
      planLifecycleRevision: 200
    })
    expect(ready.views.counts.input).toBe(1)
    expect(ready.views.groups.input).toEqual(['codex-a'])
    expect(ready.views.cycleKeys).toEqual(['codex-a'])

    expect(sync({ turnMode: 'default', phase: 'running', planReady: false, planLifecycleRevision: 0 }, 4).tasks[0])
      .toMatchObject({ phase: 'running', planReady: true, planLifecycleRevision: 200 })
    const stopped = sync({
      turnMode: 'plan',
      phase: 'stopped',
      planReady: true,
      planLifecycleRevision: 200,
      dynamicEligible: false,
      capabilities: { open: true, archive: true, pause: true, resume: true, executePlan: false }
    }, 5)
    expect(stopped.tasks[0]).toMatchObject({ phase: 'stopped', planReady: true, dynamicGroup: 'stopped' })
    expect(stopped.views.groups.stopped).toEqual(['codex-a'])
    expect(stopped.views.counts.input).toBe(0)
    expect(stopped.views.cycleKeys).toEqual(['codex-a'])

    await expect(kernel.dispatch({ action: 'pause', key: 'codex-a', planLifecycleRevision: 200 }))
      .resolves.toMatchObject({ outcome: 'paused' })
    expect(kernel.getLatest().views).toMatchObject({ pausedKeys: ['codex-a'], cycleKeys: [], counts: { input: 0, active: 0, unread: 0 } })
    await expect(kernel.dispatch({ action: 'resume', key: 'codex-a', planLifecycleRevision: 200 }))
      .resolves.toMatchObject({ outcome: 'resumed' })
    expect(persisted.map((value) => value.paused)).toEqual([true, false])

    const executing = sync({
      turnMode: 'default',
      turnStartedAt: 500,
      phase: 'running',
      planReady: false,
      planLifecycleState: 'cleared',
      planClearReason: 'execution-start',
      planLifecycleRevision: 500
    }, 6)
    expect(executing.tasks[0]).toMatchObject({
      phase: 'running',
      planReady: false,
      planLifecycleState: 'cleared',
      planLifecycleRevision: 500,
      paused: false
    })
  })

  it('blocks Plan execution during an ordinary wait and allows the current implementation confirmation', () => {
    const kernel = createCompanionTaskKernel({
      initialConfiguration: { enabled: true, providers: { codex: true, claude: false } }
    })
    const receipt = kernel.attach({ enabled: true, providers: { codex: true, claude: false } })
    const ordinaryWait = kernel.syncPackage({
      lease: receipt.lease,
      draft: draft([task({
        phase: 'waiting-input',
        planReady: true,
        planLifecycleRevision: 200,
        planImplementation: false,
        capabilities: { open: true, archive: false, pause: true, resume: true, executePlan: true }
      })], 1, { providers: { codex: true, claude: false } })
    })
    expect(ordinaryWait.tasks[0]).toMatchObject({
      cycleTier: 'attention',
      capabilities: { pause: true, resume: false, executePlan: false }
    })

    const exactPlanWait = kernel.publishEvidence(draft([task({
      phase: 'waiting-input',
      phaseRevision: 201,
      statusEnteredAt: 201,
      planReady: true,
      planLifecycleRevision: 200,
      planImplementation: true,
      capabilities: { open: true, archive: false, pause: true, resume: true, executePlan: true }
    })], 2, { producer: 'host-evidence', providers: { codex: true, claude: false } }))
    expect(exactPlanWait.tasks[0]).toMatchObject({
      cycleTier: 'attention',
      planLifecycleRevision: 200,
      capabilities: { pause: true, resume: false, executePlan: true }
    })
  })

  it('keeps a completed Plan actionable when its implementation prompt was not observed', () => {
    const kernel = createCompanionTaskKernel({
      initialConfiguration: { enabled: true, providers: { codex: true, claude: false } }
    })
    const receipt = kernel.attach({ enabled: true, providers: { codex: true, claude: false } })
    const current = kernel.syncPackage({
      lease: receipt.lease,
      draft: draft([task({
        phase: 'completed',
        turnMode: 'plan',
        planReady: true,
        planLifecycleRevision: 240,
        planImplementation: false,
        capabilities: { open: true, archive: true, pause: true, resume: true, executePlan: true }
      })], 1, { providers: { codex: true, claude: false } })
    })

    expect(current.tasks[0]).toMatchObject({
      phase: 'completed',
      dynamicGroup: 'completed',
      cycleTier: 'none',
      planReady: true,
      capabilities: { pause: true, resume: false, executePlan: true }
    })
  })

  it.each(['stopped', 'running', 'waiting-input', 'waiting-approval', 'unknown'])('does not let an available Plan override real %s evidence', (phase) => {
    const kernel = createCompanionTaskKernel()
    const receipt = kernel.attach({ enabled: true, providers: { codex: true, claude: false } })
    const current = kernel.syncPackage({ lease: receipt.lease, draft: draft([task({
      phase, planReady: true, planLifecycleRevision: 240, unreadKnown: true, unread: true
    })], 1, { providers: { codex: true, claude: false } }) })
    expect(current.tasks[0]).toMatchObject({ phase, unread: true, planReady: true })
  })

  it('keeps a continued Plan Turn running through replayed earlier Plan requests', () => {
    const previousStart = Date.parse('2026-11-23T05:00:00Z')
    const currentStart = previousStart + 2400
    const providers = { codex: true, claude: false }
    const kernel = createCompanionTaskKernel({ now: () => currentStart + 1000, initialConfiguration: { enabled: true, providers } })
    const planRevision = previousStart + 900
    const oldPlan = task({ phase: 'completed', causalKey: 'plan-turn', phaseRevision: 200,
      turnStartedAt: previousStart, terminalAt: planRevision, lastQuestionAt: previousStart,
      planReady: true, planLifecycleRevision: planRevision })
    const continuedPlan = task({ phase: 'running', causalKey: 'continued-plan-turn', phaseRevision: 300,
      turnStartedAt: currentStart, lastQuestionAt: currentStart, turnMode: 'plan' })
    const earlierRequest = interaction({ kind: 'plan-implementation', turnEpoch: previousStart, sequence: 200 })
    const laterSet = { ...earlierRequest, requestSetRevision: 300 }
    try {
      const waiting = kernel.publishEvidence(draft([oldPlan], 1, { providers, interactions: [earlierRequest] }))
      expect(waiting.tasks[0].phase).toBe('waiting-input')

      const continued = kernel.publishEvidence(draft([continuedPlan], 2, { providers, interactions: [laterSet] }))
      expect(continued.tasks[0]).toMatchObject({ phase: 'running', planArtifactState: 'available', planLifecycleRevision: planRevision })
      expect(continued.views.counts).toMatchObject({ active: 1, input: 0 })

      const lateReplay = kernel.publishEvidence(draft([], 3, {
        providers, interactions: [{ ...laterSet, requestSetRevision: 301 },
          { ...laterSet, requestSetRevision: 301, interactionRef: 'c'.repeat(32) }]
      }))
      expect(lateReplay.tasks[0].phase).toBe('running')
      expect(kernel.diagnostics().openInteractionCount).toBe(0)

      const currentRequest = interaction({ kind: 'plan-choice', sequence: 302,
        interactionRef: 'b'.repeat(32), turnEpoch: previousStart + 2000 })
      const waitingAgain = kernel.publishEvidence(draft([], 4, { providers, interactions: [currentRequest] }))
      expect(waitingAgain.tasks[0].phase).toBe('waiting-input')
      expect(waitingAgain.views.counts).toMatchObject({ active: 0, input: 1 })

      const activityOnly = draft([{ ...continuedPlan, phaseRevision: 310 }], 5, { providers })
      activityOnly.evidenceBatches.codex.interactionSets = []
      const stillWaiting = kernel.publishEvidence(activityOnly)
      expect(stillWaiting.tasks[0].phase).toBe('waiting-input')
    } finally {
      kernel.close()
    }
  })

  it.each([false, true])('preserves a genuinely interrupted member ahead of Plan while retaining completed unread=%s', (unread) => {
    const kernel = createCompanionTaskKernel()
    const receipt = kernel.attach({ enabled: true, providers: { codex: true, claude: false } })
    const family = 'codex:plan-interrupted-family'
    const current = kernel.syncPackage({ lease: receipt.lease, draft: draft([
      task({ key: 'root', family, role: 'root', phase: 'completed', planReady: true,
        planLifecycleRevision: 240, unreadKnown: true, unread }),
      task({ key: 'side', family, role: 'child', kind: 'topology-child', phase: 'stopped', unreadKnown: true, unread: false })
    ], 1, { providers: { codex: true, claude: false }, relations: [{ childKey: 'side', parentKey: 'root',
      provider: 'codex', family, relation: 'subagent', authority: 'test-exact-identity', exact: true, generation: 1 }] }) })
    expect(current.tasks).toHaveLength(1)
    expect(current.tasks[0]).toMatchObject({ phase: 'stopped', unread, planReady: true })
    expect(current.views.counts.unread).toBe(unread ? 1 : 0)
    expect(current.views.groups.input).toEqual([])
  })

  it.each([
    { turnStartedAt: 200, terminalAt: 260, currentPlan: true },
    { turnStartedAt: 300, terminalAt: 360, currentPlan: false },
    { turnStartedAt: 0, terminalAt: 360, currentPlan: false }
  ])('preserves completed state and the Plan artifact across later Turn evidence: %j', ({ turnStartedAt, terminalAt, currentPlan }) => {
    const kernel = createCompanionTaskKernel()
    const receipt = kernel.attach({ enabled: true, providers: { codex: true, claude: false } })
    const current = kernel.syncPackage({ lease: receipt.lease, draft: draft([task({
      phase: 'completed', turnMode: 'default', planReady: true, planLifecycleRevision: 200,
      turnStartedAt, terminalAt, statusEnteredAt: terminalAt, phaseRevision: terminalAt,
      unreadKnown: true, unread: true
    })], 1, { providers: { codex: true, claude: false } }) })
    expect(current.tasks[0]).toMatchObject({ phase: 'completed', planReady: currentPlan,
      planArtifactState: 'available', planLifecycleRevision: 200, unread: true, planImplementation: false })
  })

  it('keeps artifact creation, consumption and replacement independent from completed state', () => {
    const kernel = createCompanionTaskKernel()
    const receipt = kernel.attach({ enabled: true, providers: { codex: true, claude: false } })
    const sync = (value: Record<string, unknown>, revision: number) => kernel.syncPackage({
      lease: receipt.lease, draft: draft([task({ phase: 'completed', unreadKnown: true, unread: true, ...value })],
        revision, { providers: { codex: true, claude: false } })
    })
    expect(sync({ planReady: true, planLifecycleRevision: 200 }, 1).tasks[0].phase).toBe('completed')
    expect(sync({ planLifecycleState: 'cleared', planClearReason: 'execution-start', planLifecycleRevision: 300,
      phaseRevision: 300, statusEnteredAt: 300 }, 2).tasks[0]).toMatchObject({ phase: 'completed', unread: true, planReady: false })
    expect(sync({ planReady: true, planLifecycleRevision: 400, turnMode: 'plan', phaseRevision: 400,
      statusEnteredAt: 400 }, 3).tasks[0]).toMatchObject({ phase: 'completed', unread: true, planReady: true })
  })

  it.each([false, true])('preserves unread=%s and Plan actions without a current request', async (unread) => {
    const kernel = createCompanionTaskKernel({
      now: () => 10_000_000,
      persistPlanPause: () => true,
      initialConfiguration: { enabled: true, providers: { codex: true, claude: false }, dynamicTaskWindowHours: 1 }
    })
    kernel.attach({ enabled: true, providers: { codex: true, claude: false }, dynamicTaskWindowHours: 1 })
    const current = kernel.publishEvidence(draft([task({
      phase: 'completed', turnMode: 'plan', planReady: true, planLifecycleRevision: 240,
      unreadKnown: true, unread,
      capabilities: { open: true, archive: true, executePlan: true }
    })], 1, { providers: { codex: true, claude: false } }))
    expect(current.tasks[0]).toMatchObject({ phase: 'completed', unread, unreadKnown: true,
      planImplementation: false, planReady: true, dynamicEligible: false,
      dynamicGroup: unread ? 'unread' : 'none', cycleTier: unread ? 'unread' : 'none',
      capabilities: { pause: true, executePlan: true } })
    expect(current.views).toMatchObject({ groups: { input: [], stopped: [], unread: unread ? ['codex-a'] : [] },
      counts: { input: 0, unread: Number(unread) }, cycleKeys: unread ? ['codex-a'] : [], attentionKeys: { input: [] } })
    await expect(kernel.dispatch({ action: 'pause', key: 'codex-a', planLifecycleRevision: 240 }))
      .resolves.toMatchObject({ outcome: 'paused' })
    expect(kernel.getLatest().views).toMatchObject({ pausedKeys: ['codex-a'], cycleKeys: [], counts: { input: 0 } })
    await expect(kernel.dispatch({ action: 'resume', key: 'codex-a', planLifecycleRevision: 240 }))
      .resolves.toMatchObject({ outcome: 'resumed' })
    expect(kernel.getLatest().tasks[0]).toMatchObject({ phase: 'completed', unread, planImplementation: false })
  })

  it('shows waiting only while the matching Plan request is open', () => {
    const kernel = createCompanionTaskKernel({
      initialConfiguration: { enabled: true, providers: { codex: true, claude: false } }
    })
    const receipt = kernel.attach({ enabled: true, providers: { codex: true, claude: false } })
    const artifactOnly = kernel.syncPackage({
      lease: receipt.lease,
      draft: draft([task({
        phase: 'completed',
        unreadKnown: true,
        unread: false,
        planReady: true,
        planLifecycleRevision: 100,
        capabilities: { open: true, archive: true, pause: true, resume: false, executePlan: true }
      })], 1, { providers: { codex: true, claude: false } })
    })
    expect(artifactOnly.tasks[0]).toMatchObject({
      phase: 'completed',
      planImplementation: false,
      planArtifactState: 'available',
      planArtifactActionable: true
    })
    expect(artifactOnly.views).toMatchObject({ groups: { input: [], completed: ['codex-a'], stopped: [] }, counts: { input: 0 } })

    const planChoice = kernel.publishEvidence(draft([task({
      phase: 'completed',
      phaseRevision: 101,
      statusEnteredAt: 101,
      unreadKnown: true,
      unread: true,
      planReady: true,
      planLifecycleRevision: 100,
      capabilities: { open: true, archive: false, pause: true, resume: false, executePlan: true }
    })], 2, {
      providers: { codex: true, claude: false },
      interactions: [interaction({
        interactionRef: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
        kind: 'plan-choice',
        sequence: 101,
        requestSetRevision: 101
      })]
    }))
    expect(planChoice.tasks[0]).toMatchObject({
      phase: 'waiting-input',
      unread: true,
      planImplementation: true,
      cycleTier: 'attention',
      dynamicGroup: 'input',
      capabilities: { executePlan: false }
    })
    expect(planChoice.views).toMatchObject({ groups: { input: ['codex-a'], unread: [] }, counts: { input: 1, unread: 0 } })

    const resolved = kernel.publishEvidence(draft([task({
      phase: 'completed',
      phaseRevision: 102,
      statusEnteredAt: 101,
      unreadKnown: true,
      unread: true,
      planReady: true,
      planLifecycleRevision: 100,
      capabilities: { open: true, archive: true, pause: true, resume: false, executePlan: true }
    })], 3, {
      providers: { codex: true, claude: false },
      interactions: [interaction({
        interactionRef: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
        kind: 'plan-choice',
        state: 'resolved',
        sequence: 102,
        requestSetRevision: 102
      })]
    }))
    expect(resolved.tasks[0]).toMatchObject({ phase: 'completed', unread: true, planImplementation: false, dynamicGroup: 'unread' })
  })

  it('moves directly between running and every exact current interaction without publishing completed-unread', () => {
    const cases = [
      { kind: 'user-input', expectedPhase: 'waiting-input', planImplementation: false },
      { kind: 'approval', expectedPhase: 'waiting-approval', planImplementation: false },
      { kind: 'plan-choice', expectedPhase: 'waiting-input', planImplementation: true }
    ] as const

    for (const [index, scenario] of cases.entries()) {
      const kernel = createCompanionTaskKernel({
        initialConfiguration: { enabled: true, providers: { codex: true, claude: false } }
      })
      const receipt = kernel.attach({ enabled: true, providers: { codex: true, claude: false } })
      const publications: Array<{ phase: string; unread: boolean }> = []
      const stop = kernel.onPackage((value: Record<string, any>) => {
        const current = value.tasks[0]
        if (current) publications.push({ phase: current.phase, unread: current.unread === true })
      })
      const sequence = 200 + index * 10
      const planReady = scenario.kind === 'plan-choice'

      kernel.syncPackage({
        lease: receipt.lease,
        draft: draft([task({
          phase: 'running',
          phaseRevision: sequence,
          statusEnteredAt: sequence,
          turnStartedAt: sequence,
          unreadKnown: true,
          unread: true,
          planReady,
          planLifecycleRevision: planReady ? sequence - 1 : 0
        })], 1, { providers: { codex: true, claude: false } })
      })

      const waiting = kernel.publishEvidence(draft([task({
        phase: 'completed',
        phaseRevision: sequence + 1,
        statusEnteredAt: sequence + 1,
        terminalAt: sequence + 1,
        unreadKnown: true,
        unread: true,
        planReady,
        planLifecycleRevision: planReady ? sequence - 1 : 0
      })], 2, {
        providers: { codex: true, claude: false },
        interactions: [interaction({
          interactionRef: `${String(index + 1).repeat(32)}`,
          kind: scenario.kind,
          sequence: sequence + 1,
          requestSetRevision: sequence + 1
        })]
      }))
      expect(waiting.tasks[0]).toMatchObject({
        phase: scenario.expectedPhase,
        unread: true,
        planImplementation: scenario.planImplementation,
        dynamicGroup: 'input'
      })

      const resumed = kernel.publishEvidence(draft([task({
        phase: 'running',
        phaseRevision: sequence + 2,
        statusEnteredAt: sequence + 2,
        turnStartedAt: sequence + 2,
        unreadKnown: true,
        unread: true,
        planReady,
        planLifecycleRevision: planReady ? sequence - 1 : 0
      })], 3, { providers: { codex: true, claude: false } }))
      expect(resumed.tasks[0]).toMatchObject({ phase: 'running', unread: true, dynamicGroup: 'active' })
      expect(publications.filter((entry) => entry.phase === 'completed' && entry.unread)).toEqual([])
      stop()
    }
  })

  it('lets an exact current interaction outrank a still-running Turn without a completed-unread frame', () => {
    const cases = [
      { kind: 'user-input' as const, expectedPhase: 'waiting-input', planImplementation: false, provider: 'codex', key: 'codex-a' },
      { kind: 'approval' as const, expectedPhase: 'waiting-approval', planImplementation: false, provider: 'codex', key: 'codex-a' },
      { kind: 'user-input' as const, expectedPhase: 'waiting-input', planImplementation: false, provider: 'cursor', key: 'cursor:aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee' }
    ]
    for (const [index, scenario] of cases.entries()) {
      const providers = scenario.provider === 'cursor'
        ? { codex: false, claude: false, cursor: true }
        : { codex: true, claude: false, cursor: false }
      const kernel = createCompanionTaskKernel({
        initialConfiguration: { enabled: true, providers }
      })
      const receipt = kernel.attach({ enabled: true, providers })
      const publications: Array<{ phase: string; unread: boolean }> = []
      const stop = kernel.onPackage((value: Record<string, any>) => {
        const current = value.tasks[0]
        if (current) publications.push({ phase: current.phase, unread: current.unread === true })
      })
      const sequence = 400 + index * 10
      kernel.syncPackage({
        lease: receipt.lease,
        draft: draft([task({
          key: scenario.key,
          provider: scenario.provider,
          kind: scenario.provider === 'cursor' ? 'cursor-session' : 'codex-thread',
          actionAlias: scenario.provider === 'cursor' ? 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee' : 'ct_codex_a_1234567890',
          phase: 'running',
          phaseRevision: sequence,
          statusEnteredAt: sequence,
          turnStartedAt: sequence,
          unreadKnown: true,
          unread: false
        })], 1, { providers, sourceGenerations: { codex: scenario.provider === 'codex' ? 1 : 0, claude: 0, cursor: scenario.provider === 'cursor' ? 1 : 0 } })
      })

      const waiting = kernel.publishEvidence(draft([task({
        key: scenario.key,
        provider: scenario.provider,
        kind: scenario.provider === 'cursor' ? 'cursor-session' : 'codex-thread',
        actionAlias: scenario.provider === 'cursor' ? 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee' : 'ct_codex_a_1234567890',
        phase: 'running',
        phaseRevision: sequence + 1,
        statusEnteredAt: sequence + 1,
        turnStartedAt: sequence,
        unreadKnown: true,
        unread: false
      })], 2, {
        providers,
        sourceGenerations: { codex: scenario.provider === 'codex' ? 2 : 0, claude: 0, cursor: scenario.provider === 'cursor' ? 2 : 0 },
        interactions: [interaction({
          provider: scenario.provider,
          taskKey: scenario.key,
          interactionRef: `${String(index + 4).repeat(32)}`,
          kind: scenario.kind,
          sequence: sequence + 1,
          turnEpoch: sequence,
          requestSetRevision: sequence + 1
        })]
      }))
      expect(waiting.tasks[0]).toMatchObject({
        phase: scenario.expectedPhase,
        unread: false,
        planImplementation: scenario.planImplementation,
        dynamicGroup: 'input'
      })
      expect(publications.filter((entry) => entry.phase === 'completed')).toEqual([])
      stop()
    }
  })

  it('lets a waiting-input member outrank a running sibling on the aggregate root', () => {
    const kernel = createCompanionTaskKernel({
      coalesceMs: 0,
      initialConfiguration: { enabled: true, providers: { codex: true, claude: false, cursor: false } }
    })
    const receipt = kernel.attach({ enabled: true, providers: { codex: true, claude: false, cursor: false } })
    const family = 'codex:family-running-wait'
    const current = kernel.syncPackage({
      lease: receipt.lease,
      draft: draft([
        task({ key: 'root', family, role: 'root', phase: 'running', unreadKnown: true, unread: false }),
        task({
          key: 'child',
          family,
          role: 'child',
          kind: 'topology-child',
          phase: 'waiting-input',
          actionAlias: '',
          unreadKnown: true,
          unread: false,
          capabilities: { open: false, archive: false, pause: false, resume: false, executePlan: false }
        })
      ], 1, {
        providers: { codex: true, claude: false, cursor: false },
        relations: [{
          childKey: 'child',
          parentKey: 'root',
          provider: 'codex',
          family,
          relation: 'subagent',
          authority: 'test-exact-identity',
          exact: true,
          generation: 1
        }]
      })
    })
    expect(current.tasks).toHaveLength(1)
    expect(current.tasks[0]).toMatchObject({
      key: 'root',
      phase: 'waiting-input',
      dynamicGroup: 'input',
      topology: { mode: 'aggregate', memberCount: 2, liveCount: 2, attentionCount: 1 }
    })
  })

  it.each(['running', 'completed', 'stopped', 'unknown', 'waiting-input', 'waiting-approval'])('preserves Codex root input and active side priority without losing main activity from %s', (rootPhase) => {
    const family = 'codex:side-phase-contract'
    const rootWaiting = rootPhase === 'waiting-input' || rootPhase === 'waiting-approval'
    for (const [index, childPhase] of ['running', 'waiting-input', 'waiting-approval', 'stopped', 'completed', 'unknown'].entries()) {
      const kernel = createCompanionTaskKernel({
        coalesceMs: 0,
        initialConfiguration: { enabled: true, providers: { codex: true, claude: false, cursor: false } }
      })
      const receipt = kernel.attach({ enabled: true, providers: { codex: true, claude: false, cursor: false } })
      const current = kernel.syncPackage({
        lease: receipt.lease,
        draft: draft([
          task({ key: 'root', family, role: 'root', phase: rootPhase, unreadKnown: true, unread: false }),
          task({ key: 'side', family, role: 'child', kind: 'topology-child', phase: childPhase,
            unreadKnown: true, unread: false, actionAlias: '',
            capabilities: { open: false, archive: false, pause: false, resume: false, executePlan: false } })
        ], index + 1, {
          providers: { codex: true, claude: false, cursor: false },
          relations: [{ childKey: 'side', parentKey: 'root', provider: 'codex', family,
            relation: 'subagent', authority: 'test-exact-identity', exact: true, generation: index + 1 }]
        })
      })
      const childLive = childPhase === 'running' || childPhase.startsWith('waiting-')
      const expected = rootWaiting ? rootPhase : childLive ? childPhase
        : rootPhase === 'running' ? 'running'
        : rootPhase === 'completed' && childPhase === 'completed' ? 'completed'
        : ['completed', 'stopped'].includes(rootPhase) && ['completed', 'stopped'].includes(childPhase) ? 'stopped'
        : 'unknown'
      expect(current.tasks).toHaveLength(1)
      expect(current.tasks[0].phase, `${rootPhase} + ${childPhase}`).toBe(expected)
      expect(current.views.counts.active).toBe(expected === 'running' ? 1 : 0)
      expect(current.views.counts.input).toBe(expected.startsWith('waiting-') ? 1 : 0)
      expect(current.views.cycleKeys).not.toContain('side')
    }
  })


  it.each(['running', 'completed'])('keeps main Plan available while a Codex side is %s', (phase) => {
    const kernel = createCompanionTaskKernel({ initialConfiguration: { enabled: true, providers: { codex: true } } })
    const receipt = kernel.attach({ enabled: true, providers: { codex: true } })
    const family = 'codex:side-plan-contract'
    const current = kernel.syncPackage({ lease: receipt.lease, draft: draft([
      task({ key: 'root', family, role: 'root', phase: 'stopped', planReady: true, unreadKnown: true }),
      task({ key: 'side', family, role: 'child', kind: 'topology-child', phase,
        actionAlias: '', unreadKnown: true, unread: true })
    ], 1, { providers: { codex: true }, relations: [{ childKey: 'side', parentKey: 'root', provider: 'codex',
      family, relation: 'subagent', authority: 'test-exact-identity', exact: true, generation: 1 }] }) })
    expect(current.tasks[0]).toMatchObject({ phase: phase === 'completed' ? 'stopped' : phase, unread: true, planReady: true })
    expect(current.views.counts).toMatchObject({ active: phase === 'running' ? 1 : 0, unread: phase === 'completed' ? 1 : 0 })
  })

  it('projects a completed-read task with an exact current Plan implementation request as waiting-input', () => {
    const kernel = createCompanionTaskKernel({
      initialConfiguration: { enabled: true, providers: { codex: true, claude: false } }
    })
    const receipt = kernel.attach({ enabled: true, providers: { codex: true, claude: false } })
    const publications: Array<{ phase: string; unread: boolean }> = []
    const stop = kernel.onPackage((value: Record<string, any>) => {
      const current = value.tasks[0]
      if (current) publications.push({ phase: current.phase, unread: current.unread === true })
    })

    kernel.syncPackage({
      lease: receipt.lease,
      draft: draft([task({
        phase: 'running',
        phaseRevision: 300,
        statusEnteredAt: 300,
        turnStartedAt: 300,
        unreadKnown: true,
        unread: false,
        planReady: true,
        planLifecycleRevision: 299
      })], 1, { providers: { codex: true, claude: false } })
    })

    const waiting = kernel.publishEvidence(draft([task({
      phase: 'completed',
      phaseRevision: 301,
      statusEnteredAt: 301,
      terminalAt: 301,
      unreadKnown: true,
      unread: false,
      planReady: true,
      planLifecycleRevision: 299
    })], 2, {
      providers: { codex: true, claude: false },
      interactions: [interaction({
        interactionRef: 'dddddddddddddddddddddddddddddddd',
        kind: 'plan-choice',
        sequence: 301,
        requestSetRevision: 301
      })]
    }))

    expect(waiting.tasks[0]).toMatchObject({
      phase: 'waiting-input',
      unread: false,
      planImplementation: true,
      dynamicGroup: 'input'
    })
    expect(waiting.views).toMatchObject({ groups: { input: ['codex-a'], completed: [] }, counts: { input: 1 } })

    const resumed = kernel.publishEvidence(draft([task({
      phase: 'running',
      phaseRevision: 302,
      statusEnteredAt: 302,
      turnStartedAt: 302,
      unreadKnown: true,
      unread: false,
      planReady: true,
      planLifecycleRevision: 299
    })], 3, { providers: { codex: true, claude: false } }))
    expect(resumed.tasks[0]).toMatchObject({ phase: 'running', unread: false, dynamicGroup: 'active' })
    expect(publications.some((entry) => entry.phase === 'completed')).toBe(false)
    stop()
  })

  it('ignores nodes and evidence watermarks in an unavailable renderer snapshot', () => {
    const providers = { codex: true, claude: false }
    const kernel = createCompanionTaskKernel({ initialConfiguration: { enabled: true, providers } })
    try {
      const { lease } = kernel.attach({ enabled: true, providers })
      const root = task({ turnStartedAt: 100 })
      kernel.syncPackage({ lease, draft: draft([root], 1, { providers, producer: 'renderer' }) })
      const before = kernel.getLatest()
      const failed = draft([{
        ...root, phase: 'completed', phaseRevision: 200, statusEnteredAt: 200, terminalAt: 200
      }], 2, { providers, producer: 'renderer' })
      failed.providerHealth.codex = { status: 'unavailable', generation: 2, errorCode: 'timeout' }
      kernel.syncPackage({ lease, draft: failed })
      const after = kernel.getLatest()
      expect(after.providerHealth.codex).toMatchObject({ status: 'unavailable', errorCode: 'timeout' })
      expect(after.tasks[0].phase).toBe('running')
      expect(after.sourceLaneGenerations.codex).toEqual(before.sourceLaneGenerations.codex)
    } finally { kernel.close() }
  })

  it('publishes a new package when one request replaces another without changing the waiting phase', () => {
    const providers = { codex: true, claude: false }
    const kernel = createCompanionTaskKernel({ initialConfiguration: { enabled: true, providers } })
    try {
      const receipt = kernel.attach({ enabled: true, providers })
      const root = task({ phase: 'completed', phaseRevision: 100, terminalAt: 100, unreadKnown: true, unread: false })
      const oldRef = 'a'.repeat(32)
      const newRef = 'b'.repeat(32)
      kernel.syncPackage({ lease: receipt.lease, draft: draft([root], 1, { providers, interactions: [
        interaction({ interactionRef: oldRef, sequence: 100, turnEpoch: 100, requestSetRevision: 100 })
      ] }) })
      const first = kernel.getLatest()
      expect(first.tasks[0].phase).toBe('waiting-input')
      expect(kernel.getCodexDiagnosticMembers(first).get(root.key)[0].openRequestRefs).toEqual([oldRef])
      const changes = [
        interaction({ interactionRef: oldRef, state: 'resolved', sequence: 101, turnEpoch: 100, requestSetRevision: 102 }),
        interaction({ interactionRef: newRef, sequence: 102, turnEpoch: 100, requestSetRevision: 102 })
      ]
      const next = kernel.publishEvidence(draft([root], 2, { providers, interactions: changes }))
      expect(next.tasks[0].phase).toBe('waiting-input')
      expect(next.packageRevision).toBeGreaterThan(first.packageRevision)
      expect(kernel.getCodexDiagnosticMembers(next).get(root.key)[0].openRequestRefs).toEqual([newRef])
      expect(JSON.stringify(next)).not.toContain(newRef)
      expect(kernel.publishEvidence(draft([root], 3, { providers, interactions: changes })).packageRevision).toBe(next.packageRevision)
    } finally { kernel.close() }
  })

  it('freezes one diagnostic revision when the same turn swaps requests or coverage without a public change', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'eypc-v7-swap-'))
    const providers = { codex: true, claude: false }
    const records: Array<Record<string, unknown>> = []
    const taskRef = (_provider: string, key: string) => `h:${createHash('sha256').update(key).digest('hex').slice(0, 16)}`
    const kernel = createCompanionTaskKernel({
      initialConfiguration: { enabled: true, providers },
      diagnosticTaskRef: taskRef,
      record: (entry: Record<string, unknown>) => records.push(entry)
    })
    const oldRef = 'a'.repeat(32)
    const newRef = 'b'.repeat(32)
    const thirdRef = 'c'.repeat(32)
    const root = task({
      phase: 'completed', phaseRevision: 100, statusEnteredAt: 100, terminalAt: 100,
      unreadKnown: true, unread: false, causalKey: 'turn-1'
    })
    const opened = (interactionRef: string, sequence = 100) => interaction({
      interactionRef, sequence, turnEpoch: 100, requestSetRevision: sequence
    })
    const bridge = startCompanionTaskStateBridge({
      kernel, directory, taskRef, sessionId: 'v7-swap', report: () => {}
    })
    const stop = { current: () => {} }
    let watch: http.ClientRequest | null = null
    try {
      const first = kernel.publishEvidence(draft([root], 1, {
        providers, producer: 'host-preflight', interactions: [opened(oldRef)]
      }))
      expect(first).toMatchObject({
        complete: true,
        tasks: [{ phase: 'waiting-input', semanticRevision: first.tasks[0].semanticRevision }],
        views: { counts: { input: 1 }, groups: { input: ['codex-a'] } }
      })
      expect(kernel.getCodexDiagnosticMembers(first).get(root.key)[0].openRequestRefs).toEqual([oldRef])
      const revisions: number[] = []
      stop.current = kernel.subscribe(first.packageRevision, (value: { packageRevision: number }) => {
        revisions.push(value.packageRevision)
      })
      const endpoint = await (async () => {
        for (let attempt = 0; attempt < 50; attempt += 1) {
          try { return JSON.parse(readFileSync(join(directory, 'host.json'), 'utf8')) }
          catch { await new Promise((resolve) => setTimeout(resolve, 20)) }
        }
        throw new Error('missing task-state endpoint')
      })()
      const readSnapshot = () => new Promise<Record<string, any>>((resolve, reject) => {
        const request = http.get({
          hostname: '127.0.0.1', port: endpoint.port, path: '/v1/task-state',
          headers: { Authorization: `Bearer ${endpoint.token}` }
        }, (response) => {
          let body = ''
          response.setEncoding('utf8')
          response.on('data', (chunk) => { body += chunk })
          response.on('end', () => resolve(JSON.parse(body)))
        })
        request.once('error', reject)
      })
      const handshake = await readSnapshot()
      const openRefs = (body: Record<string, any>) => body.package.tasks[0].codexMembers[0].openRequestRefs
      expect(handshake.package.packageRevision).toBe(first.packageRevision)
      expect(handshake.package.views.counts.input).toBe(1)
      expect(openRefs(handshake)).toEqual([oldRef])
      expect(JSON.stringify(handshake)).not.toContain('codex-a')
      expect(JSON.stringify(handshake)).not.toContain('turn-1')
      let pending = ''
      watch = http.get({
        hostname: '127.0.0.1', port: endpoint.port, path: '/v1/task-state/watch',
        headers: { Authorization: `Bearer ${endpoint.token}` }
      })
      const response = await new Promise<http.IncomingMessage>((resolve, reject) => {
        watch?.once('response', resolve)
        watch?.once('error', reject)
      })
      response.setEncoding('utf8')
      response.on('data', (chunk) => { pending += chunk })
      const takeSnapshot = async (type = 'snapshot') => {
        const started = Date.now()
        while (Date.now() - started < 2000) {
          const newline = pending.indexOf('\n')
          if (newline >= 0) {
            const line = pending.slice(0, newline)
            pending = pending.slice(newline + 1)
            const event = JSON.parse(line)
            if (event.type === type) return event
            continue
          }
          await new Promise((resolve) => setTimeout(resolve, 10))
        }
        throw new Error('missing diagnostic snapshot')
      }
      const subscribed = await takeSnapshot()
      expect(subscribed.package.packageRevision).toBe(first.packageRevision)
      expect(openRefs(subscribed)).toEqual([oldRef])
      const admissionEvent = { event: 'codex-task-sync', taskRef: taskRef('codex', root.key) }
      bridge.recordReceipt({ ...admissionEvent, details: { stage: 'stream-rejected', reason: 'fixture-private-reason' } })
      bridge.recordReceipt({ ...admissionEvent, details: {
        stage: 'stream-received', reason: 'request-unsupported', streamRevision: 5, request: 'fixture-private-request'
      } })
      const admission = await takeSnapshot('inventory')
      expect(admission.inventory.streamAdmission).toEqual({
        stage: 'stream-received', reason: 'request-unsupported', streamRevision: 5, observedAt: expect.any(Number),
        taskRef: admissionEvent.taskRef, memberRef: admissionEvent.taskRef
      })
      bridge.recordReceipt({ scope: 'float-bridge', event: 'float-task-presented', outcome: 'visible',
        packageRevision: first.packageRevision, details: { windowGeneration: 1, phase: 'waiting-input' }
      }, admissionEvent.taskRef)
      for (const presentation of ['folded', 'expanded']) {
        bridge.recordReceipt({ scope: 'float-bridge', event: 'task-package-ack', outcome: 'applied',
          packageRevision: first.packageRevision, details: { windowGeneration: 1, presentation } })
      }
      const presentations = (await readSnapshot()).consumerReceipts as Array<Record<string, any>>
      const row = presentations.find(receipt => receipt.kind === 'row')
      const folded = presentations.find(receipt => receipt.presentation === 'folded')
      const expanded = presentations.find(receipt => receipt.presentation === 'expanded')
      expect(row?.receiptSequence).toBeLessThan(folded?.receiptSequence)
      expect(folded?.receiptSequence).toBeLessThan(expanded?.receiptSequence)
      const changes = [
        interaction({ interactionRef: oldRef, state: 'resolved', sequence: 101, turnEpoch: 100, requestSetRevision: 102 }),
        opened(newRef, 102)
      ]
      const next = kernel.publishEvidence(draft([root], 2, { providers, interactions: changes }))
      expect(next.packageRevision).toBe(first.packageRevision + 1)
      expect(next.complete).toBe(true)
      expect(next.views.counts).toEqual(first.views.counts)
      expect(next.tasks[0]).toMatchObject({
        phase: 'waiting-input', semanticRevision: first.tasks[0].semanticRevision, dynamicGroup: 'input'
      })
      expect(JSON.stringify(next)).not.toContain(newRef)
      expect(kernel.getCodexDiagnosticMembers(first).get(root.key)[0].openRequestRefs).toEqual([oldRef])
      expect(kernel.getCodexDiagnosticMembers(next).get(root.key)[0].openRequestRefs).toEqual([newRef])
      expect(revisions).toEqual([next.packageRevision])
      const watched = await takeSnapshot()
      expect(watched.package.packageRevision).toBe(next.packageRevision)
      expect(openRefs(watched)).toEqual([newRef])
      const reread = await readSnapshot()
      expect(reread.package.packageRevision).toBe(next.packageRevision)
      expect(openRefs(reread)).toEqual([newRef])
      expect(openRefs(handshake)).toEqual([oldRef])
      const replay = kernel.publishEvidence(draft([root], 3, {
        providers, interactions: changes, sourceGenerations: { codex: 2, claude: 2, cursor: 0, orca: 0 }
      }))
      expect(replay.packageRevision).toBe(next.packageRevision)
      expect(revisions).toEqual([next.packageRevision])
      expect(records.some((entry) => entry.event === 'same-state-no-op' && entry.cache === 'projection-reused')).toBe(true)
      const reordered = kernel.publishEvidence(draft([root], 4, { providers, interactions: [...changes].reverse() }))
      expect(reordered.packageRevision).toBe(next.packageRevision)
      expect(revisions).toEqual([next.packageRevision])
      await new Promise((resolve) => setTimeout(resolve, 30))
      expect(pending.includes('"type":"snapshot"')).toBe(false)
      const incompleteRoot = { ...root, requestCoverageIncomplete: true, requestCoverageRevision: 11 }
      const incomplete = kernel.publishEvidence(draft([incompleteRoot], 5, { providers, interactions: changes }))
      expect(incomplete.packageRevision).toBe(next.packageRevision + 1)
      expect(incomplete.complete).toBe(true)
      expect(incomplete.views.counts.input).toBe(1)
      expect(incomplete.tasks[0].phase).toBe('waiting-input')
      expect(JSON.stringify(incomplete)).not.toContain('requestCoverageIncomplete')
      expect(kernel.getCodexDiagnosticMembers(incomplete).get(root.key)[0].openRequestRefs).toBeUndefined()
      expect(kernel.getCodexDiagnosticMembers(next).get(root.key)[0].openRequestRefs).toEqual([newRef])
      const repeatedCoverage = kernel.publishEvidence(draft([incompleteRoot], 6, {
        providers, interactions: [...changes].reverse()
      }))
      expect(repeatedCoverage.packageRevision).toBe(incomplete.packageRevision)
      const replaced = kernel.publishEvidence(draft([incompleteRoot], 7, { providers, interactions: [
        interaction({ interactionRef: newRef, state: 'resolved', sequence: 103, turnEpoch: 100, requestSetRevision: 104 }),
        opened(thirdRef, 104)
      ] }))
      expect(replaced.packageRevision).toBe(incomplete.packageRevision + 1)
      expect(replaced.views.counts.input).toBe(1)
      expect(kernel.getCodexDiagnosticMembers(replaced).get(root.key)[0].openRequestRefs).toBeUndefined()
      const covered = { ...root, requestCoverageIncomplete: false, requestCoverageRevision: 12 }
      const restored = kernel.publishEvidence(draft([covered], 8, { providers, interactions: [opened(thirdRef, 104)] }))
      expect(restored.packageRevision).toBe(replaced.packageRevision + 1)
      expect(restored.views.counts.input).toBe(1)
      expect(kernel.getCodexDiagnosticMembers(restored).get(root.key)[0].openRequestRefs).toEqual([thirdRef])
      expect(kernel.getCodexDiagnosticMembers(incomplete).get(root.key)[0].openRequestRefs).toBeUndefined()
      const many = Array.from({ length: 33 }, (_value, index) => opened((index + 1).toString(16).padStart(32, 'd'), 104))
      const uncovered = kernel.publishEvidence(draft([root], 9, { providers, interactions: many }))
      expect(uncovered.packageRevision).toBe(restored.packageRevision + 1)
      expect(uncovered.views.counts.input).toBe(1)
      expect(kernel.getCodexDiagnosticMembers(uncovered).get(root.key)[0].openRequestRefs).toBeUndefined()
      const reorderedMany = kernel.publishEvidence(draft([root], 10, { providers, interactions: [...many].reverse() }))
      expect(reorderedMany.packageRevision).toBe(uncovered.packageRevision)
      const sameGeneration = {
        codex: { membership: 20, activity: 20, interaction: 20, unread: 20, planArtifact: 20, metadata: 20, topology: 20 },
        claude: { membership: 0, activity: 0, interaction: 0, unread: 0, planArtifact: 0, metadata: 0, topology: 0 },
        cursor: { membership: 0, activity: 0, interaction: 0, unread: 0, planArtifact: 0, metadata: 0, topology: 0 },
        orca: { membership: 0, activity: 0, interaction: 0, unread: 0, planArtifact: 0, metadata: 0, topology: 0 }
      }
      const coveredRoot = { ...covered, phaseRevision: 105, metadataRevision: 300, requestCoverageRevision: 20 }
      const confirmed = kernel.publishEvidence(draft([coveredRoot], 11, {
        providers, interactions: [opened(thirdRef, 105)], sourceLaneGenerations: sameGeneration
      }))
      expect(confirmed.packageRevision).toBe(reorderedMany.packageRevision + 1)
      expect(confirmed.views.counts.input).toBe(1)
      expect(kernel.getCodexDiagnosticMembers(confirmed).get(root.key)[0].openRequestRefs).toEqual([thirdRef])
      expect(JSON.stringify(confirmed)).not.toContain('requestCoverage')
      const lateIncomplete = kernel.publishEvidence(draft([{
        ...coveredRoot, metadataRevision: 400, requestCoverageIncomplete: true, requestCoverageRevision: 19
      }], 12, {
        providers, interactions: [opened(thirdRef, 105)], sourceLaneGenerations: sameGeneration
      }))
      expect(lateIncomplete.packageRevision).toBe(confirmed.packageRevision)
      expect(kernel.getCodexDiagnosticMembers(confirmed).get(root.key)[0].openRequestRefs).toEqual([thirdRef])
      const newerIncomplete = kernel.publishEvidence(draft([{
        ...coveredRoot, metadataRevision: 100, requestCoverageIncomplete: true, requestCoverageRevision: 22
      }], 13, {
        providers, interactions: [opened(thirdRef, 105)], sourceLaneGenerations: sameGeneration
      }))
      expect(newerIncomplete.packageRevision).toBe(confirmed.packageRevision + 1)
      expect(newerIncomplete.views.counts.input).toBe(1)
      expect(kernel.getCodexDiagnosticMembers(newerIncomplete).get(root.key)[0].openRequestRefs).toBeUndefined()
      expect(kernel.getCodexDiagnosticMembers(confirmed).get(root.key)[0].openRequestRefs).toEqual([thirdRef])
      const lateComplete = kernel.publishEvidence(draft([{ ...coveredRoot, requestCoverageRevision: 21 }], 14, {
        providers, interactions: [opened(thirdRef, 105)], sourceLaneGenerations: sameGeneration
      }))
      expect(lateComplete.packageRevision).toBe(newerIncomplete.packageRevision)
      expect(kernel.getCodexDiagnosticMembers(newerIncomplete).get(root.key)[0].openRequestRefs).toBeUndefined()
      expect(JSON.stringify(lateComplete)).not.toContain('requestCoverage')
    } finally {
      stop.current()
      watch?.destroy()
      bridge.close()
      kernel.close()
      rmSync(directory, { recursive: true, force: true })
    }
  })

  it('tombstones a resolved interaction, ignores its stale replay and lets only a new instance reopen waiting', () => {
    const kernel = createCompanionTaskKernel({
      initialConfiguration: { enabled: true, providers: { codex: true, claude: false } }
    })
    const receipt = kernel.attach({ enabled: true, providers: { codex: true, claude: false } })
    const baseTask = (phaseRevision: number) => task({
      phase: 'completed',
      phaseRevision,
      statusEnteredAt: phaseRevision,
      terminalAt: phaseRevision,
      unreadKnown: true,
      unread: false
    })
    const oldRef = 'cccccccccccccccccccccccccccccccc'
    kernel.syncPackage({
      lease: receipt.lease,
      draft: draft([baseTask(100)], 1, {
        providers: { codex: true, claude: false },
        interactions: [interaction({ interactionRef: oldRef, sequence: 100, requestSetRevision: 100 })]
      })
    })
    expect(kernel.getLatest().tasks[0].phase).toBe('waiting-input')

    kernel.publishEvidence(draft([baseTask(101)], 2, {
      providers: { codex: true, claude: false },
      interactions: [interaction({ interactionRef: oldRef, state: 'resolved', sequence: 101, requestSetRevision: 101 })]
    }))
    expect(kernel.getLatest().tasks[0].phase).toBe('completed')

    kernel.publishEvidence(draft([baseTask(100)], 3, {
      providers: { codex: true, claude: false },
      interactions: [interaction({ interactionRef: oldRef, sequence: 100, requestSetRevision: 100 })]
    }))
    expect(kernel.getLatest().tasks[0].phase).toBe('completed')

    const newRef = 'dddddddddddddddddddddddddddddddd'
    kernel.publishEvidence(draft([baseTask(102)], 4, {
      providers: { codex: true, claude: false },
      interactions: [interaction({ interactionRef: newRef, sequence: 102, requestSetRevision: 102 })]
    }))
    expect(kernel.getLatest().tasks[0].phase).toBe('waiting-input')
    expect(JSON.stringify(kernel.getLatest())).not.toContain(oldRef)
    expect(JSON.stringify(kernel.getLatest())).not.toContain(newRef)
    expect(kernel.diagnostics()).toMatchObject({ openInteractionCount: 1, interactionTombstoneCount: 1 })
  })

  it('restores anonymous interaction tombstones across a Kernel restart and persists later terminal edges', () => {
    const oldRef = 'dddddddddddddddddddddddddddddddd'
    const newRef = 'eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee'
    const persisted: Record<string, any>[][] = []
    const restored = interaction({
      interactionRef: oldRef,
      state: 'resolved',
      sequence: 101,
      requestSetRevision: 101
    })
    const kernel = createCompanionTaskKernel({
      initialConfiguration: { enabled: true, providers: codexOnlyProviders },
      initialInteractionTombstones: [restored],
      persistInteractionTombstones: (rows: Record<string, any>[]) => {
        persisted.push(rows)
        return true
      }
    })

    kernel.publishEvidence(draft([
      task({ phase: 'completed', phaseRevision: 100, unreadKnown: true, unread: false })
    ], 1, {
      providers: codexOnlyProviders,
      interactions: [interaction({ interactionRef: oldRef, sequence: 100, requestSetRevision: 100 })]
    }))
    expect(kernel.getPackage().tasks[0].phase).toBe('completed')
    expect(kernel.diagnostics().interactionTombstoneCount).toBe(1)

    kernel.publishEvidence(draft([
      task({ phase: 'completed', phaseRevision: 102, unreadKnown: true, unread: false })
    ], 2, {
      providers: codexOnlyProviders,
      interactions: [interaction({ interactionRef: newRef, sequence: 102, requestSetRevision: 102 })]
    }))
    expect(kernel.getPackage().tasks[0].phase).toBe('waiting-input')

    kernel.publishEvidence(draft([
      task({ phase: 'completed', phaseRevision: 103, unreadKnown: true, unread: false })
    ], 3, {
      providers: codexOnlyProviders,
      interactions: [interaction({
        interactionRef: newRef,
        state: 'resolved',
        sequence: 103,
        requestSetRevision: 103
      })]
    }))
    expect(kernel.getPackage().tasks[0].phase).toBe('completed')
    expect(persisted.at(-1)).toEqual(expect.arrayContaining([
      expect.objectContaining({ interactionRef: oldRef, state: 'resolved' }),
      expect.objectContaining({ interactionRef: newRef, state: 'resolved' })
    ]))
    kernel.close()
  })

  it('keeps concurrent approval and input requests independent and lets a complete request set remove only the absent instance', () => {
    const kernel = createCompanionTaskKernel({
      initialConfiguration: { enabled: true, providers: { codex: true, claude: false } }
    })
    const receipt = kernel.attach({ enabled: true, providers: { codex: true, claude: false } })
    const base = (revision: number) => task({
      phase: 'completed',
      phaseRevision: revision,
      statusEnteredAt: revision,
      terminalAt: revision,
      unreadKnown: true,
      unread: false
    })
    const inputRef = 'eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee'
    const approvalRef = 'ffffffffffffffffffffffffffffffff'
    kernel.syncPackage({
      lease: receipt.lease,
      draft: draft([base(200)], 1, {
        providers: { codex: true, claude: false },
        interactions: [
          interaction({ interactionRef: inputRef, sequence: 200, requestSetRevision: 200 }),
          interaction({ interactionRef: approvalRef, kind: 'approval', sequence: 200, requestSetRevision: 200 })
        ]
      })
    })
    expect(kernel.getLatest().tasks[0].phase).toBe('waiting-approval')

    kernel.publishEvidence(draft([base(201)], 2, {
      providers: { codex: true, claude: false },
      interactions: [interaction({ interactionRef: approvalRef, kind: 'approval', sequence: 201, requestSetRevision: 201 })]
    }))
    expect(kernel.getLatest().tasks[0].phase).toBe('waiting-approval')
    expect(kernel.diagnostics()).toMatchObject({ openInteractionCount: 1, interactionTombstoneCount: 1 })

    kernel.publishEvidence(draft([base(202)], 3, {
      providers: { codex: true, claude: false },
      interactions: []
    }))
    expect(kernel.getLatest().tasks[0].phase).toBe('completed')
    expect(kernel.diagnostics()).toMatchObject({ openInteractionCount: 0, interactionTombstoneCount: 2 })
  })

  it('lets terminal evidence win a same-revision interaction conflict regardless of event order', () => {
    for (const interactions of [
      [interaction({ state: 'opened' }), interaction({ state: 'resolved' })],
      [interaction({ state: 'resolved' }), interaction({ state: 'opened' })]
    ]) {
      const kernel = createCompanionTaskKernel({
        initialConfiguration: { enabled: true, providers: { codex: true, claude: false } }
      })
      const receipt = kernel.attach({ enabled: true, providers: { codex: true, claude: false } })
      kernel.syncPackage({
        lease: receipt.lease,
        draft: draft([task({ phase: 'completed', unreadKnown: true, unread: false })], 1, {
          providers: { codex: true, claude: false },
          interactions
        })
      })
      expect(kernel.getLatest().tasks[0].phase).toBe('completed')
      expect(kernel.diagnostics()).toMatchObject({ openInteractionCount: 0, interactionTombstoneCount: 1 })
    }
  })

  it('does not change the Plan lifecycle revision when only generic metadata advances', () => {
    const kernel = createCompanionTaskKernel({
      initialConfiguration: { enabled: true, providers: { codex: true, claude: false } }
    })
    const receipt = kernel.attach({ enabled: true, providers: { codex: true, claude: false } })
    kernel.syncPackage({
      lease: receipt.lease,
      draft: draft([task({
        phase: 'waiting-input',
        planReady: true,
        planImplementation: true,
        planLifecycleRevision: 200,
        revisionAt: 200
      })], 1, { providers: { codex: true, claude: false } })
    })
    const refreshed = kernel.publishEvidence(draft([task({
      phase: 'waiting-input',
      planReady: true,
      planImplementation: true,
      planLifecycleRevision: 200,
      revisionAt: 9_999,
      metadataRevision: 9_999
    })], 2, { producer: 'host-evidence', providers: { codex: true, claude: false } }))
    expect(refreshed.tasks[0].planLifecycleRevision).toBe(200)
  })

  it('commits ordinary hide and restore locally without any Provider read', () => {
    const preflight = vi.fn(() => Promise.reject(new Error('codex-task-preflight-failed')))
    const kernel = createCompanionTaskKernel({
      preflight,
      initialConfiguration: { enabled: true, providers: { codex: true, claude: false } }
    })
    const receipt = kernel.attach({ enabled: true, providers: { codex: true, claude: false } })
    kernel.publishEvidence(draft([task({ phase: 'stopped', revisionAt: 100 })], 1, { providers: { codex: true, claude: false } }))
    const readsBefore = preflight.mock.calls.length

    const hidden = kernel.setVisibility({ lease: receipt.lease, key: 'codex-a', revisionAt: 100, hidden: true })
    expect(hidden.tasks[0]).toMatchObject({ key: 'codex-a', hidden: true })
    expect(hidden.views.groups.stopped).toEqual([])

    const restored = kernel.setVisibility({ lease: receipt.lease, key: 'codex-a', revisionAt: 100, hidden: false })
    expect(restored.tasks[0]).toMatchObject({ key: 'codex-a', hidden: false })
    expect(restored.views.groups.stopped).toEqual(['codex-a'])
    expect(restored.packageRevision).toBeGreaterThan(hidden.packageRevision)
    expect(preflight.mock.calls.length).toBe(readsBefore)
  })

  it('commits a local pin without a Provider read and keeps Plan rows pinnable', () => {
    const preflight = vi.fn(() => Promise.reject(new Error('codex-task-preflight-failed')))
    const kernel = createCompanionTaskKernel({
      preflight,
      initialConfiguration: { enabled: true, providers: { codex: true, claude: false } }
    })
    const receipt = kernel.attach({ enabled: true, providers: { codex: true, claude: false } })
    kernel.publishEvidence(draft([
      task({ phase: 'completed', revisionAt: 100 }),
      task({
        key: 'codex-plan',
        actionAlias: 'ct_codex_plan_1234567890',
        phase: 'stopped',
        planReady: true,
        planLifecycleRevision: 100,
        revisionAt: 100
      })
    ], 1, { providers: { codex: true, claude: false } }))
    const readsBefore = preflight.mock.calls.length

    const pinned = kernel.setLocalPin({ lease: receipt.lease, key: 'codex-a', revisionAt: 100, localPin: true })
    expect(pinned.tasks.find((value: { key: string }) => value.key === 'codex-a')).toMatchObject({
      localPin: true,
      kind: 'local-pin',
      cycleTier: 'fallback'
    })

    // A completed Plan owns the pause lane for hiding, but stays pinnable.
    const pinnedPlan = kernel.setLocalPin({ lease: receipt.lease, key: 'codex-plan', revisionAt: 100, localPin: true })
    expect(pinnedPlan.tasks.find((value: { key: string }) => value.key === 'codex-plan')).toMatchObject({ localPin: true })

    const unpinned = kernel.setLocalPin({ lease: receipt.lease, key: 'codex-a', revisionAt: 100, localPin: false })
    expect(unpinned.tasks.find((value: { key: string }) => value.key === 'codex-a')).toMatchObject({
      localPin: false,
      kind: 'codex-thread'
    })

    expect(kernel.setLocalPin({ lease: receipt.lease, key: 'codex-a', revisionAt: 99, localPin: true })).toBeNull()
    expect(kernel.setLocalPin({ lease: receipt.lease + 1, key: 'codex-a', revisionAt: 100, localPin: true })).toBeNull()
    expect(kernel.setLocalPin({ lease: receipt.lease, key: 'codex-missing', localPin: true })).toBeNull()
    expect(preflight.mock.calls.length).toBe(readsBefore)
  })

  it('parks a provider-pinned root in the pin group like a local pin, ordered after EyPc pins', () => {
    const kernel = createCompanionTaskKernel({
      coalesceMs: 0,
      initialConfiguration: { enabled: true, providers: { codex: true, claude: true, cursor: true } }
    })
    kernel.attach({ enabled: true, providers: { codex: true, claude: true, cursor: true } })
    kernel.publishEvidence(draft([
      task({ key: 'codex-native-pin', phase: 'completed', unread: false, dynamicEligible: false, providerPin: true, providerPinOrder: 2, providerPinAuthority: 'app-server', lastQuestionAt: 50 }),
      task({ key: 'codex-native-pin-first', phase: 'running', providerPin: true, providerPinOrder: 0, providerPinAuthority: 'app-server', lastQuestionAt: 40 }),
      task({ key: 'codex-local-pin', kind: 'local-pin', phase: 'completed', unread: false, dynamicEligible: false, localPin: true, displayOrder: 5, lastQuestionAt: 30 }),
      task({ key: 'claude-star', provider: 'claude', kind: 'claude-session', phase: 'completed', unread: false, dynamicEligible: false, providerPin: true, providerPinOrder: 1, providerPinAuthority: 'claude-metadata', lastQuestionAt: 60 }),
      task({ key: 'codex-unpinned', phase: 'completed', unread: false, dynamicEligible: false, providerPin: false, providerPinAuthority: 'app-server', lastQuestionAt: 70 }),
      task({ key: 'codex-no-lane', phase: 'running', providerPin: null, lastQuestionAt: 80 })
    ], 1, { providers: { codex: true, claude: true, cursor: true } }))
    const latest = kernel.getLatest()
    const byKey = new Map(latest.tasks.map((value: any) => [value.key, value]))
    // Local pins keep EyPc order first; provider pins follow in the provider's order.
    expect(latest.views.groups.pinned).toEqual(['codex-local-pin', 'claude-star', 'codex-native-pin'])
    expect(byKey.get('codex-native-pin')).toMatchObject({ dynamicGroup: 'pinned', cycleTier: 'fallback', providerPin: true, providerPinOrder: 2, providerPinAuthority: 'app-server', localPin: false })
    // A running provider pin stays in 进行中; the pin is only a row marker.
    expect(byKey.get('codex-native-pin-first')).toMatchObject({ dynamicGroup: 'active', cycleTier: 'active', providerPin: true })
    expect(byKey.get('claude-star')).toMatchObject({ dynamicGroup: 'pinned', providerPinAuthority: 'claude-metadata' })
    // Unpinned and lane-less rows keep their state-earned groups.
    expect(byKey.get('codex-unpinned')).toMatchObject({ dynamicGroup: 'completed', providerPin: false })
    expect(byKey.get('codex-no-lane')).toMatchObject({ dynamicGroup: 'active', providerPin: null, providerPinAuthority: '' })
    // A running provider pin is still counted as active and reachable by the ring.
    expect(latest.views.counts.active).toBe(2)
    expect(latest.views.groups.active).toEqual(['codex-no-lane', 'codex-native-pin-first'])
    expect(latest.views.cycleKeys).toContain('codex-native-pin-first')
    // Parked provider pins share the completed-unread fallback with local pins.
    expect(latest.views.attentionKeys.completedUnread).toEqual(['codex-local-pin', 'claude-star', 'codex-native-pin'])
  })

  it('writes a provider pin through the adapter and commits only a verified result', async () => {
    const setPin = vi.fn(async (_target: Record<string, unknown>, request: Record<string, unknown>) => ({
      outcome: request.pinned ? 'completed' : 'failed',
      providerPin: request.pinned === true,
      method: 'thread/section/move',
      ...(request.pinned ? {} : { errorCode: 'section-mismatch', message: '回读不一致' })
    }))
    const diagnostics: Array<Record<string, any>> = []
    const kernel = createCompanionTaskKernel({
      coalesceMs: 0,
      adapters: { codex: { open: vi.fn(async () => nativeOpened()), setPin } },
      record: (entry: Record<string, any>) => diagnostics.push(entry),
      initialConfiguration: { enabled: true, providers: { codex: true, claude: false } }
    })
    kernel.attach({ enabled: true, providers: { codex: true, claude: false } })
    publishInitialHostSnapshot(kernel, [
      task({ key: 'codex-a', phase: 'completed', unread: false, providerPin: false, providerPinAuthority: 'app-server', capabilities: { open: true, archive: false, pause: false, resume: false, executePlan: false, pin: true } }),
      task({ key: 'codex-b', phase: 'completed', unread: false, providerPin: false, providerPinAuthority: 'app-server' })
    ])

    await expect(kernel.dispatch({ action: 'set-provider-pin', key: 'codex-a', pinned: true, source: 'task-pin' }))
      .resolves.toMatchObject({ outcome: 'updated', key: 'codex-a', providerPin: true, method: 'thread/section/move' })
    expect(setPin).toHaveBeenCalledTimes(1)
    expect(setPin.mock.calls[0][0]).toMatchObject({ key: 'codex-a', provider: 'codex' })
    expect(setPin.mock.calls[0][1]).toMatchObject({ pinned: true })
    let pinned = kernel.getLatest().tasks.find((value: any) => value.key === 'codex-a')
    expect(pinned).toMatchObject({ providerPin: true, localPin: false, dynamicGroup: 'pinned' })

    // Same value again is a no-op that never reaches the provider.
    await expect(kernel.dispatch({ action: 'set-provider-pin', key: 'codex-a', pinned: true, source: 'task-pin' }))
      .resolves.toMatchObject({ outcome: 'unchanged', providerPin: true })
    expect(setPin).toHaveBeenCalledTimes(1)

    // A failed write leaves the task exactly as it was.
    await expect(kernel.dispatch({ action: 'set-provider-pin', key: 'codex-a', pinned: false, source: 'task-pin' }))
      .resolves.toMatchObject({ outcome: 'failed', errorCode: 'section-mismatch' })
    pinned = kernel.getLatest().tasks.find((value: any) => value.key === 'codex-a')
    expect(pinned).toMatchObject({ providerPin: true, dynamicGroup: 'pinned' })

    // No capability, no write.
    await expect(kernel.dispatch({ action: 'set-provider-pin', key: 'codex-b', pinned: true, source: 'task-pin' }))
      .resolves.toMatchObject({ outcome: 'failed', errorCode: 'unsupported' })
    expect(setPin).toHaveBeenCalledTimes(2)
    expect(diagnostics.filter((entry) => entry.event === 'set-provider-pin').map((entry) => entry.outcome)).toEqual(['pinned', 'failed'])
  })

  it('does not write Claude or Cursor pins: the manifest declares them inbound-only', async () => {
    const kernel = createCompanionTaskKernel({
      coalesceMs: 0,
      adapters: {
        claude: { open: vi.fn(async () => nativeOpened()) },
        cursor: { open: vi.fn(async () => nativeOpened()) }
      },
      initialConfiguration: { enabled: true, providers: { codex: false, claude: true, cursor: true } }
    })
    const receipt = kernel.attach({ enabled: true, providers: { codex: false, claude: true, cursor: true } })
    kernel.syncPackage({ lease: receipt.lease, draft: draft([
      task({
        key: 'claude:local_7badfe6b-950e-488b-a70c-cc6756e96763',
        provider: 'claude',
        kind: 'claude-session',
        actionAlias: 'local_7badfe6b-950e-488b-a70c-cc6756e96763',
        phase: 'completed',
        unread: false,
        providerPin: false,
        providerPinAuthority: 'claude-metadata',
        capabilities: { open: true, archive: false, pause: false, resume: false, executePlan: false, pin: false }
      }),
      task({
        key: 'cursor:86e0370a-21b3-434d-a1a3-0ce83edc5ddd',
        provider: 'cursor',
        kind: 'cursor-session',
        actionAlias: '86e0370a-21b3-434d-a1a3-0ce83edc5ddd',
        phase: 'completed',
        unread: false,
        providerPin: false,
        providerPinAuthority: 'cursor-workspace',
        capabilities: { open: true, archive: false, pause: false, resume: false, executePlan: false, pin: false }
      })
    ], 1, {
      providers: { codex: false, claude: true, cursor: true },
      sourceGenerations: { codex: 0, claude: 1, cursor: 1 }
    }) })

    await expect(kernel.dispatch({
      action: 'set-provider-pin',
      key: 'claude:local_7badfe6b-950e-488b-a70c-cc6756e96763',
      pinned: true,
      source: 'task-pin'
    })).resolves.toMatchObject({ outcome: 'failed', errorCode: 'unsupported' })
    await expect(kernel.dispatch({
      action: 'set-provider-pin',
      key: 'cursor:86e0370a-21b3-434d-a1a3-0ce83edc5ddd',
      pinned: true,
      source: 'task-pin'
    })).resolves.toMatchObject({ outcome: 'failed', errorCode: 'unsupported' })
  })

  it('binds the pin lane to the manifest: inbound-only providers may not mount a setPin adapter', () => {
    expect(providerPinPolicy('codex')).toMatchObject({ inbound: true, outbound: true, appLabel: 'Codex', pinNoun: '置顶' })
    expect(providerPinPolicy('claude')).toMatchObject({ inbound: true, outbound: false, appLabel: 'Claude App', pinNoun: '星标' })
    expect(providerPinPolicy('cursor')).toMatchObject({ inbound: true, outbound: false, appLabel: 'Cursor', pinNoun: '置顶' })
    expect(() => createCompanionHostRegistry({ claude: { open: vi.fn(), setPin: vi.fn() } }))
      .toThrow('companion-provider-pin-adapter-forbidden:claude')
    expect(() => createCompanionHostRegistry({ cursor: { setPin: vi.fn() } }))
      .toThrow('companion-provider-pin-adapter-forbidden:cursor')
    const codexOnly = createCompanionHostRegistry({ codex: { open: vi.fn(), setPin: vi.fn() } })
    expect(typeof codexOnly.adapters.codex.setPin).toBe('function')
    expect(providerPinPolicy('orca')).toMatchObject({ inbound: true, outbound: true, appLabel: 'Orca', pinNoun: '置顶' })
    expect(typeof createCompanionHostRegistry({ orca: { setPin: vi.fn() } }).adapters.orca.setPin).toBe('function')
    expect(codexOnly.adapters.claude.setPin).toBeUndefined()
    // A manifest without a complete pin policy is rejected at load time.
    const broken = JSON.parse(JSON.stringify(providerManifest))
    delete broken.providers.claude.pin.appLabel
    expect(() => loadProviderRegistry(broken)).toThrow('companion-provider-invalid:1')
    const missing = JSON.parse(JSON.stringify(providerManifest))
    delete missing.providers.cursor.pin
    expect(() => loadProviderRegistry(missing)).toThrow('companion-provider-invalid:2')
  })

  it('rejects a stale, unleased or Plan-owned visibility mutation', () => {
    const kernel = createCompanionTaskKernel({
      initialConfiguration: { enabled: true, providers: { codex: true, claude: false } }
    })
    const receipt = kernel.attach({ enabled: true, providers: { codex: true, claude: false } })
    kernel.publishEvidence(draft([
      task({ phase: 'stopped', revisionAt: 100 }),
      task({
        key: 'codex-plan',
        actionAlias: 'ct_codex_plan_1234567890',
        phase: 'stopped',
        planReady: true,
        planLifecycleRevision: 100,
        revisionAt: 100
      })
    ], 1, { providers: { codex: true, claude: false } }))

    expect(kernel.setVisibility({ lease: receipt.lease, key: 'codex-a', revisionAt: 99, hidden: true })).toBeNull()
    expect(kernel.setVisibility({ lease: receipt.lease + 1, key: 'codex-a', revisionAt: 100, hidden: true })).toBeNull()
    expect(kernel.setVisibility({ lease: receipt.lease, key: 'codex-missing', revisionAt: 100, hidden: true })).toBeNull()
    expect(kernel.setVisibility({ lease: receipt.lease, key: 'codex-plan', revisionAt: 100, hidden: true })).toBeNull()
    expect(kernel.getLatest().tasks.every((value: { hidden: boolean }) => !value.hidden)).toBe(true)
  })

  it('does not renew ordinary dynamic visibility from metadata or observation revisions', () => {
    const kernel = createCompanionTaskKernel({
      now: () => 10_000_000,
      initialConfiguration: {
        enabled: true,
        providers: { codex: true, claude: false },
        dynamicTaskWindowHours: 1
      }
    })
    const receipt = kernel.attach({
      enabled: true,
      providers: { codex: true, claude: false },
      dynamicTaskWindowHours: 1
    })
    const next = kernel.syncPackage({
      lease: receipt.lease,
      draft: draft([task({
        lastQuestionAt: 1_000,
        turnStartedAt: 1_000,
        statusEnteredAt: 1_000,
        createdAt: 500,
        revisionAt: 10_000,
        metadataRevision: 10_000,
        visibilityRevision: 10_000
      })], 1, { providers: { codex: true, claude: false } })
    })
    expect(next.tasks[0]).toMatchObject({ phase: 'running', dynamicEligible: false, dynamicGroup: 'none', cycleTier: 'none' })
  })

  it('migrates a legacy hidden Plan transactionally and rolls back pause when hidden-state cleanup fails', () => {
    const persisted: boolean[] = []
    const kernel = createCompanionTaskKernel({
      persistPlanPause: (value: Record<string, unknown>) => { persisted.push(value.paused === true); return true },
      migrateHiddenPlan: () => false,
      initialConfiguration: { enabled: true, providers: { codex: true, claude: false } }
    })
    const receipt = kernel.attach({ enabled: true, providers: { codex: true, claude: false } })
    const current = kernel.syncPackage({
      lease: receipt.lease,
      draft: draft([task({
        hidden: true,
        phase: 'stopped',
        planReady: true,
        planLifecycleRevision: 200
      })], 1, { providers: { codex: true, claude: false } })
    })
    expect(current.tasks[0]).toMatchObject({ hidden: true, paused: false })
    expect(persisted).toEqual([true, false])
  })

  it('uses one next-boundary timer and publishes only when dynamic visibility actually changes', () => {
    vi.useFakeTimers()
    let now = 1_000
    const kernel = createCompanionTaskKernel({
      now: () => now,
      initialConfiguration: { enabled: true, providers: { codex: true, claude: false }, dynamicTaskWindowHours: 1 }
    })
    kernel.attach({ enabled: true, providers: { codex: true, claude: false }, dynamicTaskWindowHours: 1 })
    const revisions: number[] = []
    kernel.subscribe(0, (value: any) => { if (value.complete) revisions.push(value.packageRevision) })
    publishInitialHostSnapshot(kernel, [task()])
    expect(kernel.getLatest().views.groups.active).toEqual(['codex-a'])
    expect(kernel.diagnostics().nextVisibilityTransitionAt).toBe(3_600_100)

    now = 3_600_101
    vi.advanceTimersByTime(3_599_101)
    expect(kernel.getLatest().views.groups.active).toEqual([])
    expect(kernel.getLatest().tasks[0]).toMatchObject({ phase: 'running', dynamicEligible: false, cycleTier: 'none' })
    expect(kernel.getLatest().views.cycleKeys).toEqual([])
    expect(revisions).toHaveLength(2)
    expect(kernel.diagnostics().nextVisibilityTransitionAt).toBe(0)
  })

  it('keeps all visible input and unread attention outside the ordinary activity window', () => {
    const kernel = createCompanionTaskKernel({
      now: () => 1_000_000_000,
      initialConfiguration: { enabled: true, providers: { codex: true, claude: false } }
    })
    const receipt = kernel.attach({ enabled: true, providers: { codex: true, claude: false } })
    const current = kernel.syncPackage({
      lease: receipt.lease,
      draft: draft([
        task({ key: 'old-input', phase: 'waiting-input', dynamicEligible: false, lastQuestionAt: 10 }),
        task({ key: 'old-unread', phase: 'completed', unread: true, dynamicEligible: false, lastQuestionAt: 9 }),
        task({ key: 'old-running', phase: 'running', dynamicEligible: false, lastQuestionAt: 8 })
      ], 1, { providers: { codex: true, claude: false } })
    })

    expect(current.views.groups.input).toEqual(['old-input'])
    expect(current.views.groups.unread).toEqual(['old-unread'])
    expect(current.views.groups.active).toEqual([])
    expect(current.views.counts).toEqual({ input: 1, active: 0, unread: 1 })
    expect(current.views.attentionKeys).toMatchObject({ input: ['old-input'], completedUnread: ['old-unread'] })
    // RAW222: badges stay independent; only the highest nonempty tier cycles.
    expect(current.views.cycleKeys).toEqual(['old-input'])
  })

  it('keeps a pinned finished task in the dynamic list after the activity window retires it', () => {
    const kernel = createCompanionTaskKernel({
      now: () => 1_000_000_000,
      initialConfiguration: { enabled: true, providers: { codex: true, claude: false } }
    })
    const receipt = kernel.attach({ enabled: true, providers: { codex: true, claude: false } })
    const current = kernel.syncPackage({
      lease: receipt.lease,
      draft: draft([
        task({ key: 'codex-pin-old', phase: 'completed', unread: false, localPin: true, dynamicEligible: false, lastQuestionAt: 9 }),
        task({ key: 'codex-plain-old', phase: 'completed', unread: false, dynamicEligible: false, lastQuestionAt: 8 })
      ], 1, { providers: { codex: true, claude: false } })
    })

    // Both are past the window. Only the pinned one survives in the list, which
    // is the entire point of pinning a finished task.
    expect(current.views.groups.pinned).toEqual(['codex-pin-old'])
    expect(current.views.groups.completed).toEqual([])
    // The pinned group is a placement, not a badge: counts stay untouched.
    expect(current.views.counts).toEqual({ input: 0, active: 0, unread: 0 })
  })

  it('exempts a pin from the activity window in every phase, not only the finished one', () => {
    const kernel = createCompanionTaskKernel({
      now: () => 1_000_000_000,
      initialConfiguration: { enabled: true, providers: { codex: true, claude: false } }
    })
    const receipt = kernel.attach({ enabled: true, providers: { codex: true, claude: false } })
    const current = kernel.syncPackage({
      lease: receipt.lease,
      draft: draft([
        task({ key: 'codex-pin-running', phase: 'running', localPin: true, dynamicEligible: false, lastQuestionAt: 9 }),
        task({ key: 'codex-pin-stopped', phase: 'stopped', localPin: true, dynamicEligible: false, lastQuestionAt: 8 }),
        task({ key: 'codex-plain-running', phase: 'running', dynamicEligible: false, lastQuestionAt: 7 })
      ], 1, { providers: { codex: true, claude: false } })
    })

    // A pin in ANY phase is exempt from the activity window. Live and continue
    // pins stay in their status groups; the pin is only a row marker.
    expect(current.views.groups.pinned).toEqual([])
    expect(current.views.groups.active).toEqual(['codex-pin-running'])
    expect(current.views.groups.stopped).toEqual(['codex-pin-stopped'])
    // The window still retires unpinned work.
    expect(current.views.counts).toEqual({ input: 0, active: 1, unread: 0 })
  })

  it('gives a pinned unknown-phase task a group so the ring cannot outrun the list', () => {
    const kernel = createCompanionTaskKernel({
      now: () => 1_000_000_000,
      initialConfiguration: { enabled: true, providers: { codex: true, claude: false } }
    })
    const receipt = kernel.attach({ enabled: true, providers: { codex: true, claude: false } })
    const current = kernel.syncPackage({
      lease: receipt.lease,
      draft: draft([
        task({ key: 'claude-pin-unknown', provider: 'claude', kind: 'claude-session', phase: 'unknown', localPin: true, dynamicEligible: false, lastQuestionAt: 9 }),
        task({ key: 'claude-plain-unknown', provider: 'claude', kind: 'claude-session', phase: 'unknown', dynamicEligible: false, lastQuestionAt: 8 })
      ], 1, { providers: { codex: false, claude: true } })
    })

    // The reported defect: the pin held a ring slot through the `fallback` tier
    // while `unknown` earned it no group at all, so 上一个/下一个 kept landing on
    // a task no tab could show. `unknown` has no status group to stay in, so the
    // pin's own group takes it — one task, one place.
    expect(current.views.groups.pinned).toEqual(['claude-pin-unknown'])
    expect(current.views.groups.stopped).toEqual([])
    // ...and the pin group is served by the 已完成未读 entry, not the ordinary
    // ring. Sitting in 置顶 while every shortcut skipped it was the second half
    // of the same defect; being in both rings would be a third.
    expect(current.views.attentionKeys.completedUnread).toEqual(['claude-pin-unknown'])
    expect(current.views.cycleKeys).toEqual([])
    // An unpinned unknown task earns neither a group nor a ring slot.
    expect(current.views.groups.pinned).not.toContain('claude-plain-unknown')
    expect(current.views.cycleKeys).not.toContain('claude-plain-unknown')
    expect(current.views.attentionKeys.completedUnread).not.toContain('claude-plain-unknown')
  })

  it('keeps each pin in one display group and suppresses pin fallback while unread exists', () => {
    const kernel = createCompanionTaskKernel({
      now: () => 1_000_000_000,
      initialConfiguration: { enabled: true, providers: { codex: true, claude: false } }
    })
    const receipt = kernel.attach({ enabled: true, providers: { codex: true, claude: false } })
    const phases = ['running', 'stopped', 'completed', 'unknown', 'waiting-input', 'waiting-approval']
    const tasks = phases.flatMap((phase, index) => [false, true].map((unread) => task({
      key: `codex-${phase}-${unread ? 'unread' : 'read'}`,
      phase,
      unread,
      localPin: true,
      kind: 'local-pin',
      dynamicEligible: false,
      lastQuestionAt: 100 - index
    })))
    const current = kernel.syncPackage({
      lease: receipt.lease,
      draft: draft(tasks, 1, { providers: { codex: true, claude: false } })
    })

    const ring = new Set<string>(current.views.cycleKeys)
    const entry = new Set<string>(current.views.attentionKeys.completedUnread)
    // Every pin now displays in exactly one group: status groups win for live,
    // attention, unread and continue; completed-read / unknown stay parked.
    const parked = (current.tasks as Array<Record<string, any>>)
      .filter((value) => value.phase === 'completed' && !value.unread || value.phase === 'unknown')
      .map((value) => value.key)
      .sort()
    expect([...current.views.groups.pinned].sort()).toEqual(parked)
    for (const value of current.tasks as Array<Record<string, any>>) {
      const isParked = (value.phase === 'completed' && !value.unread) || value.phase === 'unknown'
      if (isParked) {
        // A parked pin (completed-read / unknown) stays out of the ordinary
        // ring, and a real unread backlog keeps it out of the dedicated entry.
        expect(entry.has(value.key)).toBe(false)
        expect(ring.has(value.key)).toBe(false)
      } else {
        // RAW222: the running tier suppresses all lower tiers, even if pinned.
        expect(ring.has(value.key)).toBe(value.phase === 'running')
      }
    }
    // Dedicated unread access remains available while the generic cycle serves
    // running tasks. Its parked-pin fallback still requires an empty backlog.
    expect([...entry].sort()).toEqual(
      (current.tasks as Array<Record<string, any>>)
        .filter((value) => value.phase === 'completed' && value.unread)
        .map((value) => value.key)
        .sort()
    )
  })

  it('derives every badge and entry from the display group rather than a restated phase test', () => {
    const kernel = createCompanionTaskKernel({
      now: () => 1_000_000_000,
      initialConfiguration: { enabled: true, providers: { codex: true, claude: false } }
    })
    const receipt = kernel.attach({ enabled: true, providers: { codex: true, claude: false } })
    const phases = ['running', 'stopped', 'completed', 'unknown', 'waiting-input', 'waiting-approval']
    const tasks = phases.flatMap((phase, index) => [false, true].flatMap((localPin) => [false, true].flatMap((unread) => [false, true].map((open) => task({
      key: `codex-${phase}-${localPin ? 'pin' : 'plain'}-${unread ? 'unread' : 'read'}-${open ? 'open' : 'shut'}`,
      phase,
      localPin,
      unread,
      dynamicEligible: false,
      lastQuestionAt: 100 - index,
      capabilities: { open, archive: false, pause: false, resume: false, executePlan: false }
    })))))
    const current = kernel.syncPackage({
      lease: receipt.lease,
      draft: draft(tasks, 1, { providers: { codex: true, claude: false } })
    })

    const rows = current.tasks as Array<Record<string, any>>
    // Badges and entries read state-earned reachability. Status groups now
    // hold pinned live/unread rows; that must not shrink badge or entry sets.
    const stateInput = rows
      .filter((value) => ['waiting-input', 'waiting-approval'].includes(value.phase) && value.capabilities.open)
      .map((value) => value.key)
    const stateUnread = rows
      .filter((value) => value.phase === 'completed' && value.unread && value.capabilities.open)
      .map((value) => value.key)
    const stateActive = rows
      .filter((value) => value.phase === 'running' && value.localPin && value.capabilities.open)
      .map((value) => value.key)
    expect(current.views.counts.input).toBe(stateInput.length)
    expect(current.views.counts.unread).toBe(stateUnread.length)
    expect(current.views.counts.active).toBe(stateActive.length)
    expect([...current.views.attentionKeys.input].sort()).toEqual(stateInput.sort())
    expect([...current.views.attentionKeys.completedUnread].sort()).toEqual(stateUnread.sort())
    // A guard on the fixture itself: an all-open or all-empty matrix would let
    // every assertion above hold vacuously.
    expect(current.views.groups.pinned.length).toBeGreaterThan(0)
    expect(stateUnread.length).toBeGreaterThan(0)
  })

  it('never puts a task in the ring that no dynamic group shows', () => {
    const kernel = createCompanionTaskKernel({
      now: () => 1_000_000_000,
      initialConfiguration: { enabled: true, providers: { codex: true, claude: false } }
    })
    const receipt = kernel.attach({ enabled: true, providers: { codex: true, claude: false } })
    const phases = ['running', 'stopped', 'completed', 'unknown', 'waiting-input']
    const tasks = phases.flatMap((phase, index) => [false, true].flatMap((localPin) => [false, true].map((unread) => task({
      key: `codex-${phase}-${localPin ? 'pin' : 'plain'}-${unread ? 'unread' : 'read'}`,
      phase,
      localPin,
      unread,
      dynamicEligible: false,
      lastQuestionAt: 100 - index
    }))))
    const current = kernel.syncPackage({
      lease: receipt.lease,
      draft: draft(tasks, 1, { providers: { codex: true, claude: false } })
    })

    const placements = Object.values(current.views.groups as Record<string, string[]>).flat()
    const grouped = new Set(placements)
    // A badge promises reachability (RAW-182); a ring slot promises visibility.
    // Every cycle key must therefore be somewhere the user can actually look.
    expect(current.views.cycleKeys.filter((key: string) => !grouped.has(key))).toEqual([])
    // ...and in exactly one place: a task listed twice reads as a duplicate row.
    expect(placements.length).toBe(grouped.size)
  })

  it('keeps the complete admitted inventory without a product task-count cap', () => {
    const kernel = createCompanionTaskKernel({
      initialConfiguration: { enabled: true, providers: { codex: true, claude: false } }
    })
    const receipt = kernel.attach({ enabled: true, providers: { codex: true, claude: false } })
    const tasks = Array.from({ length: 2_005 }, (_, index) => task({
      key: `codex-${index}`,
      actionAlias: `ct_codex_${String(index).padStart(10, '0')}`,
      revisionAt: 1_000 + index,
      membershipRevision: 1_000 + index,
      phaseRevision: 1_000 + index,
      unreadRevision: 1_000 + index,
      visibilityRevision: 1_000 + index,
      displayOrder: index,
      cycleOrder: index,
      attentionOrder: index
    }))
    kernel.syncPackage({
      lease: receipt.lease,
      draft: draft(tasks, 1, { providers: { codex: true, claude: false } })
    })
    expect(kernel.getPackage().tasks).toHaveLength(2_005)
    expect(kernel.diagnostics()).toMatchObject({
      taskCount: 2_005,
      navigation: { targetCount: 2_005 },
      actions: { targetCount: 2_005 }
    })
    kernel.close()
  })

  it('keeps an explicit completed-unread false out of the unread group', () => {
    const kernel = createCompanionTaskKernel({
      initialConfiguration: { enabled: true, providers: { codex: true, claude: false } }
    })
    const receipt = kernel.attach({ enabled: true, providers: { codex: true, claude: false } })
    const current = kernel.syncPackage({ lease: receipt.lease, draft: draft([task({
      phase: 'completed', unread: true, unreadKnown: true, completedUnread: false
    })], 1, { providers: { codex: true, claude: false } }) })
    expect(current.tasks[0]).toMatchObject({
      phase: 'completed', dynamicGroup: 'completed', unread: true, completedUnread: false, cycleTier: 'none'
    })
    expect(current.views.groups.unread).toEqual([])
    expect(current.views.counts.unread).toBe(0)
    kernel.close()
  })

  it('keeps all 240 paged tasks in package, unread tab, badge, attention shortcut and archive targets', () => {
    const kernel = createCompanionTaskKernel({
      initialConfiguration: { enabled: true, providers: { codex: true, claude: false } }
    })
    const receipt = kernel.attach({ enabled: true, providers: { codex: true, claude: false } })
    const tasks = Array.from({ length: 240 }, (_, index) => task({
      key: `codex-page-${index + 1}`,
      actionAlias: `ct_codex_page_${String(index + 1).padStart(10, '0')}`,
      phase: 'completed',
      cycleTier: 'none',
      dynamicGroup: 'unread',
      revisionAt: 1_000 + index,
      membershipRevision: 1_000 + index,
      phaseRevision: 1_000 + index,
      unreadRevision: 1_000 + index,
      visibilityRevision: 1_000 + index,
      displayOrder: index,
      cycleOrder: index,
      attentionOrder: index,
      unread: true,
      unreadKnown: true,
      capabilities: { open: true, archive: true },
      archiveRequest: {
        evidence: 'completed',
        expectedRevisionAt: 1_000 + index,
        expectedUpdatedAt: 1_000 + index,
        expectedCompletionAt: 1_000 + index,
        expectedLastTurnStartedAt: 900 + index,
        expectedSourceFingerprint: 'a'.repeat(64)
      }
    }))
    const current = kernel.syncPackage({
      lease: receipt.lease,
      draft: draft(tasks, 1, { providers: { codex: true, claude: false } })
    })

    for (const index of [40, 100, 200]) {
      const key = `codex-page-${index + 1}`
      expect(current.tasks.some((value: any) => value.key === key)).toBe(true)
      expect(current.views.groups.unread).toContain(key)
      expect(current.views.attentionKeys.completedUnread).toContain(key)
      expect(current.views.attentionKeys.archive).toContain(key)
    }
    expect(current.views.counts.unread).toBe(240)
    expect(kernel.diagnostics()).toMatchObject({ taskCount: 240, actions: { targetCount: 240 } })
    kernel.close()
  })

  it('routes card click and keyboard cycle through the same complete target', async () => {
    const opened: Array<Record<string, unknown>> = []
    const kernel = createCompanionTaskKernel({
      coalesceMs: 0,
      adapters: {
        codex: {
          open: vi.fn(async (target: Record<string, unknown>) => {
            opened.push({ ...target })
            return nativeOpened()
          })
        }
      },
      initialConfiguration: { enabled: true, providers: { codex: true, claude: false } }
    })
    const receipt = kernel.attach({ enabled: true, providers: { codex: true, claude: false } })
    kernel.syncPackage({ lease: receipt.lease, draft: draft([task()], 1, { providers: { codex: true, claude: false } }) })
    await expect(kernel.dispatch({ action: 'open', key: 'codex-a', source: 'manual' })).resolves.toMatchObject({ outcome: 'opened' })
    await expect(kernel.dispatch({ action: 'cycle', direction: 1 })).resolves.toMatchObject({ outcome: 'opened' })

    expect(opened).toHaveLength(2)
    expect(opened[0]).toMatchObject({ key: 'codex-a', provider: 'codex', revisionAt: 100, phase: 'running', canArchive: false })
    expect(opened[1]).toEqual(opened[0])
    expect(kernel.diagnostics().navigation.lastOutcome).toBe('opened')
  })

  it.each([1, -1])('coalesces fixed previous/next entries while a running-task open is pending (direction %s)', async (direction) => {
    const providers = { codex: true, claude: true, cursor: true, orca: true }
    const keys = ['codex-a', 'claude:b', 'cursor:c', 'orca:d']
    const kinds = ['codex-thread', 'claude-session', 'cursor-session', 'orca-session']
    const opened: string[] = []
    let release!: () => void
    const held = new Promise<void>(resolve => { release = resolve })
    const open = async (target: { key: string }) => {
      opened.push(target.key)
      if (opened.length === 1) await held
      return { outcome: 'dispatched' }
    }
    const kernel = createCompanionTaskKernel({
      adapters: Object.fromEntries(Object.keys(providers).map(provider => [provider, { open }])),
      initialConfiguration: { enabled: true, providers }
    })
    const receipt = kernel.attach({ enabled: true, providers })
    kernel.syncPackage({ lease: receipt.lease, draft: draft(keys.map((key, index) => task({
      key, provider: Object.keys(providers)[index], kind: kinds[index], lastQuestionAt: 400 - index,
      actionAlias: `cycle-target-${index}`
    })), 1, { providers }) })
    expect(kernel.getLatest().views.cycleKeys).toEqual(keys)
    const code = direction === 1 ? 'eypc-codex-task-next' : 'eypc-codex-task-previous'
    try {
      expect(kernel.handleEnter({ code })).toBe(true)
      await vi.waitFor(() => expect(opened).toHaveLength(1))
      for (let i = 1; i < 50; i++) expect(kernel.handleEnter({ code })).toBe(true)
      for (let i = 0; i < 200; i++) await Promise.resolve()
      const acceptedBeforeRelease = kernel.diagnostics().navigation.acceptedCycleCount
      release()
      await vi.waitFor(() => {
        expect(kernel.diagnostics().navigation.acceptedCycleCount).toBe(50)
        expect(kernel.diagnostics().navigation.outstandingCycles).toBe(0)
      })
      expect(opened).toEqual(direction === 1 ? [keys[0], keys[1]] : [keys[3], keys[2]])
      expect(acceptedBeforeRelease).toBe(50)
      expect(kernel.diagnostics().navigation.maxConcurrent).toBe(1)
      expect(kernel.getLatest().tasks.every((value: any) => value.phase === 'running')).toBe(true)
    } finally { release(); kernel.close() }
  })

  it('keeps ordinary same-task opens serialized while cycle selection remains free to coalesce', async () => {
    let release!: () => void
    const held = new Promise<void>(resolve => { release = resolve })
    const opened = vi.fn(async () => {
      if (opened.mock.calls.length === 1) await held
      return { outcome: 'dispatched' }
    })
    const providers = { codex: true, claude: false }
    const kernel = createCompanionTaskKernel({ adapters: { codex: { open: opened } }, initialConfiguration: { enabled: true, providers } })
    const receipt = kernel.attach({ enabled: true, providers })
    kernel.syncPackage({ lease: receipt.lease, draft: draft([task()], 1, { providers }) })
    try {
      const first = kernel.dispatch({ action: 'open', key: 'codex-a', operationId: 'ordinary-open-first', source: 'card-click' })
      const second = kernel.dispatch({ action: 'open', key: 'codex-a', operationId: 'ordinary-open-second', source: 'card-click' })
      await vi.waitFor(() => expect(opened).toHaveBeenCalledTimes(1))
      release()
      expect((await Promise.all([first, second])).map(result => result.outcome)).toEqual(['dispatched', 'dispatched'])
      expect(opened).toHaveBeenCalledTimes(2)
      expect(kernel.diagnostics().navigation.maxConcurrent).toBe(1)
    } finally { release(); kernel.close() }
  })

  it.each([false, true])('preserves cycle operation deduplication and mixed directions after a pending open (failure %s)', async (failFirst) => {
    let release!: () => void
    const held = new Promise<void>(resolve => { release = resolve })
    const opened: string[] = []
    const providers = { codex: true, claude: false }
    const kernel = createCompanionTaskKernel({
      initialConfiguration: { enabled: true, providers },
      adapters: { codex: { open: async (target: { key: string }) => {
        opened.push(target.key)
        if (opened.length === 1) {
          await held
          if (failFirst) return { outcome: 'failed', errorCode: 'open-failed' }
        }
        return { outcome: 'dispatched' }
      } } }
    })
    const receipt = kernel.attach({ enabled: true, providers })
    const current = kernel.syncPackage({ lease: receipt.lease, draft: draft(['a', 'b', 'c'].map((key, index) => task({
      key, lastQuestionAt: 300 - index
    })), 1, { providers }) })
    const command = {
      revision: 'companion-task-command-v1', command: 'cycle', operationId: 'same-cycle-operation',
      selector: { direction: 1 }, source: 'global-shortcut',
      expectedRevision: { snapshot: current.packageRevision, topology: current.topologyRevision }
    }
    try {
      const first = kernel.dispatchCommand(command)
      expect(kernel.dispatchCommand(command)).toBe(first)
      await vi.waitFor(() => expect(opened).toEqual(['a']))
      for (const direction of [1, -1, -1]) {
        kernel.handleEnter({ code: direction === 1 ? 'eypc-codex-task-next' : 'eypc-codex-task-previous' })
      }
      for (let index = 0; index < 200; index++) await Promise.resolve()
      expect(kernel.diagnostics().navigation.acceptedCycleCount).toBe(4)
      release()
      await expect(first).resolves.toMatchObject({ outcome: failFirst ? 'failed' : 'dispatched' })
      await vi.waitFor(() => {
        expect(opened).toEqual(['a', 'c'])
        expect(kernel.diagnostics().navigation.outstandingCycles).toBe(0)
      })
      expect(kernel.getLatest().focusedKey).toBe('c')
      expect(kernel.diagnostics().navigation.maxConcurrent).toBe(1)
    } finally { release(); kernel.close() }
  })

  // RAW-182 + RAW-183/215: display groups cannot replace state-earned cycle eligibility.
  // Validate dispatch and focusedKey together; checking cycleKeys alone missed this regression.
  it.each([1, -1])('keeps running tasks reachable after opening a completed Orca row (direction %s)', async (direction) => {
    const providers = { codex: true, claude: true, cursor: false, orca: true }
    const opened: string[] = []
    const open = async (target: { key: string }) => {
      opened.push(target.key)
      return { outcome: 'dispatched' }
    }
    const kernel = createCompanionTaskKernel({
      adapters: { codex: { open }, claude: { open }, orca: { open } },
      initialConfiguration: { enabled: true, providers }
    })
    const receipt = kernel.attach({ enabled: true, providers })
    const completed = Array.from({ length: 22 }, (_, index) => task({
      key: `orca:completed-${index}`, provider: 'orca', kind: 'orca-session',
      actionAlias: `orca-completed-${index}`, phase: 'completed', unread: false,
      lastQuestionAt: 900 - index
    }))
    kernel.syncPackage({ lease: receipt.lease, draft: draft([
      task({ key: 'codex-active', lastQuestionAt: 500 }),
      task({ key: 'claude-active', provider: 'claude', kind: 'claude-session', actionAlias: 'local_aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', lastQuestionAt: 400 }),
      ...completed
    ], 1, { providers, sourceGenerations: { codex: 1, claude: 1, cursor: 0, orca: 1 } }) })
    expect(kernel.getLatest().views.groups.completed).toHaveLength(22)
    expect(kernel.getLatest().views.cycleKeys).toEqual(['codex-active', 'claude-active'])

    await kernel.dispatch({ action: 'open', key: completed[0].key, source: 'card-click' })
    expect(kernel.getLatest().focusedKey).toBe(completed[0].key)
    const expected = direction === 1 ? ['codex-active', 'claude-active'] : ['claude-active', 'codex-active']
    for (const key of [...expected, ...expected]) {
      await expect(kernel.dispatch({ action: 'cycle', direction, source: 'global-shortcut' }))
        .resolves.toMatchObject({ outcome: 'dispatched', key })
      expect(kernel.getLatest().focusedKey).toBe(key)
    }
    expect(opened).toEqual([completed[0].key, ...expected, ...expected])
    kernel.close()
  })

  it('routes a first-class Cursor root through the same snapshot and command gateway', async () => {
    const openedCursor: string[] = []
    const kernel = createCompanionTaskKernel({
      coalesceMs: 0,
      adapters: {
        codex: { open: vi.fn(async () => nativeOpened()) },
        cursor: {
          open: vi.fn(async (target: Record<string, unknown>) => {
            openedCursor.push(String(target.actionAlias))
            return { outcome: 'dispatched' }
          })
        }
      },
      initialConfiguration: { enabled: true, providers: { codex: true, claude: false, cursor: true } }
    })
    const receipt = kernel.attach({ enabled: true, providers: { codex: true, claude: false, cursor: true } })
    const cursorKey = 'cursor:aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee'
    kernel.syncPackage({
      lease: receipt.lease,
      draft: draft([task({
        phase: 'completed',
        dynamicGroup: 'completed',
        statusEnteredAt: 120,
        terminalAt: 120,
        lastQuestionAt: 0,
        unread: false
      }), task({
        key: cursorKey,
        provider: 'cursor',
        kind: 'cursor-session',
        actionAlias: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
        family: 'cursor:aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
        role: 'root',
        revisionAt: 900,
        phaseRevision: 900,
        membershipRevision: 900,
        statusEnteredAt: 900,
        lastQuestionAt: 900,
        createdAt: 800
      })], 1, { providers: { codex: true, claude: false, cursor: true }, sourceGenerations: { codex: 1, claude: 0, cursor: 1 } })
    })
    const snapshot = kernel.getLatest()
    expect(snapshot.tasks.map((row: Record<string, unknown>) => row.key)).toEqual([cursorKey, 'codex-a'])
    expect(snapshot.views.cycleKeys).toEqual([cursorKey])

    await expect(kernel.dispatchCommand({
      revision: 'companion-task-command-v1',
      operationId: 'cursor-cycle-1',
      command: 'cycle',
      selector: { direction: 1 },
      source: 'global-shortcut',
      expectedRevision: { snapshot: snapshot.packageRevision, topology: snapshot.topologyRevision }
    })).resolves.toMatchObject({
      outcome: 'dispatched',
      provider: 'cursor',
      key: cursorKey
    })
    expect(openedCursor).toEqual(['aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee'])
    expect(kernel.publishAuxiliaryCycleTasks).toBeUndefined()
  })

  it('admits a running Orca agent into the active group instead of dropping orca-session', () => {
    const now = 1_000
    const kernel = createCompanionTaskKernel({
      coalesceMs: 0,
      now: () => now,
      initialConfiguration: { enabled: true, providers: { codex: false, claude: false, cursor: false, orca: true } }
    })
    const receipt = kernel.attach({ enabled: true, providers: { codex: false, claude: false, cursor: false, orca: true } })
    const orcaKey = 'orca:2e625d72-50d4-473d-854d-e6faa62e4039:e971fc98-d84d-43c4-ae40-ef3877e16485'
    kernel.syncPackage({
      lease: receipt.lease,
      draft: draft([task({
        key: orcaKey,
        provider: 'orca',
        kind: 'orca-session',
        actionAlias: '2e625d72-50d4-473d-854d-e6faa62e4039:e971fc98-d84d-43c4-ae40-ef3877e16485',
        family: orcaKey,
        role: 'root',
        phase: 'running',
        revisionAt: now,
        phaseRevision: now,
        membershipRevision: now,
        statusEnteredAt: now,
        lastQuestionAt: now,
        createdAt: now - 10,
        dynamicEligible: true
      })], 1, {
        producer: 'host-preflight',
        providers: { codex: false, claude: false, cursor: false, orca: true },
        sourceGenerations: { codex: 0, claude: 0, cursor: 0, orca: now }
      })
    })
    const snapshot = kernel.getLatest()
    expect(snapshot.tasks.map((row: Record<string, unknown>) => row.key)).toEqual([orcaKey])
    expect(snapshot.tasks[0]).toMatchObject({ provider: 'orca', kind: 'orca-session', phase: 'running' })
    expect(snapshot.views.groups.active).toEqual([orcaKey])
    expect(snapshot.views.counts.active).toBe(1)
  })

  it('lets an Orca done observation close a live turn instead of sticking on 进行中', () => {
    const kernel = createCompanionTaskKernel({
      coalesceMs: 0,
      now: () => 1_000,
      initialConfiguration: { enabled: true, providers: { codex: false, claude: false, cursor: false, orca: true } }
    })
    const receipt = kernel.attach({ enabled: true, providers: { codex: false, claude: false, cursor: false, orca: true } })
    const orcaKey = 'orca:2e625d72-50d4-473d-854d-e6faa62e4039:e971fc98-d84d-43c4-ae40-ef3877e16485'
    const base = {
      key: orcaKey,
      provider: 'orca' as const,
      kind: 'orca-session',
      actionAlias: '2e625d72-50d4-473d-854d-e6faa62e4039:e971fc98-d84d-43c4-ae40-ef3877e16485',
      family: orcaKey,
      role: 'root' as const,
      dynamicEligible: true
    }
    kernel.syncPackage({
      lease: receipt.lease,
      draft: draft([task({
        ...base,
        phase: 'running',
        revisionAt: 80,
        phaseRevision: 80,
        membershipRevision: 80,
        statusEnteredAt: 80,
        lastQuestionAt: 80,
        createdAt: 10,
        turnStartedAt: 40
      })], 1, {
        producer: 'host-preflight',
        providers: { codex: false, claude: false, cursor: false, orca: true },
        sourceGenerations: { codex: 0, claude: 0, cursor: 0, orca: 80 }
      })
    })
    expect(kernel.getLatest().tasks[0].phase).toBe('running')
    kernel.syncPackage({
      lease: receipt.lease,
      draft: draft([task({
        ...base,
        phase: 'completed',
        unread: true,
        unreadKnown: true,
        revisionAt: 90,
        phaseRevision: 90,
        membershipRevision: 90,
        statusEnteredAt: 90,
        lastQuestionAt: 90,
        createdAt: 10,
        turnStartedAt: 90,
        terminalAt: 90
      })], 2, {
        producer: 'host-preflight',
        providers: { codex: false, claude: false, cursor: false, orca: true },
        sourceGenerations: { codex: 0, claude: 0, cursor: 0, orca: 90 }
      })
    })
    const snapshot = kernel.getLatest()
    expect(snapshot.tasks[0]).toMatchObject({ key: orcaKey, phase: 'completed', unread: true })
    expect(snapshot.views.groups.active).toEqual([])
    expect(snapshot.views.groups.unread).toEqual([orcaKey])
  })

  it.each([
    ['stopped', true, 'stopped'],
    ['completed', true, 'completed'],
    ['stopped', false, 'stopped'],
    ['running', true, 'running'],
    ['waiting-input', true, 'waiting-input'],
    ['waiting-approval', true, 'waiting-approval'],
    ['unknown', true, 'unknown']
  ])('keeps completed unread visible with a %s child (unread=%s)', (childPhase, unread, expectedPhase) => {
    const kernel = createCompanionTaskKernel({
      coalesceMs: 0,
      initialConfiguration: { enabled: true, providers: { codex: true, claude: false, cursor: false } }
    })
    const receipt = kernel.attach({ enabled: true, providers: { codex: true, claude: false, cursor: false } })
    const family = 'codex:completed-with-terminal-child'
    const current = kernel.syncPackage({
      lease: receipt.lease,
      draft: draft([
        task({ key: 'root', family, role: 'root', phase: 'completed', unreadKnown: true, unread }),
        task({ key: 'child', family, role: 'child', kind: 'topology-child', phase: childPhase,
          unreadKnown: true, unread: false, actionAlias: '' })
      ], 1, {
        providers: { codex: true, claude: false, cursor: false },
        relations: [{ childKey: 'child', parentKey: 'root', provider: 'codex', family,
          relation: 'subagent', authority: 'test-exact-identity', exact: true, generation: 1 }]
      })
    })
    expect(current.tasks[0]).toMatchObject({ phase: expectedPhase, unread,
      topology: { memberCount: 2 } })
    expect(current.views.groups.unread).toEqual(expectedPhase === 'completed' && unread ? ['root'] : [])
    expect(current.views.groups.stopped).toEqual(expectedPhase === 'stopped' ? ['root'] : [])
  })

  it('opens an unread completed root with a stopped child without clearing either evidence lane', async () => {
    const opened = vi.fn(async () => ({ outcome: 'dispatched', confirmsRead: false }))
    const kernel = createCompanionTaskKernel({ coalesceMs: 0, adapters: { codex: { open: opened } },
      initialConfiguration: { enabled: true, providers: { codex: true } } })
    const receipt = kernel.attach({ enabled: true, providers: { codex: true } })
    const family = 'codex:unread-terminal-family'
    const publish = (generation: number, unread: boolean, rootPhase = 'completed') => kernel.syncPackage({
      lease: receipt.lease,
      draft: draft([
        task({ key: 'root', family, role: 'root', phase: rootPhase, unread, unreadKnown: true,
          phaseRevision: generation * 100, unreadRevision: generation * 100, statusEnteredAt: 200 }),
        task({ key: 'child', family, role: 'child', kind: 'topology-child', phase: 'stopped',
          unread: false, unreadKnown: true, actionAlias: '', statusEnteredAt: 100 })
      ], generation, { providers: { codex: true }, relations: [{ childKey: 'child', parentKey: 'root',
        provider: 'codex', family, relation: 'subagent', authority: 'test-exact-identity', exact: true, generation }] })
    })
    publish(1, true)
    expect(kernel.getPackage().tasks[0]).toMatchObject({ phase: 'stopped', unread: true, statusEnteredAt: 100 })
    await expect(kernel.dispatch({ action: 'open-attention', kind: 'completed-unread' }))
      .resolves.toMatchObject({ outcome: 'dispatched', key: 'root' })
    expect(opened).toHaveBeenCalledTimes(1)
    expect(kernel.getPackage().views.attentionKeys.completedUnread).toEqual(['root'])
    publish(2, false)
    expect(kernel.getPackage().tasks[0]).toMatchObject({ phase: 'stopped', unread: false,
      topology: { memberCount: 2 } })
    expect(kernel.getPackage().views.groups.unread).toEqual([])
    expect(kernel.getPackage().views.attentionKeys.completedUnread).toEqual([])
    publish(3, true)
    expect(kernel.getPackage().views.attentionKeys.completedUnread).toEqual(['root'])
    publish(4, true, 'stopped')
    expect(kernel.getPackage().tasks[0]).toMatchObject({ phase: 'stopped', unread: true })
    expect(kernel.getPackage().views.groups.unread).toEqual([])
    expect(kernel.getPackage().views.attentionKeys.completedUnread).toEqual([])
  })

  it('publishes only the aggregate root and excludes topology children from badges and cycling', () => {
    const kernel = createCompanionTaskKernel({
      coalesceMs: 0,
      initialConfiguration: { enabled: true, providers: { codex: true, claude: false, cursor: false } }
    })
    const receipt = kernel.attach({ enabled: true, providers: { codex: true, claude: false, cursor: false } })
    const family = 'codex:family-a'
    const current = kernel.syncPackage({
      lease: receipt.lease,
      draft: draft([
        task({ key: 'root', family, role: 'root', phase: 'completed', unreadKnown: true, unread: false }),
        task({
          key: 'child',
          family,
          role: 'child',
          kind: 'topology-child',
          phase: 'waiting-input',
          actionAlias: '',
          unreadKnown: true,
          unread: true,
          capabilities: { open: false, archive: false, pause: false, resume: false, executePlan: false }
        })
      ], 1, {
        providers: { codex: true, claude: false, cursor: false },
        relations: [{
          childKey: 'child',
          parentKey: 'root',
          provider: 'codex',
          family,
          relation: 'subagent',
          authority: 'test-exact-identity',
          exact: true,
          generation: 1
        }]
      })
    })

    expect(current.tasks).toHaveLength(1)
    expect(current.tasks[0]).toMatchObject({
      key: 'root',
      phase: 'waiting-input',
      unread: true,
      topology: { mode: 'aggregate', memberCount: 2, liveCount: 1, attentionCount: 1 }
    })
    expect(current.views.counts).toMatchObject({ input: 1, active: 0, unread: 0 })
    // The child stays private; its exact current interaction is represented by
    // the aggregate root in the same input badge and ring, without an
    // intermediate completed-unread publication.
    expect(current.views.cycleKeys).toEqual(['root'])
    expect(JSON.stringify(current)).not.toContain('test-exact-identity')
  })

  it('deduplicates command operations, isolates adapter exceptions and rejects old command revisions', async () => {
    const opened = vi.fn(async () => { throw new Error('provider crash') })
    const kernel = createCompanionTaskKernel({
      coalesceMs: 0,
      adapters: { codex: { open: opened } },
      initialConfiguration: { enabled: true, providers: { codex: true, claude: false, cursor: false } }
    })
    kernel.attach({ enabled: true, providers: { codex: true, claude: false, cursor: false } })
    publishInitialHostSnapshot(kernel, [task()])
    const snapshot = kernel.getLatest()
    const command = {
      revision: 'companion-task-command-v1',
      operationId: 'dedupe_open_1',
      command: 'open',
      selector: { key: 'codex-a' },
      source: 'manual',
      expectedRevision: { snapshot: snapshot.packageRevision, topology: snapshot.topologyRevision }
    }
    const first = kernel.dispatchCommand(command)
    const duplicate = kernel.dispatchCommand(command)
    expect(duplicate).toBe(first)
    await expect(first).resolves.toMatchObject({ outcome: 'failed', errorCode: 'open-failed', key: 'codex-a' })
    expect(opened).toHaveBeenCalledTimes(1)
    expect(kernel.getLatest()).toMatchObject({
      complete: true,
      providerHealth: { codex: { status: 'degraded', errorCode: 'open-failed' } }
    })
    await expect(kernel.dispatchCommand({ ...command, revision: 'companion-task-command-v0', operationId: 'legacy_open_1' }))
      .resolves.toMatchObject({ outcome: 'unavailable', errorCode: 'reload-required' })
  })

  it('replays the latest full snapshot after a missed revision and records monotonic consumer ACKs', () => {
    const kernel = createCompanionTaskKernel({
      coalesceMs: 0,
      initialConfiguration: { enabled: true, providers: { codex: true, claude: false, cursor: false } }
    })
    const receipt = kernel.attach({ enabled: true, providers: { codex: true, claude: false, cursor: false } })
    const current = kernel.syncPackage({
      lease: receipt.lease,
      draft: draft([task()], 1, { providers: { codex: true, claude: false, cursor: false } })
    })
    const replayed: Array<Record<string, any>> = []
    const stop = kernel.subscribe(0, (value: Record<string, any>) => replayed.push(value))
    expect(replayed).toHaveLength(1)
    expect(replayed[0]).toBe(current)
    expect(kernel.acknowledge({ consumer: 'float', revision: current.packageRevision })).toBe(true)
    expect(kernel.acknowledge({ consumer: 'float', revision: current.packageRevision - 1 })).toBe(false)
    expect(kernel.diagnostics().consumerAcknowledgements).toEqual({ float: current.packageRevision })
    stop()
  })

  it('owns attention progress, preserves it across equivalent packages and advances only after a successful open', async () => {
    const opened: string[] = []
    let failFirst = true
    const kernel = createCompanionTaskKernel({
      adapters: {
        codex: {
          open: async (target: Record<string, unknown>) => {
            opened.push(String(target.key))
            if (target.key === 'codex-new' && failFirst) {
              failFirst = false
              return { outcome: 'failed', errorCode: 'test-failure' }
            }
            return nativeOpened()
          }
        }
      },
      initialConfiguration: { enabled: true, providers: { codex: true, claude: false } }
    })
    const receipt = kernel.attach({ enabled: true, providers: { codex: true, claude: false } })
    kernel.syncPackage({
      lease: receipt.lease,
      draft: draft([
        task({ key: 'codex-old', phase: 'waiting-input', lastQuestionAt: 100, statusEnteredAt: 100 }),
        task({ key: 'codex-new', phase: 'waiting-input', lastQuestionAt: 200, statusEnteredAt: 200 })
      ], 1, { providers: { codex: true, claude: false } })
    })

    await expect(kernel.dispatch({ action: 'open-attention', kind: 'input' })).resolves.toMatchObject({ outcome: 'failed' })
    await expect(kernel.dispatch({ action: 'open-attention', kind: 'input' })).resolves.toMatchObject({ outcome: 'opened', key: 'codex-new' })
    kernel.syncPackage({
      lease: receipt.lease,
      draft: draft([
        task({ key: 'codex-old', phase: 'waiting-input', lastQuestionAt: 100, statusEnteredAt: 100, metadataRevision: 500 }),
        task({ key: 'codex-new', phase: 'waiting-input', lastQuestionAt: 200, statusEnteredAt: 200, metadataRevision: 500 })
      ], 2, { providers: { codex: true, claude: false } })
    })
    await expect(kernel.dispatch({ action: 'open-attention', kind: 'input' })).resolves.toMatchObject({ outcome: 'opened', key: 'codex-old' })
    await expect(kernel.dispatch({ action: 'open-attention', kind: 'input' })).resolves.toMatchObject({ outcome: 'opened', key: 'codex-new' })

    expect(opened).toEqual(['codex-new', 'codex-new', 'codex-old', 'codex-new'])
  })

  it('keeps a parked pin visited once its lifecycle fields move underneath it', async () => {
    const opened: string[] = []
    const kernel = createCompanionTaskKernel({
      adapters: { codex: { open: async (target: Record<string, unknown>) => { opened.push(String(target.key)); return nativeOpened() } } },
      initialConfiguration: { enabled: true, providers: { codex: true, claude: false } }
    })
    const receipt = kernel.attach({ enabled: true, providers: { codex: true, claude: false } })
    const pin = (key: string, lastQuestionAt: number, statusEnteredAt: number) => task({
      key,
      actionAlias: `ct_${key.replace(/[^a-z0-9]/g, '')}_1234567890`,
      phase: 'completed',
      unread: false,
      localPin: true,
      kind: 'local-pin',
      dynamicEligible: false,
      lastQuestionAt,
      statusEnteredAt
    })
    const publish = (headStatusEnteredAt: number, generation: number) => kernel.syncPackage({
      lease: receipt.lease,
      draft: draft([pin('codex-a', 300, headStatusEnteredAt), pin('codex-b', 200, 100), pin('codex-c', 100, 100)],
        generation, { providers: { codex: true, claude: false } })
    })

    const first = publish(100, 1)
    expect(first.views.attentionKeys.completedUnread).toEqual(['codex-a', 'codex-b', 'codex-c'])

    await kernel.dispatch({ action: 'open-attention', kind: 'completed-unread' })
    // A parked pin is finished and already read, so nothing about it is a new
    // instance to revisit. Its lifecycle timestamps are recomputed as
    // max-over-members on an aggregate root, so they can move without the task
    // itself changing — visit progress must not be reset by that.
    publish(999, 2)
    await kernel.dispatch({ action: 'open-attention', kind: 'completed-unread' })
    await kernel.dispatch({ action: 'open-attention', kind: 'completed-unread' })

    expect(opened).toEqual(['codex-a', 'codex-b', 'codex-c'])
  })

  it('fixes the progress identity of an unknown pin too, not only a read completion', async () => {
    const opened: string[] = []
    const kernel = createCompanionTaskKernel({
      adapters: { codex: { open: async (target: Record<string, unknown>) => { opened.push(String(target.key)); return nativeOpened() } } },
      initialConfiguration: { enabled: true, providers: { codex: true, claude: false } }
    })
    const receipt = kernel.attach({ enabled: true, providers: { codex: true, claude: false } })
    const pin = (key: string, lastQuestionAt: number, statusEnteredAt: number) => task({
      key,
      actionAlias: `ct_${key.replace(/[^a-z0-9]/g, '')}_1234567890`,
      phase: 'unknown',
      localPin: true,
      kind: 'local-pin',
      dynamicEligible: false,
      lastQuestionAt,
      statusEnteredAt
    })
    const publish = (headStatusEnteredAt: number, generation: number) => kernel.syncPackage({
      lease: receipt.lease,
      draft: draft([pin('codex-a', 300, headStatusEnteredAt), pin('codex-b', 200, 100)],
        generation, { providers: { codex: true, claude: false } })
    })

    expect(publish(100, 1).views.attentionKeys.completedUnread).toEqual(['codex-a', 'codex-b'])
    await kernel.dispatch({ action: 'open-attention', kind: 'completed-unread' })
    // An `unknown` pin is parked for the same reason a read completion is: no
    // evidence, so no new instance to revisit. The identity test used to name
    // `completed && !unread` instead of the pin group, so once the queue grew to
    // serve `unknown` pins their visit was invalidated by max-over-members churn
    // and the walk jumped back to the head, never reaching the tail.
    publish(999, 2)
    await kernel.dispatch({ action: 'open-attention', kind: 'completed-unread' })

    expect(opened).toEqual(['codex-a', 'codex-b'])
  })

  it('keeps completed-read pins in explicit local order while unrelated metadata changes', async () => {
    const opened: string[] = []
    const kernel = createCompanionTaskKernel({
      adapters: { codex: { open: async (target: Record<string, unknown>) => { opened.push(String(target.key)); return nativeOpened() } } },
      initialConfiguration: { enabled: true, providers: { codex: true, claude: false } }
    })
    const receipt = kernel.attach({ enabled: true, providers: { codex: true, claude: false } })
    const pin = (key: string, lastQuestionAt: number, displayOrder: number) => task({
      key,
      actionAlias: `ct_${key.replace(/[^a-z0-9]/g, '')}_1234567890`,
      phase: 'completed',
      unread: false,
      localPin: true,
      kind: 'local-pin',
      dynamicEligible: false,
      lastQuestionAt,
      displayOrder,
      statusEnteredAt: 100
    })
    const publish = (values: Array<Record<string, unknown>>, generation: number) => kernel.syncPackage({
      lease: receipt.lease,
      draft: draft(values, generation, { providers: { codex: true, claude: false } })
    })

    const first = publish([
      pin('codex-a', 300, 0),
      pin('codex-b', 200, 1),
      pin('codex-c', 100, 2)
    ], 1)
    expect(first.views.groups.pinned).toEqual(['codex-a', 'codex-b', 'codex-c'])
    expect(first.views.attentionKeys.completedUnread).toEqual(['codex-a', 'codex-b', 'codex-c'])
    await kernel.dispatch({ action: 'open-attention', kind: 'completed-unread' })

    const metadataRefresh = publish([
      pin('codex-a', 300, 0),
      pin('codex-b', 200, 1),
      pin('codex-c', 400, 2)
    ], 2)
    expect(metadataRefresh.views.groups.pinned).toEqual(['codex-a', 'codex-b', 'codex-c'])
    expect(metadataRefresh.views.attentionKeys.completedUnread).toEqual(['codex-a', 'codex-b', 'codex-c'])
    await kernel.dispatch({ action: 'open-attention', kind: 'completed-unread' })
    await kernel.dispatch({ action: 'open-attention', kind: 'completed-unread' })
    await kernel.dispatch({ action: 'open-attention', kind: 'completed-unread' })

    expect(opened).toEqual(['codex-a', 'codex-b', 'codex-c', 'codex-a'])

    const explicitReorder = publish([
      pin('codex-a', 300, 1),
      pin('codex-b', 200, 2),
      pin('codex-c', 400, 0)
    ], 3)
    expect(explicitReorder.views.groups.pinned).toEqual(['codex-c', 'codex-a', 'codex-b'])
    expect(explicitReorder.views.attentionKeys.completedUnread).toEqual(['codex-c', 'codex-a', 'codex-b'])
  })

  it('holds input attention order across metadata-only re-sorts too', async () => {
    const opened: string[] = []
    const kernel = createCompanionTaskKernel({
      adapters: { codex: { open: async (target: Record<string, unknown>) => { opened.push(String(target.key)); return nativeOpened() } } },
      initialConfiguration: { enabled: true, providers: { codex: true, claude: false } }
    })
    const receipt = kernel.attach({ enabled: true, providers: { codex: true, claude: false } })
    const waiting = (key: string, lastQuestionAt: number) => task({
      key,
      actionAlias: `ct_${key.replace(/[^a-z0-9]/g, '')}_1234567890`,
      phase: 'waiting-input',
      lastQuestionAt,
      statusEnteredAt: 100
    })
    const publish = (values: Array<Record<string, unknown>>, generation: number) => kernel.syncPackage({
      lease: receipt.lease,
      draft: draft(values, generation, { providers: { codex: true, claude: false } })
    })

    expect(publish([waiting('codex-a', 300), waiting('codex-b', 200), waiting('codex-c', 100)], 1)
      .views.attentionKeys.input).toEqual(['codex-a', 'codex-b', 'codex-c'])
    await kernel.dispatch({ action: 'open-attention', kind: 'input' })
    expect(publish([waiting('codex-a', 300), waiting('codex-b', 200), waiting('codex-c', 400)], 2)
      .views.attentionKeys.input).toEqual(['codex-c', 'codex-a', 'codex-b'])
    await kernel.dispatch({ action: 'open-attention', kind: 'input' })
    await kernel.dispatch({ action: 'open-attention', kind: 'input' })
    await kernel.dispatch({ action: 'open-attention', kind: 'input' })

    expect(opened).toEqual(['codex-a', 'codex-b', 'codex-c', 'codex-c'])
  })

  it('restarts the input round for a new instance without consuming it with an older open receipt', async () => {
    const opened: string[] = []
    let releaseFirst!: () => void
    let signalFirstStarted!: () => void
    const firstGate = new Promise<void>((resolve) => { releaseFirst = resolve })
    const firstStarted = new Promise<void>((resolve) => { signalFirstStarted = resolve })
    const kernel = createCompanionTaskKernel({
      adapters: {
        codex: {
          open: async (target: Record<string, unknown>) => {
            opened.push(String(target.key))
            if (opened.length === 1) {
              signalFirstStarted()
              await firstGate
            }
            return nativeOpened()
          }
        }
      },
      initialConfiguration: { enabled: true, providers: { codex: true, claude: false } }
    })
    const receipt = kernel.attach({ enabled: true, providers: { codex: true, claude: false } })
    const waiting = (key: string, lastQuestionAt: number, statusEnteredAt: number) => task({
      key,
      actionAlias: `ct_${key.replace(/[^a-z0-9]/g, '')}_1234567890`,
      phase: 'waiting-input',
      lastQuestionAt,
      statusEnteredAt
    })
    const publish = (values: Array<Record<string, unknown>>, generation: number) => kernel.syncPackage({
      lease: receipt.lease,
      draft: draft(values, generation, { providers: { codex: true, claude: false } })
    })

    publish([
      waiting('codex-a', 300, 300),
      waiting('codex-b', 200, 200),
      waiting('codex-c', 100, 100)
    ], 1)
    const first = kernel.dispatch({ action: 'open-attention', kind: 'input' })
    await firstStarted
    const second = kernel.dispatch({ action: 'open-attention', kind: 'input' })
    const third = kernel.dispatch({ action: 'open-attention', kind: 'input' })

    expect(publish([
      waiting('codex-new', 600, 600),
      waiting('codex-c', 500, 100),
      waiting('codex-a', 300, 300),
      waiting('codex-b', 200, 200)
    ], 2).views.attentionKeys.input).toEqual(['codex-new', 'codex-c', 'codex-a', 'codex-b'])
    releaseFirst()
    await first
    await expect(second).resolves.toMatchObject({ errorCode: 'stale-target' })
    await expect(third).resolves.toMatchObject({ errorCode: 'stale-target' })
    await kernel.dispatch({ action: 'open-attention', kind: 'input' })
    await kernel.dispatch({ action: 'open-attention', kind: 'input' })
    await kernel.dispatch({ action: 'open-attention', kind: 'input' })

    expect(opened).toEqual(['codex-a', 'codex-new', 'codex-c', 'codex-a'])
  })

  it('jumps from a partial cache and preserves the cursor when another source completes', async () => {
    const opened: string[] = []
    const refreshProviders = vi.fn(async () => undefined)
    const configuration = { enabled: true, providers: { codex: true, claude: true } }
    const open = async (target: { key: string }) => {
      opened.push(target.key)
      return { outcome: 'dispatched' }
    }
    const kernel = createCompanionTaskKernel({ initialConfiguration: configuration, refreshProviders,
      adapters: { codex: { open }, claude: { open } } })
    const lease = kernel.attach(configuration).lease
    const running = (key: string, lastQuestionAt: number, provider = 'codex') =>
      task({ key, provider, phase: 'running', lastQuestionAt, actionAlias: key })
    const publish = (provider: string, revision: number, rows: unknown[], epoch = kernel.providerEpoch(provider)) => {
      const value = draft(rows, revision, { producer: 'host-preflight', complete: false })
      for (const source of ['codex', 'claude']) {
        if (source === provider) continue
        for (const channel of Object.values(value.evidenceBatches[source].channels)) {
          Object.assign(channel, { mode: 'delta', complete: false })
        }
        value.evidenceBatches[source].relationMode = 'delta'
        value.evidenceBatches[source].relationsComplete = false
      }
      return kernel.publishEvidence(value, { provider, epoch })
    }
    const next = () => kernel.dispatch({ action: 'cycle', source: 'global-shortcut' })
    const coldPress = next()
    expect(publish('codex', 1, [running('codex-a', 300), running('codex-b', 100)])).toMatchObject({
      complete: false, views: { cycleKeys: ['codex-a', 'codex-b'] }
    })
    await expect(coldPress).resolves.toMatchObject({ errorCode: 'inventory-not-ready' })
    expect(opened).toEqual([])
    await expect(next()).resolves.toMatchObject({ key: 'codex-a' })
    await expect(kernel.dispatch({ action: 'open', key: 'codex-missing', source: 'manual-quick-jump' }))
      .resolves.toMatchObject({ errorCode: 'stale-target' })
    const oldEpoch = kernel.providerEpoch('claude')
    expect(publish('claude', 2, [running('claude:middle', 200, 'claude')])).toMatchObject({
      complete: true, views: { cycleKeys: ['codex-a', 'claude:middle', 'codex-b'] }
    })
    await expect(next()).resolves.toMatchObject({ key: 'claude:middle' })
    expect(refreshProviders).toHaveBeenCalledTimes(1)
    kernel.configure({ enabled: true, lease, providers: { codex: true, claude: false } })
    expect(kernel.getLatest().views.cycleKeys).toEqual(['codex-a', 'codex-b'])
    expect(publish('claude', 3, [running('claude:late', 500, 'claude')], oldEpoch)).toBeNull()
    expect(opened).toEqual(['codex-a', 'claude:middle'])
    kernel.close()
  })

  it.each([true, false])('publishes a usable first source independently of offline Orca (Orca first=%s)', orcaFirst => {
    const providers = { codex: true, claude: false, cursor: false, orca: true }
    const kernel = createCompanionTaskKernel({ initialConfiguration: { enabled: true, providers } })
    const history: any[] = []
    const { packageMilestones } = require('../../preload/companion/task-state-bridge.cjs')
    let milestones: any = { firstUsable: null, firstComplete: null }
    const stop = kernel.onPackage((pkg: any) => {
      history.push(pkg)
      milestones = packageMilestones(milestones, pkg)
    })
    let revision = 0
    const read = (provider: 'orca' | 'codex', rows: unknown[], failure = '', complete = true) => {
      const value = draft(rows, ++revision, {
        producer: 'host-preflight', providers, complete: false, sourceGenerations: { codex: revision, orca: revision }
      })
      value.evidenceBatches[provider].channels.membership.complete = complete
      if (failure) Object.assign(value.providerHealth[provider], { status: 'unavailable', generation: 0, errorCode: failure })
      return kernel.publishEvidence(value, { provider, epoch: kernel.providerEpoch(provider) })
    }
    const codex = task({ key: 'codex-first' })
    const pane = task({ key: 'orca:done', provider: 'orca', kind: 'orca-session', phase: 'completed',
      unread: true, unreadKnown: true, terminalAt: 100, actionAlias: 'done' })
    try {
      if (orcaFirst) expect(read('orca', [], 'orca-not-running').usableProviders).toEqual([])
      expect(read('codex', [codex], '', false).usableProviders).toEqual([])
      const first = read('codex', [codex])
      if (!orcaFirst) read('orca', [], 'orca-not-running')
      expect(history.find(pkg => pkg.usableProviders.length)).toBe(first)
      const cold = milestones
      expect(cold).toMatchObject({ firstComplete: null, firstUsable: {
        packageRevision: first.packageRevision, providers: ['codex'], taskCount: 1
      } })
      expect(kernel.getLatest()).toMatchObject({
        complete: false, usableProviders: ['codex'], freshness: 'fresh',
        providerHealth: { codex: { status: 'ready' }, orca: { status: 'unavailable', errorCode: 'orca-not-running' } },
        views: { cycleKeys: ['codex-first'] }
      })
      expect(kernel.isProviderCached('orca')).toBe(false)
      expect(kernel.diagnostics().ready).toBe(false)
      expect(read('orca', [pane])).toMatchObject({ complete: true, usableProviders: ['codex', 'orca'] })
      expect(milestones.firstComplete.packageRevision).toBe(kernel.getLatest().packageRevision)
      expect(milestones.firstUsable).toBe(cold.firstUsable)
      expect(cold.firstComplete).toBeNull()
      const lanes = kernel.getLatest().sourceLaneGenerations.orca
      for (const reason of ['not-running', 'timeout', 'missing-cli', 'starting', 'schema-mismatch']) {
        const failed = read('orca', [], 'orca-' + reason)
        expect(failed).toMatchObject({ complete: false, usableProviders: ['codex'],
          providerHealth: { orca: { status: 'degraded', errorCode: 'orca-' + reason } } })
        expect(failed.sourceLaneGenerations.orca).toEqual(lanes)
        expect(failed.tasks.find((row: any) => row.provider === 'orca')).toMatchObject({ unread: true })
        expect(read('codex', [codex]).complete).toBe(false)
      }
      expect(read('orca', [pane])).toMatchObject({ complete: true, providerHealth: { orca: { status: 'ready' } } })
      expect(read('orca', []).tasks.map((row: any) => row.key)).toEqual(['codex-first'])
    } finally { stop(); kernel.close() }
  })

  it('requires verified membership coverage before completing the first provider cache', () => {
    const configuration = { enabled: true, providers: { codex: true, claude: false, cursor: false, orca: false } }
    const kernel = createCompanionTaskKernel({ initialConfiguration: configuration })
    const read = (revision: number, rows: unknown[], complete: boolean, failed = false) => {
      const value = draft(rows, revision, { producer: 'host-preflight', providers: configuration.providers })
      Object.assign(value.evidenceBatches.codex.channels.membership, { complete })
      if (failed) Object.assign(value.providerHealth.codex, { status: 'unavailable', errorCode: 'timeout' })
      return kernel.publishEvidence(value, { provider: 'codex', epoch: kernel.providerEpoch('codex') })
    }
    try {
      expect(read(1, [task({ key: 'root', phase: 'running' })], false)).toMatchObject({ complete: false })
      expect(kernel.isProviderCached('codex')).toBe(false)
      expect(read(2, [task({ key: 'root', phase: 'running' })], true)).toMatchObject({ complete: true })
      expect(read(3, [], true, true)).toMatchObject({
        complete: true, providerHealth: { codex: { status: 'degraded', errorCode: 'timeout' } },
        tasks: [expect.objectContaining({ key: 'root', phase: 'running' })]
      })
      expect(kernel.isProviderCached('codex')).toBe(true)
    } finally { kernel.close() }
  })

  it('keeps a new unread completion selectable after an older open receives its receipt', async () => {
    const opened: string[] = []
    let releaseFirst!: () => void
    const firstGate = new Promise<void>((resolve) => { releaseFirst = resolve })
    const configuration = { enabled: true, providers: { codex: true, claude: false } }
    const kernel = createCompanionTaskKernel({
      initialConfiguration: configuration,
      adapters: { codex: { open: async (target: { key: string }) => {
        opened.push(target.key)
        if (opened.length === 1) await firstGate
        return nativeOpened()
      } } }
    })
    const { lease } = kernel.attach(configuration)
    const completed = (key: string, epoch: number) => task({
      key, phase: 'completed', unread: true, unreadKnown: true,
      revisionAt: epoch + 1, phaseRevision: epoch + 1, statusEnteredAt: epoch + 1,
      turnStartedAt: epoch, terminalAt: epoch + 1, lastQuestionAt: epoch
    })
    kernel.syncPackage({ lease, draft: draft([completed('codex-a', 300), completed('codex-b', 200)], 1, {
      providers: configuration.providers
    }) })
    const nextUnread = () => kernel.dispatch({ action: 'open-attention', kind: 'completed-unread', source: 'global-shortcut' })
    const first = nextUnread()
    expect(opened).toEqual(['codex-a'])
    kernel.syncPackage({ lease, draft: draft([completed('codex-a', 400), completed('codex-b', 200)], 2, {
      providers: configuration.providers
    }) })
    releaseFirst()
    await first
    expect(kernel.getLatest().views.attentionKeys.completedUnread).toContain('codex-a')
    await expect(nextUnread()).resolves.toMatchObject({ key: 'codex-a' })
    expect(opened).toEqual(['codex-a', 'codex-a'])
    kernel.close()
  })

  it('drops pin progress while unread exists and restarts pin fallback after it clears', async () => {
    const opened: string[] = []
    const kernel = createCompanionTaskKernel({
      adapters: { codex: { open: async (target: Record<string, unknown>) => { opened.push(String(target.key)); return nativeOpened() } } },
      initialConfiguration: { enabled: true, providers: { codex: true, claude: false } }
    })
    const receipt = kernel.attach({ enabled: true, providers: { codex: true, claude: false } })
    const pin = (key: string, lastQuestionAt: number) => task({
      key,
      actionAlias: `ct_${key.replace(/[^a-z0-9]/g, '')}_1234567890`,
      phase: 'completed',
      unread: false,
      localPin: true,
      kind: 'local-pin',
      dynamicEligible: false,
      lastQuestionAt
    })
    const unread = (key: string, lastQuestionAt: number) => task({
      key,
      actionAlias: `ct_${key.replace(/[^a-z0-9]/g, '')}_1234567890`,
      phase: 'completed',
      unread: true,
      unreadKnown: true,
      lastQuestionAt,
      statusEnteredAt: lastQuestionAt
    })
    const publish = (tasks: Array<Record<string, unknown>>, generation: number, snapshot = false) => kernel.syncPackage({
      lease: receipt.lease,
      draft: draft(tasks, generation, {
        providers: { codex: true, claude: false },
        ...(snapshot ? { producer: 'host-preflight' } : {})
      })
    })
    const pins = [pin('codex-pin-a', 200), pin('codex-pin-b', 100)]

    expect(publish(pins, 1).views.attentionKeys.completedUnread).toEqual(['codex-pin-a', 'codex-pin-b'])
    await kernel.dispatch({ action: 'open-attention', kind: 'completed-unread' })

    const mixed = publish([
      unread('codex-unread-a', 400),
      unread('codex-unread-b', 300),
      ...pins
    ], 2)
    expect(mixed.views.attentionKeys.completedUnread).toEqual(['codex-unread-a', 'codex-unread-b'])
    await kernel.dispatch({ action: 'open-attention', kind: 'completed-unread' })
    await kernel.dispatch({ action: 'open-attention', kind: 'completed-unread' })
    await kernel.dispatch({ action: 'open-attention', kind: 'completed-unread' })

    expect(opened).toEqual(['codex-pin-a', 'codex-unread-a', 'codex-unread-b', 'codex-unread-a'])

    expect(publish(pins, 3, true).views.attentionKeys.completedUnread).toEqual(['codex-pin-a', 'codex-pin-b'])
    await kernel.dispatch({ action: 'open-attention', kind: 'completed-unread' })
    await kernel.dispatch({ action: 'open-attention', kind: 'completed-unread' })

    // The pin visit from generation 1 was pruned while unread owned the entry,
    // so the fallback starts a fresh stable walk instead of resuming mid-list.
    expect(opened).toEqual([
      'codex-pin-a',
      'codex-unread-a',
      'codex-unread-b',
      'codex-unread-a',
      'codex-pin-a',
      'codex-pin-b'
    ])
  })

  it('keeps pinned status groups and dedicated entries while the generic cycle prioritizes running', async () => {
    const kernel = createCompanionTaskKernel({
      initialConfiguration: { enabled: true, providers: { codex: true, claude: false } }
    })
    const receipt = kernel.attach({ enabled: true, providers: { codex: true, claude: false } })
    const current = kernel.syncPackage({
      lease: receipt.lease,
      draft: draft([
        task({ key: 'codex-pin-input', phase: 'waiting-input', localPin: true, lastQuestionAt: 300 }),
        task({ key: 'codex-pin-running', phase: 'running', localPin: true, lastQuestionAt: 200 }),
        task({ key: 'codex-pin-unread', phase: 'completed', unread: true, localPin: true, lastQuestionAt: 100 })
      ], 1, { providers: { codex: true, claude: false } })
    })

    // RAW222 prioritizes running; pinning preserves the independent status
    // groups, badge counts and dedicated attention entries.
    expect(current.views.cycleKeys).toEqual(['codex-pin-running'])
    expect(current.views.attentionKeys.input).toEqual(['codex-pin-input'])
    expect(current.views.groups.pinned).toEqual([])
    expect(current.views.groups.input).toEqual(['codex-pin-input'])
    expect(current.views.groups.active).toEqual(['codex-pin-running'])
    expect(current.views.groups.unread).toEqual(['codex-pin-unread'])
    expect(current.views.counts).toEqual({ input: 1, active: 1, unread: 1 })
  })

  it('keeps a read pin in the dedicated entry and the fourth generic tier', async () => {
    const opened: string[] = []
    const kernel = createCompanionTaskKernel({
      adapters: {
        codex: {
          open: async (target: Record<string, unknown>) => {
            opened.push(String(target.key))
            return nativeOpened()
          }
        }
      },
      initialConfiguration: { enabled: true, providers: { codex: true, claude: false } }
    })
    const receipt = kernel.attach({ enabled: true, providers: { codex: true, claude: false } })
    const packageValue = kernel.syncPackage({
      lease: receipt.lease,
      draft: draft([task({ key: 'codex-pin', phase: 'completed', localPin: true, unread: false })], 1, {
        providers: { codex: true, claude: false }
      })
    })

    expect(packageValue.views.counts.input).toBe(0)
    expect(packageValue.views.attentionKeys.input).toEqual([])
    // RAW222 adds the read pin as the fourth tier; RAW188 access stays intact.
    expect(packageValue.views.cycleKeys).toEqual(['codex-pin'])
    // A finished, already-read pin is what the dedicated pinned group collects.
    expect(packageValue.views.groups.pinned).toEqual(['codex-pin'])
    expect(packageValue.views.attentionKeys.completedUnread).toEqual(['codex-pin'])
    await expect(kernel.dispatch({ action: 'open-attention', kind: 'input' })).resolves.toMatchObject({ outcome: 'unavailable' })
    expect(opened).toEqual([])

    await expect(kernel.dispatch({ action: 'open-attention', kind: 'completed-unread' }))
      .resolves.toMatchObject({ outcome: 'opened' })
    expect(opened).toEqual(['codex-pin'])
  })

  it('keeps a Claude native open-read receipt for the same completion and releases it for the next completion', async () => {
    const kernel = createCompanionTaskKernel({
      adapters: { claude: { open: async () => nativeOpened(true) } },
      initialConfiguration: { enabled: true, providers: { codex: false, claude: true } }
    })
    const receipt = kernel.attach({ enabled: true, providers: { codex: false, claude: true } })
    const claudeTask = (overrides: Record<string, unknown>) => task({
      key: 'claude:local-a',
      provider: 'claude',
      kind: 'claude-session',
      actionAlias: 'local-a',
      capabilities: { open: true, archive: true, pause: false, resume: false, executePlan: false },
      ...overrides
    })

    kernel.syncPackage({
      lease: receipt.lease,
      draft: draft([claudeTask({ phase: 'completed', unread: true, revisionAt: 100, phaseRevision: 100, statusEnteredAt: 100, terminalAt: 100 })], 1, {
        providers: { codex: false, claude: true }
      })
    })
    await expect(kernel.dispatch({ action: 'open', key: 'claude:local-a' })).resolves.toMatchObject({ outcome: 'opened' })
    expect(kernel.getLatest().tasks[0]).toMatchObject({ phase: 'completed', unread: false })

    kernel.syncPackage({
      lease: receipt.lease,
      draft: draft([claudeTask({ phase: 'completed', unread: true, revisionAt: 100, phaseRevision: 100, unreadRevision: 200, statusEnteredAt: 100, terminalAt: 100 })], 2, {
        providers: { codex: false, claude: true }
      })
    })
    expect(kernel.getLatest().tasks[0]).toMatchObject({ phase: 'completed', unread: false })

    kernel.syncPackage({
      lease: receipt.lease,
      draft: draft([claudeTask({ phase: 'running', unread: false, revisionAt: 200, phaseRevision: 200, statusEnteredAt: 200, terminalAt: 0 })], 3, {
        providers: { codex: false, claude: true }
      })
    })
    kernel.syncPackage({
      lease: receipt.lease,
      draft: draft([claudeTask({ phase: 'completed', unread: true, revisionAt: 300, phaseRevision: 300, statusEnteredAt: 300, terminalAt: 300 })], 4, {
        providers: { codex: false, claude: true }
      })
    })
    expect(kernel.getLatest().tasks[0]).toMatchObject({ phase: 'completed', unread: true })
  })

  it('downgrades an unverified opened claim and preserves unread in the canonical snapshot', async () => {
    const kernel = createCompanionTaskKernel({
      adapters: { claude: { open: async () => ({ outcome: 'opened', confirmsRead: true }) } },
      initialConfiguration: { enabled: true, providers: { codex: false, claude: true } }
    })
    const receipt = kernel.attach({ enabled: true, providers: { codex: false, claude: true } })
    kernel.syncPackage({
      lease: receipt.lease,
      draft: draft([task({
        key: 'claude:unverified-open',
        provider: 'claude',
        kind: 'claude-session',
        actionAlias: 'local-unverified-open',
        phase: 'completed',
        unread: true,
        terminalAt: 100,
        capabilities: { open: true, archive: false, pause: false, resume: false, executePlan: false }
      })], 1, { providers: { codex: false, claude: true } })
    })

    await expect(kernel.dispatch({ action: 'open', key: 'claude:unverified-open' })).resolves.toMatchObject({
      outcome: 'dispatched',
      confirmsRead: false
    })
    expect(kernel.getLatest().tasks[0]).toMatchObject({ phase: 'completed', unread: true })
  })

  it('reduces precise state immediately, ignores stale terminal regressions and permits a newer Turn restart only without Goal evidence', () => {
    const kernel = createCompanionTaskKernel({
      initialConfiguration: { enabled: true, providers: { codex: true, claude: false } }
    })
    const receipt = kernel.attach({ enabled: true, providers: { codex: true, claude: false } })
    const sync = (value: Record<string, unknown>, revision: number, phaseGeneration = revision) => kernel.syncPackage({
      lease: receipt.lease,
      draft: draft([task(value)], revision, {
        providers: { codex: true, claude: false },
        sourceLaneGenerations: {
          codex: { membership: revision, activity: phaseGeneration, unread: revision },
          claude: { membership: 0, activity: 0, unread: 0 }
        }
      })
    })

    expect(sync({ phase: 'running', revisionAt: 100, phaseRevision: 100, statusEnteredAt: 100 }, 1).tasks[0].phase).toBe('running')
    expect(sync({ phase: 'waiting-input', cycleTier: 'attention', dynamicGroup: 'input', revisionAt: 110, phaseRevision: 110, statusEnteredAt: 110 }, 2).tasks[0].phase).toBe('waiting-input')
    expect(sync({ phase: 'completed', cycleTier: 'none', dynamicGroup: 'completed', revisionAt: 120, phaseRevision: 120, statusEnteredAt: 120 }, 3).tasks[0].phase).toBe('completed')
    expect(sync({ phase: 'running', revisionAt: 120, phaseRevision: 119, statusEnteredAt: 119 }, 4, 3).tasks[0].phase).toBe('completed')
    expect(sync({ phase: 'running', revisionAt: 130, phaseRevision: 130, statusEnteredAt: 130 }, 5).tasks[0].phase).toBe('running')
    expect(sync({
      phase: 'waiting-approval',
      cycleTier: 'attention',
      dynamicGroup: 'input',
      revisionAt: 140,
      phaseRevision: 140,
      statusEnteredAt: 140,
      causalKey: 'approval:turn-140',
      causalReliable: true
    }, 6).tasks[0].phase).toBe('waiting-approval')
    expect(sync({ phase: 'stopped', cycleTier: 'none', dynamicGroup: 'stopped', revisionAt: 140, phaseRevision: 139, statusEnteredAt: 139 }, 7, 6).tasks[0].phase).toBe('waiting-approval')
  })

  it('accepts a newer Claude completion and unread lane even when its metadata revision is lower', () => {
    const kernel = createCompanionTaskKernel({
      initialConfiguration: { enabled: true, providers: { codex: false, claude: true } }
    })
    const receipt = kernel.attach({ enabled: true, providers: { codex: false, claude: true } })
    const claude = task({
      key: 'claude-a',
      provider: 'claude',
      kind: 'claude-session',
      actionAlias: 'local-claude-a',
      revisionAt: 200,
      statusEnteredAt: 200
    })

    kernel.syncPackage({
      lease: receipt.lease,
      draft: draft([claude], 1, {
        providers: { codex: false, claude: true },
        sourceGenerations: { codex: 0, claude: 10 },
        sourceLaneGenerations: {
          codex: { membership: 0, activity: 0, unread: 0 },
          claude: { membership: 10, activity: 10, unread: 10 }
        }
      })
    })
    const completed = kernel.syncPackage({
      lease: receipt.lease,
      draft: draft([{
        ...claude,
        phase: 'completed',
        cycleTier: 'none',
        dynamicGroup: 'unread',
        revisionAt: 150,
        statusEnteredAt: 150,
        unread: true,
        capabilities: { open: true, archive: true }
      }], 2, {
        providers: { codex: false, claude: true },
        sourceGenerations: { codex: 0, claude: 12 },
        sourceLaneGenerations: {
          codex: { membership: 0, activity: 0, unread: 0 },
          claude: { membership: 10, activity: 11, unread: 12 }
        }
      })
    })

    expect(completed.tasks[0]).toMatchObject({
      phase: 'completed',
      unread: true,
      dynamicGroup: 'unread',
      capabilities: { open: true, archive: true }
    })
    expect(completed.views.groups.unread).toEqual(['claude-a'])
    expect(completed.sourceLaneGenerations.claude).toEqual({
      membership: 10,
      activity: 11,
      interaction: 0,
      unread: 12,
      planArtifact: 0,
      metadata: 0,
      topology: 0
    })
  })

  it('revokes a stale Codex archive capability on a newer non-terminal phase without inventory', () => {
    const kernel = createCompanionTaskKernel({
      initialConfiguration: { enabled: true, providers: { codex: true, claude: false } }
    })
    const receipt = kernel.attach({ enabled: true, providers: { codex: true, claude: false } })
    const completed = task({
      phase: 'completed',
      cycleTier: 'none',
      dynamicGroup: 'completed',
      capabilities: { open: true, archive: true },
      archiveRequest: {
        evidence: 'completed',
        expectedRevisionAt: 100,
        expectedUpdatedAt: 100,
        expectedLastTurnStartedAt: 90,
        expectedSourceFingerprint: 'a'.repeat(64)
      }
    })
    kernel.syncPackage({
      lease: receipt.lease,
      draft: draft([completed], 1, {
        providers: { codex: true, claude: false },
        sourceLaneGenerations: {
          codex: { membership: 10, activity: 10, unread: 10 },
          claude: { membership: 0, activity: 0, unread: 0 }
        }
      })
    })
    expect(kernel.getPackage().tasks[0]).not.toHaveProperty('archiveRequest')

    const running = kernel.syncPackage({
      lease: receipt.lease,
      draft: draft([task({
        ...completed,
        phase: 'running',
        cycleTier: 'active',
        dynamicGroup: 'active',
        phaseRevision: 110,
        statusEnteredAt: 110,
        capabilities: { open: true, archive: false }
      })], 2, {
        providers: { codex: true, claude: false },
        sourceLaneGenerations: {
          codex: { membership: 10, activity: 11, unread: 10 },
          claude: { membership: 0, activity: 0, unread: 0 }
        }
      })
    })

    expect(running.tasks[0]).toMatchObject({ phase: 'running', capabilities: { open: true, archive: false } })
    expect(running.tasks[0]).not.toHaveProperty('archiveRequest')
  })

  it('orders every group and the selected cycle tier by latest question across providers and pins', () => {
    const kernel = createCompanionTaskKernel({
      initialConfiguration: { enabled: true, providers: { codex: true, claude: true } }
    })
    const receipt = kernel.attach({ enabled: true, providers: { codex: true, claude: true } })
    const current = kernel.syncPackage({
      lease: receipt.lease,
      draft: draft([
        task({ key: 'codex-old', lastQuestionAt: 100, createdAt: 10 }),
        task({ key: 'claude-new', provider: 'claude', kind: 'claude-session', actionAlias: 'local-new', lastQuestionAt: 300, createdAt: 30 }),
        task({ key: 'codex-pinned-middle', kind: 'local-pin', localPin: true, lastQuestionAt: 200, createdAt: 20 })
      ], 1)
    })

    // A pin on a live task keeps the ring position its own running state earns
    // it; the row stays in 进行中 and the pin is only a marker.
    expect(current.views.groups.pinned).toEqual([])
    expect(current.views.groups.active).toEqual(['claude-new', 'codex-pinned-middle', 'codex-old'])
    expect(current.views.cycleKeys).toEqual(['claude-new', 'codex-pinned-middle', 'codex-old'])
  })

  it('keeps an ordinary stopped local pin in the third navigation layer', () => {
    const kernel = createCompanionTaskKernel({
      initialConfiguration: { enabled: true, providers: { codex: true, claude: false } }
    })
    const receipt = kernel.attach({ enabled: true, providers: { codex: true, claude: false } })
    const current = kernel.syncPackage({
      lease: receipt.lease,
      draft: draft([task({
        phase: 'stopped',
        localPin: true,
        kind: 'local-pin',
        planReady: false,
        capabilities: { open: true, archive: true, pause: false, resume: false, executePlan: false }
      })], 1, { providers: { codex: true, claude: false } })
    })
    expect(current.tasks[0].cycleTier).toBe('unread')
    expect(current.views.cycleKeys).toEqual(['codex-a'])
    // A continuable stopped pin sits in 待继续 and rides the ring's third
    // layer, not the parked fast-access entry.
    expect(current.views.groups.pinned).toEqual([])
    expect(current.views.groups.stopped).toEqual(['codex-a'])
    expect(current.views.attentionKeys.completedUnread).toEqual([])
  })

  it('ignores duplicate and lower producer drafts without deleting newer tasks', () => {
    const kernel = createCompanionTaskKernel({
      initialConfiguration: { enabled: true, providers: { codex: true, claude: false } }
    })
    const receipt = kernel.attach({ enabled: true, providers: { codex: true, claude: false } })
    const second = task({ key: 'codex-b', actionAlias: 'ct_codex_b_1234567890', displayOrder: 1, cycleOrder: 1, attentionOrder: 1 })
    const current = kernel.syncPackage({
      lease: receipt.lease,
      draft: draft([task(), second], 5, { providers: { codex: true, claude: false }, sourceGenerations: { codex: 5, claude: 0 } })
    })

    const lower = kernel.syncPackage({
      lease: receipt.lease,
      draft: draft([task({ revisionAt: 999 })], 4, { providers: { codex: true, claude: false }, sourceGenerations: { codex: 4, claude: 0 } })
    })
    const duplicate = kernel.syncPackage({
      lease: receipt.lease,
      draft: draft([task({ revisionAt: 1_000 })], 5, { providers: { codex: true, claude: false }, sourceGenerations: { codex: 6, claude: 0 } })
    })

    expect(lower).toBe(current)
    expect(duplicate).toBe(current)
    expect(current.tasks.map((value: any) => value.key)).toEqual(['codex-a', 'codex-b'])
  })

  it('preserves only the provider slice whose source generation regressed', () => {
    const kernel = createCompanionTaskKernel({
      initialConfiguration: { enabled: true, providers: { codex: true, claude: true } }
    })
    const receipt = kernel.attach({ enabled: true, providers: { codex: true, claude: true } })
    const claude = task({
      key: 'claude-a',
      provider: 'claude',
      kind: 'claude-session',
      actionAlias: 'local-claude-a',
      displayOrder: 1,
      cycleOrder: 1,
      attentionOrder: 1
    })
    kernel.syncPackage({
      lease: receipt.lease,
      draft: draft([task(), claude], 1, { sourceGenerations: { codex: 10, claude: 10 } })
    })

    const next = kernel.syncPackage({
      lease: receipt.lease,
      draft: draft([
        task({ key: 'codex-stale', actionAlias: 'ct_codex_stale_123456', revisionAt: 999 }),
        { ...claude, phase: 'waiting-input', cycleTier: 'attention', dynamicGroup: 'input', revisionAt: 200, statusEnteredAt: 200 }
      ], 2, { sourceGenerations: { codex: 9, claude: 11 } })
    })

    expect(next.tasks.find((value: any) => value.provider === 'codex')).toMatchObject({ key: 'codex-a', revisionAt: 100 })
    expect(next.tasks.find((value: any) => value.provider === 'claude')).toMatchObject({ key: 'claude-a', phase: 'waiting-input', revisionAt: 100 })
    expect(next.sourceGenerations).toEqual({ codex: 10, claude: 11, cursor: 0, orca: 0 })
  })

  it('holds one unknown observation for only the bounded 250 ms grace', () => {
    let now = 1_000
    const kernel = createCompanionTaskKernel({
      now: () => now,
      initialConfiguration: { enabled: true, providers: { codex: true, claude: false } }
    })
    const receipt = kernel.attach({ enabled: true, providers: { codex: true, claude: false } })
    kernel.syncPackage({ lease: receipt.lease, draft: draft([task()], 1, { acceptedAt: now, providers: { codex: true, claude: false } }) })
    const firstUnknown = kernel.syncPackage({ lease: receipt.lease, draft: draft([task({ phase: 'unknown', cycleTier: 'none', dynamicGroup: 'none' })], 2, { acceptedAt: now, providers: { codex: true, claude: false } }) })
    expect(firstUnknown).toMatchObject({ freshness: 'verifying' })
    expect(firstUnknown.tasks[0].phase).toBe('running')

    now += 1_000
    const secondUnknown = kernel.syncPackage({ lease: receipt.lease, draft: draft([task({ phase: 'unknown', cycleTier: 'none', dynamicGroup: 'none' })], 3, { acceptedAt: now, providers: { codex: true, claude: false } }) })
    expect(secondUnknown.tasks[0].phase).toBe('running')
    expect(secondUnknown.views.groups.active).toEqual(['codex-a'])
    expect(secondUnknown.views.counts.active).toBe(1)
    expect(secondUnknown.views.cycleKeys).toEqual(['codex-a'])

    const claudeKernel = createCompanionTaskKernel({
      now: () => now,
      initialConfiguration: { enabled: true, providers: { codex: false, claude: true } }
    })
    const claudeReceipt = claudeKernel.attach({ enabled: true, providers: { codex: false, claude: true } })
    const claudeUnknown = claudeKernel.syncPackage({
      lease: claudeReceipt.lease,
      draft: draft([task({
        key: 'claude-a',
        provider: 'claude',
        kind: 'claude-session',
        actionAlias: 'cs_claude_a_123456',
        phase: 'unknown',
        cycleTier: 'none',
        dynamicGroup: 'none',
        capabilities: { open: true, archive: false }
      })], 1, { acceptedAt: now, providers: { codex: false, claude: true } })
    })
    expect(claudeUnknown.views.groups.stopped).toEqual([])
    expect(claudeUnknown.views.counts.active).toBe(0)
    expect(claudeUnknown.views.cycleKeys).toEqual([])
  })

  it('cycles from a complete package while a phase is still verifying, without a blocking preflight', async () => {
    const opened = vi.fn(async () => nativeOpened())
    const preflight = vi.fn(async () => { throw new Error('provider unavailable') })
    const records: Array<Record<string, any>> = []
    const kernel = createCompanionTaskKernel({
      coalesceMs: 0,
      preflight,
      record: (entry: Record<string, any>) => records.push(entry),
      adapters: { codex: { open: opened } },
      initialConfiguration: { enabled: true, providers: { codex: true, claude: false } }
    })
    const receipt = kernel.attach({ enabled: true, providers: { codex: true, claude: false } })
    // The attach-time cold preflight for the still-empty package fails on its own.
    await vi.waitFor(() => expect(preflight).toHaveBeenCalledTimes(1))
    publishInitialHostSnapshot(kernel, [task()])
    kernel.syncPackage({
      lease: receipt.lease,
      draft: draft([task({ phase: 'unknown', cycleTier: 'none', dynamicGroup: 'none' })], 2, { providers: { codex: true, claude: false } })
    })

    expect(kernel.getPackage()).toMatchObject({ complete: true, freshness: 'verifying', tasks: [{ phase: 'running' }] })
    // A verifying phase is not a membership gap: previous/next and the attention
    // entries read the complete process package directly instead of paying the
    // full cold read under the 5-second timeout.
    await expect(kernel.dispatch({ action: 'cycle', direction: 1, source: 'global-shortcut' })).resolves.toMatchObject({
      outcome: 'opened',
      key: 'codex-a'
    })
    await expect(kernel.dispatch({ action: 'open-attention', kind: 'input', source: 'global-shortcut' })).resolves.toMatchObject({
      outcome: 'unavailable',
      errorCode: 'no-task'
    })
    expect(preflight).toHaveBeenCalledTimes(1)
    expect(opened).toHaveBeenCalledTimes(1)
    expect(kernel.getPackage()).toMatchObject({ complete: true, freshness: 'verifying', tasks: [{ phase: 'running' }] })
    expect(records).not.toContainEqual(expect.objectContaining({ event: 'ready-preflight', outcome: 'failed' }))
    expect(records).toContainEqual(expect.objectContaining({
      scope: 'task-kernel',
      event: 'open-attention',
      outcome: 'no-task',
      details: expect.objectContaining({ kind: 'input', complete: true, freshness: 'verifying', inputCount: 0 })
    }))
  })

  it('refuses an incomplete navigation snapshot without waiting for or binding to a preflight', async () => {
    const opened = vi.fn(async () => nativeOpened())
    const preflight = vi.fn(async () => { throw new Error('provider unavailable') })
    const records: Array<Record<string, any>> = []
    const notifications: string[] = []
    const kernel = createCompanionTaskKernel({
      coalesceMs: 0,
      preflight,
      record: (entry: Record<string, any>) => records.push(entry),
      notify: (message: string) => notifications.push(message),
      initialConfiguration: { enabled: true, providers: { codex: true, claude: false } },
      adapters: { codex: { open: opened } }
    })
    kernel.attach({ enabled: true, providers: { codex: true, claude: false } })
    expect(kernel.getPackage().complete).toBe(false)

    await expect(kernel.dispatch({ action: 'cycle', direction: 1, source: 'global-shortcut', operationId: 'cycle_incomplete_1' })).resolves.toMatchObject({
      outcome: 'unavailable',
      errorCode: 'inventory-not-ready'
    })
    expect(preflight).toHaveBeenCalledTimes(1)
    expect(opened).not.toHaveBeenCalled()
    expect(records).toContainEqual(expect.objectContaining({
      level: 'info',
      scope: 'task-kernel',
      event: 'ready-preflight',
      outcome: 'started',
      details: expect.objectContaining({ reason: 'incomplete', exactTarget: false })
    }))
    await Promise.resolve()
    expect(records).not.toContainEqual(expect.objectContaining({ operationId: 'cycle_incomplete_1' }))
    expect(kernel.getLatest().providerHealth.codex.status).toBe('unavailable')
    expect(notifications).toEqual([])
  })

  it('keeps the exact-target freshness gate for mutations while a verifying phase is retained', async () => {
    // The attach-time cold read settles an older generation; later host
    // evidence advances the lane and then retains an unknown (verifying) phase.
    const preflight = vi.fn(async () => draft([task({ phase: 'completed', cycleTier: 'none', dynamicGroup: 'completed', capabilities: { open: true, archive: true, pause: false, resume: false, executePlan: false } })], 1, { producer: 'host-preflight', providers: { codex: true, claude: false } }))
    const archive = vi.fn(async () => ({ outcome: 'archived' }))
    const kernel = createCompanionTaskKernel({
      coalesceMs: 0,
      preflight,
      adapters: { codex: { open: async () => nativeOpened(), archive } },
      initialConfiguration: { enabled: true, providers: { codex: true, claude: false } }
    })
    const receipt = kernel.attach({ enabled: true, providers: { codex: true, claude: false } })
    await vi.waitFor(() => expect(preflight).toHaveBeenCalledTimes(1))
    kernel.syncPackage({ lease: receipt.lease, draft: draft([task({ revisionAt: 110, phaseRevision: 110, statusEnteredAt: 110 })], 10, { providers: { codex: true, claude: false } }) })
    kernel.syncPackage({
      lease: receipt.lease,
      draft: draft([task({ phase: 'unknown', cycleTier: 'none', dynamicGroup: 'none', revisionAt: 111, phaseRevision: 111, statusEnteredAt: 111 })], 11, { providers: { codex: true, claude: false } })
    })
    expect(kernel.getPackage()).toMatchObject({ complete: true, freshness: 'verifying', tasks: [{ phase: 'running' }] })
    const preflightCallsBeforeArchive = preflight.mock.calls.length

    const result = await kernel.dispatch({ action: 'archive', key: 'codex-a', revisionAt: 100, phase: 'running', source: 'archive-button' })
    // The verifying exact target forced the shared preflight before any mutation.
    expect(preflight).toHaveBeenCalledTimes(preflightCallsBeforeArchive + 1)
    expect(result.outcome).not.toBe('archived')
    expect(archive).not.toHaveBeenCalled()
  })

  it('records the feature code and the no-task exit for a silent attention shortcut', async () => {
    const opened = vi.fn(async () => nativeOpened())
    const records: Array<Record<string, any>> = []
    const notifications: string[] = []
    const kernel = createCompanionTaskKernel({
      coalesceMs: 0,
      preflight: async () => draft([task()], 1, { producer: 'host-preflight', providers: { codex: true, claude: false } }),
      record: (entry: Record<string, any>) => records.push(entry),
      notify: (message: string) => notifications.push(message),
      adapters: { codex: { open: opened } },
      initialConfiguration: { enabled: true, providers: { codex: true, claude: false } }
    })
    kernel.attach({ enabled: true, providers: { codex: true, claude: false } })
    publishInitialHostSnapshot(kernel, [task()])
    expect(kernel.getPackage()).toMatchObject({ complete: true, freshness: 'fresh' })

    expect(kernel.handleEnter({ code: 'eypc-codex-input' })).toBe(true)
    await vi.waitFor(() => expect(notifications).toContain('当前没有符合条件的任务'))
    expect(opened).not.toHaveBeenCalled()
    expect(records).toContainEqual(expect.objectContaining({
      level: 'info',
      scope: 'task-kernel',
      event: 'shortcut-enter',
      outcome: 'open-attention',
      source: 'global-shortcut',
      details: expect.objectContaining({ featureCode: 'eypc-codex-input', complete: true, cycleCount: 1, inputCount: 0 })
    }))
    expect(records).toContainEqual(expect.objectContaining({
      scope: 'task-kernel',
      event: 'open-attention',
      outcome: 'no-task',
      details: expect.objectContaining({ kind: 'input' })
    }))
    expect(records).toContainEqual(expect.objectContaining({
      level: 'info',
      scope: 'task-kernel',
      event: 'shortcut-enter',
      outcome: 'failed',
      code: 'no-task',
      details: expect.objectContaining({ featureCode: 'eypc-codex-input', action: 'open-attention' })
    }))

    expect(kernel.handleEnter({ code: 'eypc-codex-task-next' })).toBe(true)
    await vi.waitFor(() => expect(opened).toHaveBeenCalledTimes(1))
    expect(records).toContainEqual(expect.objectContaining({
      event: 'shortcut-enter',
      outcome: 'cycle',
      details: expect.objectContaining({ featureCode: 'eypc-codex-task-next' })
    }))
  })

  it('delegates exact-key target recovery to Host without a public alias or target substitution', async () => {
    const opened: Array<Record<string, unknown>> = []
    const coldKey = 'b'.repeat(32)
    const preflight = vi.fn(async () => draft([task()], 2, { producer: 'host-preflight', providers: { codex: true, claude: false } }))
    const kernel = createCompanionTaskKernel({
      coalesceMs: 0,
      preflight,
      adapters: { codex: { open: async (target: Record<string, unknown>) => { opened.push(target); return nativeOpened() } } },
      initialConfiguration: { enabled: true, providers: { codex: true, claude: false } }
    })
    const receipt = kernel.attach({ enabled: true, providers: { codex: true, claude: false } })
    kernel.syncPackage({ lease: receipt.lease, draft: draft([task()], 1, { providers: { codex: true, claude: false } }) })
    await vi.waitFor(() => expect(preflight).toHaveBeenCalledTimes(1))
    preflight.mockClear()
    const preflightCallsBeforeOpen = preflight.mock.calls.length

    await expect(kernel.dispatch({
      action: 'open',
      key: coldKey,
      source: 'card-click'
    })).resolves.toMatchObject({ outcome: 'opened', key: coldKey })
    expect(preflight).toHaveBeenCalledTimes(preflightCallsBeforeOpen)
    expect(opened).toEqual([expect.objectContaining({
      key: coldKey,
      actionAlias: ''
    })])

    await expect(kernel.dispatch({
      action: 'open',
      key: coldKey,
      source: 'manual-row-open'
    })).resolves.toMatchObject({ outcome: 'opened', key: coldKey })
    expect(preflight).toHaveBeenCalledTimes(preflightCallsBeforeOpen)
    expect(opened).toHaveLength(2)
    expect(opened.every((target) => target.key === coldKey && target.actionAlias === '')).toBe(true)
  })

  it('consumes a silent shortcut before any Renderer attaches and never replays it after cold cache recovery', async () => {
    const opened = vi.fn(async () => nativeOpened())
    const preflight = vi.fn(async () => draft([task()], 1, { providers: { codex: true, claude: false } }))
    const kernel = createCompanionTaskKernel({
      coalesceMs: 0,
      preflight,
      adapters: { codex: { open: opened } },
      initialConfiguration: { enabled: true, providers: { codex: true, claude: false } }
    })

    expect(kernel.handleEnter({ code: 'eypc-codex-task-next' })).toBe(true)
    expect(preflight).not.toHaveBeenCalled()
    expect(opened).not.toHaveBeenCalled()

    const receipt = kernel.attach({ enabled: true, providers: { codex: true, claude: false } })
    expect(receipt.retained).toBe(false)
    await vi.waitFor(() => expect(preflight).toHaveBeenCalledTimes(1))
    await vi.waitFor(() => expect(kernel.getLatest().complete).toBe(true))
    expect(opened).not.toHaveBeenCalled()
    expect(kernel.handleEnter({ code: 'eypc-codex-task-next' })).toBe(true)
    await vi.waitFor(() => expect(opened).toHaveBeenCalledTimes(1))
  })

  it('publishes coherent revisions once across 100 rapid provider transitions', () => {
    const kernel = createCompanionTaskKernel({
      initialConfiguration: { enabled: true, providers: { codex: true, claude: true } }
    })
    const receipt = kernel.attach({ enabled: true, providers: { codex: true, claude: true } })
    const initial = publishInitialHostSnapshot(kernel, [])
    const published: Array<{ revision: number; phase: string; group: string }> = []
    kernel.onPackage((value: any) => {
      if (!value.complete || value === initial) return
      const row = value.tasks[0]
      published.push({
        revision: value.packageRevision,
        phase: row.phase,
        group: Object.entries(value.views.groups).find(([, keys]) => (keys as string[]).includes(row.key))?.[0] || 'none'
      })
    })

    for (let index = 1; index <= 100; index += 1) {
      const waiting = index % 2 === 0
      kernel.syncPackage({
        lease: receipt.lease,
        draft: draft([task({
          phase: waiting ? 'waiting-input' : 'running',
          cycleTier: waiting ? 'attention' : 'active',
          dynamicGroup: waiting ? 'input' : 'active',
          revisionAt: 100 + index,
          phaseRevision: 100 + index,
          statusEnteredAt: 100 + index,
          causalKey: `turn:${index}`,
          causalReliable: true
        })], index)
      })
    }

    expect(published).toHaveLength(100)
    expect(new Set(published.map((value) => value.revision)).size).toBe(100)
    expect(published.every((value) => value.phase === 'waiting-input' ? value.group === 'input' : value.group === 'active')).toBe(true)
  })

  it('turns 1,000 equivalent observations into complete semantic no-ops', () => {
    const records: Array<Record<string, unknown>> = []
    const opened = vi.fn(async () => nativeOpened())
    const kernel = createCompanionTaskKernel({
      record: (entry: Record<string, unknown>) => records.push(entry),
      adapters: { codex: { open: opened } },
      initialConfiguration: { enabled: true, providers: { codex: true, claude: false } }
    })
    kernel.attach({ enabled: true, providers: { codex: true, claude: false } })
    const publications: number[] = []
    const floatPublications: number[] = []
    kernel.onPackage((value: any) => {
      if (value.complete) publications.push(value.packageRevision)
    })
    kernel.subscribe(0, (value: any) => {
      if (value.complete) floatPublications.push(value.packageRevision)
    })
    const initial = publishInitialHostSnapshot(kernel, [task({ observationGeneration: 1 })])
    const initialTaskRevision = initial.tasks[0].semanticRevision
    const initialPackageRevision = initial.packageRevision
    const consumerDiagnostics = kernel.diagnostics()

    for (let index = 2; index <= 1_001; index += 1) {
      const current = kernel.publishEvidence(draft([task({ observationGeneration: index })], index, {
        producer: 'host-evidence',
        providers: { codex: true, claude: false },
        sourceGenerations: { codex: index, claude: 0 },
        sourceLaneGenerations: {
          codex: { membership: index, activity: index, interaction: index, unread: index, planArtifact: index, metadata: index, topology: index },
          claude: { membership: 0, activity: 0, interaction: 0, unread: 0, planArtifact: 0, metadata: 0, topology: 0 },
          cursor: { membership: 0, activity: 0, interaction: 0, unread: 0, planArtifact: 0, metadata: 0, topology: 0 }
        }
      }))
      expect(current.packageRevision).toBe(initialPackageRevision)
      expect(current.tasks[0].semanticRevision).toBe(initialTaskRevision)
    }

    expect(publications).toEqual([initialPackageRevision])
    expect(floatPublications).toEqual([initialPackageRevision])
    expect(opened).not.toHaveBeenCalled()
    expect(records.filter((entry) => entry.event === 'same-state-no-op')).toHaveLength(1_000)
    expect(records.filter((entry) => entry.level === 'info' && entry.outcome === 'no-op')).toEqual([])
    expect(kernel.diagnostics().navigation).toMatchObject({ dispatched: { codex: 0, claude: 0 } })
    expect(kernel.diagnostics().navigation.syncNoopCount).toBe(consumerDiagnostics.navigation.syncNoopCount)
    expect(kernel.diagnostics().actions.syncNoopCount).toBe(consumerDiagnostics.actions.syncNoopCount)
    kernel.close()
  })

  it('keeps repeated UI focus changes process-private without publishing task packages', () => {
    const kernel = createCompanionTaskKernel({
      initialConfiguration: { enabled: true, providers: { codex: true, claude: false } }
    })
    const receipt = kernel.attach({ enabled: true, providers: { codex: true, claude: false } })
    kernel.syncPackage({
      lease: receipt.lease,
      draft: draft([
        task(),
        task({
          key: 'codex-b',
          actionAlias: 'ct_codex_b_1234567890',
          revisionAt: 101,
          membershipRevision: 101,
          phaseRevision: 101,
          unreadRevision: 101,
          visibilityRevision: 101
        })
      ], 1, { providers: { codex: true, claude: false } })
    })
    const baselineRevision = kernel.getLatest().packageRevision
    const publications: number[] = []
    const stop = kernel.subscribe(baselineRevision, (value: Record<string, any>) => publications.push(value.packageRevision))

    for (let index = 0; index < 100; index += 1) {
      const focusedKey = index % 2 === 0 ? 'codex-a' : 'codex-b'
      const current = kernel.configure({
        lease: receipt.lease,
        enabled: true,
        providers: { codex: true, claude: false },
        focusedKey
      })
      expect(current.focusedKey).toBe(focusedKey)
      expect(current.packageRevision).toBe(baselineRevision)
    }

    expect(publications).toEqual([])
    expect(kernel.getLatest()).toMatchObject({ packageRevision: baselineRevision, focusedKey: 'codex-b' })
    stop()
    kernel.close()
  })

  it('keeps hot dispatch and atomic Main/Float publication inside the accepted latency budgets', async () => {
    const kernel = createCompanionTaskKernel({
      coalesceMs: 0,
      adapters: { codex: { open: async () => nativeOpened() } },
      initialConfiguration: { enabled: true, providers: { codex: true, claude: false } }
    })
    const receipt = kernel.attach({ enabled: true, providers: { codex: true, claude: false } })
    const mainApplied: number[] = []
    const floatApplied: number[] = []
    kernel.onPackage((value: any) => { if (value.complete) mainApplied.push(value.packageRevision) })
    kernel.onPackage((value: any) => { if (value.complete) floatApplied.push(value.packageRevision) })
    const publishStarted = performance.now()
    kernel.syncPackage({ lease: receipt.lease, draft: draft([task()], 1, { providers: { codex: true, claude: false } }) })
    const publishElapsed = performance.now() - publishStarted
    expect(mainApplied.at(-1)).toBe(floatApplied.at(-1))
    expect(publishElapsed).toBeLessThan(50)

    const samples: number[] = []
    for (let index = 0; index < 20; index += 1) {
      const started = performance.now()
      await kernel.dispatch({ action: 'open', key: 'codex-a', source: 'manual' })
      samples.push(performance.now() - started)
    }
    samples.sort((left, right) => left - right)
    expect(samples[Math.floor(samples.length * 0.95)]).toBeLessThan(200)
  })

  it('builds an available-provider cold cache within 1.5 seconds, then opens without another refresh', async () => {
    const kernel = createCompanionTaskKernel({
      coalesceMs: 0,
      preflight: async () => draft([task()], 1, { providers: { codex: true, claude: false } }),
      adapters: { codex: { open: async () => nativeOpened() } },
      initialConfiguration: { enabled: true, providers: { codex: true, claude: false } }
    })
    const started = performance.now()
    kernel.attach({ enabled: true, providers: { codex: true, claude: false } })
    await vi.waitFor(() => expect(kernel.getLatest().complete).toBe(true))
    await expect(kernel.dispatch({ action: 'cycle', direction: 1 })).resolves.toMatchObject({ outcome: 'opened' })
    expect(performance.now() - started).toBeLessThan(1_500)
  })
})

describe('phase sets and lane units stay single-owner', () => {
  const kernelSource = readFileSync(resolve(process.cwd(), 'preload/companion/task-kernel.cjs'), 'utf8')
  const hostSource = readFileSync(resolve(process.cwd(), 'preload/index.js'), 'utf8')

  // A phase set is a product rule — "waiting-approval and waiting-input are one
  // group" is stated in the PRD — so it needs one executable definition. Writing
  // it inline means changing the rule is a search, and a missed site disagrees
  // with its siblings silently.
  it('states each phase set once as a named predicate', () => {
    // The definitions moved to preload/task-phase.cjs when the claude group and
    // the entry needed them too; the Kernel now consumes the same owner rather
    // than being it.
    const phaseSource = readFileSync(resolve(process.cwd(), 'preload/task-phase.cjs'), 'utf8')
    const predicates = ['isLiveTaskPhase', 'isTerminalTaskPhase', 'isAttentionTaskPhase', 'isRetainableTaskPhase']
    for (const predicate of predicates) expect(phaseSource).toContain(`function ${predicate}(phase)`)
    for (const predicate of ['isLiveTaskPhase', 'isTerminalTaskPhase', 'isAttentionTaskPhase']) {
      expect(kernelSource).toContain(predicate)
    }
    expect(kernelSource).not.toContain('isRetainableTaskPhase')
    // Assert against the Kernel body: it may call the predicates but never
    // respell their sets.
    const callSites = kernelSource
    expect(callSites).not.toMatch(/\['running', 'waiting-input'[^\]]*\]\.includes\(/)
    expect(callSites).not.toMatch(/\.phase === 'waiting-input'/)
    expect(callSites).not.toMatch(/=== 'completed' \|\| \w+(\.\w+)* === 'stopped'/)
  })

  // The 2026-08-13 host defect: a counter lane seeded from a wall-clock value
  // can never be overtaken again, so the lane rejects every later generation as
  // stale. `membership` is a timestamp and may use one; the counter lanes may
  // not, and the counter aggregate may not absorb one.
  // The Claude App version gate fails closed on an unlisted version. Two copies
  // agreeing today is discipline, not structure: adding a version to one side
  // alone leaves the archive adapter refusing what the state reader accepts.
  // Same product rule as the Kernel predicates, other side of the bridge. The
  // renderer carries `activityState` where the Kernel carries `phase`, but both
  // spell the waiting values identically, so one predicate owns both.
  it('keeps no inline attention or live phase set in the renderer', () => {
    const files = [
      'src/domain/companionAggregate.ts',
      'src/domain/companionTaskPackage.ts',
      'src/domain/codex.ts',
      'src/domain/claudeCode.ts',
      'src/runtime/codexController.ts'
    ]
    for (const file of files) {
      const source = readFileSync(resolve(process.cwd(), file), 'utf8')
      expect(source, file).not.toMatch(/=== 'waiting-input' \|\| [\w.]+ === 'waiting-approval'/)
      expect(source, file).not.toMatch(/\['running', 'waiting-input', 'waiting-approval'\]/)
    }
    const provider = readFileSync(resolve(process.cwd(), 'src/domain/companionProvider.ts'), 'utf8')
    expect(provider).toContain('export function isCompanionAttentionState(')
    expect(provider).toContain('export function isCompanionLivePhase(')
  })

  // The preload side of the same rule. `preload/task-phase.cjs` owns the phase
  // vocabulary and its groupings; every other preload file asks it. A guard is
  // what keeps that true — the previous convergence was undone once already by
  // new inline literals arriving in files nobody thought to re-check.
  it('states the task phase vocabulary and its groupings exactly once in preload', () => {
    const owner = readFileSync(resolve(process.cwd(), 'preload/task-phase.cjs'), 'utf8')
    expect(owner).toContain('const TASK_PHASES = Object.freeze(')
    for (const predicate of ['isKnownTaskPhase', 'isLiveTaskPhase', 'isTerminalTaskPhase', 'isAttentionTaskPhase', 'isRetainableTaskPhase', 'isSettledTaskPhase']) {
      expect(owner, predicate).toContain(`function ${predicate}(phase) {`)
    }
    const consumers = [
      'preload/index.js',
      'preload/companion/task-kernel.cjs',
      'preload/companion/branch-causality.cjs',
      'preload/claude/code-sessions.cjs',
      'preload/claude/app-state.cjs',
      'preload/claude/events.cjs',
      'preload/claude/archive.cjs'
    ]
    for (const file of consumers) {
      const source = readFileSync(resolve(process.cwd(), file), 'utf8')
      // The vocabulary, "live" and "settled" as inline literals.
      expect(source, file).not.toMatch(/'running', 'waiting-input', 'waiting-approval', 'completed', 'stopped', 'unknown'/)
      expect(source, file).not.toMatch(/\['running', 'waiting-(input|approval)', 'waiting-(input|approval)'\]/)
      expect(source, file).not.toMatch(/\['waiting-input', 'stopped', 'completed'\]/)
      expect(source, file).not.toMatch(/function is(Known|Live|Terminal|Attention|Retainable|Settled)TaskPhase\(/)
    }
  })

  // Two runtimes, one product rule. The bridge cannot share a module across
  // CJS preload and TS renderer, so the guard is that both spell the same
  // membership — a phase added to one side alone would silently fall into the
  // other side's else-branch.
  it('keeps the renderer and preload live-phase predicates in step', () => {
    const owner = readFileSync(resolve(process.cwd(), 'preload/task-phase.cjs'), 'utf8')
    const provider = readFileSync(resolve(process.cwd(), 'src/domain/companionProvider.ts'), 'utf8')
    const members = (source: string, name: string) => {
      const at = source.indexOf(name)
      expect(at, name).toBeGreaterThan(-1)
      const body = source.slice(at, source.indexOf('}', at))
      return [...body.matchAll(/'(running|waiting-input|waiting-approval|completed|stopped|unknown)'/g)].map((m) => m[1]).sort()
    }
    expect(members(owner, 'function isAttentionTaskPhase(')).toEqual(members(provider, 'export function isCompanionAttentionState('))
    // The renderer composes live from attention; the preload owner spells it
    // out. Comparing the difference keeps the composition honest either way.
    expect(members(owner, 'function isLiveTaskPhase(')).toEqual(['running', 'waiting-approval', 'waiting-input'])
    expect(members(provider, 'export function isCompanionLivePhase(')).toEqual(['running'])
    expect(provider).toContain("return value === 'running' || isCompanionAttentionState(value)")
  })

  // "Did the Action start?" is asked on both sides of the bridge — the renderer
  // to report the outcome, the host to decide whether a post-exit restart
  // failed. Same CJS/TS split, same remedy.
  it('keeps the renderer and preload Action start predicates in step', () => {
    const domain = readFileSync(resolve(process.cwd(), 'src/domain/codexEnvironment.ts'), 'utf8')
    const controller = readFileSync(resolve(process.cwd(), 'src/runtime/codexController.ts'), 'utf8')
    const outcomes = (source: string, name: string) => {
      const at = source.indexOf(name)
      expect(at, name).toBeGreaterThan(-1)
      const body = source.slice(at, source.indexOf('}', at))
      return [...body.matchAll(/'(ok|started|running|stopping|confirm-required|rejected|failed)'/g)].map((m) => m[1]).sort()
    }
    // codexActionStartAccepted moved into preload/codex/environment-bridge.cjs
    // under RAW-169, alongside the run-lifecycle logic that calls it.
    const environmentBridge = readFileSync(resolve(process.cwd(), 'preload/codex/environment-bridge.cjs'), 'utf8')
    expect(outcomes(domain, 'export function isCodexActionStartAccepted(')).toEqual(outcomes(environmentBridge, 'function codexActionStartAccepted('))
    for (const [file, source] of [['preload/index.js', hostSource], ['preload/codex/environment-bridge.cjs', environmentBridge], ['src/runtime/codexController.ts', controller]] as const) {
      expect(source, file).not.toMatch(/\['ok', 'started', 'running', 'stopping'\]/)
    }
  })

  it('must not reintroduce a Claude App version admission whitelist', () => {
    const appState = readFileSync(resolve(process.cwd(), 'preload/claude/app-state.cjs'), 'utf8')
    const archive = readFileSync(resolve(process.cwd(), 'preload/claude/archive.cjs'), 'utf8')
    expect(appState).not.toMatch(/SUPPORTED_APP_VERSIONS/)
    expect(archive).not.toMatch(/SUPPORTED_APP_VERSION/)
    expect(archive).not.toContain("require('./app-state.cjs')")
  })

  it('never seeds a counter lane from wall-clock time', () => {
    expect(hostSource).not.toMatch(/sourceLaneGenerations\.\w+\.(phase|unread)\s*=[^\n]*(Date\.now\(\)|readAt)/)
    expect(hostSource).toContain('function companionCounterAggregate(lanes)')
    expect(kernelSource).toContain("lane === 'activity' ? value?.[provider]?.phase")
  })
})

describe('shared evidence reduction and provider traits', () => {
  const kernelSource = readFileSync(resolve(process.cwd(), 'preload/companion/task-kernel.cjs'), 'utf8')

  it('keeps the activity candidate reducer Provider-neutral', () => {
    const start = kernelSource.indexOf('function reduceActivityCandidatesV7(')
    const end = kernelSource.indexOf('\nfunction normalizeEvidenceNode(', start)
    expect(start).toBeGreaterThanOrEqual(0)
    expect(end).toBeGreaterThan(start)
    expect(kernelSource.slice(start, end)).not.toMatch(/\b(?:provider|inferred) === '(codex|claude)'/)
  })

  it('declares a trait row for every registered provider', () => {
    expect(kernelSource).toContain('const PROVIDER_TRAITS = Object.freeze(Object.fromEntries(PROVIDERS.map')
    for (const provider of providerManifest.order as string[]) {
      expect(providerManifest.providers[provider].taskKind).toBeTruthy()
    }
  })

  it('keeps topology relations Provider-neutral instead of branching in traits', () => {
    expect(kernelSource).not.toContain('branchTopology')
    expect(kernelSource).toContain('relationStore')
  })
})

describe('claude evidence line uses the shared causal core', () => {
  // Claude has no fork topology, so it never entered the Codex branch store and
  // therefore never got bidirectional phase admission. The two directions that
  // were hand-written at the task layer covered terminal→running and
  // waiting→terminal only; an older terminal replacing a newer one was free.
  const claudeTask = (overrides: Record<string, unknown> = {}) => task({
    key: 'claude:local_a',
    provider: 'claude',
    kind: 'claude-session',
    actionAlias: 'local_a',
    ...overrides
  })
  const claudeLanes = (generation: number) => ({
    providers: claudeOnlyProviders,
    sourceGenerations: { codex: 0, claude: generation },
    sourceLaneGenerations: {
      codex: { membership: 0, activity: 0, unread: 0 },
      claude: { membership: 0, activity: generation, unread: generation }
    }
  })

  it('refuses an older terminal over a newer terminal at the same revision', () => {
    const kernel = createCompanionTaskKernel({ initialConfiguration: { enabled: true, providers: claudeOnlyProviders } })
    kernel.publishEvidence(draft(
      [claudeTask({ phase: 'completed', phaseRevision: 5, statusEnteredAt: 2_000, revisionAt: 2_000 })],
      1,
      claudeLanes(5)
    ))
    expect(kernel.getPackage().tasks[0].phase).toBe('completed')

    kernel.publishEvidence(draft(
      [claudeTask({ phase: 'stopped', phaseRevision: 5, statusEnteredAt: 1_000, revisionAt: 2_000 })],
      2,
      claudeLanes(5)
    ))
    expect(kernel.getPackage().tasks[0].phase).toBe('completed')
  })

  it('still admits a strictly newer terminal at the same revision', () => {
    const kernel = createCompanionTaskKernel({ initialConfiguration: { enabled: true, providers: claudeOnlyProviders } })
    kernel.publishEvidence(draft(
      [claudeTask({ phase: 'completed', phaseRevision: 5, statusEnteredAt: 1_000, revisionAt: 2_000 })],
      1,
      claudeLanes(5)
    ))
    kernel.publishEvidence(draft(
      [claudeTask({ phase: 'stopped', phaseRevision: 5, statusEnteredAt: 2_000, revisionAt: 2_000 })],
      2,
      claudeLanes(5)
    ))
    expect(kernel.getPackage().tasks[0].phase).toBe('stopped')
  })

  it('keeps refusing a late running observation over a newer terminal', () => {
    const kernel = createCompanionTaskKernel({ initialConfiguration: { enabled: true, providers: claudeOnlyProviders } })
    kernel.publishEvidence(draft(
      [claudeTask({ phase: 'completed', phaseRevision: 5, statusEnteredAt: 2_000, revisionAt: 2_000 })],
      1,
      claudeLanes(5)
    ))
    kernel.publishEvidence(draft(
      [claudeTask({ phase: 'running', phaseRevision: 5, statusEnteredAt: 1_000, revisionAt: 2_000 })],
      2,
      claudeLanes(5)
    ))
    expect(kernel.getPackage().tasks[0].phase).toBe('completed')
  })
})

describe('source lane units', () => {
  // Real 2026-08-13 host regression. `membership` is an observation timestamp
  // while `phase`/`unread` are provider counters. Letting either seed the other
  // — directly, or through the aggregate — pins a lane to ~1.78e12, which no
  // counter can ever overtake, so every later generation is rejected as stale.
  it('never seeds the membership timestamp from the counter aggregate', () => {
    const kernel = createCompanionTaskKernel({ initialConfiguration: { enabled: true, providers: codexOnlyProviders } })
    kernel.publishEvidence(draft([task()], 1, {
      providers: codexOnlyProviders,
      sourceGenerations: { codex: 7, claude: 0 },
      sourceLaneGenerations: {
        codex: { membership: 0, activity: 7, unread: 7 },
        claude: { membership: 0, activity: 0, unread: 0 }
      }
    }))
    expect(kernel.getPackage().sourceLaneGenerations.codex.membership).toBe(0)
    expect(kernel.getPackage().sourceLaneGenerations.codex.activity).toBe(7)
  })

  it('treats an unstated membership lane as unchanged rather than older', () => {
    const kernel = createCompanionTaskKernel({ initialConfiguration: { enabled: true, providers: codexOnlyProviders } })
    kernel.publishEvidence(draft([task()], 1, {
      providers: codexOnlyProviders,
      sourceGenerations: { codex: 1, claude: 0 },
      sourceLaneGenerations: {
        codex: { membership: 1_786_600_000_000, activity: 1, unread: 1 },
        claude: { membership: 0, activity: 0, unread: 0 }
      }
    }))
    expect(kernel.getPackage().tasks).toHaveLength(1)

    // A phase-only push carries no inventory observation at all.
    kernel.publishEvidence(draft([task({ phase: 'completed' })], 2, {
      providers: codexOnlyProviders,
      sourceGenerations: { codex: 2, claude: 0 },
      sourceLaneGenerations: {
        codex: { membership: 0, activity: 2, unread: 2 },
        claude: { membership: 0, activity: 0, unread: 0 }
      }
    }))
    const next = kernel.getPackage()
    expect(next.tasks).toHaveLength(1)
    expect(next.tasks[0].phase).toBe('completed')
    expect(next.sourceLaneGenerations.codex.membership).toBe(1_786_600_000_000)
  })
})

  it('atomically suppresses an intermediate Turn completion while the Goal remains active', () => {
    const kernel = createCompanionTaskKernel({
      initialConfiguration: { enabled: true, providers: { codex: true, claude: false } }
    })
    const receipt = kernel.attach({ enabled: true, providers: { codex: true, claude: false } })
    kernel.syncPackage({
      lease: receipt.lease,
      draft: draft([task({ phase: 'running', unreadKnown: true, unread: true, turnStartedAt: 100 })], 1, {
        providers: { codex: true, claude: false }
      })
    })
    const publications: Array<{ phase: string; unread: boolean; active: number; completedUnread: number }> = []
    const stop = kernel.onPackage((value: Record<string, any>) => {
      if (!value.tasks[0]) return
      publications.push({
        phase: value.tasks[0].phase,
        unread: value.tasks[0].unread === true,
        active: value.views.counts.active,
        completedUnread: value.views.counts.unread
      })
    })

    const branch = (goalStatus: 'active' | 'complete', hasUnreadTurn: boolean) => ({
      ref: 'branch-main-anonymous',
      branchKind: 'main',
      unreadKnown: true,
      hasUnreadTurn,
      status: 'idle',
      statusAuthority: 'connector',
      activeFlags: [],
      lastTurnStatus: 'completed',
      lastTurnEvidence: 'turn-completed',
      activeEvidenceSequence: 1,
      terminalEvidenceSequence: 2,
      turnStartedAt: 100,
      terminalAt: 120,
      idleConfirmed: true,
      goalStatus,
      goalFreshness: 'fresh',
      goalEvidenceSequence: goalStatus === 'active' ? 1 : 3,
      goalUpdatedAt: goalStatus === 'active' ? 90 : 130
    })
    const publish = (generation: number, goalStatus: 'active' | 'complete', hasUnreadTurn: boolean) => (
      publishCodexParentEvidenceV7(kernel, generation, [{
        key: 'codex-a',
        complete: true,
        branches: [branch(goalStatus, hasUnreadTurn)]
      }])
    )
    publish(2, 'active', true)

    expect(kernel.getLatest()).toMatchObject({
      tasks: [{ phase: 'running', unreadKnown: true, unread: true, freshness: 'fresh', terminalAt: 0 }],
      views: { counts: { active: 1, unread: 0 } }
    })
    expect(publications.map((entry) => entry.phase)).not.toContain('completed')
    expect(publications.at(-1)).toMatchObject({ phase: 'running', unread: true, active: 1, completedUnread: 0 })

    publish(3, 'complete', true)
    expect(kernel.getLatest()).toMatchObject({
      tasks: [{ phase: 'completed', unreadKnown: true, unread: true }],
      views: { counts: { active: 0, unread: 1 } }
    })
    const completedUnreadPublicationCount = publications.filter((entry) => entry.phase === 'completed' && entry.unread).length
    publish(4, 'complete', true)
    expect(publications.filter((entry) => entry.phase === 'completed' && entry.unread)).toHaveLength(completedUnreadPublicationCount)

    publish(5, 'complete', false)
    expect(kernel.getLatest()).toMatchObject({
      tasks: [{ phase: 'completed', unreadKnown: true, unread: false }],
      views: { counts: { active: 0, unread: 0 } }
    })
    publish(4, 'complete', true)
    expect(kernel.getLatest().tasks[0]).toMatchObject({ phase: 'completed', unread: false })
    stop()
  })

  it('keeps a current Codex main active despite a historical stopped side', () => {
    const kernel = createCompanionTaskKernel({
      initialConfiguration: { enabled: true, providers: { codex: true, claude: false } }
    })
    const receipt = kernel.attach({ enabled: true, providers: { codex: true, claude: false } })
    kernel.syncPackage({
      lease: receipt.lease,
      draft: draft([task({ phase: 'stopped', idleConfirmed: true })], 1, { providers: { codex: true, claude: false } })
    })

    publishCodexParentEvidenceV7(kernel, 2, [{
        key: 'codex-a',
        complete: true,
        branches: [
          {
            ref: 'branch-main-anonymous',
            status: 'active',
            statusAuthority: 'desktop-live',
            activeFlags: [],
            lastTurnStatus: 'inProgress',
            lastTurnEvidence: 'turn-started',
            activeEvidenceSequence: 12,
            terminalEvidenceSequence: 11,
            idleConfirmed: true
          },
          {
            ref: 'branch-side-anonymous',
            status: 'idle',
            statusAuthority: 'desktop-live',
            activeFlags: [],
            lastTurnStatus: 'interrupted',
            lastTurnEvidence: 'targeted-after-exit',
            activeEvidenceSequence: 10,
            terminalEvidenceSequence: 11,
            idleConfirmed: true
          }
        ]
      }])

    expect(kernel.getPackage()).toMatchObject({
      tasks: [{ key: 'codex-a', phase: 'running', freshness: 'fresh', idleConfirmed: false }],
      views: { counts: { active: 1 }, groups: { active: ['codex-a'], stopped: [] } }
    })
    expect(kernel.getPackage().tasks[0]).toMatchObject({ topology: { mode: 'aggregate', memberCount: 2, liveCount: 1 } })
    expect(kernel.commitArchived({ provider: 'codex', key: 'codex-a', verified: true, membershipRevision: 3 }))
      .toMatchObject({ outcome: 'failed', errorCode: 'active-members' })
    expect(kernel.getPackage().tasks[0]).toMatchObject({ topology: { memberCount: 2, liveCount: 1 } })
  })

  it('keeps a native Codex++ parent running after its last Turn completed while the group is still active', () => {
    const kernel = createCompanionTaskKernel({
      initialConfiguration: { enabled: true, providers: { codex: true, claude: false } }
    })
    const receipt = kernel.attach({ enabled: true, providers: { codex: true, claude: false } })
    kernel.syncPackage({
      lease: receipt.lease,
      draft: draft([task({ phase: 'running' })], 1, { providers: { codex: true, claude: false } })
    })
    publishCodexParentEvidenceV7(kernel, 2, [{
      key: 'codex-a',
      complete: true,
      branches: [{
        ref: 'branch-main-anonymous',
        status: 'active',
        statusAuthority: 'desktop-live',
        activityEvidence: 'activity-event',
        activeFlags: [],
        groupActivityConfirmed: true,
        lastTurnStatus: 'completed',
        lastTurnEvidence: 'turn-completed',
        activeEvidenceSequence: 40,
        terminalEvidenceSequence: 50,
        turnStartedAt: 10,
        terminalAt: 20,
        goalStatus: 'complete',
        goalFreshness: 'fresh',
        goalEvidenceSequence: 45,
        goalUpdatedAt: 18,
        unreadKnown: true,
        hasUnreadTurn: true
      }]
    }])
    expect(kernel.getPackage().tasks[0]).toMatchObject({
      key: 'codex-a',
      phase: 'running',
      unreadKnown: true,
      unread: true,
      codexStatus: { groupActivity: true, main: { turn: 'turn-completed' } }
    })
  })

  it('lets a Claude parent leave running when its hook children go inactive at the same timestamps', () => {
    const kernel = createCompanionTaskKernel({
      initialConfiguration: { enabled: true, providers: { codex: false, claude: true } }
    })
    kernel.attach({ enabled: true, providers: { codex: false, claude: true } })
    const child = { key: 'claude-child-a', active: true, startedAt: 1_000, stoppedAt: 0 }

    publishClaudeSessionEvidenceV7(kernel, 2, {
      phase: 'running',
      turnStartedAt: 1_000,
      lastActivityAt: 1_000,
      children: [child]
    })
    expect(kernel.getPackage().tasks[0]).toMatchObject({
      key: 'claude:local-a',
      phase: 'running',
      topology: { mode: 'aggregate', memberCount: 2, liveCount: 2 }
    })

    publishClaudeSessionEvidenceV7(kernel, 3, {
      phase: 'stopped',
      turnStartedAt: 1_000,
      lastStopAt: 1_000,
      lastActivityAt: 1_000,
      children: [{ ...child, active: false, stoppedAt: 1_000 }]
    })
    expect(kernel.getPackage().tasks[0]).toMatchObject({
      phase: 'stopped',
      topology: { mode: 'aggregate', memberCount: 2, liveCount: 0 }
    })
    expect(kernel.getPackage().views.counts.active).toBe(0)
  })

  it('does not keep a Claude parent running on a delta batch that omits now-inactive children', () => {
    const kernel = createCompanionTaskKernel({
      initialConfiguration: { enabled: true, providers: { codex: false, claude: true } }
    })
    kernel.attach({ enabled: true, providers: { codex: false, claude: true } })

    publishClaudeSessionEvidenceV7(kernel, 2, {
      phase: 'running',
      turnStartedAt: 1_000,
      lastActivityAt: 1_000,
      children: [{ key: 'claude-child-a', active: true, startedAt: 1_000, stoppedAt: 0 }]
    })
    publishClaudeSessionEvidenceV7(kernel, 3, {
      phase: 'stopped',
      turnStartedAt: 1_000,
      lastStopAt: 1_000,
      lastActivityAt: 1_000,
      omitChildren: true,
      topologyComplete: true
    })

    expect(kernel.getPackage().tasks[0]).toMatchObject({
      phase: 'stopped',
      topology: { liveCount: 0 }
    })
    expect(kernel.getPackage().views.counts.active).toBe(0)
  })

  it('keeps Claude children when a later delta is not an exact family snapshot', () => {
    const kernel = createCompanionTaskKernel({
      initialConfiguration: { enabled: true, providers: { codex: false, claude: true } }
    })
    kernel.attach({ enabled: true, providers: { codex: false, claude: true } })

    publishClaudeSessionEvidenceV7(kernel, 2, {
      phase: 'running',
      turnStartedAt: 1_000,
      lastActivityAt: 1_000,
      children: [{ key: 'claude-child-a', active: true, startedAt: 1_000, stoppedAt: 0 }]
    })
    publishClaudeSessionEvidenceV7(kernel, 3, {
      phase: 'stopped',
      turnStartedAt: 1_000,
      lastStopAt: 1_000,
      lastActivityAt: 1_000,
      omitChildren: true,
      topologyComplete: false
    })

    expect(kernel.getPackage().tasks[0]).toMatchObject({
      phase: 'running',
      topology: { liveCount: 1 }
    })
  })

  it.each(['codex', 'claude', 'cursor', 'orca'])('rejects stale %s side removal but accepts a current removal', provider => {
    const providers = { codex: provider === 'codex', claude: provider === 'claude', cursor: provider === 'cursor', orca: provider === 'orca' }
    const kind = provider === 'codex' ? 'codex-thread' : provider === 'claude' ? 'claude-session' : `${provider}-session`
    const sourceGenerations = (generation: number) => Object.fromEntries(Object.keys(providers).map(key => [key, key === provider ? generation : 0]))
    const kernel = createCompanionTaskKernel({ coalesceMs: 0,
      initialConfiguration: { enabled: true, providers } })
    const lease = kernel.attach({ enabled: true, providers }).lease
    const family = `${provider}:side-removal-generation`
    kernel.syncPackage({ lease, draft: draft([
      task({ provider, kind, key: 'main', family, role: 'root', phase: 'completed', unreadKnown: true }),
      task({ provider, key: 'side', family, role: 'child', kind: 'topology-child', phase: 'running', actionAlias: '', standaloneEligible: false })
    ], 2, { providers, sourceGenerations: sourceGenerations(2), relations: [{
      childKey: 'side', parentKey: 'main', provider, family, relation: 'side-thread',
      authority: 'test-exact-identity', exact: true, generation: 2
    }] }) })
    try {
      for (const generation of [1, 3]) {
        const removal: Record<string, any> = draft([], generation === 1 ? 3 : 4, { providers, sourceGenerations: sourceGenerations(generation) })
        removal.evidenceBatches[provider].removedRelationChildKeys = ['side']
        removal.evidenceBatches[provider].channels.membership.removedKeys = ['side']
        const result = kernel.syncPackage({ lease, draft: removal })
        expect(result.tasks).toHaveLength(1)
        expect(result.tasks.find((entry: any) => entry.key === 'main')).toMatchObject({ key: 'main', phase: generation === 1 ? 'running' : 'completed',
          topology: { memberCount: generation === 1 ? 2 : 1 } })
        expect(result.views.counts.active).toBe(generation === 1 ? 1 : 0)
      }
    } finally { kernel.close() }
  })

  it('materializes all-bead Side Chat phase and unread decisions into mutually exclusive canonical views', () => {
    const kernel = createCompanionTaskKernel({
      initialConfiguration: { enabled: true, providers: { codex: true, claude: false } }
    })
    const receipt = kernel.attach({ enabled: true, providers: { codex: true, claude: false } })
    kernel.syncPackage({
      lease: receipt.lease,
      draft: draft([task({ phase: 'completed', unreadKnown: true, unread: false, idleConfirmed: true })], 1, {
        providers: { codex: true, claude: false }
      })
    })
    const completedBranch = (branchKind: 'main' | 'side', hasUnreadTurn = false) => ({
      ref: `branch-${branchKind}-anonymous`,
      branchKind,
      unreadKnown: true,
      hasUnreadTurn,
      status: 'idle',
      statusAuthority: 'desktop-live',
      activeFlags: [],
      lastTurnStatus: 'completed',
      lastTurnEvidence: 'targeted-after-exit',
      terminalEvidenceSequence: 30,
      turnStartedAt: 200,
      terminalAt: 250,
      idleConfirmed: true
    })
    const publish = (generation: number, branches: Record<string, unknown>[]) => (
      publishCodexParentEvidenceV7(kernel, generation, [{ key: 'codex-a', complete: true, branches }])
    )

    publish(2, [
      completedBranch('main'),
      {
        ...completedBranch('side'),
        status: 'active',
        lastTurnStatus: 'inProgress',
        lastTurnEvidence: 'turn-started',
        activeEvidenceSequence: 21,
        terminalEvidenceSequence: 0,
        turnStartedAt: 200,
        idleConfirmed: false
      }
    ])
    expect(kernel.getPackage()).toMatchObject({
      tasks: [{ phase: 'running', unreadKnown: true, unread: false }],
      views: { counts: { active: 1, unread: 0 } }
    })

    publish(3, [completedBranch('main'), completedBranch('side', true)])
    expect(kernel.getPackage()).toMatchObject({
      tasks: [{ phase: 'completed', unreadKnown: true, unread: true }],
      views: { counts: { active: 0, unread: 1 } }
    })

    publish(4, [
      completedBranch('main', true),
      {
        ...completedBranch('side'),
        status: 'active',
        lastTurnStatus: 'inProgress',
        lastTurnEvidence: 'turn-started',
        activeEvidenceSequence: 22,
        terminalEvidenceSequence: 0,
        turnStartedAt: 300,
        idleConfirmed: false
      }
    ])
    expect(kernel.getPackage()).toMatchObject({
      tasks: [{ phase: 'running', unreadKnown: true, unread: true }],
      views: { counts: { active: 1, unread: 0 } }
    })
  })

  it('does not infer a public interaction from branch flags or let transport generation reorder activity', () => {
    const kernel = createCompanionTaskKernel({
      initialConfiguration: { enabled: true, providers: { codex: true, claude: false } }
    })
    const receipt = kernel.attach({ enabled: true, providers: { codex: true, claude: false } })
    kernel.syncPackage({
      lease: receipt.lease,
      draft: draft([task({ phase: 'running' })], 1, { providers: { codex: true, claude: false } })
    })
    const publish = (generation: number, branch: Record<string, unknown>) => (
      publishCodexParentEvidenceV7(kernel, generation, [{ key: 'codex-a', complete: true, branches: [branch] }])
    )

    publish(2, {
      ref: 'branch-main-anonymous',
      branchKind: 'main',
      status: 'active',
      statusAuthority: 'app-server-live',
      activityEvidence: 'activity-event',
      activeFlags: ['waitingOnUserInput'],
      lastTurnStatus: 'inProgress',
      lastTurnEvidence: 'turn-started',
      activeEvidenceSequence: 10,
      turnStartedAt: 200,
      idleConfirmed: false
    })
    expect(kernel.getPackage().tasks[0]).toMatchObject({ phase: 'running' })

    publish(3, {
      ref: 'branch-main-anonymous',
      branchKind: 'main',
      status: 'idle',
      statusAuthority: 'connector',
      activityEvidence: 'initial-snapshot',
      activeFlags: [],
      lastTurnStatus: 'interrupted',
      lastTurnEvidence: 'targeted-after-exit',
      activeEvidenceSequence: 10,
      terminalEvidenceSequence: 11,
      turnStartedAt: 100,
      terminalAt: 150,
      idleConfirmed: true
    })
    expect(kernel.getPackage().tasks[0]).toMatchObject({ phase: 'running' })

    publish(4, {
      ref: 'branch-main-anonymous',
      branchKind: 'main',
      status: 'idle',
      statusAuthority: 'app-server-live',
      activityEvidence: 'activity-event',
      activeFlags: [],
      lastTurnStatus: 'completed',
      lastTurnEvidence: 'turn-completed',
      activeEvidenceSequence: 10,
      terminalEvidenceSequence: 12,
      turnStartedAt: 200,
      terminalAt: 250,
      idleConfirmed: true
    })
    expect(kernel.getPackage().tasks[0]).toMatchObject({ phase: 'completed' })
  })

  it('orders live evidence by Turn epoch in both directions instead of transport generation', () => {
    const kernel = createCompanionTaskKernel({
      initialConfiguration: { enabled: true, providers: { codex: true, claude: false } }
    })
    const receipt = kernel.attach({ enabled: true, providers: { codex: true, claude: false } })
    kernel.syncPackage({
      lease: receipt.lease,
      draft: draft([task({ phase: 'running' })], 1, { providers: { codex: true, claude: false } })
    })
    const publish = (generation: number, branch: Record<string, unknown>) => (
      publishCodexParentEvidenceV7(kernel, generation, [{ key: 'codex-a', complete: true, branches: [branch] }])
    )

    publish(2, {
      ref: 'branch-main-anonymous',
      branchKind: 'main',
      status: 'active',
      statusAuthority: 'app-server-live',
      activityEvidence: 'activity-event',
      activeFlags: ['waitingOnUserInput'],
      lastTurnStatus: 'inProgress',
      lastTurnEvidence: 'turn-started',
      activeEvidenceSequence: 20,
      turnStartedAt: 200,
      waitingSince: 220,
      idleConfirmed: false
    })
    expect(kernel.getPackage().tasks[0]).toMatchObject({ phase: 'running' })

    publish(3, {
      ref: 'branch-main-anonymous',
      branchKind: 'main',
      status: 'active',
      statusAuthority: 'desktop-live',
      activityEvidence: 'activity-event',
      activeFlags: [],
      lastTurnStatus: 'inProgress',
      lastTurnEvidence: 'turn-started',
      activeEvidenceSequence: 10,
      turnStartedAt: 100,
      idleConfirmed: false
    })
    expect(kernel.getPackage().tasks[0]).toMatchObject({ phase: 'running' })

    publish(4, {
      ref: 'branch-main-anonymous',
      branchKind: 'main',
      status: 'active',
      statusAuthority: 'app-server-live',
      activityEvidence: 'activity-event',
      activeFlags: [],
      lastTurnStatus: 'inProgress',
      lastTurnEvidence: 'turn-started',
      activeEvidenceSequence: 30,
      turnStartedAt: 300,
      idleConfirmed: false
    })
    expect(kernel.getPackage().tasks[0]).toMatchObject({ phase: 'running' })

    publish(5, {
      ref: 'branch-main-anonymous',
      branchKind: 'main',
      status: 'idle',
      statusAuthority: 'app-server-live',
      activityEvidence: 'activity-event',
      activeFlags: [],
      lastTurnStatus: 'completed',
      lastTurnEvidence: 'turn-completed',
      activeEvidenceSequence: 30,
      terminalEvidenceSequence: 40,
      turnStartedAt: 300,
      terminalAt: 350,
      idleConfirmed: true
    })
    expect(kernel.getPackage().tasks[0]).toMatchObject({ phase: 'completed' })

    publish(6, {
      ref: 'branch-main-anonymous',
      branchKind: 'main',
      status: 'active',
      statusAuthority: 'desktop-live',
      activityEvidence: 'activity-event',
      activeFlags: [],
      lastTurnStatus: 'inProgress',
      lastTurnEvidence: 'turn-started',
      activeEvidenceSequence: 50,
      turnStartedAt: 200,
      idleConfirmed: false
    })
    expect(kernel.getPackage().tasks[0]).toMatchObject({ phase: 'completed' })

    publish(7, {
      ref: 'branch-main-anonymous',
      branchKind: 'main',
      status: 'active',
      statusAuthority: 'app-server-live',
      activityEvidence: 'activity-event',
      activeFlags: [],
      lastTurnStatus: 'inProgress',
      lastTurnEvidence: 'turn-started',
      activeEvidenceSequence: 60,
      turnStartedAt: 400,
      idleConfirmed: false
    })
    expect(kernel.getPackage().tasks[0]).toMatchObject({ phase: 'running' })
  })

  it('uses real event sequence when a Provider omits comparable Turn timestamps', () => {
    const kernel = createCompanionTaskKernel({
      initialConfiguration: { enabled: true, providers: { codex: true, claude: false } }
    })
    const receipt = kernel.attach({ enabled: true, providers: { codex: true, claude: false } })
    kernel.syncPackage({
      lease: receipt.lease,
      draft: draft([task({ phase: 'running' })], 1, { providers: { codex: true, claude: false } })
    })
    const publish = (generation: number, branch: Record<string, unknown>) => (
      publishCodexParentEvidenceV7(kernel, generation, [{ key: 'codex-a', complete: true, branches: [branch] }])
    )

    publish(2, {
      ref: 'branch-main-anonymous',
      branchKind: 'main',
      status: 'active',
      statusAuthority: 'desktop-live',
      activityEvidence: 'activity-event',
      activeFlags: [],
      lastTurnStatus: 'inProgress',
      lastTurnEvidence: 'turn-started',
      activeEvidenceSequence: 10,
      turnStartedAt: 0,
      idleConfirmed: false
    })
    publish(3, {
      ref: 'branch-main-anonymous',
      branchKind: 'main',
      status: 'idle',
      statusAuthority: 'app-server-live',
      activityEvidence: 'activity-event',
      activeFlags: [],
      lastTurnStatus: 'completed',
      lastTurnEvidence: 'turn-completed',
      activeEvidenceSequence: 10,
      terminalEvidenceSequence: 20,
      turnStartedAt: 0,
      terminalAt: 200,
      idleConfirmed: true
    })
    expect(kernel.getPackage().tasks[0]).toMatchObject({ phase: 'completed' })

    publish(4, {
      ref: 'branch-main-anonymous',
      branchKind: 'main',
      status: 'active',
      statusAuthority: 'app-server-live',
      activityEvidence: 'activity-event',
      activeFlags: [],
      lastTurnStatus: 'inProgress',
      lastTurnEvidence: 'turn-started',
      activeEvidenceSequence: 30,
      turnStartedAt: 0,
      idleConfirmed: false
    })
    expect(kernel.getPackage().tasks[0]).toMatchObject({ phase: 'running' })
  })

  it('merges branch phase, unread and Goal as independent evidence lanes', () => {
    const kernel = createCompanionTaskKernel({
      initialConfiguration: { enabled: true, providers: { codex: true, claude: false } }
    })
    const receipt = kernel.attach({ enabled: true, providers: { codex: true, claude: false } })
    kernel.syncPackage({
      lease: receipt.lease,
      draft: draft([task({ phase: 'running', unreadKnown: false, unread: false })], 1, {
        providers: { codex: true, claude: false }
      })
    })
    const publish = (generation: number, branch: Record<string, unknown>) => (
      publishCodexParentEvidenceV7(kernel, generation, [{ key: 'codex-a', complete: true, branches: [branch] }])
    )
    const live = {
      ref: 'branch-main-anonymous',
      branchKind: 'main',
      status: 'active',
      statusAuthority: 'app-server-live',
      activityEvidence: 'activity-event',
      activeFlags: [],
      lastTurnStatus: 'inProgress',
      lastTurnEvidence: 'turn-started',
      activeEvidenceSequence: 10,
      turnStartedAt: 100,
      idleConfirmed: false
    }

    publish(2, {
      ...live,
      unreadKnown: true,
      hasUnreadTurn: true,
      goalStatus: 'active',
      goalFreshness: 'fresh',
      goalEvidenceSequence: 10,
      goalUpdatedAt: 90
    })
    // Complete Host branch rows carry `unreadKnown: false` when this source
    // has no unread authority. Unknown must abstain instead of erasing the
    // previously observed unread lane.
    publish(3, {
      ...live,
      activeEvidenceSequence: 20,
      unreadKnown: false,
      goalStatus: 'active',
      goalFreshness: 'fresh',
      goalEvidenceSequence: 10,
      goalUpdatedAt: 90
    })
    kernel.syncPackage({
      lease: receipt.lease,
      draft: draft([task({
        phase: 'running',
        unreadKnown: false,
        unread: false,
        observationGeneration: 3
      })], 2, { providers: { codex: true, claude: false } })
    })
    expect(kernel.getPackage().tasks[0]).toMatchObject({ phase: 'running', unreadKnown: true, unread: true })

    const terminal = {
      ...live,
      status: 'idle',
      activeFlags: [],
      lastTurnStatus: 'completed',
      lastTurnEvidence: 'turn-completed',
      activeEvidenceSequence: 20,
      terminalEvidenceSequence: 30,
      terminalAt: 150,
      idleConfirmed: true,
      goalStatus: 'active',
      goalFreshness: 'fresh',
      goalEvidenceSequence: 10,
      goalUpdatedAt: 90
    }
    publish(4, terminal)
    expect(kernel.getPackage().tasks[0]).toMatchObject({ phase: 'running', unreadKnown: true, unread: true })

    publish(5, {
      ...terminal,
      goalStatus: 'complete',
      goalFreshness: 'fresh',
      goalEvidenceSequence: 40,
      goalUpdatedAt: 160
    })
    expect(kernel.getPackage().tasks[0]).toMatchObject({ phase: 'completed', unreadKnown: true, unread: true })
  })

  it('publishes aggregate semantics once and records an anonymous no-op for equivalent evidence', () => {
    const records: Array<Record<string, unknown>> = []
    const kernel = createCompanionTaskKernel({
      record: (entry: Record<string, unknown>) => records.push(entry),
      initialConfiguration: { enabled: true, providers: { codex: true, claude: false } }
    })
    const receipt = kernel.attach({ enabled: true, providers: { codex: true, claude: false } })
    kernel.syncPackage({
      lease: receipt.lease,
      draft: draft([task({ phase: 'completed', unreadKnown: true, unread: false })], 1, {
        providers: { codex: true, claude: false }
      })
    })
    const liveBranches = [{
      ref: 'private-main-ref',
      branchKind: 'main',
      unreadKnown: true,
      hasUnreadTurn: false,
      status: 'active',
      statusAuthority: 'app-server-live',
      activityEvidence: 'activity-event',
      activeFlags: [],
      lastTurnStatus: 'inProgress',
      lastTurnEvidence: 'turn-started',
      activeEvidenceSequence: 2,
      turnStartedAt: 200
    }]
    const publish = (generation: number, branches: Record<string, unknown>[]) => (
      publishCodexParentEvidenceV7(kernel, generation, [{ key: 'codex-a', complete: true, branches }])
    )

    publish(2, liveBranches)
    const runningRevision = kernel.getPackage().packageRevision
    publish(3, liveBranches)
    expect(kernel.getPackage()).toMatchObject({ packageRevision: runningRevision, tasks: [{ phase: 'running' }] })
    expect(records.filter((entry) => entry.event === 'same-state-no-op').at(-1)).toMatchObject({ outcome: 'ignored' })
    expect(JSON.stringify(records)).not.toContain('private-main-ref')

    publish(4, [{
      ...liveBranches[0],
      status: 'idle',
      statusAuthority: 'connector',
      activityEvidence: 'initial-snapshot',
      lastTurnStatus: 'completed',
      lastTurnEvidence: 'turn-completed',
      terminalEvidenceSequence: 4,
      terminalAt: 250,
      idleConfirmed: true
    }])
    expect(kernel.getPackage()).toMatchObject({ packageRevision: runningRevision + 1, tasks: [{ phase: 'completed' }] })
  })

  it('publishes one complete Provider evidence batch as one atomic Kernel revision', () => {
    const kernel = createCompanionTaskKernel({
      initialConfiguration: { enabled: true, providers: { codex: true, claude: false } }
    })
    const receipt = kernel.attach({ enabled: true, providers: { codex: true, claude: false } })
    kernel.syncPackage({
      lease: receipt.lease,
      draft: draft([task({ phase: 'stopped', idleConfirmed: true })], 1, { providers: { codex: true, claude: false } })
    })
    const baselineRevision = kernel.getPackage().packageRevision
    const publications: number[] = []
    const stop = kernel.onPackage((value: Record<string, any>) => publications.push(value.packageRevision))
    const baselinePublicationCount = publications.length

    publishCodexParentEvidenceV7(kernel, 2, [{
        key: 'codex-a',
        complete: true,
        branches: [{
          ref: 'branch-main-anonymous',
          status: 'active',
          statusAuthority: 'app-server-live',
          activityEvidence: 'activity-event',
          activeFlags: [],
          lastTurnStatus: 'inProgress',
          lastTurnEvidence: 'turn-started',
          activeEvidenceSequence: 2,
          terminalEvidenceSequence: 1,
          idleConfirmed: false
        }]
      }])

    expect(kernel.getPackage()).toMatchObject({
      packageRevision: baselineRevision + 1,
      tasks: [{ key: 'codex-a', phase: 'running', idleConfirmed: false }]
    })
    expect(publications.slice(baselinePublicationCount)).toEqual([baselineRevision + 1])
    stop()
  })

  it('rejects one invalid enabled Provider batch atomically without consuming the producer revision', () => {
    const records: Array<Record<string, any>> = []
    const kernel = createCompanionTaskKernel({
      record: (entry: Record<string, any>) => records.push(entry),
      initialConfiguration: { enabled: true, providers: { codex: true, claude: true } }
    })
    const receipt = kernel.attach({ enabled: true, providers: { codex: true, claude: true } })
    const codexStopped = task({ phase: 'stopped', idleConfirmed: true })
    const claudeCompleted = task({
      key: 'claude-b',
      provider: 'claude',
      kind: 'claude-session',
      actionAlias: 'claude:session-b',
      phase: 'completed',
      idleConfirmed: true
    })
    kernel.syncPackage({
      lease: receipt.lease,
      draft: draft([codexStopped, claudeCompleted], 1, { providers: { codex: true, claude: true } })
    })
    const baseline = kernel.getPackage()
    const baselineDiagnostics = kernel.diagnostics()
    const publications: number[] = []
    const stop = kernel.onPackage((value: Record<string, any>) => publications.push(value.packageRevision))
    const baselinePublicationCount = publications.length

    const attempt = draft([
      task({ phase: 'running', phaseRevision: 200, statusEnteredAt: 200, turnStartedAt: 200 }),
      task({
        key: 'claude-b',
        provider: 'claude',
        kind: 'claude-session',
        actionAlias: 'claude:session-b',
        phase: 'running',
        phaseRevision: 200,
        statusEnteredAt: 200,
        turnStartedAt: 200
      })
    ], 2, { providers: { codex: true, claude: true }, producer: 'host-evidence' }) as Record<string, any>
    attempt.evidenceBatches.codex.revision = 'invalid-provider-evidence-batch'

    expect(kernel.publishEvidence(attempt)).toBeNull()
    expect(kernel.getPackage()).toEqual(baseline)
    expect(publications).toHaveLength(baselinePublicationCount)
    expect(kernel.diagnostics()).toMatchObject({
      topologyRevision: baselineDiagnostics.topologyRevision,
      openInteractionCount: baselineDiagnostics.openInteractionCount,
      interactionTombstoneCount: baselineDiagnostics.interactionTombstoneCount
    })
    expect(records.filter((entry) => entry.event === 'provider-evidence-batch').at(-1)).toMatchObject({
      scope: 'task-kernel',
      event: 'provider-evidence-batch',
      outcome: 'rejected',
      code: 'invalid-batch',
      details: { producer: 'host-evidence' }
    })

    attempt.evidenceBatches.codex.revision = 'companion-provider-evidence-batch-v3'
    expect(kernel.publishEvidence(attempt)).not.toBeNull()
    expect(kernel.getPackage().packageRevision).toBe(baseline.packageRevision + 1)
    expect(kernel.getPackage().tasks.map((value: Record<string, any>) => [value.key, value.phase]).sort()).toEqual([
      ['claude-b', 'running'],
      ['codex-a', 'running']
    ])
    expect(publications.slice(baselinePublicationCount)).toEqual([baseline.packageRevision + 1])
    stop()
  })

describe('hand-set phase for an unknown task', () => {
  function harness() {
    const kernel = createCompanionTaskKernel({
      initialConfiguration: { enabled: true, providers: { codex: true, claude: false }, dynamicTaskWindowHours: 1 }
    })
    const receipt = kernel.attach({ enabled: true, providers: { codex: true, claude: false }, dynamicTaskWindowHours: 1 })
    const sync = (value: Record<string, unknown>, revision: number) => kernel.syncPackage({
      lease: receipt.lease,
      draft: draft([task(value)], revision, { providers: { codex: true, claude: false } })
    })
    return { kernel, sync }
  }

  it('stands in for unknown so the row and its group read one phase', () => {
    const { sync } = harness()
    const published = sync({
      phase: 'unknown',
      statusEnteredAt: 100,
      manualPhase: 'running',
      manualPhaseSetAt: 150
    }, 1)
    // The applied phase — not just the icon — is what grouping reads, so the
    // row cannot show one state while sitting in another's group.
    expect(published.tasks[0]).toMatchObject({ phase: 'running', manualPhase: 'running' })
  })

  it('never overrides a phase that real evidence already decided', () => {
    const { sync } = harness()
    expect(sync({
      phase: 'completed',
      statusEnteredAt: 100,
      manualPhase: 'running',
      manualPhaseSetAt: 150
    }, 1).tasks[0]).toMatchObject({ phase: 'completed' })
  })

  it('stops applying once a later unknown episode begins', () => {
    const { sync } = harness()
    expect(sync({
      phase: 'unknown',
      statusEnteredAt: 100,
      manualPhase: 'running',
      manualPhaseSetAt: 150
    }, 1).tasks[0]).toMatchObject({ phase: 'running' })
    // The task left `unknown` and came back: this stretch started after the
    // user chose, so the stale answer must not be resurrected. The phase lane
    // has to advance for the new episode to be accepted at all.
    expect(sync({
      phase: 'unknown',
      statusEnteredAt: 900,
      phaseRevision: 900,
      revisionAt: 900,
      manualPhase: 'running',
      manualPhaseSetAt: 150
    }, 2).tasks[0]).toMatchObject({ phase: 'unknown' })
  })

  it('rejects unknown as a hand-set target', () => {
    const { sync } = harness()
    expect(sync({
      phase: 'unknown',
      statusEnteredAt: 100,
      manualPhase: 'unknown',
      manualPhaseSetAt: 150
    }, 1).tasks[0]).toMatchObject({ phase: 'unknown', manualPhase: '' })
  })

  it('applies exclusive cycle priority to hand-set phases while preserving dedicated entries', () => {
    const kernel = createCompanionTaskKernel({
      now: () => 1_000_000_000,
      initialConfiguration: { enabled: true, providers: { codex: true, claude: false } }
    })
    const receipt = kernel.attach({ enabled: true, providers: { codex: true, claude: false } })
    const phases = ['running', 'waiting-input', 'waiting-approval', 'completed', 'stopped']
    const current = kernel.syncPackage({
      lease: receipt.lease,
      draft: draft(phases.map((phase, index) => task({
        key: `codex-manual-${phase}`,
        phase: 'unknown',
        statusEnteredAt: 100,
        manualPhase: phase,
        manualPhaseSetAt: 150,
        localPin: true,
        kind: 'local-pin',
        dynamicEligible: false,
        lastQuestionAt: 100 - index
      })), 1, { providers: { codex: true, claude: false } })
    })

    const ring = new Set<string>(current.views.cycleKeys)
    const entry = new Set<string>(current.views.attentionKeys.completedUnread)
    // RAW222 selects running alone; hand-set phases still drive the unchanged
    // display groups and dedicated input / parked-pin entry.
    expect([...entry]).toEqual(['codex-manual-completed'])
    expect([...ring]).toEqual(['codex-manual-running'])
    expect(current.views.attentionKeys.input).toEqual([
      'codex-manual-waiting-input', 'codex-manual-waiting-approval'
    ])
    expect(current.views.groups.stopped).toEqual(['codex-manual-stopped'])
    expect(current.views.groups.pinned).toEqual(['codex-manual-completed'])
  })

  it('keeps a hand-set completion separate from verified native unread completions', () => {
    const kernel = createCompanionTaskKernel({
      now: () => 1_000_000_000,
      initialConfiguration: { enabled: true, providers: { codex: true, claude: false } }
    })
    const receipt = kernel.attach({ enabled: true, providers: { codex: true, claude: false } })
    const current = kernel.syncPackage({
      lease: receipt.lease,
      draft: draft([task({
        phase: 'unknown',
        statusEnteredAt: 100,
        manualPhase: 'completed',
        manualPhaseSetAt: 150,
        unread: true,
        unreadKnown: true,
        localPin: true,
        kind: 'local-pin',
        dynamicEligible: false
      })], 1, { providers: { codex: true, claude: false } })
    })

    expect(current.tasks[0]).toMatchObject({ phase: 'completed', canonicalPhase: 'unknown', unread: true, completedUnread: false })
    expect(current.views.groups.pinned).toEqual(['codex-a'])
    expect(current.views.groups.unread).toEqual([])
    expect(current.views.counts.unread).toBe(0)
    expect(current.views.attentionKeys.completedUnread).toEqual(['codex-a'])
    expect(current.views.cycleKeys).toEqual(['codex-a'])
  })
})

describe('per-task phase transition diagnostics', () => {
  const providers = { codex: true, claude: false }

  function attachedKernel() {
    const records: Array<Record<string, any>> = []
    const kernel = createCompanionTaskKernel({
      coalesceMs: 0,
      record: (entry: Record<string, any>) => records.push(entry),
      initialConfiguration: { enabled: true, providers }
    })
    const receipt = kernel.attach({ enabled: true, providers })
    const transitions = () => records.filter((entry) => entry.event === 'phase-transition')
    return { kernel, receipt, records, transitions }
  }

  it('names the flipping task, which an aggregate group count cannot attribute', () => {
    const { kernel, receipt, transitions } = attachedKernel()
    kernel.syncPackage({ lease: receipt.lease, draft: draft([task({ phase: 'running' })], 1, { providers }) })
    // First publish has no previous package to diff against. Membership is not
    // a transition, so it must stay out of the timeline.
    expect(transitions()).toEqual([])

    const published = kernel.syncPackage({
      lease: receipt.lease,
      draft: draft([task({
        phase: 'completed',
        cycleTier: 'none',
        dynamicGroup: 'completed',
        phaseRevision: 200,
        statusEnteredAt: 200,
        terminalAt: 200
      })], 2, { providers })
    })

    expect(published.tasks[0].phase).toBe('completed')
    expect(transitions()).toEqual([expect.objectContaining({
      level: 'info',
      scope: 'task-kernel',
      event: 'phase-transition',
      outcome: 'completed',
      taskRef: 'codex-a',
      packageRevision: published.packageRevision,
      details: expect.objectContaining({
        from: 'running',
        provider: 'codex',
        unread: false,
        forced: false,
        batchNodes: expect.objectContaining({ codex: 1 })
      })
    })])
  })

  it('caps one publish at eight named flips and summarizes the remainder', () => {
    const { kernel, receipt, transitions } = attachedKernel()
    // Zero-padded so the published task order — which is what the cap walks —
    // matches the order these are declared in.
    const keys = Array.from({ length: 11 }, (_, index) => `codex-${String(index).padStart(2, '0')}`)
    const rows = (phase: string, revision: number) => keys.map((key, index) => task({
      key,
      actionAlias: `ct_${key.replace('-', '_')}_1234567890`,
      phase,
      cycleTier: phase === 'running' ? 'active' : 'none',
      dynamicGroup: phase === 'running' ? 'active' : 'completed',
      phaseRevision: revision,
      statusEnteredAt: revision,
      terminalAt: phase === 'running' ? 0 : revision,
      displayOrder: index,
      cycleOrder: index,
      attentionOrder: index
    }))

    kernel.syncPackage({ lease: receipt.lease, draft: draft(rows('running', 100), 1, { providers }) })
    kernel.syncPackage({ lease: receipt.lease, draft: draft(rows('completed', 200), 2, { providers }) })

    const named = transitions().filter((entry) => entry.outcome !== 'overflow')
    expect(named).toHaveLength(8)
    expect(named.map((entry) => entry.taskRef)).toEqual(keys.slice(0, 8))
    // The remainder is counted rather than dropped: a silent cap would read as
    // "only eight tasks moved".
    expect(transitions().filter((entry) => entry.outcome === 'overflow')).toEqual([expect.objectContaining({
      scope: 'task-kernel',
      event: 'phase-transition',
      outcome: 'overflow',
      count: 3
    })])
  })

  it('keeps lastQuestionAt when a later metadata batch sends 0', () => {
    const kernel = createCompanionTaskKernel({
      initialConfiguration: { enabled: true, providers: { codex: false, claude: false, cursor: true } }
    })
    const receipt = kernel.attach({ enabled: true, providers: { codex: false, claude: false, cursor: true } })
    const cursorKey = 'cursor:aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee'
    const cursorTask = (lastQuestionAt: number, revision: number) => task({
      key: cursorKey,
      provider: 'cursor',
      kind: 'cursor-session',
      actionAlias: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
      family: cursorKey,
      phase: 'completed',
      unread: false,
      revisionAt: revision,
      phaseRevision: revision,
      membershipRevision: revision,
      metadataRevision: revision,
      statusEnteredAt: revision,
      lastQuestionAt,
      createdAt: 800
    })
    const lanes = (revision: number) => ({
      providers: { codex: false, claude: false, cursor: true },
      sourceGenerations: { codex: 0, claude: 0, cursor: revision },
      sourceLaneGenerations: {
        codex: { membership: 0, activity: 0, interaction: 0, unread: 0, planArtifact: 0, metadata: 0, topology: 0 },
        claude: { membership: 0, activity: 0, interaction: 0, unread: 0, planArtifact: 0, metadata: 0, topology: 0 },
        cursor: { membership: revision, activity: revision, interaction: 0, unread: revision, planArtifact: 0, metadata: revision, topology: 0 }
      }
    })
    kernel.syncPackage({ lease: receipt.lease, draft: draft([cursorTask(900, 900)], 1, lanes(1)) })
    expect(kernel.getLatest().tasks[0].lastQuestionAt).toBe(900)
    kernel.syncPackage({ lease: receipt.lease, draft: draft([cursorTask(0, 910)], 2, lanes(2)) })
    expect(kernel.getLatest().tasks[0].lastQuestionAt).toBe(900)
  })
})

describe('shortcut opens clear a completion only after read is confirmed', () => {
  const providers = { codex: true, claude: true, cursor: true, orca: true }
  const kinds: Record<string, string> = { codex: 'codex-thread', claude: 'claude-session', cursor: 'cursor-session', orca: 'orca-session' }
  const row = (provider: string, overrides: Record<string, unknown> = {}) => task({
    key: `${provider}-shortcut`, provider, kind: kinds[provider], actionAlias: `${provider}-shortcut`,
    phase: 'completed', unread: true, terminalAt: 100, turnStartedAt: 50, ...overrides
  })
  function setup(open: (target?: any, request?: any) => Promise<any> = async () => ({ outcome: 'dispatched' })) {
    const preflight = vi.fn()
    const kernel = createCompanionTaskKernel({
      adapters: Object.fromEntries(Object.keys(providers).map(provider => [provider, { open }])),
      captureOrcaShortcutCompletion: (paneKey: string) => ({
        paneKey, stateStartedAt: 50, completionId: 'orca-confirmed-turn'
      }),
      preflight, initialConfiguration: { enabled: true, providers }
    })
    const lease = kernel.attach({ enabled: true, providers }).lease
    const publish = (rows: any[], revision = 1) => kernel.syncPackage({ lease, draft: draft(rows, revision, {
      providers, sourceGenerations: { codex: revision, claude: revision, cursor: revision, orca: revision }
    }) })
    return { kernel, publish, preflight }
  }

  it.each(Object.keys(providers))('keeps a dispatched %s completion unread without rereading providers', async provider => {
    const { kernel, publish, preflight } = setup()
    publish([row(provider), row(provider, { key: 'other', actionAlias: 'other' })])
    await Promise.resolve() // settle the attach-triggered initial preflight dispatch
    const readsBeforeOpen = preflight.mock.calls.length
    const result = await kernel.dispatch({ action: 'open', key: `${provider}-shortcut`, source: 'global-shortcut' })
    expect(result).toMatchObject({ outcome: 'dispatched', confirmsRead: false })
    expect(kernel.getLatest().tasks.find((task: any) => task.key === `${provider}-shortcut`)).toMatchObject({ phase: 'completed', unread: true })
    expect(kernel.getLatest().tasks.find((task: any) => task.key === 'other').unread).toBe(true)
    expect(preflight).toHaveBeenCalledTimes(readsBeforeOpen)
    kernel.close()
  })

  it.each(Object.keys(providers))('clears only the confirmed %s completion without rereading providers', async provider => {
    const commit = vi.fn(() => true)
    const { kernel, publish, preflight } = setup(async (_target, request) => {
      if (provider === 'orca' && request?.shortcutCompletion?.completionId === 'orca-confirmed-turn') {
        request.onShortcutView(commit)
      }
      return nativeOpened(true)
    })
    publish([row(provider, provider === 'orca' ? { causalKey: 'orca-confirmed-turn' } : {}), row(provider, { key: 'other', actionAlias: 'other' })])
    await Promise.resolve()
    const readsBeforeOpen = preflight.mock.calls.length
    const result = await kernel.dispatch({ action: 'open', key: `${provider}-shortcut`, source: 'global-shortcut' })
    expect(result).toMatchObject({ outcome: 'opened', confirmsRead: true })
    expect(commit).toHaveBeenCalledTimes(provider === 'orca' ? 1 : 0)
    expect(kernel.getLatest().tasks.find((task: any) => task.key === `${provider}-shortcut`)).toMatchObject({ phase: 'completed', unread: false })
    expect(kernel.getLatest().tasks.find((task: any) => task.key === 'other').unread).toBe(true)
    expect(preflight).toHaveBeenCalledTimes(readsBeforeOpen)
    kernel.close()
  })

  it.each(['missing-identity', 'no-foreground', 'stale-before-commit'])('keeps Orca unread despite a native handoff with %s', async mode => {
    const commit = vi.fn(() => false)
    const { kernel, publish, preflight } = setup(async (_target, request) => {
      if (request?.shortcutCompletion && mode !== 'no-foreground') request.onShortcutView(commit)
      return nativeOpened(true)
    })
    publish([row('orca', mode === 'missing-identity' ? {} : { causalKey: 'orca-confirmed-turn' })])
    await Promise.resolve()
    const reads = preflight.mock.calls.length
    const result = await kernel.dispatch({ action: 'open', key: 'orca-shortcut', source: 'global-shortcut' })
    expect(result).toMatchObject({ outcome: 'opened', confirmsRead: true })
    expect(commit).toHaveBeenCalledTimes(mode === 'stale-before-commit' ? 1 : 0)
    expect(kernel.getLatest().tasks[0]).toMatchObject({ phase: 'completed', unread: true })
    expect(preflight).toHaveBeenCalledTimes(reads)
    kernel.close()
  })

  it.each(['task-cycle', 'manual-quick-jump'])('does not apply local read for an unconfirmed %s entry', async source => {
    const { kernel, publish } = setup()
    publish([row('cursor')])
    await kernel.dispatch({ action: 'open', key: 'cursor-shortcut', source })
    expect(kernel.getLatest().tasks[0].unread).toBe(true)
    kernel.close()
  })

  it.each(['task-cycle', 'manual-quick-jump'])('applies local read for a confirmed %s entry', async source => {
    const { kernel, publish } = setup(async () => nativeOpened(true))
    publish([row('cursor')])
    await kernel.dispatch({ action: 'open', key: 'cursor-shortcut', source })
    expect(kernel.getLatest().tasks[0].unread).toBe(false)
    kernel.close()
  })

  it('clears only the task selected by a confirmed next-task shortcut', async () => {
    const { kernel, publish } = setup(async () => nativeOpened(true))
    publish([row('codex'), row('cursor')])
    const result = await kernel.dispatch({ action: 'cycle', direction: 1, source: 'global-shortcut' })
    expect(result.outcome).toBe('opened')
    expect(kernel.getLatest().tasks.find((task: any) => task.key === result.key).unread).toBe(false)
    expect(kernel.getLatest().tasks.filter((task: any) => task.unread)).toHaveLength(1)
    kernel.close()
  })

  it('keeps a metadata-only/native-unread replay read, but accepts a new running round and completion', async () => {
    const { kernel, publish } = setup(async () => nativeOpened(true))
    publish([row('codex')])
    await kernel.dispatch({ action: 'open', key: 'codex-shortcut', source: 'local-shortcut' })
    publish([row('codex', { revisionAt: 200, unreadRevision: 200, displayOrder: 2 })], 2)
    expect(kernel.getLatest().tasks[0].unread).toBe(false)
    publish([row('codex', { phase: 'running', turnStartedAt: 300, phaseRevision: 300, statusEnteredAt: 300, terminalAt: 0 })], 3)
    expect(kernel.getLatest().tasks[0].phase).toBe('running')
    publish([row('codex', { turnStartedAt: 300, phaseRevision: 400, statusEnteredAt: 400, terminalAt: 400 })], 4)
    expect(kernel.getLatest().tasks[0]).toMatchObject({ phase: 'completed', unread: true })
    kernel.close()
  })

  it.each(['codex', 'claude'])('does not acknowledge a newer %s completion arriving while native open is pending', async provider => {
    let release!: (value: any) => void
    const { kernel, publish } = setup(() => new Promise(resolve => { release = resolve }))
    publish([row(provider)])
    const pending = kernel.dispatch({ action: 'open', key: `${provider}-shortcut`, source: 'global-shortcut' })
    await vi.waitFor(() => expect(release).toBeTypeOf('function'))
    publish([row(provider, { turnStartedAt: 200, phaseRevision: 300, statusEnteredAt: 300, terminalAt: 300 })], 2)
    release(nativeOpened(true))
    await pending
    expect(kernel.getLatest().tasks[0].unread).toBe(true)
    kernel.close()
  })

  it.each(['failed', 'unavailable'])('does not clear unread on %s dispatch', async outcome => {
    const { kernel, publish } = setup(async () => ({ outcome }))
    publish([row('codex')])
    await kernel.dispatch({ action: 'open', key: 'codex-shortcut', source: 'global-shortcut' })
    expect(kernel.getLatest().tasks[0].unread).toBe(true)
    kernel.close()
  })

  it('leaves working tasks unchanged and does not clear the unread shortcut selector on dispatch', async () => {
    const { kernel, publish } = setup()
    publish([row('codex', { phase: 'running', terminalAt: 0 }), row('cursor')])
    await kernel.dispatch({ action: 'open', key: 'codex-shortcut', source: 'global-shortcut' })
    expect(kernel.getLatest().tasks.find((task: any) => task.provider === 'codex')).toMatchObject({ phase: 'running', unread: true })
    await kernel.dispatch({ action: 'open-attention', kind: 'completed-unread', source: 'global-shortcut' })
    expect(kernel.getLatest().tasks.find((task: any) => task.provider === 'cursor').unread).toBe(true)
    kernel.close()
  })

  it('deduplicates one attention operation and retries unread items in the next round', async () => {
    const opened: string[] = []
    const { kernel, publish } = setup(async target => {
      opened.push(target.key)
      return { outcome: 'dispatched', confirmsRead: false }
    })
    publish([row('codex'), row('cursor')])
    const request = { action: 'open-attention', kind: 'completed-unread', source: 'global-shortcut', operationId: 'attention-single-operation' }
    await Promise.all([kernel.dispatch(request), kernel.dispatch(request)])
    expect(opened).toHaveLength(1)
    await kernel.dispatch({ ...request, operationId: 'attention-second-operation' })
    expect(new Set(opened).size).toBe(2)
    await kernel.dispatch({ ...request, operationId: 'attention-third-operation' })
    expect(opened[2]).toBe(opened[0])
    expect(kernel.getLatest().tasks.every((task: any) => task.unread === true)).toBe(true)
    kernel.close()
  })
})

// RAW-222: only the highest nonempty class participates in generic navigation.
describe('exclusive cycle priority', () => {
  it.each([1, -1])('walks one class across providers and drops hidden members immediately (%s)', async direction => {
    const providers = { codex: true, claude: true, cursor: true, orca: true }
    const opened: string[] = []
    const open = async (target: { key: string }) => { opened.push(target.key); return { outcome: 'dispatched' } }
    const kernel = createCompanionTaskKernel({
      adapters: Object.fromEntries(Object.keys(providers).map(provider => [provider, { open }])),
      initialConfiguration: { enabled: true, providers }
    })
    const lease = kernel.attach({ enabled: true, providers }).lease
    const row = (key: string, provider: string, phase: string, extra = {}) => task({
      key, provider, phase, kind: { codex: 'codex-thread', claude: 'claude-session', cursor: 'cursor-session', orca: 'orca-session' }[provider],
      actionAlias: key, lastQuestionAt: 100, ...extra
    })
    const rows = [
      row('run-a', 'codex', 'running', { lastQuestionAt: 400 }),
      row('run-b', 'claude', 'running', { lastQuestionAt: 300, localPin: true }),
      row('input', 'cursor', 'waiting-input', { lastQuestionAt: 900 }),
      row('approval', 'orca', 'waiting-approval', { lastQuestionAt: 800 }),
      row('unread', 'orca', 'completed', { unread: true, terminalAt: 100, lastQuestionAt: 700 }),
      row('continue', 'codex', 'stopped', { lastQuestionAt: 600 }),
      row('plan', 'codex', 'stopped', { planReady: true, planLifecycleRevision: 200, lastQuestionAt: 500, capabilities: { open: true, pause: true, resume: false, executePlan: true, archive: false } }),
      row('read-pin', 'cursor', 'completed', { localPin: true, lastQuestionAt: 1000 }),
      row('read-plain', 'codex', 'completed'),
      row('unknown-pin', 'codex', 'unknown', { localPin: true }),
      row('hidden-running', 'orca', 'running', { hidden: true, lastQuestionAt: 2000 })
    ]
    const hide = async (key: string) => {
      const current = kernel.getLatest().tasks.find((value: any) => value.key === key)
      // Plans retain their existing pause/resume control instead of generic hide.
      if (current.planReady) {
        await expect(kernel.dispatch({ action: 'pause', key, planLifecycleRevision: current.planLifecycleRevision }))
          .resolves.toMatchObject({ outcome: 'paused' })
      } else {
        expect(kernel.setVisibility({ lease, key, revisionAt: current.revisionAt, hidden: true })).not.toBeNull()
      }
    }
    try {
      kernel.syncPackage({ lease, draft: draft(rows, 1, {
        providers, sourceGenerations: { codex: 1, claude: 1, cursor: 1, orca: 1 }
      }) })
      expect(kernel.getLatest().views.counts).toEqual({ active: 2, input: 2, unread: 1 })
      const levels = [['run-a', 'run-b'], ['input', 'approval'], ['unread', 'continue', 'plan'], ['read-pin']]
      for (const level of levels) {
        expect(kernel.getLatest().views.cycleKeys).toEqual(level)
        // Traverse the current level repeatedly; completing a read may remove
        // only that unread member, never admit the next class while peers remain.
        for (let i = 0; i < level.length * 2; i++) {
          const candidates = kernel.getLatest().views.cycleKeys
          const result = await kernel.dispatch({ action: 'cycle', direction, source: 'global-shortcut' })
          expect(result.outcome).toBe('dispatched')
          expect(candidates).toContain(result.key)
          expect(level).toContain(result.key)
        }
        for (const key of level) await hide(key)
      }
      expect(kernel.getLatest().views.cycleKeys).toEqual([])
      await expect(kernel.dispatch({ action: 'cycle', direction })).resolves.toMatchObject({ outcome: 'unavailable' })
      expect(opened).not.toContain('hidden-running')
      expect(opened).not.toContain('read-plain')
      expect(opened).not.toContain('unknown-pin')
    } finally { kernel.close() }
  })

  it('preempts a held unread walk as soon as running reappears, and downgrades when it finishes', async () => {
    const providers = { codex: true, claude: false }
    const open = async () => ({ outcome: 'dispatched' })
    const kernel = createCompanionTaskKernel({ adapters: { codex: { open } }, initialConfiguration: { enabled: true, providers } })
    const lease = kernel.attach({ enabled: true, providers }).lease
    const unread = task({ key: 'unread', actionAlias: 'unread', phase: 'completed', unread: true, terminalAt: 100 })
    const input = task({ key: 'input', actionAlias: 'input', phase: 'waiting-input' })
    const publish = (rows: any[], revision: number) => kernel.syncPackage({ lease, draft: draft(rows, revision, { providers }) })
    try {
      publish([unread], 1)
      await kernel.dispatch({ action: 'cycle', direction: 1 })
      publish([unread, input, task({ key: 'running', actionAlias: 'running', lastQuestionAt: 300 })], 2)
      await expect(kernel.dispatch({ action: 'cycle', direction: 1 })).resolves.toMatchObject({ key: 'running' })
      publish([unread, input, task({ key: 'running', actionAlias: 'running', phase: 'completed', unread: true, phaseRevision: 400, terminalAt: 400 })], 3)
      expect(kernel.getLatest().views.cycleKeys).toEqual(['input'])
      await expect(kernel.dispatch({ action: 'cycle', direction: 1 })).resolves.toMatchObject({ key: 'input' })
    } finally { kernel.close() }
  })
})

describe('attention tail and paired cycle contracts', () => {
  const waiting = (key: string, lastQuestionAt: number) => task({
    key,
    actionAlias: `ct_${key.replace(/[^a-z0-9]/g, '')}_1234567890`,
    phase: 'waiting-input',
    lastQuestionAt,
    statusEnteredAt: lastQuestionAt
  })

  it('settles one attention instance without a second native call after timeout or rejection', async () => {
    let releaseFirst!: (result: Record<string, unknown>) => void
    const opened: string[] = []
    const kernel = createCompanionTaskKernel({
      adapters: { codex: { open: async (target: { key: string }) => {
        opened.push(target.key)
        if (opened.length === 1) return new Promise((resolve) => { releaseFirst = resolve })
        return nativeOpened()
      } } },
      initialConfiguration: { enabled: true, providers: { codex: true, claude: false } }
    })
    const receipt = kernel.attach({ enabled: true, providers: { codex: true, claude: false } })
    kernel.syncPackage({ lease: receipt.lease, draft: draft([
      waiting('codex-a', 300)
    ], 1, { providers: { codex: true, claude: false } }) })
    const first = kernel.dispatch({ action: 'open-attention', kind: 'input', source: 'global-shortcut', operationId: 'attention-first' })
    await vi.waitFor(() => expect(opened).toEqual(['codex-a']))
    const tail = kernel.dispatch({ action: 'open-attention', kind: 'input', source: 'global-shortcut', operationId: 'attention-tail' })
    releaseFirst({ outcome: 'unavailable', errorCode: 'dispatch-unconfirmed', confirmsRead: false })
    await expect(first).resolves.toMatchObject({ outcome: 'unavailable', errorCode: 'dispatch-unconfirmed', operationId: 'attention-first' })
    await expect(tail).resolves.toMatchObject({
      outcome: 'unavailable', errorCode: 'dispatch-unconfirmed', operationId: 'attention-tail', dispatchOperationId: 'attention-first'
    })
    expect(opened).toEqual(['codex-a'])
    const retry = kernel.dispatch({ action: 'open-attention', kind: 'input', source: 'global-shortcut', operationId: 'attention-explicit' })
    await expect(retry).resolves.toMatchObject({ outcome: 'opened', key: 'codex-a', operationId: 'attention-explicit' })
    expect(opened).toEqual(['codex-a', 'codex-a'])
    kernel.close()
  })

  it('retries only the last eligible attention tail after an explicit rejection', async () => {
    let releaseFirst!: (result: Record<string, unknown>) => void
    const opened: string[] = []
    const kernel = createCompanionTaskKernel({
      adapters: { codex: { open: async (target: { key: string }) => {
        opened.push(target.key)
        if (opened.length === 1) return new Promise((resolve) => { releaseFirst = resolve })
        return nativeOpened()
      } } },
      initialConfiguration: { enabled: true, providers: { codex: true, claude: false } }
    })
    const receipt = kernel.attach({ enabled: true, providers: { codex: true, claude: false } })
    kernel.syncPackage({ lease: receipt.lease, draft: draft([
      waiting('codex-a', 300)
    ], 1, { providers: { codex: true, claude: false } }) })
    const first = kernel.dispatch({ action: 'open-attention', kind: 'input', source: 'global-shortcut', operationId: 'reject-first' })
    await vi.waitFor(() => expect(opened).toEqual(['codex-a']))
    const olderTail = kernel.dispatch({ action: 'open-attention', kind: 'input', source: 'global-shortcut', operationId: 'reject-older' })
    const lastTail = kernel.dispatch({ action: 'open-attention', kind: 'input', source: 'global-shortcut', operationId: 'reject-last' })
    releaseFirst({ outcome: 'failed', errorCode: 'open-failed' })
    await expect(first).resolves.toMatchObject({ outcome: 'failed', operationId: 'reject-first' })
    await expect(olderTail).resolves.toMatchObject({ outcome: 'unavailable', errorCode: 'superseded', operationId: 'reject-older' })
    await expect(lastTail).resolves.toMatchObject({ outcome: 'opened', key: 'codex-a', operationId: 'reject-last' })
    expect(opened).toEqual(['codex-a', 'codex-a'])
    kernel.close()
  })

  it('keeps a repeated attention target behind the different target already queued', async () => {
    let releaseFirst!: (result: Record<string, unknown>) => void
    const opened: string[] = []
    const kernel = createCompanionTaskKernel({
      adapters: { codex: { open: async (target: { key: string }) => {
        opened.push(target.key)
        if (opened.length === 1) return new Promise((resolve) => { releaseFirst = resolve })
        return nativeOpened()
      } } },
      initialConfiguration: { enabled: true, providers: { codex: true, claude: false } }
    })
    const receipt = kernel.attach({ enabled: true, providers: { codex: true, claude: false } })
    kernel.syncPackage({ lease: receipt.lease, draft: draft([
      waiting('codex-a', 300), waiting('codex-b', 200)
    ], 1, { providers: { codex: true, claude: false } }) })
    const first = kernel.dispatch({ action: 'open-attention', kind: 'input', source: 'global-shortcut', operationId: 'queue-a' })
    await vi.waitFor(() => expect(opened).toEqual(['codex-a']))
    const middle = kernel.dispatch({ action: 'open-attention', kind: 'input', source: 'global-shortcut', operationId: 'queue-b' })
    const repeated = kernel.dispatch({ action: 'open-attention', kind: 'input', source: 'global-shortcut', operationId: 'queue-a2' })
    releaseFirst({ outcome: 'failed', errorCode: 'open-failed' })
    await expect(first).resolves.toMatchObject({ outcome: 'failed', operationId: 'queue-a' })
    await expect(middle).resolves.toMatchObject({ outcome: 'opened', key: 'codex-b', operationId: 'queue-b' })
    await expect(repeated).resolves.toMatchObject({ outcome: 'opened', key: 'codex-a', operationId: 'queue-a2' })
    expect(opened).toEqual(['codex-a', 'codex-b', 'codex-a'])
    kernel.close()
  })

  it('passes the generated cycle operation id and keeps an empty paired key from selecting another task', async () => {
    const calls: Array<[string, string]> = []
    const opened: string[] = []
    let armed = false
    const kernel = createCompanionTaskKernel({
      getPairedCycleTarget: (source: string, operationId: string) => {
        calls.push([source, operationId])
        return armed ? '' : undefined
      },
      adapters: { codex: { open: async (target: { key: string }) => { opened.push(target.key); return nativeOpened() } } },
      initialConfiguration: { enabled: true, providers: { codex: true, claude: false } }
    })
    const receipt = kernel.attach({ enabled: true, providers: { codex: true, claude: false } })
    kernel.syncPackage({ lease: receipt.lease, draft: draft([
      waiting('codex-a', 300), waiting('codex-b', 200)
    ], 1, { providers: { codex: true, claude: false } }) })
    await expect(kernel.dispatch({ action: 'cycle', direction: 1, source: 'global-shortcut', operationId: 'paired-normal' }))
      .resolves.toMatchObject({ outcome: 'opened', key: 'codex-a', operationId: 'paired-normal' })
    armed = true
    await expect(kernel.dispatch({ action: 'cycle', direction: 1, source: 'global-shortcut', operationId: 'paired-empty' }))
      .resolves.toMatchObject({ outcome: 'unavailable', operationId: 'paired-empty' })
    await expect(kernel.dispatch({ action: 'cycle', direction: 1, source: 'local-shortcut', operationId: 'paired-other' }))
      .resolves.toMatchObject({ outcome: 'opened', key: 'codex-b', operationId: 'paired-other' })
    expect(calls.map(([, operationId]) => operationId)).toEqual(['paired-normal', 'paired-empty'])
    expect(opened).toEqual(['codex-a', 'codex-b'])
    kernel.close()
  })

  it('records main receipt, render and visible states for the current and previous package', () => {
    const records: Array<Record<string, any>> = []
    const kernel = createCompanionTaskKernel({
      record: (entry: Record<string, any>) => records.push(entry),
      initialConfiguration: { enabled: true, providers: { codex: true, claude: false } }
    })
    const receipt = kernel.attach({ enabled: true, providers: { codex: true, claude: false } })
    const publish = (phase: string, generation: number) => kernel.syncPackage({
      lease: receipt.lease,
      draft: draft([
        task({ key: 'codex-a', phase, lastQuestionAt: 300 }),
        waiting('codex-b', 200)
      ], generation, { providers: { codex: true, claude: false } })
    })
    const previous = publish('running', 1)
    const current = publish('completed', 2)
    expect(previous.views.counts.active).toBe(1)
    expect(current.views.counts.active).toBe(0)
    expect(kernel.acknowledge({ consumer: 'main-received', revision: current.packageRevision })).toBe(true)
    expect(kernel.acknowledge({ consumer: 'main-render', revision: current.packageRevision })).toBe(true)
    expect(kernel.acknowledge({
      consumer: 'main-visible', presentation: 'visible', revision: previous.packageRevision, activeCount: 1
    })).toBe(true)
    expect(kernel.acknowledge({
      consumer: 'main-visible', presentation: 'visible', revision: current.packageRevision, activeCount: 0
    })).toBe(true)
    expect(kernel.acknowledge({
      consumer: 'main-visible', presentation: 'visible', revision: current.packageRevision, activeCount: 2
    })).toBe(true)
    expect(kernel.acknowledge({
      consumer: 'main-visible', presentation: 'visible', revision: current.packageRevision,
      counts: { active: 0, input: 2, unread: 0 }
    })).toBe(true)
    expect(kernel.acknowledge({
      consumer: 'main-visible', presentation: 'visible', revision: current.packageRevision,
      countStatus: 'mismatch', activeCount: 'bad'
    })).toBe(true)
    expect(kernel.acknowledge({
      consumer: 'main-visible', presentation: 'visible', revision: current.packageRevision
    })).toBe(true)
    expect(kernel.acknowledge({
      consumer: 'main-visible', presentation: 'not-displayed', revision: current.packageRevision, activeCount: 0
    })).toBe(true)
    expect(kernel.acknowledge({ consumer: 'float', revision: current.packageRevision })).toBe(true)
    expect(kernel.diagnostics().consumerAcknowledgements).toEqual({
      'main-received': current.packageRevision,
      'main-render': current.packageRevision,
      float: current.packageRevision
    })
    expect(records).toEqual(expect.arrayContaining([
      expect.objectContaining({ event: 'main-task-package-ack', outcome: 'received', packageRevision: current.packageRevision }),
      expect.objectContaining({ event: 'main-task-package-ack', outcome: 'applied', packageRevision: current.packageRevision }),
      expect.objectContaining({ event: 'main-task-presented', outcome: 'visible', packageRevision: previous.packageRevision, count: 1 }),
      expect.objectContaining({
        event: 'main-task-presented', outcome: 'mismatch', packageRevision: current.packageRevision,
        details: expect.objectContaining({ countStatus: 'mismatch', activeCount: 2, expected: 0 })
      }),
      expect.objectContaining({
        event: 'main-task-presented', outcome: 'mismatch', packageRevision: current.packageRevision,
        details: expect.objectContaining({ counts: { active: 0, input: 2, unread: 0 }, expectedCounts: { active: 0, input: 1, unread: 0 } })
      }),
      expect.objectContaining({
        event: 'main-task-presented', outcome: 'mismatch',
        details: expect.objectContaining({ countStatus: 'mismatch', expected: 0 })
      }),
      expect.objectContaining({
        event: 'main-task-presented', outcome: 'unconfirmed',
        details: expect.objectContaining({ countStatus: 'unconfirmed', expected: 0 })
      }),
      expect.objectContaining({ event: 'main-task-presented', outcome: 'not-displayed', packageRevision: current.packageRevision })
    ]))
    kernel.close()
  })

})


describe('continue-task backend command', () => {
  function setup(rows: any[], relations: any[] = []) {
    const continueTask = vi.fn(async (_target: Record<string, unknown>, _request: Record<string, unknown>) => ({ outcome: 'executed' }))
    const kernel = createCompanionTaskKernel({ adapters: { codex: { continueTask } },
      initialConfiguration: { enabled: true, providers: { codex: true, claude: false } } })
    kernel.attach({ enabled: true, providers: { codex: true, claude: false } })
    publishInitialHostSnapshot(kernel, rows, relations)
    return { kernel, continueTask }
  }
  const stopped = (extra: any = {}) => task({ phase: 'stopped', capabilities: { open: true, continueTask: true }, ...extra })
  it('settles the exact continue operation and awaits native turn evidence', async () => {
    const { kernel, continueTask } = setup([stopped()])
    const row = kernel.getLatest().tasks[0]
    expect(row.capabilities.continueTask).toBe(true)
    await expect(kernel.dispatchCommand({ revision: 'companion-task-command-v1', operationId: 'continue_fixture_1',
      command: 'continue-task', selector: { key: row.key }, source: 'main', payload: { revisionAt: row.revisionAt } }))
      .resolves.toMatchObject({ outcome: 'executed' })
    expect(continueTask).toHaveBeenCalledOnce()
    expect(continueTask.mock.calls[0]?.[0]).toMatchObject({ key: row.key, revisionAt: row.revisionAt })
    expect(kernel.getLatest().tasks[0]).toMatchObject({ phase: 'stopped', revisionAt: row.revisionAt })
    kernel.close()
  })
  it.each(['revision', 'running', 'completed', 'plan', 'input', 'approval', 'child'])('rejects %s', async (kind) => {
    const extra: any = kind === 'plan' ? { planReady: true, planLifecycleRevision: 200 }
      : kind === 'child' ? { role: 'child', standaloneEligible: true }
      : kind === 'input' ? { phase: 'waiting-input' }
      : kind === 'approval' ? { phase: 'waiting-approval' }
      : kind === 'revision' ? {} : { phase: kind }
    const { kernel, continueTask } = setup([stopped(extra)])
    const row = kernel.getLatest().tasks[0]
    await expect(kernel.dispatch({ action: 'continue-task', key: row?.key || 'codex-a', revisionAt: kind === 'revision' ? 1 : row?.revisionAt }))
      .resolves.toMatchObject({ outcome: 'failed' })
    expect(continueTask).not.toHaveBeenCalled()
    kernel.close()
  })
  it('does not continue a completed root whose child alone is interrupted', async () => {
    const family = 'codex:continue-family'
    const { kernel, continueTask } = setup([
      stopped({ key: 'root', family, phase: 'completed' }),
      stopped({ key: 'child', family, role: 'child' })
    ], [{ childKey: 'child', parentKey: 'root', provider: 'codex', family, relation: 'subagent', authority: 'test-exact-identity', exact: true, generation: 1 }])
    const root = kernel.getLatest().tasks.find((t: any) => t.key === 'root')
    expect(root.capabilities.continueTask).toBe(false)
    await expect(kernel.dispatch({ action: 'continue-task', key: 'root', revisionAt: root.revisionAt })).resolves.toMatchObject({ outcome: 'failed' })
    expect(continueTask).not.toHaveBeenCalled()
    kernel.close()
  })
})

describe('Codex verified continuation and closed-machine history', () => {
  function goalState(status: string, freshness = 'fresh') {
    return {
      threadStatus: status === 'none' ? 'idle' : 'idle',
      groupActivityConfirmed: false,
      submissionPending: false,
      orderedTurnStart: false,
      goal: { status, freshness, observed: true, updatedAt: 0, sequence: 0 }
    }
  }
  function codexNode(input: Record<string, any>) {
    const sequence = Number(input.sequence) || 4
    const candidate = {
      kind: input.kind,
      authority: input.authority || 'terminal',
      exact: input.exact !== false,
      causalKey: input.causalKey ?? 'turn-current',
      causalDomain: input.causalDomain ?? 'scope-a',
      causalSequence: input.causalSequence ?? sequence,
      sequence,
      observedAt: sequence,
      statusEnteredAt: Number(input.statusEnteredAt) || 0,
      turnStartedAt: Number(input.turnStartedAt) || 0,
      terminalAt: Number(input.terminalAt) || 0
    }
    const node = createEvidenceNodeV7({
      provider: 'codex',
      key: input.key || 'codex-a',
      family: input.family || `codex:${input.key || 'codex-a'}`,
      role: input.role === 'child' ? 'child' : 'root',
      causalKey: candidate.causalKey,
      causalDomain: candidate.causalDomain,
      observation: {
        ...candidate,
        candidates: [candidate],
        codexState: input.codexState,
        unreadKnown: true,
        unread: false,
        ...(input.planReady ? { planState: 'available', planSequence: Number(input.planSequence) || 50, planActionable: true, planReason: '' } : {})
      },
      metadata: {
        kind: input.role === 'child' ? 'topology-child' : 'codex-thread',
        actionAlias: input.role === 'child' ? '' : 'ct_codex_a_1234567890',
        revisionAt: sequence,
        membershipRevision: sequence,
        visibilityRevision: sequence,
        metadataRevision: sequence,
        lastQuestionAt: 1_000,
        createdAt: 1_000,
        displayOrder: 0,
        cycleOrder: 0,
        attentionOrder: 0,
        hidden: false,
        idleConfirmed: true,
        localPin: false,
        dynamicEligible: true,
        displayName: 'Kernel task',
        originalTitle: 'Kernel task',
        ...(input.closedMachineRun === true ? { closedMachineRun: true } : {})
      },
      capabilities: input.role === 'child' ? [] : ['open', 'continue-task'],
      standaloneEligible: input.role !== 'child'
    })
    for (const precision of ['turnStartedAtPrecisionMs', 'terminalAtPrecisionMs'] as const) {
      if (input[precision] === 1 || input[precision] === 1000) {
        node.activity[precision] = input[precision]
        for (const item of node.activity.candidates || []) item[precision] = input[precision]
      }
    }
    return node
  }
  function publish(kernel: Record<string, any>, generation: number, nodes: Record<string, any>[], extras: Record<string, any> = {}) {
    const lanes = { membership: generation, activity: generation, interaction: generation, unread: generation, planArtifact: generation, metadata: generation, topology: generation }
    const base = draft([], generation, {
      providers: { codex: true, claude: false },
      sourceGenerations: { codex: generation, claude: 0 },
      sourceLaneGenerations: {
        codex: lanes,
        claude: { membership: 0, activity: 0, interaction: 0, unread: 0, planArtifact: 0, metadata: 0, topology: 0 }
      }
    }) as Record<string, any>
    return kernel.publishEvidence({
      ...base,
      evidenceBatches: {
        ...base.evidenceBatches,
        codex: createEvidenceBatchV7({
          provider: 'codex',
          nodes,
          relations: extras.relations || [],
          interactions: extras.interactions || [],
          interactionSets: extras.interactionSets || [],
          laneGenerations: lanes,
          snapshotLanes: Object.keys(lanes),
          completeLanes: Object.keys(lanes),
          relationsComplete: true,
          health: 'ready'
        })
      }
    })
  }
  function openKernel(dependencies: Record<string, any> = {}) {
    const kernel = createCompanionTaskKernel({
      ...dependencies,
      initialConfiguration: { enabled: true, providers: { codex: true, claude: false } }
    })
    kernel.attach({ enabled: true, providers: { codex: true, claude: false } })
    return kernel
  }

  describe('Codex rollout withdrawal', () => {
    const receipt = { key: 'codex-child:side', causalDomain: 'scope-a', causalKey: 'side-turn', sequence: 17 }
    function liveSide(overrides: Record<string, any> = {}) {
      return codexNode({ ...receipt, role: 'child', kind: 'turn-running', authority: 'live-turn',
        turnStartedAt: 3_000, codexState: { ...goalState('none'), threadStatus: 'active' }, ...overrides })
    }
    function inventorySide(overrides: Record<string, any> = {}) {
      return liveSide({ kind: 'turn-interrupted', authority: 'inventory', exact: false, causalSequence: 0,
        codexState: { ...goalState('none'), threadStatus: 'notLoaded' }, ...overrides })
    }

    it('retains the withdrawn Turn through inconclusive inventory and later deliveries', () => {
      const kernel = openKernel()
      publish(kernel, 1, [liveSide()])
      expect(kernel.withdrawCodexRolloutActivity(receipt)).toBe(true)
      publish(kernel, 2, [inventorySide()])
      publish(kernel, 3, [liveSide({ causalKey: 'older-turn', turnStartedAt: 2_000, sequence: 30 })])
      expect(kernel.getActivityCheckpoint(receipt.key)).toMatchObject({ phase: 'unknown', causalKey: receipt.causalKey })
      publish(kernel, 4, [liveSide({ sequence: 16 })])
      const repeated = liveSide()
      delete repeated.activity.candidates
      publish(kernel, 5, [repeated])
      expect(kernel.getActivityCheckpoint(receipt.key)).toMatchObject({ phase: 'unknown', causalKey: receipt.causalKey })
      publish(kernel, 6, [liveSide({ sequence: 18 })])
      expect(kernel.getActivityCheckpoint(receipt.key)).toMatchObject({ phase: 'running', phaseRevision: 18 })
      expect(kernel.withdrawCodexRolloutActivity(receipt)).toBe(false)
      publish(kernel, 7, [liveSide()])
      expect(kernel.getActivityCheckpoint(receipt.key)).toMatchObject({ phase: 'running', phaseRevision: 18 })
      kernel.close()
    })

    it.each(['before', 'after'])('blocks pending live evidence replayed %s the first membership batch', (position) => {
      const pendingSide = liveSide()
      pendingSide.metadata.partial = true
      const batch = createEvidenceBatchV7({ provider: 'codex', nodes: [pendingSide], laneGenerations: { activity: 7 } })
      const kernel = openKernel({ preparePendingEvidence: () => ({ [position]: [batch] }) })
      const revision = kernel.getLatest().packageRevision
      kernel.withdrawCodexRolloutActivity(receipt)
      expect(kernel.getActivityCheckpoint(receipt.key)).toBeNull()
      expect(kernel.getLatest().packageRevision).toBe(revision)
      publish(kernel, 1, [])
      expect(kernel.getActivityCheckpoint(receipt.key)).toBeNull()
      publish(kernel, 2, [inventorySide()])
      expect(kernel.getActivityCheckpoint(receipt.key)).toMatchObject({ phase: 'unknown' })
      kernel.close()
    })

    it.each(['before', 'after'])('keeps the newer withdrawn Turn when pending evidence arrives %s an older inventory terminal', (position) => {
      const older = liveSide({ kind: 'turn-interrupted', authority: 'terminal', causalKey: 'previous-turn',
        sequence: 12, turnStartedAt: 1_000, terminalAt: 2_000 })
      const pendingSide = liveSide()
      pendingSide.activity.candidates.push(older.activity.candidates[0])
      pendingSide.metadata.partial = true
      const batch = createEvidenceBatchV7({ provider: 'codex', nodes: [pendingSide], laneGenerations: { activity: 7 } })
      const kernel = openKernel({ preparePendingEvidence: () => ({ [position]: [batch] }) })
      kernel.withdrawCodexRolloutActivity(receipt)
      publish(kernel, 1, [older])
      expect(kernel.getActivityCheckpoint(receipt.key)).toMatchObject({ phase: 'unknown', causalKey: receipt.causalKey })
      kernel.close()
    })

    it('keeps an older Turn behind the first inventory observation of a withdrawn member', () => {
      const kernel = openKernel()
      kernel.withdrawCodexRolloutActivity(receipt)
      publish(kernel, 1, [inventorySide()])
      publish(kernel, 2, [liveSide({ causalKey: 'older-turn', turnStartedAt: 2_000 })])
      expect(kernel.getActivityCheckpoint(receipt.key)).toMatchObject({ phase: 'unknown', causalKey: receipt.causalKey })
      publish(kernel, 3, [liveSide({ causalKey: 'next-turn', turnStartedAt: 4_000 })])
      expect(kernel.getActivityCheckpoint(receipt.key)).toMatchObject({ phase: 'running', causalKey: 'next-turn' })
      kernel.close()
    })

    it('preserves the admitted member and its approval when its underlying running Turn is withdrawn', () => {
      const kernel = openKernel()
      const family = 'codex:root'
      const root = codexNode({ key: 'root', family, kind: 'turn-completed', codexState: goalState('none') })
      const side = liveSide({ family })
      const relations = (generation: number) => [{ childKey: receipt.key, parentKey: root.key, provider: 'codex', family,
        relation: 'side-thread', authority: 'test-provider-fixture', exact: true, generation }]
      const request = interaction({ taskKey: receipt.key, branchRef: 'side', kind: 'approval', turnEpoch: 3_000 })
      publish(kernel, 1, [root, side], { relations: relations(1), interactions: [request] })
      expect(kernel.getLatest().tasks[0].phase).toBe('waiting-approval')
      expect(kernel.withdrawCodexRolloutActivity(receipt)).toBe(true)
      const waiting = { phase: 'waiting-approval', topology: { memberCount: 2, attentionCount: 1 },
        codexStatus: { sides: [{ phase: 'waiting-approval', turn: 'unknown', threadStatus: 'notLoaded' }] } }
      expect(kernel.getLatest().tasks[0]).toMatchObject(waiting)
      publish(kernel, 2, [root, side], { relations: relations(2), interactions: [request] })
      expect(kernel.getLatest().tasks[0]).toMatchObject(waiting)
      publish(kernel, 3, [root, inventorySide({ family })], { relations: relations(3),
        interactions: [{ ...request, state: 'resolved', sequence: 101 }] })
      expect(kernel.getLatest().tasks[0]).toMatchObject({ key: root.key, phase: 'completed', freshness: 'verifying',
        topology: { memberCount: 2, liveCount: 0 }, capabilities: { continueTask: false } })
      expect(kernel.getActivityCheckpoint(receipt.key)).toMatchObject({ phase: 'unknown' })
      kernel.close()
    })

    it.each(['first', 'last'])('keeps the withdrawn Turn boundary on admission with an older competing terminal %s', (position) => {
      const kernel = openKernel()
      kernel.withdrawCodexRolloutActivity(receipt)
      const stale = liveSide()
      const inventory = inventorySide({ terminalAt: 3_000 })
      const older = liveSide({ kind: 'turn-interrupted', authority: 'terminal', causalKey: 'previous-turn',
        sequence: 40, turnStartedAt: 1_000, terminalAt: 2_000 })
      const candidates = [stale, inventory].map(node => node.activity.candidates[0])
      const earlier = older.activity.candidates[0]
      stale.activity.candidates = position === 'first' ? [earlier, ...candidates] : [...candidates, earlier]
      publish(kernel, 1, [stale])
      expect(kernel.getActivityCheckpoint(receipt.key)).toMatchObject({ phase: 'unknown', causalKey: receipt.causalKey })
      publish(kernel, 2, [older])
      expect(kernel.getActivityCheckpoint(receipt.key)).toMatchObject({ phase: 'unknown', causalKey: receipt.causalKey })
      publish(kernel, 3, [liveSide({ kind: 'turn-interrupted', authority: 'terminal', sequence: 18, terminalAt: 4_000 })])
      expect(kernel.getActivityCheckpoint(receipt.key)).toMatchObject({ phase: 'stopped', causalKey: receipt.causalKey })
      kernel.close()
    })

    it.each(['first', 'last'])('admits an exact terminal with a withdrawn candidate %s in the same batch', (position) => {
      const kernel = openKernel()
      kernel.withdrawCodexRolloutActivity(receipt)
      const stale = liveSide()
      const terminal = liveSide({ kind: 'turn-completed', authority: 'terminal', sequence: 16, terminalAt: 3_500,
        codexState: goalState('none') })
      const batchNode = position === 'first' ? stale : terminal
      batchNode.activity.candidates.push((position === 'first' ? terminal : stale).activity.candidates[0])
      publish(kernel, 1, [batchNode])
      expect(kernel.getActivityCheckpoint(receipt.key)).toMatchObject({ phase: 'completed', phaseRevision: 16 })
      publish(kernel, 2, [liveSide()])
      expect(kernel.getActivityCheckpoint(receipt.key)).toMatchObject({ phase: 'completed', phaseRevision: 16 })
      publish(kernel, 3, [liveSide({ causalKey: 'next-turn', turnStartedAt: 4_000, sequence: 2 })])
      expect(kernel.getActivityCheckpoint(receipt.key)).toMatchObject({ phase: 'running', causalKey: 'next-turn' })
      kernel.close()
    })

    it('isolates pending withdrawals by member, domain and provider epoch', () => {
      const kernel = openKernel()
      const epoch = kernel.providerEpoch('codex')
      kernel.withdrawCodexRolloutActivity({ ...receipt, epoch })
      const otherKey = 'codex-child:other'
      publish(kernel, 1, [liveSide({ key: otherKey }), liveSide({ causalDomain: 'scope-b' })])
      expect(kernel.getActivityCheckpoint(otherKey)).toMatchObject({ phase: 'running' })
      expect(kernel.getActivityCheckpoint(receipt.key)).toMatchObject({ phase: 'running', causalDomain: 'scope-b' })
      publish(kernel, 2, [])
      kernel.withdrawCodexRolloutActivity({ ...receipt, sequence: 16 })
      publish(kernel, 3, [liveSide()])
      expect(kernel.getActivityCheckpoint(receipt.key)).toMatchObject({ phase: 'unknown' })
      expect(kernel.invalidateProvider('codex')).toBe(true)
      expect(kernel.providerEpoch('codex')).not.toBe(epoch)
      expect(kernel.withdrawCodexRolloutActivity({ ...receipt, epoch })).toBe(false)
      publish(kernel, 4, [liveSide()])
      expect(kernel.getActivityCheckpoint(receipt.key)).toMatchObject({ phase: 'running' })
      kernel.close()
    })
  })

  it.each(['paused', 'blocked'])('continues a %s goal from the same exact completion, including a missing start', (status) => {
    const kernel = openKernel()
    publish(kernel, 1, [codexNode({ kind: 'turn-completed', codexState: goalState(status), turnStartedAt: 0, terminalAt: 0 })])
    expect(kernel.getLatest().tasks[0]).toMatchObject({
      phase: 'stopped', dynamicGroup: 'stopped', capabilities: { continueTask: true }
    })
    expect(JSON.stringify(kernel.getLatest())).not.toContain('PrecisionMs')
    kernel.close()
  })

  it('keeps a confirmed stopped goal without continuing from stale or old proof', () => {
    const kernel = openKernel()
    const withheld = [
      { authority: 'inventory', exact: false, causalKey: '', causalDomain: '', causalSequence: 0 },
      { causalDomain: '' },
      { causalSequence: 0 }
    ]
    withheld.forEach((proof, index) => {
      publish(kernel, index + 1, [codexNode({ kind: 'turn-completed', codexState: goalState('paused'), ...proof })])
      expect(kernel.getLatest().tasks[0]).toMatchObject({ phase: 'stopped', capabilities: { continueTask: false } })
    })
    kernel.close()
    const verifying = openKernel()
    publish(verifying, 1, [codexNode({ kind: 'turn-completed', codexState: goalState('paused', 'verifying') })])
    expect(verifying.getLatest().tasks[0].capabilities.continueTask).not.toBe(true)
    expect(verifying.getLatest().tasks[0].phase).not.toBe('stopped')
    verifying.close()
    const limited = openKernel()
    publish(limited, 1, [codexNode({ kind: 'turn-completed', codexState: goalState('usageLimited') })])
    expect(limited.getLatest().tasks[0]).toMatchObject({ phase: 'stopped', capabilities: { continueTask: false } })
    limited.close()
  })

  it.each(['turn-interrupted', 'turn-failed'])('still continues a restored %s root', (kind) => {
    const kernel = openKernel()
    publish(kernel, 1, [codexNode({ kind, codexState: goalState('none') })])
    expect(kernel.getLatest().tasks[0]).toMatchObject({ phase: 'stopped', capabilities: { continueTask: true } })
    kernel.close()
  })

  it('shows the current Plan when a closed exact machine interruption lags a completed main', () => {
    const kernel = openKernel()
    const family = 'codex:root-a'
    const relation = [{ childKey: 'codex-child:side', parentKey: 'root-a', provider: 'codex', family, relation: 'side-thread', authority: 'test-provider-fixture', exact: true, generation: 1 }]
    publish(kernel, 1, [
      codexNode({ key: 'root-a', family, kind: 'turn-completed', causalKey: 'root-turn', planReady: true, codexState: goalState('none') }),
      codexNode({ key: 'codex-child:side', family, role: 'child', kind: 'turn-interrupted', causalKey: 'side-turn', closedMachineRun: true, codexState: goalState('none') })
    ], { relations: relation })
    expect(kernel.getLatest().tasks).toHaveLength(1)
    expect(kernel.getLatest().tasks[0]).toMatchObject({
      phase: 'completed', planReady: true, topology: { memberCount: 2, liveCount: 0 }
    })
    kernel.close()

    const running = openKernel()
    publish(running, 1, [
      codexNode({ key: 'root-a', family, kind: 'turn-completed', causalKey: 'root-turn', planReady: true, codexState: goalState('none') }),
      codexNode({ key: 'codex-child:side', family, role: 'child', kind: 'turn-running', authority: 'live-turn', causalKey: 'side-live', closedMachineRun: true, codexState: { ...goalState('none'), threadStatus: 'active' } })
    ], { relations: relation })
    expect(running.getLatest().tasks[0]).toMatchObject({ phase: 'running', topology: { liveCount: 1 } })
    running.close()
  })

  it('keeps a cold inventory completion ahead of a confirmed closed machine', () => {
    const kernel = openKernel()
    const family = 'codex:root-a'
    publish(kernel, 1, [
      codexNode({ key: 'root-a', family, kind: 'turn-completed', authority: 'inventory', exact: true, causalKey: 'root-turn', codexState: goalState('none') }),
      codexNode({ key: 'codex-child:side', family, role: 'child', kind: 'turn-interrupted', causalKey: 'side-turn', closedMachineRun: true, codexState: goalState('none') })
    ], {
      relations: [{ childKey: 'codex-child:side', parentKey: 'root-a', provider: 'codex', family, relation: 'side-thread', authority: 'test-provider-fixture', exact: true, generation: 1 }]
    })
    expect(kernel.getLatest().tasks[0]).toMatchObject({ phase: 'completed', topology: { memberCount: 2 } })
    kernel.close()
  })

  it('keeps an exact closed-machine interruption historical without blocking a verified completion', () => {
    const kernel = openKernel()
    const family = 'codex:root-a'
    publish(kernel, 1, [
      codexNode({ key: 'root-a', family, kind: 'turn-completed', causalKey: 'root-turn', codexState: goalState('none') }),
      codexNode({ key: 'codex-child:side', family, role: 'child', kind: 'turn-interrupted', causalKey: 'side-turn', closedMachineRun: true, codexState: goalState('none') })
    ], {
      relations: [{ childKey: 'codex-child:side', parentKey: 'root-a', provider: 'codex', family, relation: 'side-thread', authority: 'test-provider-fixture', exact: true, generation: 1 }]
    })
    expect(kernel.getLatest().tasks).toHaveLength(1)
    expect(kernel.getLatest().tasks[0]).toMatchObject({
      phase: 'completed', capabilities: { continueTask: false }, topology: { memberCount: 2, liveCount: 0 }
    })
    kernel.close()
  })

  it('keeps historical machine and human sides from downgrading a current child', () => {
    const family = 'codex:root-a'
    const relation = (childKey: string, parentKey = 'root-a', generation = 1) => ({
      childKey, parentKey, provider: 'codex', family, relation: 'side-thread', authority: 'test-provider-fixture', exact: true, generation
    })
    const root = () => codexNode({
      key: 'root-a', family, kind: 'turn-completed', causalKey: 'root-turn', turnStartedAt: 10_000, terminalAt: 12_000,
      turnStartedAtPrecisionMs: 1, terminalAtPrecisionMs: 1, codexState: goalState('none')
    })
    const closedMachine = () => {
      const node = codexNode({
        key: 'codex-child:machine-closed', family, role: 'child', kind: 'turn-interrupted', causalKey: 'machine-closed',
        turnStartedAt: 1_000, terminalAt: 2_000, turnStartedAtPrecisionMs: 1, terminalAtPrecisionMs: 1,
        closedMachineRun: true, codexState: goalState('none', 'verifying')
      })
      node.metadata.closedMachineRun = true
      return node
    }
    const openMachine = () => {
      const node = codexNode({
        key: 'codex-child:machine-open', family, role: 'child', kind: 'turn-interrupted', causalKey: 'machine-open',
        turnStartedAt: 3_000, terminalAt: 4_000, turnStartedAtPrecisionMs: 1, terminalAtPrecisionMs: 1,
        codexState: goalState('none', 'verifying')
      })
      node.metadata.closedMachineRun = false
      node.metadata.machineRunCoverageCurrent = false
      node.metadata.machineRunInterruptedAt = 4_000
      return node
    }
    const humanSide = () => {
      const node = codexNode({
        key: 'codex-child:human', family, role: 'child', kind: 'turn-interrupted', causalKey: 'human-turn',
        turnStartedAt: 4_500, terminalAt: 5_000, turnStartedAtPrecisionMs: 1, terminalAtPrecisionMs: 1,
        codexState: goalState('none', 'verifying')
      })
      node.activity.ordinarySideInterruptedAt = 5_000
      node.activity.candidates[0].ordinarySideInterruptedAt = 5_000
      return node
    }
    const history = [closedMachine(), openMachine(), humanSide()]
    const relations = history.map((node) => relation(node.key))
    const running = openKernel()
    const current = codexNode({
      key: 'codex-child:current', family, role: 'child', kind: 'turn-running', authority: 'live-turn', causalKey: 'current-live',
      turnStartedAt: 13_000, turnStartedAtPrecisionMs: 1, codexState: { ...goalState('none'), threadStatus: 'active' }
    })
    const first = publish(running, 1, [root(), ...history, current], { relations: [...relations, relation(current.key)] })
    expect(first.tasks[0]).toMatchObject({
      phase: 'running', capabilities: { continueTask: false }, topology: { memberCount: 5, liveCount: 1 }
    })
    const repeated = publish(running, 2, [root(), ...history, current], { relations: [...relations, relation(current.key, 'root-a', 2)] })
    expect(repeated.packageRevision).toBe(first.packageRevision)
    expect(repeated.publishedAt).toBe(first.publishedAt)
    const diagnosed = running.getCodexDiagnosticMembers(running.getLatest()).get('root-a')
    expect(diagnosed).toHaveLength(5)
    expect(diagnosed.filter((member: { turn?: string }) => member.turn === 'turn-interrupted').length).toBeGreaterThan(0)
    running.close()

    const waiting = openKernel()
    const answer = codexNode({
      key: 'codex-child:current', family, role: 'child', kind: 'turn-running', authority: 'live-turn', causalKey: 'current-live',
      turnStartedAt: 13_000, turnStartedAtPrecisionMs: 1, codexState: { ...goalState('none'), threadStatus: 'active' }
    })
    const request = createInteractionEvidenceV7({
      provider: 'codex', taskKey: answer.key, branchRef: 'child', interactionRef: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
      kind: 'user-input', state: 'opened', sequence: 4, turnEpoch: 13_000, requestSetRevision: 4, authority: 'provider-live', exact: true
    })
    publish(waiting, 1, [root(), ...history, answer], {
      relations: [...relations, relation(answer.key)],
      interactions: [request],
      interactionSets: [createInteractionSetV7({ provider: 'codex', taskKey: answer.key, requestSetRevision: 4, complete: true })]
    })
    expect(waiting.getLatest().tasks[0]).toMatchObject({ phase: 'waiting-input', capabilities: { continueTask: false } })
    waiting.close()

    const ambiguous = openKernel()
    publish(ambiguous, 1, [
      root(),
      codexNode({
        key: 'codex-child:unknown', family, role: 'child', kind: 'unknown', authority: 'unknown', exact: false,
        causalKey: '', causalDomain: '', causalSequence: 0, codexState: goalState('none')
      })
    ], { relations: [relation('codex-child:unknown')] })
    expect(ambiguous.getLatest().tasks[0]).toMatchObject({
      phase: 'completed', freshness: 'verifying', capabilities: { continueTask: false, archive: false }
    })
    const ambiguousSide = ambiguous.getCodexDiagnosticMembers(ambiguous.getLatest()).get('root-a')
      .find((member: { root?: boolean }) => member.root !== true)
    expect(ambiguousSide).toMatchObject({ phase: 'unknown' })
    expect(ambiguousSide.turn).not.toBe('turn-completed')
    ambiguous.close()

    const overlapped = openKernel()
    const coarse = codexNode({
      key: 'codex-child:coarse', family, role: 'child', kind: 'turn-interrupted', causalKey: 'coarse-turn',
      turnStartedAt: 9_000, terminalAt: 10_000, turnStartedAtPrecisionMs: 1000, terminalAtPrecisionMs: 1000,
      codexState: goalState('none')
    })
    coarse.metadata.closedMachineRun = false
    coarse.metadata.machineRunCoverageCurrent = false
    coarse.metadata.machineRunInterruptedAt = 10_000
    coarse.activity.ordinarySideInterruptedAt = 10_000
    coarse.activity.candidates[0].ordinarySideInterruptedAt = 10_000
    const preciseRoot = codexNode({
      key: 'root-a', family, kind: 'turn-completed', causalKey: 'root-turn', turnStartedAt: 10_500, terminalAt: 12_000,
      turnStartedAtPrecisionMs: 1, terminalAtPrecisionMs: 1, codexState: goalState('none')
    })
    publish(overlapped, 1, [preciseRoot, coarse], { relations: [relation(coarse.key)] })
    expect(overlapped.getLatest().tasks[0].phase).toBe('stopped')
    overlapped.close()

    const unresolved = openKernel()
    const coarseAbort = codexNode({
      key: 'codex-child:second', family, role: 'child', kind: 'turn-interrupted', causalKey: 'second-turn',
      turnStartedAt: 100, terminalAt: 100, codexState: goalState('none')
    })
    coarseAbort.activity.ordinarySideInterruptedAt = 20_000
    coarseAbort.activity.candidates[0].ordinarySideInterruptedAt = 20_000
    const subsecondRoot = codexNode({
      key: 'root-a', family, kind: 'turn-completed', causalKey: 'root-turn', turnStartedAt: 20_050, terminalAt: 20_100,
      turnStartedAtPrecisionMs: 1, terminalAtPrecisionMs: 1, codexState: goalState('none')
    })
    publish(unresolved, 1, [subsecondRoot, coarseAbort], { relations: [relation(coarseAbort.key)] })
    expect(unresolved.getLatest().tasks[0].phase).toBe('stopped')
    unresolved.close()

    const moved = openKernel()
    const child = codexNode({
      key: 'codex-child:current', family, role: 'child', kind: 'turn-running', authority: 'live-turn', causalKey: 'current-live',
      turnStartedAt: 13_000, turnStartedAtPrecisionMs: 1, codexState: { ...goalState('none'), threadStatus: 'active' }
    })
    const other = codexNode({
      key: 'root-b', family, kind: 'turn-completed', causalKey: 'root-b-turn',
      turnStartedAt: 10_000, terminalAt: 12_000, turnStartedAtPrecisionMs: 1, terminalAtPrecisionMs: 1, codexState: goalState('none')
    })
    publish(moved, 1, [root(), other, child], { relations: [relation(child.key)] })
    expect(moved.getLatest().tasks.find((task: { key: string }) => task.key === 'root-a').phase).toBe('running')
    expect(moved.getLatest().tasks.find((task: { key: string }) => task.key === 'root-b').phase).toBe('completed')
    publish(moved, 2, [root(), other, child], { relations: [relation(child.key, 'root-b', 2)] })
    expect(moved.getLatest().tasks.find((task: { key: string }) => task.key === 'root-a').phase).toBe('completed')
    expect(moved.getLatest().tasks.find((task: { key: string }) => task.key === 'root-b').phase).toBe('running')
    moved.close()
  })


  it('retains a verified completed root when historical side evidence is missing', () => {
    const family = 'codex:root-a'
    const relation = (childKey: string) => [{
      childKey, parentKey: 'root-a', provider: 'codex', family, relation: 'side-thread',
      authority: 'test-provider-fixture', exact: true, generation: 1
    }]
    const verifiedRoot = () => codexNode({
      key: 'root-a', family, kind: 'turn-completed', causalKey: 'root-turn',
      turnStartedAt: 10_000, terminalAt: 12_000, turnStartedAtPrecisionMs: 1, terminalAtPrecisionMs: 1,
      codexState: goalState('none')
    })
    const missing = openKernel()
    const gap = codexNode({
      key: 'codex-child:gap', family, role: 'child', kind: 'turn-interrupted', causalKey: 'gap-turn',
      turnStartedAt: 1_000, terminalAt: 2_000, turnStartedAtPrecisionMs: 1, terminalAtPrecisionMs: 1,
      codexState: goalState('none', 'verifying')
    })
    publish(missing, 1, [verifiedRoot(), gap], { relations: relation(gap.key) })
    expect(missing.getLatest().tasks[0]).toMatchObject({
      phase: 'completed', freshness: 'verifying', terminalAt: 12_000,
      capabilities: { continueTask: false, archive: false }, topology: { memberCount: 2, liveCount: 0 }
    })
    const side = missing.getCodexDiagnosticMembers(missing.getLatest()).get('root-a')
      .find((member: { root?: boolean }) => member.root !== true)
    expect(side).toMatchObject({ phase: 'unknown', turn: 'turn-interrupted' })
    expect(side.turn).not.toBe('turn-completed')
    missing.close()

    const running = openKernel()
    const current = codexNode({
      key: 'codex-child:current', family, role: 'child', kind: 'turn-running', authority: 'live-turn',
      causalKey: 'current-live', turnStartedAt: 13_000, turnStartedAtPrecisionMs: 1,
      codexState: { ...goalState('none'), threadStatus: 'active' }
    })
    publish(running, 1, [verifiedRoot(), current], { relations: relation(current.key) })
    expect(running.getLatest().tasks[0].phase).toBe('running')
    running.close()

    const waiting = openKernel()
    const request = createInteractionEvidenceV7({
      provider: 'codex', taskKey: current.key, branchRef: 'child', interactionRef: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
      kind: 'user-input', state: 'opened', sequence: 4, turnEpoch: 13_000, requestSetRevision: 4,
      authority: 'provider-live', exact: true
    })
    publish(waiting, 1, [verifiedRoot(), current], {
      relations: relation(current.key),
      interactions: [request],
      interactionSets: [createInteractionSetV7({ provider: 'codex', taskKey: current.key, requestSetRevision: 4, complete: true })]
    })
    expect(waiting.getLatest().tasks[0].phase).toBe('waiting-input')
    waiting.close()

    const stopped = openKernel()
    const explicit = codexNode({
      key: 'codex-child:now', family, role: 'child', kind: 'turn-interrupted', causalKey: 'now-turn',
      turnStartedAt: 13_000, terminalAt: 14_000, turnStartedAtPrecisionMs: 1, terminalAtPrecisionMs: 1,
      codexState: goalState('none')
    })
    publish(stopped, 1, [verifiedRoot(), explicit], { relations: relation(explicit.key) })
    expect(stopped.getLatest().tasks[0].phase).toBe('stopped')
    stopped.close()
  })

  it('does not let a closed flag hide live work, requests, or invent completion', () => {
    const family = 'codex:root-a'
    const relation = [{ childKey: 'codex-child:side', parentKey: 'root-a', provider: 'codex', family, relation: 'side-thread', authority: 'test-provider-fixture', exact: true, generation: 1 }]
    const live = openKernel()
    publish(live, 1, [
      codexNode({ key: 'root-a', family, kind: 'turn-running', authority: 'live-turn', codexState: { ...goalState('none'), threadStatus: 'active' } }),
      codexNode({ key: 'codex-child:side', family, role: 'child', kind: 'unknown', authority: 'unknown', exact: false, causalKey: '', causalDomain: '', causalSequence: 0, closedMachineRun: true, codexState: goalState('none') })
    ], { relations: relation })
    expect(live.getLatest().tasks[0]).toMatchObject({ phase: 'running', topology: { memberCount: 2, liveCount: 1 } })
    live.close()

    const mismatched = openKernel()
    publish(mismatched, 1, [
      codexNode({ key: 'root-a', family, kind: 'turn-completed', causalKey: 'root-turn', codexState: goalState('none') }),
      codexNode({ key: 'codex-child:side', family, role: 'child', kind: 'turn-failed', causalKey: 'side-turn', closedMachineRun: true, codexState: goalState('none') })
    ], { relations: relation })
    expect(mismatched.getLatest().tasks[0].phase).toBe('stopped')
    mismatched.close()

    const requested = openKernel()
    const interaction = createInteractionEvidenceV7({
      provider: 'codex', taskKey: 'codex-child:side', branchRef: 'child', interactionRef: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
      kind: 'user-input', state: 'opened', sequence: 4, turnEpoch: 0, requestSetRevision: 4, authority: 'provider-live', exact: true
    })
    publish(requested, 1, [
      codexNode({ key: 'root-a', family, kind: 'turn-completed', causalKey: 'root-turn', codexState: goalState('none') }),
      codexNode({ key: 'codex-child:side', family, role: 'child', kind: 'turn-interrupted', causalKey: 'side-turn', closedMachineRun: true, codexState: goalState('none') })
    ], {
      relations: relation,
      interactions: [interaction],
      interactionSets: [createInteractionSetV7({ provider: 'codex', taskKey: 'codex-child:side', requestSetRevision: 4, complete: true })]
    })
    expect(requested.getLatest().tasks[0].phase).toBe('waiting-input')
    requested.close()
  })

  it('uses explicit 1ms and 1000ms precision when ordering private turns', () => {
    const kernel = openKernel()
    const coarse = codexNode({
      kind: 'turn-completed', causalKey: 'turn-a', sequence: 2, turnStartedAt: 5_000_000, terminalAt: 5_000_000,
      turnStartedAtPrecisionMs: 1000, terminalAtPrecisionMs: 1000, codexState: goalState('none')
    })
    const insideSecond = codexNode({
      kind: 'turn-completed', causalKey: 'turn-b', sequence: 3, turnStartedAt: 5_000_500, terminalAt: 5_000_500,
      turnStartedAtPrecisionMs: 1, terminalAtPrecisionMs: 1, codexState: goalState('none')
    })
    coarse.activity.candidates.push(insideSecond.activity.candidates[0])
    publish(kernel, 1, [coarse])
    expect(kernel.getLatest().tasks[0].turnStartedAt).toBe(5_000_000)
    publish(kernel, 2, [insideSecond])
    expect(kernel.getLatest().tasks[0].turnStartedAt).toBe(5_000_000)
    publish(kernel, 3, [codexNode({
      kind: 'turn-completed', causalKey: 'turn-c', sequence: 4, turnStartedAt: 5_001_000, terminalAt: 5_001_000,
      turnStartedAtPrecisionMs: 1, terminalAtPrecisionMs: 1, codexState: goalState('none')
    })])
    expect(kernel.getLatest().tasks[0].turnStartedAt).toBe(5_001_000)

    const point = openKernel()
    const unlabeled = codexNode({
      kind: 'turn-completed', causalKey: 'turn-a', sequence: 2, turnStartedAt: 5_000_000, terminalAt: 5_000_000,
      codexState: goalState('none')
    })
    unlabeled.activity.turnStartedAtPrecisionMs = 500
    unlabeled.activity.terminalAtPrecisionMs = 500
    unlabeled.activity.candidates[0].turnStartedAtPrecisionMs = 500
    unlabeled.activity.candidates[0].terminalAtPrecisionMs = 500
    publish(point, 1, [unlabeled])
    publish(point, 2, [codexNode({
      kind: 'turn-completed', causalKey: 'turn-b', sequence: 3, turnStartedAt: 5_000_500, terminalAt: 5_000_500,
      turnStartedAtPrecisionMs: 1, terminalAtPrecisionMs: 1, codexState: goalState('none')
    })])
    expect(point.getLatest().tasks[0].turnStartedAt).toBe(5_000_500)
    expect(JSON.stringify(kernel.getLatest())).not.toContain('PrecisionMs')
    expect(JSON.stringify(point.getLatest())).not.toContain('PrecisionMs')
    point.close()
    kernel.close()
  })
})

describe('root visibility diagnostic', () => {
  it('records effective in-memory visibility fields only on semantic changes with anonymous refs', () => {
    const events: any[] = []
    const kernel = createCompanionTaskKernel({ record: (event: any) => events.push(event),
      diagnosticTaskRef: () => 'anonymous-root', initialConfiguration: { dynamicTaskWindowHours: 36 } })
    const config = { enabled: true, providers: { codex: true, claude: false }, dynamicTaskWindowHours: 36 }
    const { lease } = kernel.attach(config)
    const input = draft([task({ key: 'private-root', phase: 'stopped', providerPin: true })], 1, { providers: config.providers })
    kernel.syncPackage({ lease, draft: input })
    const states = () => events.filter(e => e.event === 'root-state-resolution')
    expect(states()).toHaveLength(1)
    expect(states()[0]).toMatchObject({ taskRef: 'anonymous-root', details: {
      dynamicWindowHours: 36, hidden: false, paused: false, localPin: false, providerPin: true,
      visibilityAnchor: 100, dynamicEligible: true, dynamicGroup: 'stopped'
    } })
    expect(JSON.stringify(states())).not.toContain('private-root')
    kernel.syncPackage({ lease, draft: input })
    expect(states()).toHaveLength(1)
    kernel.configure({ lease, ...config, dynamicTaskWindowHours: 24 })
    expect(states()).toHaveLength(2)
    expect(states()[1].details.dynamicWindowHours).toBe(24)
    kernel.configure({ lease, ...config, dynamicTaskWindowHours: 24 })
    expect(states()).toHaveLength(2)
    kernel.setVisibility({ lease, key: 'private-root', revisionAt: 100, hidden: true })
    expect(states()).toHaveLength(3)
    expect(states()[2].details.hidden).toBe(true)
    kernel.setLocalPin({ lease, key: 'private-root', revisionAt: 100, localPin: true })
    expect(states()).toHaveLength(4)
    expect(states()[3].details.localPin).toBe(true)
    kernel.close()
  })
})

describe('stopped dynamic window exemption', () => {
  function setup(extra: Record<string, unknown> = {}) {
    const now = 400 * 24 * 60 * 60 * 1_000
    const config = { enabled: true, providers: { codex: true, claude: false }, dynamicTaskWindowHours: 72 }
    const kernel = createCompanionTaskKernel({ now: () => now, initialConfiguration: config, persistPlanPause: () => true })
    const { lease } = kernel.attach(config)
    kernel.publishEvidence(draft([task({ phase: 'stopped', unread: false, ...extra })], 1, { providers: config.providers }))
    return { kernel, lease }
  }
  it('keeps an old interrupted task visible and cycle reachable without changing its phase or eligibility', () => {
    const { kernel } = setup()
    expect(kernel.getLatest().tasks[0]).toMatchObject({ phase: 'stopped', dynamicEligible: false, dynamicGroup: 'stopped', cycleTier: 'unread' })
    expect(kernel.getLatest().views.groups.stopped).toEqual(['codex-a'])
    expect(kernel.getLatest().views.cycleKeys).toContain('codex-a')
    kernel.close()
  })
  it('still excludes a hidden stopped task and restores it without renewing activity', () => {
    const { kernel, lease } = setup({ hidden: true })
    expect(kernel.getLatest().tasks[0]).toMatchObject({ phase: 'stopped', dynamicEligible: false, dynamicGroup: 'none', cycleTier: 'none' })
    expect(kernel.getLatest().views.cycleKeys).toEqual([])
    kernel.setVisibility({ lease, key: 'codex-a', revisionAt: 100, hidden: false })
    expect(kernel.getLatest().tasks[0]).toMatchObject({ phase: 'stopped', dynamicEligible: false, dynamicGroup: 'stopped', cycleTier: 'unread' })
    kernel.close()
  })
  it('still excludes a paused stopped Plan', async () => {
    const { kernel } = setup({ planReady: true, planLifecycleRevision: 200 })
    await expect(kernel.dispatch({ action: 'pause', key: 'codex-a', planLifecycleRevision: 200 })).resolves.toMatchObject({ outcome: 'paused' })
    expect(kernel.getLatest().tasks[0]).toMatchObject({ phase: 'stopped', paused: true, dynamicGroup: 'none', cycleTier: 'none' })
    expect(kernel.getLatest().views.cycleKeys).toEqual([])
    kernel.close()
  })
  it.each(['completed', 'running'])('retains the activity window for ordinary %s tasks', (phase) => {
    const { kernel } = setup({ phase })
    expect(kernel.getLatest().tasks[0]).toMatchObject({ phase, dynamicEligible: false, dynamicGroup: 'none', cycleTier: 'none' })
    expect(kernel.getLatest().views.cycleKeys).toEqual([])
    kernel.close()
  })
})

describe('dynamic window default one week', () => {
  it.each([[undefined, 168], [72, 72], [1000, 720]])('retains explicit hours %s and the original upper bound', (hours, expected) => {
    const records: any[] = []
    const kernel = createCompanionTaskKernel({ record: (event: any) => records.push(event),
      initialConfiguration: { dynamicTaskWindowHours: hours } })
    const { lease } = kernel.attach({ enabled: true, providers: { codex: true, claude: false } })
    kernel.syncPackage({ lease, draft: draft([task()], 1, { providers: { codex: true, claude: false } }) })
    expect(records.filter(e => e.event === 'root-state-resolution').at(-1).details.dynamicWindowHours).toBe(expected)
    kernel.configure({ lease, enabled: true, providers: { codex: true, claude: false }, dynamicTaskWindowHours: 72 })
    expect(records.filter(e => e.event === 'root-state-resolution').at(-1).details.dynamicWindowHours).toBe(72)
    kernel.close()
  })
})

describe('host no-op publication', () => {
  const providers = codexOnlyProviders
  const delta = (row: Record<string, any>, revision: number, generation: number) => {
    const input = draft([row], revision, {
      providers, sourceGenerations: { codex: generation },
      sourceLaneGenerations: { codex: { activity: generation, unread: generation } }
    })
    input.evidenceBatches.codex.nodes[0].metadata.partial = true
    return input
  }

  it('reuses projections when only Codex watermarks advance and accepts a later real change', () => {
    const records: Array<Record<string, unknown>> = []
    const kernel = createCompanionTaskKernel({
      initialConfiguration: { enabled: true, providers }, record: (entry: Record<string, unknown>) => records.push(entry)
    })
    try {
      const first = publishInitialHostSnapshot(kernel, [task(), task({ key: 'cold' })])
      const hot = task()
      kernel.publishEvidence(delta(hot, 2, 2))
      records.length = 0
      for (let n = 3; n <= 16; n++) {
        const pkg = kernel.publishEvidence(delta(hot, n, n))
        expect(pkg.sourceLaneGenerations.codex.activity).toBe(n)
        expect(pkg.packageRevision).toBe(first.packageRevision)
        expect(pkg.tasks).toBe(first.tasks)
      }
      expect(records.filter(e => e.event === 'same-state-no-op' && e.cache === 'projection-reused')).toHaveLength(14)
      const end = task({ phase: 'completed', phaseRevision: 200, terminalAt: 200, unread: true })
      expect(kernel.publishEvidence(delta(end, 17, 12)).packageRevision).toBe(first.packageRevision)
      expect(kernel.getActivityCheckpoint(hot.key).phase).toBe('running')
      const advanced = kernel.publishEvidence(delta(end, 18, 17))
      expect(advanced.packageRevision).toBe(first.packageRevision + 1)
      expect(advanced.views.counts).toMatchObject({ active: 1, unread: 1 })
      expect(kernel.getActivityCheckpoint(hot.key).phase).toBe('completed')
    } finally { kernel.close() }
  })

  it('preserves unread ordering across no-op updates even if the next real change is on another root', () => {
    const kernel = createCompanionTaskKernel({ initialConfiguration: { enabled: true, providers } })
    try {
      const done = task({ phase: 'completed', phaseRevision: 200, terminalAt: 200, unread: true })
      const other = task({ key: 'other' })
      const first = publishInitialHostSnapshot(kernel, [done, other])
      for (const n of [2, 3, 4]) {
        const stable = kernel.publishEvidence(delta(done, n, n))
        expect(stable.packageRevision).toBe(first.packageRevision)
        expect(stable.sourceLaneGenerations.codex.unread).toBe(n)
      }
      const changed = kernel.publishEvidence(delta({ ...other, phase: 'completed', phaseRevision: 300, terminalAt: 300 }, 5, 5))
      expect(changed.views.counts).toMatchObject({ active: 0, unread: 1 })
      const stale = kernel.publishEvidence(delta({ ...done, unread: false }, 6, 3))
      expect(stale.packageRevision).toBe(changed.packageRevision)
      expect(stale.views.counts.unread).toBe(1)
      const read = kernel.publishEvidence(delta({ ...done, unread: false }, 7, 6))
      expect(read.packageRevision).toBe(changed.packageRevision + 1)
      expect(read.views.counts.unread).toBe(0)
      expect(kernel.getActivityCheckpoint(done.key).phase).toBe('completed')
    } finally { kernel.close() }
  })

  it('rechecks a cold pin at the visibility boundary during a watermark-only delta', () => {
    let clock = 1_000
    const kernel = createCompanionTaskKernel({
      initialConfiguration: { enabled: true, providers, dynamicTaskWindowHours: 1 }, now: () => clock,
      setTimeout: () => null, clearTimeout: () => {}
    })
    try {
      const hot = task({ lastQuestionAt: 30_000, statusEnteredAt: 30_000 })
      const old = task({ key: 'cold', localPin: true, phase: 'completed', terminalAt: 100 })
      publishInitialHostSnapshot(kernel, [hot, old])
      const before = kernel.publishEvidence(delta(hot, 2, 2))
      const cold = (p: any) => p.tasks.find((x: any) => x.key === old.key)
      expect(cold(before).dynamicEligible).toBe(true)
      clock = 3_600_100
      const after = kernel.publishEvidence(delta(hot, 3, 3))
      expect(cold(after).dynamicEligible).toBe(false)
      expect(after.packageRevision).toBeGreaterThan(before.packageRevision)
      expect(cold(before).dynamicEligible).toBe(true)
    } finally { kernel.close() }
  })

  it('retains per-member watermarks without regenerating cold diagnostic refs', () => {
    const ref = vi.fn((_provider: string, key: string) => key)
    const kernel = createCompanionTaskKernel({ initialConfiguration: { enabled: true, providers }, diagnosticTaskRef: ref })
    try {
      const hot = task()
      const cold = task({ key: 'cold' })
      const first = publishInitialHostSnapshot(kernel, [hot, cold])
      const original = kernel.getCodexDiagnosticMembers(first)
      ref.mockClear()
      const advanced = kernel.publishEvidence(delta(hot, 2, 12))
      const replay = kernel.publishEvidence(delta(hot, 3, 12))
      for (const pkg of [advanced, replay]) {
        expect(pkg.packageRevision).toBe(first.packageRevision)
        expect(pkg.publishedAt).toBe(first.publishedAt)
        expect(pkg.tasks).toBe(first.tasks)
        expect(pkg.views).toBe(first.views)
        expect(pkg.sourceGenerations.codex).toBe(12)
        expect(pkg.sourceLaneGenerations.codex).toMatchObject({ membership: 1, activity: 12, unread: 12 })
        expect(pkg.providerHealth.codex.generation).toBe(12)
        expect(kernel.getCodexDiagnosticMembers(pkg)).toBe(original)
      }
      expect(ref).not.toHaveBeenCalledWith('codex', cold.key)
      const completed = { phase: 'completed', phaseRevision: 200, terminalAt: 200, unread: true }
      expect(kernel.publishEvidence(delta(task(completed), 3, 20))).toBe(replay)
      const stale = kernel.publishEvidence(delta(task(completed), 4, 10))
      expect(stale.packageRevision).toBe(first.packageRevision)
      expect(kernel.getActivityCheckpoint(hot.key).phase).toBe('running')
      // A lane which is stale for the hot member is still new for the other one.
      const other = kernel.publishEvidence(delta({ ...cold, ...completed }, 5, 10))
      expect(other.packageRevision).toBe(first.packageRevision + 1)
      expect(other.tasks.find((row: any) => row.key === cold.key)).toMatchObject({ phase: 'completed', unread: true })
      expect(other.tasks.find((row: any) => row.key === hot.key)).toMatchObject({ phase: 'running', unread: false })
      const fresh = kernel.publishEvidence(delta(task(completed), 6, 13))
      expect(fresh.views.counts.unread).toBe(2)
      expect(original.get(hot.key)[0].phase).toBe('running')
      expect(kernel.getCodexDiagnosticMembers(fresh).get(hot.key)[0].phase).toBe('completed')
    } finally { kernel.close() }
  })

  it('reads continue permission from the incoming snapshot even when kernel reuse is disabled', () => {
    vi.stubEnv('EYPC_RESOURCE_KERNEL', '0')
    const kernel = createCompanionTaskKernel({ initialConfiguration: { enabled: true, providers } })
    try {
      const stopped = task({ phase: 'stopped', capabilities: { open: true, continueTask: true } })
      const first = publishInitialHostSnapshot(kernel, [stopped])
      const diagnostic = (pkg: any) => kernel.getCodexDiagnosticMembers(pkg).get(stopped.key)
      expect(first.tasks[0].capabilities.continueTask).toBe(true)
      expect(diagnostic(first).continueDispatchAllowed).toBe(true)
      const running = kernel.publishEvidence(delta(task({ phase: 'running' }), 2, 2))
      expect(running.tasks[0].phase).toBe('running')
      expect(diagnostic(running).continueDispatchAllowed).toBe(false)
      expect(diagnostic(first).continueDispatchAllowed).toBe(true)
    } finally {
      kernel.close()
      vi.unstubAllEnvs()
    }
  })

  it('keeps continuation diagnostics bound to the published revision across no-ops and input changes', () => {
    vi.stubEnv('EYPC_RESOURCE_KERNEL', '1')
    const kernel = createCompanionTaskKernel({ initialConfiguration: { enabled: true, providers } })
    try {
      const stopped = task({ phase: 'stopped', capabilities: { open: true, continueTask: true } })
      const rows = (pkg: any) => kernel.getCodexDiagnosticMembers(pkg).get(stopped.key)
      const first = publishInitialHostSnapshot(kernel, [stopped])
      expect(first.tasks[0].capabilities.continueTask).toBe(true)
      expect(rows(first).continueDispatchAllowed).toBe(true)
      for (const generation of [2, 3]) {
        const advanced = kernel.publishEvidence(delta(stopped, generation, generation))
        expect(advanced.packageRevision).toBe(first.packageRevision)
        expect(advanced.sourceLaneGenerations.codex.activity).toBe(generation)
        expect(rows(advanced)).toBe(rows(first))
      }
      const send = (revision: number, state: string) => kernel.publishEvidence(draft([], revision, {
        providers, interactions: [interaction({ state, sequence: 100 + revision, turnEpoch: 100 })]
      }))
      const waiting = send(4, 'opened')
      expect(waiting.tasks[0].phase).toBe('waiting-input')
      expect(rows(waiting).continueDispatchAllowed).toBe(false)
      expect(rows(waiting)[0].openRequestRefs).toEqual([interaction().interactionRef])
      const restored = send(5, 'resolved')
      expect(restored.tasks[0].phase).toBe('stopped')
      expect(rows(restored).continueDispatchAllowed).toBe(true)
      expect(rows(restored)[0].openRequestRefs).toEqual([])
      expect(rows(first).continueDispatchAllowed).toBe(true)
      expect(rows(waiting).continueDispatchAllowed).toBe(false)
    } finally {
      kernel.close()
      vi.unstubAllEnvs()
    }
  })

  it('publishes the first turn identity and handles request-only deltas on a cached member', () => {
    const kernel = createCompanionTaskKernel({ initialConfiguration: { enabled: true, providers },
      diagnosticTaskRef: (_provider: string, key: string) => key })
    try {
      const first = publishInitialHostSnapshot(kernel, [task()])
      const identified = kernel.publishEvidence(delta(task({ causalKey: 'turn-a' }), 2, 2))
      expect(identified.tasks).toBe(first.tasks)
      expect(identified.packageRevision).toBe(first.packageRevision + 1)
      const row = (pkg: any) => kernel.getCodexDiagnosticMembers(pkg).get('codex-a')[0]
      expect(row(first).turnRef).toBe('')
      expect(row(identified).turnRef).toBe('turn:turn-a')
      const send = (revision: number, request: Record<string, any>) =>
        kernel.publishEvidence(draft([], revision, { providers, interactions: [request] }))
      const opened = interaction({ sequence: 101 })
      const waiting = send(3, opened)
      expect(waiting.tasks[0].phase).toBe('waiting-input')
      expect(row(waiting).openRequestRefs).toEqual([opened.interactionRef])
      const resolved = send(4, interaction({ state: 'resolved', sequence: 102 }))
      expect(resolved.tasks[0].phase).toBe('running')
      expect(row(resolved).openRequestRefs).toEqual([])
      expect(send(5, opened).packageRevision).toBe(resolved.packageRevision)
      expect(row(waiting).openRequestRefs).toEqual([opened.interactionRef])
    } finally { kernel.close() }
  })

  it('tracks child request identity and coverage even when the waiting root is unchanged', () => {
    const kernel = createCompanionTaskKernel({ initialConfiguration: { enabled: true, providers } })
    try {
      const family = 'codex:family'
      const root = task({ family, phase: 'completed' })
      const child = task({ key: 'side', kind: 'topology-child', family, role: 'child', phase: 'completed' })
      const relations = [{ childKey: child.key, parentKey: root.key, provider: 'codex', family,
        relation: 'side-thread', authority: 'fixture', exact: true, generation: 1 }]
      const publish = (revision: number, ref: string, coverage: number, incomplete: boolean) =>
        kernel.publishEvidence(draft([...(revision === 1 ? [root] : []),
          { ...child, requestCoverageRevision: coverage, requestCoverageIncomplete: incomplete }
        ], revision, { providers, relations: revision === 1 ? relations : [],
          interactions: [interaction({ taskKey: child.key, branchRef: 'child', interactionRef: ref })] }))
      const refs = (pkg: any) => kernel.getCodexDiagnosticMembers(pkg).get(root.key)
        .find((member: any) => !member.root).openRequestRefs
      const a = 'a'.repeat(32)
      const b = 'b'.repeat(32)
      const first = publish(1, a, 10, false)
      expect(first.tasks).toMatchObject([{ phase: 'waiting-input', topology: { memberCount: 2 } }])
      const same = publish(2, a, 11, false)
      expect(same.packageRevision).toBe(first.packageRevision)
      const hidden = publish(3, a, 12, true)
      expect(hidden.packageRevision).toBe(first.packageRevision + 1)
      expect(refs(hidden)).toBeUndefined()
      const swapped = publish(4, b, 12, true)
      expect(swapped.packageRevision).toBe(hidden.packageRevision + 1)
      expect(swapped.tasks).toBe(first.tasks)
      expect(refs(swapped)).toBeUndefined()
      const late = publish(5, b, 11, false)
      expect(late.packageRevision).toBe(swapped.packageRevision)
      const restored = publish(6, b, 13, false)
      expect(restored.packageRevision).toBe(swapped.packageRevision + 1)
      expect(refs(restored)).toEqual([b])
      expect(refs(first)).toEqual([a])
      expect(refs(hidden)).toBeUndefined()
    } finally { kernel.close() }
  })

  it('rechecks health and the visibility deadline on repeated evidence before the timer fires', () => {
    let clock = 1_000
    const kernel = createCompanionTaskKernel({ now: () => clock, setTimeout: () => null,
      initialConfiguration: { enabled: true, providers, dynamicTaskWindowHours: 1 } })
    try {
      const first = publishInitialHostSnapshot(kernel, [task()])
      const publish = (revision: number, errorCode: string) => {
        const input = delta(task(), revision, 2)
        input.providerHealth.codex = { status: 'degraded', generation: 2, errorCode }
        return kernel.publishEvidence(input)
      }
      const degraded = publish(2, 'offline')
      expect(degraded.packageRevision).toBe(first.packageRevision + 1)
      const changed = publish(3, 'timeout')
      expect(changed.packageRevision).toBe(degraded.packageRevision + 1)
      expect(changed.providerHealth.codex.errorCode).toBe('timeout')
      clock = 3_600_099
      expect(publish(4, 'timeout').packageRevision).toBe(changed.packageRevision)
      clock++
      const expired = publish(5, 'timeout')
      expect(expired.packageRevision).toBe(changed.packageRevision + 1)
      expect(expired.views.groups.active).toEqual([])
      expect(expired.tasks[0].dynamicEligible).toBe(false)
      expect(kernel.diagnostics().nextVisibilityTransitionAt).toBe(0)
    } finally { kernel.close() }
  })
})

describe('per-root hot aggregation', () => {
  it('matches a full recompute after a hot publish, including another provider', () => {
    const now = 1_800_000_000_000
    let clock = now
    const providers = { codex: true, claude: true, cursor: false, orca: false }
    const open = () => {
      const kernel = createCompanionTaskKernel({ now: () => clock, initialConfiguration: { enabled: true, providers } })
      const lease = kernel.attach({ enabled: true, providers }).lease
      return { kernel, lease }
    }
    const row = (key: string, provider: string, phase: string) => task({
      key, provider, kind: provider === 'claude' ? 'claude-session' : 'codex-thread',
      phase, unreadKnown: true, unread: false, idleConfirmed: phase !== 'running',
      turnStartedAt: now - 1_000, terminalAt: phase === 'running' ? 0 : now - 500, statusEnteredAt: now - 500
    })
    const publish = (kernel: Record<string, any>, lease: number, revision: number, hotPhase: string) => kernel.syncPackage({
      lease,
      draft: draft([
        row('codex-stable', 'codex', 'completed'),
        row('codex-hot', 'codex', hotPhase),
        row('claude-stable', 'claude', 'completed')
      ], revision, { providers, sourceGenerations: { codex: revision, claude: revision, cursor: 0, orca: 0 } })
    })
    const view = (pkg: Record<string, any>) => ({
      tasks: pkg.tasks.map((item: Record<string, any>) => ({
        key: item.key, phase: item.phase, freshness: item.freshness, dynamicGroup: item.dynamicGroup,
        topology: item.topology, capabilities: item.capabilities, unread: item.unread, terminalAt: item.terminalAt
      })),
      groups: pkg.views.groups
    })
    const incremental = open()
    const first = publish(incremental.kernel, incremental.lease, 1, 'running')
    expect(first.publishedAt).toBe(clock)
    const stableRevision = first.tasks.find((item: { key: string }) => item.key === 'codex-stable').semanticRevision
    const claudeRevision = first.tasks.find((item: { key: string }) => item.key === 'claude-stable').semanticRevision
    clock += 40
    const second = publish(incremental.kernel, incremental.lease, 2, 'stopped')
    expect(second.publishedAt).toBe(clock)
    expect(second.tasks.find((item: { key: string }) => item.key === 'codex-hot').phase).toBe('stopped')
    expect(second.tasks.find((item: { key: string }) => item.key === 'codex-stable').semanticRevision).toBe(stableRevision)
    expect(second.tasks.find((item: { key: string }) => item.key === 'claude-stable').semanticRevision).toBe(claudeRevision)
    const repeated = publish(incremental.kernel, incremental.lease, 3, 'stopped')
    expect(repeated.publishedAt).toBe(second.publishedAt)
    expect(repeated.packageRevision).toBe(second.packageRevision)
    const full = open()
    const once = publish(full.kernel, full.lease, 1, 'stopped')
    expect(view(second)).toEqual(view(once))
    incremental.kernel.close()
    full.kernel.close()
  })
})
