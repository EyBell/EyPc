'use strict'

const { resolveSqliteBin, querySqliteCli } = require('../sqlite-readonly.cjs')
const { createInventoryReader, ATTACHED_SIDES_SQL, completionSql, NATIVE_THREAD_ID } = require('./inventory-reader.cjs')
const usage = require('./resource-usage.cjs')
const { performance } = require('node:perf_hooks')
const SPAWN_EDGE_BATCH_SIZE = 128
// The ancestry query sends only one UUID per row. Keep the query below
// 24 KiB even on the CLI, without changing status-pair paging or its limits.
const SPAWN_PARENT_BATCH_SIZE = 512
const SPAWN_EDGE_MAX_PAIRS = 512
const INVENTORY_INDEX_LIMIT = 8192

/**
 * Discovers Codex subagent threads from recent session rollout files.
 *
 * `thread/list` omits subagent runs entirely (verified against app-server
 * 0.150.1: a live subagent writing its rollout is absent from every page), so
 * a subagent working for a listed thread is invisible to the inventory scan —
 * the parent then presents its own last terminal state while Codex natively
 * shows the group running. Recent rollout files provide candidates, and
 * persisted spawn edges recover linked candidates beyond the fallback limit.
 * The basename alone asserts nothing — a candidate becomes a row only through
 * the injected `thread/read` whose `parentThreadId` names a thread already in
 * the scan's inventory, and the verified row then flows through the ordinary
 * pipeline (topology, side relations, targeted latest-Turn reads) so no
 * consumer gains a second phase judgment. Exact guardian_review rows retain
 * their source identity here so the entry can exclude internal reviews from
 * user-task membership across inventory and live transports.
 *
 * `fs`/`path` are injected on the native-state-paths precedent; `readThread`
 * and `record` keep RPC transport and diagnostics with the entry.
 */

const CODEX_SUBAGENT_DISCOVERY_REVISION = 'codex-subagent-discovery-v3'
/** Bounded like side-relation hints: older activity is not worth a targeted read. */
const CODEX_SUBAGENT_DISCOVERY_MAX_AGE_MS = 48 * 60 * 60 * 1000
/** Caps per-scan `thread/read` verification work for unknown candidates. */
const CODEX_SUBAGENT_DISCOVERY_LIMIT = 24
/** Keeps the verification cache from outliving its candidate window. */
const CODEX_SUBAGENT_DISCOVERY_CACHE_LIMIT = 200
const CODEX_THREAD_SOURCE_IDENTITY_CACHE_LIMIT = 2000
const CODEX_THREAD_SOURCE_RECOVERY_CONCURRENCY = 4
const CODEX_THREAD_SOURCE_RECOVERY_ATTEMPT_LIMIT = 3
/** `rollout-<date>T<time>-<threadId>[_<segment>].jsonl`; the first uuid is the thread id. */
const ROLLOUT_BASENAME_PATTERN = /^rollout-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:_[0-9a-f][0-9a-f-]*)?\.jsonl$/i

function record(value) {
  return value && typeof value === 'object' ? value : {}
}

/**
 * Whether a thread's `threadSource` marks a machine sub-run (subagent or
 * guardian review). Such runs have no user-facing unread concept — the user
 * never opens them, so the desktop unread set keeps them "unread" forever and
 * an aggregation that counted that would pin every parent completed-unread.
 * RPC shapes observed on 0.150.1: the string `subagent`, the legacy rollout
 * string `guardian_review`, and the object form `{ subAgent: {...} }`.
 */
function isSubAgentThreadSource(value) {
  if (typeof value === 'string') return /^(subagent|guardian_review)$/i.test(value)
  return Boolean(value && typeof value === 'object' && value.subAgent !== undefined)
}

function isInternalReviewThreadSource(value) {
  return value === 'guardian_review'
}

/** Only native finite source shapes may supersede a verified source identity. */
function codexThreadSourceKind(value) {
  if (isInternalReviewThreadSource(value)) return 'guardian_review'
  if (value === 'subagent') return 'machine'
  if (['user', 'cli', 'exec', 'vscode', 'appServer'].includes(value)) return 'human'
  if (!value || typeof value !== 'object' || Array.isArray(value)) return 'unknown'
  const source = value.subAgent
  if (source === 'review' || source === 'compact') return 'machine'
  if (!source || typeof source !== 'object' || Array.isArray(source)) return 'unknown'
  const keys = Object.keys(source)
  if (keys.length !== 1) return 'unknown'
  const [kind] = keys
  if (kind === 'other' && typeof source.other === 'string' && source.other.length > 0) return 'machine'
  if (kind === 'spawn' || kind === 'thread_spawn') {
    const spawn = record(source[kind])
    const parent = kind === 'spawn' ? spawn.parentThreadId : spawn.parent_thread_id
    if (typeof parent === 'string' && NATIVE_THREAD_ID.test(parent)
      && Number.isInteger(spawn.depth) && spawn.depth >= 0) return 'machine'
  }
  return 'unknown'
}

function codexCoverageParent(row, retained, now, id = row.id) {
  if (row.archived || row.kind === 'guardian_review') return null
  const parent = row.attachedParent || row.spawnParent
  const recent = Math.max(row.updatedMs || row.updatedSecond * 1_000, row.recency || 0)
    >= now - CODEX_SUBAGENT_DISCOVERY_MAX_AGE_MS
  if (!parent || !row.attachedParent && row.spawnStatus === 'closed' && !recent && !retained?.has(id)) return null
  return parent
}

function codexInventorySideCoverage(index, rootIds, resolved, retained, now = Date.now()) {
  if (!index?.complete) return null
  const missing = new Map()
  for (const [id, row] of index.rows) {
    const parent = codexCoverageParent(row, retained, now, id)
    if (!parent) continue
    const seen = new Set([id])
    let root = parent
    while (root && !rootIds.has(root) && !seen.has(root)) {
      seen.add(root)
      const ancestor = index.rows.get(root)
      root = !ancestor?.archived && (ancestor?.attachedParent || ancestor?.spawnParent || retained.get(root))
    }
    if (rootIds.has(root) && resolved.get(id) !== root) missing.set(id, root)
  }
  return missing
}

function spawnEdgePairs(values) {
  const pairs = new Map()
  for (const pair of values || []) {
    if (!Array.isArray(pair) || pair.length !== 2) continue
    const [childId, parentId] = pair
    if (typeof childId === 'string' && typeof parentId === 'string' && childId !== parentId
      && NATIVE_THREAD_ID.test(childId) && NATIVE_THREAD_ID.test(parentId)) {
      pairs.set(`${childId}\0${parentId}`, [childId, parentId])
    }
  }
  return pairs
}

function backgroundSpawnPage(database, eligible, requested) {
  const coverage = database.backgroundCoverage
  for (const key of coverage.keys()) {
    if (!eligible.has(key)) coverage.delete(key)
  }
  for (const key of eligible) {
    if (!coverage.has(key)) coverage.set(key, false)
  }
  const selected = []
  let remaining = 0
  for (const [key, covered] of coverage) {
    if (covered) continue
    remaining += 1
    if (selected.length < SPAWN_EDGE_MAX_PAIRS && !database.pending.get(requested.get(key)[0])?.targeted) {
      selected.push(key)
    }
  }
  if (!remaining) coverage.clear()
  return { selected, remaining }
}

async function readSpawnEdgeBatch(query, pairs, requireCoverage) {
  const values = pairs.map(([childId, parentId]) => `('${childId}','${parentId}')`).join(',')
  const rows = await query(`WITH wanted(child_id, parent_id) AS (VALUES ${values})
    SELECT wanted.child_id AS child_thread_id, wanted.parent_id AS parent_thread_id, edge.status,
      CASE WHEN child.id IS NULL THEN 'child-missing'
        WHEN child.archived = 1 THEN 'child-archived'
        WHEN child.thread_source IN ('guardian_review', 'user', 'cli', 'exec', 'vscode', 'appServer') THEN 'source-changed'
        WHEN child.thread_source IS NOT 'subagent' THEN 'unverified'
        WHEN parent.id IS NULL THEN 'parent-missing'
        WHEN parent.archived = 1 THEN 'parent-archived'
        WHEN parent.thread_source = 'guardian_review' THEN 'parent-excluded'
        WHEN child.archived IS NOT 0 OR parent.archived IS NOT 0 THEN 'unverified'
        WHEN EXISTS (SELECT 1 FROM thread_spawn_edges AS other WHERE other.child_thread_id = wanted.child_id
          AND other.parent_thread_id <> wanted.parent_id)
          THEN CASE WHEN edge.child_thread_id IS NULL THEN 'parent-changed' ELSE 'conflicting-parents' END
        WHEN edge.child_thread_id IS NULL THEN 'edge-missing' END AS reason
    FROM wanted LEFT JOIN threads AS child ON child.id = wanted.child_id
    LEFT JOIN threads AS parent ON parent.id = wanted.parent_id
    LEFT JOIN thread_spawn_edges AS edge ON edge.child_thread_id = wanted.child_id AND edge.parent_thread_id = wanted.parent_id`)
  const byPair = new Map(rows.map(row => [`${row.child_thread_id}\0${row.parent_thread_id}`, row]))
  if (requireCoverage && (rows.length !== pairs.length || pairs.some(([childId, parentId]) => !byPair.has(`${childId}\0${parentId}`)))) {
    throw new Error('incomplete spawn edge query')
  }
  return pairs.map(([childId, parentId]) => {
    const row = byPair.get(`${childId}\0${parentId}`)
    const reason = row ? row.reason : 'edge-missing'
    let status = 'unknown'
    if (reason && reason !== 'unverified' && reason !== 'conflicting-parents') status = 'absent'
    else if (!reason && (row.status === 'open' || row.status === 'closed')) status = row.status
    return { childId, parentId, status, ...(reason ? { reason } : {}) }
  })
}

const INDEX_GROUP_ROWS = 64
const INDEX_RECHECK_MS = 60_000

// Use direct property access only for this exact non-roster projection.
// Missing aliases must fail even if an inherited value happens to match.
const INDEX_ORDER = 'id archived kind provider project visible updatedSecond updatedMs recency '
  + 'attachedParent spawnParent spawnStatus readRevision unread pinned'

// Reuse just the two fixed column layouts. Version probes, data and
// group witnesses remain per request and per SQLite connection.
function indexLayout(rosterWitness) {
  // SQLite's -json repeats every key for every row. Keep the transport
  // small, especially while the renderer drains a cold burst of RPCs.
  // The explicit mapping is shared by both drivers and both witnesses.
  const columns = {
    id: 't.id', archived: 't.archived', kind: 't.thread_source', provider: 't.model_provider',
    project: 't.project_id', visible: "t.preview <> ''", updatedSecond: 't.updated_at',
    updatedMs: 't.updated_at_ms', recency: 't.recency_at_ms',
    ...(rosterWitness ? { rolloutPath: 't.rollout_path' } : {}),
    attachedParent: 't.attached_thread_parent_id', spawnParent: 'e.parent_thread_id', spawnStatus: 'e.status',
    readRevision: 'r.revision', unread: 'r.first_unread_turn IS NOT NULL', pinned: 't.is_pinned'
  }
  const keys = Object.keys(columns)
  const aliases = keys.map((_, i) => String.fromCharCode(97 + i))
  const select = keys.map((key, i) => columns[key] + ' AS ' + aliases[i]).join(', ')
  const source = `FROM threads AS t LEFT JOIN thread_spawn_edges AS e ON e.child_thread_id = t.id
      LEFT JOIN thread_read_receipts AS r ON r.thread_id = t.id
      ${rosterWitness ? "WHERE EXISTS (SELECT 1 FROM backfill_state WHERE id = 1 AND status = 'complete')" : ''}`
  const sql = `SELECT ${select} ${source} ORDER BY t.id LIMIT ${INVENTORY_INDEX_LIMIT + 1}`
  return { columns, keys, aliases, source, sql, direct: keys.join(' ') === INDEX_ORDER, idAlias: aliases[keys.indexOf('id')] }
}
const indexProjection = indexLayout(false)
const rosterProjection = indexLayout(true)

function sameIndexRow(row, raw) {
  return row.id === raw.a && row.archived === raw.b && row.kind === raw.c
    && row.provider === raw.d && row.project === raw.e && row.visible === raw.f
    && row.updatedSecond === raw.g && row.updatedMs === raw.h && row.recency === raw.i
    && row.attachedParent === raw.j && row.spawnParent === raw.k && row.spawnStatus === raw.l
    && row.readRevision === raw.m && row.unread === raw.n && row.pinned === raw.o
}

function hasIndexColumns(raw) {
  return Object.hasOwn(raw, 'a') && Object.hasOwn(raw, 'b') && Object.hasOwn(raw, 'c')
    && Object.hasOwn(raw, 'd') && Object.hasOwn(raw, 'e') && Object.hasOwn(raw, 'f')
    && Object.hasOwn(raw, 'g') && Object.hasOwn(raw, 'h') && Object.hasOwn(raw, 'i')
    && Object.hasOwn(raw, 'j') && Object.hasOwn(raw, 'k') && Object.hasOwn(raw, 'l')
    && Object.hasOwn(raw, 'm') && Object.hasOwn(raw, 'n') && Object.hasOwn(raw, 'o')
}

function indexValues(row) {
  return [row.id, row.archived, row.kind, row.provider, row.project, row.visible, row.updatedSecond,
    row.updatedMs, row.recency, row.attachedParent, row.spawnParent, row.spawnStatus,
    row.readRevision, row.unread, row.pinned]
}

// Use the SQL text verbatim after the initial full read. Different JSON
// escaping on the first comparison can only cause an extra group to return.
// A bounded full refresh remains independent of the digest comparison.
function inventoryGroup(rows, body) {
  // BoringSSL builds need not export SHA-3. An absent seed digest means
  // one extra group transfer, followed by exact SQL-generated digests.
  let digest
  try { digest = require('node:crypto').createHash('sha3-256').update(body, 'utf8').digest('hex') } catch {}
  return { rows, digest }
}

// Only syntax is reusable. Each SELECT seeks the boundaries again in its
// own snapshot so inserts, deletes and changes of parent cannot shift a slot.
function inventoryGroupPlan(small) {
  const { source, columns } = indexProjection
  const item = `SELECT t.id AS a, json_array(${Object.values(columns).join(',')}) AS item ${source}`
  const width = INDEX_GROUP_ROWS
  const limit = INVENTORY_INDEX_LIMIT / width
  // Count threads independently of joins. One extra joined row makes the
  // decoded length fail validation even for duplicates at the last boundary.
  // Separate the open-ended range to keep the upper index bound searchable.
  const body = upper => `(SELECT '[' || coalesce(group_concat(item ORDER BY a), '') || ']' FROM (
      ${item} WHERE t.id >= ranges.lo ${upper} ORDER BY t.id LIMIT ${width + 1}))`
  // Without an id index, repeated seeks become repeated table scans.
  // Check in the same snapshot, using the bounded window for that schema.
  const ranges = `seek(ok) AS MATERIALIZED (
      SELECT EXISTS (SELECT 1 FROM pragma_index_list('threads') AS ix
        JOIN pragma_index_xinfo(ix.name) AS col ON col.seqno = 0
        WHERE ix.partial = 0 AND ix."unique" = 1 AND col.name = 'id' AND col.coll = 'BINARY')),
    ranges(slot,lo,hi) AS (
      SELECT 0, (SELECT id FROM threads ORDER BY id LIMIT 1),
        (SELECT id FROM threads ORDER BY id LIMIT 1 OFFSET ${width}) WHERE (SELECT ok FROM seek)
      UNION ALL
      SELECT slot + 1, hi, CASE WHEN slot + 1 < ${limit} THEN
        (SELECT id FROM threads WHERE id >= ranges.hi ORDER BY id LIMIT 1 OFFSET ${width}) END
        FROM ranges WHERE hi IS NOT NULL AND slot < ${limit}),
    pages AS (
      SELECT slot, CASE WHEN lo IS NULL THEN 0 WHEN slot >= ${limit} THEN 1
        WHEN hi IS NULL THEN (SELECT count(*) FROM (SELECT id FROM threads WHERE id >= ranges.lo LIMIT ${width + 1}))
        ELSE ${width} END AS n,
        CASE WHEN lo IS NULL OR slot >= ${limit} THEN '[]'
          WHEN hi IS NULL THEN ${body('')} ELSE ${body('AND t.id < ranges.hi')} END AS body
        FROM ranges),`
  const take = small ? INVENTORY_INDEX_LIMIT + 1
    : `CASE WHEN (SELECT ok FROM seek) THEN 0 ELSE ${INVENTORY_INDEX_LIMIT + 1} END`
  return `${small ? '' : ranges}
    bounded AS (${item} ORDER BY t.id LIMIT ${take}),
    ranked AS (SELECT item, row_number() OVER (ORDER BY a) - 1 AS pos FROM bounded),
    packed AS ${small ? '' : 'MATERIALIZED'} (
      ${small ? '' : 'SELECT slot, n, body FROM pages UNION ALL'}
      SELECT pos / ${width} AS slot, count(*) AS n,
        '[' || group_concat(item ORDER BY pos) || ']' AS body FROM ranked GROUP BY slot),
    hashed AS ${small ? 'MATERIALIZED' : ''} (SELECT slot, n, body, sha3(body, 256) AS digest FROM packed)
    SELECT p.slot AS slot, p.n AS n, sum(p.n) OVER () AS total,
      CASE WHEN p.digest = prior.digest THEN NULL ELSE p.body END AS body,
      CASE WHEN p.digest = prior.digest THEN NULL ELSE hex(p.digest) END AS digest
      FROM hashed AS p LEFT JOIN prior ON prior.slot = p.slot ORDER BY p.slot`
}

// For a few groups the extra SQL preparation costs more than the window.
const MIN_SEEK_GROUPS = 16
const windowPlan = inventoryGroupPlan(true)
const seekPlan = inventoryGroupPlan(false)
function inventoryGroupQuery(groups) {
  const prior = groups.map(({ digest }, i) => digest ? `(${i},X'${digest}')` : `(${i},NULL)`).join(',')
  return `WITH prior(slot,digest) AS (VALUES ${prior}), ${groups.length < MIN_SEEK_GROUPS ? windowPlan : seekPlan}`
}

function mergeInventoryGroups(raw, base, keys) {
  const total = raw[0]?.total
  if (!Number.isInteger(total) || total < 1 || total > INVENTORY_INDEX_LIMIT
    || raw.length !== Math.ceil(total / INDEX_GROUP_ROWS)) return null
  const groups = []
  const changedIds = new Set()
  const removedIds = new Set()
  let rebuilt = false
  for (let i = 0; i < raw.length; i++) {
    const { slot, n, body } = raw[i]
    if (slot !== i || raw[i].total !== total || n !== Math.min(INDEX_GROUP_ROWS, total - i * INDEX_GROUP_ROWS)) return null
    if (body === null) {
      if (base.groups[i]?.rows.length !== n) return null
      groups.push(base.groups[i])
      continue
    }
    if (typeof body !== 'string') return null
    const batch = JSON.parse(body)
    if (!Array.isArray(batch) || batch.length !== n) return null
    const rows = []
    for (const values of batch) {
      if (!Array.isArray(values) || values.length !== keys.length
        || typeof values[0] !== 'string' || !NATIVE_THREAD_ID.test(values[0])
        || ![0, 1].includes(values[1])) return null
      const before = base.rows.get(values[0])
      if (before && keys.every((key, j) => before[key] === values[j])) rows.push(before)
      else {
        const row = {}
        for (let j = 0; j < keys.length; j++) row[keys[j]] = values[j]
        changedIds.add(row.id)
        rows.push(row)
      }
    }
    rebuilt = true
    const digest = raw[i].digest
    if (typeof digest !== 'string' || !/^[0-9a-f]{64}$/i.test(digest)) return null
    groups.push({ rows, digest })
  }
  let rows = base.rows
  if (rebuilt || total !== rows.size) {
    rows = new Map()
    for (const group of groups) {
      for (const row of group.rows) rows.set(row.id, row)
    }
    if (rows.size !== total) return null
    // A removed id must have belonged to a replaced or dropped group.
    for (let i = 0; i < base.groups.length; i++) {
      if (groups[i] === base.groups[i]) continue
      for (const row of base.groups[i].rows) if (!rows.has(row.id)) removedIds.add(row.id)
    }
  }
  return { groups, rows, delta: { baseRows: base.rows, changedIds, removedIds } }
}

function createCodexSubagentDiscovery(dependencies = {}) {
  const fs = dependencies.fs
  const path = dependencies.path
  const validThreadId = dependencies.validThreadId
  const readThread = typeof dependencies.readThread === 'function' ? dependencies.readThread : null
  const recordDiagnostic = typeof dependencies.record === 'function' ? dependencies.record : () => {}
  if (!fs || !path || typeof validThreadId !== 'function') {
    throw new TypeError('codex subagent discovery requires fs, path and validThreadId')
  }

  /** Cache verified metadata separately from admission to the current root set. */
  let verifiedRows = new Map()
  const threadSourceIdentities = new Map()
  const unretainedIdentityIds = new Set()
  const recoveryAttempts = new Map()
  const unretainedRecoveryIds = new Set()
  const recoveryRequests = new Map()
  const recoveryQueue = new Map()
  let activeRecoveryCount = 0
  let retainedThreadIds = new Set()
  let scopeGeneration = 0
  let recentRootRead = null
  let pendingInventoryRead = null
  const indexReader = createInventoryReader(dependencies.spawn, fs)
  const receiptBatch = new Map()
  let pendingReceipts = null
  let inventoryBaseline = null
  let inventorySequence = 0
  let retryGroupsAt = 0
  let rootProofCursor = 0
  let recoveryAttemptsSinceCoverage = 0
  let lastRecentRootReadAt = 0
  let attachedSideSample = null
  let attachedSideReadSequence = 0
  let spawnEdgeDatabase = null
  let spawnEdgeDatabaseGeneration = 0
  let spawnEdgeReadGeneration = 0

  function pruneThreadSourceIdentities() {
    while (unretainedIdentityIds.size > CODEX_THREAD_SOURCE_IDENTITY_CACHE_LIMIT) {
      const threadId = unretainedIdentityIds.values().next().value
      unretainedIdentityIds.delete(threadId)
      threadSourceIdentities.delete(threadId)
    }
  }

  function pruneThreadSourceRecoveryAttempts() {
    while (unretainedRecoveryIds.size > CODEX_THREAD_SOURCE_IDENTITY_CACHE_LIMIT) {
      const threadId = unretainedRecoveryIds.values().next().value
      unretainedRecoveryIds.delete(threadId)
      recoveryAttempts.delete(threadId)
    }
  }

  function codexRetainThreadIds(threadIds) {
    if (!Array.isArray(threadIds) && !(threadIds instanceof Set)) return null
    retainedThreadIds = new Set([...threadIds]
      .filter((threadId) => typeof threadId === 'string' && validThreadId(threadId))
      .map((threadId) => threadId.toLowerCase()))
    for (const threadId of threadSourceIdentities.keys()) {
      if (retainedThreadIds.has(threadId)) unretainedIdentityIds.delete(threadId)
      else unretainedIdentityIds.add(threadId)
    }
    for (const threadId of recoveryAttempts.keys()) {
      if (retainedThreadIds.has(threadId)) unretainedRecoveryIds.delete(threadId)
      else unretainedRecoveryIds.add(threadId)
    }
    pruneThreadSourceIdentities()
    pruneThreadSourceRecoveryAttempts()
    return {
      retainedCount: retainedThreadIds.size,
      identityCount: threadSourceIdentities.size,
      unretainedCount: unretainedIdentityIds.size
    }
  }

  function codexGetThreadSourceIdentity(threadId) {
    if (typeof threadId !== 'string' || !validThreadId(threadId)) return 'unknown'
    return threadSourceIdentities.get(threadId.toLowerCase()) || 'unknown'
  }

  function codexObserveThreadSourceIdentity(threadId, identity) {
    if (typeof threadId !== 'string' || !validThreadId(threadId)) return 'unknown'
    const id = threadId.toLowerCase()
    if (spawnEdgeDatabase && ['human', 'guardian_review'].includes(identity)) {
      spawnEdgeDatabase.evidence.delete(id)
      spawnEdgeDatabase.pending.delete(id)
    }
    if (['machine', 'human', 'guardian_review'].includes(identity)) threadSourceIdentities.set(id, identity)
    if (threadSourceIdentities.has(id) && !retainedThreadIds.has(id)) {
      unretainedIdentityIds.delete(id)
      unretainedIdentityIds.add(id)
    }
    pruneThreadSourceIdentities()
    return codexGetThreadSourceIdentity(id)
  }

  function codexIsInternalReviewThread(threadId) {
    return codexGetThreadSourceIdentity(threadId) === 'guardian_review'
  }

  function codexObserveThreadSourceKind(threadId, kind) {
    return codexObserveThreadSourceIdentity(threadId, kind) === 'guardian_review'
  }

  function codexObserveThreadRows(rows) {
    const internalIds = new Set()
    for (const value of Array.isArray(rows) ? rows : []) {
      const row = record(value)
      if (typeof row.id !== 'string' || !validThreadId(row.id)) continue
      const kind = codexThreadSourceKind(row.threadSource)
      if (codexObserveThreadSourceKind(row.id, kind)) internalIds.add(row.id.toLowerCase())
      else internalIds.delete(row.id.toLowerCase())
    }
    return [...internalIds]
  }

  function finishThreadSourceRecovery(request, identity) {
    if (recoveryRequests.get(request.threadId) === request) recoveryRequests.delete(request.threadId)
    request.resolve(identity)
  }

  async function readThreadSourceIdentity(request) {
    try {
      const response = await readThread(request.threadId)
      if (request.generation !== scopeGeneration) return
      const thread = record(record(response).thread)
      if (codexGetThreadSourceIdentity(request.threadId) === 'unknown'
        && typeof thread.id === 'string' && thread.id.toLowerCase() === request.threadId) {
        codexObserveThreadRows([thread])
      }
    } catch {} finally {
      activeRecoveryCount -= 1
      finishThreadSourceRecovery(request, request.generation === scopeGeneration
        ? codexGetThreadSourceIdentity(request.threadId) : 'unknown')
      queueMicrotask(drainThreadSourceRecoveryQueue)
    }
  }

  function drainThreadSourceRecoveryQueue() {
    while (activeRecoveryCount < CODEX_THREAD_SOURCE_RECOVERY_CONCURRENCY && recoveryQueue.size) {
      const request = recoveryQueue.values().next().value
      recoveryQueue.delete(request.threadId)
      if (request.generation !== scopeGeneration) {
        finishThreadSourceRecovery(request, 'unknown')
        continue
      }
      const identity = codexGetThreadSourceIdentity(request.threadId)
      const attempts = recoveryAttempts.get(request.threadId) || 0
      if (identity !== 'unknown' || attempts >= CODEX_THREAD_SOURCE_RECOVERY_ATTEMPT_LIMIT) {
        finishThreadSourceRecovery(request, identity)
        continue
      }
      recoveryAttempts.set(request.threadId, attempts + 1)
      if (!retainedThreadIds.has(request.threadId)) {
        unretainedRecoveryIds.delete(request.threadId)
        unretainedRecoveryIds.add(request.threadId)
      }
      pruneThreadSourceRecoveryAttempts()
      activeRecoveryCount += 1
      void readThreadSourceIdentity(request)
    }
  }

  function codexRecoverThreadSourceIdentity(threadId) {
    if (typeof threadId !== 'string' || !validThreadId(threadId)) return Promise.resolve('unknown')
    const id = threadId.toLowerCase()
    const pending = recoveryRequests.get(id)
    if (pending) return pending.promise
    const identity = codexGetThreadSourceIdentity(id)
    if (identity !== 'unknown' || !readThread
      || (recoveryAttempts.get(id) || 0) >= CODEX_THREAD_SOURCE_RECOVERY_ATTEMPT_LIMIT
      || (!retainedThreadIds.has(id) && recoveryQueue.size >= CODEX_THREAD_SOURCE_IDENTITY_CACHE_LIMIT)) {
      return Promise.resolve(identity)
    }
    let resolveRecovery
    const promise = new Promise((resolve) => { resolveRecovery = resolve })
    const request = { threadId: id, generation: scopeGeneration, promise, resolve: resolveRecovery }
    recoveryRequests.set(id, request)
    recoveryQueue.set(id, request)
    drainThreadSourceRecoveryQueue()
    return promise
  }

  function numericNameDescending(entries) {
    return entries
      .filter((name) => /^\d+$/.test(name))
      .sort((left, right) => Number(right) - Number(left))
  }

  function listDirectory(target) {
    try { return fs.readdirSync(target) } catch { return [] }
  }

  /** Newest day directories under `<root>/<yyyy>/<mm>/<dd>`, newest first. */
  function recentDayDirectories(root, maxDays) {
    const days = []
    for (const year of numericNameDescending(listDirectory(root))) {
      for (const month of numericNameDescending(listDirectory(path.join(root, year)))) {
        for (const day of numericNameDescending(listDirectory(path.join(root, year, month)))) {
          days.push(path.join(root, year, month, day))
          if (days.length >= maxDays) return days
        }
      }
    }
    return days
  }

  function codexRolloutFilenameThreadId(name) {
    const match = typeof name === 'string' ? ROLLOUT_BASENAME_PATTERN.exec(name) : null
    const threadId = match ? match[1].toLowerCase() : ''
    return validThreadId(threadId) ? threadId : ''
  }

  function recentRolloutCandidates(input) {
    const root = typeof input.root === 'string' ? input.root : ''
    const knownIds = input.knownIds instanceof Set ? input.knownIds : new Set()
    const nowMs = Number.isFinite(input.nowMs) ? input.nowMs : Date.now()
    const maxAgeMs = Number.isFinite(input.maxAgeMs) && input.maxAgeMs > 0
      ? input.maxAgeMs
      : CODEX_SUBAGENT_DISCOVERY_MAX_AGE_MS
    if (!root) return []
    // The age window can span at most one more local calendar day than it has whole days.
    const dayCount = Math.min(31, Math.ceil(maxAgeMs / (24 * 60 * 60 * 1000)) + 1)
    const newestByThreadId = new Map()
    for (const dayDirectory of recentDayDirectories(root, dayCount)) {
      for (const name of listDirectory(dayDirectory)) {
        const threadId = codexRolloutFilenameThreadId(name)
        if (!threadId || knownIds.has(threadId)) continue
        let mtimeMs = 0
        try { mtimeMs = fs.statSync(path.join(dayDirectory, name)).mtimeMs } catch { continue }
        if (!(mtimeMs > 0) || nowMs - mtimeMs > maxAgeMs) continue
        const previous = newestByThreadId.get(threadId)
        if (!previous || mtimeMs > previous.mtimeMs) newestByThreadId.set(threadId, { threadId, mtimeMs })
      }
    }
    return [...newestByThreadId.values()]
      .sort((left, right) => right.mtimeMs - left.mtimeMs)
  }

  function codexRecentRolloutThreadCandidates(input = {}) {
    const limit = Number.isInteger(input.limit) && input.limit > 0
      ? input.limit
      : CODEX_SUBAGENT_DISCOVERY_LIMIT
    return recentRolloutCandidates(input).slice(0, limit)
  }

  function codexInventoryDirectories(roots, indexedRows) {
    if (!roots?.length) return null
    try {
      const stamps = []
      const rolloutPaths = indexedRows ? new Map() : null
      const rolloutIds = indexedRows ? new Set() : null
      if (rolloutPaths && roots.length !== 2) return null
      const pending = roots.map((root, index) => ({ directory: root, depth: index === 0 ? 3 : 0, archived: index }))
      for (const { directory, depth, archived } of pending) {
        const stat = fs.lstatSync(directory)
        if (!stat.isDirectory() || stamps.length >= 1_024) return null
        stamps.push([directory, stat.dev, stat.ino, stat.mtimeMs])
        if (depth === 0 && !rolloutPaths) continue
        for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
          if (entry.isDirectory()) {
            if (depth > 0) pending.push({ directory: path.join(directory, entry.name), depth: depth - 1, archived })
            else if (rolloutPaths) return null
            continue
          }
          if (!rolloutPaths) continue
          if (entry.isSymbolicLink()) return null
          if (!entry.name.startsWith('rollout-')) continue
          const name = entry.name.replace(/\.zst$/, '')
          const threadId = codexRolloutFilenameThreadId(name)
          if (!entry.isFile() || !threadId || indexedRows.get(threadId)?.archived !== archived
            || rolloutPaths.size >= INVENTORY_INDEX_LIMIT) return null
          rolloutPaths.set(path.join(directory, name), threadId)
          rolloutIds.add(threadId)
        }
      }
      for (const threadId of rolloutIds || []) {
        const rolloutPath = indexedRows.get(threadId).rolloutPath
        if (typeof rolloutPath !== 'string' || rolloutPaths.get(rolloutPath.replace(/\.zst$/, '')) !== threadId) return null
      }
      return { stamps: stamps.sort((left, right) => left[0].localeCompare(right[0])), rolloutPaths }
    } catch {
      return null
    }
  }

  function nativeThreadIds(threadIds) {
    const ids = []
    const seen = new Set()
    for (const threadId of threadIds) {
      if (!NATIVE_THREAD_ID.test(threadId) || seen.has(threadId)) continue
      seen.add(threadId)
      ids.push(threadId)
    }
    return ids
  }

  async function readNativeSpawnParents(directory, threadIds, isCurrent, timeout) {
    const ids = nativeThreadIds(threadIds)
    if (!ids.length) return { outcome: 'read', parents: new Map(), retired: new Set() }
    const { outcome, value, issue } = await readNativeState(directory, async query => {
      const parents = new Map()
      const retired = new Set()
      for (let offset = 0; offset < ids.length; offset += SPAWN_PARENT_BATCH_SIZE) {
        if (!isCurrent()) throw new Error('codex spawn lookup superseded')
        const batch = ids.slice(offset, offset + SPAWN_PARENT_BATCH_SIZE)
        for (const id of batch) parents.set(id, null)
        const values = batch.map(id => `('${id}')`).join(',')
        const rows = await query(`SELECT child.id, edge.parent_thread_id AS parent,
            child.archived AS childArchived, parent.archived AS parentArchived
          FROM (VALUES ${values}) AS wanted
          JOIN threads AS child ON child.id = wanted.column1
          LEFT JOIN thread_spawn_edges AS edge ON edge.child_thread_id = child.id
          LEFT JOIN threads AS parent ON parent.id = edge.parent_thread_id
          WHERE child.thread_source = 'subagent'`, timeout)
        for (const { id, parent, childArchived, parentArchived } of rows) {
          if (!parents.has(id) || retired.has(id)) continue
          if (childArchived === 1 || parentArchived === 1) {
            retired.add(id)
            parents.set(id, null)
            continue
          }
          if (parent == null) continue
          if (parentArchived === null || !NATIVE_THREAD_ID.test(parent) || id === parent) {
            parents.set(id, '')
            continue
          }
          const previous = parents.get(id)
          parents.set(id, previous == null || previous === parent ? parent : '')
        }
      }
      return { parents, retired }
    }, 128 * 1024)
    return outcome === 'read' && value ? { outcome, ...value } : { outcome: 'unavailable', issue }
  }

  // The index and thread/read may agree on the original parent even after
  // delegation. Bracket targeted admission with current, read-only edges.
  async function codexTargetedSpawnEdges(directory, ids, isCurrent, timeout) {
    const generation = scopeGeneration
    const current = () => generation === scopeGeneration && isCurrent()
    try {
      if (!directory || !current()) return null
      const file = nativeStateFile(directory)
      const database = file && spawnDatabaseIdentity(file)
      if (!database) return null
      const result = await readNativeSpawnParents(directory, ids, current, timeout)
      if (result.outcome !== 'read' || !current() || nativeStateFile(directory) !== file
        || spawnDatabaseIdentity(file) !== database) return null
      return { file, database, parents: result.parents }
    } catch { return null }
  }

  // Only sibling admissions already waiting on the same recovery may share
  // the first SELECT. Forget the group before I/O. The closing read above
  // must always acquire independent evidence, even for an identical ID set.
  const initialSpawnReads = new WeakMap()
  function initialSpawnParent(directory, id, isCurrent, proofs) {
    if (process.env?.EYPC_RESOURCE_SQL === '0') return codexTargetedSpawnEdges(directory, [id], isCurrent)
    if (!directory || typeof id !== 'string' || !NATIVE_THREAD_ID.test(id) || !isCurrent()) return null
    const file = nativeStateFile(directory)
    const database = file && spawnDatabaseIdentity(file)
    if (!database) return null
    const generation = scopeGeneration
    let group = initialSpawnReads.get(proofs)
    if (!group || group.directory !== directory || group.generation !== generation
      || group.file !== file || group.database !== database || group.members.length >= 4) {
      group = { directory, generation, file, database, members: [], deadline: performance.now() + 1_500 }
      initialSpawnReads.set(proofs, group)
      group.read = Promise.resolve().then(async () => {
        if (initialSpawnReads.get(proofs) === group) initialSpawnReads.delete(proofs)
        const current = () => generation === scopeGeneration && nativeStateFile(directory) === file
          && spawnDatabaseIdentity(file) === database
        if (!current()) return null
        const ids = group.members.filter(member => member.isCurrent()).map(member => member.id)
        const remaining = Math.ceil(group.deadline - performance.now())
        if (!ids.length || remaining <= 0) return null
        const result = await readNativeSpawnParents(directory, ids, () => generation === scopeGeneration, remaining)
        if (!current()) return null
        if (result.outcome === 'read') {
          if (ids.length > 1) usage.count('mergedSql', ids.length - 1)
          return { file, database, parents: result.parents }
        }
        // A malformed/oversize response must not poison otherwise healthy
        // siblings. Do not fan out on busy, cancellation or timeout.
        if (ids.length > 1 && ['invalid-result', 'buffer-limit'].includes(result.issue)) return { retry: true }
        return null
      })
    }
    group.members.push({ id, isCurrent })
    return group.read.then(result => {
      if (generation !== scopeGeneration || !isCurrent()) return null
      if (!result?.retry) return result
      const remaining = Math.ceil(group.deadline - performance.now())
      if (remaining <= 0 || nativeStateFile(directory) !== file || spawnDatabaseIdentity(file) !== database) return null
      return codexTargetedSpawnEdges(directory, [id], isCurrent, remaining)
    })
  }

  async function codexTargetedSpawnMember(row, directory, isCurrent, proofs, mayBatch = true) {
    if (row.archived || row.ephemeral || row.attachedToThreadId
      || codexThreadSourceKind(row.threadSource) !== 'machine') return null
    const generation = scopeGeneration
    let edge
    try {
      edge = mayBatch
        ? await initialSpawnParent(directory, row.id, isCurrent, proofs)
        : await codexTargetedSpawnEdges(directory, [row.id], isCurrent)
    } catch { return null }
    const parent = edge?.parents.get(row.id)
    if (!parent || generation !== scopeGeneration || !isCurrent()) return null
    const verified = parent === row.parentThreadId
      ? row : await codexVerifyCurrentSpawnParent(row, parent, directory, isCurrent)
    if (!verified || generation !== scopeGeneration || !isCurrent()) return null
    proofs.set(row.id, { file: edge.file, database: edge.database, parent })
    return verified
  }

  // A dirty member may already be present in the full scan through a
  // thread/read recovery. Keep it out of the root set until the same native
  // parent check used by file discovery has admitted it exactly once.
  function codexPartitionSpawnRows(rows, index, held) {
    if (!index?.complete) return rows
    return rows.filter(row => {
      const native = index.rows.get(row.id)
      if (!native?.spawnParent || native.attachedParent || row.attachedToThreadId
        || native.kind !== 'subagent' && codexThreadSourceKind(row.threadSource) !== 'machine') return true
      if (!native.archived) held.add(row.id)
      return false
    })
  }

  // Start only independently identified, idle user roots while the child
  // roster is in flight. No membership or Turn cache is published here.
  // Close the queue at discovery completion, then drain the bounded workers
  // before starting the regular readers. Failures use their normal path.
  function codexOverlapInventoryRoots({ rows, listed, archived, attached, index, limit,
    isCurrent, eligible, snapshot, readTurn, readGoal }) {
    const turns = new Map()
    const stats = { candidates: 0, turnReads: 0, turnUsed: 0, goalReads: 0, failures: 0, drainMs: 0 }
    const candidates = []
    for (const row of rows) {
      const native = index.rows.get(row.id)
      if (native?.kind !== 'user' || native.archived !== 0 || native.spawnParent || native.attachedParent
        || !listed.has(row.id) || archived.has(row.id) || attached.parents.has(row.id)
        || row.threadSource !== 'user' || row.attachmentReadFailed || row.ephemeral || row.codexhostExternal
        || row.parentThreadId || row.attachedToThreadId || row.forkedFromId || row.archived
        || !['notLoaded', 'idle'].includes(row.status?.type) || row.status.activeFlags?.length
        || !eligible(row)) continue
      candidates.push(row)
    }
    stats.candidates = candidates.length
    let closed = false
    let next = 0
    const workers = Array.from({ length: Math.min(limit, candidates.length) }, async () => {
      while (!closed && isCurrent() && next < candidates.length) {
        const row = candidates[next++]
        try {
          const sample = snapshot(row)
          if (!sample?.proof || !sample.current()) continue
          const observation = {}
          const [page, goal] = await Promise.allSettled([
            Promise.resolve().then(() => readTurn(row.id, observation, sample.current)),
            Promise.resolve().then(() => readGoal(row.id, () => { stats.goalReads++ }))
          ])
          if (goal.status === 'rejected') stats.failures++
          if (page.status !== 'fulfilled' || !Array.isArray(page.value?.data)) {
            stats.failures++
            continue
          }
          stats.turnReads++
          if (!sample.current()) continue
          turns.set(row.id, { ...sample, observation, result: page.value, used: () => { stats.turnUsed++ } })
        } catch { stats.failures++ }
      }
    })
    const drained = Promise.allSettled(workers)
    return { turns, stats, async close() {
      closed = true
      const at = Date.now()
      await drained
      stats.drainMs = Date.now() - at
    } }
  }

  async function codexSpawnScanCurrent(proof, isCurrent) {
    if (!proof.parents?.size) return true
    const latest = await codexTargetedSpawnEdges(proof.directory, [...proof.parents.keys()], isCurrent)
    proof.check = !latest ? 'unavailable'
      : latest.file !== proof.file || latest.database !== proof.database ? 'database-changed'
      : [...proof.parents].some(([id, parent]) => latest.parents.get(id) !== parent) ? 'parent-changed' : 'verified'
    return proof.check === 'verified'
  }

  // thread/read can retain the spawning parent's id after a later delegation.
  // Only a filtered, indexed direct-child result bracketed by the same native
  // edge may change that id. Never infer a parent from a title or directory.
  async function codexVerifyCurrentSpawnParent(thread, parent, directory, isCurrent) {
    const id = thread?.id
    if (!dependencies.listDirectChild || !directory || !validThreadId(id) || !validThreadId(parent)
      || !validThreadId(thread.parentThreadId) || id === parent || id === thread.parentThreadId
      || thread.attachedToThreadId || thread.ephemeral || thread.archived || codexThreadSourceKind(thread.threadSource) !== 'machine'
      || !['notLoaded', 'idle'].includes(thread.status?.type) || thread.status.activeFlags?.length
      || !isCurrent()) return null
    const generation = scopeGeneration
    const current = () => generation === scopeGeneration && isCurrent()
    try {
      const file = nativeStateFile(directory)
      const database = file && spawnDatabaseIdentity(file)
      if (!database) return null
      const page = await dependencies.listDirectChild({
        parentThreadId: parent, includedThreadIds: [id], sourceKinds: ['subAgentThreadSpawn', 'subAgent'],
        archived: false, modelProviders: [], useStateDbOnly: true, limit: 100
      }, current)
      // Older servers accept includedThreadIds but still return siblings.
      // Only the requested child may corroborate its own incoming edge.
      if (!current() || !Array.isArray(page?.data)) return null
      const matches = page.data.filter(row => row?.id === id)
      if (matches.length !== 1) return null
      const row = matches[0]
      if (row.parentThreadId !== parent || row.attachedToThreadId || row.ephemeral || row.archived
        || row.status?.type === 'active' || row.status?.activeFlags?.length
        || row.threadSource != null && codexThreadSourceKind(row.threadSource) !== 'machine') return null
      const check = await readNativeSpawnParents(directory, [id], current)
      if (!current() || check.outcome !== 'read' || check.parents.get(id) !== parent || check.retired.has(id)
        || nativeStateFile(directory) !== file || spawnDatabaseIdentity(file) !== database) return null
      return { ...thread, parentThreadId: parent }
    } catch { return null }
  }

  function rootedSpawnCandidates(parents, knownIds) {
    const reachable = new Set(knownIds)
    const children = new Map()
    for (const [child, parent] of parents) {
      if (!parent) continue
      if (!children.has(parent)) children.set(parent, [])
      children.get(parent).push(child)
    }
    for (const parent of reachable) {
      for (const child of children.get(parent) || []) reachable.add(child)
    }
    return reachable
  }

  /**
   * Verified subagent rows for one scan. The rollout walk keeps its existing
   * relation-less probe budget. Native metadata covers that probe and members
   * already held from a spawn edge: lookup failure keeps the verified parent,
   * while a complete miss, archive, or confirmed reparent removes or rereads
   * it. Source and the returned row still come from scoped `thread/read`.
   */
  async function codexDiscoverSubagentThreadRows(input = {}) {
    const generation = scopeGeneration
    const isCurrent = () => generation === scopeGeneration && input.isCurrent?.() !== false
    if (!isCurrent()) return []
    const rows = Array.isArray(input.rows) ? input.rows : []
    // Retain the referenced set once for the batch. Nested targeted reads
    // still refresh it, and an internal review is revoked immediately.
    dependencies.retainMembership?.()
    codexObserveThreadRows(rows)
    if (!readThread) return []
    const archived = input.archivedThreadIds instanceof Set ? input.archivedThreadIds : new Set()
    const knownIds = new Set(rows.map(row => record(row).id).filter(id => validThreadId(id) && !archived.has(id)))
    for (const threadId of archived) {
      const entry = verifiedRows.get(threadId)
      if (entry?.row) verifiedRows.set(threadId, { mtimeMs: entry.mtimeMs, row: null, detached: true })
    }
    const recent = recentRolloutCandidates({
      root: input.root,
      knownIds: new Set([...knownIds, ...archived]),
      nowMs: input.nowMs
    })
    const candidates = recent.slice(0, CODEX_SUBAGENT_DISCOVERY_LIMIT)
    const included = new Set(candidates.map(candidate => candidate.threadId))
    const heldIds = new Set(nativeThreadIds(input.knownSideIds || []).filter(id =>
      !archived.has(id) && !knownIds.has(id) && codexGetThreadSourceIdentity(id) !== 'guardian_review'))
    for (const [threadId, entry] of verifiedRows) {
      if (!entry?.nativeParent || entry.detached || !entry.row || archived.has(threadId) || knownIds.has(threadId)) continue
      if (codexThreadSourceKind(entry.row.threadSource) !== 'machine' || !NATIVE_THREAD_ID.test(threadId)) continue
      heldIds.add(threadId)
    }
    let native = { outcome: 'skipped' }
    if (input.directory && knownIds.size && (recent.length || heldIds.size)) {
      if (input.proof) {
        try {
          const file = nativeStateFile(input.directory)
          Object.assign(input.proof, { file, directory: input.directory,
            database: file && spawnDatabaseIdentity(file), parents: new Map() })
        } catch { /* the bounded metadata read below handles a missing database */ }
      }
      native = await readNativeSpawnParents(input.directory, [...recent.map(candidate => candidate.threadId), ...heldIds], isCurrent)
      if (!isCurrent()) return []
    }
    const nativeFacts = threadId => {
      if (native.outcome !== 'read' || !native.parents.has(threadId)) return { state: 'unknown' }
      if (native.retired.has(threadId)) return { state: 'archived' }
      const parent = native.parents.get(threadId)
      if (parent === '') return { state: 'conflict' }
      return parent ? { state: 'parent', parent } : { state: 'absent' }
    }
    const detachVerified = (threadId, mtimeMs) => {
      const previous = verifiedRows.get(threadId)
      verifiedRows.set(threadId, { mtimeMs: mtimeMs || previous?.mtimeMs || 0, row: null, detached: true })
    }
    if (native.outcome === 'read') {
      const linked = new Map([...native.parents].filter(([, parent]) => parent))
      const reachable = rootedSpawnCandidates(linked, knownIds)
      for (const candidate of recent.slice(CODEX_SUBAGENT_DISCOVERY_LIMIT)) {
        if (!reachable.has(candidate.threadId) || included.has(candidate.threadId)) continue
        candidates.push(candidate)
        included.add(candidate.threadId)
      }
      for (const threadId of heldIds) {
        const entry = verifiedRows.get(threadId)
        const parent = native.parents.get(threadId)
        if (parent && reachable.has(threadId)) {
          if (!included.has(threadId)) {
            candidates.push({ threadId, mtimeMs: entry?.mtimeMs || 0 })
            included.add(threadId)
          }
          continue
        }
        detachVerified(threadId, entry?.mtimeMs)
      }
    } else if (native.outcome === 'unavailable') {
      const freshMtime = new Map(recent.map(candidate => [candidate.threadId, candidate.mtimeMs]))
      for (const threadId of heldIds) {
        if (included.has(threadId)) continue
        const entry = verifiedRows.get(threadId)
        if (!entry?.row) continue
        candidates.push({ threadId, mtimeMs: freshMtime.get(threadId) || entry.mtimeMs })
        included.add(threadId)
      }
    }
    const discovered = []
    const verified = new Array(candidates.length)
    const seenThisScan = new Set(included)
    let nextCandidate = 0
    let readCount = 0
    await Promise.all(Array.from({ length: Math.min(candidates.length, CODEX_THREAD_SOURCE_RECOVERY_CONCURRENCY) }, async () => {
      while (isCurrent() && nextCandidate < candidates.length) {
        const index = nextCandidate++
        const { threadId, mtimeMs } = candidates[index]
        const facts = nativeFacts(threadId)
        const cached = verifiedRows.get(threadId)
        if (facts.state === 'archived' || facts.state === 'conflict') {
          detachVerified(threadId, mtimeMs)
          continue
        }
        const sameNativeParent = facts.state !== 'parent'
          || cached?.row?.parentThreadId === facts.parent && codexThreadSourceKind(cached.row.threadSource) === 'machine'
        if (cached?.detached && facts.state !== 'parent') {
          verified[index] = null
          continue
        }
        if (facts.state === 'absent' && cached?.nativeParent && cached.row
          && codexThreadSourceKind(cached.row.threadSource) === 'machine') {
          detachVerified(threadId, mtimeMs)
          verified[index] = null
          continue
        }
        if (cached?.mtimeMs === mtimeMs && sameNativeParent && !cached.detached) {
          if (facts.state === 'parent' && cached.row && cached.nativeParent !== facts.parent) {
            verifiedRows.set(threadId, { ...cached, nativeParent: facts.parent })
          }
          verified[index] = cached.row
          continue
        }
        try {
          readCount += 1
          let thread = record(record(await readThread(threadId, isCurrent, true)).thread)
          if (!isCurrent()) return
          if (thread.id !== threadId) throw new Error('codex member metadata unavailable')
          for (const internalId of codexObserveThreadRows([thread])) dependencies.rejectInternal?.(internalId)
          if (facts.state === 'parent' && thread.parentThreadId !== facts.parent) {
            thread = await codexVerifyCurrentSpawnParent(thread, facts.parent, input.directory, isCurrent)
            if (!isCurrent()) return
          }
          const matchesNative = facts.state !== 'parent'
            || thread?.parentThreadId === facts.parent && codexThreadSourceKind(thread.threadSource) === 'machine'
          if (!matchesNative) {
            if (cached?.row) detachVerified(threadId, cached.mtimeMs)
            continue
          }
          const validParent = validThreadId(thread.parentThreadId) && thread.parentThreadId !== thread.id
          const row = validParent ? thread : null
          const rememberedParent = facts.state === 'parent'
            ? facts.parent
            : cached?.nativeParent && cached.nativeParent === row?.parentThreadId ? cached.nativeParent : undefined
          verifiedRows.set(threadId, { mtimeMs, row, ...(row && rememberedParent ? { nativeParent: rememberedParent } : {}) })
          verified[index] = row
        } catch {
          if (!isCurrent()) return
          if (facts.state === 'parent' && cached?.row?.parentThreadId !== facts.parent) {
            detachVerified(threadId, cached?.mtimeMs)
            continue
          }
          if (cached?.row && !cached.detached) verified[index] = cached.row
        }
      }
    }))
    if (!isCurrent()) return []
    const pending = new Map(verified.filter(Boolean).map(thread => [thread.id, thread]))
    let advanced = true
    while (advanced) {
      advanced = false
      for (const [threadId, thread] of pending) {
        if (!knownIds.has(thread.parentThreadId)) continue
        knownIds.add(threadId)
        if (input.proof?.database && native.parents?.get(threadId) === thread.parentThreadId) {
          input.proof.parents.set(threadId, thread.parentThreadId)
        }
        discovered.push(thread)
        pending.delete(threadId)
        advanced = true
      }
    }
    if (verifiedRows.size > CODEX_SUBAGENT_DISCOVERY_CACHE_LIMIT) {
      for (const threadId of [...verifiedRows.keys()]) {
        if (!seenThisScan.has(threadId)) verifiedRows.delete(threadId)
      }
    }
    if (readCount || discovered.length) {
      recordDiagnostic({
        level: 'debug',
        scope: 'task-recovery',
        event: 'subagent-discovery',
        outcome: discovered.length ? 'discovered' : 'none-linkable',
        cache: 'provider-direct',
        count: discovered.length,
        details: { candidateCount: candidates.length, nativeCandidateCount: Math.max(0, candidates.length - CODEX_SUBAGENT_DISCOVERY_LIMIT), readCount }
      })
    }
    return discovered
  }

  function codexResetSubagentDiscovery(options = {}) {
    scopeGeneration += 1
    pendingInventoryRead = null
    pendingReceipts = null
    indexReader.close()
    inventoryBaseline = null
    retryGroupsAt = 0
    rootProofCursor = 0
    recoveryAttemptsSinceCoverage = 0
    recentRootRead = null
    lastRecentRootReadAt = 0
    verifiedRows = new Map()
    attachedSideSample = null
    spawnEdgeDatabase = null
    if (options.preserveIdentities !== true) {
      threadSourceIdentities.clear()
      unretainedIdentityIds.clear()
      retainedThreadIds.clear()
    }
    recoveryAttempts.clear()
    unretainedRecoveryIds.clear()
    for (const request of recoveryRequests.values()) request.resolve('unknown')
    recoveryRequests.clear()
    recoveryQueue.clear()
  }

  function codexIsMachineRunThread(threadId) {
    const identity = codexGetThreadSourceIdentity(threadId)
    return identity === 'machine' || identity === 'guardian_review'
  }

  function nativeStateFile(directory) {
    const name = fs.readdirSync(directory)
      .filter((entry) => /^state_[1-9]\d*\.sqlite$/.test(entry))
      .sort((left, right) => Number.parseInt(right.slice(6), 10) - Number.parseInt(left.slice(6), 10))[0]
    return name ? path.join(directory, name) : ''
  }

  async function readNativeState(directory, operation, maxBuffer, observation) {
    let database
    let driver = ''
    try {
      const databaseFile = nativeStateFile(directory)
      if (!databaseFile) return { outcome: 'database-missing', value: null }
      const bin = resolveSqliteBin(fs, dependencies.sqliteBin)
      const execFile = bin && (dependencies.execFile || require('node:child_process').execFile)
      const query = bin
        ? (sql, timeout = 1_500, version) => querySqliteCli({ execFile },
          bin, databaseFile, sql, { timeout, maxBuffer, observation, version, batch: version ? receiptBatch : null })
        : (sql) => {
            const DatabaseSync = dependencies.DatabaseSync || require('node:sqlite').DatabaseSync
            database ||= new DatabaseSync(databaseFile, { readOnly: true })
            return database.prepare(sql).all()
          }
      driver = bin ? 'cli' : 'builtin'
      return { outcome: 'read', driver, value: await operation(query, databaseFile, driver, bin) }
    } catch (error) {
      // Never forward the SQLite exception. A CLI error may include the SQL
      // and the local database path. A cancellation alone is not a timeout.
      const issue = error?.code === 'ETIMEDOUT' ? 'timeout'
        : error?.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' ? 'buffer-limit'
        : error?.killed || error?.signal ? 'query-killed'
        : error?.code === 'SQLITE_BUSY' || error?.errcode === 5 ? 'busy'
        : error?.code === 'SQLITE_LOCKED' || error?.errcode === 6 ? 'locked'
        : error instanceof SyntaxError ? 'invalid-result' : 'read-error'
      return { outcome: 'unavailable', driver, issue, value: null }
    } finally {
      try { database?.close() } catch {}
    }
  }

  async function codexReadAttachedSides(directory, isCurrent) {
    const generation = scopeGeneration
    const readSequence = ++attachedSideReadSequence
    const requestedAt = Date.now()
    const maxBuffer = 1024 * 1024
    const { value } = await readNativeState(directory, async (query, file, driver, bin) => {
      const deadline = Date.now() + 1500
      let database
      const pending = driver === 'cli' && indexReader.readAttached(bin, file, identity => {
        try { database = spawnDatabaseIdentity(file) } catch { return false }
        return database === identity
      }, deadline, maxBuffer)
      const stable = () => !pending || (generation === scopeGeneration && isCurrent?.() !== false
        && nativeStateFile(directory) === file && spawnDatabaseIdentity(file) === database)
      let rows, readsAvailable = true
      try {
        // A pipe failure alone is not evidence that receipts are unavailable.
        rows = await (pending ? pending.catch(error => {
          const remaining = deadline - Date.now()
          if (error.code === 'ETIMEDOUT' || remaining <= 0 || !stable()) throw error
          return query(ATTACHED_SIDES_SQL, remaining)
        }) : query(ATTACHED_SIDES_SQL))
      } catch (error) {
        if (error?.code === 'ETIMEDOUT' || !stable()) return null
        const remaining = deadline - Date.now()
        if (remaining <= 0) return null
        rows = await query(`SELECT id, attached_thread_parent_id AS parent, archived
          FROM threads WHERE thread_source = 'user' AND attached_thread_parent_id IS NOT NULL ORDER BY id`, remaining)
        readsAvailable = false
      }
      return stable() ? { rows, readsAvailable } : null
    }, maxBuffer)
    if (generation !== scopeGeneration || isCurrent?.() === false) return null
    const previous = attachedSideSample?.directory === directory ? attachedSideSample : null
    if (!value || previous?.readSequence > readSequence) {
      return previous ? { ...previous, verified: false, changed: false, changedReadIds: [] } : null
    }
    const parents = new Map()
    const retired = new Set()
    for (const { id, parent, archived } of value.rows) {
      if (!NATIVE_THREAD_ID.test(id) || !NATIVE_THREAD_ID.test(parent) || id === parent) continue
      if (archived === 1) retired.add(id)
      else if (archived === 0) parents.set(id, parent)
    }
    const changed = parents.size !== (previous?.parents.size || 0)
      || [...parents].some(([id, parent]) => previous?.parents.get(id) !== parent)
      || retired.size !== (previous?.retired.size || 0)
      || [...retired].some(id => !previous?.retired.has(id))
    const receipts = new Map()
    for (const { id, turnId, unread } of value.rows) {
      if (!parents.has(id)) continue
      if (typeof turnId === 'string' && turnId && turnId.length <= 200 && (unread === 0 || unread === 1)) {
        const priorReceipt = previous?.parents.get(id) === parents.get(id) && previous.receipts.get(id)
        receipts.set(id, priorReceipt?.turnId === turnId && priorReceipt.unread === (unread === 1)
          ? priorReceipt : { turnId, unread: unread === 1, requestedAt })
      } else if (!value.readsAvailable && previous?.parents.get(id) === parents.get(id) && previous.receipts.has(id)) {
        receipts.set(id, previous.receipts.get(id))
      }
    }
    const changedReadIds = [...new Set([...receipts.keys(), ...(previous?.receipts.keys() || [])])].filter(id => {
      const before = previous?.receipts.get(id)
      const after = receipts.get(id)
      return before?.turnId !== after?.turnId || before?.unread !== after?.unread
    })
    attachedSideSample = { directory, readSequence, parents, retired, receipts,
      topologyRevision: changed ? readSequence : previous?.topologyRevision || 0 }
    return { ...attachedSideSample, verified: true, changed, changedReadIds }
  }

  function codexCurrentAttachedSides(directory) {
    return attachedSideSample?.directory === directory ? attachedSideSample : null
  }

  // The receipt driver already dispatches on the next microtask. Include
  // sibling root ids only until that same boundary, never an in-flight read.
  // The per-caller scope check and requested-id filter remain independent.
  // The caller schedules at most four groups of four targets per drain.
  function queueReceipts(query, ids, source, stable) {
    const { directory, file, bin, version, identity } = source
    const driver = dependencies.execFile
    let batch = pendingReceipts
    if (batch && batch.directory === directory && batch.file === file && batch.bin === bin
      && batch.version === version && batch.driver === driver
      && (batch.ids.size + ids.length <= 16 || ids.every(id => batch.ids.has(id)))) {
      for (const id of ids) batch.ids.add(id)
      usage.count('mergedSql')
    } else {
      batch = pendingReceipts = { directory, file, bin, version, driver, ids: new Set(ids) }
      batch.read = Promise.resolve().then(() => {
        if (pendingReceipts === batch) pendingReceipts = null
        batch.deadline = Date.now() + 1500
        if (!stable()) return null
        const receiptIds = [...batch.ids]
        const pending = indexReader.read({ bin, file, database: identity, receiptIds, deadline: batch.deadline })
        // Busy or disabled readers fall through in this very microtask.
        // A failed pipe gets only the remainder of the original budget.
        const independent = () => {
          const remaining = batch.deadline - Date.now()
          return remaining > 0 ? query(completionSql(receiptIds), remaining) : null
        }
        if (!pending) return independent()
        return pending.then(result => result ? result.rows : stable() ? independent() : null)
      })
    }
    return batch.read.catch(error => {
      // A malformed or oversized sibling must not suppress a healthy root.
      const remaining = batch.deadline - Date.now()
      if (batch.ids.size === ids.length || remaining <= 0
        || (error?.code !== 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' && !(error instanceof SyntaxError))) throw error
      return stable() ? query(completionSql(ids), remaining) : null
    })
  }

  async function codexReadRootCompletionReceipts(directory, threadIds, isCurrent) {
    const generation = scopeGeneration
    const ids = [...new Set(threadIds.filter(id => typeof id === 'string' && NATIVE_THREAD_ID.test(id)))].slice(0, SPAWN_EDGE_BATCH_SIZE)
    if (!ids.length) return new Map()
    const requestedAt = Date.now()
    const { value } = await readNativeState(directory, async (query, file, driver, bin) => {
      const identity = spawnDatabaseIdentity(file)
      if (!identity) return null
      const version = `${generation}:${identity}`
      const stable = () => generation === scopeGeneration && nativeStateFile(directory) === file
        && spawnDatabaseIdentity(file) === identity
      const rows = await (driver === 'cli' && ids.length <= 4 && process.env?.EYPC_RESOURCE_SQL !== '0'
        ? queueReceipts(query, ids, { directory, file, bin, version, identity }, stable)
        : query(completionSql(ids), 1500, version))
      return stable() ? rows : null
    }, 64 * 1024)
    if (!value || generation !== scopeGeneration || isCurrent?.() === false) return null
    const requested = new Set(ids)
    return new Map(value.filter(({ id, turnId, unread }) =>
      requested.has(id) && typeof turnId === 'string' && turnId.length > 0 && turnId.length <= 200
      && (unread === 0 || unread === 1)
    ).map(({ id, turnId, unread }) => [id, { turnId, unread: unread === 1, requestedAt }]))
  }

  // The full index can take several hundred milliseconds to reach a changed
  // root. This bounded wake only names candidates for the regular RPC checks.
  // It never advances the index or decides membership, activity or unread.
  async function codexRecentRootWakes(directory, baseline, isCurrent) {
    const now = Date.now()
    if (recentRootRead || now - lastRecentRootReadAt < 160) return []
    const generation = scopeGeneration
    lastRecentRootReadAt = now
    const operation = readNativeState(directory, async (query, file, driver) => {
      const stat = fs.statSync(file)
      const identity = `${file}\0${stat.dev}\0${stat.ino}`
      if (baseline && baseline.identity !== identity) return []
      const cutoff = now - 5000
      const sql = `WITH updated AS (
          SELECT id FROM threads WHERE updated_at_ms >= ${cutoff} ORDER BY updated_at_ms DESC LIMIT 8
        ), recent AS (
          SELECT id FROM threads WHERE recency_at_ms >= ${cutoff} ORDER BY recency_at_ms DESC LIMIT 8
        )
        SELECT id, updated_at_ms AS updatedMs, recency_at_ms AS recency FROM threads
        WHERE id IN (SELECT id FROM updated UNION SELECT id FROM recent)
          AND archived = 0 AND thread_source IN ('user','agent_created_thread') AND attached_thread_parent_id IS NULL
          AND NOT EXISTS (SELECT 1 FROM thread_spawn_edges AS edge WHERE edge.child_thread_id = threads.id)
        ORDER BY max(coalesce(updated_at_ms,0),coalesce(recency_at_ms,0)) DESC`
      usage.count('recentReads')
      const shared = driver === 'cli' && baseline?.complete && await indexReader.read({
        bin: resolveSqliteBin(fs, dependencies.sqliteBin), file, database: spawnDatabaseIdentity(file),
        sql, deadline: now + 1500, max: 32 * 1024
      })
      if (generation !== scopeGeneration || isCurrent?.() === false) return []
      const remaining = 1500 - (Date.now() - now)
      if (remaining <= 0) return []
      const rows = shared?.rows || await query(sql, remaining)
      const after = fs.statSync(file)
      if (stat.dev !== after.dev || stat.ino !== after.ino) return []
      return rows.filter(row => {
        if (!NATIVE_THREAD_ID.test(row.id)) return false
        const before = baseline?.rows.get(row.id)
        return !before || row.updatedMs > before.updatedMs || row.recency > before.recency
      }).map(row => row.id)
    }, 32 * 1024)
    recentRootRead = operation
    try {
      const { value } = await operation
      return generation === scopeGeneration && isCurrent() && value ? value : []
    } finally {
      if (recentRootRead === operation) recentRootRead = null
    }
  }

  // A full scan can join an already pending index read. A WAL notification
  // always gets its own fresh read, as do the two independent roster witnesses.
  async function codexReadInventoryIndex(directory, isCurrent, options = {}) {
    const { rosterWitness = false, joinPending = false, observation } = options
    const generation = scopeGeneration
    const startedAt = Date.now()
    const enabled = typeof process !== 'undefined' && process.env?.EYPC_RESOURCE_INDEX !== '0'
    if (!enabled) {
      indexReader.close()
      inventoryBaseline = null
      retryGroupsAt = 0
    }
    // Bind a caller-supplied baseline by reference, including an explicit
    // null on loss of coverage. Never chain previous samples through delta.
    const base = enabled && !rosterWitness && !options.forceFull && startedAt >= retryGroupsAt
      && (!Object.hasOwn(options, 'previous') || options.previous === inventoryBaseline?.sample)
      ? inventoryBaseline : null
    let request = joinPending && !rosterWitness && !options.forceFull && pendingInventoryRead?.directory === directory
      && pendingInventoryRead.enabled === enabled && (!pendingInventoryRead.base || pendingInventoryRead.base === base)
      ? pendingInventoryRead : null
    if (request && enabled) {
      try {
        const file = nativeStateFile(directory)
        if (!request.database || file !== request.file || spawnDatabaseIdentity(file) !== request.database) request = null
      } catch { request = null }
    }
    const joined = Boolean(request)
    if (!request) {
      request = {
        directory, progress: {}, generation, enabled, base,
        previous: !rosterWitness && options.previous && typeof options.previous === 'object'
          ? options.previous : null,
        sequence: rosterWitness ? 0 : ++inventorySequence
      }
      request.operation = readInventoryIndexRows(request, rosterWitness)
      if (!rosterWitness) pendingInventoryRead = request
    }
    let result
    try { result = await request.operation } finally {
      if (pendingInventoryRead === request) pendingInventoryRead = null
    }
    const { sample, issue, driver } = result
    const current = generation === scopeGeneration && isCurrent?.() !== false
    if (current && !rosterWitness && request.sequence === inventorySequence) {
      if (request.progress.indexFallback) retryGroupsAt = Date.now() + INDEX_RECHECK_MS
      inventoryBaseline = enabled && process.env?.EYPC_RESOURCE_INDEX !== '0' && result.baseline
        ? { ...result.baseline, sample } : null
    }
    const failure = current ? issue : 'superseded'
    if (observation) Object.assign(observation, { joined, issue: failure, driver, progress: request.progress })
    if (failure && current && !joined) recordDiagnostic({
      level: 'info', scope: 'task-recovery', provider: 'codex', event: 'codex-inventory-index',
      outcome: 'fallback', durationMs: Date.now() - startedAt,
      details: { issue: failure, driver, rosterWitness, limitMs: driver === 'cli' ? 1500 : 0, ...request.progress }
    })
    return current ? sample : null
  }

  async function readInventoryIndexRows(request, rosterWitness) {
    const { directory, progress, enabled, generation, base } = request
    const { keys, aliases, sql, direct, idAlias } = rosterWitness ? rosterProjection : indexProjection
    const { value, driver, issue, outcome } = await readNativeState(directory, async (query, file, driver) => {
      const before = fs.statSync(file)
      const identity = `${file}\0${before.dev}\0${before.ino}`
      request.file = file
      if (enabled && !rosterWitness) {
        try { request.database = spawnDatabaseIdentity(file) } catch { request.database = null }
      }
      const stable = () => {
        const after = fs.statSync(file)
        return generation === scopeGeneration && before.dev === after.dev && before.ino === after.ino
          && nativeStateFile(directory) === file && (!request.database || request.database === spawnDatabaseIdentity(file))
      }
      const started = Date.now()
      const age = started - base?.seededAt
      if (driver === 'cli' && request.database && request.database === base?.database && identity === base.identity
        && age >= 0 && age < INDEX_RECHECK_MS) {
        try {
          // An unchanged version needs neither the group digest list nor its SQL text.
          let statement
          const groupedSql = () => {
            statement ||= inventoryGroupQuery(base.groups)
            progress.indexInputBytes = Buffer.byteLength(statement)
            return statement
          }
          const shared = await indexReader.read({
            bin: resolveSqliteBin(fs, dependencies.sqliteBin), file, database: request.database,
            groupedSql, deadline: started + 1500, max: 4 * 1024 * 1024, progress, witness: base.token, alternate: base.alternate
          })
          if (!stable()) return null
          if (shared?.unchanged) {
            progress.indexRowsReturned = 0
            progress.versionReused = true
            return { identity, token: shared.token, merged: { groups: base.groups, rows: base.rows,
              delta: { baseRows: base.rows, changedIds: new Set(), removedIds: new Set() } } }
          }
          const remaining = 1500 - (Date.now() - started)
          if (remaining <= 0) throw Object.assign(new Error('sqlite-read-timeout'), { code: 'ETIMEDOUT' })
          const parts = shared?.rows || await query(groupedSql(), remaining)
          if (!shared && !stable()) return null
          const merged = mergeInventoryGroups(parts, base, keys)
          if (merged && process.env?.EYPC_RESOURCE_INDEX !== '0') {
            progress.indexGroups = parts.length
            progress.indexRowsReturned = parts.reduce((n, part) => n + (part.body === null ? 0 : part.n), 0)
            return { identity, token: shared?.token, merged }
          }
        } catch (error) {
          // A cancelled or expired read must not start a second deadline.
          progress.indexFallback = true
          if (error?.code === 'ETIMEDOUT' || error?.code !== 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER'
            && (error?.killed || error?.signal)) throw error
        }
        if (!stable()) return null
        progress.indexFallback = true
        progress.indexProbeBytes = progress.receivedBytes || 0
      }
      const remaining = 1_500 - Math.max(0, Date.now() - started)
      if (remaining <= 0) throw Object.assign(new Error('sqlite-read-timeout'), { code: 'ETIMEDOUT' })
      const rows = await query(sql, remaining)
      return stable() ? { identity, rows } : null
    }, 4 * 1024 * 1024, progress)
    if (!value) return { driver, issue: issue || (outcome === 'read' ? 'database-changed' : outcome), sample: null }
    if (value.merged) {
      const { groups, rows, delta } = value.merged
      const { identity, database, seededAt } = base
      // Retain the other pipe's own probe only for the exact same verified
      // row map. Rebuilds, full scans and independent CLI fallback drop it.
      const token = value.token
      const alternate = token && rows === base.rows
        ? (token.identity === base.token?.identity ? base.alternate : base.token) : undefined
      return { driver, issue: '', baseline: { identity, database, seededAt, rows, groups, token, alternate },
        sample: { identity: value.identity, rows, complete: true, delta } }
    }
    const rows = new Map()
    const previousRows = request.previous?.identity === value.identity && request.previous.rows instanceof Map
      ? request.previous.rows : null
    // Most refreshes change very few rows. Only materialize a replacement at
    // the first differing field. Still check every column, even on a cache hit.
    const limit = Math.min(value.rows.length, INVENTORY_INDEX_LIMIT)
    for (let offset = 0; offset < limit; offset++) {
      const raw = value.rows[offset]
      const previous = previousRows?.get(raw?.[idAlias])
      let row = previous && Object.keys(previous).length === keys.length ? previous : null
      if (direct) {
        if (!raw || !hasIndexColumns(raw)) return { driver, issue: 'invalid-row', sample: null }
        if (!row || !sameIndexRow(row, raw)) {
          row = {
            id: raw.a, archived: raw.b, kind: raw.c, provider: raw.d, project: raw.e, visible: raw.f,
            updatedSecond: raw.g, updatedMs: raw.h, recency: raw.i, attachedParent: raw.j,
            spawnParent: raw.k, spawnStatus: raw.l, readRevision: raw.m, unread: raw.n, pinned: raw.o
          }
        }
      } else {
        row ||= {}
        for (let i = 0; i < keys.length; i++) {
          if (!raw || !Object.hasOwn(raw, aliases[i])) return { driver, issue: 'invalid-row', sample: null }
          const key = keys[i]
          const field = raw[aliases[i]]
          if (row === previous) {
            if (previous[key] === field) continue
            // Copy only the verified prefix, never mutate an earlier snapshot.
            row = {}
            for (let j = 0; j < i; j++) row[keys[j]] = previous[keys[j]]
          }
          row[key] = field
        }
      }
      if (!NATIVE_THREAD_ID.test(row.id) || (row.archived !== 0 && row.archived !== 1) || rows.has(row.id)) {
        return { driver, issue: 'invalid-row', sample: null }
      }
      rows.set(row.id, row)
    }
    const complete = value.rows.length <= INVENTORY_INDEX_LIMIT
    let baseline = null
    if (enabled && !rosterWitness && complete && driver === 'cli' && request.database && rows.size >= INDEX_GROUP_ROWS
      && !progress.indexFallback && Date.now() >= retryGroupsAt) {
      try {
        // Reuse only the digest of an identical, freshly serialized group.
        // Keep at most one seed set. The first grouped result drops it.
        const prior = previousRows && request.previous === inventoryBaseline?.sample
          && request.database === inventoryBaseline.database ? inventoryBaseline : null
        const project = direct ? indexValues : row => keys.map(key => row[key])
        const ordered = [...rows.values()]
        const groups = [], seeds = []
        for (let i = 0; i < ordered.length; i += INDEX_GROUP_ROWS) {
          const batch = ordered.slice(i, i + INDEX_GROUP_ROWS)
          const body = JSON.stringify(batch.map(project))
          const slot = groups.length
          groups.push(prior?.seeds?.[slot] === body
            ? { rows: batch, digest: prior.groups[slot].digest } : inventoryGroup(batch, body))
          seeds.push(body)
        }
        baseline = { identity: value.identity, database: request.database, seededAt: Date.now(), rows, groups, seeds }
      } catch {
        // Host crypto may not implement SHA3. The complete sample stands.
        progress.indexFallback = true
      }
    }
    return { driver, issue: complete ? '' : 'row-limit', baseline, sample: { identity: value.identity, rows, complete } }
  }

  function codexProjectRootBatch(candidates) {
    const rows = candidates.filter(row => NATIVE_THREAD_ID.test(row.id) && row.threadSource == null && row.cwd
      && !row.ephemeral && !row.codexhostExternal && !row.archived && !row.parentThreadId
      && !row.attachedToThreadId && !row.forkedFromId)
    if (rows.length <= 32) return rows
    const start = rootProofCursor % rows.length
    rootProofCursor = (start + 32) % rows.length
    return rows.slice(start, start + 32).concat(rows.slice(0, Math.max(0, start + 32 - rows.length)))
  }

  // The existing scheduler applies the cooldown. Do not let an unavailable
  // index or a permanent project ambiguity create a self-sustaining scan.
  function codexClaimInventoryRecovery(needed) {
    if (!needed) recoveryAttemptsSinceCoverage = 0
    if (!needed || recoveryAttemptsSinceCoverage >= 2) return false
    recoveryAttemptsSinceCoverage += 1
    return true
  }

  // Only resolve missing source metadata for already listed, ambiguous roots.
  // This small read is not an alternate inventory or permission to infer a
  // project. Check the same database and the same rows again before commit.
  async function codexReadProjectRootProof(directory, candidates, isCurrent) {
    const generation = scopeGeneration
    const expected = new Map(candidates.filter(row => NATIVE_THREAD_ID.test(row.id)).slice(0, 32)
      .map(row => [row.id, row.cwd]))
    if (!expected.size || !isCurrent()) return null
    const { value, issue, outcome } = await readNativeState(directory, async (query, file) => {
      const before = fs.statSync(file)
      const ids = [...expected.keys()].map(id => `'${id}'`).join(',')
      const rows = await query(`SELECT t.id, t.cwd FROM threads t
        WHERE t.id IN (${ids}) AND t.thread_source = 'user' AND t.archived = 0
        AND t.attached_thread_parent_id IS NULL
        AND NOT EXISTS (SELECT 1 FROM thread_spawn_edges e WHERE e.child_thread_id = t.id)`)
      const after = fs.statSync(file)
      if (before.dev !== after.dev || before.ino !== after.ino || nativeStateFile(directory) !== file) return null
      const confirmed = new Set()
      for (const row of rows) {
        if (confirmed.has(row.id) || !expected.has(row.id)) return null
        if (expected.get(row.id) === row.cwd) confirmed.add(row.id)
      }
      return { identity: `${file}\0${after.dev}\0${after.ino}`, confirmed }
    }, 128 * 1024)
    if (generation !== scopeGeneration || !isCurrent()) return null
    if (!value) return { issue: issue || (outcome === 'read' ? 'database-changed' : outcome) }
    return value
  }

  function spawnDatabaseIdentity(file) {
    if (typeof fs.statSync !== 'function') return null
    const { dev, ino } = fs.statSync(file, { bigint: true })
    if ((typeof dev !== 'bigint' && !Number.isSafeInteger(dev)) || (typeof ino !== 'bigint' && !Number.isSafeInteger(ino)) || ino <= 0) return null
    return `${dev}:${ino}`
  }

  async function codexReadSpawnEdges(directory, pairs, options) {
    const readGeneration = ++spawnEdgeReadGeneration
    const scope = scopeGeneration
    const current = () => scope === scopeGeneration && options?.isCurrent?.() !== false
    const roster = spawnEdgePairs(pairs)
    const targeted = options?.targeted === true || options?.priorityPairs !== undefined
    const requested = options?.priorityPairs !== undefined ? spawnEdgePairs(options.priorityPairs) : roster
    const eligible = new Set([...requested.keys()].filter(key => roster.has(key)
      && codexGetThreadSourceIdentity(requested.get(key)[0]) === 'machine'))
    let database
    let selected = []
    let remaining = eligible.size
    let readSucceeded = false
    function receipt(outcome, driver, edges = [], allowRetained = false) {
      const result = { outcome, ...(driver ? { driver } : {}), edges }
      if (!options) return { ...result, edges: edges.map(({ childId, parentId, status }) => ({ childId, parentId, status })) }
      const retainedEdges = []
      if (allowRetained && database?.identity) {
        const fresh = new Set(edges.map(edge => `${edge.childId}\0${edge.parentId}`))
        for (const key of eligible) {
          const [childId, parentId] = requested.get(key)
          const prior = database.evidence.get(childId)
          if (!fresh.has(key) && prior?.parentId === parentId && prior.readGeneration < readGeneration
            && !database.pending.has(childId)
            && codexGetThreadSourceIdentity(childId) === 'machine') retainedEdges.push({ ...prior })
        }
      }
      return { ...result, readGeneration, databaseGeneration: database?.generation || 0, remaining, retainedEdges,
        coverage: { requestedCount: requested.size, coveredCount: edges.length,
          complete: requested.size > 0 && edges.length === requested.size } }
    }
    if (!current()) return receipt('superseded')
    if (!eligible.size) {
      if (!targeted && spawnEdgeDatabase?.directory === directory && !spawnEdgeDatabase.backgroundRead) {
        spawnEdgeDatabase.backgroundCoverage.clear()
      }
      return receipt('no-candidates')
    }
    try {
      const { outcome, driver, value } = await readNativeState(directory, async (query, file) => {
        const identity = spawnDatabaseIdentity(file)
        if (options && !identity) throw new Error('unverified spawn edge database')
        if (spawnEdgeDatabase?.file !== file || spawnEdgeDatabase.identity !== identity) {
          spawnEdgeDatabase = { file, identity, directory, generation: ++spawnEdgeDatabaseGeneration,
            backgroundRead: null, backgroundCoverage: new Map(), pending: new Map(), evidence: new Map() }
        }
        database = spawnEdgeDatabase
        if (targeted) {
          selected = [...eligible]
        } else {
          if (database.backgroundRead) return 'busy'
          const page = backgroundSpawnPage(database, eligible, requested)
          selected = page.selected
          remaining = page.remaining
          if (selected.length) database.backgroundRead = { readGeneration, keys: new Set(selected) }
        }
        if (!selected.length) return remaining ? 'busy' : 'no-candidates'
        for (const key of selected) database.pending.set(requested.get(key)[0], { readGeneration, targeted })
        const rows = []
        for (let offset = 0; offset < selected.length; offset += SPAWN_EDGE_BATCH_SIZE) {
          if (!current() || database !== spawnEdgeDatabase) return null
          const batch = selected.slice(offset, offset + SPAWN_EDGE_BATCH_SIZE).map(key => requested.get(key))
            .filter(([childId]) => database.pending.get(childId)?.readGeneration === readGeneration)
          if (batch.length) rows.push(...await readSpawnEdgeBatch(query, batch, Boolean(options)))
        }
        return rows
      }, 128 * 1024)
      if (!current() || (database && database !== spawnEdgeDatabase)) return receipt('superseded', driver)
      if (!database) {
        if (readGeneration === spawnEdgeReadGeneration && spawnEdgeDatabase?.directory === directory) spawnEdgeDatabase = null
        return receipt(outcome, driver)
      }
      let sameDatabase = false
      try { sameDatabase = nativeStateFile(directory) === database.file && spawnDatabaseIdentity(database.file) === database.identity } catch {}
      if (!sameDatabase) {
        spawnEdgeDatabase = null
        return receipt('superseded', driver)
      }
      if (outcome !== 'read') return receipt(outcome, driver)
      if (typeof value === 'string') return receipt(value, driver)
      if (!value) return receipt('superseded', driver)
      readSucceeded = true
      const edges = []
      for (const row of value) {
        if (database.pending.get(row.childId)?.readGeneration !== readGeneration || codexGetThreadSourceIdentity(row.childId) !== 'machine') continue
        const edge = { ...row, readGeneration }
        const prior = database.evidence.get(row.childId)
        if (prior?.parentId === row.parentId && (prior.status !== row.status || prior.reason !== row.reason)) {
          edge.previousStatus = prior.status
        }
        database.evidence.delete(row.childId)
        if (database.identity && row.status !== 'unknown') database.evidence.set(row.childId, { ...edge })
        const key = `${row.childId}\0${row.parentId}`
        if (database.backgroundRead?.keys.delete(key)) database.backgroundCoverage.set(key, true)
        edges.push(edge)
      }
      const advanced = targeted ? edges.length : selected.length - database.backgroundRead.keys.size
      remaining -= advanced
      if (!targeted && !remaining) database.backgroundCoverage.clear()
      while (database.evidence.size > INVENTORY_INDEX_LIMIT) database.evidence.delete(database.evidence.keys().next().value)
      return receipt(advanced ? 'read' : 'superseded', driver, edges, !targeted && edges.length > 0)
    } finally {
      if (database?.backgroundRead?.readGeneration === readGeneration) database.backgroundRead = null
      for (const key of selected) {
        const [childId] = requested.get(key)
        if (database.pending.get(childId)?.readGeneration !== readGeneration) continue
        if (!readSucceeded) database.evidence.delete(childId)
        database.pending.delete(childId)
      }
    }
  }

  return {
    revision: CODEX_SUBAGENT_DISCOVERY_REVISION,
    codexRolloutFilenameThreadId,
    codexRecentRolloutThreadCandidates,
    codexInventoryDirectories,
    codexDiscoverSubagentThreadRows,
    codexOverlapInventoryRoots,
    codexResetSubagentDiscovery,
    closeInventoryReader: indexReader.close,
    codexObserveThreadRows,
    codexObserveThreadSourceKind,
    codexObserveThreadSourceIdentity,
    codexGetThreadSourceIdentity,
    codexRecoverThreadSourceIdentity,
    codexRetainThreadIds,
    codexIsInternalReviewThread,
    codexIsMachineRunThread,
    codexReadAttachedSides,
    codexCurrentAttachedSides,
    codexReadRootCompletionReceipts,
    codexVerifyCurrentSpawnParent,
    codexTargetedSpawnMember,
    codexTargetedSpawnEdges,
    codexPartitionSpawnRows,
    codexSpawnScanCurrent,
    codexRecentRootWakes,
    codexReadInventoryIndex,
    codexReadProjectRootProof,
    codexProjectRootBatch,
    codexClaimInventoryRecovery,
    codexInventorySideCoverage,
    codexReadSpawnEdges,
    isSubAgentThreadSource
  }
}

module.exports = {
  codexCoverageParent,
  CODEX_SUBAGENT_DISCOVERY_REVISION,
  CODEX_SUBAGENT_DISCOVERY_MAX_AGE_MS,
  CODEX_SUBAGENT_DISCOVERY_LIMIT,
  CODEX_THREAD_SOURCE_IDENTITY_CACHE_LIMIT,
  isSubAgentThreadSource,
  isInternalReviewThreadSource,
  codexThreadSourceKind,
  createCodexSubagentDiscovery
}
