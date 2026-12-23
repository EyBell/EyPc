"use strict"
const { isDeepStrictEqual } = require('node:util')
const { trace: freezeTrace } = require('../freeze-trace.cjs')
const { createShortcutReadReceipts, hasCompletedUnread, isShortcutSource } = require('./shortcut-read.cjs')

const { createCompanionNavigation } = require('./navigation.cjs')
const { createCompanionTaskActions } = require('./task-actions.cjs')
const {
  registry: providerRegistry,
  PROVIDERS,
  providerShape: registryProviderShape,
  providerSet: registryProviderSet,
  createCompanionHostRegistry
} = require('./provider-registry.cjs')
const {
  COMPANION_TASK_TOPOLOGY_REVISION,
  buildCompanionTaskTopology,
  normalizeRelation
} = require('./task-topology.cjs')
const { finiteInteger, phaseEvidenceSupersedes, sameTurnEvidenceDecision, compareCodexTurnOrder,
  alignCodexCompletedTurn } = require('./branch-causality.cjs')
const {
  TASK_PHASES,
  isKnownTaskPhase,
  isLiveTaskPhase,
  isTerminalTaskPhase,
  isAttentionTaskPhase,
  isSettledTaskPhase,
  isManualTaskPhase
} = require('../task-phase.cjs')
const {
  COMPANION_V7_REVISIONS,
  COMPANION_EVIDENCE_CHANNELS_V7,
  COMPANION_ACTIVITY_KINDS_V7,
  COMPANION_ACTIVITY_AUTHORITIES_V7,
  COMPANION_PLAN_ARTIFACT_STATES_V1,
  normalizeCompanionInteractionEvidenceV1,
  normalizeCompanionInteractionSetEvidenceV1,
  normalizeCompanionPlanArtifactEvidenceV1,
  normalizeCodexStateV7,
  validateCompanionEvidenceBatchV3
} = require('./contracts-v7.cjs')

const COMPANION_TASK_KERNEL_REVISION = providerRegistry.kernelRevision
const COMPANION_TASK_PACKAGE_REVISION = providerRegistry.snapshotRevision
const COMPANION_TASK_DRAFT_REVISION = COMPANION_V7_REVISIONS.draft
const COMPANION_TASK_COMMAND_REVISION = providerRegistry.commandRevision
const COMPANION_TASK_SUBSCRIBE_REVISION = providerRegistry.subscribeRevision
const COMPANION_TASK_ACK_REVISION = providerRegistry.ackRevision
const COMPANION_PROVIDER_EVIDENCE_BATCH_REVISION = COMPANION_V7_REVISIONS.providerEvidenceBatch
const PREFLIGHT_PROGRESS_MS = 600
const PREFLIGHT_TIMEOUT_MS = 5_000
const MAX_TIMER_DELAY_MS = 2_147_483_647
const CODEX_ROLLOUT_WITHDRAWAL_LIMIT = 2_000
/**
 * RAW222: only the highest non-empty tier enters the generic cycle. Badges and
 * dedicated attention entries keep their independent state-based membership.
 */
const CYCLE_TIER_ORDER = ['active', 'attention', 'unread', 'fallback']
/**
 * Dynamic list groups in display order. `none` is not a group — it is the
 * absence of one — so it stays out of the view shape rather than becoming a
 * bucket nothing may read.
 */
const DYNAMIC_GROUPS = ['pinned', 'input', 'active', 'unknown', 'stopped', 'unread', 'completed']
const PROVIDER_PIN_AUTHORITIES = new Set(['app-server', 'legacy-mirror', 'codexhost', 'claude-metadata', 'cursor-workspace', 'orca-tab'])
const TASK_KINDS = new Set([
  ...PROVIDERS.map((id) => providerRegistry.providers[id].taskKind),
  'topology-child',
  'local-pin'
])
const GROUPS = [...DYNAMIC_GROUPS, 'none']
const DRAFT_PRODUCERS = ['renderer', 'host-preflight', 'host-evidence']
const SOURCE_LANES = [...COMPANION_EVIDENCE_CHANNELS_V7]
const ACTIVITY_EVIDENCE_PHASE = Object.freeze({
  'turn-running': 'running',
  'turn-completed': 'completed',
  'turn-interrupted': 'stopped',
  'turn-failed': 'stopped',
  unknown: 'unknown'
})
const PLAN_LIFECYCLE_STATES = new Set(['unknown', 'ready', 'cleared'])
const PLAN_CLEAR_REASONS = new Set(['cancel', 'execution-start', 'archive', 'removal'])
const CODEX_STOPPED_GOALS = new Set(['paused', 'blocked', 'usageLimited', 'budgetLimited'])
const AGGREGATE_LIVE_PHASE_PRIORITY = Object.freeze({
  'waiting-approval': 3,
  'waiting-input': 2,
  running: 1
})

function providerSet(value) {
  if (Array.isArray(value)) return new Set(value.filter((provider) => PROVIDERS.includes(provider)))
  return registryProviderSet(value)
}

function providerShape(value) {
  return registryProviderShape(value)
}

function sameProviders(left, right) {
  return PROVIDERS.every((provider) => left[provider] === right[provider])
}

/**
 * Declared per-Provider traits.
 *
 * What survived the causal-core extraction are genuine capability differences,
 * not leftover patches: Codex owns Plan lifecycle, while Claude
 * revalidates its archive target at dispatch instead of against a verified
 * inventory. Those differences are real, but scattering them as `provider ===`
 * conditionals through the reducer means adding a Provider is a search rather
 * than a row. The reducer therefore reads traits and stays Provider-neutral.
 */
const PROVIDER_TRAITS = Object.freeze(Object.fromEntries(PROVIDERS.map((id) => {
  const taskKind = providerRegistry.providers[id].taskKind
  if (id === 'codex') {
    return [id, Object.freeze({
      taskKind,
      planLifecycle: true,
      rootInputPriority: true,
      archiveNeedsVerifiedInventory: true,
      // Codex read state is Provider-owned (preload acknowledgement map, Desktop
      // read events, CodexHost thread memory); the Kernel only projects it.
      readAcknowledgements: false,
      keyPrefixActionAlias: false
    })]
  }
  return [id, Object.freeze({
    taskKind,
    planLifecycle: false,
    rootInputPriority: false,
    archiveNeedsVerifiedInventory: false,
    readAcknowledgements: id === 'claude',
    keyPrefixActionAlias: true
  })]
})))

function providerTraits(provider) {
  const traits = PROVIDER_TRAITS[provider]
  if (!traits) throw new Error(`companion-provider-traits-missing:${provider}`)
  return traits
}

/**
 * Projects a canonical task onto the shared evidence-line shape. The task layer
 * keeps no separate active/terminal sequences, so `statusEnteredAt` is the only
 * causal quantity available and is reported on whichever side the phase sits;
 * the opposite side reads zero, which the core treats as "no such observation".
 */
function timestampPrecisionMs(value) {
  return value === 1 || value === 1000 ? value : 0
}

function assignTimestampPrecision(target, source) {
  for (const field of ['turnStartedAtPrecisionMs', 'terminalAtPrecisionMs']) {
    const precision = timestampPrecisionMs(source?.[field])
    if (precision) target[field] = precision
    else delete target[field]
  }
}

function observedTerminalAt(task, terminal) {
  if (!terminal) return 0
  const explicit = finiteInteger(task.terminalAt)
  if (explicit > 0) return explicit
  const entered = finiteInteger(task.statusEnteredAt)
  return entered > finiteInteger(task.turnStartedAt) ? entered : 0
}

function backfilledTerminalAt(task) {
  const terminalAt = finiteInteger(task.terminalAt)
  if (terminalAt <= 0) return 0
  const precision = timestampPrecisionMs(task.terminalAtPrecisionMs)
  if (precision === 1 || precision === 1000) return terminalAt
  return terminalAt > finiteInteger(task.turnStartedAt) ? terminalAt : 0
}

function taskPhaseObservation(task) {
  const phase = task.activityPhase || task.phase
  const live = isLiveTaskPhase(phase)
  const terminal = isTerminalTaskPhase(phase)
  const sequence = finiteInteger(task.phaseRevision, finiteInteger(task.statusEnteredAt))
  return {
    kind: task.turnKind,
    causalKey: task.causalKey,
    turnPredecessorKey: task.turnPredecessorKey,
    causalDomain: task.causalDomain,
    causalSequence: task.causalSequence,
    authority: task.causalAuthority,
    liveCurrent: live,
    exactTerminal: terminal,
    turnStartedAt: finiteInteger(task.turnStartedAt),
    turnStartedAtPrecisionMs: timestampPrecisionMs(task.turnStartedAtPrecisionMs) || undefined,
    terminalAt: observedTerminalAt(task, terminal),
    terminalAtPrecisionMs: timestampPrecisionMs(task.terminalAtPrecisionMs) || undefined,
    activeEvidenceSequence: live ? sequence : 0,
    terminalEvidenceSequence: terminal ? sequence : 0
  }
}

function verifiedTerminalIdentity(task, kind) {
  return Boolean(task
    && task.turnKind === kind
    && task.activityPhase === (kind === 'turn-completed' ? 'completed' : 'stopped')
    && task.causalAuthority === 'terminal'
    && task.causalReliable === true
    && task.freshness === 'fresh'
    && task.causalKey
    && task.causalDomain
    && task.causalSequence > 0)
}

function draftProducer(value) {
  return DRAFT_PRODUCERS.includes(value) ? value : 'renderer'
}

function emptySourceLaneGenerations() {
  return Object.fromEntries(PROVIDERS.map((provider) => [provider, Object.fromEntries(
    SOURCE_LANES.map((lane) => [lane, 0])
  )]))
}

// All seven lanes are independent. The aggregate is diagnostic only and never
// seeds a missing lane; doing so previously made unrelated evidence appear
// newer. `phase` remains a one-release read-only alias for `activity`.
function normalizeSourceLaneGenerations(value) {
  const result = emptySourceLaneGenerations()
  for (const provider of PROVIDERS) {
    for (const lane of SOURCE_LANES) {
      const legacyPhase = lane === 'activity' ? value?.[provider]?.phase : undefined
      result[provider][lane] = finiteInteger(value?.[provider]?.[lane], finiteInteger(legacyPhase))
    }
  }
  return result
}

function laneIsNewer(incomingGeneration, currentGeneration, incomingRevision, currentRevision) {
  if (incomingGeneration > currentGeneration) return true
  if (incomingGeneration < currentGeneration) return false
  return incomingRevision >= currentRevision
}

function normalizeArchiveRequest(value) {
  if (!value || typeof value !== 'object') return undefined
  const evidence = isTerminalTaskPhase(value.evidence) ? value.evidence : ''
  const expectedRevisionAt = finiteInteger(value.expectedRevisionAt)
  const expectedUpdatedAt = finiteInteger(value.expectedUpdatedAt)
  const expectedLastTurnStartedAt = finiteInteger(value.expectedLastTurnStartedAt)
  const expectedSourceFingerprint = typeof value.expectedSourceFingerprint === 'string'
    ? value.expectedSourceFingerprint.slice(0, 80)
    : ''
  if (!evidence || !expectedRevisionAt || !expectedUpdatedAt || !expectedLastTurnStartedAt || !expectedSourceFingerprint) return undefined
  return {
    expectedUpdatedAt,
    expectedRevisionAt,
    ...(finiteInteger(value.expectedCompletionAt) ? { expectedCompletionAt: finiteInteger(value.expectedCompletionAt) } : {}),
    expectedLastTurnStartedAt,
    expectedSourceFingerprint,
    evidence
  }
}

function normalizeTask(value, enabledProviders) {
  if (!value || typeof value !== 'object') return null
  const provider = PROVIDERS.includes(value.provider) ? value.provider : ''
  const key = typeof value.key === 'string' ? value.key : ''
  const kind = TASK_KINDS.has(value.kind) ? value.kind : ''
  const phase = isKnownTaskPhase(value.phase) ? value.phase : 'unknown'
  const actionAlias = typeof value.actionAlias === 'string' ? value.actionAlias : ''
  const revisionAt = finiteInteger(value.revisionAt)
  if (!provider || !enabledProviders.has(provider) || !key || key.length > 256 || !kind || !revisionAt) return null
  const capabilities = value.capabilities && typeof value.capabilities === 'object' ? value.capabilities : {}
  const archiveRequest = normalizeArchiveRequest(value.archiveRequest)
  const planArtifactState = COMPANION_PLAN_ARTIFACT_STATES_V1.includes(value.planArtifactState)
    ? value.planArtifactState
    : value.planReady === true || value.planImplementation === true
      ? 'available'
      : value.planLifecycleState === 'cleared'
        ? value.planClearReason === 'cancel' ? 'cancelled'
          : value.planClearReason === 'archive' || value.planClearReason === 'removal' ? 'removed'
            : value.planClearReason === 'execution-start' ? 'executing' : 'consumed'
        : 'unknown'
  return {
    key,
    provider,
    kind,
    phase,
    activityPhase: phase,
    // Provider/Renderer values are intentionally ignored. Only finalizeTask()
    // may derive these canonical selectors.
    cycleTier: 'none',
    dynamicGroup: 'none',
    actionAlias: actionAlias.slice(0, 256),
    revisionAt,
    semanticRevision: finiteInteger(value.semanticRevision, 1),
    observationGeneration: finiteInteger(value.observationGeneration),
    membershipRevision: finiteInteger(value.membershipRevision, revisionAt),
    phaseRevision: finiteInteger(value.phaseRevision, finiteInteger(value.statusEnteredAt, revisionAt)),
    unreadRevision: finiteInteger(value.unreadRevision, revisionAt),
    visibilityRevision: finiteInteger(value.visibilityRevision, revisionAt),
    // Status time is causal evidence, not the time an inventory row happened
    // to be observed. Keep it empty when the provider cannot supply one.
    statusEnteredAt: finiteInteger(value.statusEnteredAt),
    turnStartedAt: finiteInteger(value.turnStartedAt),
    terminalAt: finiteInteger(value.terminalAt),
    metadataRevision: finiteInteger(value.metadataRevision, revisionAt),
    capabilityToken: typeof value.capabilityToken === 'string'
      ? value.capabilityToken.slice(0, 256)
      : actionAlias.slice(0, 256),
    freshness: value.freshness === 'verifying' ? 'verifying' : 'fresh',
    lastQuestionAt: finiteInteger(value.lastQuestionAt),
    createdAt: finiteInteger(value.createdAt),
    displayOrder: finiteInteger(value.displayOrder),
    cycleOrder: finiteInteger(value.cycleOrder),
    attentionOrder: finiteInteger(value.attentionOrder),
    hidden: value.hidden === true,
    unreadKnown: value.unreadKnown !== false,
    unread: value.unread === true,
    ...(value.completedUnread === true || value.completedUnread === false ? { completedUnread: value.completedUnread } : {}),
    planImplementation: value.planImplementation === true,
    planReady: value.planReady === true || value.planImplementation === true,
    planLifecycleRevision: finiteInteger(value.planLifecycleRevision),
    planLifecycleState: PLAN_LIFECYCLE_STATES.has(value.planLifecycleState)
      ? value.planLifecycleState
      : value.planReady === true || value.planImplementation === true ? 'ready' : 'unknown',
    planClearReason: PLAN_CLEAR_REASONS.has(value.planClearReason) ? value.planClearReason : '',
    planArtifactState,
    planArtifactActionable: planArtifactState === 'available' && value.planArtifactActionable !== false,
    paused: value.paused === true,
    turnMode: value.turnMode === 'plan' || value.turnMode === 'default' ? value.turnMode : 'unknown',
    idleConfirmed: value.idleConfirmed === true,
    localPin: value.localPin === true,
    // Provider-side pin (Codex Pinned section, CodexHost `pinned`, Claude
    // `isStarred`, Cursor `pinnedComposers`). `null` means the provider has no
    // pin lane for this row, which is not the same as "unpinned".
    providerPin: value.providerPin === true ? true : value.providerPin === false ? false : null,
    providerPinOrder: finiteInteger(value.providerPinOrder),
    providerPinAuthority: PROVIDER_PIN_AUTHORITIES.has(value.providerPinAuthority) ? value.providerPinAuthority : '',
    ...(value.providerPinFreshness === 'fresh' || value.providerPinFreshness === 'verifying'
      ? { providerPinFreshness: value.providerPinFreshness } : {}),
    manualPhase: isManualTaskPhase(value.manualPhase) ? value.manualPhase : '',
    manualPhaseSetAt: finiteInteger(value.manualPhaseSetAt),
    dynamicEligible: value.dynamicEligible === true,
    capabilities: {
      // The anonymous key is the durable identity. Alias expiry must not make
      // a still-visible task unopenable; Host resolves/renews the hint.
      open: capabilities.open === true,
      archive: capabilities.archive === true,
      pause: capabilities.pause === true,
      resume: capabilities.resume === true,
      executePlan: capabilities.executePlan === true,
      ...(typeof capabilities.continueTask === 'boolean' ? { continueTask: capabilities.continueTask } : {}),
      pin: capabilities.pin === true
    },
    providerCapabilities: {
      open: capabilities.open === true,
      archive: capabilities.archive === true,
      pause: capabilities.pause === true,
      resume: capabilities.resume === true,
      executePlan: capabilities.executePlan === true,
      ...(typeof capabilities.continueTask === 'boolean' ? { continueTask: capabilities.continueTask } : {}),
      pin: capabilities.pin === true
    },
    family: typeof value.family === 'string' && value.family
      ? value.family.slice(0, 256)
      : `${provider}:${key}`,
    role: value.role === 'child' ? 'child' : 'root',
    standaloneEligible: value.standaloneEligible !== false,
    error: value.error === true,
    metadataPartial: value.metadataPartial === true,
    activityObserved: value.activityObserved !== false,
    causalKey: typeof value.causalKey === 'string' ? value.causalKey.slice(0, 256) : '',
    turnPredecessorKey: typeof value.turnPredecessorKey === 'string' ? value.turnPredecessorKey.slice(0, 160) : '',
    causalDomain: typeof value.causalDomain === 'string' && value.causalDomain.length <= 256 ? value.causalDomain : '',
    causalSequence: Number.isSafeInteger(value.causalSequence) && value.causalSequence > 0 ? value.causalSequence : 0,
    causalAuthority: COMPANION_ACTIVITY_AUTHORITIES_V7.includes(value.causalAuthority) ? value.causalAuthority : 'unknown',
    causalReliable: value.causalReliable === true,
    causalObserved: Object.prototype.hasOwnProperty.call(value, 'causalKey')
      || Object.prototype.hasOwnProperty.call(value, 'causalDomain')
      || Object.prototype.hasOwnProperty.call(value, 'causalReliable'),
    ...(value.topology && typeof value.topology === 'object' ? {
      topology: {
        mode: value.topology.mode === 'aggregate' ? 'aggregate' : 'independent',
        memberCount: Math.max(1, finiteInteger(value.topology.memberCount, 1)),
        liveCount: finiteInteger(value.topology.liveCount),
        attentionCount: finiteInteger(value.topology.attentionCount),
        errorCount: finiteInteger(value.topology.errorCount)
      }
    } : {}),
    ...(typeof value.displayName === 'string' ? { displayName: value.displayName.slice(0, 240) } : {}),
    ...(typeof value.originalTitle === 'string' ? { originalTitle: value.originalTitle.slice(0, 240) } : {}),
    alias: typeof value.alias === 'string' ? value.alias.slice(0, 120) : '',
    ...(typeof value.projectKey === 'string' ? { projectKey: value.projectKey.slice(0, 256) } : {}),
    ...(typeof value.projectName === 'string' ? { projectName: value.projectName.slice(0, 240) } : {}),
    ...(value.projectKind === 'project' || value.projectKind === 'chats' ? { projectKind: value.projectKind } : {}),
    ...(archiveRequest ? { archiveRequest } : {})
  }
}

function normalizeActivityCandidateV7(value = {}) {
  const kind = COMPANION_ACTIVITY_KINDS_V7.includes(value.kind) ? value.kind : 'unknown'
  const causalSequence = Object.prototype.hasOwnProperty.call(value, 'causalSequence')
    ? value.causalSequence : value.sequence
  return {
    kind,
    authority: COMPANION_ACTIVITY_AUTHORITIES_V7.includes(value.authority) ? value.authority : 'unknown',
    causalKey: typeof value.causalKey === 'string' ? value.causalKey : '',
    turnPredecessorKey: typeof value.turnPredecessorKey === 'string' ? value.turnPredecessorKey : '',
    causalDomain: typeof value.causalDomain === 'string' && value.causalDomain.length <= 256 ? value.causalDomain : '',
    causalSequence: Number.isSafeInteger(causalSequence) && causalSequence > 0 ? causalSequence : 0,
    sequence: finiteInteger(value.sequence),
    exact: value.exact === true,
    observedAt: finiteInteger(value.observedAt),
    statusEnteredAt: finiteInteger(value.statusEnteredAt),
    turnStartedAt: finiteInteger(value.turnStartedAt),
    terminalAt: finiteInteger(value.terminalAt),
    ...(timestampPrecisionMs(value.turnStartedAtPrecisionMs)
      ? { turnStartedAtPrecisionMs: timestampPrecisionMs(value.turnStartedAtPrecisionMs) } : {}),
    ...(timestampPrecisionMs(value.terminalAtPrecisionMs)
      ? { terminalAtPrecisionMs: timestampPrecisionMs(value.terminalAtPrecisionMs) } : {}),
    inventoryRootCompletion: kind === 'turn-completed' && value.authority === 'inventory' && value.inventoryRootCompletion === true,
    ordinarySideInterruptedAt: kind === 'turn-interrupted' ? finiteInteger(value.ordinarySideInterruptedAt) : 0
  }
}

function activityCandidateCausalObservationV7(candidate) {
  const phase = ACTIVITY_EVIDENCE_PHASE[candidate.kind] || 'unknown'
  const liveCurrent = phase === 'running'
  const exactTerminal = candidate.exact === true && isTerminalTaskPhase(phase)
  return {
    kind: candidate.kind,
    causalKey: candidate.causalKey,
    turnPredecessorKey: candidate.turnPredecessorKey,
    causalDomain: candidate.causalDomain,
    causalSequence: candidate.causalSequence,
    authority: candidate.authority,
    liveCurrent,
    exactTerminal,
    turnStartedAt: candidate.turnStartedAt,
    turnStartedAtPrecisionMs: candidate.turnStartedAtPrecisionMs,
    activeEvidenceSequence: liveCurrent ? candidate.sequence : 0,
    terminalEvidenceSequence: exactTerminal ? candidate.sequence : 0,
    terminalAt: candidate.terminalAt,
    terminalAtPrecisionMs: candidate.terminalAtPrecisionMs
  }
}

function codexRolloutWithdrawalKey(memberKey, causalDomain, causalKey) {
  return JSON.stringify([memberKey, causalDomain, causalKey])
}

function followsCodexRolloutWithdrawal(boundary, candidate, exact) {
  if (candidate.authority === 'goal' || candidate.authority === 'goal-verifying') return true
  if (candidate.causalDomain && candidate.causalDomain !== boundary.causalDomain) return true
  if (!candidate.causalKey) return false
  const order = compareCodexTurnOrder(boundary, candidate)
  if (order !== 'same') return order === 'newer'
  if (candidate.kind === 'turn-running') return exact && candidate.causalSequence > boundary.causalSequence
  return exact && candidate.authority === 'terminal' && candidate.causalSequence > 0
    && isTerminalTaskPhase(ACTIVITY_EVIDENCE_PHASE[candidate.kind])
}

function codexRolloutCandidates(candidates, memberKey, withdrawals) {
  if (!withdrawals?.size) return candidates
  const boundaries = new Map()
  for (const candidate of candidates) {
    const sequence = withdrawals.get(codexRolloutWithdrawalKey(memberKey, candidate.causalDomain, candidate.causalKey))
    if (!sequence) continue
    const previous = boundaries.get(candidate.causalDomain)
    if (!previous || compareCodexTurnOrder(previous, candidate) === 'newer') {
      boundaries.set(candidate.causalDomain, { ...candidate, kind: 'unknown', authority: 'unknown', exact: false,
        causalSequence: sequence, sequence, terminalAt: 0, rolloutActivityWithdrawn: true })
    }
  }
  if (!boundaries.size) return candidates
  const first = boundaries.values().next().value
  const current = candidates.filter(candidate => followsCodexRolloutWithdrawal(
    boundaries.get(candidate.causalDomain) || first, candidate, candidate.exact))
  return current.length ? current : [first]
}

/** Multiple raw Provider candidates are reduced once, inside the Kernel. */
function reduceActivityCandidatesV7(activity, requireConfirmedInterruption, memberKey, rolloutWithdrawals) {
  const candidates = (Array.isArray(activity.candidates) && activity.candidates.length
    ? activity.candidates
    : [activity]).map(normalizeActivityCandidateV7)
  let selected = null
  const authorityPriority = {
    'goal-verifying': 5,
    goal: 4,
    'live-turn': 3,
    terminal: 3,
    inventory: 1,
    unknown: 0
  }
  for (const observed of codexRolloutCandidates(candidates, memberKey, rolloutWithdrawals)) {
    const unverifiedInterruption = requireConfirmedInterruption && observed.kind === 'turn-interrupted'
      && observed.authority === 'inventory' && !observed.exact
    const candidate = unverifiedInterruption
      ? { ...observed, kind: 'unknown', authority: 'unknown', causalSequence: 0, terminalAt: 0 }
      : observed
    if (!selected) {
      selected = candidate
      continue
    }
    const sameTurnDecision = sameTurnEvidenceDecision(
      activityCandidateCausalObservationV7(selected),
      activityCandidateCausalObservationV7(candidate)
    )
    if (sameTurnDecision) {
      if (sameTurnDecision.accepted) selected = candidate
      continue
    }
    const selectedPriority = authorityPriority[selected.authority] || 0
    const candidatePriority = authorityPriority[candidate.authority] || 0
    if (candidatePriority > selectedPriority) {
      selected = candidate
      continue
    }
    if (candidatePriority < selectedPriority) continue
    if (candidate.kind === 'unknown' && selected.kind !== 'unknown') continue
    if (selected.kind === 'unknown' && candidate.kind !== 'unknown') {
      selected = candidate
      continue
    }
    if (phaseEvidenceSupersedes(
      activityCandidateCausalObservationV7(selected),
      activityCandidateCausalObservationV7(candidate)
    )) selected = candidate
  }
  return selected
}

function normalizeEvidenceNode(value, provider, enabledProviders, observationGeneration = 0, hostEvidence = false, rolloutWithdrawals) {
  if (!value || typeof value !== 'object' || value.provider !== provider) return null
  const activity = value.activity && typeof value.activity === 'object' ? value.activity : {}
  const unread = value.unread && typeof value.unread === 'object' ? value.unread : {}
  const planArtifact = normalizeCompanionPlanArtifactEvidenceV1(value.planArtifact)
    || (value.plan && typeof value.plan === 'object'
      ? {
          state: value.plan.state === 'ready' ? 'available' : value.plan.state === 'cleared' ? 'consumed' : 'unknown',
          sequence: finiteInteger(value.plan.sequence),
          actionable: value.plan.state === 'ready',
          reason: PLAN_CLEAR_REASONS.has(value.plan.reason) ? value.plan.reason : ''
        }
      : { state: 'unknown', sequence: 0, actionable: false, reason: '' })
  const metadata = value.metadata && typeof value.metadata === 'object' ? value.metadata : {}
  const taskKind = TASK_KINDS.has(metadata.kind) ? metadata.kind
    : metadata.localPin === true ? 'local-pin'
      : value.role === 'child' ? 'topology-child' : providerTraits(provider).taskKind
  const codexNativePin = hostEvidence && provider === 'codex' && value.role === 'root'
    && typeof metadata.codexNativePin === 'boolean' ? metadata.codexNativePin : undefined
  const activityCandidate = reduceActivityCandidatesV7(activity, hostEvidence && provider === 'codex', value.key, rolloutWithdrawals)
  const activityKind = activityCandidate.kind
  const phase = ACTIVITY_EVIDENCE_PHASE[activityKind]
  const capabilityNames = new Set((Array.isArray(value.capabilities) ? value.capabilities : [])
    .filter((name) => typeof name === 'string'))
  const sequence = finiteInteger(activityCandidate.sequence)
  const planArtifactState = planArtifact.state
  const planState = planArtifactState === 'available' ? 'ready'
    : planArtifactState === 'unknown' ? 'unknown' : 'cleared'
  const planSequence = finiteInteger(planArtifact.sequence)
  const planClearReason = PLAN_CLEAR_REASONS.has(planArtifact.reason) ? planArtifact.reason : ''
  const node = normalizeTask({
    ...metadata,
    kind: taskKind,
    ...(codexNativePin ? {
      providerPin: null, providerPinOrder: 0, providerPinAuthority: '', providerPinFreshness: 'verifying'
    } : {}),
    key: value.key,
    provider,
    family: value.family,
    role: value.role,
    standaloneEligible: value.standaloneEligible !== false,
    error: value.error === true,
    metadataPartial: metadata.partial === true,
    activityObserved: activityCandidate.kind !== 'unknown' || activityCandidate.exact === true
      || sequence > 0 || activityCandidate.statusEnteredAt > 0
      || activityCandidate.turnStartedAt > 0 || activityCandidate.terminalAt > 0,
    phase,
    freshness: activityCandidate.exact === true && phase !== 'unknown' ? 'fresh' : 'verifying',
    observationGeneration: finiteInteger(observationGeneration),
    phaseRevision: sequence || finiteInteger(activityCandidate.statusEnteredAt),
    statusEnteredAt: finiteInteger(activityCandidate.statusEnteredAt),
    ...(hostEvidence && provider === 'codex' && phase === 'running' ? { idleConfirmed: false } : {}),
    turnStartedAt: finiteInteger(activityCandidate.turnStartedAt),
    terminalAt: finiteInteger(activityCandidate.terminalAt),
    causalKey: typeof activityCandidate.causalKey === 'string' ? activityCandidate.causalKey : '',
    turnPredecessorKey: typeof activityCandidate.turnPredecessorKey === 'string' ? activityCandidate.turnPredecessorKey : '',
    causalDomain: activityCandidate.causalDomain,
    causalSequence: activityCandidate.causalSequence,
    causalAuthority: activityCandidate.authority,
    causalReliable: activityCandidate.exact === true && Boolean(activityCandidate.causalKey),
    unreadKnown: unread.known === true,
    unread: unread.known === true && unread.value === true,
    unreadRevision: finiteInteger(unread.sequence),
    planReady: planState === 'ready',
    planLifecycleState: planState,
    planLifecycleRevision: planSequence,
    planClearReason,
    planArtifactState,
    planArtifactActionable: planArtifact.actionable === true,
    capabilities: {
      open: capabilityNames.has('open'),
      archive: capabilityNames.has('archive'),
      pause: capabilityNames.has('pause'),
      resume: capabilityNames.has('resume'),
      executePlan: capabilityNames.has('execute-plan') || capabilityNames.has('executePlan'),
      ...(capabilityNames.has('continue-task') || capabilityNames.has('continueTask') ? { continueTask: true } : {}),
      pin: capabilityNames.has('pin')
    }
  }, enabledProviders)
  if (node) assignTimestampPrecision(node, activityCandidate)
  if (node && hostEvidence && provider === 'codex' && typeof metadata.requestCoverageIncomplete === 'boolean'
    && finiteInteger(metadata.requestCoverageRevision) > 0) {
    node.requestCoverageIncomplete = metadata.requestCoverageIncomplete
    node.requestCoverageRevision = finiteInteger(metadata.requestCoverageRevision)
  }
  if (node && hostEvidence && provider === 'codex' && node.role === 'root') {
    const complete = metadata.relationCoverageComplete
    const generation = finiteInteger(metadata.relationCoverageGeneration)
    if ((complete === true || complete === false) && generation > 0) {
      node.relationCoverageStamp = { complete, generation }
    }
  }
  if (node && provider === 'codex') {
    node.codexNativePin = codexNativePin
    node.turnKind = activityKind
    if (hostEvidence) node.codexState = normalizeCodexStateV7(activity.codexState)
    if (hostEvidence && node.role === 'root' && metadata.canonicalRunSequence === node.causalSequence
      && node.causalSequence > 0) node.canonicalRunSequence = node.causalSequence
    if (activityCandidate.rolloutActivityWithdrawn) {
      node.rolloutActivityWithdrawn = true
      node.activityObserved = false
      if (node.codexState?.threadStatus === 'active') node.codexState.threadStatus = 'notLoaded'
    }
  }
  if (node && hostEvidence && provider === 'codex' && node.causalKey && node.causalDomain) {
    const exactTerminal = node.causalAuthority === 'terminal' && node.causalReliable && node.causalSequence > 0
    if (node.role === 'root' && activityKind === 'turn-completed' && node.turnStartedAt > 0
      && (exactTerminal || activityCandidate.inventoryRootCompletion)) {
      node.rootCompletionForSideOrder = true
    }
    if (activityKind === 'turn-interrupted' && exactTerminal && node.role === 'child') {
        node.ordinarySideInterruptedAt = node.turnStartedAt > 0 && activityCandidate.ordinarySideInterruptedAt >= node.turnStartedAt
          ? activityCandidate.ordinarySideInterruptedAt : 0
    }
  }
  return node
}

function normalizeEvidenceBatch(value, provider, draft, producer) {
  const source = value && typeof value === 'object' ? value : {}
  const explicit = validateCompanionEvidenceBatchV3(source, provider)
  const channelSource = source.channels && typeof source.channels === 'object' ? source.channels : {}
  const defaultSnapshot = producer === 'host-preflight'
  const normalizeChannel = (channel) => {
    const lane = channelSource[channel] && typeof channelSource[channel] === 'object'
      ? channelSource[channel]
      : {}
    const snapshot = lane.mode === 'snapshot' || (!explicit && defaultSnapshot)
    return {
      mode: snapshot ? 'snapshot' : 'delta',
      complete: snapshot && (lane.complete === true || (!explicit && defaultSnapshot)),
      generation: finiteInteger(lane.generation),
      removedKeys: [...new Set((Array.isArray(lane.removedKeys) ? lane.removedKeys : [])
        .filter((key) => typeof key === 'string' && key.length > 0 && key.length <= 256))]
    }
  }
  return {
    valid: explicit,
    revision: COMPANION_PROVIDER_EVIDENCE_BATCH_REVISION,
    provider,
    channels: Object.fromEntries(SOURCE_LANES.map((channel) => [channel, normalizeChannel(channel)])),
    nodes: explicit && Array.isArray(source.nodes) ? source.nodes : [],
    interactions: explicit
      ? source.interactions.map((interaction) => normalizeCompanionInteractionEvidenceV1(interaction, provider)).filter(Boolean)
      : [],
    interactionSets: explicit
      ? source.interactionSets.map((set) => normalizeCompanionInteractionSetEvidenceV1(set, provider)).filter(Boolean)
      : [],
    relations: explicit && Array.isArray(source.relations) ? source.relations : [],
    relationMode: source.relationMode === 'snapshot' || (!explicit && defaultSnapshot) ? 'snapshot' : 'delta',
    relationsComplete: source.relationsComplete === true || (!explicit && defaultSnapshot && Array.isArray(draft.relations)),
    removedRelationChildKeys: [...new Set((Array.isArray(source.removedRelationChildKeys) ? source.removedRelationChildKeys : [])
      .filter((key) => typeof key === 'string' && key.length > 0 && key.length <= 256))]
  }
}

function relationStoreKey(relation) {
  return `${relation.provider}\0${relation.childKey}\0${relation.authority}\0${relation.relation}`
}

function providerCoverageAdmitted(batch, health) {
  const membership = batch?.channels?.membership
  return membership?.mode === 'snapshot'
    && membership.complete === true
    && (health === 'ready' || health === 'degraded')
}

function disarmUnverifiedProviderBatch(batch) {
  if (!batch?.channels) return
  for (const lane of ['membership', 'topology']) {
    const current = batch.channels[lane]
    if (!current) continue
    batch.channels[lane] = { ...current, mode: 'delta', complete: false, removedKeys: [] }
  }
  batch.relationMode = 'delta'
  batch.relationsComplete = false
  batch.removedRelationChildKeys = []
}

function evidenceMapChanged(previous, next) {
  if (previous.size !== next.size) return true
  const previousEntries = previous.entries()
  for (const [key, value] of next) {
    const [priorKey, priorValue] = previousEntries.next().value
    if (priorKey !== key || !isDeepStrictEqual(priorValue, value)) return true
  }
  return false
}

function publicRootTask(task) {
  const {
    family: _family,
    role: _role,
    standaloneEligible: _standaloneEligible,
    error: _error,
    metadataPartial: _metadataPartial,
    requestCoverageIncomplete: _requestCoverageIncomplete,
    requestCoverageRevision: _requestCoverageRevision,
    activityObserved: _activityObserved,
    codexLaneGenerations: _codexLaneGenerations,
    codexNativePin: _codexNativePin,
    closedMachineRun: _closedMachineRun,
    machineRunCoverageCurrent: _machineRunCoverageCurrent,
    machineRunInterruptedAt: _machineRunInterruptedAt,
    relationOnly: _relationOnly,
    relationCoverage: _relationCoverage,
    relationCoverageStamp: _relationCoverageStamp,
    ordinarySideInterruptedAt: _ordinarySideInterruptedAt,
    turnKind: _turnKind,
    codexState: _codexState,
    memberStatus: _memberStatus,
    stateWriteBlocked: _stateWriteBlocked,
    goalVerificationRunning: _goalVerificationRunning,
    rootCompletionForSideOrder: _rootCompletionForSideOrder,
    providerCapabilities: _providerCapabilities,
    causalKey: _causalKey,
    turnPredecessorKey: _turnPredecessorKey,
    causalDomain: _causalDomain,
    causalSequence: _causalSequence,
    causalAuthority: _causalAuthority,
    activityRebase: _activityRebase,
    rolloutActivityWithdrawn: _rolloutActivityWithdrawn,
    causalReliable: _causalReliable,
    turnStartedAtPrecisionMs: _turnStartedAtPrecisionMs,
    terminalAtPrecisionMs: _terminalAtPrecisionMs,
    causalObserved: _causalObserved,
    activityPhase: _activityPhase,
    actionAlias: _actionAlias,
    capabilityToken: _capabilityToken,
    archiveRequest: _archiveRequest,
    membershipRevision: _membershipRevision,
    phaseRevision: _phaseRevision,
    unreadRevision: _unreadRevision,
    visibilityRevision: _visibilityRevision,
    metadataRevision: _metadataRevision,
    observationGeneration: _observationGeneration,
    planClearReason: _planClearReason,
    ...publicTask
  } = task
  return publicTask
}

function targetFromTask(task) {
  return {
    key: task.key,
    provider: task.provider,
    actionAlias: task.actionAlias,
    revisionAt: task.revisionAt,
    phase: task.phase,
    planReady: task.planReady,
    planLifecycleRevision: task.planLifecycleRevision,
    paused: task.paused,
    canArchive: task.capabilities.archive,
    canPause: task.capabilities.pause,
    canResume: task.capabilities.resume,
    canExecutePlan: task.capabilities.executePlan,
    canContinueTask: task.capabilities.continueTask === true,
    ...(task.archiveRequest ? { archiveRequest: task.archiveRequest } : {})
  }
}

function emptyViews() {
  return {
    groups: Object.fromEntries(DYNAMIC_GROUPS.map((group) => [group, []])),
    counts: { input: 0, active: 0, unread: 0 },
    cycleKeys: [],
    attentionKeys: { input: [], completedUnread: [], archive: [] },
    pausedKeys: []
  }
}

function emptyProviderHealth(providers) {
  return Object.fromEntries(PROVIDERS.map((provider) => [provider, {
    status: providers?.[provider] === true ? 'unavailable' : 'disabled',
    generation: 0,
    errorCode: ''
  }]))
}

function emptyPackage(providers = providerShape({})) {
  return {
    schema: COMPANION_TASK_PACKAGE_REVISION,
    kernelRevision: COMPANION_TASK_KERNEL_REVISION,
    registryRevision: providerRegistry.revision,
    topologySchemaRevision: COMPANION_TASK_TOPOLOGY_REVISION,
    commandRevision: COMPANION_TASK_COMMAND_REVISION,
    packageRevision: 0,
    topologyRevision: 0,
    sourceTaskStateRevision: 'legacy',
    publishedAt: 0,
    enabled: false,
    providers: { ...providers },
    complete: false,
    usableProviders: [],
    freshness: 'verifying',
    focusedKey: '',
    sourceGenerations: Object.fromEntries(PROVIDERS.map((provider) => [provider, 0])),
    sourceLaneGenerations: emptySourceLaneGenerations(),
    providerHealth: emptyProviderHealth(providers),
    tasks: [],
    views: emptyViews()
  }
}

function compareByLatestQuestion(left, right) {
  return right.lastQuestionAt - left.lastQuestionAt
    || right.createdAt - left.createdAt
    || left.key.localeCompare(right.key)
}

/**
 * 置顶谓词：localPin 或 providerPin 任一为真。活着的状态组仍按相位显示，
 * 图钉只作行标记；已完成已读与 unknown 才停在置顶分组。
 */
function taskPinned(task) {
  return task.localPin === true || task.providerPin === true
}

/** EyPc-ordered local pins first, then provider pins in the provider's order. */
function compareByPinnedOrder(left, right) {
  const leftLocal = left.localPin === true ? 0 : 1
  const rightLocal = right.localPin === true ? 0 : 1
  if (leftLocal !== rightLocal) return leftLocal - rightLocal
  const leftOrder = leftLocal === 0 ? finiteInteger(left.displayOrder) : finiteInteger(left.providerPinOrder)
  const rightOrder = rightLocal === 0 ? finiteInteger(right.displayOrder) : finiteInteger(right.providerPinOrder)
  return leftOrder - rightOrder
    || compareByLatestQuestion(left, right)
}

function visibilityAnchor(task) {
  return Math.max(
    finiteInteger(task.lastQuestionAt),
    finiteInteger(task.turnStartedAt),
    finiteInteger(task.terminalAt),
    finiteInteger(task.statusEnteredAt),
    finiteInteger(task.createdAt)
  )
}

/**
 * The state-earned reachability of a task, independent of where the list
 * displays it. A pin is a row marker. Live, attention and unread rows stay in
 * their status groups; only completed-read and unknown pins park in the pin
 * group. Counts, attention walks and the ring still resolve through this
 * phase reading, not through the display group.
 */
function derivedAttentionState(task) {
  if (task.hidden || task.paused) return 'none'
  if (isAttentionTaskPhase(task.phase) || task.phase === 'running' && task.pendingReply === true) return 'input'
  if (task.phase === 'completed' && hasCompletedUnread(task)) return 'unread'
  if (task.phase === 'running') return 'active'
  return 'none'
}

function activeInWindow(task) {
  return task.phase === 'running' && (task.dynamicEligible || taskPinned(task) || task.pendingReply === true)
}

function derivedCycleTier(task) {
  if (task.hidden || task.paused) return 'none'
  const attention = derivedAttentionState(task)
  if (activeInWindow(task)) return 'active'
  if (attention === 'input') return 'attention'
  // Completed-unread keeps its existing activity-window exemption. Continuable
  // tasks join this cycle tier without changing their phase or display group.
  if (hasCompletedUnread(task)) return 'unread'
  if (task.phase === 'stopped') return 'unread'
  if (task.phase === 'completed' && taskPinned(task)) return 'fallback'
  return 'none'
}

/** 显示分组：活着的状态组压过置顶泊位；图钉只留在行上。 */
function derivedDynamicGroup(task) {
  if (task.hidden || task.paused) return 'none'
  const pinned = taskPinned(task)
  // Attention, live work and unread completions keep their status groups even
  // when pinned. The pin is a row marker; the parking-lot group is only for
  // completed-read and unknown pins that have no status group of their own.
  if (isAttentionTaskPhase(task.phase)) return 'input'
  if (task.phase === 'completed' && hasCompletedUnread(task)) return 'unread'
  if (activeInWindow(task)) return 'active'
  if (task.phase === 'stopped') return 'stopped'
  if (pinned) return 'pinned'
  // The activity window retires only unpinned work.
  if (!task.dynamicEligible) return 'none'
  if (task.phase === 'unknown') return task.provider === 'codex' && task.capabilities.open ? 'unknown' : 'none'
  if (task.phase === 'completed') return 'completed'
  return 'none'
}

/** 公开相位、分组、快捷键环都从这里算出；先拍 canonicalPhase，再决定显示组。 */
function finalizeTask(task, pauseStorageReady = true, applyManualPhase = true) {
  const revisionAt = finiteInteger(task.revisionAt)
  const next = { ...task, revisionAt }
  // The hand-set phase stands in only while the canonical phase is `unknown`,
  // and it is applied here — the one point every task passes through — so
  // groups, cycle tier, counts and capabilities all read a single phase rather
  // than an icon that disagrees with the group it sits in.
  //
  // `statusEnteredAt <= manualPhaseSetAt` instead asks whether this is still the
  // one `unknown` stretch that was already running when the user chose. Leaving
  // `unknown` starts a later stretch, so the entry stops applying by itself and
  // a task that drifts back to `unknown` never resurrects a stale answer — with
  // no write on the hot path and nothing to prune.
  //
  // `canonicalPhase` keeps what the evidence actually said. Every judgement
  // ABOUT evidence — the unknown grace window above all — must read it, because
  // `phase` may now be a user's answer, and letting a preference decide whether
  // the task "was previously unknown" would put evidence reasoning in the hands
  // of the UI.
  next.canonicalPhase = next.phase
  if (applyManualPhase && next.manualPhase && next.phase === 'unknown' && finiteInteger(next.statusEnteredAt) <= next.manualPhaseSetAt) {
    next.phase = next.manualPhase
  }
  if (next.planReady && !next.planLifecycleRevision) {
    next.planLifecycleRevision = Math.max(1, next.statusEnteredAt, next.turnStartedAt, next.revisionAt)
  }
  if (!next.planReady) {
    if (next.planLifecycleState === 'unknown') next.planLifecycleRevision = 0
    next.paused = false
  }
  if (next.planReady) {
    next.planArtifactState = 'available'
    next.planArtifactActionable = next.planArtifactActionable !== false
  } else {
    if (!COMPANION_PLAN_ARTIFACT_STATES_V1.includes(next.planArtifactState)) next.planArtifactState = 'unknown'
    next.planArtifactActionable = false
  }
  const planActionable = providerTraits(next.provider).planLifecycle
    && next.planReady && next.planArtifactActionable && next.stateWriteBlocked !== true
    && (isSettledTaskPhase(next.phase) || isAttentionTaskPhase(next.phase))
  const providerCapabilities = next.providerCapabilities || next.capabilities
  next.providerCapabilities = { ...providerCapabilities }
  next.capabilities = {
    ...next.capabilities,
    pause: pauseStorageReady && planActionable && !next.paused,
    resume: pauseStorageReady && planActionable && next.paused,
    executePlan: planActionable && providerCapabilities.executePlan === true,
    ...(typeof providerCapabilities.continueTask === 'boolean' ? { continueTask: providerCapabilities.continueTask
      && next.provider === 'codex' && next.role !== 'child' && next.phase === 'stopped' && !next.planReady } : {})
  }
  // Order matters: a pin's ring tier is decided by the group the list will show
  // it in, so the group has to exist first.
  next.dynamicGroup = derivedDynamicGroup(next)
  next.cycleTier = derivedCycleTier(next)
  return next
}

function semanticTask(task) {
  return {
    key: task.key,
    provider: task.provider,
    kind: task.kind,
    phase: task.phase,
    freshness: task.freshness,
    cycleTier: task.cycleTier,
    dynamicGroup: task.dynamicGroup,
    revisionAt: task.revisionAt,
    statusEnteredAt: task.statusEnteredAt,
    turnStartedAt: task.turnStartedAt,
    terminalAt: task.terminalAt,
    lastQuestionAt: task.lastQuestionAt,
    createdAt: task.createdAt,
    displayOrder: task.displayOrder,
    cycleOrder: task.cycleOrder,
    attentionOrder: task.attentionOrder,
    hidden: task.hidden,
    unreadKnown: task.unreadKnown,
    unread: task.unread,
    planImplementation: task.planImplementation,
    planReady: task.planReady,
    planLifecycleRevision: task.planLifecycleRevision,
    planLifecycleState: task.planLifecycleState || (task.planReady ? 'ready' : 'unknown'),
    planArtifactState: task.planArtifactState || (task.planReady ? 'available' : 'unknown'),
    planArtifactActionable: task.planArtifactActionable === true,
    paused: task.paused,
    turnMode: task.turnMode,
    idleConfirmed: task.idleConfirmed,
    localPin: task.localPin,
    providerPin: task.providerPin,
    providerPinOrder: task.providerPinOrder,
    providerPinAuthority: task.providerPinAuthority,
    providerPinFreshness: task.providerPinFreshness,
    manualPhase: task.manualPhase,
    manualPhaseSetAt: task.manualPhaseSetAt,
    dynamicEligible: task.dynamicEligible,
    capabilities: task.capabilities,
    displayName: task.displayName,
    originalTitle: task.originalTitle,
    alias: task.alias,
    projectKey: task.projectKey,
    projectName: task.projectName,
    projectKind: task.projectKind,
    topology: task.topology,
    completedUnread: task.completedUnread,
    pendingReply: task.pendingReply === true,
    codexStatus: task.codexStatus
  }
}

function assignSemanticRevision(previous, next) {
  const changed = !previous || JSON.stringify(semanticTask(previous)) !== JSON.stringify(semanticTask(next))
  next.semanticRevision = previous
    ? changed ? finiteInteger(previous.semanticRevision, 1) + 1 : finiteInteger(previous.semanticRevision, 1)
    : Math.max(1, finiteInteger(next.semanticRevision, 1))
  return { task: next, changed }
}

function activeBadgeKeys(tasks) {
  return tasks.filter(task => !task.hidden && !task.paused && task.capabilities.open
    && activeInWindow(task)).map(task => task.key)
}

function adjustBadgeCounts(counts, task, direction) {
  if (task.hidden || task.paused || !task.capabilities.open) return
  if (derivedAttentionState(task) === 'input') counts.input += direction
  if (activeInWindow(task)) counts.active += direction
  if (hasCompletedUnread(task)) counts.unread += direction
}

function buildViews(tasks, counts) {
  const views = emptyViews()
  const visible = tasks.filter((task) => !task.hidden && !task.paused)
  views.pausedKeys = tasks.filter((task) => task.paused).sort(compareByLatestQuestion).map((task) => task.key)
  for (const group of Object.keys(views.groups)) {
    views.groups[group] = visible
      .filter((task) => task.dynamicGroup === group)
      .sort(group === 'pinned' ? compareByPinnedOrder : compareByLatestQuestion)
      .map((task) => task.key)
  }
  // Badges count openable tasks in each state, including lower tiers currently
  // suppressed by the generic cycle. Dedicated entries remain available.
  if (counts) views.counts = counts
  else {
    const countable = visible.filter((task) => task.capabilities.open)
    views.counts.input = countable.filter((task) => derivedAttentionState(task) === 'input').length
    views.counts.active = activeBadgeKeys(tasks).length
    views.counts.unread = countable.filter(hasCompletedUnread).length
  }

  const cycleCandidates = [...visible]
    .filter((task) => task.capabilities.open && task.cycleTier !== 'none')
    .sort(compareByLatestQuestion)
  views.cycleKeys = CYCLE_TIER_ORDER.map((tier) => cycleCandidates
    .filter((task) => task.cycleTier === tier)
    .map((task) => task.key)).find((keys) => keys.length > 0) || []

  const attention = [...visible].sort(compareByLatestQuestion)
  const inputAttention = attention
    .filter((task) => task.capabilities.open && derivedAttentionState(task) === 'input')
    .map((task) => task.key)
  // Direct attention actions are exact: "待输入" must never fall through to
  // an unrelated pinned/completed task. Membership is state-earned, so a
  // pinned waiting-input task is in the input group and this entry.
  views.attentionKeys.input = inputAttention
  // The dedicated unread entry retains RAW188: real unread completions first,
  // then parked pins (including unknown pins). It does not inherit the generic
  // cycle's RAW222 tiers or its continuable-task membership.
  const unreadAttention = attention
    .filter((task) => task.capabilities.open && hasCompletedUnread(task))
  const pinnedOrder = new Map(views.groups.pinned.map((key, index) => [key, index]))
  const pinnedAttention = attention
    .filter((task) => task.capabilities.open && taskPinned(task) && task.dynamicGroup === 'pinned')
    .sort((left, right) => (pinnedOrder.get(left.key) ?? 0) - (pinnedOrder.get(right.key) ?? 0))
  views.attentionKeys.completedUnread = (unreadAttention.length > 0 ? unreadAttention : pinnedAttention)
    .map((task) => task.key)
  views.attentionKeys.archive = attention
    .filter((task) => task.capabilities.archive)
    .map((task) => task.key)
  return views
}

function semanticPackage(packageValue, previous) {
  const header = JSON.stringify({
    enabled: packageValue.enabled,
    providers: packageValue.providers,
    complete: packageValue.complete,
    usableProviders: packageValue.usableProviders,
    freshness: packageValue.freshness,
    topologyRevision: packageValue.topologyRevision,
    // Health generations order evidence internally; advancing them without a
    // status/error transition must not fan out a new global snapshot revision.
    providerHealth: Object.fromEntries(PROVIDERS.map((provider) => [provider, {
      status: packageValue.providerHealth?.[provider]?.status || 'unavailable',
      errorCode: packageValue.providerHealth?.[provider]?.errorCode || ''
    }])),
    focusedKey: packageValue.focusedKey || ''
  })
  // The only caller comparing against a previous package is a navigation
  // focus update. Retain the published snapshot, not a second serialization
  // of every task on each actual change. Compare content on reference drift.
  const { tasks, views } = packageValue
  if (previous && header === previous.header) {
    if (tasks === previous.tasks && views === previous.views) return previous
    if (JSON.stringify({ tasks: tasks.map(semanticTask), views })
      === JSON.stringify({ tasks: previous.tasks.map(semanticTask), views: previous.views })) return previous
  }
  return { header, tasks, views }
}

/** Kernel 工厂：私有图只在这里；对外只发根任务 Snapshot。 */
function createCompanionTaskKernel(dependencies = {}) {
  const now = typeof dependencies.now === 'function' ? dependencies.now : Date.now
  const setTimer = typeof dependencies.setTimeout === 'function' ? dependencies.setTimeout : setTimeout
  const clearTimer = typeof dependencies.clearTimeout === 'function' ? dependencies.clearTimeout : clearTimeout
  const notify = typeof dependencies.notify === 'function' ? dependencies.notify : () => {}
  const record = typeof dependencies.record === 'function' ? dependencies.record : () => {}
  const diagnosticTaskRef = typeof dependencies.diagnosticTaskRef === 'function' ? dependencies.diagnosticTaskRef : () => ''
  // A kernel owns one diagnostic salt and one graph. Never share cache entries across instances.
  const reuseKernelResources = globalThis.process?.env?.EYPC_RESOURCE_KERNEL !== '0'
  let diagnosticProjection = null
  const diagnosticMemberSignatures = new Map()
  const diagnosticStateSignatures = new Map()
  const diagnosticActivitySignatures = new Map()
  const diagnosticByPackage = new WeakMap()
  let lastDiagnostic = null
  let lastOpenIdentity = reuseKernelResources ? new Map() : '[]'
  const preflight = typeof dependencies.preflight === 'function' ? dependencies.preflight : null
  const refreshProviders = typeof dependencies.refreshProviders === 'function' ? dependencies.refreshProviders : null
  const persistPlanPause = typeof dependencies.persistPlanPause === 'function' ? dependencies.persistPlanPause : () => true
  const persistInteractionTombstones = typeof dependencies.persistInteractionTombstones === 'function'
    ? dependencies.persistInteractionTombstones
    : () => true
  const migrateHiddenPlan = typeof dependencies.migrateHiddenPlan === 'function' ? dependencies.migrateHiddenPlan : () => true
  const applyPreference = typeof dependencies.applyPreference === 'function' ? dependencies.applyPreference : null
  const initial = dependencies.initialConfiguration && typeof dependencies.initialConfiguration === 'object'
    ? dependencies.initialConfiguration
    : {}
  let enabled = initial.enabled === true
  let providers = providerShape(initial.providers || {})
  let dynamicWindowMs = Math.max(1, Math.min(24 * 30, finiteInteger(initial.dynamicTaskWindowHours, 168))) * 60 * 60 * 1_000
  let activeLease = 0
  let leaseSequence = 0
  let packageSequence = 0
  let topologySequence = 0
  let topologyFingerprint = ''
  let topologyMemberIndex = null
  let nodeStructureFence = 0
  let relationFence = 0
  let openInteractionsByTask = null
  const noOpenInteractions = []
  const stableInteractionInputs = reuseKernelResources ? new WeakMap() : null
  let currentPackage = emptyPackage(providers)
  let packageContinueReady = false
  const relationCoverageRestamped = new Set()
  let settledCoverageFence = ''
  // A new watermark must not turn every touched member into a dirty root
  // on the next real transition. Point straight at its original input.
  const projectionOrigins = new WeakMap()
  const providerEpochs = Object.fromEntries(PROVIDERS.map((provider) => [provider, 0]))
  const codexRolloutWithdrawals = new Map()
  const providerCacheStates = new Map()
  let lastReducedEvidence = null
  const taskIncarnations = new Map()
  let codexPinMembers = new Map()
  let codexPinObservation = null
  let tasksByKey = new Map()
  let indexedTasks = null
  const lastDraftRevisionByProducer = new Map()
  let lastSemantic = semanticPackage(currentPackage)
  let semanticFocus = currentPackage.focusedKey
  let semanticLease = activeLease
  let disposed = false
  let preflightInFlight = null
  let visibilityTimer = null
  let nextVisibilityTransitionAt = 0
  let eligibilityCheckedAt = 0
  let eligibilityExpiresAt = 0
  const archiveTombstones = new Map()
  // Dynamic Provider observations stay process-private. Public snapshots are
  // rebuilt from this retained graph and expose roots plus aggregate counts
  // only; child/family/relation identities never cross the bridge.
  const nodeStore = new Map()
  const relationStore = new Map()
  const relationRevocations = new Map()
  const interactionStore = new Map()
  const completeCodexRequestSets = new Map()
  const interactionTombstones = new Map()
  let interactionTombstonesChanged = false
  const packageListeners = new Set()
  const pauseReceipts = new Map()
  let pauseRecoveryPending = Array.isArray(dependencies.initialBlockedPauseKeys)
  let unavailablePauseKeys = new Set(dependencies.initialBlockedPauseKeys || [])
  const protectedPauseGroupKeys = new Set()
  function refreshPauseProtection() {
    if (!pauseRecoveryPending) return
    const state = dependencies.refreshPauseStorage()
    unavailablePauseKeys = state.ready || Array.isArray(state.blockedKeys) ? new Set(state.blockedKeys) : null
    if (!state.ready) return
    pauseRecoveryPending = false
    pauseReceipts.clear()
    for (const receipt of state.receipts) pauseReceipts.set(receipt.key, receipt)
    for (const [key, task] of nodeStore) {
      // Recovery also restores action eligibility, even when paused stays false.
      if (reuseKernelResources) nodeStore.set(key, applyPauseReceipt({ ...task }))
      else applyPauseReceipt(task)
    }
  }
  const attentionSeen = {
    input: new Set(),
    completedUnread: new Set()
  }
  const attentionWalks = {
    input: [],
    completedUnread: []
  }
  const attentionRounds = {
    input: 0,
    completedUnread: 0
  }
  const inputAttentionStates = new Map()
  let unreadFallback = false
  const readAcknowledgements = new Map()
  const shortcutReads = createShortcutReadReceipts()
  let shortcutReadInputs = new Map()
  const consumerAcknowledgements = new Map()
  const visiblePackageHistory = []
  const visiblePresentations = new Set(['visible', 'hidden', 'not-in-viewport', 'not-displayed', 'empty'])
  const mainBadgeKeys = ['active', 'input', 'unread']
  const commandInFlight = new Map()
  const commandResults = new Map()
  const commandQueues = new Map()
  const pendingAttention = new Set()
  for (const value of Array.isArray(dependencies.initialPauseReceipts) ? dependencies.initialPauseReceipts : []) {
    if (!value || typeof value !== 'object' || typeof value.key !== 'string') continue
    const revision = finiteInteger(value.planLifecycleRevision)
    if (!revision || value.paused !== true) continue
    pauseReceipts.set(value.key, { planLifecycleRevision: revision, paused: true, updatedAt: finiteInteger(value.updatedAt) })
  }

  const actions = createCompanionTaskActions({
    adapters: dependencies.hostRegistry?.registryRevision === providerRegistry.revision
      ? dependencies.hostRegistry.adapters
      : createCompanionHostRegistry(dependencies.adapters).adapters,
    notify,
    now,
    record,
    onProviderFailure: (provider, errorCode) => markProviderDegraded(provider, errorCode)
  })
  const navigation = createCompanionNavigation({
    coalesceMs: dependencies.coalesceMs,
    setTimeout: setTimer,
    clearTimeout: clearTimer,
    queueMicrotask: dependencies.queueMicrotask,
    record,
    getPairedCycleTarget: dependencies.getPairedCycleTarget,
    captureTarget: (target) => {
      const task = taskForKey(target.key)
      const context = {
        epoch: providerEpochs[target.provider],
        incarnation: taskIncarnations.get(target.key),
        lifecycle: openLifecycle(task),
        attention: Object.fromEntries(Object.keys(attentionRounds).map((kind) => [kind, captureAttention(kind, task)]))
      }
      if (target.provider === 'orca') {
        const inputs = shortcutReadInputs.get(target.key)
        const token = hasCompletedUnread(task)
          ? shortcutReads.capture(inputs?.task, inputs?.members, 'task-cycle') : null
        let completion = null
        if (token && typeof dependencies.captureOrcaShortcutCompletion === 'function') {
          try {
            const paneKey = target.key.startsWith('orca:') ? target.key.slice(5) : target.actionAlias
            const candidate = dependencies.captureOrcaShortcutCompletion(paneKey)
            const member = inputs.members?.length === 1 ? inputs.members[0] : null
            if (candidate && member?.key === target.key && member.causalKey === candidate.completionId
              && finiteInteger(member.turnStartedAt) === finiteInteger(candidate.stateStartedAt)
              && finiteInteger(candidate.stateStartedAt) > 0) completion = candidate
          } catch {}
        }
        context.orcaShortcut = { token, completion }
      }
      return context
    },
    isSameTarget: sameOpenTarget,
    canOpenTarget: (request) => {
      if (disposed || !enabled || providers[request.target.provider] !== true || !sameOpenTarget(request)) return false
      const task = taskForKey(request.target.key)
      if (!task) return request.trustedResolvedTarget === true && currentPackage.complete
      if (!task.capabilities.open) return false
      if (request.cycle && (task.hidden || task.paused)) return false
      if ((request.cycle || request.cacheOnly) && openLifecycle(task) !== request.context.lifecycle) return false
      if (request.attention) {
        return currentAttention(request.attention, task) && !attentionSeen[request.attention.kind].has(request.attention.instance)
      }
      return true
    },
    openTarget: async (target, request) => {
      const before = shortcutReadInputs.get(target.key)
      const source = request?.source || 'task-cycle'
      const orcaShortcut = target.provider === 'orca' && isShortcutSource(source)
      const token = orcaShortcut ? request.context?.orcaShortcut?.token
        : shortcutReads.capture(before?.task, before?.members, source)
      const timing = orcaShortcut && token ? { selectedAt: request.selectedAt, dispatchedAt: Date.now() } : null
      if (timing && request.operationId) timing.operationRef = diagnosticTaskRef('orca', 'shortcut:' + request.operationId)
      const selectedCompletion = request.context?.orcaShortcut?.completion
      if (timing && selectedCompletion) timing.completionRef = diagnosticTaskRef('orca', 'turn:' + selectedCompletion.completionId)
      let commitShortcutView
      const result = await actions.open({
        key: target.key,
        target,
        ...(timing ? {
          shortcutCompletion: request.context?.orcaShortcut?.completion,
          onShortcutTiming(stages) { Object.assign(timing, stages) },
          onShortcutView(commit) { commitShortcutView = commit }
        } : {}),
        trustedResolvedTarget: request?.trustedResolvedTarget === true,
        cacheOnly: request.cycle === true || request.cacheOnly === true || Boolean(request.attention),
        isCurrent: request.isCurrent,
        source,
        operationId: request.operationId
      })
      if (disposed) return result
      const reportShortcut = outcome => record({
        level: 'info', scope: 'task-kernel', event: 'shortcut-local-read',
        outcome, provider: target.provider, taskRef: target.key,
        source: request?.source, operationId: request?.operationId,
        ...(timing ? { details: { ...timing, settledAt: Date.now() } } : {}),
        packageRevision: currentPackage.packageRevision
      })
      if (!sameOpenTarget(request)) {
        if (timing) reportShortcut('stale')
        return result
      }
      const current = shortcutReadInputs.get(target.key)
      const confirmed = orcaShortcut && typeof commitShortcutView === 'function'
      const applied = shortcutReads.accept(token, current?.task, current?.members, result?.outcome,
        orcaShortcut ? confirmed : result?.confirmsRead === true, orcaShortcut ? commitShortcutView : undefined)
      const preserveUnread = orcaShortcut && !applied
        && (Boolean(token) || hasCompletedUnread(taskForKey(target.key)))
      if (preserveUnread) request.preserveShortcutOpportunity = true
      if (result?.outcome === 'opened' || result?.outcome === 'dispatched') {
        request.attentionSettled = markAttentionOpened(taskForKey(target.key), request.context.attention,
          ['card-click', 'manual-row-open', 'manual-quick-jump', 'global-shortcut', 'local-shortcut', 'task-cycle'].includes(source),
          request.attention, preserveUnread)
      }
      if (applied) {
        publishPrivateTopology('shortcut-open-local-read')
        reportShortcut('applied')
      } else if (timing) {
        reportShortcut(confirmed ? 'stale' : 'unconfirmed')
      } else if (!isShortcutSource(source)) {
        acknowledgeOpenedTask(before?.task, result)
      }
      return result
    }
  })
  let navigationLease = 0

  function beginNavigation() {
    const receipt = navigation.begin({ enabled, providers, retainSources: Boolean(refreshProviders) })
    navigationLease = receipt.lease
  }

  beginNavigation()
  navigation.onResult((event) => {
    if (event.outcome !== 'opened' && event.outcome !== 'dispatched') return
    const key = typeof event.key === 'string' ? event.key : ''
    const task = taskForKey(key)
    if (!task) return
    if (currentPackage.focusedKey === key) return
    currentPackage = { ...currentPackage, focusedKey: key }
    const semantic = semanticPackage(currentPackage, lastSemantic)
    if (semantic === lastSemantic) return
    currentPackage.packageRevision = ++packageSequence
    currentPackage.publishedAt = now()
    lastSemantic = semantic
    semanticFocus = currentPackage.focusedKey
    semanticLease = activeLease
    sealDiagnosticRevision()
    retainVisiblePackage(currentPackage)
    emitPackage(currentPackage)
  })

  function sameOpenTarget({ target, context }) {
    return context && context.epoch === providerEpochs[target.provider]
      && context.incarnation === taskIncarnations.get(target.key)
  }

  function openLifecycle(task) {
    return task && JSON.stringify([task.phase, task.turnStartedAt, task.terminalAt, task.statusEnteredAt])
  }

  function interactionStoreKey(interaction) {
    return `${interaction.provider}\0${interaction.taskKey}\0${interaction.branchRef}\0${interaction.interactionRef}`
  }

  function terminalInteractionState(state) {
    return state === 'resolved' || state === 'cancelled' || state === 'execution-started'
  }

  function isPlanInteraction(interaction) {
    return interaction.kind === 'plan-choice' || interaction.kind === 'plan-implementation'
  }

  function planRequestPredatesRunningTurn(interaction, task) {
    return interaction.provider === 'codex' && interaction.exact === true && isPlanInteraction(interaction)
      && task?.provider === 'codex' && task.turnKind === 'turn-running' && task.activityPhase === 'running'
      && task.causalReliable && task.freshness === 'fresh'
      && interaction.turnEpoch > 0 && interaction.sequence < task.causalSequence
      && Math.floor(interaction.turnEpoch / 1000) < Math.floor(task.turnStartedAt / 1000)
  }

  function interactionSupersedes(previous, incoming) {
    if (!previous) return true
    if (incoming.sequence !== previous.sequence) return incoming.sequence > previous.sequence
    if (terminalInteractionState(incoming.state) !== terminalInteractionState(previous.state)) {
      return terminalInteractionState(incoming.state)
    }
    if (incoming.exact !== previous.exact) return incoming.exact === true
    return false
  }

  function recordInteractionTombstone(key, interaction) {
    const previous = interactionTombstones.get(key)
    if (!interactionSupersedes(previous, interaction)) return false
    interactionTombstones.delete(key)
    interactionTombstones.set(key, interaction)
    while (interactionTombstones.size > 20_000) {
      const oldest = interactionTombstones.keys().next().value
      if (!oldest) break
      interactionTombstones.delete(oldest)
    }
    interactionTombstonesChanged = true
    return true
  }

  function retireInteractionForActivity(key, interaction, activity) {
    const removed = interactionStore.delete(key)
    recordInteractionTombstone(key, {
      ...interaction,
      state: 'resolved',
      sequence: Math.max(interaction.sequence, activity.phaseRevision),
      authority: 'provider-live',
      exact: activity.freshness === 'fresh'
    })
    return removed
  }

  for (const value of Array.isArray(dependencies.initialInteractionTombstones)
    ? dependencies.initialInteractionTombstones
    : []) {
    const interaction = normalizeCompanionInteractionEvidenceV1(value)
    if (!interaction || !terminalInteractionState(interaction.state)) continue
    const key = interactionStoreKey(interaction)
    const previous = interactionTombstones.get(key)
    if (interactionSupersedes(previous, interaction)) interactionTombstones.set(key, interaction)
  }

  /** 按 activity sequence 关旧提问并写入墓碑，避免已清掉的 waiting 复活。 */
  function reconcileInteractions(batches, incomingLanes, currentLanes, enabledProviders, activities) {
    let changed = false
    for (const [provider, batch] of Object.entries(batches)) {
      if (!enabledProviders.has(provider)) continue
      const channel = batch.channels.interaction
      const generation = finiteInteger(incomingLanes[provider].interaction)
      const currentGeneration = finiteInteger(currentLanes[provider].interaction)
      for (const requestSet of batch.interactionSets) {
        if (requestSet.complete !== true) continue
        if (provider === 'codex') {
          const latest = completeCodexRequestSets.get(requestSet.taskKey) || 0
          if (requestSet.requestSetRevision < latest) continue
          if (!latest && nodeStore.has(requestSet.taskKey)) changed = true
          completeCodexRequestSets.set(requestSet.taskKey, requestSet.requestSetRevision)
        }
        const present = new Set(batch.interactions
          .filter((interaction) => interaction.taskKey === requestSet.taskKey
            && interaction.requestSetRevision === requestSet.requestSetRevision)
          .map(interactionStoreKey))
        for (const [key, interaction] of interactionStore) {
          if (interaction.provider !== provider
            || interaction.taskKey !== requestSet.taskKey
            || finiteInteger(interaction.requestSetRevision) > requestSet.requestSetRevision
            || present.has(key)) continue
          changed = interactionStore.delete(key) || changed
          recordInteractionTombstone(key, {
            ...interaction,
            state: 'resolved',
            sequence: Math.max(interaction.sequence, requestSet.requestSetRevision),
            requestSetRevision: requestSet.requestSetRevision,
            authority: 'provider-snapshot',
            exact: true
          })
        }
      }
      if (channel.mode === 'snapshot' && channel.complete && generation >= currentGeneration) {
        const present = new Set(batch.interactions.map(interactionStoreKey))
        for (const [key, interaction] of interactionStore) {
          if (interaction.provider !== provider || present.has(key) || interaction.sequence > generation) continue
          changed = interactionStore.delete(key) || changed
          recordInteractionTombstone(key, {
            ...interaction,
            state: 'resolved',
            sequence: Math.max(interaction.sequence, generation),
            authority: 'provider-snapshot',
            exact: true
          })
        }
      }
      const removed = new Set(channel.removedKeys)
      if (removed.size) {
        for (const [key, interaction] of interactionStore) {
          if (interaction.provider !== provider
            || !removed.has(interaction.interactionRef) && !removed.has(interaction.taskKey)) continue
          changed = interactionStore.delete(key) || changed
          recordInteractionTombstone(key, {
            ...interaction,
            state: 'resolved',
            sequence: Math.max(interaction.sequence, generation),
            authority: 'provider-live',
            exact: true
          })
        }
      }
      for (const interaction of batch.interactions) {
        const key = interactionStoreKey(interaction)
        if (terminalInteractionState(interaction.state)) {
          if (provider === 'codex' && !interactionSupersedes(interactionStore.get(key), interaction)) continue
          changed = interactionStore.delete(key) || changed
          recordInteractionTombstone(key, interaction)
          continue
        }
        // A resolved instance can never be reopened. Providers must emit a new
        // anonymous interactionRef for a genuinely new request instance.
        if (interactionTombstones.has(key) || provider === 'codex'
          && interaction.requestSetRevision < (completeCodexRequestSets.get(interaction.taskKey) || 0)) continue
        const current = provider === 'codex' ? nodeStore.get(interaction.taskKey) : null
        if (planRequestPredatesRunningTurn(interaction, current)) {
          changed = retireInteractionForActivity(key, interaction, current) || changed
          continue
        }
        const previous = interactionStore.get(key)
        // A later execution item enriches an existing request. Its identity,
        // opening time and attention-walk generation must not change.
        const sameQuestion = interaction.asyncTurnKey && previous?.asyncTurnKey === interaction.asyncTurnKey
        if (interactionSupersedes(previous, interaction)) {
          interactionStore.set(key, sameQuestion && previous.executionContinued
            ? { ...interaction, executionContinued: true } : interaction)
          changed = true
        } else if (sameQuestion && previous.sequence === interaction.sequence
          && interaction.executionContinued && !previous.executionContinued) {
          interactionStore.set(key, { ...previous, executionContinued: true })
          changed = true
        }
      }
      const opened = batch.interactions.filter(request => request.state === 'opened')
      const openedKeys = new Set(opened.map(interactionStoreKey))
      const openedTaskKeys = new Set(opened.map(request => request.taskKey))
      for (const activity of activities) {
        const { key: taskKey, phaseRevision: sequence } = activity
        if (activity.provider !== provider || !sequence || activity.phase === 'unknown'
          || provider !== 'codex' && openedTaskKeys.has(taskKey)) continue
        for (const [key, interaction] of interactionStore) {
          if (interaction.provider !== provider || interaction.taskKey !== taskKey) continue
          const exactCodexRequest = provider === 'codex' && interaction.exact
          if (exactCodexRequest && isPlanInteraction(interaction)) {
            if (!planRequestPredatesRunningTurn(interaction, activity)) continue
          } else {
            if (interaction.sequence > sequence || openedKeys.has(key)) continue
            if (exactCodexRequest && !(activity.phase === 'running'
              && activity.freshness === 'fresh' && interaction.turnEpoch > 0 && activity.turnStartedAt > interaction.turnEpoch)) continue
          }
          changed = retireInteractionForActivity(key, interaction, activity) || changed
        }
      }
    }
    return changed
  }

  function rebuildOpenInteractionIndex() {
    const index = new Map()
    for (const interaction of interactionStore.values()) {
      if (interaction.state !== 'opened') continue
      const id = `${interaction.provider}\0${interaction.taskKey}`
      let bucket = index.get(id)
      if (!bucket) index.set(id, bucket = [])
      bucket.push(interaction)
    }
    openInteractionsByTask = index
  }

  function taskOpenInteractions(task) {
    if (!interactionStore.size) return noOpenInteractions
    if (openInteractionsByTask) return openInteractionsByTask.get(`${task.provider}\0${task.key}`) || noOpenInteractions
    return [...interactionStore.values()].filter((interaction) => (
      interaction.provider === task.provider
      && interaction.taskKey === task.key
      && interaction.state === 'opened'
    ))
  }

  function sameMemberStatus(task, memberStatus) {
    if (!memberStatus) return !task.memberStatus
    return isDeepStrictEqual(task.memberStatus, memberStatus)
  }

  function codexGoalForTurn(task) {
    const goal = task.codexState?.goal
    // Retain the last active Goal while its completion is being checked.
    if (goal?.status === 'active') return 'active'
    if (goal?.freshness !== 'fresh' || goal.status === 'unknown' || goal.status === 'none') return ''
    if (task.activityPhase === 'running') return ''
    if (goal.updatedAt && task.turnStartedAt > goal.updatedAt) return ''
    if ((!goal.updatedAt || task.turnStartedAt === goal.updatedAt)
      && goal.sequence > 0 && task.causalSequence > goal.sequence) return ''
    return goal.status
  }

  // A supplementary Turn does not consume a Plan. Its old revision can
  // remain in the artifact lane without providing controls for the new Turn.
  function hasCurrentPlanArtifact(task) {
    return task?.planReady === true && (task.provider !== 'codex'
      || (finiteInteger(task.turnStartedAt) || finiteInteger(task.terminalAt)) <= task.planLifecycleRevision)
  }

  function onlyAsyncQuestions(task, interactions = taskOpenInteractions(task)) {
    return task.provider === 'codex' && Boolean(task.causalKey) && interactions.length > 0
      && interactions.every(request => request.kind === 'user-input' && request.exact === true
        && request.taskKey === task.key && request.asyncTurnKey === task.causalKey)
  }

  function executingCodexTurn(task) {
    return task.provider === 'codex' && task.activityPhase === 'running' && task.turnKind === 'turn-running'
      && task.causalReliable === true && Boolean(task.causalKey) && task.codexState?.threadStatus !== 'systemError'
      && !task.terminalAt && !task.codexState?.submissionPending
  }

  /** RAW-207: an open interaction may coexist with the underlying Turn. */
  function applyInteractionProjection(task) {
    const turnPhase = isKnownTaskPhase(task.activityPhase) ? task.activityPhase : task.phase
    const interactions = taskOpenInteractions(task)
    const goal = codexGoalForTurn(task)
    const goalStopped = CODEX_STOPPED_GOALS.has(goal)
    const planReady = hasCurrentPlanArtifact(task)
    const verifiesGoal = task.codexState?.goal?.observed === true && task.codexState.goal.freshness === 'verifying'
    const basePhase = goal === 'active' || task.goalVerificationRunning ? 'running' : goalStopped ? 'stopped'
      : verifiesGoal && isTerminalTaskPhase(turnPhase) ? 'unknown' : turnPhase
    const approval = interactions.some((interaction) => interaction.kind === 'approval')
    const continued = basePhase === 'running' && executingCodexTurn(task) && onlyAsyncQuestions(task, interactions)
      && interactions.every(request => request.executionContinued === true)
    const phase = approval ? 'waiting-approval' : interactions.length && !continued ? 'waiting-input' : basePhase
    const planImplementation = interactions.length > 0 && !approval
      && interactions.every(isPlanInteraction)
    // Before its first Turn, a Side can be known without having an activity phase.
    const noTurn = task.role === 'child' && phase === 'unknown' && task.turnKind === 'unknown'
      && !task.causalKey && !task.turnStartedAt && !task.terminalAt
      && task.codexState?.emptyTurnHistory === true && !task.codexState.submissionPending
      && ['idle', 'notLoaded'].includes(task.codexState.threadStatus)
      && task.codexState.goal.status === 'none' && task.codexState.goal.freshness === 'fresh' && !planReady
      && !(task.unreadKnown && task.unread)
    const memberStatus = task.provider === 'codex' ? {
      phase,
      turn: noTurn ? 'not-started' : task.turnKind || 'unknown',
      goal,
      threadStatus: task.codexState?.threadStatus || 'unknown',
      verifying: !noTurn && (task.freshness === 'verifying' || verifiesGoal),
      pending: [...new Set(interactions.map((interaction) => interaction.kind))],
      planReady,
      submissionPending: task.codexState?.submissionPending === true
    } : undefined
    // Blocking input/approval owns presentation even while the Turn is
    // still open. An async request stays in the store during work. A newer running
    // epoch without this instance clears the store first, so this cannot
    // resurrect stale waiting. Completed-unread stays a settled backlog
    // state, never a transition frame between running and waiting.
    if (interactions.length) {
      const selectedSequence = Math.max(...interactions.map((interaction) => interaction.sequence))
      const selectedTurnEpoch = Math.max(...interactions.map((interaction) => interaction.turnEpoch), 0)
      if (task.phase === phase
        && task.planImplementation === planImplementation
        && finiteInteger(task.phaseRevision) >= selectedSequence) {
        return sameMemberStatus(task, memberStatus) ? task : { ...task, memberStatus }
      }
      return finalizeCanonicalTask({
        ...task,
        phase,
        memberStatus,
        phaseRevision: Math.max(finiteInteger(task.phaseRevision), selectedSequence),
        statusEnteredAt: selectedTurnEpoch || finiteInteger(task.statusEnteredAt),
        planImplementation
      })
    }
    if (task.phase === basePhase && task.planImplementation !== true) {
      return sameMemberStatus(task, memberStatus) ? task : { ...task, memberStatus }
    }
    return finalizeCanonicalTask({
      ...task,
      phase: basePhase,
      memberStatus,
      planImplementation: false
    })
  }

  function refreshInteractionProjections() {
    rebuildOpenInteractionIndex()
    try {
      for (const [key, task] of nodeStore) {
        // Only memoize an actual fixed point. A changed task must pass the
        // projection again before we can skip it, even with identical requests.
        const prior = stableInteractionInputs?.get(task)
        if (prior && sameInteractionRefs(prior, taskOpenInteractions(task))) continue
        const next = applyInteractionProjection(task)
        if (next !== task) nodeStore.set(key, next)
        else stableInteractionInputs?.set(task, taskOpenInteractions(task))
      }
    } finally {
      openInteractionsByTask = null
    }
  }

  function clearVisibilityTimer() {
    if (visibilityTimer) clearTimer(visibilityTimer)
    visibilityTimer = null
    nextVisibilityTransitionAt = 0
  }

  /**
   * Identity of "the thing the user has already visited" for one attention queue.
   *
   * An aggregate root recomputes `revisionAt`, `statusEnteredAt`, `turnStartedAt`
   * and `terminalAt` as max-over-members, so ordinary subtask churn moved all
   * four on a task that had not itself changed. That invalidated its recorded
   * visit, the walk jumped back to it, and the tail of the queue was never
   * reached — read by the user as the pinned order being scrambled.
   *
   * A parked pin is the extreme case: it is exactly the pin group — finished and
   * already read, or `unknown` — and it has no new instance to revisit at all,
   * so its identity is fixed until it leaves the queue. Reading the group rather
   * than restating its phases is what keeps that true: this test used to spell
   * out `completed && !unread`, so when the queue grew to serve `unknown` pins
   * they fell through to the lifecycle anchor and subtask churn revived them.
   * Everything else keeps a lifecycle anchor, but `revisionAt` — a pure
   * "something changed" counter carrying no instance meaning — drops to a last
   * resort so the key can never be empty.
   */
  function inputAttentionSignals(key) {
    const inputs = shortcutReadInputs.get(key)
    const members = inputs?.members
    const nodes = Array.isArray(members) ? members : []
    const requests = new Set()
    const waiting = new Map()
    for (const node of nodes) {
      const interactions = taskOpenInteractions(node)
      if (!isAttentionTaskPhase(node.phase) && !onlyAsyncQuestions(node, interactions)) continue
      waiting.set(node.key, {
        anchor: Math.max(finiteInteger(node.statusEnteredAt), finiteInteger(node.turnStartedAt)),
        exact: interactions.length > 0
      })
      for (const interaction of interactions) {
        requests.add(JSON.stringify([interactionStoreKey(interaction), finiteInteger(interaction.turnEpoch)]))
      }
    }
    return { requests, waiting }
  }

  function syncInputAttentionStates(packageValue = currentPackage) {
    const keys = new Set(packageValue.views?.attentionKeys?.input || [])
    for (const key of inputAttentionStates.keys()) if (!keys.has(key)) inputAttentionStates.delete(key)
    for (const key of keys) {
      const signals = inputAttentionSignals(key)
      const previous = inputAttentionStates.get(key)
      if (!previous) {
        inputAttentionStates.set(key, { generation: 1, ...signals })
        continue
      }
      const addedRequest = [...signals.requests].some((signal) => !previous.requests.has(signal))
      const addedWaiting = [...signals.waiting].some(([memberKey, waiting]) => (
        !waiting.exact && (!previous.waiting.has(memberKey) || waiting.anchor > previous.waiting.get(memberKey).anchor)
      ))
      const generation = previous.generation + (addedRequest || addedWaiting ? 1 : 0)
      inputAttentionStates.set(key, { generation, ...signals })
    }
  }

  function attentionInstance(kind, task) {
    if (!task) return ''
    if (kind === 'input') {
      const state = inputAttentionStates.get(task.key)
      return state ? `input:${task.key}:${state.generation}` : ''
    }
    if (!hasCompletedUnread(task)) return `${kind}:${task.key}:pinned`
    if (task.provider === 'codex') {
      const members = shortcutReadInputs.get(task.key)?.members || []
      const unreadMembers = members
        .filter((member) => member.unreadKnown === true && member.unread === true && member.activityPhase === 'completed')
        .map((member) => JSON.stringify(member.causalKey
          ? [member.key, member.causalDomain, member.causalKey]
          : [member.key, member.turnStartedAt, member.terminalAt, member.statusEnteredAt]))
        .sort()
      if (unreadMembers.length) return `${kind}:${task.key}:${unreadMembers.join(',')}`
    }
    const lifecycleAt = Math.max(
      finiteInteger(task.statusEnteredAt),
      finiteInteger(task.terminalAt),
      finiteInteger(task.turnStartedAt)
    )
    const anchor = lifecycleAt > 0 ? lifecycleAt : finiteInteger(task.revisionAt)
    return anchor > 0 ? `${kind}:${task.key}:${anchor}` : ''
  }

  function attentionEntries(kind, packageValue = currentPackage) {
    const taskByKey = new Map(packageValue.tasks.map((task) => [task.key, task]))
    const entries = []
    const instances = new Set()
    for (const key of packageValue.views.attentionKeys[kind] || []) {
      const task = taskByKey.get(key)
      const instance = attentionInstance(kind, task)
      if (!instance || instances.has(instance)) continue
      instances.add(instance)
      entries.push({ key, instance })
    }
    return entries
  }

  function resetAttentionWalk(kind, packageValue = currentPackage) {
    attentionWalks[kind] = attentionEntries(kind, packageValue)
    return attentionWalks[kind]
  }

  function reconcileAttentionProgress(packageValue = currentPackage, reorder = false) {
    syncInputAttentionStates(packageValue)
    for (const kind of ['input', 'completedUnread']) {
      const current = attentionEntries(kind, packageValue)
      if (kind === 'completedUnread') {
        const fallback = current.length > 0 && !hasCompletedUnread(taskForKey(current[0].key))
        if (fallback !== unreadFallback) {
          unreadFallback = fallback
          attentionRounds.completedUnread += 1
          attentionSeen.completedUnread.clear()
        }
      }
      const currentByInstance = new Map(current.map((entry) => [entry.instance, entry]))
      const valid = new Set(currentByInstance.keys())
      for (const instance of attentionSeen[kind]) if (!valid.has(instance)) attentionSeen[kind].delete(instance)

      const retained = attentionWalks[kind]
        .filter((entry) => currentByInstance.has(entry.instance))
        .map((entry) => currentByInstance.get(entry.instance))
      const retainedInstances = new Set(retained.map((entry) => entry.instance))
      const added = current.filter((entry) => !retainedInstances.has(entry.instance))
      if (kind === 'input' && added.length) {
        attentionSeen.input.clear()
        attentionWalks.input = current
        attentionRounds.input += 1
        continue
      }
      attentionWalks[kind] = reorder ? current : [...added, ...retained]
    }
  }

  function captureAttention(kind, task) {
    if (!task || !currentPackage.views.attentionKeys[kind].includes(task.key)) return null
    const instance = attentionInstance(kind, task)
    return instance ? { kind, round: attentionRounds[kind], instance, key: task.key } : null
  }

  function currentAttention(receipt, task) {
    return receipt && task?.key === receipt.key && receipt.round === attentionRounds[receipt.kind]
      && currentPackage.views.attentionKeys[receipt.kind].includes(task.key)
      && attentionInstance(receipt.kind, task) === receipt.instance
  }

  function markAttentionOpened(task, receipts, rotate, requested, preserveCompletedUnread = false) {
    let settled = false
    for (const kind of ['input', 'completedUnread']) {
      if (kind === 'completedUnread' && preserveCompletedUnread) continue
      const selected = requested?.kind === kind
      const receipt = selected ? requested : receipts[kind]
      if (!currentAttention(receipt, task)) continue
      if (selected) settled = true
      const instance = receipt.instance
      attentionSeen[kind].add(instance)
      if (!rotate) continue
      const walk = attentionWalks[kind]
      const index = walk.findIndex((entry) => entry.key === task.key && entry.instance === instance)
      if (index < 0) continue
      attentionWalks[kind] = [...walk.slice(index + 1), ...walk.slice(0, index), walk[index]]
    }
    return settled
  }

  function taskTerminalEpoch(task) {
    return Math.max(
      finiteInteger(task?.terminalAt),
      finiteInteger(task?.statusEnteredAt),
      finiteInteger(task?.phaseRevision),
      finiteInteger(task?.revisionAt)
    )
  }

  /** 只有收据 confirmsRead===true 才清 completed-unread；Deep Link 成功不等于已读。 */
  function acknowledgeOpenedTask(task, result) {
    if (result?.confirmsRead !== true) return
    if (!task || !providerTraits(task.provider).readAcknowledgements || task.phase !== 'completed' || task.unread !== true) return
    const current = taskForKey(task.key)
    const epoch = taskTerminalEpoch(task)
    if (!epoch || current?.phase !== 'completed' || taskTerminalEpoch(current) !== epoch) return
    readAcknowledgements.set(task.key, epoch)
    commitLocalTaskState(task, { unread: false, unreadKnown: true }, 'provider-open-read-hint')
  }

  function finalizeCanonicalTask(task, applyManualPhase = false) {
    const anchor = visibilityAnchor(task)
    const next = { ...task }
    if (providerTraits(next.provider).readAcknowledgements && next.unread === true) {
      const acknowledgedEpoch = finiteInteger(readAcknowledgements.get(next.key))
      const terminalEpoch = taskTerminalEpoch(next)
      if (acknowledgedEpoch && terminalEpoch <= acknowledgedEpoch) next.unread = false
      else if (terminalEpoch > acknowledgedEpoch) readAcknowledgements.delete(next.key)
    }
    return finalizeTask({
      ...next,
      dynamicEligible: anchor > 0 && anchor + dynamicWindowMs > now()
    }, true, applyManualPhase)
  }

  function scheduleVisibilityTransition() {
    clearVisibilityTimer()
    if (disposed || !enabled || !currentPackage.tasks.length) return
    const currentTime = now()
    eligibilityCheckedAt = currentTime
    eligibilityExpiresAt = Infinity
    let dueAt = 0
    for (const task of currentPackage.tasks) {
      if (!task.dynamicEligible) continue
      // Even non-waking pins/hidden rows must expire on the next observation.
      const candidate = visibilityAnchor(task) + dynamicWindowMs
      if (candidate < eligibilityExpiresAt) eligibilityExpiresAt = candidate
      // A pin is exempt from the window, so the moment it would have expired is
      // no longer a visibility transition worth waking up for.
      if (task.hidden || task.paused || taskPinned(task) || (task.planReady && (task.phase === 'stopped' || isAttentionTaskPhase(task.phase)))) continue
      if (candidate <= currentTime || (dueAt && candidate >= dueAt)) continue
      dueAt = candidate
    }
    if (!dueAt) return
    nextVisibilityTransitionAt = dueAt
    visibilityTimer = setTimer(() => {
      visibilityTimer = null
      nextVisibilityTransitionAt = 0
      if (disposed) return
      refreshCanonicalTasks('visibility-transition')
    }, Math.min(MAX_TIMER_DELAY_MS, Math.max(1, dueAt - currentTime + 1)))
    visibilityTimer?.unref?.()
  }

  function emitPackage(packageValue) {
    const freezeSpan = freezeTrace.begin('companion.emit-package')
    try {
    for (const listener of packageListeners) {
      try { listener(packageValue) } catch {}
    }

    } finally { freezeTrace.end(freezeSpan) }
  }

  function applyPauseReceipt(task) {
    if (!task.planReady || !task.planLifecycleRevision) {
      task.paused = false
      return task
    }
    const receipt = pauseReceipts.get(task.key)
    task.paused = Boolean(receipt?.paused && receipt.planLifecycleRevision === task.planLifecycleRevision)
    return task
  }

  function writePauseReceipt(task, paused) {
    if (!task?.planReady || !task.planLifecycleRevision) return false
    if (pauseRecoveryPending) return false
    const receipt = {
      key: task.key,
      planLifecycleRevision: task.planLifecycleRevision,
      paused: paused === true,
      updatedAt: now()
    }
    try {
      if (persistPlanPause(receipt) === false) return false
    } catch {
      return false
    }
    if (paused) pauseReceipts.set(task.key, receipt)
    else pauseReceipts.delete(task.key)
    return true
  }

  function retirePauseReceipt(key, revision) {
    if (pauseRecoveryPending || pauseReceipts.get(key)?.planLifecycleRevision !== revision) return
    try {
      if (persistPlanPause({ key, planLifecycleRevision: revision, paused: false, updatedAt: now() }) !== false) {
        pauseReceipts.delete(key)
      }
    } catch {}
  }

  function preparePlanLifecycle(previous, state, evidence, acceptPhase) {
    const next = { ...state }
    if (!previous) {
      if (next.planLifecycleState === 'cleared' && PLAN_CLEAR_REASONS.has(next.planClearReason)) {
        next.planReady = false
        next.planArtifactActionable = false
        next.paused = false
      } else if (next.planLifecycleState === 'ready') {
        next.planReady = true
        next.planArtifactState = 'available'
        next.planArtifactActionable = evidence.planArtifactActionable !== false
        next.planLifecycleRevision = Math.max(1, finiteInteger(next.planLifecycleRevision))
      } else {
        next.planReady = false
        next.planArtifactState = COMPANION_PLAN_ARTIFACT_STATES_V1.includes(next.planArtifactState)
          ? next.planArtifactState
          : 'unknown'
        next.planArtifactActionable = false
        next.planLifecycleRevision = 0
      }
      return applyPauseReceipt(next)
    }
    next.planReady = previous.planReady === true
    next.planLifecycleRevision = finiteInteger(previous.planLifecycleRevision)
    next.planLifecycleState = previous.planLifecycleState || (previous.planReady ? 'ready' : 'unknown')
    next.planClearReason = previous.planClearReason || ''
    next.planArtifactState = previous.planArtifactState || (previous.planReady ? 'available' : 'unknown')
    next.planArtifactActionable = previous.planArtifactActionable === true
    next.paused = previous.paused === true
    if (!acceptPhase) return next
    const evidenceRevision = finiteInteger(evidence.planLifecycleRevision)
    const previousRevision = finiteInteger(previous.planLifecycleRevision)
    const exactClear = evidence.planLifecycleState === 'cleared'
      && PLAN_CLEAR_REASONS.has(evidence.planClearReason)
      && evidenceRevision > previousRevision
    if (exactClear) {
      next.planReady = false
      next.planLifecycleRevision = evidenceRevision
      next.planLifecycleState = 'cleared'
      next.planClearReason = evidence.planClearReason
      next.planArtifactState = COMPANION_PLAN_ARTIFACT_STATES_V1.includes(evidence.planArtifactState)
        ? evidence.planArtifactState
        : evidence.planClearReason === 'cancel' ? 'cancelled'
          : evidence.planClearReason === 'archive' || evidence.planClearReason === 'removal' ? 'removed'
            : evidence.planClearReason === 'execution-start' ? 'executing' : 'consumed'
      next.planArtifactActionable = false
      next.paused = false
      return next
    }
    if (evidence.planLifecycleState === 'ready' || evidence.planReady === true || evidence.planImplementation === true) {
      const explicitRevision = evidenceRevision
      // Provider lifecycle identity outranks generic metadata timestamps. If a
      // compatibility input omits it, retain the established Plan identity and
      // use causal times only for first establishment.
      const revision = explicitRevision || previousRevision || Math.max(
        1,
        finiteInteger(evidence.turnStartedAt),
        finiteInteger(evidence.statusEnteredAt),
        finiteInteger(evidence.revisionAt)
      )
      if (revision < previousRevision || previous.planLifecycleState === 'cleared' && revision === previousRevision) return next
      const replaced = revision !== previousRevision
      next.planReady = true
      next.planLifecycleRevision = revision
      next.planLifecycleState = 'ready'
      next.planClearReason = ''
      next.planArtifactState = 'available'
      next.planArtifactActionable = evidence.planArtifactActionable !== false
      if (replaced) next.paused = false
      applyPauseReceipt(next)
    }
    // `unknown` deliberately retains the last exact Plan lifecycle. A generic
    // request resolution, a metadata refresh, or a supplementary Turn must not
    // erase a ready Plan card.
    return next
  }

  function migrateLegacyHiddenPlan(task) {
    if (!task?.hidden || !task.planReady || !task.planLifecycleRevision) return task
    const migrated = { ...task, hidden: false, paused: true }
    if (!writePauseReceipt(migrated, true)) return task
    let hiddenCleared = false
    try {
      hiddenCleared = migrateHiddenPlan({
        key: migrated.key,
        planLifecycleRevision: migrated.planLifecycleRevision
      }) !== false
    } catch {}
    if (hiddenCleared) return migrated
    writePauseReceipt(migrated, false)
    return task
  }

  function invalidate(reason) {
    clearVisibilityTimer()
    diagnosticActivitySignatures.clear()
    codexRolloutWithdrawals.clear()
    nodeStore.clear()
    relationStore.clear()
    relationRevocations.clear()
    interactionStore.clear()
    completeCodexRequestSets.clear()
    // V7 tombstones are deliberately retained across reducer invalidation and
    // process restart. A configuration/preflight reset is not evidence that a
    // previously resolved native request became current again.
    attentionSeen.input.clear()
    attentionSeen.completedUnread.clear()
    attentionWalks.input = []
    attentionWalks.completedUnread = []
    attentionRounds.input += 1
    attentionRounds.completedUnread += 1
    unreadFallback = false
    inputAttentionStates.clear()
    pendingAttention.clear()
    for (const provider of PROVIDERS) providerEpochs[provider] += 1
    providerCacheStates.clear()
    lastReducedEvidence = null
    taskIncarnations.clear()
    codexPinMembers.clear()
    codexPinObservation = null
    tasksByKey.clear()
    indexedTasks = null
    readAcknowledgements.clear()
    shortcutReads.clear()
    shortcutReadInputs.clear()
    diagnosticProjection = null
    lastDraftRevisionByProducer.clear()
    const next = emptyPackage(providers)
    next.enabled = enabled
    next.publishedAt = now()
    next.packageRevision = ++packageSequence
    next.topologyRevision = ++topologySequence
    topologyFingerprint = ''
    topologyMemberIndex = null
    currentPackage = next
    lastSemantic = semanticPackage(next)
    semanticFocus = next.focusedKey
    semanticLease = activeLease
    sealDiagnosticRevision()
    retainVisiblePackage(currentPackage)
    actions.sync({ enabled, ready: false, providers, targets: [], authoritative: true })
    navigation.sync({ lease: navigationLease, enabled, providers, ready: false, targets: [], cycleKeys: [] })
    emitPackage(currentPackage)
    return reason
  }

  function clearProviderCache(provider) {
    providerEpochs[provider] += 1
    providerCacheStates.delete(provider)
    for (const [key, task] of nodeStore) {
      if (task.provider !== provider) continue
      nodeStore.delete(key)
      readAcknowledgements.delete(key)
    }
    for (const [key, relation] of relationStore) if (relation.provider === provider) relationStore.delete(key)
    for (const key of relationRevocations.keys()) if (key.startsWith(`${provider}\0`)) relationRevocations.delete(key)
    for (const [key, interaction] of interactionStore) if (interaction.provider === provider) interactionStore.delete(key)
    nodeStructureFence += 1
    relationFence += 1
    if (provider === 'codex') {
      codexRolloutWithdrawals.clear()
      completeCodexRequestSets.clear()
      codexPinMembers.clear()
      codexPinObservation = null
    }
  }

  function cacheComplete() {
    return PROVIDERS.every((provider) => !providers[provider] || providerCacheStates.get(provider) === 'cached')
  }

  function isProviderCached(provider) {
    const state = providerCacheStates.get(provider)
    return state === 'cached' || !state && currentPackage.complete && providers[provider] === true
  }

  function publishCacheReset(changedProviders) {
    const sourceGenerations = { ...currentPackage.sourceGenerations }
    const sourceLaneGenerations = { ...currentPackage.sourceLaneGenerations }
    const providerHealth = { ...currentPackage.providerHealth }
    const emptyHealth = emptyProviderHealth(providers)
    const emptyLanes = emptySourceLaneGenerations()
    for (const provider of changedProviders) {
      clearProviderCache(provider)
      sourceGenerations[provider] = 0
      sourceLaneGenerations[provider] = emptyLanes[provider]
      providerHealth[provider] = emptyHealth[provider]
    }
    return publishPrivateTopology('provider-cache-reset', {
      enabled, providers: { ...providers }, complete: cacheComplete(),
      sourceGenerations, sourceLaneGenerations, providerHealth
    })
  }

  function invalidateProvider(provider) {
    if (disposed || !enabled || providers[provider] !== true) return false
    publishCacheReset([provider])
    return true
  }

  function configure(input = {}) {
    const nextEnabled = input.enabled === true
    const nextProviders = providerShape(input.providers || providers)
    const requestedWindowHours = Number.isFinite(Number(input.dynamicTaskWindowHours))
      ? Math.max(1, Math.min(24 * 30, Math.trunc(Number(input.dynamicTaskWindowHours))))
      : dynamicWindowMs / (60 * 60 * 1_000)
    const nextDynamicWindowMs = requestedWindowHours * 60 * 60 * 1_000
    const windowChanged = dynamicWindowMs !== nextDynamicWindowMs
    const codexPinScopeChanged = enabled !== nextEnabled || providers.codex !== nextProviders.codex
    const changed = enabled !== nextEnabled || !sameProviders(providers, nextProviders)
    const changedProviders = PROVIDERS.filter((provider) => providers[provider] !== nextProviders[provider])
    enabled = nextEnabled
    providers = nextProviders
    dynamicWindowMs = nextDynamicWindowMs
    if (changed) {
      beginNavigation()
      if (refreshProviders && enabled && currentPackage.enabled) {
        publishCacheReset(changedProviders)
        if (windowChanged) refreshCanonicalTasks('dynamic-window-changed')
      } else {
        invalidate(enabled ? 'provider-configuration-changed' : 'disabled')
      }
      if (enabled && refreshProviders) warmPendingProviders()
      if (codexPinScopeChanged) dependencies.onCodexPinMembershipChanged?.()
    } else if (windowChanged && currentPackage.tasks.length) {
      refreshCanonicalTasks('dynamic-window-changed')
    }
    return changed || windowChanged
  }

  function publicTaskIndex(tasks) {
    if (reuseKernelResources && indexedTasks === tasks) return tasksByKey
    return new Map(tasks.map(task => [task.key, task]))
  }

  function syncConsumers(packageValue, reorder = false) {
    const freezeSpan = freezeTrace.begin('companion.sync-consumers')
    try {
    const retainedKeys = new Set(packageValue.tasks.map((task) => task.key))
    tasksByKey = publicTaskIndex(packageValue.tasks)
    indexedTasks = packageValue.tasks
    for (const key of taskIncarnations.keys()) if (!retainedKeys.has(key)) taskIncarnations.delete(key)
    for (const key of retainedKeys) if (!taskIncarnations.has(key)) taskIncarnations.set(key, {})
    const nextPinMembers = new Map()
    let addedPinMember = false
    for (const task of packageValue.tasks) {
      if (nodeStore.get(task.key)?.codexNativePin !== true) continue
      const member = codexPinMembers.get(task.key)
      nextPinMembers.set(task.key, member || {})
      addedPinMember ||= !member
    }
    const pinMembersChanged = addedPinMember || nextPinMembers.size !== codexPinMembers.size
    codexPinMembers = nextPinMembers
    if (pinMembersChanged) dependencies.onCodexPinMembershipChanged?.()
    reconcileAttentionProgress(packageValue, reorder)
    for (const key of readAcknowledgements.keys()) if (!retainedKeys.has(key)) readAcknowledgements.delete(key)
    const actionTargets = packageValue.tasks.map(actionTargetForTask)
    const openReady = packageValue.complete || actionTargets.length > 0
    actions.sync({
      enabled,
      providers,
      ready: packageValue.complete,
      openReady,
      authoritative: true,
      targets: actionTargets,
      focusedKey: packageValue.focusedKey,
      attentionKeys: packageValue.views.attentionKeys.archive
    })
    navigation.sync({
      lease: navigationLease,
      enabled,
      providers,
      ready: openReady,
      reorder,
      // Direct row open remains available from the hidden/paused page; only
      // selector-owned cycleKeys and attentionKeys exclude those tasks.
      targets: actionTargets,
      cycleKeys: packageValue.views.cycleKeys,
      groups: packageValue.views.groups
    })

    } finally { freezeTrace.end(freezeSpan) }
  }

  function actionTargetForTask(task) {
    const privateTask = nodeStore.get(task.key)
    return targetFromTask(privateTask ? {
      ...privateTask,
      phase: task.phase,
      revisionAt: task.revisionAt,
      planReady: task.planReady,
      planLifecycleRevision: task.planLifecycleRevision,
      paused: task.paused,
      capabilities: task.capabilities
    } : task)
  }

  function aggregateMemberPhase(members) {
    const live = members.reduce((selected, node) => (
      (AGGREGATE_LIVE_PHASE_PRIORITY[node.phase] || 0) > (AGGREGATE_LIVE_PHASE_PRIORITY[selected] || 0)
        ? node.phase
        : selected
    ), 'unknown')
    if (isLiveTaskPhase(live)) return live
    if (members.length && members.every((node) => node.phase === 'completed')) return 'completed'
    if (members.some((node) => node.phase === 'stopped')
      && members.every((node) => isTerminalTaskPhase(node.phase))) return 'stopped'
    return 'unknown'
  }

  function aggregateMemberUnread(members) {
    if (members.some((node) => node.unreadKnown === true && node.unread === true)) return { known: true, value: true }
    if (members.length && members.every((node) => node.unreadKnown === true && node.unread !== true)) return { known: true, value: false }
    return { known: false, value: false }
  }

  function observedUpper(at, precision) {
    const value = finiteInteger(at)
    if (!(value > 0)) return 0
    if (timestampPrecisionMs(precision) === 1) return value
    if (timestampPrecisionMs(precision) === 1000 || value % 1000 === 0) return value + 999
    return value
  }

  function interruptionUpper(member) {
    const precision = member?.terminalAtPrecisionMs
    return Math.max(
      observedUpper(member?.terminalAt, precision),
      observedUpper(member?.machineRunInterruptedAt, precision),
      observedUpper(member?.ordinarySideInterruptedAt, precision)
    )
  }

  function verifiedHistoricalMember(root, member, relation) {
    if (!root || member?.provider !== 'codex' || member.key === root.key) return false
    if (relation?.exact !== true || relation.parentKey !== root.key || relation.relation !== 'side-thread') return false
    if (member.causalReliable !== true || !member.causalKey || !member.causalDomain || member.causalDomain !== root.causalDomain) return false
    if (root.causalAuthority !== 'terminal' || root.causalReliable !== true || !root.causalKey || root.turnKind !== 'turn-completed') return false
    if (isLiveTaskPhase(member.phase) || isAttentionTaskPhase(member.phase) || taskOpenInteractions(member).length) return false
    if (member.turnKind !== 'turn-interrupted' || !isTerminalTaskPhase(member.phase)) return false
    const goal = member.memberStatus?.goal || member.codexState?.goal?.status || ''
    if (goal && !['none', 'complete', 'unknown'].includes(goal)) return false
    if (member.memberStatus?.submissionPending || member.codexState?.submissionPending) return false
    const confirmedEnd = finiteInteger(member.machineRunInterruptedAt) > 0 || finiteInteger(member.ordinarySideInterruptedAt) > 0
    if (!confirmedEnd) return false
    const rootStart = finiteInteger(root.turnStartedAt)
    const endUpper = interruptionUpper(member)
    return rootStart > 0 && endUpper > 0 && endUpper < rootStart
  }

  /** 根任务聚合：Topology 只给成员图，相位/未读/Plan 只在这里归约。
   * The Kernel is the sole owner of root state aggregation. Topology supplies
   * membership only; it never interprets phase, unread, Plan or capabilities. */
  function aggregateKernelRoot(root, members, relationsByChild) {
    // Current input on the Codex main remains actionable even while a side
    // works. Otherwise aggregate all members: a historical side terminal must
    // never erase the main's newer running/Goal evidence.
    const preserveRootInput = providerTraits(root.provider).rootInputPriority
      && members.length > 1 && isAttentionTaskPhase(root.phase) && !onlyAsyncQuestions(root)
    const planReady = hasCurrentPlanArtifact(root)
    const codexRoot = root.provider === 'codex'
    const completedCodexRoot = codexRoot && root.phase === 'completed'
    const currentMembers = codexRoot
      ? members.filter((member) => !verifiedHistoricalMember(root, member, relationsByChild.get(member.key)))
      : members
    const phaseMembers = preserveRootInput ? [root] : !codexRoot ? members : currentMembers.filter((member) => {
      const relation = relationsByChild.get(member.key)
      if (member.memberStatus?.turn === 'not-started' && relation?.exact === true
        && relation.relation === 'side-thread' && relation.parentKey === root.key) return false
      if (!completedCodexRoot) return true
      if (member.phase !== 'stopped' || member.causalAuthority === 'goal' || taskOpenInteractions(member).length) return true
      if (CODEX_STOPPED_GOALS.has(member.memberStatus?.goal) || member.memberStatus?.submissionPending) return true
      if (member.closedMachineRun === true) {
        const verifiedRoot = verifiedTerminalIdentity(root, 'turn-completed')
        const exactLaggingInterruption = verifiedRoot
          && verifiedTerminalIdentity(member, 'turn-interrupted')
          && member.causalDomain === root.causalDomain
          && relation?.exact === true && relation.relation === 'side-thread' && relation.parentKey === root.key
        if (!verifiedRoot || exactLaggingInterruption) return false
      }
      const interruptedAt = member.ordinarySideInterruptedAt
      const latestEnd = interruptedAt % 1000 === 0 ? interruptedAt + 999 : interruptedAt
      const earlierOrdinaryInterruption = interruptedAt > 0 && latestEnd < root.turnStartedAt
        && root.activityPhase === 'completed' && root.rootCompletionForSideOrder === true
        && (root.causalAuthority === 'inventory' || root.freshness === 'fresh')
        && member.freshness === 'fresh'
        && root.causalDomain && member.causalDomain === root.causalDomain
        && relation?.relation === 'side-thread' && relation.parentKey === root.key
      return !earlierOrdinaryInterruption
    })
    const memberCoverageKnown = (member) => {
      const relation = relationsByChild.get(member.key)
      if (member.memberStatus?.turn === 'not-started' && relation?.exact === true
        && relation.relation === 'side-thread' && relation.parentKey === root.key) return true
      const goal = member.codexState?.goal
      return member.freshness === 'fresh' && completeCodexRequestSets.has(member.key)
        && !taskOpenInteractions(member).length && !member.memberStatus?.submissionPending
        && goal?.observed === true && goal.freshness === 'fresh' && ['none', 'complete'].includes(goal.status)
    }
    const rootTurnSettled = completedCodexRoot && root.activityPhase === 'completed'
      && root.freshness === 'fresh' && root.causalAuthority === 'terminal' && root.causalReliable === true
      && root.idleConfirmed === true && root.codexState?.threadStatus === 'idle'
      && root.causalDomain && root.causalKey && root.turnStartedAt > 0
      && members.every(memberCoverageKnown)
    const historicalMachineMembers = rootTurnSettled ? phaseMembers.filter((member) => {
      const relation = relationsByChild.get(member.key)
      const interruptedAt = finiteInteger(member.machineRunInterruptedAt)
      const latestEnd = interruptedAt % 1000 === 0 ? interruptedAt + 999 : interruptedAt
      return member.closedMachineRun === false && member.machineRunCoverageCurrent === true
        && member.phase === 'stopped' && member.turnKind === 'turn-interrupted'
        && member.causalAuthority === 'terminal' && member.causalReliable === true
        && member.causalDomain === root.causalDomain && member.turnStartedAt > 0
        && interruptedAt >= member.turnStartedAt && latestEnd < root.turnStartedAt
        && relation?.exact === true && relation.relation === 'side-thread' && relation.parentKey === root.key
    }) : []
    const machineFilteredMembers = historicalMachineMembers.length
      ? phaseMembers.filter((member) => !historicalMachineMembers.includes(member))
      : phaseMembers
    // One group per root. Its activity and its reply reminder have independent
    // membership. A child's exact running Turn counts as work for the group,
    // but a goal, a submission, an old failure or a stale open Turn does not.
    const pendingReply = codexRoot
      && machineFilteredMembers.some(member => member.phase === 'running' && executingCodexTurn(member))
      && machineFilteredMembers.some(member => onlyAsyncQuestions(member))
      && machineFilteredMembers.every(member => !isAttentionTaskPhase(member.phase) || onlyAsyncQuestions(member))
    const memberPhase = pendingReply ? 'running' : aggregateMemberPhase(machineFilteredMembers)
    const settledMembers = rootTurnSettled && members.length > 1
      && machineFilteredMembers.every((member) => isTerminalTaskPhase(member.phase)
        && member.freshness === 'fresh' && member.causalReliable === true
        && member.causalDomain === root.causalDomain)
    const groupActivity = root.codexState?.groupActivityConfirmed === true && !settledMembers
    const activityPhase = groupActivity && !isAttentionTaskPhase(memberPhase) ? 'running' : memberPhase
    const main = root.memberStatus
    const confirmedMainStop = codexRoot && root.phase === 'stopped' && activityPhase === 'unknown'
      && (root.causalAuthority === 'terminal' && root.causalReliable && root.freshness === 'fresh'
        || CODEX_STOPPED_GOALS.has(main?.goal) && root.codexState?.goal?.freshness === 'fresh')
    const unread = aggregateMemberUnread(members)
    const liveCount = members.filter((node) => isLiveTaskPhase(node.phase)).length
    const attentionCount = members.filter(node => isAttentionTaskPhase(node.phase) || onlyAsyncQuestions(node)).length
    const errorCount = members.filter((node) => node.error === true).length
    const currentInteractionWaiting = phaseMembers.some((node) => taskOpenInteractions(node).length > 0)
    const planInteractionWaiting = phaseMembers.some((node) => (
      isAttentionTaskPhase(node.phase) && node.planImplementation === true
    ))
    // 成员归约未知时，已验证完成的主轮仍保留已知根显示。真实运行、待答、
    // 当代明确 stopped 继续走当前相位；缺证只留在 stateWriteBlocked。
    const contemporaryBlock = phaseMembers.some((member) => (
      member.key !== root.key
      && !verifiedHistoricalMember(root, member, relationsByChild.get(member.key))
      && (isLiveTaskPhase(member.phase) || isAttentionTaskPhase(member.phase) || member.phase === 'stopped')
    ))
    const retainKnownRootDisplay = codexRoot
      && activityPhase === 'unknown'
      && !contemporaryBlock
      && !currentInteractionWaiting
      && !planInteractionWaiting
      && verifiedTerminalIdentity(root, 'turn-completed')
    const phase = retainKnownRootDisplay ? 'completed'
      : confirmedMainStop ? 'stopped'
      : !codexRoot && unread.value && isAttentionTaskPhase(activityPhase) && !currentInteractionWaiting
        ? 'completed' : activityPhase
    const statusEnteredAt = retainKnownRootDisplay || confirmedMainStop ? root.statusEnteredAt
      : Math.max(0, ...machineFilteredMembers.filter((node) => node.phase === activityPhase)
        .map((node) => finiteInteger(node.statusEnteredAt)))
    const writeMembers = codexRoot ? currentMembers : phaseMembers
    const blocked = writeMembers.some((member) => member.memberStatus?.submissionPending
      || member.memberStatus?.threadStatus === 'systemError')
    const stateWriteBlocked = blocked || activityPhase === 'unknown'
      || writeMembers.some((member) => member.codexState?.goal?.observed && member.codexState.goal.freshness === 'verifying'
        || codexRoot && member.phase === 'unknown' && member.memberStatus?.turn !== 'not-started')
    const sideWorkBlocksPlan = codexRoot && writeMembers.some((member) => member.key !== root.key
      && (isLiveTaskPhase(member.phase) || taskOpenInteractions(member).length > 0
        || CODEX_STOPPED_GOALS.has(member.memberStatus?.goal) || hasCurrentPlanArtifact(member)))
    const rootRequestBlocksPlan = codexRoot && taskOpenInteractions(root)
      .some((request) => request.kind !== 'plan-implementation')
    const goalLimited = ['usageLimited', 'budgetLimited'].includes(main?.goal)
    const verifiedGoalCompletion = ['paused', 'blocked'].includes(main?.goal)
      && main?.turn === 'turn-completed'
      && verifiedTerminalIdentity(root, 'turn-completed')
      && root.codexState?.goal?.observed === true
      && root.codexState.goal.freshness === 'fresh'
      && root.codexState.goal.status === main.goal
    const capabilities = { ...(root.capabilities || {}) }
    if (liveCount > 0 || isLiveTaskPhase(phase) || stateWriteBlocked) capabilities.archive = false
    const canContinue = root.role === 'root' && root.phase === 'stopped' && phase === 'stopped'
      && !planReady && !currentInteractionWaiting && liveCount === 0 && !stateWriteBlocked && !goalLimited
      && (!root.codexState || ['turn-interrupted', 'turn-failed'].includes(main?.turn) || verifiedGoalCompletion)
    const continueReady = codexRoot && root.relationCoverage
      ? root.relationCoverage.complete === true
      : packageContinueReady
    const continueAllowed = Boolean(canContinue) && continueReady && root.freshness === 'fresh'
    if (typeof capabilities.continueTask === 'boolean') capabilities.continueTask &&= continueAllowed
    // finalizeTask must not restore the provider declaration after aggregation.
    const providerCapabilities = { ...(root.providerCapabilities || root.capabilities) }
    if (root.codexNativePin === true) {
      const pin = root.providerPinAuthority === 'app-server' && Boolean(root.actionAlias)
      capabilities.pin = pin
      providerCapabilities.pin = pin
    }
    if (stateWriteBlocked) providerCapabilities.archive = false
    if (sideWorkBlocksPlan || rootRequestBlocksPlan) providerCapabilities.executePlan = false
    if (typeof providerCapabilities.continueTask === 'boolean') providerCapabilities.continueTask &&= continueAllowed
    return {
      ...root,
      phase,
      ...(pendingReply ? { pendingReply: true } : {}),
      planReady,
      ...(activityPhase === 'unknown' || blocked || main?.verifying ? { freshness: 'verifying' } : {}),
      ...(main ? {
        completedUnread: root.completedUnread === false ? false : !isLiveTaskPhase(phase)
          && members.some((member) => member.activityPhase === 'completed'
            && hasCompletedUnread({ ...member, phase: member.activityPhase })),
        codexStatus: {
          main,
          groupActivity,
          sides: members.filter((member) => member.key !== root.key && member.memberStatus)
            .sort((left, right) => (AGGREGATE_LIVE_PHASE_PRIORITY[right.phase] || 0)
              - (AGGREGATE_LIVE_PHASE_PRIORITY[left.phase] || 0))
            .slice(0, 8).map((member) => member.memberStatus)
        }
      } : {}),
      stateWriteBlocked,
      planImplementation: isAttentionTaskPhase(phase) && planInteractionWaiting,
      idleConfirmed: !isLiveTaskPhase(phase) && root.idleConfirmed,
      unreadKnown: unread.known,
      unread: unread.value,
      revisionAt: Math.max(...members.map((node) => finiteInteger(node.revisionAt)), finiteInteger(root.revisionAt)),
      statusEnteredAt,
      turnStartedAt: root.provider === 'codex' ? root.turnStartedAt : Math.max(...members.map((node) => finiteInteger(node.turnStartedAt)), 0),
      terminalAt: isLiveTaskPhase(phase) ? 0
        : retainKnownRootDisplay ? finiteInteger(root.terminalAt)
        : Math.max(...machineFilteredMembers.map((node) => finiteInteger(node.terminalAt)), 0),
      capabilities,
      providerCapabilities,
      topology: {
        mode: members.length > 1 ? 'aggregate' : 'independent',
        memberCount: members.length,
        liveCount,
        attentionCount,
        errorCount
      }
    }
  }

  function topologyFence() {
    return `${nodeStructureFence}:${relationFence}:${PROVIDERS.map((provider) => providers[provider] === true ? 1 : 0).join('')}`
  }

  function rememberTopologyIndex(topology, fence) {
    const membersByRoot = new Map()
    for (const group of topology.rootGroups) membersByRoot.set(group.root.key, group.members.map((member) => member.key))
    topologyMemberIndex = {
      fence,
      fingerprint: topology.fingerprint,
      membersByRoot,
      relationsByChild: new Map(topology.acceptedRelations.map((relation) => [relation.childKey, relation]))
    }
  }

  function groupsFromTopologyIndex(index) {
    const groups = []
    for (const [rootKey, memberKeys] of index.membersByRoot) {
      const root = nodeStore.get(rootKey)
      if (!root) return null
      const members = []
      for (const key of memberKeys) {
        const member = nodeStore.get(key)
        if (!member) return null
        members.push(member)
      }
      // buildCompanionTaskTopology already sorted both levels before the index captured them.
      if (!reuseKernelResources) members.sort((left, right) => left.key.localeCompare(right.key))
      groups.push({ root, members })
    }
    if (!reuseKernelResources) groups.sort((left, right) => left.root.key.localeCompare(right.root.key))
    return groups
  }

  function sameInteractionRefs(left = noOpenInteractions, right = noOpenInteractions) {
    if (left === right) return true
    if (left.length !== right.length) return false
    for (let index = 0; index < left.length; index += 1) if (left[index] !== right[index]) return false
    return true
  }

  function sameProjectionInput(previous, current) {
    return previous === current || (projectionOrigins.get(previous) || previous) === (projectionOrigins.get(current) || current)
  }

  function rootInputsUnchanged(previous, root, members, relationsByChild) {
    if (!previous || !sameProjectionInput(previous.root, root) || previous.continueReady !== (packageContinueReady === true)
      || previous.members.length !== members.length) return false
    for (let index = 0; index < members.length; index += 1) {
      const member = members[index]
      if (!sameProjectionInput(previous.members[index], member)) return false
      if (previous.relationByChild.get(member.key) !== (relationsByChild.get(member.key) || null)) return false
      if ((previous.requestSetByChild.get(member.key) || 0) !== (completeCodexRequestSets.get(member.key) || 0)) return false
      if (!sameInteractionRefs(previous.openByChild.get(member.key), taskOpenInteractions(member))) return false
    }
    return true
  }

  function materializePrivateTopology() {
    const previousPublicByKey = publicTaskIndex(currentPackage.tasks)
    // relationStore already applies generation admission on insert/removal.
    // A newer partial topology lane does not revoke older admitted relations
    // in other families. Only explicit current removal or complete replacement
    // may retire those edges. Stable structure reuses the member index and
    // unchanged node references; topology or provider changes rebuild it.
    rebuildOpenInteractionIndex()
    try {
    const fence = topologyFence()
    let reuseUnchangedRoots = topologyMemberIndex?.fence === fence
    let rootGroups = reuseUnchangedRoots ? groupsFromTopologyIndex(topologyMemberIndex) : null
    if (!reuseUnchangedRoots || rootGroups === null) {
      reuseUnchangedRoots = false
      const built = buildCompanionTaskTopology({
        nodes: [...nodeStore.values()],
        relations: [...relationStore.values()]
      })
      rememberTopologyIndex(built, fence)
      rootGroups = groupsFromTopologyIndex(topologyMemberIndex) || []
    }
    const nextShortcutInputs = new Map()
    const admittedRelationsByChild = topologyMemberIndex.relationsByChild
    const fingerprint = topologyMemberIndex.fingerprint
    protectedPauseGroupKeys.clear()
    const eligibleGroups = pauseRecoveryPending ? rootGroups.filter(({ root, members }) => {
      if (unavailablePauseKeys && !unavailablePauseKeys.has(root.key)
        && members.every(member => !unavailablePauseKeys.has(member.key))) return true
      protectedPauseGroupKeys.add(root.key)
      for (const member of members) protectedPauseGroupKeys.add(member.key)
      return false
    }) : rootGroups
    // A stable index also preserves the input order of equal sort keys. Every
    // public root must still match its own full semantic projection below.
    let reuseTasks = reuseKernelResources && reuseUnchangedRoots && !pauseRecoveryPending
      && eligibleGroups.length === currentPackage.tasks.length
    // Incremental counts are safe only for the exact same set of roots.
    // Keep sorting global when any visible task changes (including ties).
    let counts = reuseTasks ? { ...currentPackage.views.counts } : null
    // Prove only the identity used to publish a revision. Do not treat
    // the cached diagnostic rows as current until a full collection.
    let sameRootKeys = reuseTasks && eligibleGroups.length === shortcutReadInputs.size
    let sameOpenIdentity = sameRootKeys
      && !disposed && diagnosticProjection?.identityInputs === shortcutReadInputs
      && diagnosticProjection.enabled === enabled && diagnosticProjection.complete === currentPackage.complete
      && diagnosticProjection.identity === lastOpenIdentity && diagnosticProjection.epoch === providerEpochs.codex
    let targetsChanged = false
    const projectedTasks = eligibleGroups.map(({ root, members }) => {
      const previousInputs = shortcutReadInputs.get(root.key)
      if (!previousInputs) sameRootKeys = false
      const priorRoot = previousInputs?.root
      if (reuseKernelResources && priorRoot !== root && priorRoot && (
        priorRoot.actionAlias !== root.actionAlias || priorRoot.codexNativePin !== root.codexNativePin
        || !isDeepStrictEqual(priorRoot.archiveRequest, root.archiveRequest)
      )) targetsChanged = true
      const inputsSame = reuseUnchangedRoots && !pauseRecoveryPending
        && rootInputsUnchanged(previousInputs, root, members, admittedRelationsByChild)
      const previousPublic = previousPublicByKey.get(root.key)
      if (inputsSame && previousPublic) {
        const projected = shortcutReads.project(previousInputs.task, members)
        const anchor = visibilityAnchor(previousInputs.aggregate)
        const eligible = anchor > 0 && anchor + dynamicWindowMs > now()
        if (projected === previousInputs.task && previousPublic.dynamicEligible === eligible) {
          nextShortcutInputs.set(root.key, previousInputs)
          return previousPublic
        }
      }
      const aggregate = inputsSame ? previousInputs.aggregate : aggregateKernelRoot(root, members, admittedRelationsByChild)
      const canonical = finalizeCanonicalTask(aggregate, true)
      const relationByChild = inputsSame ? previousInputs.relationByChild : new Map()
      const requestSetByChild = inputsSame ? previousInputs.requestSetByChild : new Map()
      const openByChild = inputsSame ? previousInputs.openByChild : new Map()
      if (!inputsSame) {
        if (!previousInputs || priorRoot.provider !== root.provider
          || previousInputs.members.length !== members.length) sameOpenIdentity = false
        for (let i = 0; i < members.length; i++) {
          const member = members[i]
          const open = taskOpenInteractions(member)
          if (sameOpenIdentity && root.provider === 'codex') {
            const prior = previousInputs.members[i]
            if (prior.key !== member.key || prior.causalKey !== member.causalKey
              || prior.requestCoverageIncomplete !== member.requestCoverageIncomplete
              || !sameInteractionRefs(previousInputs.openByChild.get(member.key), open)) sameOpenIdentity = false
          }
          relationByChild.set(member.key, admittedRelationsByChild.get(member.key) || null)
          requestSetByChild.set(member.key, completeCodexRequestSets.get(member.key) || 0)
          openByChild.set(member.key, open)
        }
      }
      nextShortcutInputs.set(root.key, {
        task: canonical, members, aggregate, root,
        continueReady: packageContinueReady === true,
        relationByChild, requestSetByChild, openByChild
      })
      const projected = shortcutReads.project(canonical, members)
      const finalized = publicRootTask(projected === canonical && !pauseRecoveryPending ? canonical
        : finalizeTask({ ...projected, phase: canonical.canonicalPhase }, !pauseRecoveryPending))
      const previous = previousPublicByKey.get(finalized.key)
      if (!inputsSame) {
      // Diagnose the actual admitted topology, not discovery candidates. Never
      // send private keys to the sink; the host supplies its salted ref mapper.
      const memberSignature = JSON.stringify(members.map((member) => {
        const relation = admittedRelationsByChild.get(member.key)
        return [member.key, member.phase, member.memberStatus?.turn, member.phaseRevision, member.unreadKnown, member.unread, member.closedMachineRun,
          relation?.parentKey, relation?.generation]
      }))
      const membersChanged = diagnosticMemberSignatures.get(root.key) !== memberSignature
      diagnosticMemberSignatures.set(root.key, memberSignature)
      if (members.length > 1 && membersChanged) {
        record({ level: 'info', scope: 'task-evidence', event: 'root-member-resolution',
          provider: root.provider, taskRef: diagnosticTaskRef(root.provider, root.key), outcome: finalized.phase,
          details: { rootPhase: root.phase, memberCount: members.length, omittedCount: Math.max(0, members.length - 32),
            members: members.slice(0, 32).map((member) => {
              const relation = admittedRelationsByChild.get(member.key)
              return { ref: diagnosticTaskRef(member.provider, member.key), phase: member.phase,
                root: member.key === root.key, phaseRevision: finiteInteger(member.phaseRevision),
                emptyTurnHistory: member.memberStatus?.turn === 'not-started',
                closedMachineRun: member.closedMachineRun === true,
                unreadKnown: member.unreadKnown === true, unread: member.unread === true,
                turnStartedAt: finiteInteger(member.turnStartedAt), terminalAt: finiteInteger(member.terminalAt),
                parentRef: relation ? diagnosticTaskRef(member.provider, relation.parentKey) : '',
                relation: relation?.relation || '', exact: relation?.exact === true,
                relationGeneration: finiteInteger(relation?.generation) }
            }) } })
      }
      const visibility = {
        dynamicWindowHours: dynamicWindowMs / (60 * 60 * 1_000),
        hidden: finalized.hidden === true, paused: finalized.paused === true,
        localPin: finalized.localPin === true, providerPin: finalized.providerPin ?? null,
        visibilityAnchor: visibilityAnchor(finalized),
        dynamicEligible: finalized.dynamicEligible === true, dynamicGroup: finalized.dynamicGroup
      }
      const stateSignature = JSON.stringify([
        ...['phase', 'pendingReply', 'unread', 'unreadKnown', 'planReady', 'planLifecycleRevision'].map((field) => finalized[field]),
        visibility
      ])
      if (diagnosticStateSignatures.get(root.key) !== stateSignature) {
        diagnosticStateSignatures.set(root.key, stateSignature)
        record({ level: 'info', scope: 'task-evidence', event: 'root-state-resolution',
          provider: root.provider, taskRef: diagnosticTaskRef(root.provider, root.key), outcome: finalized.phase,
          details: { ...visibility, previousPhase: previous?.phase || 'unknown', rootPhase: root.phase,
            phase: finalized.phase, unreadKnown: finalized.unreadKnown === true, unread: finalized.unread === true,
            planReady: root.planReady === true, planLifecycleRevision: finiteInteger(root.planLifecycleRevision),
            planState: root.planArtifactState || 'unknown', turnStartedAt: finiteInteger(root.turnStartedAt),
            terminalAt: finiteInteger(root.terminalAt), memberCount: members.length,
            runningMembers: members.filter((member) => member.phase === 'running').length,
            pendingReply: finalized.pendingReply === true,
            interactionCount: members.reduce((count, member) => count + taskOpenInteractions(member).length, 0) } })
      }
      }
      const revision = assignSemanticRevision(previous, finalized)
      if (revision.changed) {
        reuseTasks = false
        if (!previous) counts = null
        if (counts) {
          adjustBadgeCounts(counts, previous, -1)
          adjustBadgeCounts(counts, revision.task, 1)
        }
      }
      return revision.task
    })
    const tasks = reuseTasks ? currentPackage.tasks : projectedTasks.sort(compareByLatestQuestion)
    shortcutReadInputs = nextShortcutInputs
    // Equal size and a prior input for every root prove that no keys need retiring.
    if (!sameRootKeys) {
      for (const key of diagnosticMemberSignatures.keys()) if (!nextShortcutInputs.has(key)) diagnosticMemberSignatures.delete(key)
      for (const key of diagnosticStateSignatures.keys()) if (!nextShortcutInputs.has(key)) diagnosticStateSignatures.delete(key)
      shortcutReads.retain(new Set(nextShortcutInputs.keys()))
    }
    let topologyRevision = currentPackage.topologyRevision
    const firstTopology = currentPackage.topologyRevision === 0
    if (firstTopology || fingerprint !== topologyFingerprint) {
      topologyFingerprint = fingerprint
      topologyRevision = ++topologySequence
    }
    return {
      tasks,
      topologyRevision,
      counts,
      sameOpenIdentity,
      targetsChanged,
      freshness: reuseTasks ? currentPackage.freshness : tasks.some((task) => task.freshness === 'verifying') ? 'verifying' : 'fresh'
    }
    } finally {
      openInteractionsByTask = null
    }
  }

  function publishPrivateTopology(reason, patch = {}) {
    lastReducedEvidence = null
    const materialized = materializePrivateTopology()
    const next = {
      ...currentPackage,
      ...patch,
      topologyRevision: materialized.topologyRevision,
      tasks: materialized.tasks,
      freshness: materialized.freshness,
      focusedKey: materialized.tasks.some((task) => task.key === currentPackage.focusedKey)
        ? currentPackage.focusedKey
        : '',
      views: materialized.tasks === currentPackage.tasks ? currentPackage.views : buildViews(materialized.tasks, materialized.counts)
    }
    return publishTaskPackage(next, {
      targetsChanged: materialized.targetsChanged,
      rescheduleNoop: reuseKernelResources && (reason === 'dynamic-window-changed' || reason === 'visibility-transition'),
      onChanged: () => record({
        level: 'info',
        scope: 'task-kernel',
        event: 'private-graph-commit',
        outcome: reason,
        packageRevision: next.packageRevision,
        count: next.tasks.length
      })
    })
  }

  function markProviderDegraded(provider, errorCode) {
    if (!PROVIDERS.includes(provider) || providers[provider] !== true || disposed) return currentPackage
    const previous = currentPackage.providerHealth?.[provider] || { status: 'unavailable', generation: 0, errorCode: '' }
    const nextErrorCode = typeof errorCode === 'string' ? errorCode.slice(0, 80) : 'provider-command-failed'
    if (previous.status === 'degraded' && previous.errorCode === nextErrorCode) return currentPackage
    return publishPrivateTopology('provider-command-degraded', {
      providerHealth: {
        ...currentPackage.providerHealth,
        [provider]: {
          status: 'degraded',
          generation: Math.max(finiteInteger(previous.generation), now()),
          errorCode: nextErrorCode
        }
      }
    })
  }

  function publishLocalTasks(tasks, reason) {
    const next = {
      ...currentPackage,
      tasks: [...tasks].sort(compareByLatestQuestion),
      freshness: tasks.some((task) => task.freshness === 'verifying') ? 'verifying' : 'fresh',
      focusedKey: tasks.some((task) => task.key === currentPackage.focusedKey) ? currentPackage.focusedKey : '',
      views: buildViews(tasks)
    }
    return publishTaskPackage(next, { rescheduleNoop: true, onChanged: () => record({
      level: 'info',
      scope: 'task-kernel',
      event: 'local-state-commit',
      outcome: reason,
      packageRevision: next.packageRevision,
      count: next.tasks.length
    }) })
  }

  function publishTaskPackage(next, { evidenceDraft, reusedProjection = false, sameOpenIdentity = false, rescheduleNoop = false,
    reorder = false, targetsChanged = false, onChanged } = {}) {
    const previous = currentPackage
    // Partial delivery is independent of global completeness and mutation
    // readiness. Only a verified membership snapshot can admit a source.
    next.usableProviders = PROVIDERS.filter(provider => next.enabled && next.providers[provider]
      && next.providerHealth[provider]?.status === 'ready' && providerCacheStates.get(provider) === 'cached')
    // configureConsumer can move focus without updating lastSemantic. An attach
    // also starts a new lease even if its retained tasks are identical.
    const sameViews = reuseKernelResources && !targetsChanged && activeLease === semanticLease
      && next.tasks === previous.tasks && next.views === previous.views
      && (reusedProjection || next.focusedKey === semanticFocus)
      && next.enabled === previous.enabled && sameProviders(next.providers, previous.providers)
      && next.topologyRevision === previous.topologyRevision && next.freshness === previous.freshness
    const stablePackage = (reuseKernelResources ? sameViews : reusedProjection)
      && next.complete === previous.complete && next.focusedKey === previous.focusedKey
      && next.usableProviders.length === previous.usableProviders.length
      && next.usableProviders.every((id, index) => previous.usableProviders[index] === id)
      && PROVIDERS.every(provider => next.providerHealth[provider].status === previous.providerHealth[provider].status
        && next.providerHealth[provider].errorCode === previous.providerHealth[provider].errorCode)
    // Skip only a proven no-op. Health, focus and lease changes still
    // collect current private rows before any publication.
    const diagnosis = stablePackage && sameOpenIdentity ? null : collectCodexDiagnostics(next)
    if (!diagnosis) diagnosticProjection.identityInputs = shortcutReadInputs
    const openIdentity = diagnosis ? diagnosis.identity : lastOpenIdentity
    const unchanged = stablePackage && openIdentity === lastOpenIdentity
    const semantic = unchanged ? lastSemantic : semanticPackage(next)
    if (semantic === lastSemantic && openIdentity === lastOpenIdentity) {
      semanticLease = activeLease
      // Evidence watermarks advance even when there is no visible change.
      if (evidenceDraft) {
        currentPackage = { ...next, packageRevision: previous.packageRevision, publishedAt: previous.publishedAt }
        if (lastDiagnostic) diagnosticByPackage.set(currentPackage, lastDiagnostic)
        record({
          level: 'debug', scope: 'task-kernel', event: 'same-state-no-op', outcome: 'ignored',
          ...(reusedProjection ? { cache: 'projection-reused' } : {}),
          packageRevision: previous.packageRevision, count: next.tasks.length
        })
      }
      if (reorder || targetsChanged) syncConsumers(currentPackage, reorder)
      if ((evidenceDraft && !reusedProjection) || rescheduleNoop) scheduleVisibilityTransition()
      return currentPackage
    }
    next.packageRevision = ++packageSequence
    next.publishedAt = now()
    currentPackage = next
    lastSemantic = semantic
    semanticFocus = next.focusedKey
    semanticLease = activeLease
    lastOpenIdentity = openIdentity
    rememberDiagnosticPackage(next, diagnosis.byRoot)
    retainVisiblePackage(currentPackage)
    if (evidenceDraft) {
      recordPhaseTransitionsOnChange(previous.tasks, next.tasks, evidenceDraft)
      recordGroupCountsOnChange(next)
    }
    syncConsumers(next, reorder)
    emitPackage(next)
    scheduleVisibilityTransition()
    onChanged?.()
    return next
  }

  function refreshCanonicalTasks(reason) {
    if (!nodeStore.size) return publishLocalTasks(currentPackage.tasks.map((task) =>
      finalizeCanonicalTask({ ...task, phase: task.canonicalPhase || task.phase }, true)), reason)
    for (const [key, task] of nodeStore) nodeStore.set(key, finalizeCanonicalTask(task))
    return publishPrivateTopology(reason)
  }

  function recordActivityDecision(previous, incoming, accepted, reason) {
    if (incoming.provider !== 'codex') return
    const details = {
      reason,
      previousPhase: previous?.activityPhase || previous?.phase || 'unknown',
      incomingPhase: incoming.phase,
      previousRevision: finiteInteger(previous?.phaseRevision),
      incomingRevision: finiteInteger(incoming.phaseRevision),
      previousSequence: finiteInteger(previous?.causalSequence),
      incomingSequence: finiteInteger(incoming.causalSequence),
      sameIdentity: Boolean(previous?.causalKey && previous.causalKey === incoming.causalKey),
      sameDomain: Boolean(previous?.causalDomain && previous.causalDomain === incoming.causalDomain),
      causalRef: incoming.causalKey ? diagnosticTaskRef(incoming.provider, `turn:${incoming.causalKey}`) : '',
      domainRef: incoming.causalDomain ? diagnosticTaskRef(incoming.provider, `domain:${incoming.causalDomain}`) : ''
    }
    const signature = JSON.stringify([accepted, details])
    if (diagnosticActivitySignatures.get(incoming.key) === signature) return
    diagnosticActivitySignatures.set(incoming.key, signature)
    record({ level: 'info', scope: 'task-evidence', event: 'state-decision',
      provider: incoming.provider, taskRef: diagnosticTaskRef(incoming.provider, incoming.key),
      outcome: accepted ? 'accepted' : 'retained', details })
  }

  function canRebaseActivity(previous, incoming, proof) {
    if (!proof || incoming.provider !== 'codex' || previous.provider !== 'codex'
      || previous.activityPhase !== 'running'
      || previous.causalAuthority === 'goal' || previous.causalAuthority === 'goal-verifying'
      || incoming.causalAuthority === 'goal' || incoming.causalAuthority === 'goal-verifying'
      || !isTerminalTaskPhase(incoming.phase) || incoming.freshness !== 'fresh'
      || incoming.causalReliable !== true || !incoming.causalKey || !incoming.causalDomain
      || typeof proof.expectedCausalKey !== 'string' || !proof.expectedCausalKey
      || proof.expectedCausalKey !== previous.causalKey
      || !Number.isSafeInteger(proof.expectedPhaseRevision) || proof.expectedPhaseRevision <= 0
      || proof.expectedPhaseRevision !== previous.phaseRevision
      || proof.causalDomain !== incoming.causalDomain
      || !Number.isSafeInteger(proof.snapshotRevision) || proof.snapshotRevision <= 0
      || !Number.isSafeInteger(incoming.causalSequence)
      || incoming.causalSequence <= previous.phaseRevision) return false
    return true
  }

  function reconcileTask(previous, incoming, draft, incomingLanes, currentLanes, activityRebase) {
    if (!previous) {
      let next = { ...preparePlanLifecycle(null, incoming, incoming, true) }
      applyRelationCoverageStamp(null, incoming, next, incomingLanes[incoming.provider])
      delete next.relationCoverageStamp
      next = finalizeCanonicalTask(next)
      if (incoming.phase === 'unknown') next.freshness = 'verifying'
      recordActivityDecision(null, incoming, incoming.phase !== 'unknown', incoming.phase === 'unknown' ? 'unknown' : 'accepted')
      return { ...assignSemanticRevision(null, next), activityAccepted: incoming.phase !== 'unknown' }
    }

    const provider = incoming.provider
    if (provider === 'codex' && previous.activityPhase === 'running' && incoming.turnKind === 'turn-completed'
      && incoming.causalAuthority === 'terminal' && incoming.causalReliable) {
      const declaredTerminal = finiteInteger(incoming.terminalAt)
      const declaredPrecision = timestampPrecisionMs(incoming.terminalAtPrecisionMs)
      incoming = alignCodexCompletedTurn(previous, incoming)
      if (declaredPrecision === 1000 && declaredTerminal > 0) {
        incoming = { ...incoming, terminalAt: declaredTerminal, terminalAtPrecisionMs: 1000 }
      }
    }
    const previousObservation = taskPhaseObservation(previous)
    const incomingObservation = taskPhaseObservation(incoming)
    const turnOrder = compareCodexTurnOrder(previousObservation, incomingObservation)
    const newerWithdrawnTurn = incoming.rolloutActivityWithdrawn === true && incoming.codexState
      && previous.causalKey && turnOrder === 'newer'
    const activityUnobserved = provider === 'codex' && incoming.metadataPartial === true
      && incoming.activityObserved === false && !newerWithdrawnTurn
    const unreadOnly = activityUnobserved && incoming.planLifecycleState === 'unknown'
      && incoming.planLifecycleRevision === 0
    const membershipAdvanced = incomingLanes[provider].membership > currentLanes[provider].membership
    const phaseAdvanced = incomingLanes[provider].activity > currentLanes[provider].activity
    const unreadAdvanced = incomingLanes[provider].unread > currentLanes[provider].unread
    const planArtifactAdvanced = incomingLanes[provider].planArtifact > currentLanes[provider].planArtifact
    const metadataAdvanced = incomingLanes[provider].metadata > currentLanes[provider].metadata
    const acceptMembership = incoming.metadataPartial !== true && laneIsNewer(
      incomingLanes[provider].membership,
      currentLanes[provider].membership,
      Math.max(incoming.membershipRevision, incoming.visibilityRevision),
      Math.max(previous.membershipRevision, previous.visibilityRevision)
    )
    const acceptMetadata = incoming.metadataPartial !== true && laneIsNewer(
      incomingLanes[provider].metadata,
      currentLanes[provider].metadata,
      incoming.metadataRevision,
      previous.metadataRevision
    )
    let acceptPhase = !activityUnobserved && laneIsNewer(
      incomingLanes[provider].activity,
      currentLanes[provider].activity,
      incoming.phaseRevision,
      previous.phaseRevision
    )
    let activityDecisionReason = activityUnobserved ? 'activity-unobserved' : acceptPhase ? 'accepted' : 'stale-lane'
    let acceptUnread = laneIsNewer(
      incomingLanes[provider].unread,
      currentLanes[provider].unread,
      incoming.unreadRevision,
      previous.unreadRevision
    )
    const acceptPlanArtifact = laneIsNewer(
      incomingLanes[provider].planArtifact,
      currentLanes[provider].planArtifact,
      incoming.planLifecycleRevision,
      previous.planLifecycleRevision
    )

    // Transport generation orders delivery, not Turn causality. Whenever both
    // observations carry exact causal identities, the shared causal core must
    // arbitrate even if the later-delivered batch has a higher lane generation.
    // For evidence without exact identities, retain the same-revision tie-break
    // so a delivery counter still cannot settle a conflicting fact by arrival.
    const causalComparable = Boolean(previous.causalDomain || incoming.causalDomain)
      || previous.causalReliable === true && incoming.causalReliable === true
    const laneTie = !phaseAdvanced && incoming.phaseRevision === previous.phaseRevision
    const causalDecision = sameTurnEvidenceDecision(previousObservation, incomingObservation)
    const authoritativeStart = turnOrder !== 'older'
      && incoming.codexState?.orderedTurnStart === true && incoming.phase === 'running'
      && incoming.turnStartedAt > 0
      && (incoming.turnStartedAt > previous.turnStartedAt || turnOrder === 'newer')
    const unresolvedTurnOrder = turnOrder === 'unknown' && previous.causalKey && incoming.causalKey
      && previous.causalKey !== incoming.causalKey && previous.causalDomain
      && previous.causalDomain === incoming.causalDomain
      && previous.turnStartedAt > 0 && previous.turnStartedAt === incoming.turnStartedAt
    let verifying = false
    if (acceptPhase && (causalDecision || causalComparable || laneTie)
      && !authoritativeStart && !newerWithdrawnTurn && !phaseEvidenceSupersedes(previousObservation, incomingObservation)) {
      if (provider === 'codex' && causalDecision?.reason === 'sequence-incomparable'
        && previous.causalAuthority === 'inventory' && previous.causalSequence === 0
        && (previous.activityPhase || previous.phase) === incoming.phase && isTerminalTaskPhase(incoming.phase)
        && incoming.causalAuthority === 'terminal' && incoming.causalReliable === true
        && incoming.causalSequence > 0 && incoming.freshness === 'fresh') {
        activityDecisionReason = 'same-turn-terminal-confirmed'
      } else if (provider === 'codex' && causalDecision?.reason === 'sequence-incomparable'
        && previous.causalKey && previous.causalKey === incoming.causalKey && previous.causalDomain === incoming.causalDomain
        && previous.turnKind === 'turn-failed' && previous.causalAuthority === 'inventory'
        && previous.causalSequence === 0 && !previous.causalReliable && !previous.terminalAt
        && previous.turnStartedAt > 0 && previous.turnStartedAt === incoming.turnStartedAt
        && incoming.canonicalRunSequence > 0 && incoming.canonicalRunSequence === incoming.causalSequence
        && incoming.phase === 'running' && incoming.causalAuthority === 'live-turn' && incoming.causalReliable
        && incoming.freshness === 'fresh') {
        activityDecisionReason = 'same-turn-owner-recovery'
      } else if (causalDecision?.reason === 'domain-incomparable' && incoming.codexState
        && !previous.causalKey && !previous.causalDomain && incoming.causalKey && incoming.causalDomain
        && incoming.turnKind === previous.turnKind
        && (!previous.turnStartedAt || previous.turnStartedAt === incoming.turnStartedAt)) {
        // Bind the first scoped Host observation to the retained, unscoped verdict.
        activityDecisionReason = 'turn-identity-established'
      } else if (draftProducer(draft.producer) !== 'renderer' && turnOrder !== 'older'
        && causalDecision?.reason !== 'older-turn-start' && canRebaseActivity(previous, incoming, activityRebase)) {
        activityDecisionReason = 'activity-rebase'
      } else {
        acceptPhase = false
        if (unresolvedTurnOrder) {
          verifying = true
          activityDecisionReason = 'turn-order-unproven'
        } else {
          activityDecisionReason = causalDecision?.reason
            || (incoming.turnStartedAt > 0 && previous.turnStartedAt > incoming.turnStartedAt ? 'older-turn' : 'stale-evidence')
        }
      }
    }

    // Renderer drafts carry display metadata only once process-owned Provider
    // evidence exists. They can never reinterpret an accepted phase/unread lane.
    if (draftProducer(draft.producer) === 'renderer') {
      acceptPhase = false
      acceptUnread = false
      activityDecisionReason = 'renderer'
    }

    if (incoming.rolloutActivityWithdrawn && !newerWithdrawnTurn || acceptPhase && previous.rolloutActivityWithdrawn
      && !followsCodexRolloutWithdrawal(previous, incomingObservation, incoming.causalReliable)) {
      acceptPhase = false
      activityDecisionReason = 'rollout-activity-stale'
    }

    if (acceptPhase && incoming.phase === 'unknown' && !newerWithdrawnTurn && (previous.canonicalPhase || previous.phase) !== 'unknown') {
      // Only a later observation can settle an unknown phase.
      acceptPhase = false
      verifying = true
      activityDecisionReason = 'unknown'
    }

    recordActivityDecision(previous, incoming, acceptPhase, activityDecisionReason)

    let next = { ...previous }
    const sameCodexTurn = incoming.codexState && incoming.causalKey && incoming.causalKey === previous.causalKey
      && incoming.causalDomain && incoming.causalDomain === previous.causalDomain
      && incoming.turnStartedAt === previous.turnStartedAt
    const sameCodexVerdict = sameCodexTurn && incoming.turnKind === previous.turnKind
      && incoming.causalSequence === previous.causalSequence
    if (!acceptPhase && sameCodexVerdict && incoming.turnPredecessorKey && !previous.turnPredecessorKey
      && draftProducer(draft.producer) !== 'renderer' && incomingLanes[provider].activity >= currentLanes[provider].activity) {
      next.turnPredecessorKey = incoming.turnPredecessorKey
    }
    if (provider === 'codex' && incoming.role === 'child' && incoming.codexState && !activityUnobserved
      && draftProducer(draft.producer) !== 'renderer'
      && (acceptPhase || sameCodexVerdict && incomingLanes[provider].activity >= currentLanes[provider].activity)) {
      next.machineRunCoverageCurrent = incoming.machineRunCoverageCurrent
      next.machineRunInterruptedAt = incoming.machineRunInterruptedAt
    }
    if (acceptMembership) {
      Object.assign(next, {
        kind: incoming.kind,
        membershipRevision: incoming.membershipRevision,
        family: incoming.family,
        role: incoming.role,
        standaloneEligible: incoming.standaloneEligible,
        ...(typeof incoming.closedMachineRun === 'boolean' ? { closedMachineRun: incoming.closedMachineRun } : {}),
        ...(typeof incoming.relationOnly === 'boolean' ? { relationOnly: incoming.relationOnly } : {}),
        error: incoming.error
      })
    }
    if (acceptMetadata) {
      const codexNativePin = incoming.codexNativePin ?? previous.codexNativePin
      Object.assign(next, {
        actionAlias: incoming.actionAlias,
        capabilityToken: incoming.capabilityToken,
        visibilityRevision: incoming.visibilityRevision,
        metadataRevision: incoming.metadataRevision,
        displayOrder: incoming.displayOrder,
        cycleOrder: incoming.cycleOrder,
        attentionOrder: incoming.attentionOrder,
        lastQuestionAt: finiteInteger(incoming.lastQuestionAt) || finiteInteger(previous.lastQuestionAt),
        createdAt: incoming.createdAt,
        hidden: incoming.hidden,
        localPin: incoming.localPin,
        codexNativePin,
        ...(codexNativePin
          ? previous.codexNativePin ? {} : {
              providerPin: null, providerPinOrder: 0, providerPinAuthority: '', providerPinFreshness: 'verifying'
            }
          : {
              providerPin: incoming.providerPin, providerPinOrder: incoming.providerPinOrder,
              providerPinAuthority: incoming.providerPinAuthority, providerPinFreshness: incoming.providerPinFreshness
            }),
        manualPhase: incoming.manualPhase,
        manualPhaseSetAt: incoming.manualPhaseSetAt,
        dynamicEligible: incoming.dynamicEligible,
        capabilities: incoming.capabilities,
        providerCapabilities: incoming.providerCapabilities,
        archiveRequest: incoming.archiveRequest,
        topology: incoming.topology,
        displayName: incoming.displayName,
        originalTitle: incoming.originalTitle,
        alias: incoming.alias,
        projectKey: incoming.projectKey,
        projectName: incoming.projectName,
        projectKind: incoming.projectKind
      })
    }
    if (acceptPhase) {
      if (newerWithdrawnTurn) next.rolloutActivityWithdrawn = true
      else delete next.rolloutActivityWithdrawn
      Object.assign(next, {
        phase: incoming.phase,
        activityPhase: incoming.phase,
        phaseRevision: incoming.phaseRevision,
        statusEnteredAt: incoming.statusEnteredAt,
        planImplementation: incoming.planImplementation,
        turnMode: incoming.turnMode,
        idleConfirmed: incoming.idleConfirmed,
        turnStartedAt: incoming.turnStartedAt,
        terminalAt: incoming.terminalAt,
        ordinarySideInterruptedAt: incoming.ordinarySideInterruptedAt,
        turnKind: incoming.turnKind,
        rootCompletionForSideOrder: incoming.rootCompletionForSideOrder,
        causalKey: incoming.causalObserved ? incoming.causalKey : previous.causalKey,
        turnPredecessorKey: incoming.causalObserved ? incoming.turnPredecessorKey : previous.turnPredecessorKey,
        causalDomain: incoming.causalObserved ? incoming.causalDomain : previous.causalDomain,
        causalSequence: incoming.causalObserved ? incoming.causalSequence : previous.causalSequence,
        causalAuthority: incoming.causalObserved ? incoming.causalAuthority : previous.causalAuthority,
        causalReliable: incoming.causalObserved ? incoming.causalReliable : previous.causalReliable,
        freshness: incoming.phase === 'unknown' ? 'verifying' : 'fresh'
      })
      assignTimestampPrecision(next, incoming)
      const terminal = isTerminalTaskPhase(incoming.phase)
      if (!providerTraits(incoming.provider).archiveNeedsVerifiedInventory) {
        // Providers that revalidate the exact native target at dispatch time can
        // let terminal capability follow the independent phase lane without
        // waiting for another full inventory read.
        next.capabilities = { ...next.capabilities, archive: terminal && incoming.capabilities.archive }
        if (!next.capabilities.archive) delete next.archiveRequest
      } else if (!terminal) {
        // The others need their verified inventory fingerprint before archive
        // can be enabled, but a newer non-terminal phase always revokes stale
        // rights regardless.
        next.capabilities = { ...next.capabilities, archive: false }
        delete next.archiveRequest
      }
    } else if (activityDecisionReason === 'same-turn-stale' && previous.ordinarySideInterruptedAt !== undefined
      && incoming.ordinarySideInterruptedAt !== undefined && incoming.causalSequence === previous.causalSequence
      && incoming.turnStartedAt === previous.turnStartedAt) {
      next.ordinarySideInterruptedAt = incoming.ordinarySideInterruptedAt
        ? Math.max(previous.ordinarySideInterruptedAt, incoming.ordinarySideInterruptedAt) : 0
    } else if (provider === 'codex' && previous.role === 'root' && previous.activityPhase === 'completed'
      && !activityUnobserved && !['renderer', 'stale-lane'].includes(activityDecisionReason)) {
      const sameTurn = previous.causalKey && incoming.causalKey === previous.causalKey
        && previous.causalDomain && incoming.causalDomain === previous.causalDomain
      if (['goal', 'goal-verifying'].includes(incoming.causalAuthority)
        || (sameTurn && (incoming.phase !== 'completed' || incoming.causalAuthority === 'live-turn')
          && (incoming.causalSequence > previous.causalSequence || previous.causalAuthority === 'inventory'))) {
        next.rootCompletionForSideOrder = false
      } else if (sameTurn && incoming.turnStartedAt === previous.turnStartedAt
        && previous.causalAuthority === 'inventory' && incoming.causalAuthority === 'inventory'
        && previous.causalSequence === 0 && incoming.causalSequence === 0
        && previous.rootCompletionForSideOrder !== false && incoming.rootCompletionForSideOrder) {
        next.rootCompletionForSideOrder = true
      }
    }
    if (incoming.codexState && !activityUnobserved && (phaseAdvanced || acceptPhase)
      && draftProducer(draft.producer) !== 'renderer') {
      // A repeated verdict for the current Turn may change Thread status or
      // submission state. A rejected observation from a different Turn cannot.
      // The proof can arrive or be withdrawn while the member still has no Turn identity.
      const emptyHistoryChanged = phaseAdvanced && incoming.role === 'child' && previous.turnKind === 'unknown'
        && !previous.causalKey && !previous.turnStartedAt
        && incoming.codexState.emptyTurnHistory !== previous.codexState?.emptyTurnHistory
      const acceptSubmission = sameCodexTurn
        && incoming.codexState.submissionPending !== previous.codexState?.submissionPending
      const acceptState = acceptPhase || sameCodexVerdict || emptyHistoryChanged || acceptSubmission
      const state = acceptState ? incoming.codexState : previous.codexState
      const previousGoal = previous.codexState?.goal
      const incomingGoal = incoming.codexState.goal
      const acceptGoal = (acceptState && incomingGoal.sequence >= (previousGoal?.sequence || 0))
        || incomingGoal.observed && incomingGoal.sequence > (previousGoal?.sequence || 0)
      if (state || acceptGoal) {
        const goal = acceptGoal ? incomingGoal : previousGoal
        next.codexState = { ...state, goal }
        next.goalVerificationRunning = goal.observed && goal.freshness === 'verifying'
          && (previous.activityPhase === 'running' || previous.phase === 'running' || previous.goalVerificationRunning === true)
      }
    }
    next = preparePlanLifecycle(previous, next, incoming, acceptPlanArtifact)
    if (!unreadOnly) {
      next.planImplementation = next.planReady === true
        && isAttentionTaskPhase(next.phase)
        && incoming.planImplementation === true
    }
    if (acceptUnread && incoming.unreadKnown) {
      next.unread = incoming.unread
      next.unreadKnown = true
      next.unreadRevision = incoming.unreadRevision
    } else if (acceptUnread && !incoming.unreadKnown && next.unreadKnown !== true) {
      next.unreadKnown = false
    }
    // A newer independent lane is authoritative even when its provider
    // timestamp is numerically lower than another lane's timestamp.
    if (membershipAdvanced || phaseAdvanced || unreadAdvanced || planArtifactAdvanced || metadataAdvanced) {
      next.observationGeneration = Math.max(next.observationGeneration, incoming.observationGeneration)
    }
    if (provider === 'codex' && !activityUnobserved && draftProducer(draft.producer) !== 'renderer') {
      const sameTurn = incoming.causalKey && incoming.causalKey === previous.causalKey
        && incoming.causalDomain && incoming.causalDomain === previous.causalDomain
      const sameTerminalKind = incoming.turnKind === previous.turnKind
        && ['turn-completed', 'turn-interrupted', 'turn-failed'].includes(previous.turnKind)
      const filledTerminal = backfilledTerminalAt(incoming)
      if (sameTurn && sameTerminalKind && !finiteInteger(previous.terminalAt) && !finiteInteger(next.terminalAt) && filledTerminal) {
        next.terminalAt = filledTerminal
        const precision = timestampPrecisionMs(incoming.terminalAtPrecisionMs)
        if (precision) next.terminalAtPrecisionMs = precision
        else delete next.terminalAtPrecisionMs
      }
    }
    applyRelationCoverageStamp(previous, incoming, next, incomingLanes[provider])
    delete next.relationCoverageStamp
    if (verifying) next.freshness = 'verifying'
    const finalized = finalizeCanonicalTask(next)
    return { ...assignSemanticRevision(previous, finalized), activityAccepted: acceptPhase }
  }

  function reduceEvidenceBatches(draft, batches, incomingLaneGenerations, currentLaneGenerations, hostEvidence, enabledProviders, observedKeys, admission) {
    const producer = draftProducer(draft.producer)
    const observedProviders = Object.keys(batches).filter(provider => enabledProviders.has(provider))
    // A draft that carries no membership observation — an App Server event, a
    // phase-only push — asserts nothing about the inventory. Reading its absent
    // lane as zero would make it look strictly older than every real read and
    // silently reshape membership, so an unstated lane means "unchanged".
    for (const provider of observedProviders) {
      if (incomingLaneGenerations[provider].membership === 0) {
        incomingLaneGenerations[provider].membership = currentLaneGenerations[provider].membership
      }
    }
    const staleMembershipProviders = new Set(observedProviders.filter((provider) => {
      if (!enabledProviders.has(provider)) return false
      const incomingGeneration = incomingLaneGenerations[provider].membership
      const currentGeneration = currentLaneGenerations[provider].membership
      return incomingGeneration > 0 && currentGeneration > 0 && incomingGeneration < currentGeneration
    }))
    const incomingNodes = []
    const activities = []
    const incomingKeys = new Set()
    const activityRebases = new Map()
    for (const provider of observedProviders) {
      for (const value of batches[provider].nodes) {
        const seed = value.metadata?.partial && !nodeStore.has(value.key) && admission?.get(value.key)
        const member = seed ? { ...value, metadata: { ...seed.metadata, partial: true }, capabilities: seed.capabilities,
          standaloneEligible: seed.standaloneEligible } : value
        const incoming = normalizeEvidenceNode(
          member,
          provider,
          enabledProviders,
          incomingLaneGenerations[provider].activity,
          hostEvidence && ['host-evidence', 'host-preflight'].includes(producer),
          provider === 'codex' && member.role === 'child' ? codexRolloutWithdrawals : null
        )
        if (!incoming || incomingKeys.has(incoming.key)) continue
        const existing = nodeStore.get(incoming.key)
        if (existing && existing.provider !== incoming.provider) continue
        if (hostEvidence && ['host-evidence', 'host-preflight'].includes(producer) && provider === 'codex' && incoming.role === 'child') {
          if (typeof value.metadata?.closedMachineRun === 'boolean') incoming.closedMachineRun = value.metadata.closedMachineRun
          if (typeof value.metadata?.machineRunCoverageCurrent === 'boolean') {
            incoming.machineRunCoverageCurrent = value.metadata.machineRunCoverageCurrent
          }
          const machineRunInterruptedAt = finiteInteger(value.metadata?.machineRunInterruptedAt)
          if (machineRunInterruptedAt > 0) incoming.machineRunInterruptedAt = machineRunInterruptedAt
          if (typeof value.metadata?.relationOnly === 'boolean') incoming.relationOnly = value.metadata.relationOnly
        }
        incomingKeys.add(incoming.key)
        incomingNodes.push(incoming)
        if (hostEvidence && producer === 'host-evidence' && provider === 'codex'
          && value.activityRebase && typeof value.activityRebase === 'object') {
          activityRebases.set(incoming.key, value.activityRebase)
        }
      }
    }
    // A delta over known keys cannot change membership unless it also
    // removes keys or supplies a complete family. Stage just those updates.
    const updatesOnly = reuseKernelResources && hostEvidence && producer === 'host-evidence' && observedProviders.every(provider => {
      const batch = batches[provider]
      return batch.channels.membership.mode === 'delta' && !batch.channels.membership.removedKeys.length
        && !batch.nodes.some(node => node?.metadata?.topologyComplete === true)
    }) && incomingNodes.every(node => nodeStore.has(node.key))
    const nextNodeStore = updatesOnly ? new Map() : new Map(nodeStore)
    for (const provider of observedProviders) {
      const batch = batches[provider]
      const membershipGeneration = incomingLaneGenerations[provider].membership
      const membershipCurrent = currentLaneGenerations[provider].membership
      const replaceMembership = enabledProviders.has(provider)
        && batch.channels.membership.mode === 'snapshot'
        && batch.channels.membership.complete
        && !staleMembershipProviders.has(provider)
        && (membershipGeneration > 0 || membershipCurrent === 0)
      if (replaceMembership) {
        for (const [key, task] of nextNodeStore) if (task.provider === provider) nextNodeStore.delete(key)
      }
      if (!staleMembershipProviders.has(provider)) {
        for (const key of batch.channels.membership.removedKeys) {
          const task = nextNodeStore.get(key)
          if (task?.provider !== provider) continue
          const removedFamily = task.role === 'root' ? task.family : ''
          nextNodeStore.delete(key)
          if (removedFamily) {
            for (const [candidateKey, candidate] of nextNodeStore) {
              if (candidate.provider === provider && candidate.family === removedFamily) nextNodeStore.delete(candidateKey)
            }
          }
        }
      }
    }
    for (const incoming of incomingNodes) {
      const tombstoneKey = `${incoming.provider}:${incoming.key}`
      const tombstone = archiveTombstones.get(tombstoneKey)
      if (tombstone) {
        const membershipRevision = Math.max(incoming.membershipRevision, incoming.visibilityRevision)
        if (membershipRevision <= tombstone.membershipRevision) continue
        archiveTombstones.delete(tombstoneKey)
      }
      const previous = nodeStore.get(incoming.key)
      // A partial lane observation may update an existing task, but it cannot
      // establish membership or public metadata on its own.
      if (!previous && !admission?.has(incoming.key)
        && (incoming.metadataPartial === true || staleMembershipProviders.has(incoming.provider))) continue
      const reconciled = reconcileTask(
        previous,
        incoming,
        draft,
        incomingLaneGenerations,
        previous?.codexLaneGenerations
          ? { ...currentLaneGenerations, codex: { ...currentLaneGenerations.codex, ...previous.codexLaneGenerations } }
          : currentLaneGenerations,
        activityRebases.get(incoming.key)
      )
      if (hostEvidence && incoming.provider === 'codex') {
        const coverageRevision = finiteInteger(incoming.requestCoverageRevision)
        const currentTurn = !incoming.causalKey || incoming.causalKey === reconciled.task.causalKey
          && incoming.causalDomain === reconciled.task.causalDomain
        if (coverageRevision > finiteInteger(previous?.requestCoverageRevision) && currentTurn) {
          reconciled.task.requestCoverageIncomplete = incoming.requestCoverageIncomplete
          reconciled.task.requestCoverageRevision = coverageRevision
        }
        const seen = previous?.codexLaneGenerations
        const lanes = incomingLaneGenerations.codex
        reconciled.task.codexLaneGenerations = {
          activity: Math.max(seen?.activity || 0, incoming.activityObserved ? lanes.activity : 0),
          unread: Math.max(seen?.unread || 0, incoming.unreadKnown ? lanes.unread : 0),
          planArtifact: Math.max(seen?.planArtifact || 0, incoming.planLifecycleState !== 'unknown' ? lanes.planArtifact : 0)
        }
      }
      nextNodeStore.set(incoming.key, reconciled.task)
      if (reconciled.activityAccepted || incoming.provider !== 'codex') activities.push(incoming)
      if (!incoming.metadataPartial) observedKeys.add(incoming.key)
    }
    const familySnapshots = new Map()
    for (const provider of observedProviders) {
      if (!enabledProviders.has(provider) || staleMembershipProviders.has(provider)) continue
      for (const value of batches[provider].nodes) {
        if (value?.role !== 'root' || value?.metadata?.topologyComplete !== true) continue
        const family = typeof value.family === 'string' && value.family
          ? value.family
          : `${value.provider}:${value.key}`
        familySnapshots.set(`${provider}:${family}`, new Set())
      }
    }
    if (familySnapshots.size) {
      for (const incoming of incomingNodes) {
        const present = familySnapshots.get(`${incoming.provider}:${incoming.family}`)
        if (present) present.add(incoming.key)
      }
      for (const [key, task] of nextNodeStore) {
        const present = familySnapshots.get(`${task.provider}:${task.family}`)
        if (!present || present.has(key)) continue
        nextNodeStore.delete(key)
      }
    }
    // No endpoint can disappear on an updates-only delta. A relation
    // snapshot (even an empty one) or a tombstone still needs the full pass.
    const keepRelations = updatesOnly && observedProviders.every(provider => {
      const batch = batches[provider]
      return batch.relationMode === 'delta' && !batch.relations.length && !batch.removedRelationChildKeys.length
    })
    const nextRelationStore = keepRelations ? relationStore : new Map(relationStore)
    const incomingRelations = observedProviders.flatMap((provider) => batches[provider].relations)
      .map(normalizeRelation)
      .filter(Boolean)
    const stagedRelationRevocations = new Map()
    const stageRelationRevocation = (relation, generation) => {
      const key = relationStoreKey(relation)
      const next = Math.max(finiteInteger(generation), finiteInteger(relation.generation))
      if (next > finiteInteger(stagedRelationRevocations.get(key))) stagedRelationRevocations.set(key, next)
    }
    for (const provider of observedProviders) {
      const batch = batches[provider]
      const topologyGeneration = incomingLaneGenerations[provider].topology
      const topologyCurrent = currentLaneGenerations[provider].topology
      const topologyLane = batch.channels.topology
      // A partial relation read can describe one edge, but only a current
      // whole-source topology snapshot may replace that provider's relations.
      const replaceRelations = enabledProviders.has(provider)
        && batch.relationMode === 'snapshot'
        && batch.relationsComplete === true
        && topologyLane?.mode === 'snapshot'
        && topologyLane?.complete === true
        && topologyGeneration >= topologyCurrent
        && topologyGeneration > 0
      if (replaceRelations) {
        for (const key of [...relationRevocations.keys()]) {
          if (key.startsWith(`${provider}\0`) && finiteInteger(relationRevocations.get(key)) < topologyGeneration) {
            relationRevocations.delete(key)
          }
        }
        for (const [key, relation] of nextRelationStore) {
          if (relation.provider !== provider) continue
          stageRelationRevocation(relation, topologyGeneration)
          nextRelationStore.delete(key)
        }
      } else if (enabledProviders.has(provider) && topologyGeneration >= topologyCurrent) {
        for (const childKey of batch.removedRelationChildKeys) {
          for (const [key, relation] of nextRelationStore) {
            if (relation.provider !== provider || relation.childKey !== childKey
              || relation.generation > topologyGeneration) continue
            stageRelationRevocation(relation, topologyGeneration)
            nextRelationStore.delete(key)
          }
        }
      }
    }
    for (const relation of incomingRelations) {
      if (!enabledProviders.has(relation.provider)
        || relation.generation < currentLaneGenerations[relation.provider].topology) continue
      const key = relationStoreKey(relation)
      const prior = finiteInteger(relationRevocations.get(key))
      if (prior && relation.generation <= prior) continue
      if (finiteInteger(stagedRelationRevocations.get(key)) >= relation.generation) stagedRelationRevocations.delete(key)
      nextRelationStore.set(key, relation)
    }
    for (const [key, generation] of stagedRelationRevocations) {
      if (nextRelationStore.has(key)) continue
      if (generation > finiteInteger(relationRevocations.get(key))) relationRevocations.set(key, generation)
    }
    const members = updatesOnly ? nodeStore : nextNodeStore
    if (!keepRelations) {
      for (const [key, relation] of nextRelationStore) {
        if (!members.has(relation.childKey) || !members.has(relation.parentKey)) {
          nextRelationStore.delete(key)
        }
      }
    }
    let nodesChanged = !updatesOnly && nodeStore.size !== nextNodeStore.size
    let structureChanged = nodesChanged
    // These private watermarks participate in stale-lane admission but
    // are absent from tasks, interaction identities and consumer routes.
    // Commit them to nodeStore even when the projection can be retained.
    let watermarksOnly = updatesOnly && keepRelations && !pauseRecoveryPending
      && observedProviders.length === 1 && observedProviders[0] === 'codex'
      && !batches.codex.interactions.length && batches.codex.interactionSets.every(set =>
        !set.complete || set.requestSetRevision === completeCodexRequestSets.get(set.taskKey))
    for (const [key, task] of nextNodeStore) {
      const prior = nodeStore.get(key)
      if (!prior) {
        nodesChanged = true
        structureChanged = true
        continue
      }
      if (prior.provider !== task.provider || prior.family !== task.family
        || (prior.standaloneEligible !== false) !== (task.standaloneEligible !== false)) structureChanged = true
      if (prior === task) continue
      if (isDeepStrictEqual(prior, task)) nextNodeStore.set(key, prior)
      else {
        nodesChanged = true
        if (watermarksOnly) {
          watermarksOnly = isDeepStrictEqual(prior, {
            ...task, observationGeneration: prior.observationGeneration,
            codexLaneGenerations: prior.codexLaneGenerations, unreadRevision: prior.unreadRevision
          })
          if (watermarksOnly) projectionOrigins.set(task, projectionOrigins.get(prior) || prior)
        }
      }
    }
    if (nodesChanged) {
      if (structureChanged) nodeStructureFence += 1
      if (!updatesOnly) nodeStore.clear()
      for (const [key, task] of nextNodeStore) nodeStore.set(key, task)
    }
    const relationsChanged = !keepRelations && evidenceMapChanged(relationStore, nextRelationStore)
    if (relationsChanged) {
      relationFence += 1
      relationStore.clear()
      for (const [key, relation] of nextRelationStore) relationStore.set(key, relation)
    }
    const interactionsChanged = reconcileInteractions(batches, incomingLaneGenerations, currentLaneGenerations, enabledProviders, activities)
    for (const provider of observedProviders) {
      for (const lane of SOURCE_LANES) {
        currentLaneGenerations[provider][lane] = Math.max(currentLaneGenerations[provider][lane], incomingLaneGenerations[provider][lane])
      }
    }
    const coverageFence = topologyFence()
    const coverageChanged = watermarksOnly && !relationCoverageRestamped.size && coverageFence === settledCoverageFence
      ? false : settleRelationCoverage()
    settledCoverageFence = coverageFence
    if (relationsChanged || interactionsChanged || coverageChanged) return true
    if (!nodesChanged || !watermarksOnly) return nodesChanged
    // A pinned or hidden row may have aged out without scheduling a timer.
    const clock = now()
    return clock < eligibilityCheckedAt || clock >= eligibilityExpiresAt
  }

  function relationCoverageIndexes() {
    const membersByFamily = new Map()
    const edgesByFamily = new Map()
    for (const [key, node] of nodeStore) {
      if (node.provider !== 'codex') continue
      const family = node.family || ''
      let members = membersByFamily.get(family)
      if (!members) membersByFamily.set(family, members = [])
      members.push(key)
    }
    for (const members of membersByFamily.values()) members.sort()
    for (const relation of relationStore.values()) {
      if (relation.provider !== 'codex') continue
      const families = new Set()
      const parent = nodeStore.get(relation.parentKey)
      const child = nodeStore.get(relation.childKey)
      if (parent?.provider === 'codex' && parent.family) families.add(parent.family)
      if (child?.provider === 'codex' && child.family) families.add(child.family)
      const edge = [relation.childKey, relation.parentKey, relation.relation || '', relation.exact === true].join('\0')
      for (const family of families) {
        let edges = edgesByFamily.get(family)
        if (!edges) edgesByFamily.set(family, edges = [])
        edges.push(edge)
      }
    }
    for (const edges of edgesByFamily.values()) edges.sort()
    return { membersByFamily, edgesByFamily }
  }

  function applyRelationCoverageStamp(previous, incoming, next, lanes) {
    const stamp = incoming.relationCoverageStamp
    if (incoming.provider !== 'codex' || incoming.role !== 'root' || !stamp) return
    const laneGeneration = finiteInteger(lanes?.topology)
    const stored = finiteInteger(previous?.relationCoverage?.generation)
    if (!stamp.generation || stamp.generation !== laneGeneration || stamp.generation < stored) return
    if (stamp.complete === true) {
      next.relationCoverage = {
        complete: true,
        generation: stamp.generation,
        signature: previous?.relationCoverage?.signature || ''
      }
      relationCoverageRestamped.add(incoming.key)
      return
    }
    next.relationCoverage = { complete: false, generation: stamp.generation }
    relationCoverageRestamped.delete(incoming.key)
  }

  function settleRelationCoverage() {
    const covered = []
    for (const [key, node] of nodeStore) {
      if (node.provider === 'codex' && node.role === 'root' && node.relationCoverage?.complete === true) covered.push([key, node])
    }
    if (!covered.length) {
      relationCoverageRestamped.clear()
      return false
    }
    const { membersByFamily, edgesByFamily } = relationCoverageIndexes()
    let changed = false
    for (const [key, node] of covered) {
      const family = node.family || ''
      const signature = JSON.stringify([membersByFamily.get(family) || [], edgesByFamily.get(family) || []])
      if (relationCoverageRestamped.has(key)) {
        if (node.relationCoverage.signature === signature) continue
        nodeStore.set(key, { ...node, relationCoverage: { ...node.relationCoverage, signature } })
        changed = true
      } else if (node.relationCoverage.signature !== signature) {
        const cleared = { ...node }
        cleared.relationCoverage = { complete: false, generation: node.relationCoverage.generation }
        nodeStore.set(key, cleared)
        changed = true
      }
    }
    relationCoverageRestamped.clear()
    return changed
  }

  function commitDraft(draft, hostEvidence = false, cacheProvider = '', sourceProviders = null) {
    const freezeSpan = freezeTrace.begin('companion.commit-draft')
    try {
    if (disposed || !draft || draft.schema !== COMPANION_TASK_DRAFT_REVISION) return null
    const producer = draftProducer(draft.producer)
    const draftRevision = finiteInteger(draft.draftRevision)
    if (!draftRevision) return null
    if (!hostEvidence && draftRevision <= (lastDraftRevisionByProducer.get(producer) || 0)) return currentPackage
    const draftProviders = providerShape(draft.providers)
    const draftEnabled = draft.enabled === true
    const enabledProviders = providerSet(draftProviders)
    const normalizedBatches = Object.fromEntries(PROVIDERS.map((provider) => [provider, normalizeEvidenceBatch(
      draft.evidenceBatches?.[provider],
      provider,
      draft,
      producer
    )]))
    // Validate the complete cross-Provider transaction before consuming its
    // producer revision or applying configuration. A corrected retry with the
    // same revision must remain admissible after an invalid batch.
    if (draftEnabled && PROVIDERS.some((provider) => enabledProviders.has(provider) && normalizedBatches[provider].valid !== true)) {
      record({
        level: 'error',
        scope: 'task-kernel',
        event: 'provider-evidence-batch',
        outcome: 'rejected',
        code: 'invalid-batch',
        details: { producer }
      })
      return null
    }
    if (hostEvidence && (!sameProviders(providers, draftProviders) || draftEnabled !== enabled)) return null
    const observedProviders = hostEvidence ? [...providerSet(sourceProviders || draftProviders)]
      .filter(provider => enabledProviders.has(provider)) : PROVIDERS.filter(provider => enabledProviders.has(provider))
    const revisionKey = provider => `${producer}:${provider}`
    const currentProviders = hostEvidence ? observedProviders.filter(provider => (
      draftRevision > (lastDraftRevisionByProducer.get(revisionKey(provider)) || 0)
    )) : observedProviders
    if (hostEvidence && !currentProviders.length) return currentPackage
    const pending = hostEvidence && currentProviders.includes('codex') ? dependencies.preparePendingEvidence?.(draft) : null
    const admittedProviders = pending === false ? currentProviders.filter(provider => provider !== 'codex') : currentProviders
    if (pending === false) {
      record({
        level: 'info',
        scope: 'task-kernel',
        event: 'provider-evidence-batch',
        outcome: 'rejected',
        provider: 'codex',
        code: 'source-scope-changed',
        details: { producer }
      })
      if (!admittedProviders.length) return null
    }
    const admitted = new Set(admittedProviders)
    // A failed snapshot supplies health, while its last verified evidence
    // remains current. Independently witnessed live deltas have their own lane.
    const unavailableSnapshots = new Set(admittedProviders.filter(provider => producer !== 'host-evidence'
      && draft.providerHealth?.[provider]?.status === 'unavailable'))
    const batches = Object.fromEntries(admittedProviders.filter(provider => !unavailableSnapshots.has(provider))
      .map(provider => [provider, normalizedBatches[provider]]))
    const normalizePending = batch => normalizeEvidenceBatch(batch, 'codex', draft, 'host-evidence')
    const before = (pending?.before || []).map(normalizePending)
    const after = (pending?.after || []).map(normalizePending)
    if ([...before, ...after].some(batch => !batch.valid)) return null
    const refreshPauses = hostEvidence && producer === 'host-preflight' && pauseRecoveryPending
    if (refreshPauses) refreshPauseProtection()
    configure({ enabled: draft.enabled, providers: draftProviders })
    if (!enabled) return currentPackage
    if (!sameProviders(providers, draftProviders)) return null
    if (currentPackage.complete && draft.complete !== true && !cacheProvider) return currentPackage

    const lanes = normalizeSourceLaneGenerations(currentPackage.sourceLaneGenerations)
    const incomingLanes = normalizeSourceLaneGenerations(draft.sourceLaneGenerations)
    for (const provider of PROVIDERS) if (!batches[provider]) incomingLanes[provider] = { ...lanes[provider] }
    const replayKey = `${producer}:${cacheProvider}`
    const equivalentEvidence = hostEvidence && !refreshPauses && !before.length && !after.length
      && lastReducedEvidence?.key === replayKey && lastReducedEvidence.package === currentPackage
      && isDeepStrictEqual(lastReducedEvidence.lanes, incomingLanes)
      && isDeepStrictEqual(lastReducedEvidence.batches, batches)
    const cacheHealth = cacheProvider ? draft.providerHealth?.[cacheProvider]?.status : ''
    const cacheAdmitted = Boolean(cacheProvider && providerCoverageAdmitted(batches[cacheProvider], cacheHealth))
    const priorCache = providerCacheStates.get(cacheProvider)
    const cacheWasVerified = priorCache === 'cached' || priorCache === 'retained'
    if (cacheProvider && !cacheAdmitted) disarmUnverifiedProviderBatch(batches[cacheProvider])
    const replayPending = !unavailableSnapshots.has('codex') && (!cacheProvider || cacheAdmitted
      || cacheProvider === 'codex' && (cacheHealth === 'ready' || cacheHealth === 'degraded'))
    const observedKeys = new Set()
    const previousPauseKeys = new Set([...pauseReceipts.keys()].filter(key => nodeStore.has(key)))
    const admission = replayPending && before.length ? new Map(batches.codex.nodes.map(node => [node.key, node])) : null
    const reducePending = (batch, seed) => {
      const generations = Object.fromEntries(SOURCE_LANES.map(lane => [lane, batch.channels[lane].generation]))
      return reduceEvidenceBatches({ producer: 'host-evidence' }, { codex: batch }, { codex: generations }, lanes,
        true, enabledProviders, observedKeys, seed)
    }
    let graphChanged = false
    if (replayPending) {
      for (const batch of before) graphChanged = reducePending(batch, admission) || graphChanged
    }
    if (!equivalentEvidence) {
      graphChanged = reduceEvidenceBatches(draft, batches, normalizeSourceLaneGenerations(incomingLanes),
        lanes, hostEvidence, enabledProviders, observedKeys) || graphChanged
    }
    if (replayPending) {
      for (const batch of after) graphChanged = reducePending(batch) || graphChanged
    }

    for (const [key, receipt] of pauseReceipts) {
      const task = nodeStore.get(key)
      if (task ? task.planLifecycleRevision > receipt.planLifecycleRevision : previousPauseKeys.has(key)) {
        retirePauseReceipt(key, receipt.planLifecycleRevision)
      }
    }
    let retryMigration = false
    for (const key of observedKeys) {
      const task = nodeStore.get(key)
      if (task?.hidden && hasCurrentPlanArtifact(task)) {
        const migrated = migrateLegacyHiddenPlan(task)
        nodeStore.set(key, migrated)
        retryMigration = migrated === task || retryMigration
        graphChanged = migrated !== task || graphChanged
      }
    }
    for (const key of diagnosticActivitySignatures.keys()) if (!nodeStore.has(key)) diagnosticActivitySignatures.delete(key)
    for (const key of completeCodexRequestSets.keys()) if (!nodeStore.has(key)) completeCodexRequestSets.delete(key)
    for (const [key, request] of interactionStore) {
      if (request.provider === 'codex' && !nodeStore.has(request.taskKey)) {
        graphChanged = interactionStore.delete(key) || graphChanged
      }
    }
    if (interactionTombstonesChanged) {
      try { persistInteractionTombstones([...interactionTombstones.values()].slice(-2_000)) } catch {}
      interactionTombstonesChanged = false
    }
    let reorder = false
    if (cacheProvider) {
      const recovering = currentPackage.providerHealth[cacheProvider]?.status !== 'ready' && cacheHealth === 'ready'
      if (cacheAdmitted) providerCacheStates.set(cacheProvider, 'cached')
      // Orca may stop and restart with an entirely different set of panes.
      // Its old graph still owns unread state, never current coverage.
      else if (cacheProvider === 'orca' && cacheWasVerified) providerCacheStates.set(cacheProvider, 'retained')
      else if (!cacheWasVerified) providerCacheStates.set(cacheProvider, 'unavailable')
      reorder = cacheAdmitted && (!cacheWasVerified || recovering) || !currentPackage.complete && cacheComplete()
    }
    const nextComplete = providerCacheStates.get('orca') !== 'retained' && (cacheProvider
      ? cacheWasVerified && !cacheAdmitted ? currentPackage.complete : cacheComplete()
      : draft.complete === true
        && (currentPackage.complete || pending !== false && !unavailableSnapshots.size && observedProviders.length === enabledProviders.size))
    const continueReadinessChanged = packageContinueReady !== nextComplete
    packageContinueReady = nextComplete
    const reusedProjection = hostEvidence && Boolean(topologyFingerprint) && !refreshPauses && !graphChanged
      && !continueReadinessChanged && (!nextVisibilityTransitionAt || nextVisibilityTransitionAt > now())
    if (!reusedProjection) refreshInteractionProjections()
    const materialized = reusedProjection ? currentPackage : materializePrivateTopology()
    const reuseTaskViews = materialized.tasks === currentPackage.tasks || materialized.tasks.length === currentPackage.tasks.length
      && materialized.tasks.every((task, index) => {
        const previous = currentPackage.tasks[index]
        return task.key === previous.key && task.semanticRevision === previous.semanticRevision
      })
    const nextTasks = reuseTaskViews ? currentPackage.tasks : materialized.tasks
    const freshness = materialized.freshness
    const nextTopologyRevision = materialized.topologyRevision
    const focusedKey = typeof draft.focusedKey === 'string' && nextTasks.some((task) => task.key === draft.focusedKey)
      ? draft.focusedKey
      : ''
    const next = {
      schema: COMPANION_TASK_PACKAGE_REVISION,
      kernelRevision: COMPANION_TASK_KERNEL_REVISION,
      registryRevision: providerRegistry.revision,
      topologySchemaRevision: COMPANION_TASK_TOPOLOGY_REVISION,
      commandRevision: COMPANION_TASK_COMMAND_REVISION,
      packageRevision: currentPackage.packageRevision,
      topologyRevision: nextTopologyRevision,
      sourceTaskStateRevision: typeof draft.sourceTaskStateRevision === 'string' ? draft.sourceTaskStateRevision : 'legacy',
      publishedAt: finiteInteger(draft.acceptedAt, now()),
      enabled,
      providers: { ...providers },
      complete: nextComplete,
      freshness,
      focusedKey,
      sourceGenerations: Object.fromEntries(PROVIDERS.map((provider) => [
        provider,
        Math.max(finiteInteger(currentPackage.sourceGenerations?.[provider]),
          batches[provider] ? finiteInteger(draft.sourceGenerations?.[provider]) : 0)
      ])),
      sourceLaneGenerations: lanes,
      providerHealth: Object.fromEntries(PROVIDERS.map((provider) => {
        const incoming = admitted.has(provider) ? draft.providerHealth?.[provider] : null
        const previous = currentPackage.providerHealth?.[provider]
        const retainedBaseline = cacheProvider === provider && cacheWasVerified && !cacheAdmitted
        const status = providers[provider] !== true
          ? 'disabled'
          : retainedBaseline
            ? 'degraded'
            : ['ready', 'unavailable', 'degraded'].includes(incoming?.status)
            ? incoming.status
            : previous?.status === 'ready' || previous?.status === 'degraded' || previous?.status === 'unavailable'
              ? previous.status
              : 'unavailable'
        return [provider, {
          status,
          generation: retainedBaseline
            ? finiteInteger(previous?.generation)
            : Math.max(finiteInteger(previous?.generation), finiteInteger(incoming?.generation)),
          errorCode: typeof incoming?.errorCode === 'string'
            ? incoming.errorCode.slice(0, 80)
            : typeof previous?.errorCode === 'string' ? previous.errorCode : ''
        }]
      })),
      tasks: nextTasks,
      views: reuseTaskViews ? currentPackage.views : buildViews(nextTasks, materialized.counts)
    }
    if (hostEvidence) {
      for (const provider of admittedProviders) lastDraftRevisionByProducer.set(revisionKey(provider), draftRevision)
    } else lastDraftRevisionByProducer.set(producer, draftRevision)
    if (replayPending) pending?.acknowledge?.()
    const result = publishTaskPackage(next, { evidenceDraft: draft, reorder, reusedProjection,
      sameOpenIdentity: !reusedProjection && materialized.sameOpenIdentity,
      targetsChanged: !reusedProjection && materialized.targetsChanged })
    if (result === currentPackage) {
      lastReducedEvidence = hostEvidence && !retryMigration && !before.length && !after.length
        ? { key: replayKey, package: result, lanes: incomingLanes, batches } : null
    }
    return result

    } finally {
      freezeTrace.end(freezeSpan)
    }
  }

  /** Group counts name the flood; per-task phase flips name the culprit. A
   * task oscillating running↔completed surfaces here as paired transitions
   * carrying its key and provider, which no aggregate counter can attribute. */
  function recordPhaseTransitionsOnChange(previousTasks, nextTasks, draft) {
    if (!Array.isArray(previousTasks)) return
    const previousByKey = new Map(previousTasks.map((task) => [task.key, task]))
    const batchNodes = Object.fromEntries(PROVIDERS.map((provider) => [
      provider,
      Array.isArray(draft?.evidenceBatches?.[provider]?.nodes) ? draft.evidenceBatches[provider].nodes.length : 0
    ]))
    let overflow = 0
    let logged = 0
    for (const task of nextTasks) {
      const before = previousByKey.get(task.key)
      if (task.provider === 'codex' && (!before || before.phase !== task.phase
        || before.unread !== task.unread || before.dynamicGroup !== task.dynamicGroup)) {
        dependencies.diagnosticTaskPublish?.(task, currentPackage.packageRevision)
      }
      if (!before || before.phase === task.phase) continue
      if (logged >= 8) { overflow += 1; continue }
      logged += 1
      record({
        level: 'info',
        scope: 'task-kernel',
        event: 'phase-transition',
        outcome: task.phase,
        provider: task.provider,
        taskRef: task.key,
        packageRevision: currentPackage.packageRevision,
        details: {
          from: before.phase,
          provider: task.provider,
          unread: task.unread === true,
          freshness: task.freshness,
          phaseRevision: task.phaseRevision,
          prevPhaseRevision: before.phaseRevision,
          forced: false,
          producer: draftProducer(draft?.producer),
          batchNodes
        }
      })
    }
    if (overflow) {
      record({
        level: 'info',
        scope: 'task-kernel',
        event: 'phase-transition',
        outcome: 'overflow',
        count: overflow,
        packageRevision: currentPackage.packageRevision
      })
    }
  }

  /** Publishes are frequent; the visible group sizes are not. Logging only
   * their transitions gives an oscillating badge (e.g. completed-unread
   * jumping 1↔5↔25) a correlated timeline without flooding the file. */
  let lastGroupCountsLine = ''
  function recordGroupCountsOnChange(packageValue) {
    const groups = packageValue.views.groups
    const line = JSON.stringify({
      pinned: groups.pinned.length,
      input: groups.input.length,
      active: groups.active.length,
      stopped: groups.stopped.length,
      unread: groups.unread.length,
      completed: groups.completed.length,
      counts: packageValue.views.counts
    })
    if (line === lastGroupCountsLine) return
    lastGroupCountsLine = line
    record({
      level: 'info',
      scope: 'task-kernel',
      event: 'group-counts-changed',
      outcome: 'published',
      packageRevision: packageValue.packageRevision,
      count: groups.unread.length,
      details: JSON.parse(line)
    })
  }

  function attach(input = {}) {
    if (disposed) return { revision: COMPANION_TASK_KERNEL_REVISION, lease: 0, retained: false, ready: false, package: currentPackage }
    configure(input)
    activeLease = ++leaseSequence
    if (enabled && !currentPackage.complete) warmPendingProviders()
    return {
      revision: COMPANION_TASK_KERNEL_REVISION,
      packageRevision: COMPANION_TASK_PACKAGE_REVISION,
      registryRevision: providerRegistry.revision,
      topologyRevision: COMPANION_TASK_TOPOLOGY_REVISION,
      commandRevision: COMPANION_TASK_COMMAND_REVISION,
      subscribeRevision: COMPANION_TASK_SUBSCRIBE_REVISION,
      ackRevision: COMPANION_TASK_ACK_REVISION,
      lease: activeLease,
      retained: currentPackage.complete,
      ready: currentPackage.complete,
      package: currentPackage
    }
  }

  function configureConsumer(input = {}) {
    const freezeSpan = freezeTrace.begin('companion.configure-consumer')
    try {
    if (!Number.isInteger(input.lease) || input.lease !== activeLease || disposed) return null
    configure(input)
    const focusedKey = typeof input.focusedKey === 'string'
      && currentPackage.tasks.some((task) => task.key === input.focusedKey)
      ? input.focusedKey
      : ''
    if (focusedKey !== currentPackage.focusedKey) {
      const next = {
        ...currentPackage,
        focusedKey
      }
      currentPackage = next
      // Focus is process-owned action context, not task classification. The
      // originating surface already owns its visual focus, so echoing it as a
      // new public task package creates a render/focus loop and alias races.
      // Keep it in the latest retained package for remounts and update Actions
      // synchronously, but do not advance revision or notify renderers.
      syncConsumers(next)
    }
    if (enabled && !currentPackage.complete) warmPendingProviders()
    return currentPackage

    } finally { freezeTrace.end(freezeSpan) }
  }

  /**
   * Ordinary hide/restore is EyPc-owned visibility, not a Provider mutation.
   * It therefore commits locally and immediately, exactly like the Plan pause
   * lane, instead of waiting for a verified live inventory read: gating it
   * behind `ensureReady`/cold preflight made every hide a silent no-op while
   * the Provider was not running, because only the cold preflight could turn
   * the persisted receipt into a canonical `hidden` value. The Renderer still
   * owns persistence, and the cold preflight recomputes the same flag from
   * that same receipt, so this never becomes a second source of truth.
   */
  function localStateTarget(input) {
    if (disposed || !Number.isInteger(input.lease) || input.lease !== activeLease) return null
    const task = taskForKey(typeof input.key === 'string' ? input.key : '')
    if (!task) return null
    const expectedRevision = finiteInteger(input.revisionAt)
    return expectedRevision && expectedRevision !== task.revisionAt ? null : task
  }

  function commitLocalTaskState(task, patch, reason) {
    const privateTask = nodeStore.get(task.key)
    if (privateTask) {
      nodeStore.set(task.key, finalizeCanonicalTask({ ...privateTask, ...patch }))
      return publishPrivateTopology(reason)
    }
    return publishLocalTasks(currentPackage.tasks.map((candidate) => candidate.key === task.key
      ? finalizeCanonicalTask({ ...candidate, phase: candidate.canonicalPhase || candidate.phase, ...patch }, true)
      : candidate), reason)
  }

  function setVisibility(input = {}) {
    const task = localStateTarget(input)
    // A completed Plan owns the pause lane; its row control is pause/resume.
    if (!task || task.planReady) return null
    const hidden = input.hidden === true
    if (task.hidden === hidden) return currentPackage
    return commitLocalTaskState(task, { hidden }, hidden ? 'hidden' : 'restored')
  }

  /**
   * Local pin carries no Plan exclusion: a completed Plan row stays pinnable.
   * It only reorders EyPc rows and feeds the fallback cycle tier, so it uses
   * the same local commit rather than waiting for a Provider inventory read.
   */
  function setLocalPin(input = {}) {
    const task = localStateTarget(input)
    if (!task) return null
    const localPin = input.localPin === true
    if (task.localPin === localPin) return currentPackage
    return commitLocalTaskState(task, {
      localPin,
      kind: localPin ? 'local-pin' : providerTraits(task.provider).taskKind
    }, localPin ? 'pinned' : 'unpinned')
  }

  function syncPackage(input = {}) {
    if (!Number.isInteger(input.lease) || input.lease !== activeLease) return null
    const startedAt = now()
    const beforeRevision = currentPackage.packageRevision
    const result = commitDraft(input.draft)
    const published = Boolean(result && currentPackage.packageRevision > beforeRevision)
    record({
      level: published ? 'info' : 'debug',
      scope: 'task-kernel',
      event: 'renderer-commit',
      outcome: !result ? 'rejected' : published ? 'published' : 'no-op',
      durationMs: now() - startedAt,
      slowMs: 50,
      count: result?.tasks?.length || 0,
      packageRevision: result?.packageRevision || currentPackage.packageRevision
    })
    return result
  }

  /** Host 证据提交；语义无变化则 packageRevision 不涨。 */
  function publishEvidence(draft, cache = {}) {
    const provider = cache.provider || ''
    if (provider && (providers[provider] !== true || cache.epoch !== providerEpochs[provider])) return null
    const startedAt = now()
    const beforeRevision = currentPackage.packageRevision
    const result = commitDraft(draft, true, provider, provider ? [provider] : cache.sourceProviders)
    const published = Boolean(result && currentPackage.packageRevision > beforeRevision)
    record({
      level: published ? 'info' : 'debug',
      scope: 'task-kernel',
      event: 'host-commit',
      outcome: !result ? 'rejected' : published ? 'published' : 'no-op',
      durationMs: now() - startedAt,
      slowMs: 50,
      count: result?.tasks?.length || 0,
      packageRevision: result?.packageRevision || currentPackage.packageRevision,
      details: { complete: result?.complete === true }
    })
    return result
  }

  function withdrawCodexRolloutActivity(input) {
    const { key, causalKey, causalDomain, sequence, epoch } = input || {}
    if (disposed || !enabled || !providers.codex || epoch !== undefined && epoch !== providerEpochs.codex
      || typeof key !== 'string' || !key || key.length > 256
      || typeof causalKey !== 'string' || !causalKey || causalKey.length > 160
      || typeof causalDomain !== 'string' || !causalDomain || causalDomain.length > 256
      || !Number.isSafeInteger(sequence) || sequence <= 0) return false
    const identity = codexRolloutWithdrawalKey(key, causalDomain, causalKey)
    if (sequence > (codexRolloutWithdrawals.get(identity) || 0)) {
      codexRolloutWithdrawals.delete(identity)
      codexRolloutWithdrawals.set(identity, sequence)
      if (codexRolloutWithdrawals.size > CODEX_ROLLOUT_WITHDRAWAL_LIMIT) {
        codexRolloutWithdrawals.delete(codexRolloutWithdrawals.keys().next().value)
      }
    }
    const task = nodeStore.get(key)
    if (task?.provider !== 'codex' || task.role !== 'child' || task.activityPhase !== 'running'
      || task.causalAuthority !== 'live-turn' || task.causalKey !== causalKey
      || task.causalDomain !== causalDomain || task.causalSequence !== sequence) return false
    const withdrawn = applyInteractionProjection({
      ...task,
      phase: 'unknown',
      activityPhase: 'unknown',
      turnKind: 'unknown',
      freshness: 'verifying',
      causalAuthority: 'unknown',
      causalReliable: false,
      rolloutActivityWithdrawn: true,
      ...(task.codexState?.threadStatus === 'active' && { codexState: { ...task.codexState, threadStatus: 'notLoaded' } })
    })
    commitLocalTaskState(task, withdrawn, 'codex-rollout-activity-withdrawn')
    return true
  }

  function commitCodexPinEvidence(input) {
    const { epoch, generation, revision, kind, authority, coverage } = input || {}
    if (disposed || !enabled || !providers.codex || epoch !== providerEpochs.codex
      || !Number.isSafeInteger(generation) || generation <= 0 || !Number.isSafeInteger(revision) || revision <= 0
      || !['reset', 'complete', 'target', 'verifying'].includes(kind)) return null
    if (kind !== 'reset' && !(coverage instanceof Map)) return null
    if (kind === 'complete' && (!Array.isArray(input.orderedKeys) || !['app-server', 'legacy-mirror'].includes(authority))) return null
    if (kind === 'target' && (authority !== 'app-server' || typeof input.pinned !== 'boolean' || coverage.size !== 1)) return null
    if (codexPinObservation && (generation < codexPinObservation.generation
      || generation === codexPinObservation.generation && revision <= codexPinObservation.revision)) return null
    const reset = kind === 'reset' || Boolean(codexPinObservation && generation > codexPinObservation.generation)
    codexPinObservation = { generation, revision }
    const order = kind === 'complete' ? new Map(input.orderedKeys.map((key, index) => [key, index])) : null
    let changed = false
    for (const [key, member] of codexPinMembers) {
      const task = nodeStore.get(key)
      if (task?.codexNativePin !== true) continue
      const covered = coverage?.get(key) === member
      let providerPin = reset ? null : task.providerPin
      let providerPinAuthority = reset ? '' : task.providerPinAuthority
      let providerPinOrder = reset ? 0 : task.providerPinOrder
      let providerPinFreshness = reset ? 'verifying' : task.providerPinFreshness
      if (covered && (kind === 'complete' || kind === 'target')) {
        const pinned = order ? order.has(key) : input.pinned
        providerPinOrder = pinned ? order?.get(key) ?? (providerPin === true ? providerPinOrder : Number.MAX_SAFE_INTEGER) : 0
        providerPin = pinned
        providerPinAuthority = authority
        providerPinFreshness = 'fresh'
      } else if (covered && kind === 'verifying') {
        providerPinFreshness = 'verifying'
      }
      if (providerPin === task.providerPin && providerPinAuthority === task.providerPinAuthority
        && providerPinOrder === task.providerPinOrder && providerPinFreshness === task.providerPinFreshness) continue
      nodeStore.set(key, { ...task, providerPin, providerPinOrder, providerPinAuthority, providerPinFreshness })
      changed = true
    }
    if (!changed) return currentPackage
    const next = publishPrivateTopology('codex-native-pin')
    recordGroupCountsOnChange(next)
    return next
  }

  function getActivityCheckpoint(key) {
    if (disposed || typeof key !== 'string') return null
    const task = nodeStore.get(key)
    if (!task || task.provider !== 'codex' || archiveTombstones.has(`codex:${key}`)) return null
    return {
      causalKey: task.causalKey,
      phaseRevision: task.phaseRevision,
      phase: task.activityPhase || task.phase,
      causalDomain: task.causalDomain
    }
  }

  function diagnosticTimestamp(value) {
    const time = finiteInteger(value)
    return time > 0 ? time : null
  }

  function diagnosticPrecision(value) {
    return timestampPrecisionMs(value) || null
  }

  function collectCodexDiagnostics(candidate = currentPackage) {
    const cached = diagnosticProjection
    // Only a retained projection can keep this map. Rematerialization replaces
    // it, reusing individual inputs only after rootInputsUnchanged checked
    // members, admitted edges, request sets, open interactions and readiness.
    if (cached && cached.inputs === shortcutReadInputs && cached.tasks === candidate.tasks
      && cached.complete === candidate.complete && cached.enabled === enabled
      && cached.epoch === providerEpochs.codex && !disposed) return cached

    const byRoot = new Map()
    const identity = reuseKernelResources ? new Map() : []
    const roots = reuseKernelResources ? new Map() : null
    const candidates = publicTaskIndex(candidate.tasks)
    let sameIdentity = reuseKernelResources
    for (const [key, inputs] of shortcutReadInputs) {
      const { task, members, openByChild } = inputs
      if (task.provider !== 'codex') continue
      const prior = cached && cached.epoch === providerEpochs.codex ? cached.roots.get(key) : null
      // The consumer index still points to the previous publication at this point.
      const allowed = canDispatchContinue(key, candidates.get(key), candidate.complete)
      if (prior?.inputs === inputs && prior.rows.continueDispatchAllowed === allowed) {
        roots.set(key, prior)
        byRoot.set(key, prior.rows)
        identity.set(key, prior.identity)
        if (lastOpenIdentity.get(key) !== prior.identity) sameIdentity = false
        continue
      }
      const described = []
      const identityMembers = []
      for (const member of members) {
        const requests = reuseKernelResources ? openByChild.get(member.key) : taskOpenInteractions(member)
        const refs = [...new Set(requests.map((request) => request.interactionRef))].sort()
        const coverageIncomplete = member.requestCoverageIncomplete === true || refs.length > 32
        described.push({ member, refs, coverageIncomplete })
        identityMembers.push([member.key, member.causalKey || '', coverageIncomplete ? 1 : 0, refs])
      }
      identityMembers.sort((left, right) => left[0] < right[0] ? -1 : left[0] > right[0] ? 1 : 0)
      if (!reuseKernelResources) identity.push([key, identityMembers])
      const rows = []
      const visibleCount = Math.min(described.length, 32)
      for (let index = 0; index < visibleCount; index += 1) {
        const { member, refs, coverageIncomplete } = described[index]
        // A newer lane can replace a node without changing either hash input.
        const oldMember = prior?.inputs.members[index]
        const oldRow = oldMember?.key === member.key ? prior.rows[index] : null
        rows.push({
          memberRef: oldRow ? oldRow.memberRef : diagnosticTaskRef('codex', member.key),
          turnRef: oldRow && oldMember.causalKey === member.causalKey ? oldRow.turnRef
            : member.causalKey ? diagnosticTaskRef('codex', `turn:${member.causalKey}`) : '',
          root: member.key === key,
          phase: member.phase,
          turn: member.memberStatus?.turn,
          turnStartedAt: diagnosticTimestamp(member.turnStartedAt),
          turnStartedAtPrecisionMs: diagnosticPrecision(member.turnStartedAtPrecisionMs),
          terminalAt: diagnosticTimestamp(member.terminalAt),
          terminalAtPrecisionMs: diagnosticPrecision(member.terminalAtPrecisionMs),
          unread: member.unreadKnown ? member.unread === true : null,
          ...(coverageIncomplete ? {} : { openRequestRefs: refs })
        })
      }
      rows.totalCount = members.length
      rows.continueDispatchAllowed = allowed
      byRoot.set(key, rows)
      if (reuseKernelResources) {
        // Include every member and request, even outside the bounded sample.
        const signature = JSON.stringify(identityMembers)
        roots.set(key, { inputs, rows, identity: signature })
        identity.set(key, signature)
        if (lastOpenIdentity.get(key) !== signature) sameIdentity = false
      }
    }
    if (reuseKernelResources) {
      // Keep the last full collection and the current identity inputs only.
      // Published packages retain rows, never private inputs or a cache chain.
      diagnosticProjection = {
        inputs: shortcutReadInputs, identityInputs: shortcutReadInputs, tasks: candidate.tasks, complete: candidate.complete,
        enabled, epoch: providerEpochs.codex, roots, byRoot,
        identity: sameIdentity && identity.size === lastOpenIdentity.size ? lastOpenIdentity : identity
      }
      return diagnosticProjection
    }
    identity.sort((left, right) => left[0] < right[0] ? -1 : left[0] > right[0] ? 1 : 0)
    return { byRoot, identity: JSON.stringify(identity) }
  }

  function rememberDiagnosticPackage(packageValue, byRoot) {
    lastDiagnostic = byRoot
    if (packageValue && typeof packageValue === 'object') diagnosticByPackage.set(packageValue, byRoot)
  }

  function sealDiagnosticRevision() {
    const diagnosis = collectCodexDiagnostics()
    lastOpenIdentity = diagnosis.identity
    rememberDiagnosticPackage(currentPackage, diagnosis.byRoot)
  }

  function getCodexDiagnosticMembers(packageValue) {
    if (!packageValue || typeof packageValue !== 'object') return null
    const frozen = diagnosticByPackage.get(packageValue)
    if (frozen) return frozen
    if (packageValue !== currentPackage) return null
    return collectCodexDiagnostics().byRoot
  }

  function commitArchived(input = {}) {
    const startedAt = now()
    const provider = PROVIDERS.includes(input.provider) ? input.provider : ''
    const keys = [...new Set((Array.isArray(input.keys) ? input.keys : [input.key])
      .filter((key) => typeof key === 'string' && key))]
    if (input.verified !== true || !provider || !keys.length) return { outcome: 'failed', errorCode: 'invalid-archive-commit' }
    const requested = new Set(keys)
    const removed = currentPackage.tasks.filter((task) => task.provider === provider && requested.has(task.key))
    if (removed.some((task) => finiteInteger(task.topology?.liveCount) > 0)) {
      return { outcome: 'failed', errorCode: 'active-members', message: '仍有活动子任务，不能归档根任务' }
    }
    const topology = buildCompanionTaskTopology({
      nodes: [...nodeStore.values()],
      relations: [...relationStore.values()]
    })
    const privateRemovalKeys = new Set()
    for (const [key, task] of nodeStore) {
      const rootKey = topology.rootByKey[key] || key
      if (task.provider === provider && requested.has(rootKey)) privateRemovalKeys.add(key)
    }
    const terminalEpoch = finiteInteger(input.terminalEpoch)
    const tombstoneKeys = new Set([...keys, ...privateRemovalKeys])
    for (const key of tombstoneKeys) {
      const publicTask = removed.find((candidate) => candidate.key === key)
      const privateTask = nodeStore.get(key)
      for (const [interactionKey, interaction] of interactionStore) {
        if (interaction.provider === provider && interaction.taskKey === key) interactionStore.delete(interactionKey)
      }
      if (publicTask || privateTask) retirePauseReceipt(key, finiteInteger(publicTask?.planLifecycleRevision || privateTask?.planLifecycleRevision))
      archiveTombstones.set(`${provider}:${key}`, {
        membershipRevision: Math.max(
          finiteInteger(input.membershipRevision),
          terminalEpoch,
          finiteInteger(publicTask?.membershipRevision || privateTask?.membershipRevision),
          finiteInteger(publicTask?.visibilityRevision || privateTask?.visibilityRevision),
          finiteInteger(publicTask?.revisionAt || privateTask?.revisionAt)
        ),
        operationId: typeof input.operationId === 'string' ? input.operationId : ''
      })
    }
    if (!removed.length && !privateRemovalKeys.size) {
      record({
        level: 'debug',
        scope: 'task-kernel',
        event: 'archive-kernel-commit',
        outcome: 'no-op',
        provider,
        operationId: typeof input.operationId === 'string' ? input.operationId : undefined,
        count: 0,
        durationMs: now() - startedAt,
        packageRevision: currentPackage.packageRevision
      })
      return { outcome: 'archived', removedKeys: [], package: currentPackage }
    }
    for (const key of privateRemovalKeys) nodeStore.delete(key)
    nodeStructureFence += 1
    relationFence += 1
    for (const [key, relation] of relationStore) {
      if (!privateRemovalKeys.has(relation.childKey) && !privateRemovalKeys.has(relation.parentKey)) continue
      const generation = Math.max(finiteInteger(relation.generation), finiteInteger(input.membershipRevision), terminalEpoch)
      if (generation > finiteInteger(relationRevocations.get(key))) relationRevocations.set(key, generation)
      relationStore.delete(key)
    }
    const next = publishPrivateTopology('archive-kernel-commit')
    record({
      level: 'info',
      scope: 'task-kernel',
      event: 'archive-kernel-commit',
      outcome: 'archived',
      provider,
      operationId: typeof input.operationId === 'string' ? input.operationId : undefined,
      count: removed.length,
      durationMs: now() - startedAt,
      packageRevision: next.packageRevision,
      terminalAt: terminalEpoch
    })
    return { outcome: 'archived', removedKeys: removed.map((task) => task.key), package: next }
  }

  function detach(input = {}) {
    if (!Number.isInteger(input.lease) || input.lease !== activeLease) return false
    activeLease = 0
    return true
  }

  function verifyingTaskCount(packageValue = currentPackage) {
    return packageValue.tasks.reduce((total, task) => total + (task.freshness === 'verifying' ? 1 : 0), 0)
  }

  function warmPendingProviders() {
    if (disposed || !enabled) return
    if (refreshProviders) {
      queueMicrotask(() => {
        if (disposed || !enabled) return
        const pending = PROVIDERS.filter((provider) => providers[provider]
          && !providerCacheStates.has(provider) && !isProviderCached(provider))
        if (!pending.length) return
        if (!currentPackage.enabled) {
          currentPackage = { ...currentPackage, enabled: true }
          lastSemantic = semanticPackage(currentPackage)
          semanticFocus = currentPackage.focusedKey
          semanticLease = activeLease
        }
        void refreshProviders(pending)
      })
    } else {
      void ensureReady().catch(() => undefined)
    }
  }

  async function ensureReady(targetKey = '', options = {}) {
    const startedAt = now()
    const action = typeof options.action === 'string' ? options.action : ''
    const exactTarget = targetKey ? taskForKey(targetKey) : null
    const exactReady = exactTarget?.freshness === 'fresh'
      && exactTarget.capabilities?.open === true
    if (targetKey && currentPackage.complete && exactReady) return currentPackage
    if (!targetKey && currentPackage.complete
      && (currentPackage.freshness === 'fresh' || options.allowVerifying === true)) return currentPackage
    if (!enabled) throw new Error('disabled')
    if (!preflight && !refreshProviders) throw new Error('preflight-unavailable')
    if (preflightInFlight) return preflightInFlight
    record({
      level: 'info',
      scope: 'task-kernel',
      event: 'ready-preflight',
      outcome: 'started',
      packageRevision: currentPackage.packageRevision,
      details: {
        action,
        exactTarget: Boolean(targetKey),
        reason: !currentPackage.complete ? 'incomplete' : targetKey ? 'exact-target-stale' : 'verifying',
        freshness: currentPackage.freshness,
        verifyingCount: verifyingTaskCount(),
        taskCount: currentPackage.tasks.length
      }
    })
    const progressTimer = setTimer(() => notify('正在读取最新任务状态…'), PREFLIGHT_PROGRESS_MS)
    let timeoutTimer = null
    const timeout = new Promise((_resolve, reject) => {
      timeoutTimer = setTimer(() => reject(new Error('preflight-timeout')), PREFLIGHT_TIMEOUT_MS)
    })
    const requestedProviders = currentPackage.complete && exactTarget
      ? [exactTarget.provider]
      : PROVIDERS.filter((provider) => providers[provider])
    const refresh = Promise.resolve().then(() => refreshProviders
      ? refreshProviders(requestedProviders)
      : preflight({ providers: { ...providers } }))
    const operation = Promise.race([refresh, timeout]).then((draft) => {
      const accepted = refreshProviders ? currentPackage : commitDraft(draft, true)
      if (!accepted?.complete) throw new Error('preflight-incomplete')
      record({
        level: 'info',
        scope: 'task-kernel',
        event: 'ready-preflight',
        outcome: 'accepted',
        durationMs: now() - startedAt,
        slowMs: PREFLIGHT_PROGRESS_MS,
        count: accepted.tasks.length,
        packageRevision: accepted.packageRevision,
        details: { action, freshness: accepted.freshness, verifyingCount: verifyingTaskCount(accepted) }
      })
      return accepted
    }).finally(() => {
      clearTimer(progressTimer)
      if (timeoutTimer) clearTimer(timeoutTimer)
      if (preflightInFlight === operation) preflightInFlight = null
    })
    preflightInFlight = operation
    return operation
  }

  function taskForKey(key) {
    return tasksByKey.get(key) || null
  }

  function continueDispatchAllowed(key) {
    return canDispatchContinue(key, taskForKey(key), currentPackage.complete)
  }

  function canDispatchContinue(key, task, complete) {
    if (disposed || !enabled || typeof key !== 'string' || !key) return false
    const root = nodeStore.get(key)
    if (!task || task.provider !== 'codex' || root?.provider !== 'codex') return false
    if (task.freshness !== 'fresh' || task.phase !== 'stopped' || task.planReady) return false
    if (task.capabilities?.continueTask !== true) return false
    return root.relationCoverage ? root.relationCoverage.complete === true : complete
  }

  function ephemeralOpenTarget(key, actionAlias = '') {
    if (typeof key !== 'string' || !key || key.length > 256) return null
    if (pauseRecoveryPending && (!unavailablePauseKeys || unavailablePauseKeys.has(key) || protectedPauseGroupKeys.has(key))) return null
    const enabledProviders = providerSet(providers)
    const namespaced = PROVIDERS.find((id) => id !== 'codex' && key.startsWith(`${id}:`)) || ''
    const inferred = namespaced
      || (/^[a-f0-9]{32}$/i.test(key) || /^ct_/i.test(actionAlias) ? 'codex' : '')
      || (enabledProviders.size === 1 ? [...enabledProviders][0] : '')
    if (!inferred || !enabledProviders.has(inferred) || archiveTombstones.has(`${inferred}:${key}`)) return null
    return {
      key,
      provider: inferred,
      actionAlias: providerTraits(inferred).keyPrefixActionAlias && !actionAlias && key.startsWith(`${inferred}:`)
        ? key.slice(`${inferred}:`.length)
        : typeof actionAlias === 'string' ? actionAlias.slice(0, 256) : '',
      revisionAt: 1,
      phase: 'unknown',
      planReady: false,
      planLifecycleRevision: 0,
      paused: false,
      canArchive: false,
      canPause: false,
      canResume: false,
      canExecutePlan: false
    }
  }

  function dispatchAttention(kind, input) {
    if (!attentionWalks[kind].length) {
      record({
        level: 'info',
        scope: 'task-kernel',
        event: 'open-attention',
        outcome: 'no-task',
        operationId: typeof input.operationId === 'string' ? input.operationId : undefined,
        source: input.source || 'attention-shortcut',
        packageRevision: currentPackage.packageRevision,
        details: {
          kind,
          complete: currentPackage.complete,
          freshness: currentPackage.freshness,
          inputCount: currentPackage.views.attentionKeys.input.length,
          completedUnreadCount: currentPackage.views.attentionKeys.completedUnread.length,
          taskCount: currentPackage.tasks.length
        }
      })
      return { outcome: 'unavailable', errorCode: 'no-task', message: '当前没有符合条件的任务' }
    }
    let unseen = attentionWalks[kind].filter(({ instance }) => !attentionSeen[kind].has(instance))
    if (!unseen.length) {
      attentionSeen[kind].clear()
      attentionRounds[kind] += 1
      unseen = resetAttentionWalk(kind)
    }
    const pending = new Set([...pendingAttention].filter((receipt) => (
      receipt.kind === kind && receipt.round === attentionRounds[kind]
    )).map((receipt) => receipt.instance))
    const selected = unseen.find(({ instance }) => !pending.has(instance)) || unseen[0]
    const task = taskForKey(selected.key)
    const attention = captureAttention(kind, task)
    if (!attention) return { outcome: 'unavailable', errorCode: 'stale-target', message: '任务已变化，请重试' }
    pendingAttention.add(attention)
    return navigation.open({
      key: task.key,
      target: actionTargetForTask(task),
      attention,
      source: input.source || 'attention-shortcut',
      operationId: input.operationId
    }).finally(() => pendingAttention.delete(attention))
  }

  async function dispatchLegacyIntent(input = {}) {
    if (disposed || !enabled) return { outcome: 'unavailable', errorCode: 'disabled', message: '任务功能未启用' }
    const dispatchStartedAt = now()
    try {
      const targetKey = ['open', 'archive', 'pause', 'resume', 'execute-plan', 'continue-task'].includes(input.action)
        && typeof input.key === 'string'
        ? input.key
        : ''
      // Navigation commands consume one already-published immutable snapshot.
      // A previous/next/open operation must never trigger a Provider refresh
      // that also changes phase, unread or topology as a side effect.
      if (['archive', 'pause', 'resume', 'execute-plan', 'continue-task', 'archive-focused'].includes(input.action)) {
        if (!(input.action === 'continue-task' && continueDispatchAllowed(targetKey))) {
          await ensureReady(targetKey, {
            action: input.action
          })
        }
      } else if (!currentPackage.complete && !currentPackage.tasks.length) {
        return { outcome: 'unavailable', errorCode: 'inventory-not-ready', message: '当前没有可用的缓存任务' }
      }
    } catch (error) {
      // This exit used to be invisible: the press was consumed, the shortcut
      // did nothing, and the diagnostics file carried no trace of why.
      const code = error instanceof Error && /^[a-z0-9-]{1,80}$/i.test(error.message) ? error.message : 'preflight-failed'
      record({
        level: 'error',
        scope: 'task-kernel',
        event: 'ready-preflight',
        outcome: 'failed',
        code,
        operationId: typeof input.operationId === 'string' ? input.operationId : undefined,
        source: typeof input.source === 'string' ? input.source : undefined,
        durationMs: now() - dispatchStartedAt,
        packageRevision: currentPackage.packageRevision,
        details: {
          action: typeof input.action === 'string' ? input.action : '',
          complete: currentPackage.complete,
          freshness: currentPackage.freshness,
          verifyingCount: verifyingTaskCount(),
          taskCount: currentPackage.tasks.length
        }
      })
      notify('任务状态预检失败，未使用不完整缓存')
      return { outcome: 'unavailable', errorCode: 'inventory-not-ready', message: '任务状态预检失败，请重试' }
    }
    if (input.action === 'cycle') return navigation.cycle(input.direction === -1 ? -1 : 1, {
      operationId: input.operationId,
      source: input.source || 'task-cycle'
    })
    if (input.action === 'open-attention') {
      return dispatchAttention(input.kind === 'completed-unread' ? 'completedUnread' : 'input', input)
    }
    // 打开：用当前 Snapshot 身份走 navigation.open，避免与 cycle 抢 Adapter。
    if (input.action === 'open') {
      const task = taskForKey(input.key)
      const cacheOnly = isShortcutSource(input.source)
      const target = task?.capabilities.open ? actionTargetForTask(task)
        : !task && !cacheOnly ? ephemeralOpenTarget(input.key) : null
      if (!target) return { outcome: 'unavailable', errorCode: 'stale-target', message: '任务身份已失效，请刷新后重试' }
      const result = await navigation.open({
        key: target.key,
        target,
        trustedResolvedTarget: !task,
        cacheOnly,
        source: input.source || 'manual-row-open',
        operationId: input.operationId
      })
      return result
    }
    if (input.action === 'archive') {
      const task = taskForKey(input.key)
      if (!task?.capabilities.archive) return { outcome: 'failed', errorCode: 'state-changed', message: '任务状态已变化，当前不能归档' }
      const result = await actions.archive({
        key: task.key,
        revisionAt: finiteInteger(input.revisionAt),
        phase: typeof input.phase === 'string' ? input.phase : task.phase,
        source: typeof input.source === 'string' ? input.source : 'archive-button',
        operationId: input.operationId,
        confirmationRecorded: input.confirmationRecorded === true,
        target: actionTargetForTask(task)
      })
      if (result?.outcome === 'archived') {
        // Every Provider crosses the same verified commit gate. This removes
        // the root, all private members and every consumer selector in one
        // snapshot revision instead of leaving a Renderer-only shadow.
        const privateTask = nodeStore.get(task.key) || task
        commitArchived({
          provider: task.provider,
          key: task.key,
          verified: true,
          membershipRevision: Math.max(finiteInteger(privateTask.membershipRevision), task.revisionAt),
          terminalEpoch: Math.max(task.terminalAt, finiteInteger(privateTask.phaseRevision), task.revisionAt),
          operationId: result.operationId || input.operationId
        })
      }
      return result
    }
    if (input.action === 'pause' || input.action === 'resume') {
      const task = taskForKey(input.key)
      const expectedRevision = finiteInteger(input.planLifecycleRevision)
      const pausing = input.action === 'pause'
      const allowed = pausing ? task?.capabilities.pause : task?.capabilities.resume
      if (!task || !allowed || expectedRevision !== task.planLifecycleRevision) {
        return { outcome: 'failed', errorCode: 'state-changed', message: 'Plan 状态已变化，请刷新后重试' }
      }
      if (!writePauseReceipt(task, pausing)) {
        return { outcome: 'failed', errorCode: 'pause-persist-failed', message: 'Plan 暂停状态保存失败' }
      }
      commitLocalTaskState(task, { hidden: false, paused: pausing }, pausing ? 'paused' : 'resumed')
      return {
        outcome: pausing ? 'paused' : 'resumed',
        provider: task.provider,
        key: task.key,
        message: pausing ? 'Plan 已暂停并移入已隐藏区' : 'Plan 已恢复显示'
      }
    }
    if (input.action === 'continue-task') {
      const task = taskForKey(input.key)
      if (!task?.capabilities.continueTask || task.phase !== 'stopped' || task.planReady
        || task.provider === 'codex' && !continueDispatchAllowed(task.key)
        || finiteInteger(input.revisionAt) !== task.revisionAt) {
        return { outcome: 'failed', errorCode: 'state-changed', message: '任务状态已变化，当前不能继续' }
      }
      return actions.continueTask({
        key: task.key, revisionAt: task.revisionAt, source: input.source || 'continue-task-button',
        operationId: input.operationId, target: actionTargetForTask(task),
        rootCoverage: nodeStore.get(task.key)?.relationCoverage?.complete === true
      })
    }
    if (input.action === 'execute-plan') {
      const task = taskForKey(input.key)
      if (!task?.capabilities.executePlan || finiteInteger(input.planLifecycleRevision) !== task.planLifecycleRevision) {
        return { outcome: 'failed', errorCode: 'state-changed', message: 'Plan 状态已变化，当前不能执行' }
      }
      return actions.executePlan({
        key: task.key,
        planLifecycleRevision: task.planLifecycleRevision,
        source: input.source || 'execute-plan-button',
        operationId: input.operationId,
        target: actionTargetForTask(task)
      })
    }
    if (input.action === 'archive-focused') {
      const accepted = actions.shortcutArchive()
      return accepted
        ? { outcome: 'dispatched', message: '任务归档意图已处理' }
        : { outcome: 'unavailable', errorCode: 'no-task', message: '当前没有可归档的任务' }
    }
    return { outcome: 'unavailable', errorCode: 'unsupported', message: '未知任务操作' }
  }

  function commandOperationId(value) {
    return typeof value === 'string' && /^[a-z0-9:_-]{6,160}$/i.test(value) ? value : ''
  }

  function commandKey(command) {
    const key = typeof command?.selector?.key === 'string' ? command.selector.key : ''
    return key || (command?.command === 'cycle' ? '@cycle' : `@${command?.command || 'unknown'}`)
  }

  function commandIntent(command) {
    const selector = command.selector && typeof command.selector === 'object' ? command.selector : {}
    const payload = command.payload && typeof command.payload === 'object' ? command.payload : {}
    if (command.command === 'cycle') return {
      action: 'cycle',
      direction: payload.direction === -1 || selector.direction === -1 ? -1 : 1,
      source: command.source,
      operationId: command.operationId
    }
    if (command.command === 'open-attention') return {
      action: 'open-attention',
      kind: selector.attention === 'completed-unread' ? 'completed-unread' : 'input',
      source: command.source,
      operationId: command.operationId
    }
    if (command.command === 'open') return {
      action: 'open',
      key: selector.key,
      source: command.source,
      operationId: command.operationId
    }
    if (command.command === 'archive') return {
      action: 'archive',
      key: selector.key,
      revisionAt: finiteInteger(payload.revisionAt),
      phase: typeof payload.phase === 'string' ? payload.phase : '',
      source: command.source,
      operationId: command.operationId,
      confirmationRecorded: payload.confirmationRecorded === true
    }
    if (command.command === 'pause' || command.command === 'resume') return {
      action: command.command,
      key: selector.key,
      planLifecycleRevision: finiteInteger(payload.planLifecycleRevision),
      source: command.source,
      operationId: command.operationId
    }
    if (command.command === 'continue-task') return {
      action: 'continue-task', key: selector.key, revisionAt: finiteInteger(payload.revisionAt),
      source: command.source, operationId: command.operationId
    }
    if (command.command === 'execute-plan') return {
      action: 'execute-plan',
      key: selector.key,
      planLifecycleRevision: finiteInteger(payload.planLifecycleRevision),
      source: command.source,
      operationId: command.operationId
    }
    return null
  }

  async function executeCommand(command) {
    const expected = command.expectedRevision && typeof command.expectedRevision === 'object'
      ? command.expectedRevision
      : {}
    const expectedSnapshot = finiteInteger(expected.snapshot)
    const expectedTopology = finiteInteger(expected.topology)
    if (expectedSnapshot > currentPackage.packageRevision || expectedTopology > currentPackage.topologyRevision) {
      return { outcome: 'failed', errorCode: 'future-revision', message: '任务快照版本无效，请刷新后重试' }
    }
    const key = typeof command.selector?.key === 'string' ? command.selector.key : ''
    if (key && expectedTopology !== currentPackage.topologyRevision && !taskForKey(key)) {
      return { outcome: 'failed', errorCode: 'stale-target', message: '任务拓扑已变化，原任务不再存在' }
    }
    if (command.command === 'focus') {
      if (key && !taskForKey(key)) return { outcome: 'failed', errorCode: 'stale-target', message: '任务身份已失效' }
      if (currentPackage.focusedKey !== key) {
        currentPackage = { ...currentPackage, focusedKey: key }
        syncConsumers(currentPackage)
      }
      return { outcome: 'focused', key }
    }
    if (command.command === 'set-visibility' || command.command === 'set-pin') {
      const task = taskForKey(key)
      if (!task) return { outcome: 'failed', errorCode: 'stale-target', message: '任务身份已失效' }
      const value = command.command === 'set-visibility'
        ? command.payload?.hidden === true
        : command.payload?.pinned === true
      const patch = command.command === 'set-visibility'
        ? { hidden: value }
        : { localPin: value, kind: value ? 'local-pin' : providerTraits(task.provider).taskKind }
      commitLocalTaskState(task, patch, command.command)
      if (command.command === 'set-pin') {
        // A pin that "flashes and reverts" needs this acceptance mark to be
        // separable from a later evidence rebuild overwriting the value.
        record({
          level: 'info',
          scope: 'task-kernel',
          event: 'set-pin',
          outcome: value ? 'pinned' : 'unpinned',
          taskRef: key,
          source: command.source,
          packageRevision: currentPackage.packageRevision
        })
      }
      return { outcome: 'updated', key }
    }
    /**
     * Provider pin write. Codex / CodexHost still write and verify; Claude App
     * and Cursor do not grant `pin`. The native Codex observer commits the
     * read-back directly; remaining sources keep their existing adapter path.
     */
    if (command.command === 'set-provider-pin') {
      const task = taskForKey(key)
      if (!task) return { outcome: 'failed', errorCode: 'stale-target', message: '任务身份已失效' }
      if (command.codexPinMember && codexPinMembers.get(key) !== command.codexPinMember) {
        return { outcome: 'failed', errorCode: 'stale-target', message: '任务成员已变化，请刷新后重试' }
      }
      if (!task.capabilities.pin) return { outcome: 'failed', errorCode: 'unsupported', message: '该任务的来源不支持同步置顶' }
      const pinned = command.payload?.pinned === true
      if (task.providerPin === pinned && task.providerPinFreshness !== 'verifying') return { outcome: 'unchanged', key, providerPin: pinned }
      const codexNativePin = nodeStore.get(key)?.codexNativePin === true
      const result = await actions.setPin({
        key: task.key,
        pinned,
        source: command.source,
        operationId: command.operationId,
        target: actionTargetForTask(task)
      })
      const verifiedPin = typeof result?.providerPin === 'boolean' ? result.providerPin : pinned
      if (result?.outcome === 'completed' && !codexNativePin) {
        commitLocalTaskState(task, { providerPin: verifiedPin }, 'set-provider-pin')
      }
      record({
        level: result?.outcome === 'completed' ? 'info' : 'warn',
        scope: 'task-kernel',
        event: 'set-provider-pin',
        outcome: result?.outcome === 'completed' ? (verifiedPin ? 'pinned' : 'unpinned') : result?.outcome || 'failed',
        taskRef: key,
        source: command.source,
        ...(result?.errorCode ? { code: result.errorCode } : {}),
        packageRevision: currentPackage.packageRevision
      })
      return result?.outcome === 'completed'
        ? { outcome: 'updated', key, providerPin: verifiedPin, ...(result.method ? { method: result.method } : {}) }
        : { outcome: result?.outcome || 'failed', key, ...(result?.errorCode ? { errorCode: result.errorCode } : {}), ...(result?.message ? { message: result.message } : {}) }
    }
    /**
     * The hand-set phase is a local preference that also participates in
     * derivation, so it persists first and only then patches the live task: a
     * rejected write must not leave a stand-in the next restart cannot restore.
     */
    if (command.command === 'set-manual-phase') {
      const task = taskForKey(key)
      if (!task) return { outcome: 'failed', errorCode: 'stale-target', message: '任务身份已失效' }
      if (!applyPreference) return { outcome: 'failed', errorCode: 'preference-unavailable', message: '本地偏好能力不可用' }
      // Only an `unknown` row has a gap to fill; anything else already has real
      // evidence, and letting the user overwrite that would forge a status.
      if (task.phase !== 'unknown') {
        return { outcome: 'failed', errorCode: 'phase-known', message: '该任务已有真实状态，无需手动指定' }
      }
      const manualPhase = isManualTaskPhase(command.payload?.phase) ? command.payload.phase : ''
      try {
        const accepted = await applyPreference({
          command: command.command,
          key,
          payload: { phase: manualPhase },
          operationId: command.operationId
        })
        if (accepted === false) return { outcome: 'failed', errorCode: 'preference-rejected', message: '本地偏好未保存' }
        commitLocalTaskState(task, {
          manualPhase,
          manualPhaseSetAt: manualPhase ? now() : 0
        }, command.command)
        return { outcome: 'updated', key }
      } catch {
        return { outcome: 'failed', errorCode: 'preference-failed', message: '本地偏好保存失败' }
      }
    }
    if (command.command === 'set-alias' || command.command === 'set-collapse') {
      const task = taskForKey(key)
      if (!task) return { outcome: 'failed', errorCode: 'stale-target', message: '任务身份已失效' }
      if (!applyPreference) return { outcome: 'failed', errorCode: 'preference-unavailable', message: '本地偏好能力不可用' }
      try {
        const accepted = await applyPreference({
          command: command.command,
          key,
          payload: command.payload || {},
          operationId: command.operationId
        })
        if (accepted === false) return { outcome: 'failed', errorCode: 'preference-rejected', message: '本地偏好未保存' }
        if (command.command === 'set-alias') {
          const privateTask = nodeStore.get(key)
          if (privateTask) {
            const alias = typeof command.payload?.alias === 'string' ? command.payload.alias.trim().slice(0, 120) : ''
            const originalTitle = privateTask.originalTitle
              || (privateTask.alias ? '' : privateTask.displayName)
              || task.originalTitle
              || task.displayName
              || ''
            nodeStore.set(key, finalizeCanonicalTask({
              ...privateTask,
              alias,
              originalTitle,
              displayName: alias || originalTitle
            }))
            publishPrivateTopology('set-alias')
          }
        }
        return { outcome: 'updated', key }
      } catch {
        return { outcome: 'failed', errorCode: 'preference-failed', message: '本地偏好保存失败' }
      }
    }
    if (command.command === 'archive' && command.payload?.focused === true) {
      return dispatchLegacyIntent({
        action: 'archive-focused',
        source: command.source,
        operationId: command.operationId
      })
    }
    const intent = commandIntent(command)
    return intent
      ? dispatchLegacyIntent(intent)
      : { outcome: 'unavailable', errorCode: 'unsupported', message: '未知任务命令' }
  }

  /** 点开一条任务的命令闸门：revision 必须匹配，同 key 串行，operationId 去重。 */
  function dispatchCommand(input = {}) {
    if (!input || input.revision !== COMPANION_TASK_COMMAND_REVISION) {
      return Promise.resolve({ outcome: 'unavailable', errorCode: 'reload-required', message: '任务命令版本不兼容，需要重新接入或重载' })
    }
    const operationId = commandOperationId(input.operationId)
    if (!operationId) return Promise.resolve({ outcome: 'failed', errorCode: 'invalid-operation-id', message: '任务操作身份无效' })
    const existing = commandInFlight.get(operationId) || commandResults.get(operationId)
    if (existing) return existing
    const command = {
      revision: COMPANION_TASK_COMMAND_REVISION,
      operationId,
      command: typeof input.command === 'string' ? input.command : '',
      selector: input.selector && typeof input.selector === 'object' ? { ...input.selector } : {},
      source: typeof input.source === 'string' ? input.source.slice(0, 80) : 'unknown',
      expectedRevision: input.expectedRevision && typeof input.expectedRevision === 'object'
        ? { ...input.expectedRevision }
        : { snapshot: currentPackage.packageRevision, topology: currentPackage.topologyRevision },
      payload: input.payload && typeof input.payload === 'object' ? { ...input.payload } : {}
    }
    const key = commandKey(command)
    if (command.command === 'set-provider-pin') command.codexPinMember = codexPinMembers.get(key)
    // Navigation owns cycle selection/coalescing as well as the single open
    // lane. Queuing cycle commands here until each open finishes would turn
    // a burst into one native open per press before Navigation can merge it.
    const serialize = command.command !== 'cycle' && command.command !== 'open-attention'
      && !(command.command === 'open' && isShortcutSource(command.source))
    const previous = (serialize && commandQueues.get(key)) || Promise.resolve()
    let resolveOperation
    const reservation = new Promise(resolve => { resolveOperation = resolve })
    commandInFlight.set(operationId, reservation)
    const operation = serialize ? previous.catch(() => undefined).then(() => executeCommand(command)) : executeCommand(command)
    resolveOperation(operation)
    if (serialize) commandQueues.set(key, operation)
    const settle = () => {
      if (commandQueues.get(key) === operation) commandQueues.delete(key)
      if (commandInFlight.get(operationId) !== reservation) return
      commandInFlight.delete(operationId)
      commandResults.set(operationId, operation)
      if (commandResults.size > 500) commandResults.delete(commandResults.keys().next().value)
    }
    void operation.then(settle, settle)
    return reservation
  }

  function dispatch(input = {}) {
    const action = typeof input.action === 'string' ? input.action : ''
    const command = action === 'archive-focused' ? 'archive' : action
    const selector = action === 'cycle'
      ? { direction: input.direction === -1 ? -1 : 1 }
      : action === 'open-attention'
        ? { attention: input.kind === 'completed-unread' ? 'completed-unread' : 'input' }
        : { key: typeof input.key === 'string' ? input.key : '' }
    return dispatchCommand({
      revision: COMPANION_TASK_COMMAND_REVISION,
      operationId: commandOperationId(input.operationId) || `legacy_${now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`,
      command,
      selector,
      source: input.source || 'legacy-bridge',
      expectedRevision: { snapshot: currentPackage.packageRevision, topology: currentPackage.topologyRevision },
      payload: { ...input, ...(action === 'archive-focused' ? { focused: true } : {}) }
    })
  }

  function handleEnter(action) {
    const code = action && typeof action.code === 'string' ? action.code : ''
    if (!enabled || ![
      'eypc-codex-task-previous',
      'eypc-codex-task-next',
      'eypc-codex-input',
      'eypc-codex-completed-unread',
      'eypc-companion-archive'
    ].includes(code)) return false
    const intent = code === 'eypc-codex-task-previous'
      ? { action: 'cycle', direction: -1, source: 'global-shortcut' }
      : code === 'eypc-codex-task-next'
        ? { action: 'cycle', direction: 1, source: 'global-shortcut' }
        : code === 'eypc-codex-completed-unread'
          ? { action: 'open-attention', kind: 'completed-unread', source: 'global-shortcut' }
          : code === 'eypc-companion-archive'
            ? { action: 'archive-focused', source: 'archive-shortcut' }
            : { action: 'open-attention', kind: 'input', source: 'global-shortcut' }
    intent.operationId = `shortcut_${now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`
    // The feature code is the only way a log reader can tell which silent
    // uTools entry was pressed; it is a fixed plugin identifier, never content.
    record({
      level: 'info',
      scope: 'task-kernel',
      event: 'shortcut-enter',
      outcome: intent.action,
      operationId: intent.operationId,
      source: intent.source,
      packageRevision: currentPackage.packageRevision,
      details: {
        featureCode: code,
        complete: currentPackage.complete,
        freshness: currentPackage.freshness,
        cycleCount: currentPackage.views.cycleKeys.length,
        inputCount: currentPackage.views.attentionKeys.input.length,
        completedUnreadCount: currentPackage.views.attentionKeys.completedUnread.length
      }
    })
    const reportFailure = (errorCode) => record({
      level: errorCode === 'no-task' ? 'info' : 'error',
      scope: 'task-kernel',
      event: 'shortcut-enter',
      outcome: 'failed',
      operationId: intent.operationId,
      code: errorCode,
      source: intent.source,
      packageRevision: currentPackage.packageRevision,
      details: { featureCode: code, action: intent.action }
    })
    void dispatch(intent).then((result) => {
      if (result?.outcome === 'opened' || result?.outcome === 'dispatched' || result?.errorCode === 'superseded') return
      reportFailure(typeof result?.errorCode === 'string' && result.errorCode ? result.errorCode : 'failed')
      if (result?.errorCode === 'inventory-not-ready' && intent.action !== 'archive-focused') return
      notify(result?.message || '任务切换失败，请重试')
    }).catch(() => {
      reportFailure('exception')
      notify('任务切换失败，请重试')
    })
    return true
  }

  function subscribe(afterRevision, listener) {
    if (typeof listener !== 'function') return () => {}
    let cursor = finiteInteger(afterRevision)
    const wrapped = (value) => {
      if (value.packageRevision <= cursor) return
      cursor = value.packageRevision
      listener(value)
    }
    packageListeners.add(wrapped)
    wrapped(currentPackage)
    return () => packageListeners.delete(wrapped)
  }

  function visiblePackageFacts(packageValue) {
    const codex = packageValue.providerHealth?.codex
    return {
      revision: finiteInteger(packageValue.packageRevision),
      expected: finiteInteger(packageValue.views?.counts?.active),
      expectedCounts: Object.fromEntries(mainBadgeKeys.map((key) => [key, finiteInteger(packageValue.views?.counts?.[key])])),
      complete: packageValue.complete === true,
      freshness: packageValue.freshness,
      codex: codex?.status || 'unavailable'
    }
  }

  function retainVisiblePackage(packageValue) {
    const facts = visiblePackageFacts(packageValue)
    if (!facts.revision) return
    const index = visiblePackageHistory.findIndex((item) => item.revision === facts.revision)
    if (index >= 0) visiblePackageHistory.splice(index, 1)
    visiblePackageHistory.push(facts)
    while (visiblePackageHistory.length > 2) visiblePackageHistory.shift()
  }

  function acknowledgeMainVisible(input) {
    const revision = finiteInteger(input.revision)
    const presentation = visiblePresentations.has(input.presentation) ? input.presentation : ''
    const target = visiblePackageHistory.find((item) => item.revision === revision)
    if (!presentation || !target) return false
    const expected = target.expected
    const counts = Object.fromEntries(mainBadgeKeys.flatMap((key) => {
      const count = input.counts?.[key]
      return Number.isSafeInteger(count) && count >= 0 ? [[key, count]] : []
    }))
    const value = counts.active ?? input.activeCount
    const numeric = Number.isSafeInteger(value) && value >= 0
    const measured = Object.keys(counts).length > 0
    const mismatch = input.countStatus === 'mismatch' || numeric && value !== expected
      || mainBadgeKeys.some((key) => Object.hasOwn(counts, key) && counts[key] !== target.expectedCounts[key])
    const countStatus = presentation === 'visible' ? mismatch ? 'mismatch' : measured || numeric ? '' : 'unconfirmed' : ''
    record({
      level: 'info', scope: 'task-kernel', event: 'main-task-presented',
      outcome: countStatus || presentation,
      packageRevision: revision,
      ...(numeric ? { count: value } : {}),
      details: {
        consumer: 'main-visible', presentation, revision, expected,
        ...(Number.isSafeInteger(input.sampledAt) ? { sampledAt: input.sampledAt } : {}),
        ...(countStatus ? { countStatus } : {}),
        ...(numeric ? { activeCount: value } : {}),
        ...(measured ? { counts, expectedCounts: target.expectedCounts } : {}),
        complete: target.complete, freshness: target.freshness, codex: target.codex
      }
    })
    return true
  }

  function acknowledge(input = {}) {
    if (input?.consumer === 'main-visible') return acknowledgeMainVisible(input)
    const consumer = typeof input.consumer === 'string' && /^[a-z0-9:_-]{2,80}$/i.test(input.consumer)
      ? input.consumer
      : ''
    const revision = finiteInteger(input.revision)
    if (!consumer || !revision || revision > currentPackage.packageRevision) return false
    const previous = finiteInteger(consumerAcknowledgements.get(consumer))
    if (revision < previous) return false
    consumerAcknowledgements.set(consumer, revision)
    if ((consumer === 'main-received' || consumer === 'main-render') && revision > previous) {
      record({
        level: 'debug', scope: 'task-kernel', event: 'main-task-package-ack',
        outcome: consumer === 'main-received' ? 'received' : 'applied', packageRevision: revision,
        ...(Number.isSafeInteger(input.sampledAt) ? { details: { sampledAt: input.sampledAt } } : {})
      })
    }
    return true
  }

  function onPackage(listener) {
    if (typeof listener !== 'function') return () => {}
    packageListeners.add(listener)
    listener(currentPackage)
    return () => packageListeners.delete(listener)
  }

  function takeResults(input = {}) {
    if (!Number.isInteger(input.lease) || input.lease !== activeLease) return []
    return navigation.takeResults({ lease: navigationLease })
  }

  function diagnostics() {
    return {
      revision: COMPANION_TASK_KERNEL_REVISION,
      packageRevision: COMPANION_TASK_PACKAGE_REVISION,
      enabled,
      ready: currentPackage.complete,
      packageGeneration: currentPackage.packageRevision,
      taskCount: currentPackage.tasks.length,
      cycleCount: currentPackage.views.cycleKeys.length,
      topologyRevision: currentPackage.topologyRevision,
      providerHealth: currentPackage.providerHealth,
      providerCache: Object.fromEntries(PROVIDERS.map((provider) => [provider, !enabled || !providers[provider]
        ? 'disabled'
        : providerCacheStates.get(provider) || 'warming'])),
      consumerAcknowledgements: Object.fromEntries(consumerAcknowledgements),
      preflightInFlight: Boolean(preflightInFlight),
      openInteractionCount: interactionStore.size,
      interactionTombstoneCount: interactionTombstones.size,
      nextVisibilityTransitionAt,
      freshness: currentPackage.freshness,
      navigation: navigation.diagnostics(),
      actions: actions.diagnostics()
    }
  }

  function close() {
    if (disposed) return
    disposed = true
    shortcutReads.clear()
    shortcutReadInputs.clear()
    diagnosticProjection = null
    clearVisibilityTimer()
    packageListeners.clear()
    codexRolloutWithdrawals.clear()
    diagnosticActivitySignatures.clear()
    commandInFlight.clear()
    commandResults.clear()
    commandQueues.clear()
    visiblePackageHistory.splice(0)
    consumerAcknowledgements.clear()
    try { persistInteractionTombstones([...interactionTombstones.values()].slice(-2_000), { flush: true }) } catch {}
    actions.close()
    navigation.dispose()
  }

  return {
    revision: COMPANION_TASK_KERNEL_REVISION,
    packageRevision: COMPANION_TASK_PACKAGE_REVISION,
    registryRevision: providerRegistry.revision,
    topologyRevision: COMPANION_TASK_TOPOLOGY_REVISION,
    commandRevision: COMPANION_TASK_COMMAND_REVISION,
    subscribeRevision: COMPANION_TASK_SUBSCRIBE_REVISION,
    ackRevision: COMPANION_TASK_ACK_REVISION,
    attach,
    configure: configureConsumer,
    /** Renderer-owned local visibility/pin; neither reaches the Provider. */
    setVisibility,
    setLocalPin,
    syncPackage,
    /** Host-only provider evidence path; never exposed as a Renderer authority. */
    publishEvidence,
    withdrawCodexRolloutActivity,
    commitCodexPinEvidence,
    getCodexPinCoverage: () => new Map(codexPinMembers),
    isCurrentCodexPinMember: (key, member) => Boolean(member && codexPinMembers.get(key) === member),
    warmPendingProviders,
    invalidateProvider,
    providerEpoch: (provider) => disposed ? undefined : providerEpochs[provider],
    isProviderCached,
    getActivityCheckpoint,
    getCodexDiagnosticMembers,
    getActiveBadgeKeys: packageValue => activeBadgeKeys(packageValue.tasks),
    continueDispatchAllowed,
    /** Only a verified Provider archive transaction may call this commit gate. */
    commitArchived,
    detach,
    dispatchCommand,
    dispatch,
    handleEnter,
    getLatest: () => currentPackage,
    subscribe,
    acknowledge,
    /** @deprecated V3 compatibility aliases. */
    getPackage: () => currentPackage,
    onPackage,
    onResult: navigation.onResult,
    takeResults,
    diagnostics,
    close
  }
}

module.exports = {
  COMPANION_V7_REVISIONS,
  COMPANION_EVIDENCE_CHANNELS_V7,
  COMPANION_TASK_KERNEL_REVISION,
  TASK_PHASES,
  isKnownTaskPhase,
  isManualTaskPhase,
  isSettledTaskPhase,
  COMPANION_TASK_PACKAGE_REVISION,
  COMPANION_TASK_COMMAND_REVISION,
  COMPANION_TASK_SUBSCRIBE_REVISION,
  COMPANION_TASK_ACK_REVISION,
  PREFLIGHT_PROGRESS_MS,
  PREFLIGHT_TIMEOUT_MS,
  PROVIDERS,
  TASK_KINDS: [...TASK_KINDS],
  PROVIDER_TRAITS,
  createCompanionHostRegistry,
  createCompanionTaskKernel
}
