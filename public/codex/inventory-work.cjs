'use strict'

const { setImmediate } = require('node:timers')
const usage = require('./resource-usage.cjs')

// Private until both the topology and the end-of-scan witnesses are accepted.
// Retain parsed evidence only. Never replace a newer live read, including a
// later read of the same file that covered more of a Turn.
function createInventoryWork({ prepare, resolve, trackerFor, inputFor, reduce }) {
  // On the next scan, thousands of existing trackers may still need their
  // first decision. Prepare those reductions in the same yielding pass.
  // Any intervening watcher read, file/Turn change or new input invalidates
  // the result. Live transitions are applied by the original reducer only.
  function prepareTracker(row, turn, prepared) {
    const tracker = trackerFor?.(row.id)
    if (!tracker || tracker.decisionState || tracker.rolloutPendingRootStart || !turn.id
      || !['completed', 'inProgress', 'failed', 'interrupted'].includes(turn.status)) return
    const file = resolve(row)
    if (!file || tracker.candidate !== file.candidate || tracker.dev !== file.stat.dev
      || tracker.ino !== file.stat.ino || tracker.ctimeMs !== file.stat.ctimeMs || tracker.signature !== `${file.stat.size}:${file.stat.mtimeMs}`) return
    const seed = inputFor(file.candidate)
    if (!seed || seed.turnId !== turn.id || seed.size !== file.stat.size || seed.mtimeMs !== file.stat.mtimeMs
      || seed.dev !== file.stat.dev || seed.ino !== file.stat.ino || seed.ctimeMs !== file.stat.ctimeMs) return
    const correlations = tracker.inputTurnId === turn.id ? tracker.inputCorrelations : undefined
    let state
    try { state = reduce(file.candidate, file.stat, correlations, 0, turn.id) } catch { return }
    if (!state) return
    prepared.set(tracker, (stat, id, current) => {
      if (tracker.decisionState || turn.id !== id || current !== correlations || inputFor(file.candidate) !== seed
        || stat.ino !== file.stat.ino || stat.dev !== file.stat.dev
        || stat.size !== file.stat.size || stat.mtimeMs !== file.stat.mtimeMs || stat.ctimeMs !== file.stat.ctimeMs) return null
      usage.count('preparedTrackers')
      return state
    })
  }
  async function warm(rows, turns, priority, current) {
    const staged = []
    const prepared = new WeakMap()
    let owner
    const draft = {
      stage(cache, candidate, next) {
        staged.push({ owner, cache, candidate, before: cache.get(candidate), next })
      }
    }
    const urgent = [], history = []
    for (const row of rows) {
      const turn = turns.get(row.id)
      if (!turn) continue
      const active = turn.status === 'inProgress' || row.status?.type === 'active' || priority(row.id)
      if (active) urgent.push(row)
      else history.push(row)
    }
    const start = Date.now()
    let slice = start
    for (const work of [urgent, history]) {
      for (const row of work) {
        const cost = Date.now() - slice
        if (cost >= 8) {
          usage.count('slices')
          usage.count('slicePeak', cost)
          await new Promise(done => setImmediate(done))
          if (!current()) { usage.count('superseded'); return null }
          slice = Date.now()
        }
        owner = row
        const turn = turns.get(row.id)
        prepare(row, turn, draft)
        prepareTracker(row, turn, prepared)
      }
    }
    usage.count('slicePeak', Date.now() - slice)
    usage.elapsed('decisions', Date.now() - start)
    return () => {
      let checked, file
      for (const { owner, cache, candidate, before, next } of staged) {
        if (cache.get(candidate) !== before) continue
        if (checked !== owner) {
          checked = owner
          file = resolve(owner)
        }
        const stat = file?.stat
        if (file?.candidate === candidate && stat?.dev === next.dev && stat.ino === next.ino
          && stat.size === next.size && stat.mtimeMs === next.mtimeMs && stat.ctimeMs === next.ctimeMs) cache.set(candidate, next)
      }
      staged.length = 0
      return prepared
    }
  }
  return { warm, enabled: process.env?.EYPC_RESOURCE_COLD !== '0' }
}

module.exports = { createInventoryWork }
