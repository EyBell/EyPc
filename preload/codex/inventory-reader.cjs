'use strict'

const { setTimeout, clearTimeout } = require('node:timers')
const usage = require('./resource-usage.cjs')
const END = '\n__eypc_index_end__\n'
const MAX_AGE = 30_000
const IDLE = 2_000

const NATIVE_THREAD_ID = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i

function completionSql(ids) {
  return `SELECT t.id, r.last_published_turn AS turnId, r.first_unread_turn IS NOT NULL AS unread
      FROM threads AS t JOIN thread_read_receipts AS r ON r.thread_id = t.id
      WHERE t.id IN (${ids.map(id => `'${id}'`).join(',')}) AND t.archived = 0 AND t.thread_source = 'user'
        AND t.attached_thread_parent_id IS NULL
        AND NOT EXISTS (SELECT 1 FROM thread_spawn_edges AS edge WHERE edge.child_thread_id = t.id)`
}

const ATTACHED_SIDES_SQL = `SELECT threads.id, attached_thread_parent_id AS parent, archived,
  receipt.last_published_turn AS turnId, receipt.first_unread_turn IS NOT NULL AS unread
  FROM threads LEFT JOIN thread_read_receipts AS receipt ON receipt.thread_id = threads.id
  WHERE threads.thread_source = 'user' AND attached_thread_parent_id IS NOT NULL ORDER BY threads.id`

// Keep the two inventory pipes available for independent probes. An earlier
// receipt must never displace a probe and discard its next version witness.
// One demand-opened receipt pipe has the same idle and age bounds.
// Non-index SELECTs never produce a version token. Only the owning pipe
// may use a witness, even if another pipe has the same data_version.
function createInventoryReader(spawn, fs) {
  const primary = createChannel(spawn, fs)
  const secondary = createChannel(spawn, fs)
  const receipts = createChannel(spawn, fs)
  return {
    read(options) {
      if (options.receiptIds) return receipts.read(options)
      const reader = !secondary.busy && (primary.busy || secondary.owns(options.witness)
        || (!options.progress && !primary.matches(options) && secondary.matches(options))) ? secondary : primary
      const alternate = options.alternate
      return reader.read(alternate && reader.owns(alternate) ? { ...options, witness: alternate } : options)
    },
    readAttached(...args) {
      return primary.readAttached(...args) || secondary.readAttached(...args)
    },
    close() { primary.close(); secondary.close(); receipts.close() }
  }
}

// Only fixed discovery SELECTs and the version probe are submitted.
// One request at a time, no wait queue, no transaction across requests. Full
// roster witnesses and spawn proofs keep independent CLI processes.
function createChannel(spawn, fs) {
  // A WAL stat only chooses the cheaper statement. Never accept rows on a
  // file timestamp: an unchanged or missing hint still requires a fresh probe.
  function walHint(file) {
    try {
      const stat = fs.statSync(file + '-wal', { bigint: true })
      if (typeof stat.mtimeNs === 'bigint') return [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(':')
    } catch {}
    return null
  }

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
      if (job.bytes > job.max + END.length) {
        return stop(c, Object.assign(new Error('inventory-reader-output-limit'), { code: 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' }))
      }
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

  function read(options) {
    const { bin, file, database, sql, groupedSql, progress, receiptIds } = options
    if (typeof spawn !== 'function' || process.platform !== 'darwin' || bin !== '/usr/bin/sqlite3'
      || !file.startsWith('/') || !database || process.env?.EYPC_RESOURCE_READER === '0'
      || process.env?.EYPC_RESOURCE_INDEX === '0' || Date.now() < retryAt || channel?.busy) return null
    // Receipt callers supply only bounded, validated UUIDs. Never pass a
    // caller-provided statement through the receipt path.
    if (receiptIds) {
      if (!Array.isArray(receiptIds) || !receiptIds.length || receiptIds.length > 16
        || !receiptIds.every(id => typeof id === 'string' && NATIVE_THREAD_ID.test(id))) return null
      return execute({ bin, file, database, sql: completionSql(receiptIds),
        deadline: options.deadline, max: 64 * 1024, receipts: true })
    }
    if (progress ? typeof groupedSql !== 'function'
      : !/^WITH updated AS /.test(sql) || /;|\0|^\s*\./m.test(sql)) return null
    return execute(options)
  }

  async function execute({ bin, file, database, sql, groupedSql, deadline, max, progress, witness, receipts }) {
    function projection() {
      const text = groupedSql()
      if (!/^WITH prior\(slot,digest\)/.test(text) || /;|\0|^\s*\./m.test(text)) throw new Error('inventory-query-invalid')
      return text
    }
    if (channel && (channel.file !== file || channel.database !== database || channel.bin !== bin
      || Date.now() >= channel.until)) stop()
    let c
    try {
      c = channel || connect(bin, file, database)
      c.busy = true
      if (!progress) return { rows: await query(c, sql, deadline, max, progress) }
      // Compare only on the owning connection. The cheap probe also catches
      // commits hidden by unchanged filesystem metadata.
      const previous = witness?.identity === c.identity && Number.isSafeInteger(witness.value)
        ? witness.value : null
      const hint = walHint(file)
      if (previous !== null && (!hint || hint === witness.hint)) {
        progress.indexInputBytes = Buffer.byteLength('PRAGMA data_version')
        const version = await query(c, 'PRAGMA data_version', deadline, 128, progress)
        const value = version[0]?.data_version
        if (version.length !== 1 || !Number.isSafeInteger(value)) throw new Error('inventory-version-unavailable')
        const token = { identity: c.identity, value, hint }
        if (previous === value) {
          usage.count('sameVersion')
          return { unchanged: true, token }
        }
        return { rows: await query(c, projection(), deadline, max, progress), token }
      }
      // Pin one read snapshot for the version and grouped rows. LIMIT 0
      // skips the projection for a WAL write that didn't change the version.
      // The LEFT JOIN still returns the stamp even for an empty inventory.
      const statement = `WITH stamp(v) AS MATERIALIZED (SELECT data_version FROM pragma_data_version())
        SELECT stamp.v, parts.* FROM stamp LEFT JOIN (
          SELECT * FROM (${projection()})
          LIMIT CASE WHEN (SELECT v FROM stamp) = ${previous ?? 'NULL'} THEN 0 ELSE -1 END
        ) AS parts ON 1 ORDER BY parts.slot`
      progress.indexInputBytes = Buffer.byteLength(statement)
      const rows = await query(c, statement, deadline, max, progress)
      const value = rows[0]?.v
      if (!Number.isSafeInteger(value) || !rows.every(row => row.v === value)) {
        throw new Error('inventory-version-unavailable')
      }
      const token = { identity: c.identity, value, hint }
      if (previous === value) {
        if (rows.length !== 1 || !['slot', 'n', 'total', 'body', 'digest'].every(key => rows[0][key] === null)) {
          throw new Error('inventory-version-invalid')
        }
        usage.count('sameVersion')
        return { unchanged: true, token }
      }
      return { rows, token }
    } catch (error) {
      // stop() backs off a live failed pipe. A rejection from an explicitly
      // closed pipe belongs to the old generation, not its replacement.
      stop(c || channel, error)
      if (!c) retryAt = Date.now() + 60_000
      if (error.code === 'ETIMEDOUT' || (receipts && error.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER')) throw error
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
  return {
    read, readAttached, close: () => stop(),
    get busy() { return channel?.busy },
    matches({ bin, file, database }) {
      return channel && channel.bin === bin && channel.file === file && channel.database === database
        && Date.now() < channel.until
    },
    owns(witness) { return channel && channel.identity === witness?.identity }
  }
}

module.exports = { createInventoryReader, ATTACHED_SIDES_SQL, completionSql, NATIVE_THREAD_ID }
