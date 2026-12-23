'use strict'

const { setTimeout, clearTimeout } = require('node:timers')
const usage = require('./resource-usage.cjs')
const END = '\n__eypc_index_end__\n'
const MAX_AGE = 30_000
const IDLE = 2_000

const ATTACHED_SIDES_SQL = `SELECT threads.id, attached_thread_parent_id AS parent, archived,
  receipt.last_published_turn AS turnId, receipt.first_unread_turn IS NOT NULL AS unread
  FROM threads LEFT JOIN thread_read_receipts AS receipt ON receipt.thread_id = threads.id
  WHERE threads.thread_source = 'user' AND attached_thread_parent_id IS NOT NULL ORDER BY threads.id`

// Only fixed discovery SELECTs and the version probe are submitted.
// One request at a time, no wait queue, no transaction across requests. Full
// roster witnesses and spawn proofs keep independent CLI processes.
function createInventoryReader(spawn) {
  let channel, retryAt = 0
  function stop(c = channel, error) {
    if (!c || channel !== c) return
    channel = undefined
    clearTimeout(c.timer)
    if (error) {
      retryAt = Date.now() + 60_000
      usage.count('sqlErrors')
      if (error.code === 'ETIMEDOUT') usage.count('sqlTimeouts')
    }
    c.pending?.reject(error || new Error('inventory-reader-closed'))
    c.pending = null
    try { c.child.stdin.destroy() } catch {}
    try { c.child.kill() } catch {}
  }

  function connect(bin, file, database) {
    const child = spawn(bin, ['-init', '/dev/null', '-batch', '-bail', '-readonly', '-json', file],
      { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
    const c = channel = { child, file, database, bin, identity: {}, until: Date.now() + MAX_AGE }
    const fail = () => stop(c, new Error('inventory-reader-unavailable'))
    child.once('error', fail)
    child.once('exit', fail)
    child.stdin.on('error', fail)
    child.stderr.on('error', fail)
    child.stderr.on('data', fail)
    child.stdout.on('error', fail)
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', chunk => {
      const job = c.pending
      if (!job) return fail()
      job.bytes += Buffer.byteLength(chunk)
      if (job.bytes > job.max + END.length) return fail()
      job.raw += chunk
      if (!job.raw.endsWith(END)) return
      const raw = job.raw.slice(0, -END.length)
      try {
        const decode = Date.now()
        const rows = JSON.parse(raw || '[]')
        if (!Array.isArray(rows)) return fail()
        usage.count('sqlDecodeMs', Date.now() - decode)
        usage.count('sqlRows', rows.length)
        usage.count('sqlBytes', job.bytes)
        usage.elapsed('sql', Date.now() - job.start)
        if (job.progress) {
          job.progress.receivedBytes = (job.progress.receivedBytes || 0) + job.bytes
          job.progress.cliMs = Date.now() - job.start
          job.progress.sharedReader = true
        }
        c.pending = null
        clearTimeout(c.timer)
        c.timer = setTimeout(() => stop(c), Math.min(IDLE, Math.max(0, c.until - Date.now())))
        c.timer.unref?.()
        job.resolve(rows)
      } catch { fail() }
    })
    usage.count('sqlStarts')
    return c
  }

  function query(c, sql, deadline, max, progress) {
    const start = Date.now()
    if (channel !== c || c.pending || start >= deadline) throw new Error('inventory-reader-not-current')
    clearTimeout(c.timer)
    return new Promise((resolve, reject) => {
      c.pending = { start, max, progress, resolve, reject, bytes: 0, raw: '' }
      c.timer = setTimeout(() => stop(c, Object.assign(new Error('sqlite-read-timeout'), { code: 'ETIMEDOUT' })), deadline - start)
      c.timer.unref?.()
      usage.count('sqlQueries')
      // A leading newline in the marker also frames an empty result.
      c.child.stdin.write(sql + ';\n.print\n.print __eypc_index_end__\n')
    })
  }

  async function read({ bin, file, database, sql, deadline, max, progress, witness }) {
    if (typeof spawn !== 'function' || process.platform !== 'darwin' || bin !== '/usr/bin/sqlite3'
      || !file.startsWith('/') || !database || process.env?.EYPC_RESOURCE_READER === '0'
      || process.env?.EYPC_RESOURCE_INDEX === '0' || Date.now() < retryAt || channel?.busy) return null
    // Only internal grouped/recent statements, no dot commands, no multi-statement input.
    if (!/^WITH (prior\(slot,digest\)|updated AS )/.test(sql) || /;|\0|^\s*\./m.test(sql)) return null
    if (channel && (channel.file !== file || channel.database !== database || channel.bin !== bin
      || Date.now() >= channel.until)) stop()
    let c
    try {
      c = channel || connect(bin, file, database)
      c.busy = true
      // Read the version *before* the projection. A concurrent commit can
      // cause an extra scan but can never label older rows with a newer token.
      let token
      if (progress) {
        const version = await query(c, 'PRAGMA data_version', deadline, 128, progress)
        const value = version[0]?.data_version
        if (version.length !== 1 || !Number.isSafeInteger(value)) throw new Error('inventory-version-unavailable')
        token = { identity: c.identity, value }
        if (witness?.identity === c.identity && witness.value === value) {
          usage.count('sameVersion')
          return { unchanged: true, token }
        }
      }
      return { rows: await query(c, sql, deadline, max, progress), token }
    } catch (error) {
      stop(c || channel, error)
      retryAt = Date.now() + 60_000
      if (error.code === 'ETIMEDOUT') throw error
      return null
    } finally {
      if (c) c.busy = false
    }
  }
  // Borrow only an idle, already-open discovery connection. Never share a
  // result or version token: a new SELECT is required on both sides of a Turn.
  function readAttached(bin, file, matches, deadline, max) {
    const c = channel
    if (!c || c.busy || c.bin !== bin || c.file !== file || Date.now() >= c.until
      || process.env?.EYPC_RESOURCE_READER === '0' || process.env?.EYPC_RESOURCE_INDEX === '0'
      || !matches(c.database)) return null
    c.busy = true
    return (async () => {
      try { return await query(c, ATTACHED_SIDES_SQL, deadline, max) }
      catch (error) { stop(c, error); throw error }
      finally { c.busy = false }
    })()
  }
  return { read, readAttached, close: () => stop() }
}

module.exports = { createInventoryReader, ATTACHED_SIDES_SQL }
