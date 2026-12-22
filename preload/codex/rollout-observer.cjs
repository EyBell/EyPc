'use strict'

const usage = require('./resource-usage.cjs')

function createRolloutObserver({ fs, process, execFile, ownPidOf, resolve }) {
  const enabled = process.env?.EYPC_RESOURCE_WATCH !== '0'
  const directories = new Map()
  const batches = new Map()

  function watchDirectory(directory, name, listener) {
    if (!enabled) return fs.watch(directory, { persistent: false }, listener)
    let group = directories.get(directory)
    if (!group) {
      const listeners = new Map()
      const watcher = fs.watch(directory, { persistent: false }, (event, file) => {
        if (directories.get(directory) !== group) return
        const matches = file ? listeners.get(String(file)) : null
        if (file && !matches) return
        const selected = file ? [...matches] : [...listeners.values()].flatMap(set => [...set])
        for (const entry of selected) entry.listener(event, file)
      })
      group = { watcher, listeners }
      directories.set(directory, group)
      watcher.unref?.()
      watcher.on?.('error', () => {
        if (directories.get(directory) !== group) return
        directories.delete(directory)
        try { watcher.close() } catch {}
        for (const set of [...listeners.values()]) for (const entry of [...set]) entry.error?.()
        listeners.clear()
      })
    } else usage.count('directoryShared')
    const set = group.listeners.get(name) || new Set()
    group.listeners.set(name, set)
    const entry = { listener }
    set.add(entry)
    return {
      target: directory,
      get closed() { return !set.has(entry) },
      on(event, fn) { if (event === 'error') entry.error = fn },
      close() {
        if (!set.delete(entry) || set.size) return
        group.listeners.delete(name)
        if (group.listeners.size || directories.get(directory) !== group) return
        directories.delete(directory)
        group.watcher.close()
      }
    }
  }

  function probe(candidates, options = {}) {
    if (process.platform !== 'darwin' || typeof execFile !== 'function') return Promise.resolve(null)
    const paths = [...new Set((Array.isArray(candidates) ? candidates : [])
      .filter((candidate) => typeof candidate === 'string' && candidate && !/[\r\n]/.test(candidate)))]
    if (!paths.length) return Promise.resolve(new Map())
    const budgetMs = options.timeoutMs ?? 3_000
    const deadline = Date.now() + budgetMs
    const probeGroup = (group, timeout) => new Promise((resolve) => {
      const started = Date.now()
      const finish = (error, stdout, stderr) => {
        usage.elapsed('probe', Date.now() - started)
        if (error && (Number(error.code) !== 1 || stderr)) usage.count('probeErrors')
        // With diagnostics from lsof a negative may be a failed scan, not a closure.
        if (enabled && Number(error?.code) === 1 && stderr) { resolve(null); return }
        const code = error?.code
        if (error && ['E2BIG', 'ETIMEDOUT', 'ENOBUFS', 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER'].includes(code) && group.length > 1) {
          resolve('split')
          return
        }
        if (error && code !== 1 && String(code) !== '1') {
          resolve(null)
          return
        }
        const exact = new Set(group)
        const opened = new Map()
        const ownPid = Number(ownPidOf()) || 0
        let pid = 0
        let command = ''
        let access = ''
        for (const line of String(stdout || '').split(/\r?\n/)) {
          if (!line) continue
          if (line[0] === 'p') {
            pid = Number(line.slice(1)) || 0
            command = ''
            access = ''
          } else if (line[0] === 'c') command = line.slice(1).toLowerCase()
          else if (line[0] === 'f') access = ''
          else if (line[0] === 'a') access = line.slice(1)
          else if (line[0] === 'n') {
            const candidate = line.slice(1)
            if (pid > 0 && pid !== ownPid && command.startsWith('codex') && exact.has(candidate)) {
              opened.set(candidate, access === 'w' || access === 'u' || opened.get(candidate) === true)
            }
          }
        }
        for (const candidate of group) if (!opened.has(candidate)) opened.set(candidate, null)
        resolve(opened)
      }
      try {
        // For the latency-sensitive targeted read, let lsof intersect the same
        // command prefix and files we verify below before scanning descriptors.
        const filter = options.targeted ? ['-a', '-c', '/^codex/i'] : []
        usage.count('probeStarts')
        usage.count('probePaths', group.length)
        execFile('/usr/sbin/lsof', ['-n', ...filter, '-Fpcfan', '--', ...group], {
          windowsHide: true, timeout, maxBuffer: 256 * 1024
        }, finish)
      } catch (error) {
        finish(error)
      }
    })
    const visit = async (group, timeout) => {
      if (timeout <= 0) return null
      const opened = await probeGroup(group, timeout)
      if (opened !== 'split') return opened
      const merged = new Map()
      const midpoint = Math.ceil(group.length / 2)
      for (const part of [group.slice(0, midpoint), group.slice(midpoint)]) {
        const result = await visit(part, deadline - Date.now())
        if (result) for (const [candidate, writable] of result) merged.set(candidate, writable)
      }
      return merged
    }
    if (!enabled || options.targeted) return visit(paths, budgetMs)
    // Only combine background requests arriving before dispatch with the
    // same time budget. A later probe must not borrow an older negative.
    let batch = batches.get(budgetMs)
    if (!batch) {
      batch = { paths: new Set() }
      batches.set(budgetMs, batch)
      batch.read = Promise.resolve().then(() => {
        batches.delete(budgetMs)
        return visit([...batch.paths], budgetMs)
      })
    }
    for (const file of paths) batch.paths.add(file)
    return batch.read
  }

  async function cold(timeoutMs, rows, turns, sideRelations, targeted = false, firstWriter) {
    if (process.platform !== 'darwin' || typeof execFile !== 'function') return null
    const candidates = new Map()
    for (const thread of rows) {
      const turn = turns.latest.get(thread.id)
      const detachedRootStop = turn?.status === 'interrupted' && sideRelations && !sideRelations.has(thread.id)
      if (thread.codexhostExternal === true || !turns.readSucceededIds.has(thread.id)
        || !turn?.id || !turn.startedAt || turn.interruptedAt && !detachedRootStop
        || !['inProgress', 'interrupted'].includes(turn.status)
        || !(['notLoaded', 'active'].includes(thread.status?.type) || detachedRootStop && thread.status?.type === 'idle')
        || thread.status?.activeFlags?.length) continue
      const rollout = resolve(thread)
      if (!rollout) continue
      candidates.set(thread.id, rollout)
    }
    if (!candidates.size) return null
    // Never reuse an early negative. An initially empty rollout can get a
    // writer between dispatch and the response. Preserve the normal probe.
    const probeAt = Date.now()
    if (firstWriter && candidates.size === 1 && candidates.has(firstWriter.id) && !sideRelations.has(firstWriter.id)) {
      const rollout = candidates.get(firstWriter.id)
      const turn = turns.latest.get(firstWriter.id)
      if (await firstWriter.confirm(rollout, turn)) {
        rollout.writable = true
        rollout.writerProof = firstWriter
        return candidates
      }
    }
    const opened = await probe([...candidates.values()].map(({ candidate }) => candidate), {
      timeoutMs: timeoutMs - Math.max(0, Date.now() - probeAt), targeted
    }).catch(() => null)
    if (!opened) return null
    for (const rollout of candidates.values()) rollout.writable = opened.get(rollout.candidate) === true
    return candidates
  }

  return { probe, watchDirectory, cold, enabled }
}

module.exports = { createRolloutObserver }
