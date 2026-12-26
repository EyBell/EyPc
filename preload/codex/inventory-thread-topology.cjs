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

function codexPrimeCandidates(sample, cutoff, limit) {
  const priority = [...sample.rows.values()].filter(row => row.archived === 0 && row.kind !== 'guardian_review'
    && (row.unread === 1 && row.kind !== 'subagent' || row.pinned === 1
      || Math.max(row.updatedMs || row.updatedSecond * 1_000, row.recency || 0) >= cutoff))
  priority.sort((left, right) => (right.updatedMs || right.updatedSecond * 1_000)
    - (left.updatedMs || left.updatedSecond * 1_000))
  return priority.slice(0, limit)
}

// Hints only control scheduling. The read still has to prove every edge
// and the project before publishing. An unknown root gets its own lane.
// Account for each complete family at dispatch. The maps stay independent:
// a slow RPC in one family cannot hold a second family's publication.
// With four lanes of four, each budget starts at 16. A verified foreground
// batch costs its size in members and two operation units (normally 8 reads).
// All charges live until settlement. Unverified work reserves a full lane.
const batchCost = new WeakMap()
function remainingCapacity(reads, lanes, limit) {
  let members = limit * lanes
  let operations = members
  for (const targets of reads.values()) {
    const cost = batchCost.get(targets)
    members -= cost?.members ?? limit
    operations -= cost?.operations ?? limit
  }
  return { members, operations }
}

// Extra operations share the existing member budget, never the background
// reserve. Require a cluster of successful overlapping foreground replies
// on this exact pipe and generation. A fast write alone proves nothing.
const replyWindows = new WeakMap()
function matchesScope(window, scope) {
  return window && scope && window.domain === scope.domain && window.stream === scope.stream
    && window.session === scope.session && window.epoch === scope.providerEpoch && window.bridge === scope.bridge
}

function codexObserveReply(input, targets, at) {
  const cost = batchCost.get(targets)
  if (!cost?.root || cost.observed || !input || cost.input !== input || targets.size !== 1) return
  cost.observed = true
  const target = targets.get(cost.root)
  if (input.writableNeedDrain !== false || !target?.scope || !target.requestedAt || target.expired
    || !Number.isFinite(at) || !Number.isFinite(target.requestedAt)
    || !(target.requestedAt >= cost.start && at > target.requestedAt && at - cost.start <= 500)
    || target.requestedAt - cost.start > 40) {
    const previous = replyWindows.get(input)
    if (previous) previous.proven = 0
    return
  }
  const scope = target.scope
  let window = replyWindows.get(input)
  if (!matchesScope(window, scope) || at < window.last || at - window.last > 500) {
    window = { domain: scope.domain, stream: scope.stream, session: scope.session, epoch: scope.providerEpoch, bridge: scope.bridge,
      recent: [], times: [], last: at, checked: at, until: 0, proven: 0 }
    replyWindows.set(input, window)
  }
  window.last = at
  if (window.tail) window.tail.released = window.tail.wave.delete(targets)
  const recent = window.recent
  window.times.push(at - cost.start)
  if (window.times.length > 12) window.times.shift()
  window.proven = timedWrite(target, cost, at) ? Math.min(window.times.length, window.proven + 1) : 0
  recent.push({ at, sent: target.requestedAt, start: cost.start })
  if (recent.length > 4) recent.shift()
  if (recent.length === 4 && at - recent[0].at <= 75 && recent.every(r => r.sent <= recent[0].at)) window.until = at + 350
}

// Submission and write completion are distinct. Only the latter is a
// receipt. A missing submission timestamp never qualifies the higher tier.
function timedWrite(target, cost, now) {
  const { statusRequestedAt: submitted, requestedAt: sent } = target
  return !target.expired && !target.cancelled && !target.settled
    && !target.hint && !target.registryRetry && target.background === false
    && Number.isFinite(submitted) && Number.isFinite(sent) && cost.start <= submitted
    && Number.isFinite(target.queuedAt) && target.queuedAt <= cost.start && sent - target.queuedAt < 1000
    && submitted <= sent && sent <= now && sent - cost.start <= 40
}

// Beyond the original eleven require recent independently acknowledged
// completions, an actual backlog and multiple observed stragglers. Keep
// two physical member slots free. Only this millisecond's submissions
// may still be awaiting receipts, up to three including this grant.
function denseRoom(reads, drain, window) {
  const { recent, times } = window
  if (!Number.isFinite(drain.now) || !window.bridge || window.bridge.streamGeneration !== window.stream
    || typeof window.domain !== 'string' || !window.domain
    || ![window.session, window.epoch, window.stream].every(n => Number.isSafeInteger(n) && n >= 0)
    || recent.length !== 4 || window.proven < times.length || drain.now - window.last > 100
    || recent[3].at - recent[1].at > 125 || recent[2].sent > recent[1].at || recent[3].sent > recent[1].at) return false
  // A single abnormally short response must not make every other sample slow.
  const fast = times.slice().sort((a, b) => a - b)[2]
  if (!recent.some(r => drain.now - r.start <= fast * 1.5)) return false
  let slow = times.filter(ms => ms >= fast * 2).length
  let unsent = 0
  for (const batch of reads.values()) {
    const cost = batchCost.get(batch)
    const target = batch.get(cost.root)
    if (target.requestedAt === 0 && cost.start === drain.now && target.statusRequestedAt === undefined
      && drain.now - target.queuedAt < 1000) unsent++
    else if (!timedWrite(target, cost, drain.now)) return false
    if (drain.now - cost.start >= fast * 2) slow++
  }
  // Four slow operations justify lane 12, five lane 13, six lane 14.
  return unsent < 3 && slow >= reads.size - 7
}

function canLend(reads, drain) {
  const { input, now, waiting } = drain
  const window = replyWindows.get(input)
  if (!window) return false
  if (!Number.isFinite(now) || now < window.last
    || input.writableNeedDrain !== false || input.destroyed || input.writable === false || input.writableEnded) {
    window.proven = 0
    return false
  }
  if (now < window.checked) window.proven = 0
  window.checked = now
  // A queue shorter than four cannot open a lane. Only replace a
  // successful departure from the same previously full wave.
  const refill = waiting > 0 && waiting < 4 && reads.size === 13 && window.tail?.released && waiting === window.tail.count
  if (!(waiting >= 4 || refill) || !(reads.size >= 8 && reads.size < 14)
    || now >= window.until || window.times.length < 6) return false
  let sent = 0
  for (const batch of reads.values()) {
    const cost = batchCost.get(batch)
    const target = cost?.root && batch.get(cost.root)
    if (refill && !window.tail.wave.has(batch)) return false
    if (!target || batch.size !== 1 || cost.input !== input || !matchesScope(window, target.scope) || target.expired
      || !(now >= cost.start && now - cost.start <= 500)
      || (target.requestedAt || now) - cost.start > 40
      || target.requestedAt && !(target.requestedAt >= cost.start && target.requestedAt <= now)) return false
    if (target.requestedAt) sent++
  }
  return sent >= 4 && (reads.size < 11 || denseRoom(reads, drain, window))
}

// Demand must justify the additional reader even after previous loans.
// Include the current service wave and the delay of a pending straggler.
function needsReader(pending, reads, index, parentOf, drain) {
  if (index?.complete !== true) return false
  const { now, input } = drain
  const { times, tail } = replyWindows.get(input)
  if (pending.length < 4 && (drain.waiting !== pending.length || !tail?.released
    || pending.some(([id, target]) => tail.queued.get(target) !== id))) return false
  const mean = times.reduce((total, ms) => total + ms, 0) / times.length
  // Reserve one observed slow-response spread for a straggler in the tail.
  let longest = Math.max(...times)
  for (const batch of reads.values()) longest = Math.max(longest, now - batchCost.get(batch).start)
  const spread = longest - Math.min(...times)
  if (spread < mean / 4) return false
  const ids = new Set()
  function independent(id, target) {
    const row = index.rows.get(id)
    if (ids.has(id) || target.background !== false || target.hint || target.registryRetry
      || target.expired || target.settled || target.cancelled
      || !Number.isFinite(target.queuedAt) || target.queuedAt > now
      || (target.firstTurnUntil && (!Number.isFinite(target.firstTurnUntil) || target.firstTurnUntil <= target.queuedAt))
      || row?.archived !== 0 || (row.kind !== 'user' && row.kind !== 'agent_created_thread')
      || (row.id !== undefined && row.id !== id) || row.spawnParent || row.attachedParent || parentOf(id)
      || hasIndexedChild(id, index.rows, drain)) return false
    ids.add(id)
    return true
  }
  for (const batch of reads.values()) {
    for (const [id, target] of batch) if (!independent(id, target)) return false
  }
  let atRisk = false
  for (let i = 0; i < pending.length; i++) {
    const [id, target] = pending[i]
    if (reads.size >= 11 && (target.requestedAt !== 0 || target.statusRequestedAt !== undefined)) return false
    if (target.requestedAt || !independent(id, target)) return false
    const left = 1000 - (now - target.queuedAt)
    if (left <= 0) return false
    if (spread + mean * (1 + (i + 1) / reads.size) >= left) atRisk = true
  }
  return atRisk
}

function codexHasRoom(reads, lanes, limit, drain = {}) {
  const free = remainingCapacity(reads, lanes, limit)
  return free.members > 0 && (free.operations >= Math.ceil(limit / 2)
    || (lanes === 4 && limit === 4 && canLend(reads, drain)))
}

// The extra flexibility applies only to an indexed foreground root and
// unambiguous direct members. Keep the old charge for partial, conflicting
// and indirect families, even when a scheduling hint found a common root.
function directFamily(root, picks, pending, index, parentOf) {
  const row = index?.complete === true && index.rows?.get(root)
  if (row?.archived !== 0 || (row.kind !== 'user' && row.kind !== 'agent_created_thread')
    || (row.id !== undefined && row.id !== root) || row.attachedParent || row.spawnParent || parentOf(root)) return false
  for (const i of picks) {
    const key = pending[i][0]
    const member = index.rows.get(key)
    if (!member || (member.id !== undefined && member.id !== key)) return false
    if (key === root) continue
    const live = parentOf(key)
    if ((member.attachedParent || member.spawnParent) !== root
      || (member.spawnParent && member.spawnParent !== root) || (live && live !== root)) return false
  }
  return true
}

// A first Turn without a file hint can borrow only for a standalone indexed
// root. Recheck reverse edges, including live side links outside this priority
// group. Neither the deadline nor any admission evidence is changed here.
// The caller supplies a new object for each synchronous drain. Never
// attach an inverse map to the index itself: the next drain must see
// replacements and in-place repairs even if size and identity did not change.
function hasIndexedChild(id, rows, drain) {
  if (drain.rows !== rows) {
    const parents = new Set()
    for (const row of rows.values()) {
      if (!row) return true
      if (row.attachedParent) parents.add(row.attachedParent)
      if (row.spawnParent) parents.add(row.spawnParent)
    }
    drain.parents = parents
    drain.rows = rows
  }
  return drain.parents.has(id)
}

function standaloneFirstTurn(id, target, index, parentOf, pending, reads, drain) {
  if (target.background !== false || target.hint || target.registryRetry || target.requestedAt
    || !Number.isFinite(target.queuedAt) || !Number.isFinite(target.firstTurnUntil)
    || target.firstTurnUntil <= target.queuedAt || index?.complete !== true) return false
  if (hasIndexedChild(id, index.rows, drain)) return false
  for (const [key] of pending) if (parentOf(key) === id) return false
  for (const batch of reads.values()) {
    for (const key of batch.keys()) if (key === id || parentOf(key) === id) return false
  }
  return true
}

// The priority sort ties old foreground work with first-turn wakes. Once
// the head has actually missed dispatch, let one still-timely wake pass.
// Charge the full four units and never displace the same head twice.
const yieldedHeads = new WeakSet()
function urgentPosition(pending, reads, index, parentOf, drain, backlog) {
  const [old, head] = pending[0]
  const { now, input } = drain
  if (head.expired !== true || head.hint || head.firstTurnUntil || head.registryRetry
    || head.cancelled || head.settled || head.requestedAt !== 0 || head.statusRequestedAt !== undefined || yieldedHeads.has(head)
    || !Number.isFinite(now) || !Number.isFinite(head.queuedAt) || now - head.queuedAt < 1000
    || index?.complete !== true || input?.writableNeedDrain !== false
    || input.destroyed || input.writable === false || input.writableEnded) return 0
  // One overdue item is not enough to hold an empty lane open. Require
  // an expired prefix covering all but one lane of the member budget, or
  // a same-pipe read already beyond the healthy service window.
  const stalled = [...reads.values()].some(batch => {
    const cost = batchCost.get(batch)
    return cost?.input === input && now - cost.start >= 500
  })
  if (!stalled && (pending.length <= backlog || !pending.slice(0, backlog).every(([, t]) =>
    t.expired === true && Number.isFinite(t.queuedAt) && now - t.queuedAt >= 1000))) return 0
  const pos = pending.findIndex(([, t]) => t.hint)
  if (pos < 1) return 0
  const [id, target] = pending[pos]
  const observed = target.hint.observedAt
  if (!Number.isFinite(observed) || observed > now || now - observed >= 1000
    || !Number.isFinite(target.firstTurnUntil) || target.firstTurnUntil <= target.queuedAt
    || !Number.isFinite(target.queuedAt) || target.queuedAt > now || now - target.queuedAt >= 1000
    || target.background !== false || target.registryRetry || target.expired
    || target.requestedAt !== 0 || target.statusRequestedAt !== undefined || target.cancelled || target.settled || !directFamily(id, [pos], pending, index, parentOf)
    || !directFamily(old, [0], pending, index, parentOf)
    || hasIndexedChild(old, index.rows, drain) || hasIndexedChild(id, index.rows, drain)) return 0
  const related = key => {
    const parent = parentOf(key)
    return parent === id || parent === old
  }
  for (const [key, t] of pending) if (related(key) || (key === id && t !== target)) return 0
  for (const batch of reads.values()) {
    if (batch.has(id) || batch.has(old)) return 0
    for (const key of batch.keys()) if (related(key)) return 0
  }
  return pos
}

function codexTakeRootBatch(pending, limit, parentOf, index, reads = [], lanes = 4, drain = {}) {
  const free = remainingCapacity(reads, lanes - (pending[0][1].background ? 2 : 0), limit)
  const minimum = Math.ceil(limit / 2)
  const extra = free.operations < minimum
  if (free.members < 1 || extra && (lanes !== 4 || limit !== 4 || pending[0][1].background
    || !canLend(reads, drain) || !needsReader(pending, reads, index, parentOf, drain))) return null
  if (!extra && free.members >= limit && lanes === 4 && limit === 4
    && pending.length > 1 && pending[0][1].background === false) {
    const pos = urgentPosition(pending, reads, index, parentOf, drain, (lanes - 1) * limit)
    if (pos) {
      if (free.operations < limit) return null
      yieldedHeads.add(pending[0][1])
      const result = new Map(pending.splice(pos, 1))
      batchCost.set(result, { members: limit, operations: limit })
      return result
    }
  }
  const known = ([key, target]) => {
    const row = index?.complete === true && index.rows?.get(key)
    return row && row.archived === 0 && ['user', 'agent_created_thread', 'subagent'].includes(row.kind)
      && !target.hint && !target.registryRetry && !target.firstTurnUntil
  }
  let small = known(pending[0])
  const rootHint = (id) => {
    let seen
    let current = id
    for (;;) {
      const row = index?.rows?.get(current)
      const parent = row?.attachedParent || row?.spawnParent || parentOf(current)
      if (!parent) return current
      // Standalone roots need no cycle tracking.
      seen ??= new Set()
      seen.add(current)
      if (seen.size === 8 || seen.has(parent)) return id
      current = parent
    }
  }
  const [id, first] = pending[0]
  // For a loan, needsReader just proved that all live and queued IDs are
  // distinct standalone roots. Reuse that proof only within this call.
  const root = extra ? id : rootHint(id)
  const picks = [0]
  for (let i = 1; !extra && i < pending.length && picks.length < limit; i++) {
    const [key, target] = pending[i]
    if (target.background !== first.background) break
    if (rootHint(key) !== root) continue
    picks.push(i)
    small &&= known(pending[i])
  }
  const firstTurn = picks.length === 1 && first.firstTurnUntil && root === id
  const direct = first.background === false && (small || firstTurn)
    && directFamily(root, picks, pending, index, parentOf)
  const borrow = direct && (small || extra || standaloneFirstTurn(id, first, index, parentOf, pending, reads, drain))
  // Keep the original reservation for background or uncertain families.
  // Only foreground batches with a proved index may use complementary slack.
  const reserve = small ? Math.max(minimum, picks.length) : limit
  const cost = borrow
    ? { members: picks.length, operations: minimum }
    : { members: reserve, operations: reserve }
  // Never split or skip the head family to occupy the last few places.
  if (cost.members > free.members || !extra && cost.operations > free.operations) return null
  if (borrow && picks.length === 1 && root === id && !first.requestedAt && Number.isFinite(drain.now)) {
    cost.root = id
    cost.input = drain.input
    cost.start = drain.now
  }
  if (extra && !cost.root) return null
  const result = new Map(picks.map(i => pending[i]))
  for (let i = picks.length - 1; i >= 0; i--) pending.splice(picks[i], 1)
  batchCost.set(result, cost)
  if (extra && reads.size === 13) {
    // Do not retain targets after settlement or accept newly queued work.
    replyWindows.get(drain.input).tail = pending.length && pending.length < 4
      ? { wave: new WeakSet([...reads.values(), result]), released: false, count: pending.length,
          queued: new WeakMap(pending.map(([id, target]) => [target, id])) }
      : null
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
    codexPrimeCandidates,
    codexHasRoom,
    codexObserveReply,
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
