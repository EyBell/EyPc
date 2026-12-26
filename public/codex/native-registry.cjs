'use strict'

const path = require('node:path')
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
  const getPrimaryPath = dependencies.getPrimaryPath
  const captureFailure = dependencies.captureFailure
  let projectState
  let projectRead
  let fileProjection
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
    const result = new Set()
    for (const item of value) {
      const normalized = codexNativeString(item)
      if (!normalized) throw invalid(field)
      result.add(normalized)
    }
    return [...result]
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
      // The first root determines the default cwd. Reordering auxiliary roots
      // changes neither the project key nor the binding used by a scan.
      projects: projects.map(({ id, name, roots }) => ({ id, name, roots: [roots[0], ...roots.slice(1).sort()] })),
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
    const signature = `${identity}:${main.size}:${main.mtimeMs}:${main.ctimeMs}:${wal?.ino}:${wal?.size}:${wal?.mtimeMs}:${wal?.ctimeMs}`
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
    // An unrelated write still requires a fresh SELECT. Only skip JSON
    // decoding, validation and sorting if *all* selected fields match the
    // last validated result for this database. Frame exact JS code units.
    const proof = crypto.createHash('sha256')
    const value = Object.create(null)
    for (const row of rows) {
      if (!CODEX_NATIVE_DIAGNOSTIC_FIELDS.has(row.key) || typeof row.value !== 'string' || Object.hasOwn(value, row.key)) {
        throw invalid()
      }
      value[row.key] = row.value
      proof.update(row.key + ':' + row.value.length + ':').update(row.value, 'utf16le')
    }
    const digest = proof.digest('hex')
    if (projectState?.identity === database.identity && projectState.registry && projectState.digest === digest) {
      return { text: projectState.text, registry: projectState.registry, digest }
    }
    for (const key of Object.keys(value)) {
      try { value[key] = JSON.parse(value[key]) } catch { throw invalid(key) }
    }
    const text = JSON.stringify(value)
    return { text, digest, registry: parseCodexNativeRegistryText(text, { includeThreadPins: false }) }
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
      let snapshot
      try { snapshot = await request.operation } finally {
        if (projectRead === request) projectRead = undefined
      }
      if (projectDatabase(primary)?.signature !== database.signature) continue
      projectState = { ...database, text: snapshot?.text ?? null, registry: snapshot?.registry, digest: snapshot?.digest }
      return projectState.text
    }
    throw invalid('', 'Codex native project database changed during the read')
  }

  function cachedSqliteProjectState(primary) {
    return projectState && projectDatabase(primary)?.identity === projectState.identity ? projectState.text : null
  }

  function registryFromSnapshot(text, includeThreadPins) {
    // Validation already built this exact projection. Preserve the original
    // per-read ownership of collections, projects and their root arrays.
    const cached = projectState?.text === text && projectState?.registry
    if (!cached || includeThreadPins) return parseCodexNativeRegistryText(text, { includeThreadPins })
    return cloneRegistry(cached)
  }

  function cloneRegistry(cached) {
    const projects = cached.projects.map(project => ({ ...project, roots: [...project.roots] }))
    return {
      ...cached,
      projects,
      projectById: new Map(projects.map(project => [project.id, project])),
      assignments: new Map(cached.assignments),
      projectlessThreadIds: new Set(cached.projectlessThreadIds),
      pinnedThreadOrder: new Map(cached.pinnedThreadOrder)
    }
  }

  function readCodexNativeRegistry(options = { includeThreadPins: false }) {
    const primary = getPrimaryPath()
    const includeThreadPins = options.includeThreadPins === true
    if (options.refresh) {
      return refreshSqliteProjectState(primary).then(text => {
        if (primary !== getPrimaryPath()) {
          throw codexError('inventory-superseded', 'Codex native project state changed during the read')
        }
        return text ? registryFromSnapshot(text, includeThreadPins)
          : readCodexNativeRegistry({ includeThreadPins })
      })
    }
    const sqliteProjectState = cachedSqliteProjectState(primary)
    if (sqliteProjectState) return registryFromSnapshot(sqliteProjectState, includeThreadPins)
    let lastError = null
    for (const candidate of [primary, `${primary}.bak`]) {
      try {
        const stat = fs.statSync(candidate)
        if (!stat || typeof stat.size !== 'number' || stat.size <= 0 || stat.size > PROJECT_SETTINGS_MAX_BYTES) {
          throw codexError('protocol-error', 'Codex native project state is invalid')
        }
        // Always re-read the primary (including after a backup hit). Keep
        // only one projection, never the raw global settings or pin lists.
        const text = fs.readFileSync(candidate, 'utf8')
        if (options.includeThreadPins !== false) return parseCodexNativeRegistryText(text, options)
        const digest = crypto.createHash('sha256').update(text, 'utf16le').digest('hex')
        if (fileProjection?.candidate !== candidate || fileProjection.digest !== digest) {
          fileProjection = { candidate, digest, registry: parseCodexNativeRegistryText(text, options) }
        }
        return cloneRegistry(fileProjection.registry)
      } catch (error) {
        lastError = captureFailure?.(error, {
          stage: 'local-state', source: candidate === primary ? 'primary' : 'backup',
          category: error?.code === 'protocol-error' ? 'invalid-data' : 'read-failed'
        }) || error
      }
    }
    if (lastError && codexRecord(lastError).code === 'protocol-error') throw lastError
    throw captureFailure?.(codexError('protocol-error', 'Codex native project state is unavailable'),
      lastError?.codexDiagnostic || { stage: 'local-state', source: 'backup', category: 'read-failed' })
      || lastError
  }

  function codexWriteSyncedTemp(target, data, mode) {
    const temporary = path.join(path.dirname(target), `.${path.basename(target)}.tmp-${Date.now()}-${crypto.randomUUID()}`)
    const descriptor = fs.openSync(temporary, 'wx', mode)
    try {
      fs.writeFileSync(descriptor, data)
      fs.fsyncSync(descriptor)
    } finally {
      fs.closeSync(descriptor)
    }
    return temporary
  }

  function codexSyncDirectory(directory) {
    let descriptor = null
    try {
      descriptor = fs.openSync(directory, 'r')
      fs.fsyncSync(descriptor)
    } finally {
      if (descriptor !== null) fs.closeSync(descriptor)
    }
  }

  function codexRestoreAtomicFile(target, previous, mode) {
    if (previous === null) {
      if (fs.existsSync(target)) fs.unlinkSync(target)
      return
    }
    const temporary = codexWriteSyncedTemp(target, previous, mode)
    fs.renameSync(temporary, target)
  }

  function codexRemoveTemporaryFile(target) {
    try {
      if (target && fs.existsSync(target)) fs.unlinkSync(target)
    } catch {}
  }

  async function removeLegacyProject(primaryState, project, { isDesktopRunning, closeServer }) {
    const { paths, stat, buffer: previousPrimary, value } = primaryState
    const failed = (status, message) => ({ status, message })
    const source = codexRecord(value)
    const localProjects = source['local-projects']
    const selectedProject = source['selected-project']
    const selectedProjectRecord = codexRecord(selectedProject)
    const selectedProjectSupported = selectedProject === undefined || selectedProject === null || typeof selectedProject === 'string'
      || (selectedProjectRecord.type === 'local' && typeof selectedProjectRecord.projectId === 'string')
    if (!localProjects || typeof localProjects !== 'object' || Array.isArray(localProjects)
      || !Object.prototype.hasOwnProperty.call(localProjects, project.id)
      || !Array.isArray(source['project-order'])
      || !Array.isArray(source['pinned-project-ids'])
      || !selectedProjectSupported) {
      return failed('unsupported-schema', 'Codex 项目状态结构不受支持，未执行移除')
    }

    const backupExists = fs.existsSync(paths.backup)
    let previousBackup = null
    let backupMode = stat.mode
    try {
      if (backupExists) {
        const backupStat = fs.statSync(paths.backup)
        if (!backupStat || backupStat.size > PROJECT_SETTINGS_MAX_BYTES) throw new Error('backup too large')
        previousBackup = fs.readFileSync(paths.backup)
        backupMode = backupStat.mode
      }
    } catch {
      return failed('write-failed', '无法建立 Codex 状态回滚点，未执行移除')
    }

    delete localProjects[project.id]
    source['project-order'] = source['project-order'].filter((id) => id !== project.id)
    source['pinned-project-ids'] = source['pinned-project-ids'].filter((id) => id !== project.id)
    if (selectedProject === project.id || selectedProjectRecord.projectId === project.id) source['selected-project'] = null
    const serialized = Buffer.from(JSON.stringify(source), 'utf8')
    if (!serialized.length || serialized.length > PROJECT_SETTINGS_MAX_BYTES) {
      return failed('unsupported-schema', 'Codex 项目状态无法安全序列化，未执行移除')
    }

    let primaryTemporary = ''
    let backupTemporary = ''
    let commitStarted = false
    try {
      if (!fs.readFileSync(paths.primary).equals(previousPrimary)) return failed('stale-source', 'Codex 项目状态在操作期间发生变化，未执行移除')
      primaryTemporary = codexWriteSyncedTemp(paths.primary, serialized, stat.mode)
      backupTemporary = codexWriteSyncedTemp(paths.backup, serialized, backupMode)
      if (await isDesktopRunning()) {
        codexRemoveTemporaryFile(primaryTemporary)
        codexRemoveTemporaryFile(backupTemporary)
        return failed('codex-running', 'Codex 已在操作期间启动；未修改项目，请退出后重试')
      }
      closeServer()
      commitStarted = true
      fs.renameSync(backupTemporary, paths.backup)
      backupTemporary = ''
      fs.renameSync(primaryTemporary, paths.primary)
      primaryTemporary = ''
      codexSyncDirectory(paths.codexHome)

      const verifiedPrimaryText = fs.readFileSync(paths.primary, 'utf8')
      const verifiedBackupText = fs.readFileSync(paths.backup, 'utf8')
      const verifiedPrimary = parseCodexNativeRegistryText(verifiedPrimaryText)
      const verifiedBackup = parseCodexNativeRegistryText(verifiedBackupText)
      if (verifiedPrimary.projectById.has(project.id)
        || verifiedBackup.projectById.has(project.id)
        || verifiedPrimaryText !== serialized.toString('utf8')
        || verifiedBackupText !== serialized.toString('utf8')) {
        throw new Error('Codex project removal verification failed')
      }
    } catch {
      codexRemoveTemporaryFile(primaryTemporary)
      codexRemoveTemporaryFile(backupTemporary)
      if (commitStarted) {
        try {
          codexRestoreAtomicFile(paths.primary, previousPrimary, stat.mode)
          codexRestoreAtomicFile(paths.backup, previousBackup, backupMode)
          codexSyncDirectory(paths.codexHome)
        } catch {
          return failed('write-failed', 'Codex 项目状态写入失败，且自动回滚未能完整确认；请勿启动 Codex，先检查全局状态文件')
        }
      }
      return failed('write-failed', 'Codex 项目状态写入或核验失败，已恢复原状态')
    }

    return { status: 'verified', message: 'Codex 项目已移出侧栏；项目目录和既有会话均未删除' }
  }

  return {
    revision: CODEX_NATIVE_REGISTRY_REVISION,
    codexNativeStringList,
    codexProjectKey,
    codexStableNativeProjection,
    parseCodexNativeRegistryText,
    readCodexNativeRegistry,
    refreshSqliteProjectState,
    removeLegacyProject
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
