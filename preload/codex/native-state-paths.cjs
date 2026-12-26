'use strict'

/**
 * Resolves paths rooted at `$CODEX_HOME` (or `~/.codex` when unset) and
 * validates that a rollout file a thread claims to own actually lives
 * inside them.
 *
 * `codexNativeStatePaths` locates the native global-state file and its
 * backup; `codexInventoryMembershipRoots` locates the two session
 * directories under it. `codexPathInside` is a plain containment check on
 * two resolved paths -- no filesystem contact of its own -- and
 * `codexThreadRolloutCandidate` uses it to reject a thread's claimed
 * rollout path if it has been symlinked outside the sessions root, then
 * confirms the target is a non-empty regular file before handing back a
 * stat the caller can read the tail of. Tail reads return the covered range
 * after checking the file signature and share a bounded buffer cache.
 *
 * `process`, `path`, `os` and `fs` are injected rather than reached for:
 * read from the global, `process` resolves to a different object inside a
 * vm sandbox than the one the entry sees.
 */

const usage = require('./resource-usage.cjs')
const { decisionTailText } = require('./rollout-lines.cjs')
const CODEX_NATIVE_STATE_PATHS_REVISION = 'codex-native-state-paths-v1'
const ROLLOUT_TAIL_CACHE_BYTES = 8 * 1024 * 1024

function rolloutTailText(entry, maximumBytes, sample, prior) {
  const { buffer, size: fileSize } = entry
  const length = Math.min(fileSize, maximumBytes, buffer.length)
  let start = buffer.length - length
  if (fileSize > length) {
    const newline = buffer.indexOf(0x0a, start)
    start = newline >= 0 ? newline + 1 : buffer.length
  }
  if (sample) {
    sample.readStart = fileSize - length
    sample.start = fileSize - buffer.length + start
  }
  return Number.isSafeInteger(sample?.decisionAppend) && sample.decisionAppend >= 0
    ? decisionTailText(entry, start, sample.decisionAppend, prior, sample) : buffer.toString('utf8', start)
}

function continuousRolloutInput(stat, mtimeMs, turnId, sample, cached) {
  return turnId && cached?.turnId === turnId && cached.dev === stat.dev && cached.ino === stat.ino
    && sample.start <= cached.size && (cached.size < stat.size
      || cached.size === stat.size && cached.mtimeMs === mtimeMs && cached.ctimeMs === stat.ctimeMs) ? cached : null
}

function rolloutInputSample(stat, sample, input, turnId, seed) {
  const sameTurn = !input.turnId || input.turnId === turnId
  return {
    readStart: seed?.size === stat.size ? Math.min(sample.readStart, seed.readStart ?? sample.readStart) : sample.readStart,
    asyncQuestionCovered: sameTurn && !input.asyncQuestionOverflow && !input.asyncQuestionUnordered
      && (sample.start === 0 || input.asyncQuestionTurnStarted === true || seed?.asyncQuestionCovered === true),
    asyncQuestionEdges: sameTurn ? input.asyncQuestionEdges : undefined,
    blockingQuestionEdges: sameTurn
      ? input.blockingQuestionEdges || (input.asyncQuestionTurnStarted || seed?.blockingQuestionEdges ? [] : undefined)
      : undefined,
    asyncQuestionTerminal: sameTurn ? input.asyncQuestionTerminal : undefined,
    ...(sameTurn && input.asyncQuestionFinalAnswer ? { asyncQuestionFinalAnswer: input.asyncQuestionFinalAnswer } : {}),
    asyncQuestionIdentityOverflow: sameTurn && input.asyncQuestionIdentityOverflow === true
  }
}

function createCodexNativeStatePaths(dependencies = {}) {
  const process = dependencies.process
  const path = dependencies.path
  const os = dependencies.os
  const fs = dependencies.fs
  if (!process || !path || !os || !fs) {
    throw new TypeError('codex native state paths requires process, path, os and fs')
  }
  const tailSamples = new Map()
  let lastTailKey
  let tailCacheBytes = 0
  // At most one cleared read buffer, counted inside the existing LRU budget.
  let clearedBuffer

  function codexNativeStatePaths() {
    const codexHome = typeof process.env.CODEX_HOME === 'string' && process.env.CODEX_HOME.trim()
      ? path.resolve(process.env.CODEX_HOME)
      : path.join(os.homedir(), '.codex')
    const primary = path.join(codexHome, '.codex-global-state.json')
    return { codexHome, primary, backup: `${primary}.bak` }
  }

  function codexInventoryMembershipRoots() {
    const { codexHome } = codexNativeStatePaths()
    return [
      path.join(codexHome, 'sessions'),
      path.join(codexHome, 'archived_sessions')
    ]
  }

  function codexPathInside(root, candidate) {
    const relative = path.relative(root, candidate)
    return relative === '' || Boolean(relative && !relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative))
  }

  function codexThreadRolloutCandidate(thread) {
    if (!thread || typeof thread.path !== 'string') return null
    const { codexHome } = codexNativeStatePaths()
    try {
      // A cold scan resolves both paths thousands of times. Use the native
      // resolver on macOS, retaining the containment and per-read stat checks.
      const resolve = process.platform === 'darwin' && typeof fs.realpathSync.native === 'function'
        ? fs.realpathSync.native : fs.realpathSync
      const sessionsRoot = resolve(path.join(codexHome, 'sessions'))
      const candidate = resolve(thread.path)
      if (!codexPathInside(sessionsRoot, candidate)) return null
      const stat = fs.statSync(candidate)
      if (!stat?.isFile?.() || !Number.isFinite(stat.size) || stat.size <= 0) return null
      return { candidate, stat }
    } catch {
      return null
    }
  }

  function readRolloutTail(candidate, stat, maximumBytes, sample) {
    if (!stat || !Number.isFinite(stat.size) || stat.size <= 0 || !Number.isFinite(maximumBytes) || maximumBytes <= 0) return ''
    const sampleKey = `${candidate}\0${stat.dev}\0${stat.ino}`
    const needed = Math.min(stat.size, maximumBytes)
    const cached = tailSamples.get(sampleKey)
    const current = cached && cached.size === stat.size && cached.mtimeMs === stat.mtimeMs && cached.ctimeMs === stat.ctimeMs
    if (current && cached.buffer.length >= needed) {
      // Promote only a matching version. A hot decision window should
      // survive interleaved reads of other threads within the byte budget.
      if (tailSamples.size > 1) {
        tailSamples.delete(sampleKey)
        tailSamples.set(sampleKey, cached)
      }
      lastTailKey = sampleKey
      usage.count('tailHit')
      return rolloutTailText(cached, maximumBytes, sample)
    }
    let descriptor
    let buffer
    // One fixed reason per failed sample. Keep paths, errors and bytes out
    // of the existing aggregate. A failed sample must not advance the cache.
    let failure = 'tailBufferError'
    try {
      buffer = clearedBuffer?.length === needed ? clearedBuffer : undefined
      clearedBuffer = undefined
      buffer ||= Buffer.alloc(needed)
      failure = 'tailOpenError'
      descriptor = fs.openSync(candidate, 'r')
      failure = 'tailReadError'
      // Wider plan/question windows on the *same* file version only need
      // the uncovered prefix. Never assume a growing file is append-only.
      const reuse = current && Number.isFinite(stat.ctimeMs) ? cached.buffer.length : 0
      const bytesRead = fs.readSync(descriptor, buffer, 0, needed - reuse, stat.size - needed)
      usage.count('tailReads')
      usage.count('tailBytes', bytesRead)
      if (bytesRead !== needed - reuse) {
        usage.count('tailErrors')
        usage.count('tailShort')
        return ''
      }
      failure = 'tailStatError'
      const after = typeof fs.fstatSync === 'function' ? fs.fstatSync(descriptor) : fs.statSync(candidate)
      if (after?.dev !== stat.dev || after?.ino !== stat.ino || after?.size !== stat.size || after?.mtimeMs !== stat.mtimeMs
        || (Number.isFinite(stat.ctimeMs) && after.ctimeMs !== stat.ctimeMs)) {
        usage.count('tailErrors')
        usage.count('tailChanged')
        return ''
      }
      failure = 'tailBufferError'
      if (reuse) cached.buffer.copy(buffer, needed - reuse)
    } catch {
      usage.count('tailErrors')
      usage.count(failure)
      return ''
    } finally {
      try { if (descriptor !== undefined) fs.closeSync(descriptor) } catch {}
    }
    // Even after rotation the previous window can supply candidate offsets.
    // Only use them against newly read, individually byte-verified lines.
    const prefix = `${candidate}\0`
    let previousKey = lastTailKey?.startsWith(prefix) ? lastTailKey : undefined
    if (!cached && !previousKey && tailSamples.size > 1) {
      // Interleaved writers can rotate before the next observation of this
      // path. Bound the search even when the cache holds many tiny files.
      let checked = 0
      for (const key of tailSamples.keys()) {
        if (key.startsWith(prefix)) { previousKey = key; break }
        if (++checked === 8) break
      }
    }
    const prior = cached || tailSamples.get(previousKey)
    const entry = { buffer, size: stat.size, mtimeMs: stat.mtimeMs, ctimeMs: stat.ctimeMs }
    if (buffer.length <= ROLLOUT_TAIL_CACHE_BYTES) {
      if (cached) {
        tailCacheBytes -= cached.buffer.length
        tailSamples.delete(sampleKey)
      }
      while (tailCacheBytes + buffer.length > ROLLOUT_TAIL_CACHE_BYTES && tailSamples.size) {
        const oldest = tailSamples.keys().next().value
        // After a verified rotation, displace the superseded file before
        // evicting an unrelated hot window. Preserve LRU among siblings.
        const remove = !cached && previousKey && tailSamples.has(previousKey)
          && !oldest.startsWith(prefix) ? previousKey : oldest
        tailCacheBytes -= tailSamples.get(remove).buffer.length
        tailSamples.delete(remove)
      }
      lastTailKey = sampleKey
      tailSamples.set(sampleKey, entry)
      tailCacheBytes += buffer.length
    }
    const text = rolloutTailText(entry, maximumBytes, sample, prior)
    // Only recycle a displaced window after all byte comparisons. For text
    // with little opaque data, the extra full-buffer clear costs more than it saves.
    if (cached && cached.buffer.length === needed && tailCacheBytes + needed <= ROLLOUT_TAIL_CACHE_BYTES
      && entry.ranges?.length) {
      let opaqueBytes = 0
      for (const range of entry.ranges) if (range.from !== undefined) opaqueBytes += range.to - range.from
      if (opaqueBytes >= needed / 2) clearedBuffer = cached.buffer.fill(0)
    }
    return text
  }

  function clearRolloutTailSamples() {
    clearedBuffer = undefined
    lastTailKey = undefined
    tailSamples.clear()
    tailCacheBytes = 0
  }

  function codexThreadWorktreeOrigin(thread) {
    if (typeof thread?.id !== 'string' || !thread.id
      || typeof thread.cwd !== 'string' || !path.isAbsolute(thread.cwd)) return ''
    const worktrees = path.join(codexNativeStatePaths().codexHome, 'worktrees')
    if (!codexPathInside(worktrees, path.resolve(thread.cwd))) return ''
    let descriptor
    try {
      const worktreeRoot = fs.realpathSync(worktrees)
      const cwd = fs.realpathSync(thread.cwd)
      if (cwd === worktreeRoot || !codexPathInside(worktreeRoot, cwd)) return ''
      const rollout = codexThreadRolloutCandidate(thread)
      if (!rollout?.candidate.endsWith('.jsonl')) return ''
      descriptor = fs.openSync(rollout.candidate, 'r')
      const stat = fs.fstatSync(descriptor)
      if (stat.dev !== rollout.stat.dev || stat.ino !== rollout.stat.ino || !stat.isFile()) return ''
      const buffer = Buffer.alloc(Math.min(stat.size, 64 * 1024))
      const length = fs.readSync(descriptor, buffer, 0, buffer.length, 0)
      const lineEnd = buffer.subarray(0, length).indexOf(10)
      if (lineEnd < 0) return ''
      const header = JSON.parse(buffer.subarray(0, lineEnd).toString('utf8'))
      const metadata = header?.payload
      return header?.type === 'session_meta' && metadata?.id === thread.id
        && (metadata.thread_source ?? thread.threadSource) === 'user'
        && !metadata.parent_thread_id && !metadata.forked_from_id && !metadata.attached_to_thread_id
        && typeof metadata.cwd === 'string' && path.isAbsolute(metadata.cwd) ? metadata.cwd : ''
    } catch {
      return ''
    } finally {
      if (descriptor !== undefined) {
        try { fs.closeSync(descriptor) } catch {}
      }
    }
  }

  function codexCompressedSideHistoryCandidate(thread) {
    const logicalPath = thread?.path
    if (typeof logicalPath !== 'string' || !path.isAbsolute(logicalPath) || !logicalPath.endsWith('.jsonl')) return null
    try {
      fs.lstatSync(logicalPath)
      return null
    } catch (error) {
      if (error?.code !== 'ENOENT') return null
    }
    const compressed = codexThreadRolloutCandidate({ path: `${logicalPath}.zst` })
    if (!compressed) return null
    try {
      const sibling = path.join(fs.realpathSync(path.dirname(logicalPath)), `${path.basename(logicalPath)}.zst`)
      return compressed.candidate === sibling ? { ...compressed, logicalPath } : null
    } catch {
      return null
    }
  }

  return {
    revision: CODEX_NATIVE_STATE_PATHS_REVISION,
    codexNativeStatePaths,
    codexInventoryMembershipRoots,
    codexPathInside,
    codexThreadRolloutCandidate,
    readRolloutTail,
    clearRolloutTailSamples,
    continuousRolloutInput,
    rolloutInputSample,
    rolloutTailCacheBytes: ROLLOUT_TAIL_CACHE_BYTES,
    codexThreadWorktreeOrigin,
    codexCompressedSideHistoryCandidate
  }
}

module.exports = {
  CODEX_NATIVE_STATE_PATHS_REVISION,
  createCodexNativeStatePaths
}
