'use strict'

const { resolveSqliteBin, querySqliteCli } = require('../sqlite-readonly.cjs')

/**
 * Exact Desktop read/unread evidence for one thread.
 *
 * Both the entry's `codexDesktopUnreadObservation` (native Codex) and the
 * CodexHost lane's `compareHostDesktopUnread` (extra processes) used to carry
 * their own copy of "did the Desktop, or an EyPc jump, actually mark this
 * read". The copies drifted on which polarity they honoured. This module owns
 * the evidence; each consumer keeps only its policy:
 *
 *  - native Codex honours both `read` and `unread` (an exact unread event is
 *    the Desktop's own unread authority);
 *  - an extra process honours only `read` — its unread authority is the Host,
 *    which is never compared against a Desktop unread-true (RAW-190 / 193).
 */

const CODEX_DESKTOP_UNREAD_EVIDENCE_REVISION = 'codex-desktop-unread-evidence-v1'
const CODEX_DESKTOP_UNREAD_SETTING = 'electron-thread-read-state-v1'
const DESKTOP_UNREAD_SETTINGS = [
  CODEX_DESKTOP_UNREAD_SETTING, 'electron-persisted-atom-state', 'electron-renderer-content-owner',
  'environment-catalog-cache-v2', 'environment-catalog-cache-v1', 'pinned-thread-ids'
]
const CODEX_DESKTOP_CONVERSATION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const CODEX_DESKTOP_UNREAD_READ_FAILURE_REASON = {
  'native-schema-invalid': true,
  'binding-unavailable': true,
  'binding-invalid': true,
  'bucket-invalid': true,
  'legacy-unavailable': true,
  'read-failed': true
}
const CODEX_DESKTOP_UNREAD_READ_FAILURE_REASONS = {
  'invalid native unread state': 'native-schema-invalid',
  'invalid native identity unread state': 'native-schema-invalid',
  'native unread identity or local host is unavailable': 'binding-unavailable',
  'invalid native unread binding': 'binding-invalid',
  'invalid native unread identity bucket': 'bucket-invalid',
  'native local unread bucket is unavailable': 'bucket-invalid',
  'legacy local unread state is unavailable': 'legacy-unavailable'
}

function nativeRecord(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : null
}

function nativeDecoded(value) {
  return typeof value === 'string' ? JSON.parse(value) : value
}

function createCodexDesktopUnreadStorage({ fs, execFile, sqliteBin, DatabaseSync, maximumStateBytes } = {}) {
  let active = null
  const databasePath = primary => typeof primary === 'string' && primary.endsWith('.json')
    ? `${primary.slice(0, -5)}.sqlite` : ''
  const limit = Number.isSafeInteger(maximumStateBytes) && maximumStateBytes > 0 ? maximumStateBytes : 4 * 1024 * 1024

  function current(primary) {
    const file = databasePath(primary)
    if (active?.file !== file) active = null
    if (!file || typeof fs?.statSync !== 'function') return active
    let identity = ''
    let missing = false
    try {
      const stat = fs.statSync(file)
      if (stat?.isFile?.()) identity = `${stat.dev}:${stat.ino}:${stat.birthtimeMs}`
      else missing = true
    } catch (error) {
      missing = !error?.code || ['ENOENT', 'ENOTDIR'].includes(error.code)
    }
    if (!active && missing) return null
    if (active?.identity === identity) return active
    active = { file, identity, value: null, sequence: 0 }
    return active
  }

  function refresh(primary, isCurrent = () => true) {
    const source = current(primary)
    if (!source) return null
    if (!source.identity) return Promise.resolve(null)
    const sequence = ++source.sequence
    const accepts = () => active === source && source.sequence === sequence && current(primary) === source && isCurrent()
    const keys = DESKTOP_UNREAD_SETTINGS.map(key => `'${key}'`).join(',')
    const sql = `SELECT key, CASE WHEN length(value) <= ${limit} THEN value END AS value
      FROM settings WHERE scope = 'global' AND key IN (${keys})`
    const operation = Promise.resolve().then(async () => {
      if (!accepts()) return null
      const bin = resolveSqliteBin(fs, sqliteBin)
      let rows
      if (bin && typeof execFile === 'function') {
        rows = await querySqliteCli({ execFile }, bin, source.file, sql, { timeout: 1500, maxBuffer: limit })
      } else {
        const Database = DatabaseSync || require('node:sqlite').DatabaseSync
        const database = new Database(source.file, { readOnly: true })
        try { rows = database.prepare(sql).all() } finally { database.close() }
      }
      const parsed = Object.create(null)
      for (const { key, value } of rows) {
        if (!DESKTOP_UNREAD_SETTINGS.includes(key) || typeof value !== 'string' || Object.hasOwn(parsed, key)) return null
        parsed[key] = JSON.parse(value)
      }
      return parsed
    }).catch(() => null).then(value => {
      if (!accepts()) return null
      source.value = value
      return value
    }).finally(() => {
      if (source.reading === operation) source.reading = null
    })
    source.reading = operation
    return operation
  }

  return {
    refresh,
    loadIfMissing(primary, isCurrent) {
      const source = current(primary)
      if (!source?.identity || source.value) return null
      return source.reading || refresh(primary, isCurrent)
    },
    snapshot(primary) { return current(primary)?.value },
    watchPaths(primary) {
      const file = databasePath(primary)
      return file ? [primary, file, `${file}-wal`] : primary ? [primary] : []
    }
  }
}

/** Select exactly one native identity and execution-host bucket, never a union. */
function parseCodexDesktopUnreadState(value, binding = null) {
  const root = nativeRecord(value)
  if (!root) throw new Error('invalid native unread state')
  if (Object.prototype.hasOwnProperty.call(root, CODEX_DESKTOP_UNREAD_SETTING)) {
    const state = nativeRecord(nativeDecoded(root[CODEX_DESKTOP_UNREAD_SETTING]))
    const identities = nativeRecord(state?.unreadByIdentity)
    if (state?.version !== 1 || !identities) throw new Error('invalid native identity unread state')
    let identityKey = binding?.identityKey
    let executionHostKey = binding?.executionHostKey
    if (!identityKey || !executionHostKey) {
      const migration = nativeRecord(state.legacyMigration)
      const keys = Object.keys(identities)
      const hosts = nativeRecord(migration?.adoptedHostIds)
      // Native migration explicitly binds its sole identity and local host.
      // Ambiguous identities, retired migration or no local adoption abstain.
      if (migration?.cleared === true || keys.length !== 1
        || keys[0] !== migration?.identityKey || typeof hosts?.local !== 'string' || !hosts.local) {
        throw new Error('native unread identity or local host is unavailable')
      }
      identityKey = keys[0]
      executionHostKey = hosts.local
    }
    if (typeof identityKey !== 'string' || !/^[a-f0-9]{64}$/.test(identityKey)
      || typeof executionHostKey !== 'string' || !executionHostKey || executionHostKey.length > 2048) {
      throw new Error('invalid native unread binding')
    }
    const identity = identities[identityKey]
    if (identity !== undefined && !nativeRecord(identity)) throw new Error('invalid native unread identity bucket')
    const local = identity?.[executionHostKey]
    // With an exact live binding native open() treats a missing bucket as [];
    // migration bootstrap must actually name an existing adopted bucket.
    if (local === undefined && binding) return []
    if (!Array.isArray(local)) throw new Error('native local unread bucket is unavailable')
    return local
  }
  const atoms = nativeRecord(nativeDecoded(root['electron-persisted-atom-state']))
  const hosts = nativeRecord(nativeDecoded(atoms?.['unread-thread-ids-by-host-v1']))
  if (!Array.isArray(hosts?.local)) throw new Error('legacy local unread state is unavailable')
  return hosts.local
}

function codexReadStateContextBinding(value) {
  const context = nativeRecord(value)
  const identity = nativeRecord(context?.identity)
  const valid = text => typeof text === 'string' && text.length > 0 && text.length <= 256 && !/[\u0000-\u001f]/.test(text)
  if (identity?.kind !== 'chatgpt' || !valid(identity.accountId) || !valid(identity.userId)
    || typeof context.executionHostKey !== 'string' || !context.executionHostKey
    || context.executionHostKey.length > 2048) return null
  return {
    identityKey: require('node:crypto').createHash('sha256')
      .update(JSON.stringify(['chatgpt', identity.accountId, identity.userId])).digest('hex'),
    executionHostKey: context.executionHostKey
  }
}

function codexDesktopConversationId(value) {
  return typeof value === 'string' && CODEX_DESKTOP_CONVERSATION_ID.test(value)
}

/**
 * Classify one thread-read-state notification without applying it.
 * Unspecified or local hosts, a UUID conversation and a boolean unread flag
 * match the existing read-state gate. Legacy v1/v2 do not need context.
 * v3 additionally requires hostId local and the existing hashed chatgpt
 * binding. Any other version is rejected. The result never carries the raw
 * payload; binding is that hashed shape only when v3 is accepted.
 */
function codexDesktopReadNotificationDecision(params, version) {
  const notification = nativeRecord(params)
  if (!notification) return { accepted: false, reason: 'payload-invalid', binding: null }
  if (notification.hostId !== undefined && notification.hostId !== 'local') {
    return { accepted: false, reason: 'host-not-local', binding: null }
  }
  if (!codexDesktopConversationId(notification.conversationId)) {
    return { accepted: false, reason: 'conversation-invalid', binding: null }
  }
  if (typeof notification.hasUnreadTurn !== 'boolean') {
    return { accepted: false, reason: 'unread-invalid', binding: null }
  }
  if (version === 1 || version === 2) return { accepted: true, reason: 'accepted', binding: null }
  if (version !== 3) return { accepted: false, reason: 'version-unsupported', binding: null }
  if (notification.hostId !== 'local') return { accepted: false, reason: 'host-not-local', binding: null }
  const binding = codexReadStateContextBinding(notification.context)
  if (!binding) return { accepted: false, reason: 'context-invalid', binding: null }
  return { accepted: true, reason: 'accepted', binding }
}

/** Map this module's parser failures to a fixed reason. Never echo error text or error.code. */
function codexDesktopUnreadReadFailureReason(error) {
  const declared = error && typeof error === 'object' ? error.unreadFailureReason : undefined
  if (typeof declared === 'string'
    && Object.prototype.hasOwnProperty.call(CODEX_DESKTOP_UNREAD_READ_FAILURE_REASON, declared)) {
    return declared
  }
  const message = typeof error === 'string'
    ? error
    : error && typeof error.message === 'string' ? error.message : ''
  if (Object.prototype.hasOwnProperty.call(CODEX_DESKTOP_UNREAD_READ_FAILURE_REASONS, message)) {
    return CODEX_DESKTOP_UNREAD_READ_FAILURE_REASONS[message]
  }
  if (error instanceof SyntaxError) return 'native-schema-invalid'
  return 'read-failed'
}

const CODEX_DESKTOP_UNREAD_RECOVERY_MS = 5_000
const codexDesktopUnreadRecoveryBridges = new WeakMap()

function codexDesktopBindingFields(binding) {
  if (!binding || typeof binding !== 'object') return null
  const identityKey = binding.identityKey
  const executionHostKey = binding.executionHostKey
  if (typeof identityKey !== 'string' || !/^[a-f0-9]{64}$/.test(identityKey)) return null
  if (typeof executionHostKey !== 'string' || !executionHostKey || executionHostKey.length > 2048) return null
  return { identityKey, executionHostKey }
}

function codexDesktopOwnerDigest(value) {
  return typeof value === 'string' && /^[a-f0-9]{64}$/.test(value) ? value : ''
}

function codexDesktopStartupReadBinding(rootValue) {
  try {
    const root = nativeRecord(rootValue)
    const owner = codexDesktopOwnerDigest(root?.['electron-renderer-content-owner'])
    const state = nativeRecord(nativeDecoded(root?.[CODEX_DESKTOP_UNREAD_SETTING]))
    const identities = nativeRecord(state?.unreadByIdentity)
    const migration = nativeRecord(state?.legacyMigration)
    const nativeLocalKey = `local:${require('node:crypto').createHash('sha256')
      .update(JSON.stringify(['local', 'local', null])).digest('hex')}`
    if (!root || !owner || state?.version !== 1 || !identities
      || migration?.adoptedHostIds?.local !== nativeLocalKey) return null
    const catalogs = []
    for (const key of ['environment-catalog-cache-v2', 'environment-catalog-cache-v1']) {
      if (!Object.prototype.hasOwnProperty.call(root, key)) continue
      const catalog = nativeRecord(nativeDecoded(root[key]))
      const accountId = catalog?.accountId
      const userId = catalog?.userId
      const valid = text => typeof text === 'string' && text.length > 0 && text.length <= 256 && !/[\u0000-\u001f]/.test(text)
      if (!catalog || !valid(accountId) || !valid(userId)) continue
      const catalogOwner = require('node:crypto').createHash('sha256')
        .update(JSON.stringify([userId, accountId])).digest('hex')
      if (catalogOwner !== owner) continue
      catalogs.push(require('node:crypto').createHash('sha256')
        .update(JSON.stringify(['chatgpt', accountId, userId])).digest('hex'))
    }
    if (catalogs.length !== 1 && new Set(catalogs).size !== 1) return null
    return catalogs.length ? { identityKey: catalogs[0], executionHostKey: nativeLocalKey } : null
  } catch {
    return null
  }
}

function codexDesktopPersistedReadBinding(rootValue, binding, requireOwner = false) {
  const current = codexDesktopStartupReadBinding(rootValue)
  const retained = codexDesktopBindingFields(binding)
  const conflict = current && retained && (
    current.identityKey !== retained.identityKey || current.executionHostKey !== retained.executionHostKey
  )
  if (conflict || requireOwner && (!current || !retained)) {
    const error = new Error('native unread identity or local host is unavailable')
    error.unreadBindingConflict = conflict === true
    throw error
  }
  return current || retained
}

function createCodexDesktopUnreadRecovery(dependencies = {}) {
  const record = dependencies.record
  const isExternalThreadId = dependencies.isExternalThreadId
  const isMachineThreadId = dependencies.isMachineThreadId
  const sideRelations = dependencies.sideRelations
  const knownThread = dependencies.knownThread
  const completedInstance = dependencies.completedInstance
  const now = dependencies.now

  function clock() {
    try {
      const value = typeof now === 'function' ? now() : Date.now()
      return Number.isFinite(value) ? value : Date.now()
    } catch {
      return Date.now()
    }
  }

  function recoveryState(bridge, create) {
    if (!bridge || typeof bridge !== 'object') return null
    const existing = codexDesktopUnreadRecoveryBridges.get(bridge)
    if (existing || !create) return existing || null
    const created = { fingerprint: '', handled: new Set(), pending: new Map() }
    codexDesktopUnreadRecoveryBridges.set(bridge, created)
    return created
  }

  function safeRecord(entry) {
    if (typeof record !== 'function') return
    try { record(entry) } catch { /* diagnostic failure must not change unread authority */ }
  }

  function relations() {
    try {
      const value = typeof sideRelations === 'function' ? sideRelations() : sideRelations
      return value instanceof Map ? value : null
    } catch {
      return null
    }
  }

  function excluded(threadId) {
    try {
      if (typeof isExternalThreadId === 'function' && isExternalThreadId(threadId) === true) return true
      if (typeof isMachineThreadId === 'function' && isMachineThreadId(threadId) === true) return true
    } catch {
      return true
    }
    return false
  }

  function shadowFor(bridge, threadId) {
    return bridge.sideShadows?.get(threadId) || bridge.shadows?.get(threadId) || null
  }

  function ownerOf(shadow) {
    return typeof shadow?.ownerClientId === 'string' && shadow.ownerClientId ? shadow.ownerClientId : undefined
  }

  function sideIds(bridge, rootThreadId) {
    const ids = new Set()
    const mapped = relations()
    if (mapped) {
      for (const [threadId, parentThreadId] of mapped) {
        if (parentThreadId === rootThreadId && typeof threadId === 'string') ids.add(threadId)
      }
    }
    if (bridge.sideShadows instanceof Map) {
      for (const [threadId, shadow] of bridge.sideShadows) {
        if (shadow?.parentThreadId === rootThreadId && typeof threadId === 'string') ids.add(threadId)
      }
    }
    return ids
  }

  function tracked(bridge, threadId) {
    if (bridge.inventory instanceof Set && bridge.inventory.has(threadId)) return true
    if (bridge.sideShadows instanceof Map && bridge.sideShadows.has(threadId)) return true
    const mapped = relations()
    return mapped ? mapped.has(threadId) : false
  }

  function requestSnapshot(bridge, state, threadId, side) {
    const shadow = shadowFor(bridge, threadId)
    const owner = ownerOf(shadow)
    state.pending.set(threadId, {
      liveUnread: bridge.liveUnread instanceof Map ? bridge.liveUnread.get(threadId) : undefined,
      completion: completedInstance?.(threadId),
      owner,
      revision: Number.isInteger(shadow?.revision) ? shadow.revision : undefined,
      side,
      time: clock()
    })
    let outcome = 'refollowed'
    try {
      if (bridge.followAny(threadId, true, owner ? [owner] : undefined) === false) outcome = 'dispatch-failed'
    } catch {
      outcome = 'dispatch-failed'
    }
    if (outcome === 'dispatch-failed') state.pending.delete(threadId)
    if (state.handled instanceof Set) state.handled.add(threadId)
    safeRecord({ level: 'info', scope: 'codex-read-recovery', provider: 'codex',
      event: 'desktop-read-recovery', outcome, taskRef: threadId,
      details: { reason: 'binding-unavailable', side } })
  }

  function settlePending(bridge, state, threadId, pending) {
    if (state.pending.get(threadId) !== pending) return
    state.pending.delete(threadId)
    if (!pending.refreshAgain) return
    // A source edge arriving during a query needs one trailing query. Capture
    // its evidence only after the current snapshot has been installed.
    queueMicrotask(() => {
      if (recoveryState(bridge, false) !== state || bridge.state !== 'connected'
        || state.pending.has(threadId) || !tracked(bridge, threadId) || excluded(threadId)) return
      requestSnapshot(bridge, state, threadId, pending.side)
    })
  }

  function prune(bridge, state) {
    const at = clock()
    const trackedIds = new Set()
    if (bridge.inventory instanceof Set) {
      for (const threadId of bridge.inventory) if (typeof threadId === 'string') trackedIds.add(threadId)
    }
    if (bridge.sideShadows instanceof Map) {
      for (const threadId of bridge.sideShadows.keys()) if (typeof threadId === 'string') trackedIds.add(threadId)
    }
    const mapped = relations()
    if (mapped) {
      for (const threadId of mapped.keys()) if (typeof threadId === 'string') trackedIds.add(threadId)
    }
    if (state.handled instanceof Set) {
      for (const threadId of state.handled) {
        if (!trackedIds.has(threadId) || excluded(threadId)) state.handled.delete(threadId)
      }
    }
    for (const [threadId, pending] of [...state.pending]) {
      const expired = !Number.isFinite(pending.time) || at - pending.time > CODEX_DESKTOP_UNREAD_RECOVERY_MS
      if (expired || !tracked(bridge, threadId)) settlePending(bridge, state, threadId, pending)
    }
  }

  function forgetConnectorCache(threadId) {
    if (typeof knownThread !== 'function') return
    let known = null
    try { known = knownThread(threadId) } catch { return }
    if (!known || typeof known !== 'object') return
    delete known.connectorHasUnreadTurn
    delete known.connectorUnreadAuthority
  }

  function connectorThreadIds(bridge) {
    const threadIds = new Set()
    if (bridge.persistedUnread instanceof Map) {
      for (const threadId of bridge.persistedUnread.keys()) threadIds.add(threadId)
    }
    if (bridge.inventory instanceof Set) {
      for (const threadId of bridge.inventory) threadIds.add(threadId)
    }
    if (bridge.sideShadows instanceof Map) {
      for (const threadId of bridge.sideShadows.keys()) threadIds.add(threadId)
    }
    const mapped = relations()
    if (mapped) {
      for (const threadId of mapped.keys()) threadIds.add(threadId)
    }
    return threadIds
  }

  function clearPersistedBaseline(bridge) {
    for (const threadId of connectorThreadIds(bridge)) {
      if (typeof threadId !== 'string' || excluded(threadId)) continue
      if (bridge.persistedUnread instanceof Map) bridge.persistedUnread.delete(threadId)
      bridge.persistedUnreadCompletions?.delete(threadId)
      forgetConnectorCache(threadId)
    }
    bridge.unreadLine = undefined
  }

  function clearReboundEvidence(bridge) {
    if (bridge.liveUnread instanceof Map) {
      for (const [threadId, live] of [...bridge.liveUnread]) {
        if (excluded(threadId) || live?.ownerClientId === 'eypc-open') continue
        bridge.liveUnread.delete(threadId)
      }
    }
    for (const shadows of [bridge.shadows, bridge.sideShadows]) {
      if (!(shadows instanceof Map)) continue
      for (const [threadId, shadow] of shadows) {
        if (excluded(threadId) || !shadow || typeof shadow !== 'object') continue
        delete shadow.hasUnreadTurn
        delete shadow.unreadEvidence
      }
    }
  }

  function fingerprint(parsed) {
    try {
      const root = nativeRecord(parsed)
      if (!root || !Object.prototype.hasOwnProperty.call(root, 'electron-thread-read-state-v1')) return ''
      const state = nativeRecord(nativeDecoded(root['electron-thread-read-state-v1']))
      const identities = nativeRecord(state?.unreadByIdentity)
      if (!state || state.version !== 1 || !identities) return ''
      const canonical = []
      for (const identityKey of Object.keys(identities).sort()) {
        const hosts = nativeRecord(identities[identityKey])
        const hostCanonical = []
        if (hosts) {
          for (const hostKey of Object.keys(hosts).sort()) {
            const bucket = hosts[hostKey]
            const ids = Array.isArray(bucket)
              ? [...new Set(bucket.filter((threadId) => codexDesktopConversationId(threadId)))].sort()
              : []
            hostCanonical.push([hostKey, ids])
          }
        }
        canonical.push([identityKey, hostCanonical])
      }
      return require('node:crypto').createHash('sha256').update(JSON.stringify(canonical)).digest('hex')
    } catch {
      return ''
    }
  }

  function bindingChanged(bridge, binding) {
    const next = codexDesktopBindingFields(binding)
    if (!bridge || typeof bridge !== 'object' || !next) return false
    const previous = codexDesktopBindingFields(bridge.readStateBinding)
    if (previous && previous.identityKey === next.identityKey && previous.executionHostKey === next.executionHostKey) {
      if (bridge.readStateBootstrapOwner !== undefined) delete bridge.readStateBootstrapOwner
      return false
    }
    const previousBindingKnown = previous !== null
    bridge.readStateBinding = next
    if (bridge.readStateBootstrapOwner !== undefined) delete bridge.readStateBootstrapOwner
    codexDesktopUnreadRecoveryBridges.delete(bridge)
    clearPersistedBaseline(bridge)
    if (previousBindingKnown) clearReboundEvidence(bridge)
    safeRecord({
      level: 'info',
      scope: 'codex-read-recovery',
      provider: 'codex',
      event: 'desktop-read-binding',
      outcome: previousBindingKnown ? 'rebound' : 'recovered',
      details: { previousBindingKnown }
    })
    return true
  }

  function revokeStartupBinding(bridge, reason) {
    delete bridge.readStateBinding
    delete bridge.readStateBootstrapOwner
    codexDesktopUnreadRecoveryBridges.delete(bridge)
    clearPersistedBaseline(bridge)
    clearReboundEvidence(bridge)
    safeRecord({
      level: 'info',
      scope: 'codex-read-recovery',
      provider: 'codex',
      event: 'desktop-read-binding',
      outcome: 'invalidated',
      details: { source: 'startup', ownerChanged: reason === 'owner-changed', candidateValid: false }
    })
  }

  function bootstrapBinding(bridge, rootValue) {
    if (!bridge || typeof bridge !== 'object') return false
    const candidate = codexDesktopStartupReadBinding(rootValue)
    const root = nativeRecord(rootValue)
    const owner = codexDesktopOwnerDigest(root?.['electron-renderer-content-owner'])
    if (bridge.readStateBootstrapOwner === undefined) {
      if (codexDesktopBindingFields(bridge.readStateBinding) || !candidate) return false
      if (bindingChanged(bridge, candidate) !== true) return false
      bridge.readStateBootstrapOwner = owner
      safeRecord({
        level: 'info',
        scope: 'codex-read-recovery',
        provider: 'codex',
        event: 'desktop-read-binding',
        outcome: 'bootstrapped',
        details: { source: 'startup', ownerChanged: false, candidateValid: true }
      })
      return true
    }
    const current = codexDesktopBindingFields(bridge.readStateBinding)
    const same = Boolean(candidate && current
      && candidate.identityKey === current.identityKey
      && candidate.executionHostKey === current.executionHostKey
      && bridge.readStateBootstrapOwner === owner)
    if (same) return false
    const ownerChanged = Boolean(owner) && bridge.readStateBootstrapOwner !== owner
    revokeStartupBinding(bridge, ownerChanged ? 'owner-changed' : 'candidate-invalid')
    if (!candidate || bindingChanged(bridge, candidate) !== true) return false
    bridge.readStateBootstrapOwner = owner
    safeRecord({
      level: 'info',
      scope: 'codex-read-recovery',
      provider: 'codex',
      event: 'desktop-read-binding',
      outcome: 'bootstrapped',
      details: { source: 'startup', ownerChanged, candidateValid: true }
    })
    return true
  }

  function persistenceFailed(bridge, error, emit) {
    if (emit !== true || bridge?.state !== 'connected' || !error || typeof error !== 'object') return
    if (error.unreadFailureReason !== 'binding-unavailable') return
    const sourceFingerprint = error.unreadSourceFingerprint
    if (typeof sourceFingerprint !== 'string' || !/^[a-f0-9]{64}$/.test(sourceFingerprint)) return
    const state = recoveryState(bridge, true)
    prune(bridge, state)
    const fingerprintChanged = state.fingerprint !== sourceFingerprint
    if (fingerprintChanged) {
      state.fingerprint = sourceFingerprint
      state.handled = new Set()
    }
    if (typeof knownThread !== 'function' || !(bridge.inventory instanceof Set) || typeof bridge.followAny !== 'function') return
    const seen = new Set()
    for (const rootThreadId of bridge.inventory) {
      if (seen.has(rootThreadId) || excluded(rootThreadId)) continue
      let known = null
      try { known = knownThread(rootThreadId) } catch { continue }
      const unreadKnown = known?.unreadAuthority === 'desktop-live' || known?.unreadAuthority === 'desktop-persisted'
      const unread = unreadKnown && known.hasUnreadTurn === true
      const unavailable = Boolean(known) && !unreadKnown
      if (!unread && !unavailable) continue
      const targets = [rootThreadId]
      for (const threadId of sideIds(bridge, rootThreadId)) targets.push(threadId)
      for (const threadId of targets) {
        if (seen.has(threadId) || excluded(threadId)) continue
        seen.add(threadId)
        if (state.handled.has(threadId)) continue
        const pending = state.pending.get(threadId)
        if (pending && !fingerprintChanged) continue
        if (pending && fingerprintChanged) {
          pending.refreshAgain = true
          safeRecord({ level: 'debug', scope: 'codex-read-recovery', provider: 'codex',
            event: 'desktop-read-recovery', outcome: 'coalesced', taskRef: threadId,
            details: { reason: 'recovery-in-flight', side: threadId !== rootThreadId } })
          continue
        }
        requestSnapshot(bridge, state, threadId, threadId !== rootThreadId)
      }
    }
  }

  function notificationAccepted(bridge, threadId) {
    const state = recoveryState(bridge, false)
    if (!state || typeof threadId !== 'string') return
    const pending = state.pending.get(threadId)
    if (!pending) return
    pending.invalidated = true
    const shadow = shadowFor(bridge, threadId)
    if (shadow?.unreadEvidence !== 'event' || typeof shadow.hasUnreadTurn !== 'boolean') return
    if (!(bridge.liveUnread instanceof Map)) return
    // Preserve the accepted patch independently of the next full snapshot.
    // A v3 notification installs its own current value after this callback.
    bridge.liveUnread.set(threadId, {
      ownerClientId: ownerOf(shadow) || 'desktop-live',
      hasUnreadTurn: shadow.hasUnreadTurn,
      unreadEvidence: 'event'
    })
  }

  function snapshotAllowed(bridge, threadId, change, previousShadow, ownerClientId, unrevisioned = false) {
    const state = recoveryState(bridge, false)
    const pending = state?.pending.get(threadId)
    // Stream ordering outlives a recovery request. A late reply must not
    // replace a newer shadow after settlement, expiry or recovery reset.
    // A different owner has its own revision domain; legacy snapshots have
    // no native ordering and keep the pending-event guard below.
    if (!unrevisioned && previousShadow?.ownerClientId === ownerClientId
      && Number.isInteger(change?.revision) && Number.isInteger(previousShadow?.revision)
      && change.revision < previousShadow.revision) {
      safeRecord({ level: 'info', scope: 'codex-read-recovery', provider: 'codex',
        event: 'desktop-read-recovery-snapshot', outcome: 'superseded', taskRef: threadId,
        details: { reason: 'older-stream-revision', revision: change.revision, previousRevision: previousShadow.revision } })
      return false
    }
    if (!pending) return true
    if (clock() - pending.time > CODEX_DESKTOP_UNREAD_RECOVERY_MS) return true
    if (pending.owner && pending.owner !== ownerClientId) return true
    const revision = change?.revision
    const previousRevision = previousShadow?.revision
    if (!Number.isInteger(revision) || !Number.isInteger(previousRevision)) return true
    // Native read-state application disables stream patch broadcasts, and a
    // repeated follow sends the current revision. Equal revisions may therefore
    // carry a changed read value; they are not stale for that reason.
    const unordered = unrevisioned && pending.invalidated && previousShadow?.hasUnreadTurn === true
    const stale = unordered || previousShadow?.ownerClientId === ownerClientId && revision < previousRevision
    if (stale) {
      safeRecord({ level: 'info', scope: 'codex-read-recovery', provider: 'codex',
        event: 'desktop-read-recovery-snapshot', outcome: 'superseded', taskRef: threadId,
        details: { reason: unordered ? 'unordered-legacy-snapshot' : 'older-stream-revision',
          revision, previousRevision } })
      settlePending(bridge, state, threadId, pending)
    }
    return !stale
  }

  function snapshotAccepted(bridge, threadId, shadow, previousShadow, ownerClientId) {
    const state = recoveryState(bridge, false)
    if (!state || typeof threadId !== 'string') return false
    const pending = state.pending.get(threadId)
    if (!pending) return false
    const owner = typeof ownerClientId === 'string' && ownerClientId ? ownerClientId : undefined
    const nextRevision = shadow?.revision
    const previousRevision = previousShadow?.revision
    if ((pending.owner && pending.owner !== owner) || !Number.isInteger(nextRevision)
      || (previousShadow?.ownerClientId === owner && Number.isInteger(previousRevision) && nextRevision < previousRevision)
      || (pending.owner && Number.isInteger(pending.revision) && nextRevision < pending.revision)) return false
    const live = bridge.liveUnread instanceof Map ? bridge.liveUnread.get(threadId) : undefined
    if (shadow?.hasUnreadTurn === false && pending.completion !== completedInstance?.(threadId)) {
      shadow.hasUnreadTurn = undefined
      shadow.unreadEvidence = ''
      settlePending(bridge, state, threadId, pending)
      safeRecord({ level: 'info', scope: 'codex-read-recovery', provider: 'codex',
        event: 'desktop-read-recovery-snapshot', outcome: 'superseded', taskRef: threadId,
        details: { reason: 'completed-instance-changed' } })
      return false
    }
    if (!Number.isFinite(pending.time) || clock() - pending.time > CODEX_DESKTOP_UNREAD_RECOVERY_MS) {
      settlePending(bridge, state, threadId, pending)
      return false
    }
    if (pending.invalidated || pending.refreshAgain || live !== pending.liveUnread && live?.hasUnreadTurn === true) {
      // Do not borrow read state from a request issued before the latest read
      // event/source edge. Other snapshot fields keep their existing path.
      shadow.hasUnreadTurn = previousShadow?.hasUnreadTurn
      shadow.unreadEvidence = previousShadow?.unreadEvidence || ''
      settlePending(bridge, state, threadId, pending)
      safeRecord({ level: 'info', scope: 'codex-read-recovery', provider: 'codex',
        event: 'desktop-read-recovery-snapshot', outcome: 'superseded', taskRef: threadId,
        details: { reason: pending.refreshAgain ? 'newer-source-edge' : 'newer-read-evidence' } })
      return false
    }
    settlePending(bridge, state, threadId, pending)
    if (shadow?.hasUnreadTurn !== false) return false
    if (live && live === pending.liveUnread && live.hasUnreadTurn === true) bridge.liveUnread.delete(threadId)
    safeRecord({ level: 'info', scope: 'codex-read-recovery', provider: 'codex',
      event: 'desktop-read-recovery-snapshot', outcome: live === pending.liveUnread ? 'observed' : 'superseded',
      taskRef: threadId, details: { reason: 'snapshot-read-confirmed', revision: nextRevision,
        previousRevision, requestedRevision: pending.revision,
        sameRevisionReadChanged: nextRevision === previousRevision && previousShadow?.hasUnreadTurn === true,
        clearedExactUnread: live === pending.liveUnread && live?.hasUnreadTurn === true } })
    return live === pending.liveUnread && pending.liveUnread?.hasUnreadTurn === true
  }

  function clear(bridge, revokeBinding = false) {
    if (!bridge || typeof bridge !== 'object') return
    codexDesktopUnreadRecoveryBridges.delete(bridge)
    if (revokeBinding !== true || !bridge.readStateBinding) {
      if (revokeBinding === true && bridge.readStateBootstrapOwner !== undefined) delete bridge.readStateBootstrapOwner
      return
    }
    delete bridge.readStateBinding
    if (bridge.readStateBootstrapOwner !== undefined) delete bridge.readStateBootstrapOwner
    clearPersistedBaseline(bridge)
    clearReboundEvidence(bridge)
    safeRecord({ level: 'info', scope: 'codex-read-recovery', provider: 'codex',
      event: 'desktop-read-binding', outcome: 'invalidated',
      details: { reason: 'transport-reset' } })
  }

  return {
    fingerprint,
    bindingChanged,
    bootstrapBinding,
    clearPersistedBaseline,
    persistenceFailed,
    notificationAccepted,
    snapshotAllowed,
    snapshotAccepted,
    clear
  }
}

/**
 * `read` for an EyPc-open live false or an exact read event, `unread` for an
 * exact unread event, null when there is no exact evidence at all. A refollow
 * snapshot is not exact evidence and is left to the caller.
 */
function desktopReadEvidence(input = {}) {
  const cached = input.liveUnread && typeof input.liveUnread === 'object' ? input.liveUnread : null
  const live = input.connected === true || cached?.ownerClientId === 'eypc-open' ? cached : null
  const shadow = input.shadow && typeof input.shadow === 'object' ? input.shadow : null
  if (cached?.ownerClientId === 'eypc-open' && cached.hasUnreadTurn === false) return 'read'
  const exact = shadow?.unreadEvidence === 'event'
    ? shadow
    : live?.unreadEvidence === 'event' ? live : null
  if (exact && typeof exact.hasUnreadTurn === 'boolean') return exact.hasUnreadTurn ? 'unread' : 'read'
  return null
}

function codexDesktopReadRevisionToken(value) {
  if (typeof value === 'string') {
    const text = value.trim()
    if (!text || text.length > 256 || /[\u0000-\u001f]/.test(text)) return ''
    return text
  }
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) return `n:${value}`
  return ''
}

/** Supported read-state revisions compare as opaque tokens. Missing support stays null. */
function codexDesktopReadRevisionsEqual(left, right) {
  const eventToken = codexDesktopReadRevisionToken(left)
  const currentToken = codexDesktopReadRevisionToken(right)
  if (!eventToken || !currentToken) return null
  return eventToken === currentToken
}

/**
 * `apply` only for a truthy event, or a falsy event tied to the exact current
 * completion and a verified v3 binding. Legacy/unversioned falsy, a changed
 * completion, a mismatched turn and unequal revisions only wake a reread.
 * Revisions are never ordered. `drop` means an open already superseded it.
 */
function codexDesktopFalsyReadAction(input = {}) {
  if (input.hasUnreadTurn !== false) return 'apply'
  if (input.openVerdict === false) return 'drop'
  if (input.openVerdict === 'reread') return 'reread'
  if (input.version !== 3 || !input.binding || !input.currentCompletion) return 'reread'
  if (input.eventTurn && input.currentTurn && input.eventTurn !== input.currentTurn) return 'reread'
  const revisionEqual = codexDesktopReadRevisionsEqual(input.eventRevision, input.currentRevision)
  if (revisionEqual === false) return 'reread'
  return input.eventTurn && input.eventTurn === input.currentTurn || revisionEqual === true ? 'apply' : 'reread'
}

/** The last Desktop-persisted connector value, or `unavailable` when none was ever recorded. */
function persistedConnectorUnread(known) {
  const unreadAuthority = known?.connectorUnreadAuthority === 'desktop-persisted'
    ? 'desktop-persisted'
    : 'unavailable'
  return {
    hasUnreadTurn: unreadAuthority === 'desktop-persisted' && known?.connectorHasUnreadTurn === true,
    unreadAuthority
  }
}

module.exports = {
  CODEX_DESKTOP_UNREAD_EVIDENCE_REVISION,
  createCodexDesktopUnreadStorage,
  parseCodexDesktopUnreadState,
  codexReadStateContextBinding,
  codexDesktopReadNotificationDecision,
  codexDesktopUnreadReadFailureReason,
  codexDesktopStartupReadBinding,
  codexDesktopPersistedReadBinding,
  createCodexDesktopUnreadRecovery,
  desktopReadEvidence,
  persistedConnectorUnread,
  codexDesktopReadRevisionsEqual,
  codexDesktopFalsyReadAction
}
