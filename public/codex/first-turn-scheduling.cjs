'use strict'

// Reserve the rest of the 800 ms internal target for projection and Float.
// Scheduling hints never create a member or decide whether a Turn is live.
const PRIORITY_MS = 550
const EARLY_WRITER_TIMEOUT_MS = 250
const START_TAIL_BYTES = 256 * 1024

function createFirstTurnScheduling({ timers, reads, scopeCurrent, probe, proofOf, sameProof, readTail, runtimeState }) {
  function prioritize(pending, index, unknownRoot) {
    const now = Date.now()
    for (const [id, target] of pending) {
      const row = index?.rows.get(id)
      const possibleRoot = target.hint || row?.kind === 'user' || row?.kind === 'agent_created_thread'
      target.firstTurnUntil = !target.background && !target.registryRetry && possibleRoot
        && !row?.attachedParent && !row?.spawnParent && row?.archived !== 1 && unknownRoot(id)
        ? target.queuedAt + PRIORITY_MS : 0
    }
    // Older foreground retries also get their slot under a burst of new files.
    const rank = target => {
      if (target.background) return 2
      return target.firstTurnUntil > now || now - target.queuedAt >= PRIORITY_MS ? 0 : 1
    }
    pending.sort((a, b) => rank(a[1]) - rank(b[1]) || a[1].queuedAt - b[1].queuedAt)
  }

  async function beforeBulkWork() {
    // Let pending filesystem and RPC callbacks run before a synchronous
    // projection. Only wait for already dispatched work. Each request has
    // one absolute deadline across all stages, even if another one arrives.
    await new Promise(resolve => timers.setTimeout(resolve, 0))
    const now = Date.now()
    const contenders = []
    let deadline = now
    for (const [operation, targets] of reads) {
      for (const target of targets.values()) {
        if (!(target.firstTurnUntil > now) || !scopeCurrent(target.scope)) continue
        deadline = Math.max(deadline, target.firstTurnUntil)
        contenders.push(operation)
        break
      }
    }
    if (!contenders.length) return
    let timer
    try {
      await Promise.race([Promise.allSettled(contenders), new Promise(resolve => {
        timer = timers.setTimeout(resolve, Math.min(PRIORITY_MS, deadline - now))
      })])
    } finally {
      timers.clearTimeout(timer)
    }
  }

  // Look up the descriptor while the native Turn RPC is in flight. Read
  // no bytes until the caller has independently verified the user root.
  function prefetchWriter({ id, hint, proof, requestedAt, deadline, valid, timings }) {
    const startedAt = Date.now()
    if (!(deadline > startedAt)) return null
    const writer = probe([proof.candidate], {
      targeted: true, timeoutMs: Math.min(EARLY_WRITER_TIMEOUT_MS, deadline - startedAt)
    }).catch(() => null).then(opened => {
      timings.earlyWriterMs = Date.now() - startedAt
      return opened?.get(proof.candidate) === true
    })
    let sampledTurn
    const current = (rollout, turn) => Date.now() <= deadline && valid(turn)
      && (!sampledTurn || turn === sampledTurn)
      && rollout.candidate === proof.candidate && rollout.stat.dev === proof.dev
      && rollout.stat.ino === proof.ino && rollout.stat.size === proof.size
      && rollout.stat.mtimeMs === proof.mtimeMs && rollout.stat.ctimeMs === proof.ctimeMs
    return {
      id, current,
      async confirm(rollout, turn) {
        if (!current(rollout, turn) || !(await writer) || !current(rollout, turn)
          || !sameProof(proof, proofOf(hint))) return false
        const text = readTail(rollout.candidate, rollout.stat, START_TAIL_BYTES)
        if (!runtimeState?.matchesFirstTurnStart?.(text, turn, requestedAt)) return false
        sampledTurn = turn
        return true
      }
    }
  }

  return { prioritize, beforeBulkWork, prefetchWriter }
}

module.exports = { createFirstTurnScheduling }
