'use strict'

const { createHmac, randomBytes, randomUUID } = require('node:crypto')
const { createCompanionTaskKernel, isKnownTaskPhase } = require('../../preload/companion/task-kernel.cjs')

const MAX_TASKS = 256
const initialConfiguration = {
  enabled: true,
  providers: { codex: true, claude: false, cursor: false, orca: false }
}

function revision(value) {
  return Number.isSafeInteger(value) && value >= 0 ? value : 0
}

function createPlatformCompanion(kernel = createCompanionTaskKernel({ initialConfiguration })) {
  const workerGeneration = randomUUID()
  const referenceKey = randomBytes(32)

  function readSnapshot() {
    const snapshot = kernel.getLatest()
    const providerStatus = snapshot.providerHealth.codex?.status
    const sourceStatus = providerStatus === 'ready' || providerStatus === 'degraded'
      ? providerStatus
      : 'unavailable'
    const roots = sourceStatus === 'unavailable'
      ? []
      : snapshot.tasks.filter(task => task.provider === 'codex' && !task.hidden)
    const tasks = roots.slice(0, MAX_TASKS).map(task => ({
      taskRef: `h:${createHmac('sha256', referenceKey).update(task.key).digest('hex').slice(0, 32)}`,
      phase: isKnownTaskPhase(task.phase) ? task.phase : 'unknown',
      unread: task.unreadKnown ? task.unread === true : null,
      semanticRevision: revision(task.semanticRevision),
      canOpen: false
    }))
    return {
      workerGeneration,
      packageRevision: revision(snapshot.packageRevision),
      topologyRevision: revision(snapshot.topologyRevision),
      sourceStatus,
      complete: sourceStatus === 'ready' && snapshot.complete === true && roots.length <= MAX_TASKS,
      tasks
    }
  }

  return { readSnapshot, close: () => kernel.close() }
}

module.exports = { createPlatformCompanion }
