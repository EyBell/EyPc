'use strict'

/**
 * Jump to an Orca agent terminal. Reports `dispatched` when switch.navigated
 * is true. Never confirms a native read.
 */

const OPEN_TIMEOUT_MS = 8_000
const FOREGROUND_TIMEOUT_MS = 2_000
const HANDLE = /^term_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const PANE_KEY = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const WINDOW_INSTANCE = /^(darwin|win32):[1-9][0-9]*:[1-9][0-9]*$/

function textOf(value) {
  return typeof value === 'string' ? value.trim() : ''
}

function outcome(kind, message, confirmsRead) {
  return {
    outcome: kind,
    confirmsRead: confirmsRead === true,
    message: message || ''
  }
}

function normalizePaneKey(value) {
  const key = textOf(value).toLowerCase()
  return PANE_KEY.test(key) ? key : ''
}

function normalizeHandle(value) {
  const handle = textOf(value)
  return HANDLE.test(handle) ? handle : ''
}

const ORCA_BUNDLE_ID = 'com.stablyai.orca'
const ORCA_APP_NAME = 'Orca'

// A tab selected in Orca can belong to a window behind another Orca window.
// Only accept an exact pane identifier on the OS focus chain. Do not search
// other controls or read names, terminal values, titles or clipboard text.
const MACOS_PANE_FOCUS = String.raw`
ObjC.import('AppKit')
ObjC.import('ApplicationServices')
ObjC.bindFunction('AXUIElementCreateApplication', ['id', ['int']])
ObjC.bindFunction('AXUIElementCopyAttributeValue', ['int', ['id', 'id', 'id *']])
ObjC.bindFunction('_AXUIElementGetWindow', ['int', ['id', 'uint32_t *']])
function attr(el, key) {
  const result = Ref()
  return el && Number($.AXUIElementCopyAttributeValue(el, $(key), result)) === 0 ? result[0] : null
}
function numberOf(el) {
  const result = Ref()
  return el && Number($._AXUIElementGetWindow(el, result)) === 0 ? Number(result[0]) : 0
}
function run(args) {
  const pid = Number(args[0])
  const pane = args[1]
  const foreground = () => $.NSWorkspace.sharedWorkspace.frontmostApplication.processIdentifier === pid
  if (!foreground()) return 'background'
  const app = $.AXUIElementCreateApplication(pid)
  const window = attr(app, 'AXFocusedWindow')
  const number = numberOf(window)
  if (!number || !window || ObjC.unwrap(attr(window, 'AXMinimized')) !== false) return ''
  let node = attr(app, 'AXFocusedUIElement')
  for (let depth = 0; node && depth < 24; depth++) {
    if (numberOf(node) !== number) return ''
    const role = String(ObjC.unwrap(attr(node, 'AXRole')) || '')
    if (role === 'AXWindow' || role === 'AXWebArea') break
    if (['AXGroup', 'AXTextArea', 'AXScrollArea'].includes(role)
      && ['AXIdentifier', 'AXDOMIdentifier'].some(name => {
        const key = attr(node, name)
        return key && String(ObjC.unwrap(key)).toLowerCase() === pane
      }) && foreground() && numberOf(attr(app, 'AXFocusedWindow')) === number) return String(number)
    node = attr(node, 'AXParent')
  }
  return ''
}
`

async function readForegroundPane(dependencies, request) {
  const { cli, platform, execFile } = dependencies
  if (platform !== 'darwin' || typeof execFile !== 'function' || !cli?.json) return null
  const read = args => cli.json(args, { timeoutMs: 950 })
  const [status, ps, list] = await Promise.all([read(['status']), read(['worktree', 'ps']),
    read(['terminal', 'list', '--include-visual-layouts'])])
  const appPid = status.result?.app?.pid
  if (!status.ok || !ps.ok || !list.ok || status.result?.app?.running !== true
    || !Number.isSafeInteger(appPid) || appPid <= 0 || list.result?.truncated || ps.result?.truncated) return null
  const { paneKey, handle, incarnationId } = request
  const terminals = list.result.terminals.filter(row => row.handle === handle
    || normalizePaneKey(row.tabId + ':' + row.leafId) === paneKey)
  if (terminals.length !== 1) return null
  const row = terminals[0]
  if (row.handle !== handle || normalizePaneKey(row.tabId + ':' + row.leafId) !== paneKey
    || String(row.incarnationId || '') !== incarnationId || row.connected !== true || row.orphaned === true) {
    return { rejected: 'target-changed' }
  }
  const active = ps.result.worktrees.filter(tree => tree.isActive === true)
  if (active.length !== 1 || !row.worktreeId) return null
  if (active[0].worktreeId !== row.worktreeId) return { rejected: 'target-changed' }
  const agents = active[0].agents?.filter(agent => normalizePaneKey(agent.paneKey) === paneKey)
  if (agents?.length !== 1 || !request.stateStartedAt || !agents[0].stateStartedAt) return null
  if (agents[0].state !== 'done' || agents[0].interrupted || agents[0].unread === false
    || Number(agents[0].stateStartedAt) !== request.stateStartedAt) return { rejected: 'target-changed' }
  const layouts = list.result.visualLayouts.filter(layout => layout.worktreeId === row.worktreeId)
  const group = layouts.length === 1 && layouts[0].root
  if (group?.type !== 'group' || !group.activeTabId || !Array.isArray(group.tabs)) return null
  const tabs = group.tabs.filter(tab => tab.tabId === group.activeTabId)
  if (tabs.length !== 1 || !tabs[0].activeLeafId) return null
  if (group.activeTabId !== row.tabId || tabs[0].activeLeafId !== row.leafId) return { rejected: 'target-changed' }
  const paneObservedAt = Date.now()
  if (paneObservedAt - request.startedAt >= FOREGROUND_TIMEOUT_MS) return null
  const focus = await new Promise(resolve => execFile('/usr/bin/osascript',
    ['-l', 'JavaScript', '-e', MACOS_PANE_FOCUS, String(appPid), paneKey],
    { timeout: 800, maxBuffer: 512, encoding: 'utf8' }, (error, stdout) => resolve(error ? '' : textOf(stdout))))
  if (focus === 'background') return { rejected: 'background' }
  if (!/^[1-9][0-9]{0,9}$/.test(focus)) return null
  // The focus chain and the system's focused window number matched in one probe.
  const windowId = 'darwin:' + appPid + ':' + focus
  return { ...request, paneObservedAt, windowObservedAt: Date.now(), activePaneKey: paneKey,
    activeHandle: row.handle, activeIncarnationId: incarnationId, appPid,
    targetWindowId: windowId, foregroundWindowId: windowId, paneVisible: true }
}

function isOrcaWindow(row) {
  if (!row || typeof row !== 'object' || row.relationship === 'child') return false
  const appId = String(row.appId || '').trim().toLowerCase()
  const appName = String(row.appName || '').trim().toLowerCase()
  return appId.startsWith(ORCA_BUNDLE_ID) || appName === 'orca'
}

function pickOrcaWindow(rows) {
  const windows = (Array.isArray(rows) ? rows : []).filter(isOrcaWindow)
  return windows.find((row) => row.focused === true)
    || windows.find((row) => row.canActivate !== false && row.userVisible !== false)
    || windows[0]
    || null
}

function execOnce(execFile, file, args) {
  return new Promise((resolve) => {
    try {
      execFile(file, args, { timeout: 5_000 }, (error) => resolve(!error))
    } catch {
      resolve(false)
    }
  })
}

async function raiseOrcaApp(dependencies = {}) {
  const platform = dependencies.platform || (typeof process === 'object' && process.platform) || ''
  if (platform !== 'darwin') return false
  const list = dependencies.windowsList
  const activate = dependencies.windowsActivate
  if (typeof list === 'function' && typeof activate === 'function') {
    try {
      const listed = await list()
      const rows = Array.isArray(listed) ? listed : listed && Array.isArray(listed.windows) ? listed.windows : []
      const target = pickOrcaWindow(rows)
      if (target && target.platform) {
        const result = await activate({ mode: 'root-current', root: target })
        if (result && result.outcome === 'activated') return true
      }
    } catch { /* fall through to process activate */ }
  }
  const execFile = dependencies.execFile
  if (typeof execFile !== 'function') return false
  // `open -b` is a no-op for an already-running app without a URL event.
  // Codex deeplinks activate because they are URL opens; Orca switch is not.
  if (await execOnce(execFile, 'osascript', ['-e', `tell application id "${ORCA_BUNDLE_ID}" to activate`])) return true
  if (await execOnce(execFile, 'open', ['-a', ORCA_APP_NAME])) return true
  return execOnce(execFile, 'open', ['-b', ORCA_BUNDLE_ID])
}

function createOpener(dependencies = {}) {
  const cli = dependencies.cli
  const lookupHandle = typeof dependencies.lookupHandle === 'function' ? dependencies.lookupHandle : null
  let dispatchInFlight = false
  let pendingOpen = null

  async function resolveHandle(paneKey, explicitHandle) {
    const known = normalizeHandle(explicitHandle)
    if (known) return known
    if (!lookupHandle) return ''
    try {
      return normalizeHandle(await lookupHandle(paneKey))
    } catch {
      return ''
    }
  }

  async function dispatch(handle, onTiming) {
    if (!cli || typeof cli.json !== 'function') return outcome('unavailable', 'Orca CLI 不可用')
    const switchRequestedAt = Date.now()
    const result = await cli.json(['terminal', 'switch', '--terminal', handle], { timeoutMs: OPEN_TIMEOUT_MS })
    const switchReturnedAt = Date.now()
    const focus = result.ok === true && result.result?.focus
    const paneNavigated = focus?.navigated === true && (focus.handle == null || normalizeHandle(focus.handle) === handle)
    const raised = result.ok === true && await raiseOrcaApp(dependencies)
    if (typeof onTiming === 'function') {
      onTiming({ switchRequestedAt, switchReturnedAt, paneNavigated,
        ...(result.ok === true ? { raiseReturnedAt: Date.now(), raised } : {}) })
    }
    if (paneNavigated) {
      return { ...outcome('dispatched', '已在 Orca 打开该任务'), paneNavigated: true }
    }
    if (result.ok === true) return outcome('dispatched', '已请求 Orca 切换到该任务')
    const code = textOf(result.error && result.error.code)
    if (code === 'missing-cli') return outcome('unavailable', '未找到 Orca CLI')
    return outcome('failed', '唤起 Orca 任务失败')
  }

  async function confirmShortcutForeground(request = {}) {
    const confirm = dependencies.confirmShortcutForeground || (input => readForegroundPane(dependencies, input))
    const paneKey = normalizePaneKey(request.paneKey)
    const handle = normalizeHandle(request.handle)
    const incarnationId = textOf(request.incarnationId)
    const operationId = textOf(request.operationId)
    if (!paneKey || !handle || !incarnationId || !operationId) return 'identity-unavailable'
    if (request.isCurrent?.() === false) return 'stale'
    const startedAt = Date.now()
    let timer
    let evidence
    try {
      evidence = await Promise.race([
        Promise.resolve().then(() => confirm({ paneKey, handle, incarnationId, operationId, startedAt,
          stateStartedAt: request.stateStartedAt })),
        new Promise((resolve) => { timer = setTimeout(() => resolve(null), FOREGROUND_TIMEOUT_MS) })
      ])
    } catch {
      return 'unconfirmed'
    } finally {
      clearTimeout(timer)
    }
    if (request.isCurrent?.() === false) return 'stale'
    const finishedAt = Date.now()
    if (finishedAt - startedAt > FOREGROUND_TIMEOUT_MS || !evidence) return 'window-unavailable'
    if (['background', 'target-changed'].includes(evidence.rejected)) return evidence.rejected
    const paneAt = Number(evidence?.paneObservedAt)
    const windowAt = Number(evidence?.windowObservedAt)
    const targetWindowId = textOf(evidence?.targetWindowId)
    const foregroundWindowId = textOf(evidence?.foregroundWindowId)
    const appPid = Number(evidence?.appPid)
    const platform = dependencies.platform || (typeof process === 'object' && process.platform) || ''
    const activePaneKey = normalizePaneKey(evidence?.activePaneKey)
    const activeHandle = normalizeHandle(evidence?.activeHandle)
    const activeIncarnationId = textOf(evidence?.activeIncarnationId)
    if (evidence?.operationId !== operationId
      || normalizePaneKey(evidence?.paneKey) !== paneKey
      || normalizeHandle(evidence?.handle) !== handle
      || textOf(evidence?.incarnationId) !== incarnationId
      || !Number.isSafeInteger(paneAt) || paneAt < startedAt || paneAt > finishedAt
      || !Number.isSafeInteger(windowAt) || windowAt < startedAt || windowAt > finishedAt
      || !Number.isSafeInteger(appPid) || appPid <= 0
      || !WINDOW_INSTANCE.test(targetWindowId) || !WINDOW_INSTANCE.test(foregroundWindowId)
      || !targetWindowId.startsWith(`${platform}:${appPid}:`)
      || !activePaneKey || !activeHandle || !activeIncarnationId) return 'unconfirmed'
    if (activePaneKey !== paneKey || activeHandle !== handle || activeIncarnationId !== incarnationId) return 'target-changed'
    if (targetWindowId !== foregroundWindowId || evidence.paneVisible === false) return 'background'
    return evidence.paneVisible === true ? 'confirmed' : 'unconfirmed'
  }

  function openTask(paneKey, options = {}) {
    const key = normalizePaneKey(paneKey)
    if (!key) return Promise.resolve(outcome('unavailable', '任务标识无效'))
    if (dispatchInFlight && options.cacheOnly) return Promise.resolve(outcome('unavailable', '跳转进行中'))
    const request = { key, options }
    pendingOpen = request
    if (dispatchInFlight) return Promise.resolve(outcome('unavailable', '跳转进行中'))
    dispatchInFlight = true
    return Promise.resolve()
      .then(async () => {
        const latest = pendingOpen
        pendingOpen = null
        const handle = latest.options.cacheOnly ? normalizeHandle(latest.options.handle)
          : await resolveHandle(latest.key, latest.options.handle)
        if (!handle) return outcome('unavailable', '找不到该 Orca 终端')
        if (latest.options.isCurrent?.() === false) {
          return { ...outcome('unavailable', '任务已变化，请重试'), errorCode: 'stale-target' }
        }
        return dispatch(handle, latest.options.onShortcutTiming)
      })
      .catch(() => outcome('failed', '唤起 Orca 任务失败'))
      .finally(() => {
        dispatchInFlight = false
        if (pendingOpen) {
          const next = pendingOpen
          pendingOpen = null
          void openTask(next.key, next.options)
        }
      })
  }

  return { openTask, confirmShortcutForeground, normalizePaneKey, normalizeHandle }
}

module.exports = {
  OPEN_TIMEOUT_MS,
  normalizePaneKey,
  normalizeHandle,
  raiseOrcaApp,
  createOpener
}
