"use strict"
const { trace: freezeTrace } = require('../freeze-trace.cjs')

/**
 * Owns the Codex Float overlay window end to end: creation and teardown,
 * screen-edge snapping and drag/resize geometry, the independent snapshot
 * and task-package IPC revision lanes (a stalled renderer must not stall the
 * other), the health heartbeat that recreates a wedged window, and the IPC
 * channel set the renderer talks to it on.
 *
 * This is a route-3 (RAW-169) closure rewrite, not a route-1 delegate-stub
 * extraction: every module-level `let` the entry used to hold for this
 * subsystem now lives inside `createCodexFloatBridge`'s closure, created
 * fresh per instance. `handleHostVisibility(isKill)` is the boundary for the
 * uTools plugin-lifecycle signal -- the caller forwards the raw signal and
 * this module alone decides whether that means tearing the window down,
 * the same "the module fully explains its own decision" discipline already
 * applied in `desktop-ipc-endpoint.cjs` and `native-registry.cjs`.
 *
 * `record`/`runtimeDiagnostics`/`process` are hot primitives injected
 * because they are shared by dozens of call sites elsewhere in the entry.
 * `electronIpcRenderer`/`createCodexThread`/`openCodexBlank`/`copyText`/
 * `openCodexThread` are injected because they have call sites outside this
 * module too. `displayForPoint`/`displayForPosition`/`validResizeCorner`
 * are injected for the same reason -- discovered only once the entry's own
 * Action Runner window subsystem, which reused these three generic
 * window-geometry helpers, stopped compiling: they stay in the entry as
 * shared utilities rather than becoming Float-private. `companionTaskKernel`
 * is the entry's already-built instance, passed in the same way
 * `preload/claude/index.cjs` composes `archive` from already-built
 * `codeSessions`/`appState` readers. `float-window-size.cjs` is required
 * directly rather than injected as a handle -- it is this module's own
 * internal collaborator, not a cross-domain dependency, the same way
 * `preload/claude/index.cjs` requires its own sub-factories.
 */

const { createCodexFloatWindowSize } = require('./float-window-size.cjs')
const placement = require('./float-placement.cjs')

const CODEX_FLOAT_BRIDGE_REVISION = 'codex-float-bridge-v1'
const CODEX_FLOAT_WINDOW_TITLE = 'EyPc Codex'
const CODEX_FLOAT_WINDOW_SLOT = '__eypcCodexFloatWindow'
const CODEX_FLOAT_TASK_PHASES = new Set(['running', 'waiting-input', 'waiting-approval', 'completed', 'stopped', 'unknown'])
const CODEX_FLOAT_TASK_GROUPS = new Set(['pinned', 'input', 'active', 'unknown', 'stopped', 'unread', 'completed'])
const CODEX_FLOAT_TASK_TABS = new Set(['dynamic', 'completed', 'hidden', 'projects'])
function expectedVisiblePin(task) {
  if (task?.localPin === true) return { pinSource: 'local', pinned: true }
  if (task?.providerPin === true) return { pinSource: 'native', pinned: true }
  if (task?.providerPin === false || task?.providerPinFreshness === 'verifying') return { pinSource: 'none', pinned: false }
  return null
}

function matchesVisibleTaskTab(taskPackage, task, tab, group) {
  if (!task) return false
  if (tab === 'dynamic') {
    return CODEX_FLOAT_TASK_GROUPS.has(group) && group === task.dynamicGroup
      && Array.isArray(taskPackage.views?.groups?.[group]) && taskPackage.views.groups[group].includes(task.key)
  }
  if (group) return false
  if (tab === 'completed') return !task.hidden && !task.paused && task.phase === 'completed'
  if (tab === 'hidden') return task.hidden === true || task.paused === true
  return tab === 'projects' && !task.hidden && !task.paused
}

const CODEX_FLOAT_CHANNELS = {
  snapshot: 'eypc-float:snapshot',
  taskPackage: 'eypc-float:task-package',
  taskPackageAck: 'eypc-float:task-package-ack',
  state: 'eypc-float:state',
  renderObserved: 'eypc-float:render-observed',
  interactionObserved: 'eypc-float:interaction-observed',
  activate: 'eypc-float:activate',
  expansion: 'eypc-float:expansion',
  transitionReady: 'eypc-float:transition-ready',
  presentationReady: 'eypc-float:presentation-ready',
  mousePassthrough: 'eypc-float:mouse-passthrough',
  returnFocus: 'eypc-float:return-focus',
  action: 'eypc-float:action',
  threadCreate: 'eypc-float:thread-create',
  threadCreateResult: 'eypc-float:thread-create-result',
  threadOpen: 'eypc-float:thread-open',
  threadOpenResult: 'eypc-float:thread-open-result',
  blankOpen: 'eypc-float:blank-open',
  blankOpenResult: 'eypc-float:blank-open-result',
  copyText: 'eypc-float:copy-text',
  copyTextResult: 'eypc-float:copy-text-result',
  dragStart: 'eypc-float:drag-start',
  dragMove: 'eypc-float:drag-move',
  dragEnd: 'eypc-float:drag-end',
  resizeStart: 'eypc-float:resize-start',
  resizeMove: 'eypc-float:resize-move',
  resizeEnd: 'eypc-float:resize-end',
  resizeCancel: 'eypc-float:resize-cancel',
  interactionCancel: 'eypc-float:interaction-cancel',
  heartbeat: 'eypc-float:heartbeat',
  heartbeatAck: 'eypc-float:heartbeat-ack',
  recreate: 'eypc-float:recreate'
}

const CODEX_FLOAT_WATER_SIZE = { width: 94, height: 94 }
const CODEX_FLOAT_CARD_SIZE = { width: 166, height: 92 }
const CODEX_FLOAT_EXPANDED_WIDTH = 360
const CODEX_FLOAT_EXPANDED_MIN_WIDTH = 340
const CODEX_FLOAT_EXPANDED_MIN_HEIGHT = 280
const CODEX_FLOAT_EXPANDED_MAX_HEIGHT = 460
const CODEX_FLOAT_MARGIN = 12
const CODEX_FLOAT_INTERACTION_IDLE_MS = 10_000
const CODEX_FLOAT_TRANSITION_TIMEOUT_MS = 1500
const CODEX_FLOAT_VISIBLE_PACKAGE_LIMIT = 8
const CODEX_FLOAT_HEARTBEAT_MS = 2_000
const CODEX_FLOAT_STALL_MS = 6_000
const CODEX_FLOAT_RECOVERY_MS = 10_000
const CODEX_FLOAT_RECREATE_COOLDOWN_MS = 60_000
const CODEX_FLOAT_LIFECYCLE_RECREATE_COOLDOWN_MS = 5_000
const CODEX_FLOAT_LIFECYCLE_RECREATE_CODES = new Set([
  'plugin-enter',
  'host-identity-changed',
  'task-package-identity-mismatch',
  'task-package-invalid-payload',
  'task-revision-desync'
])

function createCodexFloatBridge(dependencies = {}) {
  const utools = dependencies.utools
  const record = dependencies.record
  const runtimeDiagnostics = dependencies.runtimeDiagnostics
  const process = dependencies.process
  const electronIpcRenderer = dependencies.electronIpcRenderer
  const createCodexThread = dependencies.createCodexThread
  const openCodexBlank = dependencies.openCodexBlank
  const copyText = dependencies.copyText
  const openCodexThread = dependencies.openCodexThread
  const companionTaskKernel = dependencies.companionTaskKernel || null
  const runtimeBuild = dependencies.runtimeBuild || null
  const recordTaskPresentation = dependencies.recordTaskPresentation
  const floatDisplayForPoint = dependencies.displayForPoint
  const floatDisplayForPosition = dependencies.displayForPosition
  const validCodexResizeCorner = dependencies.validResizeCorner
  if (typeof record !== 'function' || !runtimeDiagnostics || typeof runtimeDiagnostics.record !== 'function' || !process
    || typeof electronIpcRenderer !== 'function' || typeof createCodexThread !== 'function' || typeof openCodexBlank !== 'function'
    || typeof copyText !== 'function' || typeof openCodexThread !== 'function' || typeof floatDisplayForPoint !== 'function'
    || typeof floatDisplayForPosition !== 'function' || typeof validCodexResizeCorner !== 'function') {
    throw new TypeError('codex float bridge requires utools, record, runtimeDiagnostics, process, electronIpcRenderer, createCodexThread, openCodexBlank, copyText, openCodexThread, displayForPoint, displayForPosition and validResizeCorner')
  }

  let codexFloatWindow = null
  let codexFloatWindowGeneration = 0
  let codexFloatExpanded = false
  let codexFloatPassthrough = null
  let codexFloatParkedDisabled = false
  let codexFloatGeometryRecoveryTimer = null
  let codexFloatPointerOverCompact = false
  let codexFloatPresentationKey = ''
  let codexFloatPresentationId = 0
  let codexFloatPresentedId = 0
  let codexFloatPresentedTaskRevision = 0
  let codexFloatWindowLoaded = false
  let codexFloatGeometryReady = false
  let codexFloatWindowShown = false
  let codexFloatActivationNeedsFocus = false
  let codexFloatParkedTarget = null
  let codexFloatPinned = false
  let codexFloatEdge = 'right'
  let codexFloatSnapshot = null
  let codexFloatBaseLastSentRevision = 0
  const codexFloatSentTaskRevisions = new Set()
  const codexFloatSentPresentationPackages = new Map()
  const codexFloatPresentationTasks = new WeakMap()
  let codexFloatUnreportedRows = new Map()
  const codexFloatSemanticMismatches = new Map()
  let codexFloatVisibleRevision = 0
  let codexFloatVisibleExpansionId = 0
  let codexFloatVisibleTab = ''
  let codexFloatVisibleDeferredSampled = false
  let codexFloatTaskLastSentRevision = 0
  let codexFloatTaskAppliedRevision = 0
  let codexFloatTaskPendingRevision = 0
  let codexFloatTaskSendAttempts = 0
  let codexFloatTaskPendingStartedAt = 0
  let codexFloatTaskAckTimer = null
  let codexFloatDrag = null
  let codexFloatResize = null
  let codexFloatInteractionTimer = null
  let codexFloatLastHeartbeatAt = 0
  let codexFloatLastRecreateAt = 0
  let codexFloatLastStallLoggedAt = 0
  let codexFloatRecoveryDeadline = 0
  let codexFloatRecoveryReported = false
  let codexFloatHealthTimer = null
  let codexFloatExpandedSizes = []
  let codexFloatPositionDisplayId = ''
  let codexFloatAnchor = null
  let codexFloatRailLayout = null
  let codexFloatCorner = null
  let codexFloatPreferredPosition = {}
  let codexFloatFreeDrop = false
  let codexFloatBackingEpoch = 0
  let codexFloatGeometrySequence = 0
  let codexFloatExpansionRequestId = 0
  let codexFloatTransitionSequence = 0
  let codexFloatTransition = null
  let codexFloatTransitionTimer = null
  let codexFloatPendingActivation = null
  let codexFloatStableTransitionId = 0
  let codexFloatRendererObservation = null
  let codexFloatSyncedPosition = ''
  let codexFloatDisplaySignature = ''
  let codexFloatPersistent = false
  let codexFloatCrossDesktopPinEnabled = true
  let codexFloatBoundMainRendererId = ''
  let codexFloatWorkspaceDiagnostics = {
    supported: process.platform === 'darwin',
    alwaysOnTop: false,
    allWorkspaces: false,
    visibleOnFullScreen: false,
    checkedAt: 0,
    errorCode: process.platform === 'darwin' ? 'not-checked' : 'unsupported'
  }
  const codexFloatActionListeners = new Set()
  let codexFloatPaintDiagnostics = null
  try {
    const paintModule = require('./float-paint-diagnostics.cjs')
    codexFloatPaintDiagnostics = paintModule.createCodexFloatPaintDiagnostics({
      runtimeDiagnostics, utools, process, requireElectron: dependencies.requireElectron
    })
    if (process.platform === 'win32') runtimeDiagnostics.record({
      level: 'info', scope: 'float-paint', event: 'module-load', outcome: 'ready'
    })
  } catch (error) {
    if (process.platform === 'win32') runtimeDiagnostics.record({
      level: 'info', scope: 'float-paint', event: 'module-load', outcome: 'failed',
      details: { errorName: ['Error', 'TypeError', 'SyntaxError'].includes(error?.name) ? error.name : 'Error' }
    })
  }

  const isEdgeFloat = () => codexFloatSnapshot?.style === 'edge'
  function allFloatDisplays() {
    try { return utools?.getAllDisplays?.().filter((display) => display && (display.bounds || display.workArea)) || [] } catch { return [] }
  }
  function resolveFloatDisplay(position) {
    const displays = allFloatDisplays()
    // Only a first use without saved coordinates follows the pointer.
    const fallback = position?.displayId ? displays[0] : floatDisplayForPosition(null)
    return placement.resolveDisplay(position, displays, fallback || floatDisplayForPosition(null)).display
  }
  function currentFloatDisplay() {
    return allFloatDisplays().find((display) => String(display.id) === codexFloatPositionDisplayId)
      || resolveFloatDisplay(codexFloatPreferredPosition)
  }
  function adoptFloatPosition(position) {
    const display = resolveFloatDisplay(position)
    const restored = placement.restoreAnchor(position, display, codexFloatSnapshot?.style)
    codexFloatAnchor = restored.anchor
    codexFloatEdge = restored.edge
    codexFloatPositionDisplayId = String(display.id)
    return display
  }
  function applyRailGeometry(expanded, commitAnchor = false) {
    if (!codexFloatAnchor || !codexFloatAlive()) return false
    const display = currentFloatDisplay()
    const size = expanded ? codexFloatDesiredSize(codexFloatSnapshot, true, display) : null
    const layout = placement.railLayout(codexFloatAnchor, display, codexFloatEdge, size)
    try {
      const current = codexFloatWindow.getBounds()
      if (commitAnchor || !boundsMatch(current, layout.bounds)) codexFloatWindow.setBounds(layout.bounds)
      const actual = codexFloatWindow.getBounds()
      if (!actual || !['x', 'y', 'width', 'height'].every((key) => Number.isFinite(actual[key]))) return false
      if (commitAnchor) {
        if (actual.width !== layout.bounds.width || actual.height !== layout.bounds.height) return false
        codexFloatAnchor = { ...codexFloatAnchor, x: actual.x + layout.rail.x, y: actual.y + layout.rail.y }
      }
      const adjust = (item) => item && !commitAnchor
        ? { ...item, x: item.x + layout.bounds.x - actual.x, y: item.y + layout.bounds.y - actual.y } : item
      codexFloatRailLayout = { ...layout, bounds: actual, rail: adjust(layout.rail), slot: adjust(layout.slot), panel: adjust(layout.panel) }
      const wasExpanded = codexFloatExpanded
      codexFloatExpanded = expanded
      observeCodexFloatGeometry({
        expanded, wasExpanded, current, target: layout.bounds, applied: true, display,
        free: false, edge: codexFloatEdge
      })
      return true
    } catch {
      runtimeDiagnostics.record({ scope: 'float-geometry', event: 'position', outcome: 'failed', code: 'set-bounds-failed', level: 'error' })
      return false
    }
  }
  function persistFloatAnchor(display, placed = 'edge') {
    if (!codexFloatAnchor) return
    const position = placement.savePosition(codexFloatAnchor, display, codexFloatEdge, placed)
    codexFloatPreferredPosition = position
    codexFloatFreeDrop = placed === 'free'
    emitCodexFloatAction('codex.float.position.save', { position })
  }
  function reconcileFloatDisplays() {
    if (!codexFloatAlive() || codexFloatDrag || codexFloatResize) return
    const displays = allFloatDisplays()
    if (!displays.length) return
    const signature = JSON.stringify(displays.map((display) => [String(display.id), display.bounds, display.workArea, display.scaleFactor]))
    if (signature === codexFloatDisplaySignature) return
    cancelCodexFloatTransition()
    const display = adoptFloatPosition(codexFloatPreferredPosition)
    if (isEdgeFloat()) { if (!applyRailGeometry(codexFloatExpanded)) return }
    else {
      codexFloatParkedTarget = null
      if (!resizeCodexFloat(codexFloatExpanded, false)) return
    }
    codexFloatDisplaySignature = signature
    codexFloatPositionDisplayId = String(display.id)
    applyCodexFloatWorkspaceVisibility()
    pushCodexFloatState()
  }

  function codexFloatAlive() {
    if (!codexFloatWindow) return false
    try {
      return typeof codexFloatWindow.isDestroyed !== 'function' || !codexFloatWindow.isDestroyed()
    } catch {
      return false
    }
  }

  function applyCodexFloatWorkspaceVisibility(forceCrossDesktop) {
    const crossDesktop = typeof forceCrossDesktop === 'boolean' ? forceCrossDesktop : codexFloatCrossDesktopPinEnabled
    const diagnostics = {
      supported: process.platform === 'darwin',
      alwaysOnTop: false,
      allWorkspaces: false,
      visibleOnFullScreen: false,
      checkedAt: Date.now(),
      errorCode: ''
    }
    if (!codexFloatAlive()) {
      codexFloatWorkspaceDiagnostics = { ...diagnostics, errorCode: 'window-unavailable' }
      return false
    }
    try {
      codexFloatWindow.setAlwaysOnTop(true, isEdgeFloat() ? 'pop-up-menu' : 'floating')
      diagnostics.alwaysOnTop = typeof codexFloatWindow.isAlwaysOnTop === 'function' ? codexFloatWindow.isAlwaysOnTop() === true : true
    } catch {
      diagnostics.errorCode = 'always-on-top-failed'
    }
    if (process.platform !== 'darwin') {
      codexFloatWorkspaceDiagnostics = { ...diagnostics, errorCode: diagnostics.errorCode || 'unsupported' }
      return diagnostics.alwaysOnTop
    }
    if (typeof codexFloatWindow.setVisibleOnAllWorkspaces !== 'function') {
      codexFloatWorkspaceDiagnostics = { ...diagnostics, errorCode: diagnostics.errorCode || 'all-workspaces-unavailable' }
      return false
    }
    try {
      if (crossDesktop) {
        codexFloatWindow.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })
        diagnostics.allWorkspaces = true
        diagnostics.visibleOnFullScreen = true
      } else if (typeof codexFloatWindow.setVisibleOnAllWorkspaces === 'function') {
        codexFloatWindow.setVisibleOnAllWorkspaces(false)
        diagnostics.allWorkspaces = false
        diagnostics.visibleOnFullScreen = false
      }
    } catch {
      diagnostics.errorCode = diagnostics.errorCode || 'all-workspaces-failed'
    }
    codexFloatWorkspaceDiagnostics = diagnostics
    return diagnostics.alwaysOnTop && diagnostics.allWorkspaces && diagnostics.visibleOnFullScreen
  }

  function setCodexFloatCrossDesktopPin(enabled) {
    codexFloatCrossDesktopPinEnabled = enabled === true
    if (!codexFloatAlive()) {
      codexFloatWorkspaceDiagnostics = {
        ...codexFloatWorkspaceDiagnostics,
        checkedAt: Date.now(),
        allWorkspaces: false,
        visibleOnFullScreen: false,
        errorCode: codexFloatCrossDesktopPinEnabled ? 'not-checked' : 'cross-desktop-off'
      }
      return true
    }
    applyCodexFloatWorkspaceVisibility(codexFloatCrossDesktopPinEnabled)
    return true
  }

  function getCodexFloatWorkspaceDiagnostics() {
    return {
      ...codexFloatWorkspaceDiagnostics,
      health: {
        alive: codexFloatAlive(),
        persistent: codexFloatPersistent,
        lastHeartbeatAt: codexFloatLastHeartbeatAt,
        lastRecreateAt: codexFloatLastRecreateAt,
        recoveryDeadline: codexFloatRecoveryDeadline,
        interaction: codexFloatResize ? 'resize' : codexFloatDrag ? 'drag' : 'idle'
      }
    }
  }

  function clampFloatBounds(bounds, display) {
    const area = display.workArea || display.bounds || { x: 0, y: 0, width: 1440, height: 900 }
    const areaWidth = Math.max(1, Math.round(area.width))
    const areaHeight = Math.max(1, Math.round(area.height))
    const marginX = areaWidth >= 72 + CODEX_FLOAT_MARGIN * 2 ? CODEX_FLOAT_MARGIN : 0
    const marginY = areaHeight >= 72 + CODEX_FLOAT_MARGIN * 2 ? CODEX_FLOAT_MARGIN : 0
    const requestedWidth = Number.isFinite(bounds.width) ? Math.round(bounds.width) : 72
    const requestedHeight = Number.isFinite(bounds.height) ? Math.round(bounds.height) : 72
    const width = Math.max(1, Math.min(Math.max(72, requestedWidth), areaWidth - marginX * 2))
    const height = Math.max(1, Math.min(Math.max(72, requestedHeight), areaHeight - marginY * 2))
    const minX = area.x + marginX
    const minY = area.y + marginY
    const maxX = area.x + areaWidth - width - marginX
    const maxY = area.y + areaHeight - height - marginY
    const requestedX = Number.isFinite(bounds.x) ? Math.round(bounds.x) : minX
    const requestedY = Number.isFinite(bounds.y) ? Math.round(bounds.y) : minY
    return { x: Math.min(maxX, Math.max(minX, requestedX)), y: Math.min(maxY, Math.max(minY, requestedY)), width, height }
  }

  function nearestFloatEdge(bounds, display) {
    const area = display.workArea || display.bounds
    const distances = [
      ['left', Math.abs(bounds.x - area.x)],
      ['right', Math.abs(area.x + area.width - (bounds.x + bounds.width))],
      ['top', Math.abs(bounds.y - area.y)],
      ['bottom', Math.abs(area.y + area.height - (bounds.y + bounds.height))]
    ]
    distances.sort((a, b) => a[1] - b[1])
    return distances[0][0]
  }

  function snapFloatBounds(bounds, display) {
    const area = display.workArea || display.bounds
    const next = clampFloatBounds(bounds, display)
    const edge = nearestFloatEdge(next, display)
    const marginX = area.width >= 72 + CODEX_FLOAT_MARGIN * 2 ? CODEX_FLOAT_MARGIN : 0
    const marginY = area.height >= 72 + CODEX_FLOAT_MARGIN * 2 ? CODEX_FLOAT_MARGIN : 0
    if (edge === 'left') next.x = area.x + marginX
    if (edge === 'right') next.x = area.x + area.width - next.width - marginX
    if (edge === 'top') next.y = area.y + marginY
    if (edge === 'bottom') next.y = area.y + area.height - next.height - marginY
    return { bounds: next, edge }
  }

  function normalizeCodexExpandedSizes(value) {
    if (!Array.isArray(value)) return []
    const byDisplay = new Map()
    for (const item of value) {
      const source = record(item)
      const displayId = typeof source.displayId === 'string' ? source.displayId.slice(0, 120) : ''
      if (!displayId || !Number.isFinite(source.width) || !Number.isFinite(source.height) || !Number.isFinite(source.updatedAt)) continue
      const entry = {
        displayId,
        width: Math.max(CODEX_FLOAT_EXPANDED_MIN_WIDTH, Math.round(source.width)),
        height: Math.max(CODEX_FLOAT_EXPANDED_MIN_HEIGHT, Math.round(source.height)),
        updatedAt: Math.max(0, Math.round(source.updatedAt))
      }
      const previous = byDisplay.get(displayId)
      if (!previous || entry.updatedAt >= previous.updatedAt) byDisplay.set(displayId, entry)
    }
    return [...byDisplay.values()].sort((a, b) => b.updatedAt - a.updatedAt).slice(0, 8)
  }

  function clampCodexExpandedSize(size, display) {
    const area = display?.workArea || display?.bounds || { x: 0, y: 0, width: 1440, height: 900 }
    const maxWidth = Math.max(1, Math.round(area.width) - CODEX_FLOAT_MARGIN * 2)
    const maxHeight = Math.max(1, Math.round(area.height) - CODEX_FLOAT_MARGIN * 2)
    return {
      width: Math.min(maxWidth, Math.max(Math.min(CODEX_FLOAT_EXPANDED_MIN_WIDTH, maxWidth), Math.round(size.width))),
      height: Math.min(maxHeight, Math.max(Math.min(CODEX_FLOAT_EXPANDED_MIN_HEIGHT, maxHeight), Math.round(size.height)))
    }
  }

  function codexFloatExpandedPreference(display) {
    const displayId = String(display?.id || '')
    const exact = codexFloatExpandedSizes.find((entry) => entry.displayId === displayId)
    if (exact) return exact
    if (codexFloatPreferredPosition?.displayId && String(codexFloatPreferredPosition.displayId) === displayId) return null
    return codexFloatExpandedSizes[0] || null
  }

  const codexFloatWindowSize = createCodexFloatWindowSize({
    record,
    expandedPreference: codexFloatExpandedPreference,
    clampExpandedSize: clampCodexExpandedSize,
    cardSize: CODEX_FLOAT_CARD_SIZE,
    waterSize: CODEX_FLOAT_WATER_SIZE,
    expandedMinHeight: CODEX_FLOAT_EXPANDED_MIN_HEIGHT,
    expandedMaxHeight: CODEX_FLOAT_EXPANDED_MAX_HEIGHT,
    expandedWidth: CODEX_FLOAT_EXPANDED_WIDTH
  })

  function codexFloatCollapsedSize(snapshot) {
    return codexFloatWindowSize ? codexFloatWindowSize.codexFloatCollapsedSize(snapshot) : { ...CODEX_FLOAT_WATER_SIZE }
  }

  function codexFloatExpandedHeight(snapshot) {
    return codexFloatWindowSize ? codexFloatWindowSize.codexFloatExpandedHeight(snapshot) : CODEX_FLOAT_EXPANDED_MIN_HEIGHT
  }

  function codexFloatDesiredSize(snapshot, expanded, display) {
    if (!expanded) return codexFloatCollapsedSize(snapshot)
    if (codexFloatWindowSize) return codexFloatWindowSize.codexFloatDesiredSize(snapshot, expanded, display)
    const preferred = codexFloatExpandedPreference(display)
    return clampCodexExpandedSize(preferred || { width: CODEX_FLOAT_EXPANDED_WIDTH, height: codexFloatExpandedHeight(snapshot) }, display)
  }

  function codexFloatResizeCorner(bounds, display, edge) {
    if (!isEdgeFloat() && codexFloatCorner) {
      return `${codexFloatCorner.startsWith('top') ? 'bottom' : 'top'}-${codexFloatCorner.endsWith('left') ? 'right' : 'left'}`
    }
    const area = display.workArea || display.bounds
    const vertical = bounds.y + bounds.height / 2 <= area.y + area.height / 2 ? 'bottom' : 'top'
    const horizontal = bounds.x + bounds.width / 2 <= area.x + area.width / 2 ? 'right' : 'left'
    if (edge === 'left') return `${vertical}-right`
    if (edge === 'right') return `${vertical}-left`
    if (edge === 'top') return `bottom-${horizontal}`
    return `top-${horizontal}`
  }

  function validCodexFloatEdge(edge) {
    return edge === 'left' || edge === 'right' || edge === 'top' || edge === 'bottom'
  }

  function alignFloatBoundsToEdge(bounds, display, edge) {
    const area = display.workArea || display.bounds
    const next = clampFloatBounds(bounds, display)
    const marginX = area.width >= 72 + CODEX_FLOAT_MARGIN * 2 ? CODEX_FLOAT_MARGIN : 0
    const marginY = area.height >= 72 + CODEX_FLOAT_MARGIN * 2 ? CODEX_FLOAT_MARGIN : 0
    if (edge === 'left') next.x = area.x + marginX
    if (edge === 'right') next.x = area.x + area.width - next.width - marginX
    if (edge === 'top') next.y = area.y + marginY
    if (edge === 'bottom') next.y = area.y + area.height - next.height - marginY
    return clampFloatBounds(next, display)
  }

  function resizeFloatBounds(current, size, display, preferredEdge) {
    const edge = validCodexFloatEdge(preferredEdge) ? preferredEdge : nearestFloatEdge(current, display)
    const next = { x: current.x, y: current.y, width: size.width, height: size.height }
    if (edge === 'right') next.x = current.x + current.width - size.width
    if (edge === 'bottom') next.y = current.y + current.height - size.height
    return { bounds: alignFloatBoundsToEdge(next, display, edge), edge }
  }

  function freeFloatPlacement(position) {
    return position?.version === 2 && position?.placed === 'free'
  }

  function acceptPreferredPosition(position) {
    const incoming = record(position)
    if (codexFloatFreeDrop && !freeFloatPlacement(incoming)) {
      const current = codexFloatPreferredPosition
      const sameAnchor = Number(incoming.x) === Number(current?.x)
        && Number(incoming.y) === Number(current?.y)
        && String(incoming.displayId || '') === String(current?.displayId || '')
      if (sameAnchor) return
      codexFloatFreeDrop = false
    }
    if (freeFloatPlacement(incoming)) codexFloatFreeDrop = true
    codexFloatPreferredPosition = incoming
  }

  function boundsMatch(actual, target) {
    return Boolean(actual) && ['x', 'y', 'width', 'height'].every((key) => actual[key] === target[key])
  }

  function nativeFloatPresentation(win) {
    let nativeVisible = null
    let nativeOpacity = null
    try { if (typeof win?.isVisible === 'function') nativeVisible = win.isVisible() === true } catch {}
    try { if (typeof win?.getOpacity === 'function') nativeOpacity = win.getOpacity() } catch {}
    return { nativeVisible, nativeOpacity: Number.isFinite(nativeOpacity) ? nativeOpacity : null }
  }

  // Windows can keep the previous corner when a non-resizable window changes
  // size, or discard position while the transparent backing is repainted.
  // Retry position after size, and never copy that readback into the anchor.
  function applyNativeBounds(bounds) {
    const win = codexFloatWindow
    if (!win || typeof win.setBounds !== 'function') return false
    const target = {
      x: Math.round(bounds.x),
      y: Math.round(bounds.y),
      width: Math.max(1, Math.round(bounds.width)),
      height: Math.max(1, Math.round(bounds.height))
    }
    const wasResizable = typeof win.isResizable === 'function' && win.isResizable() === true
    try {
      if (!wasResizable && typeof win.setResizable === 'function') win.setResizable(true)
      win.setBounds(target, false)
      let actual = typeof win.getBounds === 'function' ? win.getBounds() : null
      if (!boundsMatch(actual, target) && typeof win.setSize === 'function' && typeof win.setPosition === 'function') {
        win.setSize(target.width, target.height)
        win.setPosition(target.x, target.y)
        actual = typeof win.getBounds === 'function' ? win.getBounds() : null
      }
      if (!boundsMatch(actual, target)) {
        win.setBounds(target, false)
        actual = typeof win.getBounds === 'function' ? win.getBounds() : null
      }
      if (process.platform === 'win32') {
        const sized = actual && actual.width === target.width && actual.height === target.height
        if (sized && (actual.x !== target.x || actual.y !== target.y) && typeof win.setPosition === 'function') {
          win.setPosition(target.x, target.y)
          actual = typeof win.getBounds === 'function' ? win.getBounds() : null
        }
        return boundsMatch(actual, target)
      }
      return !actual || (actual.width === target.width && actual.height === target.height)
    } catch (error) {
      if (process.platform === 'win32') runtimeDiagnostics.record({
        level: 'error', scope: 'float-geometry', event: 'native-bounds', outcome: 'failed',
        details: {
          requestId: codexFloatExpansionRequestId, target,
          errorName: ['Error', 'TypeError', 'RangeError'].includes(error?.name) ? error.name : 'Error'
        }
      })
      return false
    } finally {
      try { if (!wasResizable && typeof win.setResizable === 'function') win.setResizable(false) } catch {}
    }
  }

  function collapsedFloatWindowRect() {
    const inset = collapsedOriginInset()
    const size = codexFloatCollapsedSize(codexFloatSnapshot)
    return {
      x: codexFloatAnchor.x - inset.x,
      y: codexFloatAnchor.y - inset.y,
      width: size.width,
      height: size.height
    }
  }

  function resizeFreeFloatBounds(collapsed, size, display) {
    const bounds = display?.bounds || display?.workArea || { x: 0, y: 0, width: 1440, height: 900 }
    const work = display?.workArea || bounds
    const leftDistance = collapsed.x - bounds.x
    const rightDistance = bounds.x + bounds.width - (collapsed.x + collapsed.width)
    const topDistance = collapsed.y - bounds.y
    const bottomDistance = bounds.y + bounds.height - (collapsed.y + collapsed.height)
    const pinRight = rightDistance <= leftDistance
    const pinTop = topDistance <= bottomDistance
    let x = pinRight ? collapsed.x + collapsed.width - size.width : collapsed.x
    let y = pinTop ? collapsed.y : collapsed.y + collapsed.height - size.height
    const limitX = work.x + work.width - size.width
    const limitY = work.y + work.height - size.height
    x = Math.min(Math.max(x, work.x), Math.max(work.x, limitX))
    y = Math.min(Math.max(y, work.y), Math.max(work.y, limitY))
    const horizontalDistance = pinRight ? rightDistance : leftDistance
    const verticalDistance = pinTop ? topDistance : bottomDistance
    const edge = horizontalDistance <= verticalDistance
      ? (pinRight ? 'right' : 'left')
      : (pinTop ? 'top' : 'bottom')
    return {
      bounds: {
        x: Math.round(x),
        y: Math.round(y),
        width: Math.round(size.width),
        height: Math.round(size.height)
      },
      edge
    }
  }

  function codexFloatTaskPackageRevision(taskPackage) {
    const revision = Number(record(taskPackage).packageRevision)
    return Number.isInteger(revision) && revision > 0 ? revision : 0
  }

  function clearCodexFloatTaskAckTimer() {
    if (codexFloatTaskAckTimer) clearTimeout(codexFloatTaskAckTimer)
    codexFloatTaskAckTimer = null
  }

  function resetCodexFloatTaskLane() {
    clearCodexFloatTaskAckTimer()
    codexFloatBaseLastSentRevision = 0
    codexFloatSentTaskRevisions.clear()
    codexFloatSentPresentationPackages.clear()
    codexFloatUnreportedRows.clear()
    codexFloatSemanticMismatches.clear()
    codexFloatVisibleRevision = 0
    codexFloatVisibleExpansionId = 0
    codexFloatVisibleTab = ''
    codexFloatVisibleDeferredSampled = false
    codexFloatTaskLastSentRevision = 0
    codexFloatTaskAppliedRevision = 0
    codexFloatTaskPendingRevision = 0
    codexFloatTaskSendAttempts = 0
    codexFloatTaskPendingStartedAt = 0
  }

  function armCodexFloatTaskAck(taskPackage, revision, attempt) {
    codexFloatSentTaskRevisions.add(revision)
    if (codexFloatSentTaskRevisions.size > 128) {
      codexFloatSentTaskRevisions.delete(codexFloatSentTaskRevisions.values().next().value)
    }
    if (Array.isArray(taskPackage?.tasks) && typeof recordTaskPresentation === 'function') {
      codexFloatSentPresentationPackages.set(revision, taskPackage)
      if (codexFloatSentPresentationPackages.size > CODEX_FLOAT_VISIBLE_PACKAGE_LIMIT) {
        codexFloatSentPresentationPackages.delete(codexFloatSentPresentationPackages.keys().next().value)
      }
    }
    clearCodexFloatTaskAckTimer()
    if (!revision || revision <= codexFloatTaskAppliedRevision) return
    if (revision !== codexFloatTaskPendingRevision) {
      codexFloatTaskPendingRevision = revision
      codexFloatTaskPendingStartedAt = Date.now()
      codexFloatTaskSendAttempts = 0
    }
    codexFloatTaskSendAttempts = Math.max(codexFloatTaskSendAttempts, attempt)
    codexFloatTaskAckTimer = setTimeout(() => {
      codexFloatTaskAckTimer = null
      if (codexFloatTaskAppliedRevision >= revision || codexFloatTaskPendingRevision !== revision) return
      const latest = companionTaskKernel?.getLatest?.() || companionTaskKernel?.getPackage?.() || taskPackage
      const latestRevision = codexFloatTaskPackageRevision(latest)
      if (codexFloatTaskSendAttempts < 2) {
        pushCodexFloatTaskPackage(latest, { force: true })
        return
      }
      const elapsed = Date.now() - codexFloatTaskPendingStartedAt
      const heartbeatHealthy = codexFloatLastHeartbeatAt > 0
        && Date.now() - codexFloatLastHeartbeatAt <= CODEX_FLOAT_HEARTBEAT_MS * 2
      runtimeDiagnostics.record({
        level: 'error',
        scope: 'float-bridge',
        event: 'task-package-ack',
        outcome: 'missing',
        code: heartbeatHealthy ? 'applied-ack-missing' : 'heartbeat-unhealthy',
        durationMs: elapsed,
        count: latestRevision
      })
      // Missing presentation ACK is diagnostic evidence, not permission to tear
      // down a healthy window. Forced recreation here used to turn a slow render
      // into an apparent crash during rapid previous/next navigation.
    }, 500)
    codexFloatTaskAckTimer?.unref?.()
  }

  function pushCodexFloatTaskPackage(taskPackage, options = {}) {
    if (!codexFloatAlive()) return false
    const revision = codexFloatTaskPackageRevision(taskPackage)
    if (!revision || revision <= codexFloatTaskAppliedRevision) return false
    const force = record(options).force === true
    if (!force && revision <= codexFloatTaskLastSentRevision) return false
    const attempt = revision === codexFloatTaskPendingRevision ? codexFloatTaskSendAttempts + 1 : 1
    try {
      codexFloatWindow.webContents.send(CODEX_FLOAT_CHANNELS.taskPackage, {
        taskSnapshot: taskPackage,
        sentRevision: revision,
        windowGeneration: codexFloatWindowGeneration,
        sentAt: Date.now()
      })
      codexFloatTaskLastSentRevision = Math.max(codexFloatTaskLastSentRevision, revision)
      armCodexFloatTaskAck(taskPackage, revision, attempt)
      runtimeDiagnostics.record({
        level: 'debug',
        scope: 'float-bridge',
        event: 'task-package-send',
        outcome: force ? 'resent' : 'sent',
        count: revision,
        cache: 'process-package'
      })
      return true
    } catch {
      runtimeDiagnostics.record({ scope: 'float-bridge', event: 'task-package-send', outcome: 'failed', code: 'send-failed', level: 'error', count: revision })
      return false
    }
  }

  function pushCodexFloatSnapshot(options = {}) {
    const freezeSpan = freezeTrace.begin('codex.push-codex-float-snapshot')
    try {
    if (!codexFloatAlive() || !codexFloatSnapshot) return false
    const baseRevision = Number(codexFloatSnapshot.baseRevision) || 0
    if (record(options).force !== true
      && baseRevision > 0
      && baseRevision <= codexFloatBaseLastSentRevision) return false
    const startedAt = Date.now()
    try {
      const taskPackage = codexFloatSnapshot.taskSnapshot
      const revision = codexFloatTaskPackageRevision(taskPackage)
      const outboundSnapshot = codexFloatTaskLastSentRevision > 0
        ? (({ taskSnapshot: _taskSnapshot, ...snapshotWithoutTasks }) => snapshotWithoutTasks)(codexFloatSnapshot)
        : codexFloatSnapshot
      codexFloatWindow.webContents.send(CODEX_FLOAT_CHANNELS.snapshot, { ...outboundSnapshot, windowGeneration: codexFloatWindowGeneration })
      if (baseRevision > 0) codexFloatBaseLastSentRevision = Math.max(codexFloatBaseLastSentRevision, baseRevision)
      if (revision > 0 && codexFloatTaskLastSentRevision === 0) {
        codexFloatTaskLastSentRevision = revision
        armCodexFloatTaskAck(taskPackage, revision, 1)
      }
      pushCodexFloatState()
      runtimeDiagnostics.record({
        level: 'debug',
        scope: 'float-bridge',
        event: 'snapshot-send',
        outcome: 'sent',
        durationMs: Date.now() - startedAt,
        slowMs: 50,
        count: Number(codexFloatSnapshot?.taskSnapshot?.tasks?.length) || 0,
        cache: 'process-package'
      })
      return true
    } catch {
      runtimeDiagnostics.record({ scope: 'float-bridge', event: 'snapshot-send', outcome: 'failed', code: 'send-failed', durationMs: Date.now() - startedAt, level: 'error' })
      return false
    }

    } finally { freezeTrace.end(freezeSpan) }
  }

  function pushCodexFloatState() {
    if (!codexFloatAlive() || typeof codexFloatWindow.getBounds !== 'function') return false
    try {
      const bounds = codexFloatWindow.getBounds()
      const display = floatDisplayForPoint({ x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 })
      const preference = codexFloatExpandedPreference(display)
      const anchorDisplay = codexFloatAnchor && floatDisplayForPoint({
        x: codexFloatAnchor.x + codexFloatAnchor.width / 2,
        y: codexFloatAnchor.y + codexFloatAnchor.height / 2
      })
      const cornerLayout = !isEdgeFloat() && codexFloatAnchor && anchorDisplay
        ? placement.cornerLayout(codexFloatAnchor, anchorDisplay, codexFloatDesiredSize(codexFloatSnapshot, true, anchorDisplay), codexFloatCorner)
        : null
      const parkedLayout = usesParkedFloat() && codexFloatAnchor ? parkedFloatLayout() : null
      const panel = parkedLayout
        ? codexFloatResize?.moved ? { x: 0, y: 0, width: bounds.width, height: bounds.height }
          : { ...parkedLayout.panel, x: parkedLayout.panel.x - bounds.x, y: parkedLayout.panel.y - bounds.y }
        : null
      const presentationKey = JSON.stringify([
        bounds, codexFloatAnchor, panel, codexFloatExpanded, codexFloatSnapshot?.style,
        codexFloatRailLayout, codexFloatTransition?.id, codexFloatTransition?.expanded, Boolean(codexFloatResize)
      ])
      if (presentationKey !== codexFloatPresentationKey) {
        codexFloatPresentationKey = presentationKey
        codexFloatPresentationId += 1
      }
      const nativePresentation = nativeFloatPresentation(codexFloatWindow)
      const latestTaskRevision = codexFloatTaskPackageRevision(companionTaskKernel?.getLatest?.() || companionTaskKernel?.getPackage?.() || codexFloatSnapshot?.taskSnapshot)
      codexFloatWindow.webContents.send(CODEX_FLOAT_CHANNELS.state, {
        presentationId: codexFloatPresentationId,
        expanded: codexFloatExpanded,
        nativeVisible: codexFloatWindowShown ? nativePresentation.nativeVisible : false,
        nativeOpacity: nativePresentation.nativeOpacity,
        latestTaskRevision,
        viewportSize: { width: bounds.width, height: bounds.height },
        windowGeneration: codexFloatWindowGeneration,
        geometrySequence: codexFloatGeometrySequence,
        expansionRequestId: codexFloatExpansionRequestId,
        transition: codexFloatTransition
          ? { id: codexFloatTransition.id, windowGeneration: codexFloatTransition.windowGeneration, phase: codexFloatTransition.expanded ? 'expanding' : 'collapsing', layout: codexFloatTransition.layout }
          : { id: codexFloatStableTransitionId, windowGeneration: codexFloatWindowGeneration, phase: codexFloatExpanded ? 'expanded' : 'collapsed' },
        parked: usesParkedFloat(),
        ...(panel ? { panel } : {}),
        pinned: codexFloatPinned,
        resizing: Boolean(codexFloatResize),
        dragging: Boolean(codexFloatDrag),
        style: codexFloatSnapshot?.style,
        edge: codexFloatEdge,
        corner: usesParkedFloat() && codexFloatCorner
          ? codexFloatCorner
          : codexFloatTransition?.layout.corner || (codexFloatExpanded ? codexFloatCorner : cornerLayout?.corner) || null,
        ...(!isEdgeFloat() && codexFloatAnchor ? { compactOffset: { x: codexFloatAnchor.x - bounds.x, y: codexFloatAnchor.y - bounds.y } } : {}),
        ...(isEdgeFloat() && codexFloatRailLayout ? { placement: codexFloatRailLayout } : {}),
        resizeCorner: codexFloatExpanded && !isEdgeFloat() ? codexFloatResizeCorner(bounds, display, codexFloatEdge) : null,
        expandedSize: codexFloatExpanded ? {
          displayId: String(display.id || ''),
          width: isEdgeFloat() ? codexFloatRailLayout?.panel?.width || bounds.width : panel?.width || bounds.width,
          height: isEdgeFloat() ? codexFloatRailLayout?.panel?.height || bounds.height : panel?.height || bounds.height,
          manual: Boolean(preference)
        } : null
      })
      return true
    } catch {
      return false
    }
  }

  function initialCodexFloatBounds(position) {
    const display = adoptFloatPosition(position)
    if (isEdgeFloat()) {
      codexFloatRailLayout = placement.railLayout(codexFloatAnchor, display, codexFloatEdge)
      return { display, bounds: codexFloatRailLayout.bounds, edge: codexFloatEdge }
    }
    codexFloatRailLayout = null
    if (supportsParkedFloat()) {
      const layout = parkedFloatLayout()
      codexFloatCorner = layout.corner
      return { display, bounds: layout.bounds, edge: codexFloatEdge }
    }
    const size = codexFloatCollapsedSize(codexFloatSnapshot)
    const inset = collapsedOriginInset()
    return { display, bounds: { x: codexFloatAnchor.x - inset.x, y: codexFloatAnchor.y - inset.y, ...size }, edge: codexFloatEdge }
  }

  function codexFloatDevelopmentEntry() {
    const href = typeof globalThis.location?.href === 'string' ? globalThis.location.href : ''
    return /^http:\/\/127\.0\.0\.1:8092(?:\/|$)/.test(href)
      ? 'http://127.0.0.1:8092/float.html'
      : ''
  }

  function listBrowserWindows() {
    try {
      const electron = typeof dependencies.requireElectron === 'function' ? dependencies.requireElectron() : null
      if (typeof electron?.BrowserWindow?.getAllWindows === 'function') return electron.BrowserWindow.getAllWindows() || []
      if (typeof electron?.remote?.BrowserWindow?.getAllWindows === 'function') return electron.remote.BrowserWindow.getAllWindows() || []
    } catch {}
    return []
  }

  function windowTitle(win) {
    try {
      return typeof win?.getTitle === 'function' ? String(win.getTitle() || '') : ''
    } catch {
      return ''
    }
  }

  function stashCodexFloatWindow(win) {
    try { globalThis[CODEX_FLOAT_WINDOW_SLOT] = win || null } catch {}
  }

  function closeExistingCodexFloatWindows(keep) {
    const freezeSpan = freezeTrace.begin('codex.close-existing-codex-float-windows')
    try {
    const seen = new Set()
    const stashed = (() => { try { return globalThis[CODEX_FLOAT_WINDOW_SLOT] || null } catch { return null } })()
    const candidates = [stashed, ...listBrowserWindows()]
    for (const win of candidates) {
      if (!win || seen.has(win) || win === keep) continue
      seen.add(win)
      if (win !== stashed && windowTitle(win) !== CODEX_FLOAT_WINDOW_TITLE) continue
      try {
        if (typeof win.isDestroyed === 'function' && win.isDestroyed()) continue
      } catch {}
      try { win.close() } catch {}
    }
    if (!keep) stashCodexFloatWindow(null)

    } finally { freezeTrace.end(freezeSpan) }
  }

  function createCodexFloat(position) {
    const freezeSpan = freezeTrace.begin('codex.create-codex-float')
    try {
    const generation = ++codexFloatWindowGeneration
    codexFloatPassthrough = null
    codexFloatPointerOverCompact = false
    codexFloatPresentationKey = ''
    codexFloatPresentationId = 0
    codexFloatPresentedId = 0
    codexFloatPresentedTaskRevision = 0
    codexFloatWindowLoaded = false
    codexFloatGeometryReady = false
    codexFloatWindowShown = false
    codexFloatParkedTarget = null
    closeExistingCodexFloatWindows(null)
    if (!utools || typeof utools.createBrowserWindow !== 'function') return false
    const initial = initialCodexFloatBounds(position)
    const developmentEntry = codexFloatDevelopmentEntry()
    let redirectedToDevelopment = false
    const isCurrentWindow = () => generation === codexFloatWindowGeneration && codexFloatWindow !== null
    const finishCreateCodexFloat = () => {
      if (!isCurrentWindow()) return
      codexFloatWindowLoaded = true
      if (supportsParkedFloat() && typeof codexFloatWindow.setIgnoreMouseEvents !== 'function') {
        disableParkedFloat('mouse-passthrough-unavailable')
      }
      codexFloatGeometryReady = resizeCodexFloat(codexFloatExpanded, false)
      if (!codexFloatGeometryReady) {
        scheduleCodexFloatGeometryRecovery('float-initial-geometry-failed')
        return
      }
      applyCodexFloatWorkspaceVisibility()
      pushCodexFloatSnapshot()
      pushCodexFloatState()
      showPreparedCodexFloat()
    }
    try {
      codexFloatEdge = initial.edge
      codexFloatWindow = freezeTrace.run('float.sdk-create-browser-window', () => (utools.createBrowserWindow('float.html', {
        show: false,
        title: CODEX_FLOAT_WINDOW_TITLE,
        x: initial.bounds.x,
        y: initial.bounds.y,
        width: initial.bounds.width,
        height: initial.bounds.height,
        backgroundColor: '#00000000',
        frame: false,
        transparent: true,
        resizable: false,
        minimizable: false,
        maximizable: false,
        fullscreenable: false,
        movable: false,
        closeable: false,
        alwaysOnTop: true,
        skipTaskbar: true,
        roundedCorners: false,
        hasShadow: false,
        autoHideMenuBar: true,
        webPreferences: { preload: 'float-preload.js', backgroundThrottling: false }
      }, () => {
        if (!isCurrentWindow()) return
        if (developmentEntry && !redirectedToDevelopment && typeof codexFloatWindow?.loadURL === 'function') {
          redirectedToDevelopment = true
          try {
            const loading = codexFloatWindow.loadURL(developmentEntry)
            if (loading && typeof loading.then === 'function') loading.then(finishCreateCodexFloat).catch(finishCreateCodexFloat)
            return
          } catch {}
        }
        finishCreateCodexFloat()
      })))
      codexFloatLastHeartbeatAt = Date.now()
      try { codexFloatWindow?.on?.('unresponsive', () => { if (isCurrentWindow()) requestCodexFloatRecreate('window-unresponsive') }) } catch {}
      try { codexFloatWindow?.webContents?.on?.('render-process-gone', () => { if (isCurrentWindow()) requestCodexFloatRecreate('render-process-gone') }) } catch {}
      try { codexFloatWindow?.webContents?.on?.('did-fail-load', () => { if (isCurrentWindow()) requestCodexFloatRecreate('did-fail-load') }) } catch {}
      applyCodexFloatWorkspaceVisibility()
      stashCodexFloatWindow(codexFloatWindow)
      return true
    } catch {
      codexFloatWindow = null
      stashCodexFloatWindow(null)
      return false
    }

    } finally { freezeTrace.end(freezeSpan) }
  }

  function isLifecycleRecreateCode(code) {
    const key = typeof code === 'string' ? code : ''
    return CODEX_FLOAT_LIFECYCLE_RECREATE_CODES.has(key) || key.startsWith('float-')
  }

  function isSilentPluginEnter(action) {
    const code = typeof record(action).code === 'string' ? record(action).code : ''
    if (!code) return false
    if (/-slot-\d+$/.test(code) || /-action-\d+$/.test(code)) return true
    return code.endsWith('-toggle')
      || code.endsWith('-activate')
      || code.endsWith('-quick')
      || code.endsWith('-input')
      || code.endsWith('-unread')
      || code.endsWith('-archive')
      || code.includes('-task-')
      || code === 'eypc-codex-action-runner'
  }

  function requestCodexFloatRecreate(code = 'heartbeat-stall') {
    const now = Date.now()
    if (!codexFloatPersistent) return false
    const cooldown = isLifecycleRecreateCode(code)
      ? CODEX_FLOAT_LIFECYCLE_RECREATE_COOLDOWN_MS
      : CODEX_FLOAT_RECREATE_COOLDOWN_MS
    if (codexFloatLastRecreateAt > 0 && now - codexFloatLastRecreateAt < cooldown) return false
    codexFloatLastRecreateAt = now
    const expanded = codexFloatExpanded
    const pinned = codexFloatPinned
    const edge = codexFloatEdge
    let position = codexFloatPreferredPosition
    // Recreate from the durable anchor, never the expanded preview rectangle.
    runtimeDiagnostics.record({ scope: 'float-health', event: 'controlled-recreate', outcome: 'started', code, level: 'info' })
    closeCodexFloat()
    codexFloatExpanded = expanded
    codexFloatPinned = pinned
    codexFloatEdge = edge
    const created = createCodexFloat(position)
    if (created && expanded) resizeCodexFloat(true, false)
    if (created) {
      applyCodexFloatWorkspaceVisibility()
      pushCodexFloatSnapshot()
      const taskPackage = codexFloatSnapshot?.taskSnapshot
      if (codexFloatTaskPackageRevision(taskPackage) > 0) pushCodexFloatTaskPackage(taskPackage, { force: true })
    }
    codexFloatRecoveryDeadline = now + CODEX_FLOAT_RECOVERY_MS
    codexFloatRecoveryReported = false
    runtimeDiagnostics.record({
      level: created ? 'info' : 'error',
      scope: 'float-health',
      event: 'controlled-recreate',
      outcome: created ? 'created' : 'failed',
      code
    })
    return created
  }

  function handlePluginEnter(action) {
    if (isSilentPluginEnter(action)) return false
    if (codexFloatPersistent && codexFloatAlive()) return requestCodexFloatRecreate('plugin-enter')
    closeExistingCodexFloatWindows(null)
    return false
  }

  function incomingMainRendererIdentity(snapshot) {
    const identity = record(record(snapshot).runtimeIdentity)
    const expectedId = record(identity.expected).rendererAssetId
    const actualId = record(identity.actual).hostAssetId
    if (typeof expectedId === 'string' && expectedId) return expectedId
    return typeof actualId === 'string' ? actualId : ''
  }

  function scheduleCodexFloatHealthCheck() {
    const setTimer = globalThis.setTimeout
    const clearTimer = globalThis.clearTimeout
    if (typeof setTimer !== 'function') return false
    if (codexFloatHealthTimer && typeof clearTimer === 'function') clearTimer(codexFloatHealthTimer)
    codexFloatHealthTimer = setTimer(() => {
      codexFloatHealthTimer = null
      const now = Date.now()
      if (codexFloatPersistent && codexFloatAlive()) {
        reconcileFloatDisplays()
        const age = codexFloatLastHeartbeatAt ? now - codexFloatLastHeartbeatAt : Number.POSITIVE_INFINITY
        if (codexFloatRecoveryDeadline && now >= codexFloatRecoveryDeadline && !codexFloatRecoveryReported) {
          codexFloatRecoveryReported = true
          runtimeDiagnostics.record({ scope: 'float-health', event: 'recovery-window', outcome: 'timeout', code: 'heartbeat-missing', level: 'error', durationMs: CODEX_FLOAT_RECOVERY_MS })
        }
        if (age > CODEX_FLOAT_STALL_MS) {
          if (now - codexFloatLastStallLoggedAt >= CODEX_FLOAT_RECREATE_COOLDOWN_MS) {
            codexFloatLastStallLoggedAt = now
            runtimeDiagnostics.record({ scope: 'float-health', event: 'heartbeat', outcome: 'stalled', code: 'heartbeat-timeout', level: 'info', durationMs: age })
          }
          requestCodexFloatRecreate('heartbeat-timeout')
        }
      }
      scheduleCodexFloatHealthCheck()
    }, CODEX_FLOAT_HEARTBEAT_MS)
    codexFloatHealthTimer?.unref?.()
    return true
  }

  function clearCodexFloatInteractionTimer() {
    if (codexFloatInteractionTimer) clearTimeout(codexFloatInteractionTimer)
    codexFloatInteractionTimer = null
  }

  // Card keeps a 5px gutter. Water matches the 94px ball, with no outer frame.
  const collapsedOriginInset = () => codexFloatSnapshot?.style === 'card' ? { x: 5, y: 5 } : { x: 0, y: 0 }

  function clearCollapsedWaterBacking(bounds) {
    const win = codexFloatWindow
    codexFloatBackingEpoch += 1
    if (!win) return
    try {
      if (typeof win.setBackgroundColor === 'function') win.setBackgroundColor('#00000000')
    } catch {}
    if (process.platform === 'win32') {
      const epoch = codexFloatBackingEpoch
      const requestId = codexFloatExpansionRequestId
      const generation = codexFloatWindowGeneration
      const repaint = () => {
        if (epoch !== codexFloatBackingEpoch || !codexFloatAlive() || codexFloatWindow !== win
          || codexFloatExpanded || codexFloatDrag || codexFloatResize) return
        let outcome = 'unsupported'
        try {
          if (typeof win.webContents?.invalidate === 'function') {
            win.webContents.invalidate()
            outcome = 'requested'
          }
        } catch { outcome = 'failed' }
        runtimeDiagnostics.record({
          level: 'info', scope: 'float-paint', event: 'backing-repaint', outcome,
          details: { requestId, windowGeneration: generation, strategy: 'invalidate-only' }
        })
      }
      for (const delay of [0, 50]) {
        const timer = setTimeout(repaint, delay)
        timer?.unref?.()
      }
      return
    }
    try {
      if (typeof win.setOpacity !== 'function') return
      const epoch = codexFloatBackingEpoch
      const restore = () => {
        if (epoch !== codexFloatBackingEpoch || !codexFloatAlive() || codexFloatWindow !== win || codexFloatExpanded || codexFloatDrag || codexFloatResize) return
        try { win.setOpacity(1) } catch {}
        applyNativeBounds(bounds)
      }
      try { win.setOpacity(0.99) } catch {}
      if (typeof setTimeout === 'function') {
        for (const delay of [0, 50]) {
          const timer = setTimeout(restore, delay)
          timer?.unref?.()
        }
      } else restore()
    } catch {}
  }

  function applyCollapsedAnchor(force = false) {
    if (isEdgeFloat()) return applyRailGeometry(false, force)
    if (usesParkedFloat() && codexFloatAnchor) {
      const expanded = codexFloatExpanded
      const pinned = codexFloatPinned
      const parked = resizeCodexFloat(expanded, false)
      codexFloatExpanded = expanded
      codexFloatPinned = pinned
      return parked
    }
    const inset = collapsedOriginInset()
    try {
      if (!applyNativeBounds({ x: codexFloatAnchor.x - inset.x, y: codexFloatAnchor.y - inset.y, ...codexFloatCollapsedSize(codexFloatSnapshot) })) return false
      const actual = codexFloatWindow.getBounds()
      codexFloatAnchor = { ...codexFloatAnchor, x: actual.x + inset.x, y: actual.y + inset.y }
      codexFloatExpanded = false
      return true
    } catch { return false }
  }

  function cancelCodexFloatInteraction(restore = true) {
    clearCodexFloatInteractionTimer()
    const start = codexFloatDrag
    const resize = codexFloatResize
    if (start) runtimeDiagnostics.record({ scope: 'float-drag', event: 'cancel', outcome: restore ? 'restored' : 'cleared', level: 'info' })
    const bounds = codexFloatResize?.viewportBounds || codexFloatResize?.bounds || start?.bounds || null
    codexFloatDrag = null
    codexFloatResize = null
    let restored = true
    if (restore && bounds && codexFloatAlive()) {
      if (start) {
        codexFloatAnchor = start.anchor
        codexFloatEdge = start.edge
        codexFloatPositionDisplayId = start.displayId
        codexFloatPinned = start.pinned
        codexFloatExpanded = start.expanded
        restored = isEdgeFloat() ? applyRailGeometry(start.expanded) : restoreCodexFloatBounds(bounds)
      } else restored = restoreCodexFloatBounds(bounds)
    }
    if (resize) observeCodexFloatResize('cancel', resize, bounds, !restored ? 'write-failed' : restore ? 'restored' : 'cleared')
    if (restored && codexFloatAlive() && syncCodexFloatPassthrough()) {
      if (restore && bounds) confirmCodexFloatGeometry()
      pushCodexFloatState()
    }
  }

  function armCodexFloatInteractionTimeout() {
    clearCodexFloatInteractionTimer()
    if (!codexFloatDrag && !codexFloatResize) return
    codexFloatInteractionTimer = setTimeout(() => cancelCodexFloatInteraction(true), CODEX_FLOAT_INTERACTION_IDLE_MS)
    codexFloatInteractionTimer?.unref?.()
  }

  function codexFloatInteractionId(value, fallback) {
    return typeof value === 'string' && /^[A-Za-z0-9:_-]{1,100}$/.test(value) ? value : fallback
  }

  function sameCodexFloatInteraction(active, payload) {
    if (!active) return false
    const requested = record(payload).interactionId
    return typeof requested !== 'string' || !requested
      ? active.interactionId.startsWith('legacy-')
      : requested === active.interactionId
  }

  function closeCodexFloat() {
    cancelCodexFloatTransition(false)
    clearTimeout(codexFloatGeometryRecoveryTimer)
    codexFloatGeometryRecoveryTimer = null
    // Invalidate callbacks before close can emit any lifecycle events.
    codexFloatWindowGeneration += 1
    const closing = codexFloatWindow
    if (codexFloatAlive()) {
      try { codexFloatWindow.close() } catch {}
    }
    try {
      if (globalThis[CODEX_FLOAT_WINDOW_SLOT] === closing) stashCodexFloatWindow(null)
    } catch {}
    codexFloatWindow = null
    codexFloatPassthrough = null
    codexFloatPointerOverCompact = false
    codexFloatPresentationKey = ''
    codexFloatPresentationId = 0
    codexFloatPresentedId = 0
    codexFloatPresentedTaskRevision = 0
    codexFloatWindowLoaded = false
    codexFloatGeometryReady = false
    codexFloatWindowShown = false
    codexFloatActivationNeedsFocus = false
    codexFloatParkedTarget = null
    codexFloatCorner = null
    codexFloatExpanded = false
    codexFloatPinned = false
    codexFloatEdge = 'right'
    codexFloatLastHeartbeatAt = 0
    codexFloatRecoveryDeadline = 0
    codexFloatRecoveryReported = false
    resetCodexFloatTaskLane()
    clearCodexFloatInteractionTimer()
    codexFloatDrag = null
    codexFloatResize = null
  }

  function activateCodexFloat(payload) {
    if (!codexFloatAlive()) return false
    const requestedCommand = record(payload).command
    const command = requestedCommand === 'new-thread' || requestedCommand === 'quick' ? requestedCommand : undefined
    try {
      codexFloatActivationNeedsFocus = true
      if (codexFloatWindowShown) {
        if (typeof codexFloatWindow.show === 'function') codexFloatWindow.show()
        if (typeof codexFloatWindow.focus === 'function') codexFloatWindow.focus()
        codexFloatActivationNeedsFocus = false
        pushCodexFloatState()
      }
      const activation = { requestedAt: Date.now(), ...(command ? { command } : {}) }
      if (!codexFloatExpanded || codexFloatTransition) {
        beginCodexFloatTransition(true, codexFloatPinned)
        if (codexFloatTransition) codexFloatPendingActivation = activation
        else if (codexFloatExpanded) codexFloatWindow.webContents.send(CODEX_FLOAT_CHANNELS.activate, activation)
        else return false
      } else codexFloatWindow.webContents.send(CODEX_FLOAT_CHANNELS.activate, activation)
      return true
    } catch {
      return false
    }
  }

  function syncCodexFloat(payload) {
    const source = record(payload)
    codexFloatPersistent = source.visible === true
    if (source.visible !== true) {
      closeCodexFloat()
      return true
    }
    const previousStyle = codexFloatSnapshot?.style
    const rendererSnapshot = source.snapshot && typeof source.snapshot === 'object' ? source.snapshot : null
    const incomingIdentity = incomingMainRendererIdentity(rendererSnapshot)
    const identityChanged = Boolean(
      incomingIdentity
      && codexFloatBoundMainRendererId
      && incomingIdentity !== codexFloatBoundMainRendererId
      && codexFloatAlive()
    )
    if (identityChanged && requestCodexFloatRecreate('host-identity-changed')) {
      codexFloatBoundMainRendererId = incomingIdentity
    } else if (incomingIdentity) {
      codexFloatBoundMainRendererId = incomingIdentity
    }
    const hostTaskPackage = companionTaskKernel?.getPackage?.()
    codexFloatSnapshot = rendererSnapshot && hostTaskPackage
      ? { ...rendererSnapshot, taskSnapshot: hostTaskPackage }
      : rendererSnapshot
    codexFloatExpandedSizes = normalizeCodexExpandedSizes(source.expandedSizes || record(source.snapshot).expandedSizes)
    const position = record(source.position)
    const positionKey = JSON.stringify(position)
    const positionChanged = positionKey !== codexFloatSyncedPosition
    const incomingStyle = codexFloatSnapshot?.style
    if (codexFloatTransition && (previousStyle !== incomingStyle || positionChanged)) cancelCodexFloatTransition()
    // Settings selection is the only way into the vertical rail. Park it on
    // the nearest screen corner from wherever the compact window currently is.
    const enteringEdge = Boolean(previousStyle && previousStyle !== 'edge' && incomingStyle === 'edge')
    if (enteringEdge) {
      const display = codexFloatAlive() && codexFloatAnchor ? currentFloatDisplay() : resolveFloatDisplay(position)
      const sourceAnchor = codexFloatAlive() && codexFloatAnchor
        ? codexFloatAnchor
        : placement.restoreAnchor(position, display, previousStyle).anchor
      const snapped = placement.snapCorner(sourceAnchor, display, 'edge', process.platform === 'darwin' ? { topBoundary: (display.workArea || display.bounds)?.y } : {})
      codexFloatAnchor = snapped.anchor
      codexFloatEdge = snapped.edge
      codexFloatPreferredPosition = placement.savePosition(snapped.anchor, display, snapped.edge)
      codexFloatFreeDrop = false
      codexFloatPositionDisplayId = String(display.id)
      if (codexFloatDrag || codexFloatResize) {
        clearCodexFloatInteractionTimer()
        codexFloatDrag = null
        codexFloatResize = null
      }
    }
    if (!enteringEdge && positionKey !== codexFloatSyncedPosition) {
      acceptPreferredPosition(position)
      codexFloatSyncedPosition = positionKey
    }
    if (!enteringEdge && previousStyle !== incomingStyle && codexFloatAlive()) adoptFloatPosition(codexFloatPreferredPosition)
    if (!codexFloatAlive() && !createCodexFloat(enteringEdge ? codexFloatPreferredPosition : position)) return false
    applyCodexFloatWorkspaceVisibility()
    reconcileFloatDisplays()
    if (!codexFloatResize && !codexFloatDrag && !codexFloatTransition) {
      codexFloatGeometryReady = resizeCodexFloat(codexFloatExpanded, false)
    }
    syncCodexFloatPassthrough()
    if (enteringEdge && codexFloatAlive()) {
      const actualDisplay = floatDisplayForPoint({ x: codexFloatAnchor.x + codexFloatAnchor.width / 2, y: codexFloatAnchor.y + codexFloatAnchor.height / 2 })
      codexFloatPositionDisplayId = String(actualDisplay.id)
      persistFloatAnchor(actualDisplay)
    }
    pushCodexFloatState()
    const snapshotSent = pushCodexFloatSnapshot({ force: identityChanged })
    showPreparedCodexFloat()
    const taskPackage = codexFloatSnapshot?.taskSnapshot
    if (codexFloatTaskPackageRevision(taskPackage) > codexFloatTaskLastSentRevision) {
      pushCodexFloatTaskPackage(taskPackage)
    }
    return snapshotSent
  }

  function emitCodexFloatAction(actionId, args) {
    if (typeof actionId !== 'string' || !actionId.startsWith('codex.')) return
    if (actionId === 'codex.settings.open') {
      try {
        if (utools && typeof utools.showMainWindow === 'function') utools.showMainWindow()
      } catch {}
    }
    for (const listener of codexFloatActionListeners) {
      try { listener({ actionId, args: record(args) }) } catch {}
    }
  }

  function observeCodexFloatGeometry({ expanded, wasExpanded, current, target, applied, display, free, edge }) {
    const needsWrite = !boundsMatch(current, target)
    const transition = wasExpanded !== expanded
    if (process.platform === 'win32' && (transition || needsWrite)) {
      const sequence = ++codexFloatGeometrySequence
      const requestId = codexFloatExpansionRequestId
      const generation = codexFloatWindowGeneration
      const windowRef = codexFloatWindow
      let actual = null
      try { actual = windowRef.getBounds() } catch {}
      runtimeDiagnostics.record({
        level: applied && boundsMatch(actual, target) ? 'info' : 'error',
        scope: 'float-geometry',
        event: 'expansion',
        outcome: applied && boundsMatch(actual, target) ? 'applied' : 'mismatch',
        details: {
          sequence, requestId, windowGeneration: generation,
          expanded, style: codexFloatSnapshot?.style || '', free,
          edge, anchor: codexFloatAnchor, before: current, target,
          actual, displayBounds: display?.bounds, workArea: display?.workArea,
          displayId: String(display?.id || ''), scaleFactor: display?.scaleFactor,
          ...nativeFloatPresentation(windowRef)
        }
      })
      const timer = setTimeout(() => {
        if (sequence !== codexFloatGeometrySequence || !codexFloatAlive() || codexFloatWindow !== windowRef) return
        let settled = null
        try { settled = windowRef.getBounds() } catch {}
        runtimeDiagnostics.record({
          level: boundsMatch(settled, target) ? 'info' : 'error', scope: 'float-geometry', event: 'expansion-settled',
          outcome: boundsMatch(settled, target) ? 'matched' : 'mismatch',
          details: {
            sequence, requestId, windowGeneration: generation, expanded, target, actual: settled,
            ...nativeFloatPresentation(windowRef)
          }
        })
        codexFloatPaintDiagnostics?.observe({
          sequence, requestId, windowGeneration: generation, expanded,
          window: windowRef, display, observation: codexFloatRendererObservation,
          isCurrent: () => {
            try {
              return sequence === codexFloatGeometrySequence && generation === codexFloatWindowGeneration
                && codexFloatAlive() && codexFloatWindow === windowRef && !codexFloatDrag && !codexFloatResize
                && boundsMatch(windowRef.getBounds(), settled)
            } catch { return false }
          }
        }).catch((error) => runtimeDiagnostics.record({
          level: 'info', scope: 'float-paint', event: 'capture', outcome: 'failed',
          details: {
            sequence, requestId, windowGeneration: generation,
            errorName: ['Error', 'TypeError', 'RangeError'].includes(error?.name) ? error.name : 'Error'
          }
        }))
      }, 150)
      timer?.unref?.()
    }
  }

  function parkedFloatLayout() {
    const display = floatDisplayForPoint({ x: codexFloatAnchor.x + codexFloatAnchor.width / 2, y: codexFloatAnchor.y + codexFloatAnchor.height / 2 })
    const size = codexFloatDesiredSize(codexFloatSnapshot, true, display)
    const allocation = codexFloatExpandedPreference(display)
      ? size : clampCodexExpandedSize({ width: size.width, height: CODEX_FLOAT_EXPANDED_MAX_HEIGHT }, display)
    const viewport = placement.cornerLayout(codexFloatAnchor, display, allocation, codexFloatCorner)
    const panel = placement.cornerLayout(codexFloatAnchor, display, size, viewport.corner)
    return { ...viewport, panel: panel.bounds }
  }

  function showPreparedCodexFloat() {
    if (!codexFloatWindowLoaded || !codexFloatGeometryReady || codexFloatWindowShown || !codexFloatAlive()
      || codexFloatPresentedId !== codexFloatPresentationId || !codexFloatPresentedId) return
    if (codexFloatExpanded) {
      const latest = companionTaskKernel?.getLatest?.() || companionTaskKernel?.getPackage?.() || codexFloatSnapshot?.taskSnapshot
      if (codexFloatPresentedTaskRevision !== codexFloatTaskPackageRevision(latest)) {
        pushCodexFloatTaskPackage(latest)
        pushCodexFloatState()
        return
      }
    }
    try {
      if (codexFloatActivationNeedsFocus && typeof codexFloatWindow.show === 'function') codexFloatWindow.show()
      else if (typeof codexFloatWindow.showInactive === 'function') codexFloatWindow.showInactive()
      else codexFloatWindow.show()
      if (codexFloatActivationNeedsFocus && typeof codexFloatWindow.focus === 'function') codexFloatWindow.focus()
      codexFloatActivationNeedsFocus = false
      codexFloatWindowShown = true
      pushCodexFloatState()
    } catch {}
  }

  function supportsParkedFloat() {
    return !codexFloatParkedDisabled && ['darwin', 'win32'].includes(process.platform) && !isEdgeFloat()
  }

  function usesParkedFloat() {
    return supportsParkedFloat() && typeof codexFloatWindow?.setIgnoreMouseEvents === 'function'
  }

  function disableParkedFloat(code) {
    if (codexFloatParkedDisabled) return
    codexFloatParkedDisabled = true
    codexFloatParkedTarget = null
    runtimeDiagnostics.record({
      level: 'error', scope: 'float-geometry', event: 'parked-capability', outcome: 'fallback', code,
      details: { windowGeneration: codexFloatWindowGeneration }
    })
  }

  function scheduleCodexFloatGeometryRecovery(code) {
    codexFloatGeometryReady = false
    if (codexFloatGeometryRecoveryTimer) return
    const generation = codexFloatWindowGeneration
    const win = codexFloatWindow
    codexFloatGeometryRecoveryTimer = setTimeout(() => {
      codexFloatGeometryRecoveryTimer = null
      if (generation === codexFloatWindowGeneration && codexFloatWindow === win && !codexFloatGeometryReady) requestCodexFloatRecreate(code)
    }, CODEX_FLOAT_LIFECYCLE_RECREATE_COOLDOWN_MS)
    codexFloatGeometryRecoveryTimer?.unref?.()
  }

  function confirmCodexFloatGeometry() {
    const recovering = Boolean(codexFloatGeometryRecoveryTimer)
    clearTimeout(codexFloatGeometryRecoveryTimer)
    codexFloatGeometryRecoveryTimer = null
    codexFloatGeometryReady = true
    if (recovering && codexFloatWindowLoaded && !codexFloatWindowShown) {
      applyCodexFloatWorkspaceVisibility()
      pushCodexFloatSnapshot()
      pushCodexFloatState()
      showPreparedCodexFloat()
    }
  }

  function fallbackCodexFloatGeometry(code, expanded) {
    disableParkedFloat(code)
    if (!applyCodexFloatPassthrough(false) && codexFloatPassthrough !== false) return false
    const applied = resizeCodexFloat(expanded, false)
    if (!applied) scheduleCodexFloatGeometryRecovery('float-geometry-failed')
    return applied
  }

  function restoreCodexFloatBounds(bounds) {
    if (applyNativeBounds(bounds)) return true
    return fallbackCodexFloatGeometry('interaction-restore-failed', codexFloatExpanded)
  }

  function applyCodexFloatPassthrough(enabled) {
    const win = codexFloatWindow
    if (!win || typeof win.setIgnoreMouseEvents !== 'function') return enabled !== true
    const next = enabled === true
    if (codexFloatPassthrough === next) return true
    try {
      win.setIgnoreMouseEvents(next, next ? { forward: true } : undefined)
      codexFloatPassthrough = next
      return true
    } catch {
      disableParkedFloat('mouse-passthrough-failed')
      codexFloatPassthrough = null
      try {
        win.setIgnoreMouseEvents(false)
        codexFloatPassthrough = false
      } catch {
        scheduleCodexFloatGeometryRecovery('float-passthrough-failed')
      }
      return false
    }
  }

  function syncCodexFloatPassthrough() {
    if (applyCodexFloatPassthrough(usesParkedFloat() && !codexFloatDrag && !codexFloatResize && !codexFloatPointerOverCompact)) return true
    if (!codexFloatAlive() || codexFloatPassthrough !== false) return false
    const applied = resizeCodexFloat(codexFloatExpanded, false)
    if (applied) pushCodexFloatState()
    else scheduleCodexFloatGeometryRecovery('float-geometry-failed')
    return applied
  }

  function resizeCodexFloat(expanded, notifyState = true) {
    if (!codexFloatAlive() || typeof codexFloatWindow.getBounds !== 'function') return false
    codexFloatBackingEpoch += 1
    if (usesParkedFloat() && codexFloatAnchor) {
      const current = codexFloatWindow.getBounds()
      const wasExpanded = codexFloatExpanded
      const layout = parkedFloatLayout()
      const targetChanged = !boundsMatch(codexFloatParkedTarget, layout.bounds)
      const sizeChanged = current.width !== layout.bounds.width || current.height !== layout.bounds.height
      if ((targetChanged || sizeChanged) && !boundsMatch(current, layout.bounds) && !applyNativeBounds(layout.bounds)) {
        const applied = fallbackCodexFloatGeometry('parked-bounds-failed', expanded)
        if (applied && notifyState) pushCodexFloatState()
        return applied
      }
      codexFloatParkedTarget = { ...layout.bounds }
      codexFloatCorner = layout.corner
      codexFloatExpanded = expanded
      if (!expanded) codexFloatPinned = false
      if (!syncCodexFloatPassthrough()) return false
      if (usesParkedFloat()) observeCodexFloatGeometry({
        expanded, wasExpanded, current, target: layout.bounds, applied: true,
        display: floatDisplayForPoint({ x: codexFloatAnchor.x + codexFloatAnchor.width / 2, y: codexFloatAnchor.y + codexFloatAnchor.height / 2 }),
        free: true, edge: codexFloatEdge
      })
      confirmCodexFloatGeometry()
      if (notifyState) pushCodexFloatState()
      return true
    }
    if (isEdgeFloat()) {
      const applied = applyRailGeometry(expanded)
      if (applied) confirmCodexFloatGeometry()
      if (applied && notifyState) pushCodexFloatState()
      return applied
    }
    if (!applyCodexFloatPassthrough(false) && codexFloatPassthrough !== false) return false
    const wasExpanded = codexFloatExpanded
    const current = codexFloatWindow.getBounds()
    const inset = collapsedOriginInset()
    const free = Boolean(expanded && codexFloatAnchor)
    const collapsed = free ? collapsedFloatWindowRect() : null
    const display = floatDisplayForPoint(free
      ? { x: collapsed.x + collapsed.width / 2, y: collapsed.y + collapsed.height / 2 }
      : { x: current.x + current.width / 2, y: current.y + current.height / 2 })
    const edge = validCodexFloatEdge(codexFloatEdge) ? codexFloatEdge : nearestFloatEdge(current, display)
    const size = codexFloatDesiredSize(codexFloatSnapshot, expanded, display)
    const cornerLayout = free ? placement.cornerLayout(codexFloatAnchor, display, size, codexFloatCorner) : null
    const resized = !expanded && codexFloatAnchor
      ? { bounds: { x: codexFloatAnchor.x - inset.x, y: codexFloatAnchor.y - inset.y, ...size }, edge }
      : cornerLayout
        ? { bounds: cornerLayout.bounds, edge }
        : resizeFloatBounds(current, size, display, edge)
    const needsWrite = !boundsMatch(current, resized.bounds)
    const applied = !needsWrite || applyNativeBounds(resized.bounds)
    observeCodexFloatGeometry({ expanded, wasExpanded, current, target: resized.bounds, applied, display, free, edge })
    if (!applied) return false
    if (cornerLayout) codexFloatCorner = cornerLayout.corner
    if (!expanded && wasExpanded && codexFloatSnapshot?.style === 'water') clearCollapsedWaterBacking(resized.bounds)
    if (!free) codexFloatEdge = resized.edge
    codexFloatExpanded = expanded
    if (!expanded) codexFloatPinned = false
    confirmCodexFloatGeometry()
    if (notifyState) pushCodexFloatState()
    return true
  }

  function cancelCodexFloatTransition(notify = true) {
    if (!codexFloatTransition) return
    clearTimeout(codexFloatTransitionTimer)
    codexFloatTransitionTimer = null
    codexFloatStableTransitionId = codexFloatTransition.id
    codexFloatPinned = codexFloatTransition.previousPinned
    codexFloatTransition = null
    codexFloatPendingActivation = null
    if (notify) pushCodexFloatState()
  }

  function beginCodexFloatTransition(expanded, pinned) {
    if (expanded && !codexFloatExpanded) {
      const latest = companionTaskKernel?.getLatest?.() || companionTaskKernel?.getPackage?.() || codexFloatSnapshot?.taskSnapshot
      if (latest) pushCodexFloatTaskPackage(latest)
    }
    if (usesParkedFloat() && (!expanded || codexFloatExpanded)) {
      cancelCodexFloatTransition(false)
      if (!codexFloatAlive() || !codexFloatAnchor) return
      if (!resizeCodexFloat(expanded, false)) return
      codexFloatPinned = expanded && pinned
      if (!pushCodexFloatState()) return
      if (expanded && codexFloatPendingActivation) {
        const activation = codexFloatPendingActivation
        codexFloatPendingActivation = null
        try { codexFloatWindow.webContents.send(CODEX_FLOAT_CHANNELS.activate, activation) } catch {}
      }
      return
    }
    if (codexFloatTransition && codexFloatTransition.expanded === expanded) {
      codexFloatTransition.pinned = pinned
      return
    }
    cancelCodexFloatTransition(false)
    if (!codexFloatAlive() || !codexFloatAnchor) return
    if (expanded === codexFloatExpanded) {
      codexFloatPinned = expanded && pinned
      pushCodexFloatState()
      return
    }
    try {
      const current = codexFloatWindow.getBounds()
      const display = floatDisplayForPoint({ x: codexFloatAnchor.x + codexFloatAnchor.width / 2, y: codexFloatAnchor.y + codexFloatAnchor.height / 2 })
      const size = codexFloatDesiredSize(codexFloatSnapshot, true, isEdgeFloat() ? currentFloatDisplay() : display)
      const cornerLayout = isEdgeFloat() ? null : placement.cornerLayout(codexFloatAnchor, display, size, codexFloatCorner)
      const expandedBounds = isEdgeFloat()
        ? placement.railLayout(codexFloatAnchor, currentFloatDisplay(), codexFloatEdge, size).bounds
        : codexFloatExpanded ? current
          : cornerLayout.bounds
      const layout = {
        compactOffset: { x: codexFloatAnchor.x - expandedBounds.x, y: codexFloatAnchor.y - expandedBounds.y },
        expandedBounds, anchor: { ...codexFloatAnchor }, workArea: { ...(display.workArea || display.bounds) },
        displayId: String(display.id || ''), constrained: cornerLayout?.constrained === true,
        corner: cornerLayout ? (codexFloatExpanded ? codexFloatCorner : cornerLayout.corner) : null
      }
      codexFloatTransition = { id: ++codexFloatTransitionSequence, windowGeneration: codexFloatWindowGeneration, expanded, pinned, previousPinned: codexFloatPinned, layout }
      if (!pushCodexFloatState()) {
        cancelCodexFloatTransition(false)
        return
      }
      codexFloatTransitionTimer = setTimeout(() => cancelCodexFloatTransition(), CODEX_FLOAT_TRANSITION_TIMEOUT_MS)
      codexFloatTransitionTimer?.unref?.()
    } catch (error) {
      cancelCodexFloatTransition()
      throw error
    }
  }

  function resetCodexFloatGeometry(payload) {
    cancelCodexFloatTransition()
    const source = record(payload)
    codexFloatExpandedSizes = normalizeCodexExpandedSizes(source.expandedSizes)
    if (!codexFloatAlive() || typeof codexFloatWindow.getBounds !== 'function') return true
    clearCodexFloatInteractionTimer()
    codexFloatDrag = null
    codexFloatResize = null
    const position = record(source.position)
    acceptPreferredPosition(position)
    codexFloatSyncedPosition = JSON.stringify(position)
    adoptFloatPosition(position)
    if (isEdgeFloat()) {
      if (!applyRailGeometry(codexFloatExpanded)) return false
    } else {
      codexFloatParkedTarget = null
      if (!resizeCodexFloat(codexFloatExpanded, false)) return false
    }
    applyCodexFloatWorkspaceVisibility()
    pushCodexFloatState()
    return true
  }

  function observeCodexFloatResize(event, resize, requested, outcome) {
    if (process.platform !== 'win32') return
    let actual = null
    try { actual = codexFloatWindow?.getBounds() } catch {}
    runtimeDiagnostics.record({
      level: outcome === 'write-failed' ? 'error' : 'info', scope: 'float-resize', event, outcome,
      details: {
        windowGeneration: codexFloatWindowGeneration, interactionId: resize.interactionId,
        corner: resize.corner, requested, actual, moved: resize.moved, receivedMove: resize.receivedMove === true
      }
    })
  }

  function moveCodexFloatResize(screenX, screenY) {
    if (!codexFloatResize || !codexFloatAlive()) return false
    if (!Number.isFinite(screenX) || !Number.isFinite(screenY)) return false
    const start = codexFloatResize
    start.receivedMove = true
    const dx = screenX - start.pointerX
    const dy = screenY - start.pointerY
    const left = start.corner.endsWith('-left')
    const top = start.corner.startsWith('top-')
    const requested = {
      width: left ? start.bounds.width - dx : start.bounds.width + dx,
      height: top ? start.bounds.height - dy : start.bounds.height + dy
    }
    const size = clampCodexExpandedSize(requested, start.display)
    if (!start.moved && size.width === start.bounds.width && size.height === start.bounds.height) return true
    const candidate = {
      x: left ? start.bounds.x + start.bounds.width - size.width : start.bounds.x,
      y: top ? start.bounds.y + start.bounds.height - size.height : start.bounds.y,
      ...size
    }
    const bounds = clampFloatBounds(candidate, start.display)
    if (!applyNativeBounds(bounds)) {
      observeCodexFloatResize('move', start, bounds, 'write-failed')
      cancelCodexFloatInteraction(true)
      return false
    }
    let actual = null
    try { actual = codexFloatWindow.getBounds() } catch {}
    if (!actual || !['width', 'height'].every((key) => Number.isFinite(actual[key]))) {
      observeCodexFloatResize('move', start, bounds, 'write-failed')
      cancelCodexFloatInteraction(true)
      return false
    }
    const moved = actual.width !== start.bounds.width || actual.height !== start.bounds.height
    const firstMove = moved && !start.moved
    start.moved = start.moved || moved
    if (firstMove) observeCodexFloatResize('move', start, bounds, 'applied')
    pushCodexFloatState()
    return true
  }

  function installCodexFloatIpc() {
    const ipc = electronIpcRenderer()
    if (!ipc || typeof ipc.on !== 'function') return
    ipc.on(CODEX_FLOAT_CHANNELS.expansion, (_event, payload) => {
      const source = record(payload)
      const expanded = source.expanded === true
      if (process.platform === 'win32') {
        codexFloatExpansionRequestId = Number.isSafeInteger(source.requestId) && source.requestId > 0 ? source.requestId : 0
        runtimeDiagnostics.record({
          level: 'info', scope: 'float-geometry', event: 'expansion-request',
          outcome: codexFloatResize || codexFloatDrag ? 'ignored-interaction' : 'received',
          details: {
            requestId: codexFloatExpansionRequestId, windowGeneration: codexFloatWindowGeneration,
            expanded, previousExpanded: codexFloatExpanded,
            dragging: Boolean(codexFloatDrag), resizing: Boolean(codexFloatResize), alive: codexFloatAlive()
          }
        })
      }
      if (codexFloatResize || codexFloatDrag) return
      try {
        beginCodexFloatTransition(expanded, source.pinned === true)
      } catch (error) {
        if (process.platform === 'win32') runtimeDiagnostics.record({
          level: 'error', scope: 'float-geometry', event: 'expansion', outcome: 'failed', code: 'native-call-failed',
          details: {
            requestId: codexFloatExpansionRequestId, windowGeneration: codexFloatWindowGeneration,
            expanded, errorName: ['Error', 'TypeError', 'RangeError'].includes(error?.name) ? error.name : 'Error'
          }
        })
      }
    })
    ipc.on(CODEX_FLOAT_CHANNELS.mousePassthrough, (_event, payload) => {
      if (!usesParkedFloat()) return
      codexFloatPointerOverCompact = record(payload).enabled !== true
      syncCodexFloatPassthrough()
    })
    ipc.on(CODEX_FLOAT_CHANNELS.presentationReady, (_event, payload) => {
      const source = record(payload)
      if (!codexFloatAlive() || source.windowGeneration !== codexFloatWindowGeneration
        || source.id !== codexFloatPresentationId || codexFloatTransition
        || source.id <= codexFloatPresentedId && (!codexFloatExpanded || source.packageRevision === codexFloatPresentedTaskRevision)) return
      const latest = companionTaskKernel?.getLatest?.() || companionTaskKernel?.getPackage?.() || codexFloatSnapshot?.taskSnapshot
      const latestRevision = codexFloatTaskPackageRevision(latest)
      if (codexFloatExpanded && source.packageRevision !== latestRevision) {
        pushCodexFloatTaskPackage(latest)
        pushCodexFloatState()
        return
      }
      codexFloatPresentedId = source.id
      codexFloatPresentedTaskRevision = codexFloatExpanded ? source.packageRevision : 0
      showPreparedCodexFloat()
      try { codexFloatWindow.webContents?.invalidate?.() } catch {}
    })
    ipc.on(CODEX_FLOAT_CHANNELS.transitionReady, (_event, payload) => {
      const source = record(payload)
      const transition = codexFloatTransition
      if (!transition || source.id !== transition.id || source.windowGeneration !== transition.windowGeneration
        || transition.windowGeneration !== codexFloatWindowGeneration || !codexFloatAlive() || codexFloatDrag || codexFloatResize) return
      if (transition.expanded) {
        const latest = companionTaskKernel?.getLatest?.() || companionTaskKernel?.getPackage?.() || codexFloatSnapshot?.taskSnapshot
        const latestRevision = codexFloatTaskPackageRevision(latest)
        if (source.presentationId !== codexFloatPresentationId || source.packageRevision !== latestRevision) {
          pushCodexFloatTaskPackage(latest)
          pushCodexFloatState()
          return
        }
      }
      clearTimeout(codexFloatTransitionTimer)
      codexFloatTransitionTimer = null
      let previousBounds
      const previousAnchor = { ...codexFloatAnchor }
      const previousEdge = codexFloatEdge
      const previousLayout = codexFloatRailLayout
      const previousExpanded = codexFloatExpanded
      try {
        previousBounds = codexFloatWindow.getBounds()
        if (!resizeCodexFloat(transition.expanded, false)) {
          throw new Error('float resize failed')
        }
        codexFloatPinned = transition.expanded && transition.pinned
        codexFloatStableTransitionId = transition.id
        codexFloatTransition = null
        pushCodexFloatState()
        if (transition.expanded && codexFloatPendingActivation) {
          const activation = codexFloatPendingActivation
          codexFloatPendingActivation = null
          try { codexFloatWindow.webContents.send(CODEX_FLOAT_CHANNELS.activate, activation) } catch {}
        }
      } catch {
        if (previousBounds && codexFloatAlive()) {
          try { codexFloatWindow.setBounds(previousBounds) } catch {}
        }
        codexFloatAnchor = previousAnchor
        codexFloatEdge = previousEdge
        codexFloatRailLayout = previousLayout
        codexFloatExpanded = previousExpanded
        cancelCodexFloatTransition()
      }
    })
    ipc.on(CODEX_FLOAT_CHANNELS.renderObserved, (_event, payload) => {
      if (process.platform !== 'win32') return
      const source = record(payload)
      codexFloatRendererObservation = {
        expanded: source.expanded === true,
        panelVisible: source.panelVisible === true,
        windowGeneration: Number.isSafeInteger(source.windowGeneration) ? source.windowGeneration : 0,
        geometrySequence: Number.isSafeInteger(source.geometrySequence) ? source.geometrySequence : 0
      }
      const size = (value) => Number.isFinite(value) && value >= 0 && value <= 100000 ? Math.round(value) : null
      const identity = (value) => Number.isSafeInteger(value) && value >= 0 ? value : null
      runtimeDiagnostics.record({
        level: 'info', scope: 'float-geometry', event: 'renderer-observed', outcome: 'observed',
        details: {
          expanded: source.expanded === true,
          panelPresent: source.panelPresent === true,
          compactPresent: source.compactPresent === true,
          panelVisible: source.panelVisible === true,
          intersectsViewport: source.intersectsViewport === true,
          documentVisible: source.documentVisible === true,
          panelOpacity: Number.isFinite(source.panelOpacity) ? source.panelOpacity : null,
          panelX: Number.isFinite(source.panelX) ? Math.round(source.panelX) : null,
          panelY: Number.isFinite(source.panelY) ? Math.round(source.panelY) : null,
          requestId: identity(source.requestId), geometrySequence: identity(source.geometrySequence),
          windowGeneration: identity(source.windowGeneration),
          hostExpanded: codexFloatExpanded,
          ...nativeFloatPresentation(codexFloatWindow),
          viewportWidth: size(source.viewportWidth), viewportHeight: size(source.viewportHeight),
          devicePixelRatio: Number.isFinite(source.devicePixelRatio) && source.devicePixelRatio > 0 && source.devicePixelRatio <= 16 ? source.devicePixelRatio : null,
          panelWidth: size(source.panelWidth), panelHeight: size(source.panelHeight)
        }
      })
    })
    ipc.on(CODEX_FLOAT_CHANNELS.interactionObserved, (_event, payload) => {
      if (process.platform !== 'win32') return
      const source = record(payload)
      if (!['compact-hover', 'expansion-intent', 'hover-leave'].includes(source.event)) return
      runtimeDiagnostics.record({
        level: 'info', scope: 'float-geometry', event: source.event,
        outcome: source.blocked === true ? 'blocked' : 'observed',
        details: {
          reason: ['touch', 'dragging', 'resizing', 'renderer-expanded', 'host-expanded', 'outside-zone', 'missing-surface', 'ready'].includes(source.reason) ? source.reason : '',
          expanded: source.expanded === true, hostExpanded: source.hostExpanded === true,
          nextExpanded: source.nextExpanded === true, upperZone: source.upperZone === true,
          windowGeneration: codexFloatWindowGeneration
        }
      })
    })
    ipc.on(CODEX_FLOAT_CHANNELS.returnFocus, () => {
      if (!codexFloatAlive()) return
      try {
        codexFloatWindow.hide()
        pushCodexFloatState()
      } catch {}
    })
    ipc.on(CODEX_FLOAT_CHANNELS.action, (_event, payload) => emitCodexFloatAction(record(payload).actionId, record(payload).args))
    ipc.on(CODEX_FLOAT_CHANNELS.taskPackageAck, (_event, payload) => {
      const source = record(payload)
      const sentRevision = Number(source.revision || source.sentRevision)
      const currentRevision = Number(source.currentRevision)
      const stage = source.stage
      if (!Number.isInteger(sentRevision) || sentRevision <= 0 || !Number.isInteger(currentRevision) || currentRevision < 0) return
      if (source.windowGeneration !== codexFloatWindowGeneration || !codexFloatSentTaskRevisions.has(sentRevision)) return
      const sampledAt = Number.isSafeInteger(source.sampledAt) && source.sampledAt > 0 ? source.sampledAt : 0
      const expansionId = Number.isSafeInteger(source.expansionId) && source.expansionId > 0 ? source.expansionId : 0
      const presentationDetails = {
        windowGeneration: codexFloatWindowGeneration,
        ...(sampledAt ? { sampledAt } : {}),
        ...(expansionId ? { expansionId } : {}),
        hostAssetId: runtimeBuild?.hostAssetId,
        rendererAssetId: runtimeBuild?.rendererAssetId,
        builtAt: runtimeBuild?.builtAt
      }
      const delivery = (outcome, revision, details, elapsed) => (recordTaskPresentation || runtimeDiagnostics.record)({
        level: elapsed > 250 ? 'info' : 'debug', scope: 'float-bridge', event: 'task-package-ack', outcome, count: revision, packageRevision: revision,
        ...(elapsed === undefined ? {} : { durationMs: elapsed, slowMs: 250 }),
        details: { ...presentationDetails, ...details }
      })
      if (stage === 'received') {
        delivery('received', sentRevision)
        return
      }
      if (stage === 'badges' || stage === 'frame') {
        const taskPackage = codexFloatSentPresentationPackages.get(sentRevision)
        if (!taskPackage || !sampledAt || !codexFloatAlive() || typeof recordTaskPresentation !== 'function'
          || !runtimeBuild?.builtAt || source.builtAt !== runtimeBuild.builtAt
          || source.hostAssetId !== runtimeBuild.hostAssetId || source.rendererAssetId !== runtimeBuild.rendererAssetId
          || !['visible', 'mismatch', 'unconfirmed', 'hidden'].includes(source.outcome)) return
        const native = nativeFloatPresentation(codexFloatWindow)
        let outcome = source.outcome
        if (!codexFloatWindowShown || native.nativeVisible === false || native.nativeOpacity === 0) outcome = 'hidden'
        else if (outcome === 'visible' && (native.nativeVisible !== true || native.nativeOpacity === null)) outcome = 'unconfirmed'
        if (stage === 'badges') {
          if (!['ball', 'card', 'rail'].includes(source.layout) || !source.counts || typeof source.counts !== 'object') return
          const counts = {}
          const expectedCounts = {}
          for (const key of ['active', 'input', 'unread']) {
            const actual = source.counts[key]
            const expected = taskPackage.views?.counts?.[key]
            if (actual !== null && (!Number.isSafeInteger(actual) || actual < 0)) return
            counts[key] = actual
            expectedCounts[key] = Number.isSafeInteger(expected) && expected >= 0 ? expected : null
          }
          if (outcome === 'visible') {
            if (Object.keys(counts).some(key => counts[key] === null || expectedCounts[key] === null)) outcome = 'unconfirmed'
            else if (Object.keys(counts).some(key => counts[key] !== expectedCounts[key])) outcome = 'mismatch'
          }
          recordTaskPresentation({
            level: outcome === 'mismatch' ? 'error' : 'info', scope: 'float-bridge',
            event: 'float-badges-presented', outcome, packageRevision: sentRevision,
            details: { ...presentationDetails, counts, expectedCounts, layout: source.layout }
          })
          return
        }
        if (!expansionId || !CODEX_FLOAT_TASK_TABS.has(source.tab)
          || typeof source.firstFrame !== 'boolean' || typeof source.completeRoster !== 'boolean'
          || !Number.isSafeInteger(source.renderedRevision) || source.renderedRevision < 0 || !Array.isArray(source.rows)) return
        let tasksByKey = codexFloatPresentationTasks.get(taskPackage)
        if (!tasksByKey) {
          tasksByKey = new Map(taskPackage.tasks.map(task => [task.key, task]))
          codexFloatPresentationTasks.set(taskPackage, tasksByKey)
        }
        let rowMismatch = source.renderedRevision !== sentRevision
        const rows = source.rows.slice(0, 40).flatMap((row) => {
          if (typeof row?.key !== 'string' || !row.key) return []
          const task = tasksByKey.get(row.key)
          const phase = CODEX_FLOAT_TASK_PHASES.has(row.phase) ? row.phase : ''
          const group = CODEX_FLOAT_TASK_GROUPS.has(row.group) ? row.group : ''
          const semanticRevision = Number.isSafeInteger(row.semanticRevision) && row.semanticRevision >= 0 ? row.semanticRevision : null
          if (!task || semanticRevision !== task.semanticRevision || phase !== task.phase
            || typeof row.group === 'string' && row.group !== group
            || !matchesVisibleTaskTab(taskPackage, task, source.tab, group)) rowMismatch = true
          return [{
            key: row.key, semanticRevision, phase, group,
            ...(typeof task?.provider === 'string' && task.provider ? { provider: task.provider } : {})
          }]
        })
        if (rows.length !== source.rows.length || new Set(rows.map(row => row.key)).size !== rows.length) rowMismatch = true
        const expectedKeys = source.tab === 'dynamic'
          ? Object.values(taskPackage.views?.groups || {}).flat()
          : source.tab === 'completed'
            ? taskPackage.tasks.filter(task => !task.hidden && !task.paused && task.phase === 'completed').map(task => task.key)
            : source.tab === 'hidden'
              ? taskPackage.tasks.filter(task => task.hidden || task.paused).map(task => task.key) : null
        const completeRoster = source.completeRoster && Array.isArray(expectedKeys)
        if (completeRoster && (expectedKeys.length !== rows.length
          || expectedKeys.some(key => !rows.some(row => row.key === key)))) rowMismatch = true
        if (outcome !== 'hidden' && rowMismatch) outcome = 'mismatch'
        recordTaskPresentation({
          level: outcome === 'mismatch' ? 'error' : 'info', scope: 'float-bridge',
          event: 'float-frame-presented', outcome, packageRevision: sentRevision,
          details: {
            ...presentationDetails, firstFrame: source.firstFrame, tab: source.tab, completeRoster,
            renderedRevision: source.renderedRevision, rows
          }
        })
        return
      }
      if (stage === 'visible') {
        const taskPackage = codexFloatSentPresentationPackages.get(sentRevision)
        if (!taskPackage || currentRevision !== sentRevision || currentRevision < codexFloatVisibleRevision
          || !codexFloatAlive() || !codexFloatWindowShown || !codexFloatExpanded || codexFloatTransition
          || !runtimeBuild?.builtAt || source.builtAt !== runtimeBuild.builtAt
          || source.hostAssetId !== runtimeBuild.hostAssetId || source.rendererAssetId !== runtimeBuild.rendererAssetId
          || !CODEX_FLOAT_TASK_TABS.has(source.tab) || !Array.isArray(source.keys)) return
        const { nativeVisible, nativeOpacity } = nativeFloatPresentation(codexFloatWindow)
        if (nativeVisible === false || nativeOpacity === 0) return
        if (codexFloatVisibleRevision !== sentRevision || codexFloatVisibleTab !== source.tab
          || expansionId && codexFloatVisibleExpansionId !== expansionId) {
          codexFloatVisibleRevision = sentRevision
          codexFloatVisibleExpansionId = expansionId
          codexFloatVisibleTab = source.tab
          codexFloatVisibleDeferredSampled = source.firstFrame === false
          codexFloatSemanticMismatches.clear()
          codexFloatUnreportedRows = new Map(taskPackage.tasks.map(task => [task.key, { task, partial: false }]))
        } else if (source.firstFrame === false && !codexFloatVisibleDeferredSampled) {
          codexFloatVisibleDeferredSampled = true
          codexFloatSemanticMismatches.clear()
          codexFloatUnreportedRows = new Map(taskPackage.tasks.map(task => [task.key, { task, partial: false }]))
        }
        const reportedRows = Array.isArray(source.rows) && source.rows.length
          ? source.rows
          : source.keys.map((key) => ({ key, semanticRevision: null }))
        const reportedKeys = new Set(source.keys)
        for (const row of reportedRows.slice(0, 40)) {
          const key = typeof row?.key === 'string' ? row.key : ''
          const pending = reportedKeys.has(key) ? codexFloatUnreportedRows.get(key) : undefined
          if (!pending) continue
          const { task } = pending
          const observedRevision = Number.isInteger(row.semanticRevision) ? row.semanticRevision : null
          const observedPhase = CODEX_FLOAT_TASK_PHASES.has(row.phase) ? row.phase : ''
          const observedGroup = CODEX_FLOAT_TASK_GROUPS.has(row.group) ? row.group : ''
          const expectedGroup = CODEX_FLOAT_TASK_GROUPS.has(task.dynamicGroup) ? task.dynamicGroup : ''
          const observedPinSource = row.pinSource === 'none' || row.pinSource === 'local' || row.pinSource === 'native' ? row.pinSource : null
          const observedPinned = typeof row.pinned === 'boolean' ? row.pinned : null
          const observedContinue = typeof row.continueTask === 'boolean' ? row.continueTask : null
          const expectedContinue = task.capabilities?.continueTask === true
          const observedReply = typeof row.pendingReply === 'boolean' ? row.pendingReply : null
          const expectedReply = task.provider === 'codex' && task.phase === 'running' && task.pendingReply === true
          const expectedPin = expectedVisiblePin(task)
          const pinMismatch = Boolean(expectedPin) && (observedPinSource !== null || observedPinned !== null) && (
            (observedPinSource !== null && observedPinSource !== expectedPin.pinSource)
            || (observedPinned !== null && observedPinned !== expectedPin.pinned)
          )
          const continueMismatch = observedContinue !== null && observedContinue !== expectedContinue
          const rowDetails = {
            tab: source.tab,
            ...(expectedReply || observedReply ? { expectedPendingReply: expectedReply } : {}),
            ...(observedReply !== null && (expectedReply || observedReply) ? { pendingReply: observedReply } : {}),
            ...(observedGroup ? { group: observedGroup, expectedGroup } : {}),
            ...(observedPinSource === null ? {} : { pinSource: observedPinSource }),
            ...(expectedPin ? { expectedPinSource: expectedPin.pinSource, expectedPinned: expectedPin.pinned } : {}),
            ...(observedPinned === null ? {} : { pinned: observedPinned }),
            ...(observedContinue === null ? {} : { continueTask: observedContinue, expectedContinueTask: expectedContinue })
          }
          if (observedRevision !== task.semanticRevision || observedPhase !== task.phase || pinMismatch || continueMismatch
            || observedReply !== null && observedReply !== expectedReply
            || typeof row.group === 'string' && row.group !== observedGroup
            || !matchesVisibleTaskTab(taskPackage, task, source.tab, observedGroup)) {
            const signature = `${observedPhase}:${observedRevision}:${observedGroup}:${observedPinSource}:${observedPinned}:${observedContinue}:${observedReply}`
            if (codexFloatSemanticMismatches.get(key) === signature) continue
            codexFloatSemanticMismatches.set(key, signature)
            recordTaskPresentation({
              level: 'error', scope: 'float-bridge', event: 'float-task-presented', outcome: 'mismatch',
              provider: typeof task.provider === 'string' && task.provider ? task.provider : 'codex', taskRef: task.key, phase: observedPhase,
              packageRevision: sentRevision, details: {
                ...presentationDetails, ...(typeof source.firstFrame === 'boolean' ? { firstFrame: source.firstFrame } : {}),
                expectedPhase: task.phase, semanticRevision: observedRevision, expectedSemanticRevision: task.semanticRevision,
                ...rowDetails
              }
            })
            continue
          }
          const pinPending = Boolean(expectedPin) && (observedPinSource === null || observedPinned === null)
          const continuePending = observedContinue === null
          const replyPending = expectedReply && observedReply === null
          if (!pinPending && !continuePending && !replyPending) codexFloatUnreportedRows.delete(key)
          else if (pending.partial && pending.continuePending === continuePending && pending.replyPending === replyPending) continue
          else {
            pending.partial = true
            pending.continuePending = continuePending
            pending.replyPending = replyPending
          }
          recordTaskPresentation({
            level: 'info', scope: 'float-bridge', event: 'float-task-presented', outcome: 'visible',
            provider: typeof task.provider === 'string' && task.provider ? task.provider : 'codex', taskRef: task.key, phase: observedPhase, turnStartedAt: task.turnStartedAt,
            packageRevision: sentRevision, details: {
              ...presentationDetails, ...(typeof source.firstFrame === 'boolean' ? { firstFrame: source.firstFrame } : {}),
              complete: taskPackage.complete, codexHealth: taskPackage.providerHealth?.codex?.status,
              semanticRevision: task.semanticRevision,
              ...rowDetails
            }
          })
        }
        return
      }
      if (stage === 'applied') {
        if (sentRevision > codexFloatTaskLastSentRevision || currentRevision < sentRevision) return
        for (const earlier of codexFloatSentTaskRevisions) {
          if (earlier > codexFloatTaskAppliedRevision && earlier < sentRevision) delivery('superseded', earlier, { packageRevision: sentRevision })
        }
        const clearsPending = codexFloatTaskPendingRevision > 0 && sentRevision >= codexFloatTaskPendingRevision
        codexFloatTaskAppliedRevision = Math.max(codexFloatTaskAppliedRevision, sentRevision)
        companionTaskKernel?.acknowledge?.({ consumer: 'float', revision: sentRevision })
        const native = nativeFloatPresentation(codexFloatWindow)
        const appliedPackage = codexFloatSentPresentationPackages.get(sentRevision)
        const presentation = !appliedPackage ? 'rows-unavailable' : !appliedPackage.tasks.length ? 'empty'
          : !codexFloatWindowShown || native.nativeVisible === false || native.nativeOpacity === 0 ? 'background'
          : codexFloatExpanded ? 'expanded' : 'folded'
        if (clearsPending) {
          const elapsed = codexFloatTaskPendingStartedAt ? Date.now() - codexFloatTaskPendingStartedAt : 0
          clearCodexFloatTaskAckTimer()
          codexFloatTaskPendingRevision = 0
          codexFloatTaskSendAttempts = 0
          codexFloatTaskPendingStartedAt = 0
          delivery('applied', sentRevision, { presentation }, elapsed)
        } else delivery('applied', sentRevision, { presentation })
        return
      }
      if (stage !== 'rejected') return
      if (source.reason === 'older-revision' && currentRevision >= sentRevision) {
        delivery('older-revision', sentRevision, { packageRevision: currentRevision })
        const hostRevision = Number(
          companionTaskKernel?.getLatest?.()?.packageRevision
          || companionTaskKernel?.getPackage?.()?.packageRevision
          || sentRevision
        )
        if (currentRevision > hostRevision) {
          requestCodexFloatRecreate('task-revision-desync')
          return
        }
        return
      }
      runtimeDiagnostics.record({
        scope: 'float-bridge',
        event: 'task-package-ack',
        outcome: 'rejected',
        code: ['identity-mismatch', 'invalid-payload'].includes(source.reason) ? source.reason : 'invalid-ack',
        level: 'error',
        count: sentRevision
      })
      if (source.reason === 'identity-mismatch' || source.reason === 'invalid-payload') requestCodexFloatRecreate(`task-package-${source.reason}`)
    })
    ipc.on(CODEX_FLOAT_CHANNELS.threadCreate, async (_event, payload) => {
      const source = record(payload)
      const requestId = typeof source.requestId === 'string' && /^ftr_[A-Za-z0-9_-]{6,80}$/.test(source.requestId) ? source.requestId : ''
      if (!requestId) return
      const result = await createCodexThread(source.request)
      if (!codexFloatAlive()) return
      try { codexFloatWindow.webContents.send(CODEX_FLOAT_CHANNELS.threadCreateResult, { requestId, result }) } catch {}
    })
    ipc.on(CODEX_FLOAT_CHANNELS.blankOpen, async (_event, payload) => {
      const source = record(payload)
      const requestId = typeof source.requestId === 'string' && /^ftr_[A-Za-z0-9_-]{6,80}$/.test(source.requestId) ? source.requestId : ''
      if (!requestId) return
      const result = await openCodexBlank()
      if (!codexFloatAlive()) return
      try { codexFloatWindow.webContents.send(CODEX_FLOAT_CHANNELS.blankOpenResult, { requestId, result }) } catch {}
    })
    ipc.on(CODEX_FLOAT_CHANNELS.copyText, async (_event, payload) => {
      const source = record(payload)
      const requestId = typeof source.requestId === 'string' && /^ftr_[A-Za-z0-9_-]{6,80}$/.test(source.requestId) ? source.requestId : ''
      const text = typeof source.text === 'string' && source.text.length <= 50_000 ? source.text : ''
      if (!requestId || !text.trim()) return
      const copied = await copyText(text)
      if (!codexFloatAlive()) return
      try { codexFloatWindow.webContents.send(CODEX_FLOAT_CHANNELS.copyTextResult, { requestId, result: copied }) } catch {}
    })
    ipc.on(CODEX_FLOAT_CHANNELS.threadOpen, async (_event, payload) => {
      const source = record(payload)
      const requestId = typeof source.requestId === 'string' && /^ftr_[A-Za-z0-9_-]{6,80}$/.test(source.requestId) ? source.requestId : ''
      const actionAlias = typeof source.actionAlias === 'string' ? source.actionAlias : ''
      if (!requestId) return
      const result = await openCodexThread(actionAlias)
      if (!codexFloatAlive()) return
      try { codexFloatWindow.webContents.send(CODEX_FLOAT_CHANNELS.threadOpenResult, { requestId, result }) } catch {}
    })
    ipc.on(CODEX_FLOAT_CHANNELS.dragStart, (_event, payload) => {
      if (codexFloatDrag || codexFloatResize || !codexFloatAlive() || !codexFloatAnchor) return
      const point = record(payload)
      if (!Number.isFinite(point.screenX) || !Number.isFinite(point.screenY)) return
      cancelCodexFloatTransition()
      codexFloatDrag = {
        interactionId: codexFloatInteractionId(point.interactionId, `legacy-drag-${Date.now()}`),
        pointerX: point.screenX, pointerY: point.screenY,
        bounds: codexFloatWindow.getBounds(), anchor: { ...codexFloatAnchor },
        edge: codexFloatEdge, displayId: codexFloatPositionDisplayId,
        expanded: codexFloatExpanded, pinned: codexFloatPinned, moved: false
      }
      // Native resize during an active press can release Chromium's pointer
      // capture. Hide the edge preview, but retain the native viewport until up.
      if (isEdgeFloat()) codexFloatExpanded = false
      runtimeDiagnostics.record({ scope: 'float-drag', event: 'start', outcome: 'accepted', level: 'info' })
      syncCodexFloatPassthrough()
      armCodexFloatInteractionTimeout()
      pushCodexFloatState()
    })
    ipc.on(CODEX_FLOAT_CHANNELS.dragMove, (_event, payload) => {
      if (!sameCodexFloatInteraction(codexFloatDrag, payload) || !codexFloatAlive()) return
      const point = record(payload)
      if (!Number.isFinite(point.screenX) || !Number.isFinite(point.screenY)) return
      const dx = point.screenX - codexFloatDrag.pointerX
      const dy = point.screenY - codexFloatDrag.pointerY
      if (!codexFloatDrag.moved && Math.hypot(dx, dy) < 5) return
      const display = floatDisplayForPoint({ x: point.screenX, y: point.screenY })
      const start = codexFloatDrag
      let stage = 'write'
      try {
        // PointerEvent screen coordinates can be fractional DIP. Electron's
        // Rectangle contract requires integers, including after subtraction.
        const target = { ...start.bounds, x: Math.round(start.bounds.x + dx), y: Math.round(start.bounds.y + dy) }
        codexFloatWindow.setBounds(target)
        stage = 'read'
        const actual = codexFloatWindow.getBounds()
        stage = 'readback'
        if (!actual || !['x', 'y', 'width', 'height'].every((key) => Number.isFinite(actual[key]))) throw new TypeError('Invalid native bounds')
        const parkedCompact = process.platform === 'darwin' && usesParkedFloat() && !start.expanded
        const anchorOffsetY = start.anchor.y - start.bounds.y
        // When macOS holds the native window at the menu bar, consume the
        // remaining upward movement inside the parked viewport.
        const anchorY = parkedCompact && actual.y > target.y
          ? Math.max(actual.y, target.y + anchorOffsetY)
          : actual.y + anchorOffsetY
        codexFloatAnchor = { ...start.anchor, x: start.anchor.x + actual.x - start.bounds.x, y: anchorY }
        codexFloatPositionDisplayId = String(display.id)
        start.intent = { dx, dy }
        if (isEdgeFloat() && codexFloatRailLayout) codexFloatRailLayout = { ...codexFloatRailLayout, bounds: actual }
        const nativeMoved = actual.x !== start.bounds.x || actual.y !== start.bounds.y
        const moved = nativeMoved || (parkedCompact && anchorY !== start.anchor.y)
        if (moved && !start.moved) runtimeDiagnostics.record({ scope: 'float-drag', event: 'move', outcome: nativeMoved ? 'native-moved' : 'anchor-moved', level: 'info' })
        codexFloatDrag.moved = moved
        start.lastErrorStage = ''
      } catch (error) {
        // One classified failure per stage/gesture; never flood logs with every
        // pointer frame or retain raw native messages/coordinates.
        if (start.lastErrorStage !== stage) {
          const errorName = ['Error', 'TypeError', 'RangeError'].includes(error?.name) ? error.name : 'Error'
          const message = String(error?.message || '')
          const reason = /integer|conversion|argument/i.test(message) ? 'invalid-native-argument' : /not a function/i.test(message) ? 'method-unavailable' : 'native-call-failed'
          runtimeDiagnostics.record({ scope: 'float-geometry', event: 'drag-move', outcome: 'failed', code: `${stage}-bounds-failed`, level: 'error', details: { stage, errorName, reason } })
          start.lastErrorStage = stage
        }
      }
      armCodexFloatInteractionTimeout()
      pushCodexFloatState()
    })
    ipc.on(CODEX_FLOAT_CHANNELS.dragEnd, (_event, payload) => {
      if (!sameCodexFloatInteraction(codexFloatDrag, payload) || !codexFloatAlive()) return
      clearCodexFloatInteractionTimer()
      const start = codexFloatDrag
      if (start.moved && (codexFloatAnchor.x !== start.anchor.x || codexFloatAnchor.y !== start.anchor.y)) {
        // Moving never docks to an edge and never changes display style.
        // Commit only after a successful native write and actual-bounds readback.
        if (!applyCollapsedAnchor(true)) {
          cancelCodexFloatInteraction(true)
          return
        }
        const actualDisplay = floatDisplayForPoint({ x: codexFloatAnchor.x + codexFloatAnchor.width / 2, y: codexFloatAnchor.y + codexFloatAnchor.height / 2 })
        codexFloatPositionDisplayId = String(actualDisplay.id)
        // Finish the gesture before the settings action can synchronously sync.
        codexFloatDrag = null
        persistFloatAnchor(actualDisplay, 'free')
        runtimeDiagnostics.record({ scope: 'float-drag', event: 'end', outcome: 'saved', level: 'info', details: { edge: codexFloatEdge, style: codexFloatSnapshot?.style || '', placed: 'free' } })
      } else {
        codexFloatAnchor = start.anchor
        codexFloatEdge = start.edge
        codexFloatPositionDisplayId = start.displayId
        applyCollapsedAnchor()
      }
      codexFloatDrag = null
      codexFloatPinned = start.pinned
      if (start.pinned || (!isEdgeFloat() && start.expanded)) resizeCodexFloat(true, false)
      syncCodexFloatPassthrough()
      applyCodexFloatWorkspaceVisibility()
      pushCodexFloatState()
    })
    ipc.on(CODEX_FLOAT_CHANNELS.resizeStart, (_event, payload) => {
      if (isEdgeFloat() || !codexFloatExpanded || codexFloatDrag || codexFloatResize || !codexFloatAlive() || typeof codexFloatWindow.getBounds !== 'function') return
      const point = record(payload)
      if (!Number.isFinite(point.screenX) || !Number.isFinite(point.screenY) || !validCodexResizeCorner(point.corner)) return
      const viewportBounds = codexFloatWindow.getBounds()
      const bounds = usesParkedFloat() ? parkedFloatLayout().panel : viewportBounds
      const display = floatDisplayForPoint({ x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 })
      const expectedCorner = codexFloatResizeCorner(bounds, display, codexFloatEdge)
      if (point.corner !== expectedCorner) return
      cancelCodexFloatTransition()
      codexFloatResize = {
        interactionId: codexFloatInteractionId(point.interactionId, `legacy-resize-${Date.now()}`),
        pointerX: point.screenX,
        pointerY: point.screenY,
        bounds: { ...bounds },
        viewportBounds: { ...viewportBounds },
        moved: false,
        receivedMove: false,
        display,
        displayId: String(display.id || ''),
        edge: codexFloatEdge,
        corner: point.corner
      }
      observeCodexFloatResize('start', codexFloatResize, bounds, 'accepted')
      syncCodexFloatPassthrough()
      armCodexFloatInteractionTimeout()
      pushCodexFloatState()
    })
    ipc.on(CODEX_FLOAT_CHANNELS.resizeMove, (_event, payload) => {
      const point = record(payload)
      if (!sameCodexFloatInteraction(codexFloatResize, point)) return
      moveCodexFloatResize(point.screenX, point.screenY)
      if (codexFloatResize) armCodexFloatInteractionTimeout()
    })
    ipc.on(CODEX_FLOAT_CHANNELS.resizeEnd, (_event, payload) => {
      if (!sameCodexFloatInteraction(codexFloatResize, payload) || !codexFloatAlive() || typeof codexFloatWindow.getBounds !== 'function') return
      clearCodexFloatInteractionTimer()
      const resize = codexFloatResize
      let bounds = null
      try { bounds = codexFloatWindow.getBounds() } catch {}
      if (!bounds || !['width', 'height'].every((key) => Number.isFinite(bounds[key]) && bounds[key] > 0)) {
        observeCodexFloatResize('end', resize, null, 'write-failed')
        cancelCodexFloatInteraction(true)
        return
      }
      codexFloatResize = null
      if (!resize.moved || bounds.width === resize.bounds.width && bounds.height === resize.bounds.height) {
        if (usesParkedFloat() && resize.moved && !restoreCodexFloatBounds(resize.viewportBounds)) {
          observeCodexFloatResize('end', resize, resize.viewportBounds, 'write-failed')
          return
        }
        observeCodexFloatResize('end', resize, null, resize.receivedMove ? 'unchanged' : 'no-move-received')
        if (syncCodexFloatPassthrough()) {
          confirmCodexFloatGeometry()
          pushCodexFloatState()
        }
        return
      }
      const expandedSize = { displayId: resize.displayId, width: bounds.width, height: bounds.height, updatedAt: Date.now() }
      codexFloatExpandedSizes = normalizeCodexExpandedSizes([...codexFloatExpandedSizes, expandedSize])
      emitCodexFloatAction('codex.float.geometry.save', {
        position: codexFloatPreferredPosition,
        expandedSize
      })
      if (usesParkedFloat() && !resizeCodexFloat(true, false)) {
        observeCodexFloatResize('end', resize, expandedSize, 'write-failed')
        scheduleCodexFloatGeometryRecovery('float-resize-end-failed')
        return
      }
      if (!syncCodexFloatPassthrough()) {
        observeCodexFloatResize('end', resize, expandedSize, 'write-failed')
        scheduleCodexFloatGeometryRecovery('float-resize-end-failed')
        return
      }
      confirmCodexFloatGeometry()
      observeCodexFloatResize('end', resize, expandedSize, 'saved')
      pushCodexFloatState()
    })
    ipc.on(CODEX_FLOAT_CHANNELS.resizeCancel, (_event, payload) => {
      if (!sameCodexFloatInteraction(codexFloatResize, payload) || !codexFloatAlive()) return
      clearCodexFloatInteractionTimer()
      cancelCodexFloatInteraction(true)
    })
    ipc.on(CODEX_FLOAT_CHANNELS.interactionCancel, () => cancelCodexFloatInteraction(true))
    ipc.on(CODEX_FLOAT_CHANNELS.recreate, (_event, payload) => {
      const code = record(payload).code
      const safe = typeof code === 'string' && /^[A-Za-z0-9:_-]{1,80}$/.test(code) ? code : 'request'
      requestCodexFloatRecreate(`float-${safe}`)
    })
    ipc.on(CODEX_FLOAT_CHANNELS.heartbeat, (_event, payload) => {
      if (!codexFloatAlive()) {
        closeExistingCodexFloatWindows(null)
        return
      }
      const source = record(payload)
      const sequence = Number.isInteger(source.sequence) && source.sequence > 0 ? source.sequence : 0
      codexFloatLastHeartbeatAt = Date.now()
      if (codexFloatRecoveryDeadline) {
        runtimeDiagnostics.record({
          level: 'info',
          scope: 'float-health',
          event: 'recovery-window',
          outcome: 'recovered',
          durationMs: Math.max(0, CODEX_FLOAT_RECOVERY_MS - Math.max(0, codexFloatRecoveryDeadline - codexFloatLastHeartbeatAt))
        })
        codexFloatRecoveryDeadline = 0
        codexFloatRecoveryReported = false
      }
      try {
        codexFloatWindow.webContents.send(CODEX_FLOAT_CHANNELS.heartbeatAck, { sequence, receivedAt: codexFloatLastHeartbeatAt })
      } catch {}
    })
  }

  // Kill is a process boundary: clear desired visibility and the health
  // timer with the window. Ordinary hide (mainHide/pluginOut without kill)
  // must not tear down a float the last sync asked to keep -- a renderer
  // remount may call close() without clearing that intent; only
  // sync({visible:false}) or kill may clear it.
  function handleHostVisibility(isKill) {
    if (isKill) {
      if (codexFloatHealthTimer) clearTimeout(codexFloatHealthTimer)
      codexFloatHealthTimer = null
      codexFloatPersistent = false
      closeCodexFloat()
      return
    }
    if (!codexFloatPersistent) closeCodexFloat()
  }

  if (companionTaskKernel?.onPackage) {
    companionTaskKernel.onPackage((taskPackage) => {
      if (!codexFloatSnapshot || typeof codexFloatSnapshot !== 'object') return
      codexFloatSnapshot = { ...codexFloatSnapshot, taskSnapshot: taskPackage }
      pushCodexFloatTaskPackage(taskPackage)
    })
  }

  closeExistingCodexFloatWindows(null)
  installCodexFloatIpc()
  scheduleCodexFloatHealthCheck()

  return {
    revision: CODEX_FLOAT_BRIDGE_REVISION,
    sync: syncCodexFloat,
    activate: activateCodexFloat,
    diagnostics: getCodexFloatWorkspaceDiagnostics,
    setCrossDesktopPin: setCodexFloatCrossDesktopPin,
    resetGeometry: resetCodexFloatGeometry,
    close() {
      // Destroy the child window only. Desired visibility stays owned by
      // sync({ visible }) so a mainHide remount's close() cannot make the
      // following handleHostVisibility(false) treat an enabled float as
      // disposable.
      closeCodexFloat()
    },
    onAction(listener) {
      if (typeof listener !== 'function') return () => {}
      codexFloatActionListeners.add(listener)
      return () => codexFloatActionListeners.delete(listener)
    },
    handleHostVisibility,
    handlePluginEnter,
    // Test-only escape hatch, mirrors the entry's former
    // `window.__codexFloatGeometry` hook -- exposes internal geometry and
    // interaction helpers that have no public IPC-facing method of their own.
    __internal: {
      codexFloatDesiredSize,
      codexFloatExpandedHeight,
      codexFloatCollapsedSize,
      resizeFloatBounds,
      snapFloatBounds,
      moveCodexFloatResize,
      reconcileFloatDisplays
    }
  }
}

module.exports = {
  CODEX_FLOAT_BRIDGE_REVISION,
  CODEX_FLOAT_CHANNELS,
  createCodexFloatBridge
}
