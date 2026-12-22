'use strict'

const { isSubAgentThreadSource, codexCoverageParent } = require('./subagent-discovery.cjs')

/**
 * Reconstructs the fork/parent topology of a Codex thread inventory from a
 * flat row list: which threads are direct forks of another (or subagent runs
 * whose `parentThreadId` names their root thread), which chain up to a root,
 * and which are isolated because the claimed parent is missing,
 * self-referential, in a different session, or forms a cycle.
 *
 * Pure graph reconstruction over its `rows` argument — no host contact.
 * The factory also deduplicates anonymous topology diagnostics within one session. `record`, `validThreadId` and `nativeString` are injected
 * rather than imported: `codexRecord`/`validCodexThreadId` are shared by
 * dozens of call sites elsewhere in the entry, so a load failure must not
 * reach them.
 */

const CODEX_INVENTORY_THREAD_TOPOLOGY_REVISION = 'codex-inventory-thread-topology-v1'

// Hints only control scheduling. The read still has to prove every edge
// and the project before publishing. An unknown root gets its own lane.
function codexTakeRootBatch(pending, limit, parentOf, index) {
  const rootHint = (id) => {
    const seen = new Set()
    let current = id
    while (seen.size < 8 && !seen.has(current)) {
      seen.add(current)
      const row = index?.rows.get(current)
      const parent = row?.attachedParent || row?.spawnParent || parentOf(current)
      if (!parent) return current
      current = parent
    }
    return id
  }
  const [id, first] = pending.shift()
  const root = rootHint(id)
  const result = new Map([[id, first]])
  for (let i = 0; i < pending.length && result.size < limit;) {
    const [key, target] = pending[i]
    if (target.background !== first.background) break
    if (rootHint(key) !== root) { i++; continue }
    pending.splice(i, 1)
    result.set(key, target)
  }
  return result
}

// A registry revision includes other conversations, selection and sort order.
// Check the specific root and its assignment on both sides of the read. A
// changed binding is left to a fresh read, never inferred from the old group.
function codexTargetedProjectConflicts(rows, before, after, inventory) {
  const conflicts = new Set()
  for (const { id } of rows) {
    const first = before.assignments.get(id)?.project
    const last = after.assignments.get(id)?.project
    const root = before.sideRelations.get(id) || id
    const known = inventory.get(root)
    if (root !== (after.sideRelations.get(id) || id) || !first?.key || !last?.key
      || first.key !== last.key || first.id !== last.id
      || (known && !known.minimalMembership && known.projectKey && known.projectKey !== last.key)) {
      conflicts.add(id)
    }
  }
  return conflicts
}

// A joined thread/list page may predate a successful targeted read. Recheck
// only roots we already admitted. The index is a hint, never a new member.
function codexUnlistedRootIds(inventory, listed, index, attached, retired) {
  const ids = new Set()
  if (!index?.complete) return ids
  for (const [id, root] of inventory) {
    if (listed.has(id) || retired.has(id) || root.minimalMembership || root.codexhostExternal
      || attached?.parents.has(id) || attached?.retired.has(id)) continue
    const row = index.rows.get(id)
    if (row?.archived === 0 && !row.spawnParent && !row.attachedParent
      && (row.kind === 'user' || row.kind === 'agent_created_thread')) ids.add(id)
  }
  return ids
}

// Progress, receipt and pin updates may replace the shared sample many times
// during a full scan. Only membership facts may invalidate its pinned index.
function codexInventoryIndexDrift(index, current, listed, relations, retained, asOf) {
  if (!index?.complete || !current?.complete || index === current) return ''
  if (index.identity !== current.identity) return 'database'
  let drift = ''
  for (const [id, before] of index.rows) {
    const after = current.rows.get(id)
    if (!after) {
      if (listed.has(id) || relations.has(id) || before.archived || codexCoverageParent(before, retained, asOf)) return 'removed'
      continue
    }
    if (before.archived !== after.archived) return 'archive'
    if (before.kind !== after.kind || before.project !== after.project || before.provider !== after.provider) return 'source'
    // Keep inspecting later rows. A source change requires new roster pages.
    if (before.attachedParent !== after.attachedParent || before.spawnParent !== after.spawnParent) drift = 'parent'
    else if (!drift && codexCoverageParent(before, retained, asOf) !== codexCoverageParent(after, retained, asOf)) drift = 'coverage'
  }
  for (const [id, row] of current.rows) {
    if (index.rows.has(id)) continue
    // New standalone roots have a separate admission and retention path.
    if (row.archived) return 'archive'
    if (listed.has(id)) return 'source'
    if (row.attachedParent || row.spawnParent) drift ||= 'new-member'
  }
  return drift
}

// A targeted admission still advances the global revision. The only harmless
// changes are an unbroken series of first registrations independently proved
// by this scan. Never waive a removal, replacement or unaccounted increment.
function codexRegistrationIssue(edge, scan) {
  const { relations, rows, liveRelations, evidence, turns, attached, spawnScan, spawnCurrent, index } = scan
  const { id, root, direct, attachment } = edge
  const row = rows.get(id)
  const native = index?.rows.get(id)
  const prior = evidence?.get(id)
  if (!index?.complete) return 'indexMissing'
  if (!rows.has(root) || relations.has(root)) return 'rootMissing'
  if (!turns.latest.get(root)?.id || turns.nonConversationIds?.has(root) || turns.unresolvedIds?.has(root)
    || !(turns.readSucceededIds.has(root) || turns.reusedIds?.has(root))) return 'rootTurn'
  if (!row || !native || native.archived !== 0 || !prior || row.attachmentReadFailed) return 'memberMissing'
  if (relations.get(id) !== root || liveRelations.get(id) !== root || prior.parentThreadId !== root) return 'rootChanged'
  if (prior.nativeAttachedParent !== attachment || prior.spawnEdgeParentId !== direct
    || (row.attachedToThreadId || '') !== attachment || (row.parentThreadId || root) !== direct) return 'directChanged'
  if (attachment) {
    if (!attached?.verified || attached.parents.get(id) !== attachment || native.kind !== 'user'
      || row.threadSource !== 'user' || prior.verifiedAttachedParent !== attachment
      || native.attachedParent !== attachment || native.spawnParent) return 'attachmentUnverified'
  } else if (spawnCurrent !== true || spawnScan.parents?.get(id) !== direct || native.spawnParent !== direct
    || native.attachedParent || native.kind !== 'subagent' || !isSubAgentThreadSource(row.threadSource)) return 'spawnUnverified'
  if (turns.unresolvedIds?.has(id) || !(turns.readSucceededIds.has(id) || turns.reusedIds?.has(id))) return 'turnUnverified'
  const turn = turns.latest.get(id)
  if (!turn && !prior.latestTurn && attachment && edge.emptyProof && turns.nonConversationIds?.has(id)
    && turns.readSucceededIds.has(id) && scan.emptyCurrent?.(edge, turns.emptySideProofs?.get(id), prior)) return ''
  if (!turn?.id || !prior.latestTurn?.id) return 'turnMissing'
  if (turn.id !== prior.latestTurn.id) return 'turnChanged'
  if (turn.status !== prior.latestTurn.status) return 'statusChanged'
  if (turn.startedAt !== prior.latestTurn.startedAt || turn.completedAt !== prior.latestTurn.completedAt
    || turn.interruptedAt !== prior.latestTurn.interruptedAt) return 'timeChanged'
  return ''
}

// A count of zero used to conflate one inconclusive row with a whole batch
// of conflicting edges. Report each edge once, separately from global fences.
function codexReviewRegistrations(scan) {
  const { from, to, additions } = scan
  const reasons = {}
  let confirmed = 0
  let empty = 0
  let accounted = 0
  for (const [revision, edge] of additions) {
    if (!Number.isInteger(revision) || revision <= from || revision > to) continue
    accounted++
    const reason = codexRegistrationIssue(edge, scan)
    if (reason) reasons[reason] = (reasons[reason] || 0) + 1
    else {
      confirmed++
      if (!scan.turns.latest.has(edge.id)) empty++
    }
  }
  return { confirmed, empty, reasons, gaps: Math.abs(to - from - accounted) + additions.size - accounted }
}

function codexInventoryGuard({ index, current, listed, retained, asOf, rootProof, finalProof, registryChanged, directoryChanged,
  from, to, additions, relations, rows, liveRelations, evidence, turns, attached, latestAttached,
  spawnScan, spawnCurrent, missingParentChanged, emptyCurrent }) {
  const indexDrift = codexInventoryIndexDrift(index, current, listed, relations, retained, asOf)
  const proofChanged = Boolean(rootProof?.confirmed?.size && (finalProof?.identity !== rootProof.identity
    || current?.complete && current.identity !== rootProof.identity
    || [...rootProof.confirmed].some(id => {
      const row = current?.rows.get(id)
      return !finalProof.confirmed.has(id) || current?.complete
        && (row?.kind !== 'user' || row.archived !== 0 || row.spawnParent || row.attachedParent)
    })))
  const sourceChanged = directoryChanged || registryChanged || proofChanged
    || ['database', 'archive', 'source', 'removed'].includes(indexDrift)
  const attachedChanged = (latestAttached?.topologyRevision || 0) !== (attached?.topologyRevision || 0)
  const revisionDelta = to - from
  const review = codexReviewRegistrations({ from, to, additions, relations, rows, liveRelations,
    evidence, turns, attached, spawnScan, spawnCurrent, index, emptyCurrent })
  const confirmed = revisionDelta > 0 && !review.gaps && review.confirmed === revisionDelta
    && !indexDrift && current?.complete && attached?.verified
    && !sourceChanged && !attachedChanged && !missingParentChanged && spawnCurrent !== false
  return {
    sourceChanged,
    sideRelationChanged: spawnCurrent === false || revisionDelta !== 0 && !confirmed
      || attachedChanged || missingParentChanged || Boolean(indexDrift),
    registryChanged, directoryChanged, attachedChanged, missingParentChanged, revisionDelta,
    firstRegistrations: additions.size, confirmedAdditions: review.confirmed,
    rejectedAdditions: additions.size - review.confirmed, emptyAdditions: review.empty,
    registrationGaps: review.gaps, registrationIssues: review.reasons,
    registrationsMerged: Boolean(confirmed), attachmentVerified: attached?.verified === true,
    spawnCheck: spawnScan.check || 'not-needed', indexDrift: indexDrift || 'none',
    indexAtStart: Boolean(index?.complete), indexAtEnd: Boolean(current?.complete),
    sourceProofs: rootProof?.confirmed?.size || 0, proofChanged,
    proofIssue: rootProof?.issue || finalProof?.issue || 'none'
  }
}

function codexRecoverableDesktopRoots(shadows, known, listed, since, isActive) {
  const roots = []
  for (const [id, shadow] of shadows || []) {
    if (known.has(id) || listed.has(id) || !(shadow.statusReceivedAt >= since)
      || shadow.sideConversation || shadow.ephemeral || shadow.ownerDisconnectedAt || !isActive(shadow)) continue
    roots.push(id)
    if (roots.length === 4) break
  }
  return roots
}

function codexAttachedSideParentsForRoots(parents, rootIds) {
  const pending = new Map(parents)
  const admitted = new Set([...rootIds].filter(id => !pending.has(id)))
  const relevant = new Map()
  let changed = true
  while (changed) {
    changed = false
    for (const [child, parent] of pending) {
      if (!admitted.has(parent)) continue
      admitted.add(child)
      relevant.set(child, parent)
      pending.delete(child)
      changed = true
    }
  }
  return relevant
}

/** Pure anonymous diagnostic projection; the entry owns publication and deduplication. */
function codexSideTopologyDiagnosticRecords(sourceCount, relations, depths, orphanCount, recoveredLiveByParent = new Map(), threadKey) {
  const byParent = new Map()
  for (const [threadId, parentThreadId] of relations) {
    const current = byParent.get(parentThreadId) || { sideCount: 0, nestedSideCount: 0 }
    current.sideCount += 1
    if ((depths.get(threadId) || 0) > 1) current.nestedSideCount += 1
    const recoveredLiveCount = recoveredLiveByParent.get(parentThreadId) || 0
    if (recoveredLiveCount > 0) current.recoveredLiveCount = recoveredLiveCount
    byParent.set(parentThreadId, current)
  }
  const recoveredLiveTotal = [...recoveredLiveByParent.values()].reduce((sum, count) => sum + count, 0)
  const aggregateDetails = {
    rootCount: Math.max(0, sourceCount - relations.size),
    sideCount: relations.size,
    orphanCount: Math.max(0, orphanCount),
    nestedSideCount: [...depths.entries()].filter(([threadId, depth]) => relations.has(threadId) && depth > 1).length,
    mergedParentCount: byParent.size,
    ...(recoveredLiveTotal > 0 ? { recoveredLiveCount: recoveredLiveTotal } : {})
  }
  const base = { level: 'info', scope: 'task-topology', event: 'side-topology-decision', provider: 'codex' }
  return [{ key: 'aggregate', signature: JSON.stringify(aggregateDetails), event: {
    ...base, outcome: relations.size ? 'merged' : orphanCount ? 'standalone' : 'root-only', details: aggregateDetails
  } }, ...[...byParent].map(([parentThreadId, details]) => ({
    key: `parent:${threadKey(parentThreadId)}`, signature: JSON.stringify(details), event: {
      ...base, outcome: 'merged-parent', taskRef: threadKey(parentThreadId),
      details: { rootCount: 1, orphanCount: 0, ...details }
    }
  }))]
}

function createCodexInventoryThreadTopology(dependencies = {}) {
  const record = dependencies.record
  const validThreadId = dependencies.validThreadId
  const nativeString = dependencies.nativeString
  if (typeof record !== 'function' || typeof validThreadId !== 'function' || typeof nativeString !== 'function') {
    throw new TypeError('codex inventory thread topology requires record, validThreadId and nativeString')
  }

  const diagnosticFingerprints = new Map()
  function codexRecordSideTopologyDecision(sourceCount, relations, depths, orphanCount, recoveredLiveByParent = new Map()) {
    if (typeof dependencies.threadKey !== 'function' || typeof dependencies.recordDiagnostic !== 'function') return
    const records = codexSideTopologyDiagnosticRecords(sourceCount, relations, depths, orphanCount, recoveredLiveByParent, dependencies.threadKey)
    for (const { key, signature, event } of records) {
      if (diagnosticFingerprints.get(key) !== signature) dependencies.recordDiagnostic(event)
    }
    diagnosticFingerprints.clear()
    for (const { key, signature } of records) diagnosticFingerprints.set(key, signature)
  }
  function codexResetSideTopologyDiagnostics() { diagnosticFingerprints.clear() }

  // The list RPC can omit threadSource. Only the complete native index may
  // identify an agent-created conversation. This witness grants no membership,
  // action or unread eligibility and must match again at projection time.
  function codexIndependentQuestionRoot(thread, verifiedOpenKeys) {
    if (!validThreadId(thread?.id) || (thread.threadSource != null && thread.threadSource !== 'agent_created_thread')
      || thread.ephemeral || thread.archived || thread.codexhostExternal || isSubAgentThreadSource(thread.source)
      || thread.parentThreadId || thread.attachedToThreadId || thread.forkedFromId) return
    const index = dependencies.questionIndex?.()
    const row = index?.complete && index.rows.get(thread.id)
    if (!index?.identity || row?.kind !== 'agent_created_thread' || row.archived !== 0
      || row.attachedParent != null || row.spawnParent != null || row.spawnStatus != null) return
    if (dependencies.isOpenQuestionRoot?.(thread.id, verifiedOpenKeys)) return index.identity
  }

  function codexInventoryDirectParent(row) {
    if (row.threadSource === 'user' && row.attachedToThreadId) return row.attachedToThreadId
    if (isSubAgentThreadSource(row.threadSource) && row.parentThreadId) return row.parentThreadId
    return validThreadId(row.forkedFromId) ? row.forkedFromId : row.parentThreadId
  }

  // Keep a previously verified edge while the project is unresolved. This
  // cannot grant a root, an action or a new membership to the public roster.
  function codexHeldSideEdges({ gaps, unresolved, topology, unverified, listed, archived, retired,
    retained, evidence, attached, spawnScan, spawnCurrent, index }) {
    const held = new Map()
    if (!retained || !unresolved.size) return held
    for (const [id, parent] of gaps) {
      if (!unresolved.has(parent) || !unverified.has(id) || !listed.has(parent) || archived.has(parent)
        || archived.has(id) || retired.has(parent) || retired.has(id) || retained.get(id) !== parent
        || topology.relations.get(id) !== parent || topology.isolated.has(parent)) continue
      const root = topology.rowById.get(parent)
      const source = index?.rows.get(parent)
      if (!root || root.ephemeral || root.codexhostExternal || codexInventoryDirectParent(root)
        || root.threadSource != null && root.threadSource !== 'user'
        || index?.complete && (source?.kind !== 'user' || source.archived || source.spawnParent || source.attachedParent)) continue
      const row = topology.rowById.get(id)
      const prior = evidence.get(id)
      if (!row || row.attachmentReadFailed || prior?.parentThreadId !== parent) continue
      const direct = codexInventoryDirectParent(row)
      if (direct && (prior.nativeAttachedParent
        ? prior.nativeAttachedParent === direct && attached?.verified && attached.parents.get(id) === direct
        : prior.spawnEdgeParentId === direct && spawnCurrent === true && spawnScan.parents?.get(id) === direct)) {
        held.set(id, parent)
      }
    }
    return held
  }

  function codexInventoryThreadTopology(rows, recoveredSideParents = new Map(), attachedSideParents = new Map()) {
    const rowById = new Map()
    for (const value of Array.isArray(rows) ? rows : []) {
      const row = record(value)
      if (validThreadId(row.id)) rowById.set(row.id, row)
    }
    const directParents = new Map()
    const isolated = new Set()
    for (const [threadId, row] of rowById) {
      const attached = attachedSideParents.get(threadId) || row.attachedToThreadId
      if (row.threadSource === 'user' && attached) {
        if (!validThreadId(attached) || attached === threadId || !rowById.has(attached)
          || row.attachedToThreadId && attached !== row.attachedToThreadId) {
          isolated.add(threadId)
        } else directParents.set(threadId, attached)
        continue
      }
      // Full-history machine runs also inherit forkedFromId. Their native RPC
      // sessionId is their own id, so ordinary fork-session checks would
      // strand them as unnamed roots despite an exact parent claim.
      if (isSubAgentThreadSource(row.threadSource) && row.parentThreadId) {
        const parentThreadId = nativeString(row.parentThreadId)
        if (!validThreadId(parentThreadId) || parentThreadId === threadId || !rowById.has(parentThreadId)) {
          isolated.add(threadId)
        } else directParents.set(threadId, parentThreadId)
        continue
      }
      const forkedFromId = validThreadId(row.forkedFromId) ? row.forkedFromId : ''
      if (row.forkedFromId) {
        const parent = forkedFromId ? rowById.get(forkedFromId) : null
        const sessionId = nativeString(row.sessionId)
        const parentSessionId = nativeString(parent?.sessionId)
        const matchingSession = sessionId && parentSessionId && sessionId === parentSessionId
        const matchingRecoveredSide = (!sessionId || !parentSessionId)
          && recoveredSideParents.get(threadId) === forkedFromId
          && row.threadSource === 'user' && (!row.parentThreadId || row.parentThreadId === forkedFromId)
        if (!forkedFromId
          || forkedFromId === threadId
          || !parent
          || (!matchingSession && !matchingRecoveredSide)) {
          isolated.add(threadId)
          continue
        }
        directParents.set(threadId, forkedFromId)
        continue
      }
      // Subagent runs carry no fork pointer; their parent claim is the
      // thread object's own `parentThreadId` (verified over `thread/read`:
      // at the RPC boundary a subagent's sessionId is its own id, so the
      // session field is deliberately not consulted here). Resolvable in
      // this inventory the claim links; unresolvable it is the same orphan
      // a missing fork parent already is. Rows without the field make no
      // claim and stay put.
      const parentThreadId = nativeString(row.parentThreadId)
      if (!validThreadId(parentThreadId) || parentThreadId === threadId) continue
      if (!rowById.has(parentThreadId)) {
        isolated.add(threadId)
        continue
      }
      directParents.set(threadId, parentThreadId)
    }
    const relations = new Map()
    const depths = new Map()
    for (const threadId of directParents.keys()) {
      const seen = new Set([threadId])
      let current = threadId
      let depth = 0
      let invalid = false
      while (directParents.has(current)) {
        const parentThreadId = directParents.get(current)
        depth += 1
        if (!validThreadId(parentThreadId) || seen.has(parentThreadId)) {
          invalid = true
          break
        }
        seen.add(parentThreadId)
        current = parentThreadId
      }
      if (invalid || current === threadId || !rowById.has(current)) {
        isolated.add(threadId)
        continue
      }
      relations.set(threadId, current)
      depths.set(threadId, depth)
    }
    return { rowById, relations, depths, isolated }
  }

  // A local write may be visible to the index before the Desktop ACK and
  // second verification. Preserve only the matching root in the same source.
  // Never revive a deleted thread or a thread reclassified as a member.
  function codexRetainMissingRoots({
    previousActivityInventory, activityInventory, threads, validKeys, unresolvedRoots,
    unverifiedProjects, sideRelations, topology, latestAttached, turns, assignments, listedThreadIds, archivedThreadIds,
    index, retired, pending, fingerprint, previousFingerprint, retainedAt, nativeListComplete,
    retentionMs, isReview, threadKey, timestampMs, note
  }) {
    const retainMissingMappings = previousFingerprint === fingerprint
    for (const [threadId, previousActivity] of previousActivityInventory) {
      if (!retainMissingMappings && previousActivity.targetedInventoryFingerprint !== fingerprint) continue
      const indexed = index?.rows.get(threadId)
      if (activityInventory.has(threadId) || unverifiedProjects.has(threadId)
        || sideRelations.has(threadId) || topology.relations.has(threadId) || topology.isolated.has(threadId)
        || latestAttached?.parents.has(threadId) || latestAttached?.retired.has(threadId)
        || indexed?.attachedParent || indexed?.spawnParent
        || turns.nonConversationIds.has(threadId) || listedThreadIds.has(threadId) && !assignments.has(threadId)
        || !validThreadId(threadId)
        || retired.has(threadId)
        || isReview(threadId)) continue
      const hold = pending.get(threadId)
      if (hold && retainMissingMappings && hold.fingerprint === fingerprint && !listedThreadIds.has(threadId)) {
        const row = hold.row
        if (row && row.key === previousActivity.key && row.key === threadKey(threadId)
          && row.projectKey === previousActivity.projectKey && !validKeys.has(row.key)) {
          threads.push({ ...row })
          validKeys.add(row.key)
        } else if (!validKeys.has(previousActivity.key)) {
          // A missing projection is not proof of a complete replacement.
          unresolvedRoots.add(threadId)
        }
        activityInventory.set(threadId, previousActivity)
        continue
      }
      if (indexed?.archived === 1 || archivedThreadIds.has(threadId)) continue
      const missingSince = timestampMs(previousActivity.inventoryMissingSince) || retainedAt
      if (nativeListComplete && retainedAt - missingSince > retentionMs) continue
      if (previousActivity.targetedInventoryProjection && !validKeys.has(previousActivity.key)) {
        const projection = { ...previousActivity.targetedInventoryProjection }
        if (projection.key !== threadKey(threadId) || projection.projectKey !== previousActivity.projectKey
          || previousActivity.targetedInventoryFingerprint !== fingerprint) continue
        threads.push(projection)
        validKeys.add(previousActivity.key)
      }
      activityInventory.set(threadId, {
        ...previousActivity,
        inventoryMissingSince: missingSince
      })
      note('missingMappingRetained')
    }
  }

  return {
    revision: CODEX_INVENTORY_THREAD_TOPOLOGY_REVISION,
    codexRetainMissingRoots,
    codexTakeRootBatch,
    codexTargetedProjectConflicts,
    codexUnlistedRootIds,
    codexInventoryGuard,
    codexHeldSideEdges,
    codexAttachedSideParentsForRoots,
    codexRecoverableDesktopRoots,
    codexIndependentQuestionRoot,
    codexInventoryDirectParent,
    codexInventoryThreadTopology,
    codexRecordSideTopologyDecision,
    codexResetSideTopologyDiagnostics,
    codexSideTopologyDiagnosticRecords
  }
}

module.exports = {
  CODEX_INVENTORY_THREAD_TOPOLOGY_REVISION,
  codexAttachedSideParentsForRoots,
  createCodexInventoryThreadTopology,
  codexSideTopologyDiagnosticRecords
}
