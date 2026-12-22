'use strict'

const usage = require('./codex/resource-usage.cjs')
const coalesce = process.env?.EYPC_RESOURCE_SQL !== '0'
const SQLITE_BIN_CANDIDATES = Object.freeze([
  '/usr/bin/sqlite3',
  '/opt/homebrew/bin/sqlite3',
  '/usr/local/bin/sqlite3'
])

function resolveSqliteBin(fs, explicit) {
  if (typeof explicit === 'string' && explicit) return explicit
  if (typeof fs?.existsSync !== 'function') return ''
  return SQLITE_BIN_CANDIDATES.find((candidate) => fs.existsSync(candidate)) || ''
}

function querySqliteCli(dependencies, bin, dbPath, sql, limits) {
  // Only receipt reads opt in with their per-source batch, generation
  // and database identity. All topology/proof reads dispatch independently.
  const batch = limits.batch
  if (coalesce && batch && !limits.observation && typeof dependencies.execFile === 'function' && batch.size < 32) {
    const key = JSON.stringify([limits.version, bin, dbPath, sql, limits.timeout, limits.maxBuffer])
    const existing = batch.get(key)
    if (existing?.driver === dependencies.execFile) {
      usage.count('mergedSql')
      return existing.read.then(rows => rows.map(row => ({ ...row })))
    }
    if (!existing) {
      const read = Promise.resolve().then(() => {
        batch.delete(key)
        return runQuery(dependencies, bin, dbPath, sql, limits)
      })
      batch.set(key, { driver: dependencies.execFile, read })
      return read
    }
  }
  return runQuery(dependencies, bin, dbPath, sql, limits)
}

function runQuery(dependencies, bin, dbPath, sql, limits) {
  const started = Date.now()
  const normalized = String(dbPath).replace(/\\/g, '/')
  const prefix = /^[A-Za-z]:\//.test(normalized) ? 'file:///' : 'file:'
  const args = ['-readonly', '-json', `${prefix}${normalized}?mode=ro`, sql]
  const options = { encoding: 'utf8', timeout: limits.timeout, maxBuffer: limits.maxBuffer }
  const parse = (raw) => {
    const decodeAt = Date.now()
    usage.count('sqlBytes', Buffer.byteLength(raw || ''))
    const rows = JSON.parse(String(raw || '').trim() || '[]')
    if (!Array.isArray(rows)) throw new Error('sqlite-json-invalid')
    usage.count('sqlRows', rows.length)
    usage.count('sqlDecodeMs', Date.now() - decodeAt)
    return rows
  }
  usage.count('sqlStarts')
  usage.count('sqlQueries')
  const result = launch()
  return result.then(rows => {
    usage.elapsed('sql', Date.now() - started)
    return rows
  }, error => {
    usage.elapsed('sql', Date.now() - started)
    usage.count('sqlErrors')
    if (error?.code === 'ETIMEDOUT') usage.count('sqlTimeouts')
    throw error
  })
  function launch() {
    if (typeof dependencies.execFile !== 'function') {
      return Promise.resolve().then(() => parse(dependencies.execFileSync(bin, args, options)))
    }
    return new Promise((resolve, reject) => {
      // Only the large, instrumented index read opts in. execFile's own
      // timeout and an unrelated signal otherwise both look like "killed".
      // Keep one deadline, scoped to this invocation. Never retain SQL, rows,
      // paths, stderr or the error object in the diagnostic observation.
      const observation = limits.observation
      const elapsed = () => Math.max(0, Date.now() - started)
      const controller = observation && limits.timeout > 0 && typeof AbortController === 'function'
        ? new AbortController() : null
      if (controller) {
        delete options.timeout
        options.signal = controller.signal
      }
      let timer
      let settled = false
      const child = dependencies.execFile(bin, args, options, (error, raw) => {
        settled = true
        clearTimeout(timer)
        if (observation) {
          observation.cliMs = elapsed()
          observation.signaled = Boolean(error?.signal)
        }
        if (error) {
          if (controller?.signal.aborted && error.code === 'ABORT_ERR') {
            reject(Object.assign(new Error('sqlite-read-timeout'), { code: 'ETIMEDOUT' }))
          } else reject(error)
          return
        }
        try { resolve(parse(raw)) } catch (parseError) { reject(parseError) }
      })
      if (!observation || settled) return
      Object.assign(observation, { receivedBytes: 0, chunks: 0, deadlineFired: false })
      child?.stdout?.on('data', chunk => {
        observation.firstOutputMs ??= elapsed()
        observation.lastOutputMs = elapsed()
        observation.receivedBytes += Buffer.byteLength(chunk)
        observation.chunks++
      })
      child?.once?.('exit', () => { observation.exitMs = elapsed() })
      if (controller) timer = setTimeout(() => {
        if (settled) return
        observation.timerLagMs = Math.max(0, elapsed() - limits.timeout)
        // A finished process may still have buffered output to drain.
        if (child?.exitCode != null || child?.signalCode != null) return
        observation.deadlineFired = true
        controller.abort()
      }, Math.max(0, limits.timeout - elapsed()))
    })
  }
}

module.exports = { resolveSqliteBin, querySqliteCli }
