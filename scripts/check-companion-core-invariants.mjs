import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

// shared-raw-207.md:11,20 keeps approval > input > running for other Providers;
// its Codex-only scoped replacement preserves the main's current input.
// Keep this oracle independent of the Kernel's editable Provider traits.
const MAIN_INPUT_WITH_SIDE_APPROVAL = Object.freeze({
  codex: 'waiting-input',
  claude: 'waiting-approval',
  cursor: 'waiting-approval',
  orca: 'waiting-approval'
})

// Requirement-owned checks, independent of editable Vitest expectations.
export function checkCompanionCoreInvariants(assetRoot) {
  const require = createRequire(resolve(assetRoot, 'index.js'))
  const { createCompanionTaskKernel } = require('./companion/task-kernel.cjs')
  const { createEvidenceNodeV7, createEvidenceBatchV7 } = require('./companion/evidence-adapter-v7.cjs')
  const manifest = require('./companion/provider-manifest.json')
  const lanes = ['membership', 'activity', 'interaction', 'unread', 'planArtifact', 'metadata', 'topology']
  let checked = 0
  function scenario(provider, description, main, side, expected, unread = false) {
    const name = `${provider}: ${description}`
    const providers = Object.fromEntries(manifest.order.map(id => [id, id === provider]))
    const mainKey = `${provider}:invariant-main`
    const sideKey = `${provider}:invariant-side`
    const taskKind = manifest.providers[provider].taskKind
    const kernel = createCompanionTaskKernel({ now: () => 1000, coalesceMs: 0,
      setTimeout: () => 0, clearTimeout: () => {}, initialConfiguration: { enabled: true, providers } })
    const lease = kernel.attach({ enabled: true, providers }).lease
    const family = `${provider}:invariant`
    const definitions = [{ key: mainKey, role: 'root', phase: main },
      ...(side ? [{ key: sideKey, role: 'child', phase: side }] : [])]
    const nodes = definitions.map(({ key, role, phase }) => createEvidenceNodeV7({
      key, role, provider, family, standaloneEligible: role === 'root',
      observedAt: 100, causalKey: `${provider}:invariant:${key}:100`, capabilities: role === 'root' ? ['open', 'archive'] : [],
      metadata: { kind: role === 'root' ? taskKind : 'topology-child', revisionAt: 100,
        membershipRevision: 100, visibilityRevision: 100, metadataRevision: 100,
        lastQuestionAt: 100, createdAt: 50,
        actionAlias: role !== 'root' ? '' : provider === 'codex' ? 'ct_invariant_main_1234567890' : 'invariant-main' },
      observation: { kind: phase === 'running' ? 'turn-running' : phase === 'stopped' ? 'turn-interrupted' : 'turn-completed',
        authority: 'live-turn', exact: true, sequence: 100, turnStartedAt: 100,
        terminalAt: phase === 'running' ? 0 : 100, statusEnteredAt: 100,
        unreadKnown: true, unread, unreadSequence: 100 }
    }))
    const interactions = definitions.filter(x => x.phase.startsWith('waiting-')).map(({ key, role, phase }) => ({
      revision: 'companion-interaction-evidence-v1', provider, taskKey: key,
      branchRef: role === 'root' ? 'root' : 'child', interactionRef: role === 'root' ? 'a'.repeat(32) : 'b'.repeat(32),
      kind: phase === 'waiting-approval' ? 'approval' : 'user-input', state: 'opened',
      sequence: 100, turnEpoch: 100, requestSetRevision: 100, authority: 'provider-live', exact: true
    }))
    const batch = createEvidenceBatchV7({ provider, nodes, interactions,
      laneGenerations: Object.fromEntries(lanes.map(lane => [lane, 1])),
      relations: side ? [{ childKey: sideKey, parentKey: mainKey, provider, family,
        relation: 'side-thread', authority: 'invariant-exact', exact: true, generation: 1 }] : [], health: 'ready' })
    try {
      const snapshot = kernel.syncPackage({ lease, draft: {
        schema: 'companion-task-evidence-draft-v7', producer: 'host-evidence', sourceTaskStateRevision: 'task-state-v12',
        draftRevision: 1, acceptedAt: 1000, enabled: true, complete: true, providers, tasks: [],
        sourceGenerations: Object.fromEntries(manifest.order.map(id => [id, id === provider ? 1 : 0])),
        evidenceBatches: { [provider]: batch }
      } })
      assert.equal(snapshot.tasks.length, 1, `${name}: root-only publication`)
      assert.equal(snapshot.tasks[0].key, mainKey, `${name}: root identity`)
      assert.equal(snapshot.tasks[0].provider, provider, `${name}: provider identity`)
      assert.equal(snapshot.tasks[0].kind, taskKind, `${name}: task kind`)
      assert.equal(snapshot.tasks[0].phase, expected, `${name}: phase`)
      assert.equal(snapshot.views.counts.active, expected === 'running' ? 1 : 0, `${name}: active badge`)
      assert.equal(snapshot.views.counts.input, expected.startsWith('waiting-') ? 1 : 0, `${name}: input badge`)
      assert.equal(snapshot.views.counts.unread, expected === 'completed' && unread ? 1 : 0, `${name}: unread badge`)
      assert(!snapshot.views.cycleKeys.includes(sideKey), `${name}: root-only cycle`)
      if ([main, side].some(phase => phase === 'running' || phase?.startsWith('waiting-'))) {
        assert.equal(kernel.commitArchived({ provider, key: mainKey, verified: true, membershipRevision: 2 }).errorCode,
          'active-members', `${name}: archive guard`)
      }
      checked += 1
    } finally { kernel.close() }
  }
  for (const provider of manifest.order) {
    assert(Object.hasOwn(MAIN_INPUT_WITH_SIDE_APPROVAL, provider), `${provider}: missing requirement-owned input priority`)
    scenario(provider, 'main input survives working side', 'waiting-input', 'running', 'waiting-input')
    scenario(provider, 'main input with side approval follows provider contract', 'waiting-input', 'waiting-approval', MAIN_INPUT_WITH_SIDE_APPROVAL[provider])
    scenario(provider, 'main approval survives working side', 'waiting-approval', 'running', 'waiting-approval')
    scenario(provider, 'working side survives stopped main', 'stopped', 'running', 'running')
    scenario(provider, 'working side survives completed main', 'completed', 'running', 'running')
    scenario(provider, 'main activity survives historical stopped side', 'running', 'stopped', 'running')
    scenario(provider, 'main activity survives historical completed side', 'running', 'completed', 'running')
    scenario(provider, 'side input remains actionable over unread', 'completed', 'waiting-input', 'waiting-input', true)
    scenario(provider, 'memberless main remains running', 'running', null, 'running')
    scenario(provider, 'completed unread remains unread', 'completed', null, 'completed', true)
  }
  const rosterProviders = manifest.order
  const enabledProviders = Object.fromEntries(rosterProviders.map(id => [id, true]))
  const rosterKernel = createCompanionTaskKernel({ now: () => 5000, coalesceMs: 0,
    setTimeout: () => 0, clearTimeout: () => {}, initialConfiguration: { enabled: true, providers: enabledProviders } })
  try {
    const laneGenerations = (generation) => Object.fromEntries(lanes.map(lane => [lane, generation]))
    const rosterNode = (provider, key, role, phase, family, generation, unread = false) => {
      const taskKind = manifest.providers[provider].taskKind
      const kind = phase === 'running' ? 'turn-running' : phase === 'stopped' ? 'turn-interrupted' : 'turn-completed'
      return createEvidenceNodeV7({
        key, role, provider, family, standaloneEligible: role === 'root',
        observedAt: generation, causalKey: `${provider}:${key}:${generation}`,
        capabilities: role === 'root' ? ['open', 'archive'] : [],
        metadata: {
          kind: role === 'root' ? taskKind : 'topology-child', revisionAt: generation,
          membershipRevision: generation, visibilityRevision: generation, metadataRevision: generation,
          lastQuestionAt: generation, createdAt: 50,
          actionAlias: role !== 'root' ? '' : provider === 'codex' ? `ct_${key.replace(/[^a-z0-9]/g, '')}_1234567890` : key
        },
        observation: {
          kind, authority: 'live-turn', exact: true, sequence: generation, turnStartedAt: generation,
          terminalAt: phase === 'running' ? 0 : generation, statusEnteredAt: generation,
          unreadKnown: true, unread, unreadSequence: generation
        }
      })
    }
    const providerBatch = (provider, nodes, relations, generation, health, coverage) => createEvidenceBatchV7({
      provider, nodes, interactions: [], relations,
      laneGenerations: laneGenerations(generation),
      snapshotLanes: coverage === 'snapshot' || coverage === 'partial' ? lanes : [],
      completeLanes: coverage === 'snapshot' ? lanes : [],
      relationsComplete: coverage === 'snapshot',
      health
    })
    const publishProvider = (provider, nodes, relations, generation, health, coverage) => {
      const evidenceBatches = Object.fromEntries(rosterProviders.map(id => [id, id === provider
        ? providerBatch(id, nodes, relations, generation, health, coverage)
        : providerBatch(id, [], [], 0, 'unavailable', 'delta')]))
      return rosterKernel.publishEvidence({
        schema: 'companion-task-evidence-draft-v7', producer: 'host-preflight', sourceTaskStateRevision: 'task-state-v12',
        draftRevision: generation, acceptedAt: 5000 + generation, enabled: true, complete: false,
        providers: enabledProviders, tasks: [],
        sourceGenerations: Object.fromEntries(rosterProviders.map(id => [id, id === provider ? generation : 0])),
        sourceLaneGenerations: Object.fromEntries(rosterProviders.map(id => [id, laneGenerations(id === provider ? generation : 0)])),
        evidenceBatches,
        providerHealth: Object.fromEntries(rosterProviders.map(id => [id, {
          status: id === provider ? health : 'disabled',
          generation: id === provider ? generation : 0,
          errorCode: id === provider && health === 'unavailable' ? 'timeout' : ''
        }]))
      }, { provider, epoch: rosterKernel.providerEpoch(provider) })
    }
    const sortedFacts = (snapshot) => snapshot.tasks.map(task => ({
      key: task.key, provider: task.provider, phase: task.phase,
      members: task.topology.memberCount, live: task.topology.liveCount, unread: task.unread === true
    })).sort((left, right) => left.key.localeCompare(right.key))
    const sameKeys = (actual, expectedKeys, label) => assert.deepEqual([...actual].sort(), [...expectedKeys].sort(), label)
    const expected = []
    const childKeys = []
    let generation = 1
    for (const provider of rosterProviders) {
      const childRoot = `${provider}:child-root`
      const child = `${provider}:child`
      const idle = `${provider}:idle-root`
      const self = `${provider}:self-root`
      const childFamily = `${provider}:child-family`
      const nodes = [
        rosterNode(provider, childRoot, 'root', 'stopped', childFamily, generation),
        rosterNode(provider, child, 'child', 'running', childFamily, generation),
        rosterNode(provider, idle, 'root', 'completed', `${provider}:idle-family`, generation, true),
        rosterNode(provider, self, 'root', 'running', `${provider}:self-family`, generation)
      ]
      const relations = [{
        childKey: child, parentKey: childRoot, provider, family: childFamily,
        relation: 'side-thread', authority: 'invariant-exact', exact: true, generation
      }]
      const snapshot = publishProvider(provider, nodes, relations, generation, 'ready', 'snapshot')
      assert.ok(snapshot, `${provider}: mixed roster publish`)
      childKeys.push(child)
      expected.push(
        { key: childRoot, provider, phase: 'running', members: 2, live: 1, unread: false },
        { key: idle, provider, phase: 'completed', members: 1, live: 0, unread: true },
        { key: self, provider, phase: 'running', members: 1, live: 1, unread: false }
      )
      generation += 1
    }
    const mixed = rosterKernel.getLatest()
    const runningKeys = expected.filter(item => item.phase === 'running').map(item => item.key)
    assert.deepEqual(sortedFacts(mixed), expected.sort((left, right) => left.key.localeCompare(right.key)), 'mixed roster attribution')
    assert.equal(mixed.tasks.length, 12, 'mixed roster root count')
    assert.equal(mixed.views.counts.active, runningKeys.length, 'child-only active root count')
    assert.equal(mixed.views.counts.unread, 4, 'mixed unread root count')
    sameKeys(mixed.views.groups.active, runningKeys, 'mixed active rows')
    sameKeys(mixed.views.cycleKeys, runningKeys, 'mixed shortcut candidates')
    for (const key of childKeys) {
      assert.equal(mixed.tasks.some(task => task.key === key), false, `${key}: child stays off the root list`)
      assert.equal(mixed.views.cycleKeys.includes(key), false, `${key}: child stays off shortcuts`)
    }
    assert.equal(mixed.complete, true, 'mixed roster complete')
    checked += 1

    const beforeOutage = sortedFacts(mixed)
    const outage = publishProvider('claude', [], [], generation, 'unavailable', 'snapshot')
    generation += 1
    assert.ok(outage, 'claude unavailable publish')
    assert.deepEqual(sortedFacts(outage), beforeOutage, 'unavailable source retains verified roots')
    assert.equal(outage.providerHealth.claude.status, 'degraded', 'unavailable source coverage')
    assert.equal(outage.providerHealth.claude.errorCode, 'timeout', 'unavailable source error')
    for (const provider of rosterProviders) {
      if (provider === 'claude') continue
      assert.equal(outage.providerHealth[provider].status, 'ready', `${provider}: isolated from claude outage`)
    }
    assert.deepEqual(outage.views.counts, mixed.views.counts, 'unavailable source leaves shared counts')
    const failedPayload = publishProvider('claude', [
      rosterNode('claude', 'claude:self-root', 'root', 'completed', 'claude:self-family', generation)
    ], [], generation, 'unavailable', 'snapshot')
    generation += 1
    assert.deepEqual(sortedFacts(failedPayload), beforeOutage, 'failed source payload cannot settle an admitted root')
    assert.deepEqual(failedPayload.sourceLaneGenerations.claude, mixed.sourceLaneGenerations.claude,
      'a failed source payload cannot advance evidence watermarks')
    checked += 1

    const claudeRoot = 'claude:child-root'
    const claudeFamily = 'claude:child-family'
    const recovered = publishProvider('claude', [
      rosterNode('claude', claudeRoot, 'root', 'stopped', claudeFamily, generation),
      rosterNode('claude', 'claude:child', 'child', 'stopped', claudeFamily, generation),
      rosterNode('claude', 'claude:idle-root', 'root', 'completed', 'claude:idle-family', generation, true),
      rosterNode('claude', 'claude:self-root', 'root', 'running', 'claude:self-family', generation)
    ], [{
      childKey: 'claude:child', parentKey: claudeRoot, provider: 'claude', family: claudeFamily,
      relation: 'side-thread', authority: 'invariant-exact', exact: true, generation
    }], generation, 'ready', 'snapshot')
    generation += 1
    assert.ok(recovered, 'claude recovery publish')
    const recoveredFacts = sortedFacts(recovered)
    assert.deepEqual(recoveredFacts.find(item => item.key === claudeRoot),
      { key: claudeRoot, provider: 'claude', phase: 'stopped', members: 2, live: 0, unread: false },
      'recovered child-only root')
    for (const item of beforeOutage) {
      if (item.key === claudeRoot) continue
      assert.deepEqual(recoveredFacts.find(next => next.key === item.key), item, `${item.key}: unchanged by claude recovery`)
    }
    assert.equal(recovered.providerHealth.claude.status, 'ready', 'recovered source health')
    for (const provider of rosterProviders) {
      if (provider === 'claude') continue
      assert.equal(recovered.providerHealth[provider].status, 'ready', `${provider}: isolated from claude recovery`)
    }
    assert.equal(recovered.views.counts.active, runningKeys.length - 1, 'recovered active root count')
    checked += 1

    const beforeGap = sortedFacts(recovered)
    const gap = publishProvider('cursor', [
      rosterNode('cursor', 'cursor:self-root', 'root', 'running', 'cursor:self-family', generation)
    ], [], generation, 'ready', 'partial')
    assert.ok(gap, 'cursor incomplete publish')
    assert.deepEqual(sortedFacts(gap), beforeGap, 'incomplete roster retains verified members')
    assert.equal(gap.providerHealth.cursor.status, 'degraded', 'incomplete source coverage')
    assert.equal(gap.complete, true, 'verified package remains available')
    for (const provider of rosterProviders) {
      if (provider === 'cursor') continue
      assert.equal(gap.providerHealth[provider].status, 'ready', `${provider}: isolated from cursor gap`)
    }
    checked += 1
  } finally { rosterKernel.close() }

  return checked
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const checked = checkCompanionCoreInvariants(resolve(import.meta.dirname, '../preload'))
  console.log(`Companion core preservation passed: ${checked} scenarios`)
}
