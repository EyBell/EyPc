'use strict'

const { resolveSqliteBin, querySqliteCli } = require('../sqlite-readonly.cjs')

/**
 * Validates the Codex desktop app's global-state registry and projects it into
 * the shape EyPc reads.
 *
 * This is a strict parser, not a lenient reader. The file belongs to another
 * application and EyPc both reads and rewrites it, so a shape this module does
 * not fully understand must be refused rather than partially accepted — a
 * partial read would be written back as a complete one, silently dropping
 * whatever it failed to model. Every malformed case therefore throws
 * `protocol-error`; there is no "best effort" path.
 *
 * The refusals are the substance: wrong container types, an id disagreeing with
 * its storage key, an empty or oversized root list, a root that does not
 * normalize, two projects resolving to the same key, a thread id that is not
 * one, and count caps on projects and assignments. Standing alone, each can be
 * exercised with a hostile document directly, which under the entry required
 * the whole preload sandbox.
 *
 * The JSON parser also validates the read-only projection of current Desktop
 * settings. The legacy file transaction uses the parser directly.
 */

const CODEX_NATIVE_REGISTRY_REVISION = 'codex-native-registry-v1'
/** Caps on how much of another app's document we are willing to model. */
const CODEX_NATIVE_MAX_PROJECTS = 10_000
const CODEX_NATIVE_MAX_ASSIGNMENTS = 100_000
const CODEX_NATIVE_MAX_ROOTS_PER_PROJECT = 32
const CODEX_NATIVE_MAX_PROJECT_NAME = 160
const CODEX_NATIVE_DIAGNOSTIC_FIELDS = new Set([
  'local-projects',
  'thread-project-assignments',
  'project-order',
  'pinned-project-ids',
  'selected-project',
  'pinned-thread-ids',
  'projectless-thread-ids'
])
const PROJECT_SETTINGS_MAX_BYTES = 4 * 1024 * 1024
const PROJECT_SETTINGS_SQL = `SELECT key,
  CASE WHEN SUM(length(CAST(value AS BLOB))) OVER () <= ${PROJECT_SETTINGS_MAX_BYTES} THEN value END AS value
  FROM settings WHERE scope = 'global' AND key IN (${[...CODEX_NATIVE_DIAGNOSTIC_FIELDS].map(key => `'${key}'`).join(',')})`

function createCodexNativeRegistry(dependencies = {}) {
  const crypto = dependencies.crypto || require('node:crypto')
  const codexError = dependencies.codexError
  const codexRecord = dependencies.codexRecord
  const codexNativeString = dependencies.codexNativeString
  const validCodexThreadId = dependencies.validCodexThreadId
  const codexNormalizeNativeRoot = dependencies.codexNormalizeNativeRoot
  const fs = dependencies.fs
  let projectState
  let projectRead
  for (const [name, value] of Object.entries({ codexError, codexRecord, codexNativeString, validCodexThreadId, codexNormalizeNativeRoot })) {
    if (typeof value !== 'function') throw new TypeError(`codex native registry requires ${name}`)
  }

  const invalid = (field = '', message = 'Codex native project state is invalid') => Object.assign(codexError('protocol-error', message), {
    codexDiagnostic: {
      stage: 'local-state',
      ...(CODEX_NATIVE_DIAGNOSTIC_FIELDS.has(field) ? { field } : {}),
      category: 'invalid-data'
    }
  })

  function codexNativeStringList(value, maximum = CODEX_NATIVE_MAX_ASSIGNMENTS, field = '') {
    if (!Array.isArray(value) || value.length > maximum) throw invalid(field)
    const result = []
    for (const item of value) {
      const normalized = codexNativeString(item)
      if (!normalized) throw invalid(field)
      if (!result.includes(normalized)) result.push(normalized)
    }
    return result
  }

  /**
   * A project's identity is its root set, not its id: the desktop app may
   * reissue ids, but two projects over the same roots are the same project and
   * must not both exist.
   */
  function codexProjectKey(roots) {
    return crypto.createHash('sha256').update(`codex-project\0${[...roots].sort().join('\0')}`).digest('hex').slice(0, 32)
  }

  /** Key-sorted deep copy so the fingerprint tracks content, not key order. */
  function codexStableNativeProjection(value) {
    if (Array.isArray(value)) return value.map(codexStableNativeProjection)
    if (!value || typeof value !== 'object') return value
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, codexStableNativeProjection(value[key])]))
  }

  function parseCodexNativeRegistryText(text, { includeThreadPins = true } = {}) {
    let parsed
    try { parsed = JSON.parse(text) } catch { throw invalid() }
    const source = codexRecord(parsed)
    const localProjectsSource = source['local-projects']
    const assignmentsSource = source['thread-project-assignments']
    if (!localProjectsSource || typeof localProjectsSource !== 'object' || Array.isArray(localProjectsSource)) throw invalid('local-projects')
    if (!assignmentsSource || typeof assignmentsSource !== 'object' || Array.isArray(assignmentsSource)) throw invalid('thread-project-assignments')
    const projectOrder = codexNativeStringList(source['project-order'], CODEX_NATIVE_MAX_ASSIGNMENTS, 'project-order')
    const pinnedProjectIds = codexNativeStringList(
      Object.prototype.hasOwnProperty.call(source, 'pinned-project-ids') ? source['pinned-project-ids'] : [],
      CODEX_NATIVE_MAX_ASSIGNMENTS,
      'pinned-project-ids'
    )
    const selectedProjectSource = source['selected-project']
    const selectedProjectRecord = codexRecord(selectedProjectSource)
    const selectedProjectId = typeof selectedProjectSource === 'string'
      ? codexNativeString(selectedProjectSource)
      : selectedProjectSource && typeof selectedProjectSource === 'object' && selectedProjectRecord.type === 'local'
        ? codexNativeString(selectedProjectRecord.projectId)
        : ''
    // Present but unreadable is an error; absent is simply "nothing selected".
    if (selectedProjectSource !== undefined && selectedProjectSource !== null && !selectedProjectId) throw invalid('selected-project', 'Codex selected project state is invalid')
    const pinnedThreadIds = includeThreadPins ? codexNativeStringList(
      Object.prototype.hasOwnProperty.call(source, 'pinned-thread-ids') ? source['pinned-thread-ids'] : [],
      CODEX_NATIVE_MAX_ASSIGNMENTS,
      'pinned-thread-ids'
    ).filter(validCodexThreadId) : []
    const projectlessThreadIds = codexNativeStringList(source['projectless-thread-ids'], CODEX_NATIVE_MAX_ASSIGNMENTS, 'projectless-thread-ids').filter(validCodexThreadId)
    const projects = []
    const projectById = new Map()
    const projectKeySet = new Set()
    const localProjectEntries = Object.entries(localProjectsSource)
    if (localProjectEntries.length > CODEX_NATIVE_MAX_PROJECTS) throw invalid('local-projects')
    for (let insertionOrder = 0; insertionOrder < localProjectEntries.length; insertionOrder += 1) {
      const [storageId, rawValue] = localProjectEntries[insertionOrder]
      const project = codexRecord(rawValue)
      const id = codexNativeString(project.id)
      const name = codexNativeString(project.name, CODEX_NATIVE_MAX_PROJECT_NAME)
      if (!id || id !== storageId || !name || !Array.isArray(project.rootPaths) || project.rootPaths.length < 1 || project.rootPaths.length > CODEX_NATIVE_MAX_ROOTS_PER_PROJECT) throw invalid('local-projects')
      const roots = [...new Set(project.rootPaths.map(codexNormalizeNativeRoot))]
      if (roots.some((root) => !root) || roots.length < 1) throw invalid('local-projects')
      const key = codexProjectKey(roots)
      if (projectKeySet.has(key)) throw invalid('local-projects', 'Codex native project roots are ambiguous')
      projectKeySet.add(key)
      const normalized = { id, key, name, roots, insertionOrder }
      projects.push(normalized)
      projectById.set(id, normalized)
    }
    const assignments = new Map()
    const assignmentEntries = Object.entries(assignmentsSource)
    if (assignmentEntries.length > CODEX_NATIVE_MAX_ASSIGNMENTS) throw invalid('thread-project-assignments')
    for (const [threadId, rawValue] of assignmentEntries) {
      if (!validCodexThreadId(threadId)) throw invalid('thread-project-assignments')
      const assignment = codexRecord(rawValue)
      const projectId = codexNativeString(assignment.projectId)
      if (!projectId) throw invalid('thread-project-assignments')
      assignments.set(threadId, projectId)
    }
    const nativeProjection = {
      projects: projects.map((project) => ({ id: project.id, name: project.name, roots: [...project.roots].sort() })),
      projectOrder,
      pinnedProjectIds,
      selectedProjectId,
      assignments: [...assignments.entries()].sort(([left], [right]) => left.localeCompare(right)),
      projectlessThreadIds: [...projectlessThreadIds].sort()
    }
    const fingerprint = crypto.createHash('sha256').update(JSON.stringify(codexStableNativeProjection(nativeProjection))).digest('hex')
    const orderById = new Map(projectOrder.map((id, index) => [id, index]))
    const pinnedOrderById = new Map(pinnedProjectIds.map((id, index) => [id, index]))
    for (const project of projects) {
      project.nativePinnedOrder = pinnedOrderById.get(project.id)
      // A project absent from the order list sorts after every listed one, in
      // the order the document itself stored it.
      project.nativeOrder = orderById.has(project.id) ? orderById.get(project.id) : projectOrder.length + project.insertionOrder
    }
    return {
      projects,
      projectById,
      assignments,
      projectlessThreadIds: new Set(projectlessThreadIds),
      pinnedThreadOrder: new Map(pinnedThreadIds.map((id, index) => [id, index])),
      selectedProjectId,
      fingerprint
    }
  }

  function projectDatabase(primary) {
    if (!fs || typeof primary !== 'string' || !primary.endsWith('.json')) return null
    const file = `${primary.slice(0, -5)}.sqlite`
    const stat = (name) => {
      try { return fs.statSync(name) } catch (error) {
        if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return null
        throw invalid('', 'Codex native project database is unavailable')
      }
    }
    const main = stat(file)
    if (!main?.isFile?.()) return null
    const wal = stat(`${file}-wal`)
    const identity = `${file}:${main.dev}:${main.ino}:${main.birthtimeMs}`
    const signature = `${identity}:${main.size}:${main.mtimeMs}:${wal?.ino}:${wal?.size}:${wal?.mtimeMs}`
    return { file, identity, signature }
  }

  async function readSqliteProjectState(database) {
    let rows
    try {
      const bin = resolveSqliteBin(fs, dependencies.sqliteBin)
      if (bin && typeof dependencies.execFile === 'function') {
        rows = await querySqliteCli(dependencies, bin, database.file, PROJECT_SETTINGS_SQL, {
          timeout: 1500, maxBuffer: PROJECT_SETTINGS_MAX_BYTES * 2
        })
      } else {
        const Database = dependencies.DatabaseSync || require('node:sqlite').DatabaseSync
        const connection = new Database(database.file, { readOnly: true })
        try { rows = connection.prepare(PROJECT_SETTINGS_SQL).all() } finally { connection.close() }
      }
    } catch (error) {
      if (/no such table: settings\b/i.test(String(error.message))) return null
      throw invalid('', 'Codex native project database is unavailable')
    }
    if (!rows.some(row => row.key === 'local-projects')) return null
    const value = Object.create(null)
    for (const row of rows) {
      if (!CODEX_NATIVE_DIAGNOSTIC_FIELDS.has(row.key) || typeof row.value !== 'string' || Object.hasOwn(value, row.key)) {
        throw invalid()
      }
      try { value[row.key] = JSON.parse(row.value) } catch { throw invalid(row.key) }
    }
    const text = JSON.stringify(value)
    parseCodexNativeRegistryText(text, { includeThreadPins: false })
    return text
  }

  async function refreshSqliteProjectState(primary) {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const database = projectDatabase(primary)
      if (!database) {
        projectState = undefined
        return null
      }
      if (projectState?.signature === database.signature) return projectState.text
      if (projectRead?.signature !== database.signature) {
        const operation = readSqliteProjectState(database)
        projectRead = { signature: database.signature, operation }
      }
      const request = projectRead
      let text
      try { text = await request.operation } finally {
        if (projectRead === request) projectRead = undefined
      }
      if (projectDatabase(primary)?.signature !== database.signature) continue
      projectState = { ...database, text }
      return text
    }
    throw invalid('', 'Codex native project database changed during the read')
  }

  function cachedSqliteProjectState(primary) {
    return projectState && projectDatabase(primary)?.identity === projectState.identity ? projectState.text : null
  }

  return {
    revision: CODEX_NATIVE_REGISTRY_REVISION,
    codexNativeStringList,
    codexProjectKey,
    codexStableNativeProjection,
    parseCodexNativeRegistryText,
    refreshSqliteProjectState,
    cachedSqliteProjectState
  }
}

module.exports = {
  CODEX_NATIVE_REGISTRY_REVISION,
  CODEX_NATIVE_MAX_PROJECTS,
  CODEX_NATIVE_MAX_ASSIGNMENTS,
  CODEX_NATIVE_MAX_ROOTS_PER_PROJECT,
  CODEX_NATIVE_MAX_PROJECT_NAME,
  createCodexNativeRegistry
}
