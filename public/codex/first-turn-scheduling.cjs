'use strict'

// Reserve the rest of the 800 ms internal target for projection and Float.
// Scheduling hints never create a member or decide whether a Turn is live.
const PRIORITY_MS = 550
const EARLY_WRITER_TIMEOUT_MS = 250
const START_TAIL_BYTES = 256 * 1024

function createFirstTurnScheduling({ timers, reads, scopeCurrent, probe, proofOf, sameProof, readTail, runtimeState }) {
  // One drain sees every target already in the Map. Do not share deadlines,
  // reads or results. A wake during a drain must be able to schedule the next.
  let scheduled = false
  function scheduleDrain(run, enqueue) {
    if (scheduled) return
    scheduled = true
    enqueue(() => {
      scheduled = false
      run()
    })
  }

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

  // One drain listener per stream. A write that returned false is already
  // accepted. Do not resubmit it. Only unsent work may be reordered.
  // Keep separate, bounded FIFO queues so a cold scan cannot occupy a
  // foreground slot or jump ahead of an active turn and its membership read.
  const pipes = new WeakMap()
  // Short buffer flushes can overlap a worker completing. Actual writes
  // still wait for drain, even with evidence of recent fast drains.
  const drains = new WeakMap()
  function flushing(input) {
    const pipe = pipes.get(input), recent = drains.get(input)
    const now = Date.now()
    return pipe?.blocked && now >= pipe.since && now - pipe.since < 4
      && recent?.count >= 3 && now >= recent.at && now - recent.at <= 500
  }
  function noteBlocked(input) {
    if (typeof input.once !== 'function' || typeof input.off !== 'function') return
    let state = pipes.get(input)
    if (!state) {
      const queue = new Set(), foreground = new Set()
      state = { queue, foreground, blocked: false }
      pipes.set(input, state)
      const close = () => {
        if (!pipes.delete(input)) return
        input.off('drain', resume)
        input.off('close', close)
        input.off('error', close)
        input.off('finish', close)
        for (const retry of foreground) retry(true)
        for (const retry of queue) retry(true)
      }
      const resume = () => {
        const now = Date.now()
        const recent = drains.get(input)
        if (now >= state.since && now - state.since <= 4) {
          const count = recent && now >= recent.at && now - recent.at <= 500 ? recent.count + 1 : 1
          drains.set(input, { at: now, count: Math.min(count, 3) })
        } else drains.delete(input)
        state.blocked = false
        // Re-evaluate priority on every slot, also after a synchronous
        // callback enqueues more work or observes the stream closing.
        while (foreground.size || queue.size) {
          const ready = foreground.size ? foreground : queue
          ready.values().next().value(false)
          if (state.blocked || pipes.get(input) !== state) return
        }
        close()
      }
      state.resume = resume
      input.once('close', close)
      input.once('error', close)
      input.once('finish', close)
    }
    if (!state.blocked) {
      state.since = Date.now()
      state.blocked = true
      input.once('drain', state.resume)
    }
  }

  function closed(input, stream) {
    return !input || input !== stream() || input.destroyed || input.writableEnded || input.writable === false
  }

  function coldWrite(stream, current, timeout, submit, error, foreground = false) {
    const input = stream()
    if (closed(input, stream)) return Promise.reject(error('process-exited', 'Codex App Server stream closed'))
    if (input.writableLength > 0 && input.writableNeedDrain) noteBlocked(input)
    const pipe = pipes.get(input)
    const queue = foreground ? pipe?.foreground : pipe?.queue
    if (!queue) return submit(timeout)
    // Two inventory pools of sixteen members, and a separate allowance for
    // sixteen foreground members with two reads per member. Do not allocate
    // an RPC id or reset its response budget when the stream drains.
    if (queue.size >= 32) return Promise.reject(error('timeout', 'Codex App Server write queue full'))
    const deadline = Date.now() + timeout
    return new Promise((resolve, reject) => {
      const expired = () => reject(error('timeout', 'Codex App Server write queue timed out'))
      const timer = timers.setTimeout(() => { if (queue.delete(retry)) expired() }, timeout)
      function retry(ended) {
        if (!queue.delete(retry)) return
        timers.clearTimeout(timer)
        try {
          if (ended || closed(input, stream)) return reject(error('process-exited', 'Codex App Server stream closed'))
          if (current?.() === false) return resolve(null)
          const left = Math.min(timeout, deadline - Date.now())
          if (left <= 0) return expired()
          resolve(submit(left))
        } catch (reason) { reject(reason) }
      }
      queue.add(retry)
    })
  }

  // A delivered request waiting on the server need not stall the entire
  // initial scan. Yield borrowed slots immediately for any unsent work,
  // degraded dispatch, stale generation, large backlog or pipe pressure.
  function coldBusy(pending, input) {
    if (pending.size || (input?.writableNeedDrain && !flushing(input)) || input?.destroyed || input?.writableEnded) return true
    if (!reads.size) return false
    if (reads.size > 4 || input?.writableNeedDrain !== false || input.writable === false) return true
    const now = Date.now()
    let members = 0
    for (const batch of reads.values()) {
      if (!batch.size || (members += batch.size) > 4) return true
      for (const target of batch.values()) {
        const age = now - target.requestedAt
        const wait = target.requestedAt - target.queuedAt
        if (!target.requestedAt || !(age >= 0 && age <= 500 && wait >= 0 && wait <= 40)
          || target.expired || target.settled || !scopeCurrent(target.scope)) return true
      }
    }
    return false
  }

  // Only the first large inventory can borrow slots. All workers take
  // from the same cursor. Retire the next available worker, not necessarily
  // the last one added: a retry can keep that worker occupied much longer.
  function coldPool(startedAt, busy) {
    // Only scheduling signals and a pending yield belong to the scan.
    // Workers keep independent deadlines, data and results.
    let pools = 0, unstable = false, fastAt = -Infinity, fastMs = Infinity
    let earlyAt = -Infinity, pairedAt = -Infinity
    const run = async (limit, size, worker) => {
      if (size < 1024) {
        return Promise.all(Array.from({ length: Math.min(limit, size) }, () => worker()))
      }
      pools++
      let width = limit, retiring = 0, attempts = 0, slow = 0, normal = 0
      let baseline = 0, intermediate = 0, settling = false, marginal = false
      let since = Date.now()
      const wave = []
      // issued is the next index. At limit - 1 the initial wave is full.
      let checkpoint = limit - 1 + 6 * limit
      let running = 0, failed = false
      return new Promise((resolve, reject) => {
        const finish = () => { if (--running === 0) resolve() }
        const launch = (n, period = 0, defer = 0) => {
          running += n
          for (let k = 0; k < n; k++) {
            // Do not re-enter a worker while it still owns the next index.
            // Start the base wave immediately. Put each borrowed worker
            // at the midpoint of its share of the measured service wave
            // so additions avoid both bursts at the wave boundaries.
            const wait = defer || (period && timers?.setTimeout ? Math.round(period * (k + 0.5) / n) : 0)
            const ready = wait ? new Promise(done => timers.setTimeout(done, wait)) : Promise.resolve()
            let last = NaN
            const sample = issued => {
              const now = Date.now()
              const elapsed = now - last
              last = now
              return check(issued, elapsed, now)
            }
            ready.then(() => worker(sample)).then(finish, error => {
              failed = true
              reject(error)
            })
          }
        }
        function grow(issued, n) {
          width += n
          wave.length = 0
          // Discard a transition wave of replies from the old width.
          settling = true
          checkpoint = issued + n + width
          launch(n, reads?.size ? baseline / 6 : 0)
        }
        function retire(issued, interrupted) {
          // A rising pair of early responses on the shared transport is
          // enough to reserve two foreground slots in each active queue.
          // An ordinary busy signal still gives back only borrowed capacity.
          const reserve = unstable && pools > 1 && reads?.size && limit > 2 ? 2 : 0
          retiring = width - limit + reserve - 1
          width = limit - reserve
          // A transient foreground burst can clear before the scan ends.
          // Re-probe once, after all borrowed slots have been given back.
          settling = interrupted && attempts < 2
          checkpoint = settling ? issued + limit : Infinity
          return true
        }
        // One wave of history is enough to notice a service that just became
        // serial. Waiting for the six-wave throughput sample would let bulk
        // requests refill the buffer ahead of the next foreground operation.
        function stalled(issued, now) {
          // Ignore one straggler. Elapsed time for a rolling width minus
          // one may not exceed 1.5 times the original per-wave latency.
          const slot = issued % (width - 1)
          const previous = wave[slot]
          wave[slot] = now
          return reads?.size && previous !== undefined && (now - previous) * 4 > baseline
        }
        function check(issued, elapsed, now) {
          if (failed) return true
          if (retiring) { retiring--; return true }
          if (width > limit && busy()) return retire(issued, true)
          // A newly serial queue can return its first few items faster
          // than parallel service, with increasing response times. Look
          // for two distinct completions within one wave. The baseline
          // spans six waves. A single quick reply does not stop growth.
          if (width > limit && reads?.size && elapsed > 0 && elapsed * 7 < baseline) {
            if (now > fastAt && (now - fastAt) * 6 < baseline && elapsed > fastMs) unstable = true
            if (elapsed * 9 < baseline) {
              fastAt = now
              fastMs = elapsed
            }
          }
          // Reordering can hide the second quick reply. A short service
          // followed within one wave by a late completion is also evidence
          // of a shared backlog. Equal timestamps are one observation.
          if (width > limit && pools > 1 && reads?.size && elapsed > 0) {
            if (elapsed * 8 < baseline) {
              if (now === earlyAt) pairedAt = now
              earlyAt = now
            } else if (earlyAt > pairedAt && now > earlyAt && (now - earlyAt) * 6 < baseline
              && elapsed * 5 > baseline) unstable = true
          }
          if (width > limit && unstable) return retire(issued, false)
          if (width > limit && stalled(issued, now)) return retire(issued, false)
          // Two consecutive waits beyond twice the original wave
          // confirm the backlog. Reserve another foreground pair and
          // restore the base width after one healthy wave.
          if (width === limit && limit > 2 && pools > 1 && baseline && unstable && reads?.size && elapsed > baseline / 3) {
            if (++slow >= 2) {
              width = limit - 2
              retiring = limit - width - 1
              checkpoint = Infinity
              return true
            }
          } else slow = 0
          if (width < limit) {
            if (elapsed > 0 && elapsed * 4 <= baseline) normal++
            else normal = 0
            if (normal >= width && !busy()) {
              launch(limit - width)
              width = limit
              normal = 0
            }
            return false
          }
          // An isolated reply in less than half a wave is ambiguous. Hold
          // just its slot until the expected time. The worker will check
          // scope and pressure again before claiming any more work.
          if (issued < size && width > limit && reads?.size && elapsed > 0
            && elapsed * 12 < baseline && timers?.setTimeout) {
            launch(1, 0, Math.round(baseline / 6 - elapsed))
            return true
          }
          if (issued < checkpoint) return false
          const ms = now - since
          since = now
          checkpoint = issued + 6 * width
          if (settling) { settling = false; return false }
          const left = size - issued + width
          const remaining = 13500 - (now - startedAt)
          if (width === limit) {
            if (unstable || busy()) return false
            if (ms <= 0 || ms > 1200 || left < 7 * limit || left * ms <= remaining * 6 * limit) {
              checkpoint = Infinity
              return false
            }
            attempts++
            baseline = ms
            intermediate = 0
            marginal = false
            grow(issued, Math.min(4, Math.ceil(left * ms / (6 * Math.max(1, remaining))) - limit))
          } else {
            // Check every six waves, including late changes to a serial
            // service. Guard response time as well as aggregate throughput.
            if (ms <= 0 || ms > baseline * 1.2 || ms * limit >= baseline * width * 0.95) {
              return retire(issued, false)
            }
            // One straggler can move a reply across a sample boundary.
            // Require consecutive misses only for marginal second-step
            // gains. Foreground, backpressure and a stall never wait.
            const missed = width > limit + 4 && ms * (limit + 4) >= intermediate * width
            if (missed && marginal) return retire(issued, false)
            marginal = missed
            // Add at most two more only with >10% observed gain and a
            // projection that leaves <650 ms for validation and publication.
            if (width === limit + 4 && left >= 12 * width
              && ms * limit < baseline * width * 0.9 && left * ms > (remaining + 850) * 6 * width) {
              intermediate = ms
              // Reserve an extra position per pool during targeted reads.
              grow(issued, reads?.size ? 1 : 2)
            }
          }
          return false
        }
        launch(limit)
      }).finally(() => { pools-- })
    }
    // Each queue keeps its own deadline. Coalesce simultaneous yields, so
    // neither queue can take the other one's turn on the shared transport.
    let pause
    run.pause = schedule => pause ||= new Promise(resolve => schedule(() => {
      pause = undefined
      resolve()
    }))
    return run
  }


  return { prioritize, scheduleDrain, beforeBulkWork, prefetchWriter, coldBusy, coldPool, noteBlocked, coldWrite }
}

module.exports = { createFirstTurnScheduling }
