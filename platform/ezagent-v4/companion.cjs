'use strict'


const { createHmac, randomBytes, randomUUID } = require('node:crypto')
const { performance } = require('node:perf_hooks')
const { createCompanionTaskKernel, isKnownTaskPhase } = require('../../preload/companion/task-kernel.cjs')

const PAGE_SIZE = 256
const MAX_ROOTS = 10000
const SNAPSHOT_TTL_MS = 5000
const initialConfiguration = {
  enabled: true,
  providers: { codex: true, claude: false, cursor: false, orca: false }
}

function revision(value) {
  return Number.isSafeInteger(value) && value >= 0 ? value : 0
}

function reject(code) {
  const error = new Error(code)
  error.code = code
  throw error
}

function pageInput(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) reject('invalid_input')
  const keys = Object.keys(input)
  if (keys.length === 0) return { start: true }
  const fields = ['workerGeneration', 'packageRevision', 'topologyRevision', 'offset']
  if (keys.length !== fields.length || fields.some(field => !Object.hasOwn(input, field))) reject('invalid_input')
  if (typeof input.workerGeneration !== 'string'
    || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(input.workerGeneration)) {
    reject('invalid_input')
  }
  for (const field of ['packageRevision', 'topologyRevision', 'offset']) {
    if (!Number.isSafeInteger(input[field]) || input[field] < 0) reject('invalid_input')
  }
  if (input.offset % PAGE_SIZE !== 0) reject('snapshot_offset_invalid')
  return { start: false, ...input }
}

function createPlatformCompanion(kernel = createCompanionTaskKernel({ initialConfiguration }), options = {}) {
  const now = typeof options.now === 'function' ? options.now : () => performance.now()
  const workerGeneration = randomUUID()
  const referenceKey = randomBytes(32)
  let frozen = null

  function anonymize(task) {
    return {
      taskRef: `h:${createHmac('sha256', referenceKey).update(task.key).digest('hex').slice(0, 32)}`,
      phase: isKnownTaskPhase(task.phase) ? task.phase : 'unknown',
      unread: task.unreadKnown ? task.unread === true : null,
      semanticRevision: revision(task.semanticRevision),
      canOpen: false
    }
  }

  function inspect(snapshot) {
    const providerStatus = snapshot.providerHealth?.codex?.status
    const sourceStatus = providerStatus === 'ready' || providerStatus === 'degraded'
      ? providerStatus
      : 'unavailable'
    const roots = sourceStatus === 'unavailable'
      ? []
      : snapshot.tasks.filter(task => task.provider === 'codex' && !task.hidden)
    return {
      workerGeneration,
      packageRevision: revision(snapshot.packageRevision),
      topologyRevision: revision(snapshot.topologyRevision),
      sourceStatus,
      complete: sourceStatus === 'ready' && snapshot.complete === true,
      roots
    }
  }

  function readSnapshot() {
    const viewed = inspect(kernel.getLatest())
    return {
      workerGeneration: viewed.workerGeneration,
      packageRevision: viewed.packageRevision,
      topologyRevision: viewed.topologyRevision,
      sourceStatus: viewed.sourceStatus,
      complete: viewed.complete && viewed.roots.length <= PAGE_SIZE,
      tasks: viewed.roots.slice(0, PAGE_SIZE).map(anonymize)
    }
  }

  function freeze() {
    const current = now()
    if (frozen && current - frozen.capturedAt < SNAPSHOT_TTL_MS) return frozen
    const viewed = inspect(kernel.getLatest())
    if (viewed.roots.length > MAX_ROOTS) reject('snapshot_limit_exceeded')
    frozen = {
      capturedAt: current,
      workerGeneration: viewed.workerGeneration,
      packageRevision: viewed.packageRevision,
      topologyRevision: viewed.topologyRevision,
      sourceStatus: viewed.sourceStatus,
      complete: viewed.complete,
      tasks: viewed.roots.map(anonymize)
    }
    return frozen
  }

  function pageAt(snapshot, offset) {
    const length = snapshot.tasks.length
    const inPage = offset < length
    const emptyTail = offset === length && length % PAGE_SIZE === 0
    if (!inPage && !emptyTail) reject('snapshot_offset_invalid')
    return {
      workerGeneration: snapshot.workerGeneration,
      packageRevision: snapshot.packageRevision,
      topologyRevision: snapshot.topologyRevision,
      sourceStatus: snapshot.sourceStatus,
      complete: snapshot.complete,
      tasks: snapshot.tasks.slice(offset, offset + PAGE_SIZE)
    }
  }

  function readSnapshotPage(input) {
    const request = pageInput(input)
    if (request.start) return pageAt(freeze(), 0)
    const current = now()
    if (!frozen || current - frozen.capturedAt >= SNAPSHOT_TTL_MS) reject('snapshot_expired')
    if (request.workerGeneration !== frozen.workerGeneration
      || request.packageRevision !== frozen.packageRevision
      || request.topologyRevision !== frozen.topologyRevision) {
      reject('snapshot_identity_mismatch')
    }
    return pageAt(frozen, request.offset)
  }

  return { workerGeneration, readSnapshot, readSnapshotPage, close: () => kernel.close() }
}

module.exports = { createPlatformCompanion, pageInput, reject, PAGE_SIZE, MAX_ROOTS, SNAPSHOT_TTL_MS }
