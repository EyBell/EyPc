import { Buffer } from 'node:buffer'
import crypto from 'node:crypto'
import { execFile, spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import vm from 'node:vm'
import { afterEach, describe, expect, it, vi } from 'vitest'

const nodeRequire = createRequire(import.meta.url)

interface Rect {
  x: number
  y: number
  width: number
  height: number
}

const floatBridgeSentByIpc = new WeakMap<Map<string, (...args: unknown[]) => void>, Array<{ channel: string; payload: any }>>()

interface FloatProtocolState {
  latestTaskRevision?: number
  presentationId?: number
  windowGeneration?: number
  transition?: { id?: number; phase?: string }
}

function latestFloatProtocolState(ipcHandlers: Map<string, (...args: unknown[]) => void>) {
  return floatBridgeSentByIpc.get(ipcHandlers)?.filter((item) => item.channel === 'eypc-float:state').at(-1)?.payload as FloatProtocolState | undefined
}

function acknowledgeFloatPresentation(ipcHandlers: Map<string, (...args: unknown[]) => void>) {
  const state = latestFloatProtocolState(ipcHandlers)
  const presentationId = state?.presentationId
  const windowGeneration = state?.windowGeneration
  if (!Number.isInteger(presentationId) || !Number.isInteger(windowGeneration)) return
  ipcHandlers.get('eypc-float:presentation-ready')?.({}, { id: presentationId, windowGeneration, packageRevision: state?.latestTaskRevision })
}

function acknowledgeFloatTransition(ipcHandlers: Map<string, (...args: unknown[]) => void>) {
  const state = latestFloatProtocolState(ipcHandlers)
  const transition = state?.transition
  const windowGeneration = state?.windowGeneration
  if (!transition || (transition.phase !== 'expanding' && transition.phase !== 'collapsing')) return
  if (!Number.isInteger(transition.id) || !Number.isInteger(windowGeneration)) return
  ipcHandlers.get('eypc-float:transition-ready')?.({}, {
    id: transition.id, windowGeneration, presentationId: state?.presentationId, packageRevision: state?.latestTaskRevision
  })
}

const TEST_RUNTIME_IDENTITY = {
  revision: 'runtime-identity-v2',
  artifactState: 'artifact-ready',
  builtAt: '2026-11-23T02:00:00.000Z',
  hostAssetId: 'host-test-current',
  rendererAssetId: 'renderer-test-current',
  kernelRevision: 'companion-task-kernel-v7',
  registryRevision: 'companion-provider-registry-v1',
  topologyRevision: 'companion-task-topology-v2',
  taskPackageRevision: 'companion-task-snapshot-v7',
  commandRevision: 'companion-task-command-v1',
  subscribeRevision: 'companion-task-subscribe-v1',
  ackRevision: 'companion-task-ack-v2'
}

afterEach(() => vi.useRealTimers())

interface FloatSnapshot {
  version?: 1 | 2
  baseRevision?: number
  style: 'water' | 'card' | 'edge'
  conversationInboxEnabled: boolean
  expandedFields: string[]
  quota: Record<string, unknown>
  conversations: { ongoing: unknown[]; stopped?: unknown[]; completedUnread: unknown[]; completed: unknown[]; hidden: unknown[]; pending: unknown[] }
  taskSnapshot?: Record<string, any>
}

function companionTask(revision: number, overrides: Record<string, unknown> = {}) {
  return {
    key: 'float-task-a',
    provider: 'codex',
    kind: 'codex-thread',
    phase: 'running',
    cycleTier: 'none',
    dynamicGroup: 'none',
    actionAlias: 'ct_float_task_a_1234567890',
    revisionAt: 10_000 + revision,
    membershipRevision: 10_000 + revision,
    phaseRevision: 10_000 + revision,
    unreadRevision: 10_000 + revision,
    visibilityRevision: 10_000 + revision,
    statusEnteredAt: 10_000 + revision,
    lastQuestionAt: 10_000 + revision,
    displayOrder: 0,
    cycleOrder: 0,
    attentionOrder: 0,
    hidden: false,
    unread: false,
    unreadKnown: true,
    planImplementation: false,
    planReady: false,
    planLifecycleRevision: 0,
    paused: false,
    turnMode: 'unknown',
    idleConfirmed: false,
    localPin: false,
    dynamicEligible: true,
    capabilities: { open: true, archive: false, pause: false, resume: false, executePlan: false },
    ...overrides
  }
}

function companionDraft(revision: number, taskOverrides: Record<string, unknown> = {}) {
  const task = companionTask(revision, taskOverrides)
  return {
    schema: 'companion-task-evidence-draft-v7',
    producer: 'host-evidence',
    sourceTaskStateRevision: 'task-state-v12',
    draftRevision: revision,
    acceptedAt: 10_000 + revision,
    enabled: true,
    providers: { codex: true, claude: false, cursor: false },
    complete: true,
    focusedKey: '',
    sourceGenerations: { codex: revision, claude: 0, cursor: 0 },
    sourceLaneGenerations: {
      codex: { membership: revision, activity: revision, interaction: revision, unread: revision, planArtifact: revision, metadata: revision, topology: revision },
      claude: { membership: 0, activity: 0, interaction: 0, unread: 0, planArtifact: 0, metadata: 0, topology: 0 },
      cursor: { membership: 0, activity: 0, interaction: 0, unread: 0, planArtifact: 0, metadata: 0, topology: 0 }
    },
    providerHealth: {
      codex: { status: 'ready', generation: revision, errorCode: '' },
      claude: { status: 'disabled', generation: 0, errorCode: '' },
      cursor: { status: 'disabled', generation: 0, errorCode: '' }
    },
    tasks: [],
    evidenceBatches: {
      codex: {
        revision: 'companion-provider-evidence-batch-v3',
        provider: 'codex',
        channels: Object.fromEntries(['membership', 'activity', 'interaction', 'unread', 'planArtifact', 'metadata', 'topology'].map((channel) => [channel, {
          mode: 'delta', complete: false, generation: revision, removedKeys: []
        }])),
        nodes: [{
          key: task.key,
          provider: 'codex',
          family: `codex:${task.key}`,
          role: 'root',
          membership: 'present',
          activity: {
            kind: task.phase === 'waiting-input' ? 'turn-completed' : 'turn-running',
            causalKey: `turn:${revision}`,
            sequence: revision,
            exact: true,
            observedAt: 10_000 + revision,
            statusEnteredAt: task.statusEnteredAt,
            turnStartedAt: task.lastQuestionAt,
            terminalAt: 0
          },
          unread: { known: true, value: false, sequence: revision },
          planArtifact: { revision: 'companion-plan-artifact-v1', state: 'unknown', sequence: 0, actionable: false, reason: '' },
          metadata: { ...task, partial: false },
          capabilities: ['open'],
          standaloneEligible: true,
          error: false
        }],
        interactions: task.phase === 'waiting-input' ? [{
          revision: 'companion-interaction-evidence-v1',
          provider: 'codex',
          taskKey: task.key,
          branchRef: 'root',
          interactionRef: `${revision.toString(16).padStart(16, '0')}aaaaaaaaaaaaaaaa`,
          kind: 'user-input',
          state: 'opened',
          sequence: 10_000 + revision,
          turnEpoch: task.lastQuestionAt,
          requestSetRevision: 10_000 + revision,
          authority: 'provider-live',
          exact: true
        }] : [],
        interactionSets: [{
          revision: 'companion-interaction-evidence-v1',
          provider: 'codex',
          taskKey: task.key,
          requestSetRevision: 10_000 + revision,
          complete: true
        }],
        relations: [],
        relationMode: 'delta',
        relationsComplete: false,
        removedRelationChildKeys: [],
        health: 'ready'
      }
    }
  }
}

function companionDraftWithTaskCount(revision: number, count: number) {
  const draft = companionDraft(revision) as any
  const observedAt = Date.now()
  draft.acceptedAt = observedAt
  const template = draft.evidenceBatches.codex.nodes[0]
  draft.evidenceBatches.codex.nodes = Array.from({ length: count }, (_, index) => {
    const key = `float-task-${index}`
    return {
      ...template,
      key,
      family: `codex:${key}`,
      activity: {
        ...template.activity,
        causalKey: `turn:${revision}:${index}`,
        observedAt,
        statusEnteredAt: observedAt,
        turnStartedAt: observedAt
      },
      metadata: {
        ...template.metadata,
        key,
        actionAlias: `ct_float_task_${index}_1234567890`,
        revisionAt: observedAt,
        membershipRevision: observedAt,
        phaseRevision: observedAt,
        unreadRevision: observedAt,
        visibilityRevision: observedAt,
        statusEnteredAt: observedAt,
        lastQuestionAt: observedAt,
        displayOrder: index,
        cycleOrder: index
      }
    }
  })
  draft.evidenceBatches.codex.interactionSets = draft.evidenceBatches.codex.nodes.map((node: Record<string, any>) => ({
    revision: 'companion-interaction-evidence-v1',
    provider: 'codex',
    taskKey: node.key,
    requestSetRevision: node.activity.sequence,
    complete: true
  }))
  return draft
}

function taskPackage(revision: number, taskOverrides: Record<string, unknown> = {}) {
  const task = companionTask(revision, taskOverrides)
  const group = task.phase === 'running' ? 'active' : task.phase === 'waiting-input' ? 'input' : 'none'
  return {
    schema: 'companion-task-snapshot-v7',
    kernelRevision: 'companion-task-kernel-v7',
    registryRevision: 'companion-provider-registry-v1',
    topologySchemaRevision: 'companion-task-topology-v2',
    commandRevision: 'companion-task-command-v1',
    packageRevision: revision,
    topologyRevision: revision,
    sourceTaskStateRevision: 'task-state-v12',
    publishedAt: 10_000 + revision,
    enabled: true,
    providers: { codex: true, claude: false, cursor: false },
    complete: true,
    freshness: 'fresh',
    focusedKey: '',
    sourceGenerations: { codex: revision, claude: 0, cursor: 0 },
    sourceLaneGenerations: {
      codex: { membership: revision, activity: revision, interaction: revision, unread: revision, planArtifact: revision, metadata: revision, topology: revision },
      claude: { membership: 0, activity: 0, interaction: 0, unread: 0, planArtifact: 0, metadata: 0, topology: 0 },
      cursor: { membership: 0, activity: 0, interaction: 0, unread: 0, planArtifact: 0, metadata: 0, topology: 0 }
    },
    providerHealth: {
      codex: { status: 'ready', generation: revision, errorCode: '' },
      claude: { status: 'disabled', generation: 0, errorCode: '' },
      cursor: { status: 'disabled', generation: 0, errorCode: '' }
    },
    tasks: [task],
    views: {
      groups: {
        input: group === 'input' ? [task.key] : [],
        active: group === 'active' ? [task.key] : [],
        stopped: [],
        unread: [],
        completed: []
      },
      counts: { input: group === 'input' ? 1 : 0, active: group === 'active' ? 1 : 0, unread: 0 },
      attentionKeys: { input: group === 'input' ? [task.key] : [], completedUnread: [], archive: [] },
      cycleKeys: [task.key],
      pausedKeys: []
    }
  }
}

function snapshot(overrides: Partial<FloatSnapshot> = {}): FloatSnapshot {
  const conversations = overrides.conversations || { ongoing: [], stopped: [], completedUnread: [], completed: [], hidden: [], pending: [] }
  const stopped = Array.isArray(conversations.stopped) ? conversations.stopped : []
  const taskSnapshot = overrides.taskSnapshot || {
    packageRevision: 1,
    views: {
      groups: {
        input: [],
        active: conversations.ongoing,
        stopped,
        unread: conversations.completedUnread,
        completed: conversations.completed
      },
      pausedKeys: conversations.hidden
    }
  }
  return {
    style: 'water',
    conversationInboxEnabled: true,
    expandedFields: ['plan', 'short', 'weekly', 'reset', 'config', 'tasks', 'updatedAt'],
    quota: { short: { remainingPercent: 80 }, weekly: { remainingPercent: 35 } },
    ...overrides,
    conversations,
    taskSnapshot
  }
}

function loadPreloadHarness(options: { minimumY?: number; leftoverWindows?: Array<Record<string, any>>; platform?: string; captureDiagnostics?: boolean; capturePaint?: boolean; diagnosticsLevel?: string; runtimeIdentity?: boolean } = {}) {
  const nativeBounds = (bounds: Rect): Rect => ({ ...bounds, y: Math.max(options.minimumY ?? -Infinity, bounds.y) })
  const leftoverWindows = options.leftoverWindows || []
  const preload = readFileSync(resolve(process.cwd(), 'preload/index.js'), 'utf8')
  const ipcHandlers = new Map<string, (...args: unknown[]) => void>()
  const sent: Array<{ channel: string; payload: unknown }> = []
  floatBridgeSentByIpc.set(ipcHandlers, sent)
  const windowLoadedCallbacks: Array<() => void> = []
  const pluginOutListeners: Array<(isKill: boolean) => void> = []
  const pluginEnterListeners: Array<(action: { code?: string } | null) => void> = []
  const diagnosticEvents: Array<Record<string, any>> = []
  const displays = [
    { id: 'left', workArea: { x: -1280, y: 0, width: 1280, height: 800 }, bounds: { x: -1280, y: 0, width: 1280, height: 800 } },
    { id: 'right', workArea: { x: 1920, y: -100, width: 1440, height: 900 }, bounds: { x: 1920, y: -100, width: 1440, height: 900 } }
  ]
  let floatBounds: Rect | null = null
  let floatDestroyed = false
  let nativeVisible = false
  const paintImage = (width: number, height: number): any => ({
    getSize: () => ({ width, height }),
    isEmpty: () => false,
    resize: () => paintImage(48, 48),
    toBitmap: () => Buffer.alloc(48 * 48 * 4, 255),
    crop: (bounds: Rect) => paintImage(bounds.width, bounds.height)
  })
  const capturePage = vi.fn(async () => paintImage(floatBounds!.width, floatBounds!.height))
  const captureDisplay = vi.fn(async ({ displayId }: { displayId: string }) => {
    const display = displays.find((candidate) => candidate.id === displayId)!
    return [{ display, image: paintImage(display.bounds.width, display.bounds.height) }]
  })
  const floatWindow = {
    isDestroyed: () => floatDestroyed,
    isVisible: () => nativeVisible && !floatDestroyed,
    getBounds: () => ({ ...(floatBounds as Rect) }),
    setBounds: vi.fn((bounds: Rect) => {
      if (!Object.values(bounds).every(Number.isInteger)) throw new TypeError('Rectangle requires integer coordinates')
      floatBounds = nativeBounds(bounds)
    }),
    close: vi.fn(() => { floatDestroyed = true }),
    setAlwaysOnTop: vi.fn(),
    isAlwaysOnTop: vi.fn(() => true),
    setVisibleOnAllWorkspaces: vi.fn(),
    show: vi.fn(() => { nativeVisible = true }),
    hide: vi.fn(() => { nativeVisible = false }),
    focus: vi.fn(),
    showInactive: vi.fn(() => { nativeVisible = true }),
    setOpacity: undefined as ((value: number) => void) | undefined,
    webContents: {
      send: vi.fn((channel: string, payload: unknown) => sent.push({ channel, payload })),
      invalidate: vi.fn(),
      capturePage: options.capturePaint ? capturePage : undefined
    }
  }
  const utools = {
    dbStorage: { getItem: () => undefined },
    getAllDisplays: () => displays,
    getCursorScreenPoint: () => ({ x: 2500, y: 300 }),
    getDisplayNearestPoint: (point: { x: number }) => point.x < 0 ? displays[0] : displays[1],
    captureDisplay: options.capturePaint ? captureDisplay : undefined,
    createBrowserWindow: vi.fn((_url: string, options: Rect, loaded: () => void) => {
      windowLoadedCallbacks.push(loaded)
      floatDestroyed = false
      nativeVisible = false
      floatBounds = nativeBounds({ x: options.x, y: options.y, width: options.width, height: options.height })
      return floatWindow
    }),
    onPluginEnter: (listener: (action: { code?: string } | null) => void) => { pluginEnterListeners.push(listener) },
    onPluginOut: (listener: (isKill: boolean) => void) => { pluginOutListeners.push(listener) }
  }
  const sandbox: Record<string, any> = {
    window: {},
    globalThis: null,
    console,
    Date,
    process: { platform: options.platform || 'darwin', env: {}, cwd: () => process.cwd() },
    setTimeout,
    clearTimeout,
    queueMicrotask,
    utools,
    require(name: string) {
      if (name.endsWith('/diagnostics.cjs') && options.captureDiagnostics) return {
        createRuntimeDiagnostics: () => ({
          record: (event: Record<string, any>) => diagnosticEvents.push(event),
          snapshot: () => ({ settings: { enabled: true, level: options.diagnosticsLevel || 'debug' } })
        })
      }
      if (name === './companion/task-kernel.cjs') return nodeRequire(resolve(process.cwd(), 'preload/companion/task-kernel.cjs'))
      if (name === './runtime-identity.cjs' && options.runtimeIdentity) return TEST_RUNTIME_IDENTITY
      if (name === 'node:buffer') return { Buffer }
      if (name === 'node:child_process') return { execFile, spawn }
      if (name === 'node:crypto') return crypto
      if (name === 'node:net') return { connect: vi.fn() }
      // Native geometry fixtures must not watch the user's real Provider files.
      if (name === 'node:fs') return { ...fs,
        watch: () => ({ close() {}, on() { return this }, unref() { return this } }),
        watchFile: () => ({ unref() { return this } }), unwatchFile() {}
      }
      if (name === 'node:os') return os
      if (name === 'node:path') return path
      if (name === 'electron') return {
        ipcRenderer: { on: (channel: string, listener: (...args: unknown[]) => void) => ipcHandlers.set(channel, listener) },
        BrowserWindow: {
          getAllWindows: () => leftoverWindows.filter((win) => win && win.isDestroyed?.() !== true)
        }
      }
      // The entry loads its own module groups (float-bridge.cjs etc.) by
      // relative path under RAW-169. This shim stands in for the module
      // system, so it has to resolve those the way the real one does --
      // from `preload/`, not from this test file.
      if (name.startsWith('.')) return nodeRequire(resolve(process.cwd(), 'preload', name))
      throw new Error(`unexpected require: ${name}`)
    }
  }
  sandbox.globalThis = sandbox
  // codexFloatDesiredSize/codexFloatExpandedHeight/resizeFloatBounds moved
  // into preload/codex/float-bridge.cjs under RAW-169 -- no longer free
  // identifiers in this scope, reachable only through the constructed
  // bridge instance's `__internal` test escape hatch.
  vm.runInNewContext(`${preload}\nwindow.__codexFloatGeometry = codexFloatBridge.__internal; window.__codexFloatTaskTest = { kernel: companionTaskKernel };`, sandbox, { filename: 'preload.js' })
  return {
    bridge: sandbox.window.eypcPlatform.float as {
      sync(payload: Record<string, unknown>): boolean
      activate(): boolean
      diagnostics(): Record<string, unknown>
      resetGeometry(payload: Record<string, unknown>): boolean
      close(): void
      onAction(listener: (action: { actionId: string; args: Record<string, unknown> }) => void): () => void
    },
    geometry: sandbox.window.__codexFloatGeometry as {
      codexFloatDesiredSize(value: unknown, expanded: boolean): { width: number; height: number }
      codexFloatExpandedHeight(value: unknown): number
      resizeFloatBounds(current: Rect, size: { width: number; height: number }, display: Record<string, unknown>, edge: string): { bounds: Rect; edge: string }
    },
    taskKernel: sandbox.window.__codexFloatTaskTest.kernel as {
      publishEvidence(draft: Record<string, unknown>): Record<string, unknown>
      getLatest(): Record<string, any>
    },
    ipcHandlers,
    displays,
    sent,
    diagnosticEvents,
    capturePage,
    captureDisplay,
    floatWindow,
    windowLoadedCallbacks,
    bounds: () => floatBounds as Rect,
    createCount: () => utools.createBrowserWindow.mock.calls.length,
    triggerPluginOut: (isKill: boolean) => pluginOutListeners.forEach((listener) => listener(isKill)),
    triggerPluginEnter: (action: { code?: string } | null = { code: 'eypc-main' }) => pluginEnterListeners.forEach((listener) => listener(action)),
    isFloatDestroyed: () => floatDestroyed
  }
}

function loadFloatRendererPreloadHarness(platform = 'darwin', renderOptions: { x?: number; opacity?: string } = {}) {
  const preload = readFileSync(resolve(process.cwd(), 'preload/float.js'), 'utf8')
  const ipcHandlers = new Map<string, (...args: unknown[]) => void>()
  const sent: Array<{ channel: string; payload: Record<string, unknown> }> = []
  const sandbox: Record<string, any> = {
    window: { innerWidth: 360, innerHeight: 400 },
    process: { platform },
    document: {
      querySelector: (selector: string) => selector === '.float-expanded-card'
        ? { getBoundingClientRect: () => ({ x: renderOptions.x || 0, y: 0, width: 348, height: 388 }) }
        : null
    },
    getComputedStyle: () => ({ display: 'flex', visibility: 'visible', opacity: renderOptions.opacity ?? '1' }),
    globalThis: null,
    Date,
    setTimeout,
    clearTimeout,
    utools: {
      sendToParent: (channel: string, payload: Record<string, unknown>) => sent.push({ channel, payload })
    },
    require(name: string) {
      if (name === 'electron') return { ipcRenderer: { on: (channel: string, listener: (...args: unknown[]) => void) => ipcHandlers.set(channel, listener) } }
      if (name === './runtime-identity.cjs') return TEST_RUNTIME_IDENTITY
      throw new Error(`unexpected float require: ${name}`)
    }
  }
  sandbox.globalThis = sandbox
  vm.runInNewContext(preload, sandbox, { filename: 'float-preload.js' })
  const bridge = sandbox.window.eypcFloat
  const handshake = bridge.runtimeIdentity.handshake({
    hostAssetId: TEST_RUNTIME_IDENTITY.hostAssetId,
    rendererAssetId: TEST_RUNTIME_IDENTITY.rendererAssetId,
    kernelRevision: TEST_RUNTIME_IDENTITY.kernelRevision,
    registryRevision: TEST_RUNTIME_IDENTITY.registryRevision,
    topologyRevision: TEST_RUNTIME_IDENTITY.topologyRevision,
    taskPackageRevision: TEST_RUNTIME_IDENTITY.taskPackageRevision,
    commandRevision: TEST_RUNTIME_IDENTITY.commandRevision,
    subscribeRevision: TEST_RUNTIME_IDENTITY.subscribeRevision,
    ackRevision: TEST_RUNTIME_IDENTITY.ackRevision
  })
  if (handshake.status !== 'host-loaded') throw new Error('test Float identity handshake failed')
  return {
    bridge: bridge as {
      createThread(request: Record<string, unknown>): Promise<Record<string, unknown>>
      returnFocus(): boolean
      setExpansion(expanded: boolean, pinned?: boolean): boolean
      observeInteraction(event: string, details: Record<string, unknown>): boolean
      getHealth(): { heartbeatSequence: number; lastHeartbeatAckAt: number }
      getSnapshot(): Record<string, any> | null
      ackTaskSnapshot: NonNullable<NonNullable<Window['eypcFloat']>['ackTaskSnapshot']>
      onSnapshot(listener: (value: Record<string, any>) => void): () => void
    },
    ipcHandlers,
    sent
  }
}

function setExpansion(ipcHandlers: Map<string, (...args: unknown[]) => void>, expanded: boolean, pinned = false, acknowledge = true) {
  ipcHandlers.get('eypc-float:expansion')?.({}, { expanded, pinned: expanded && pinned })
  if (acknowledge) acknowledgeFloatTransition(ipcHandlers)
}

describe('Codex float preload sizing', () => {
  it('keeps task snapshots on an independent revision lane without recreating a healthy window on a late ACK', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(10_000)
    const { bridge, taskKernel, ipcHandlers, sent, createCount } = loadPreloadHarness()
    taskKernel.publishEvidence(companionDraft(1))

    expect(bridge.sync({ visible: true, snapshot: { ...snapshot({ baseRevision: 1 }), version: 2 }, position: {} })).toBe(true)
    expect(createCount()).toBe(1)
    const initial = sent.find((item) => item.channel === 'eypc-float:snapshot')
    expect(initial?.payload).toMatchObject({ taskSnapshot: { packageRevision: 1 } })
    ipcHandlers.get('eypc-float:task-package-ack')?.({}, {
      revision: 1,
      sentRevision: 1,
      currentRevision: 1,
      windowGeneration: (initial?.payload as { windowGeneration?: number } | undefined)?.windowGeneration,
      stage: 'applied'
    })

    const taskSendsBeforeQuota = sent.filter((item) => item.channel === 'eypc-float:task-package').length
    expect(bridge.sync({ visible: true, snapshot: { ...snapshot({ baseRevision: 2, quota: { short: { remainingPercent: 79 } } }), version: 2 }, position: {} })).toBe(true)
    expect(sent.at(-2)?.channel).toBe('eypc-float:snapshot')
    expect(sent.at(-2)?.payload).not.toHaveProperty('taskSnapshot')
    expect(sent.filter((item) => item.channel === 'eypc-float:task-package')).toHaveLength(taskSendsBeforeQuota)

    const waiting = companionDraft(2, { phase: 'waiting-input' })
    taskKernel.publishEvidence(waiting)
    const taskFrames = () => sent.filter((item) => item.channel === 'eypc-float:task-package')
    expect(taskFrames()).toHaveLength(1)
    expect(taskFrames()[0].payload).toMatchObject({ sentRevision: 2, taskSnapshot: { packageRevision: 2 } })

    const repeated = companionDraft(3, {
      phase: 'waiting-input',
      revisionAt: 10_002,
      statusEnteredAt: 10_002,
      lastQuestionAt: 10_002
    })
    const original = waiting.evidenceBatches.codex
    const repeatedBatch = repeated.evidenceBatches.codex
    repeatedBatch.nodes[0].activity = original.nodes[0].activity
    repeatedBatch.interactions = original.interactions
    repeatedBatch.interactionSets = original.interactionSets
    taskKernel.publishEvidence(repeated)
    expect(taskFrames()).toHaveLength(1)

    ipcHandlers.get('eypc-float:heartbeat')?.({}, { sequence: 1 })
    await vi.advanceTimersByTimeAsync(500)
    expect(taskFrames()).toHaveLength(2)
    expect(taskFrames()[1].payload).toMatchObject({ sentRevision: 2, taskSnapshot: { packageRevision: 2 } })
    await vi.advanceTimersByTimeAsync(500)
    expect(createCount()).toBe(1)
  })

  it('retains the latest task object, ignores repeated revisions and emits received/applied/rejected ACK stages', () => {
    const { bridge, ipcHandlers, sent } = loadFloatRendererPreloadHarness()
    const snapshots: Record<string, any>[] = []
    bridge.onSnapshot((value) => snapshots.push(value))
    const firstPackage = taskPackage(1)
    ipcHandlers.get('eypc-float:snapshot')?.({}, { ...snapshot({ baseRevision: 1 }), version: 2, taskSnapshot: firstPackage })

    expect(snapshots).toHaveLength(1)
    expect(sent.at(-1)).toMatchObject({
      channel: 'eypc-float:task-package-ack',
      payload: { sentRevision: 1, currentRevision: 1, stage: 'received' }
    })
    expect(bridge.ackTaskSnapshot('applied', 1)).toBe(true)
    expect(sent.at(-1)).toMatchObject({ channel: 'eypc-float:task-package-ack', payload: { revision: 1, stage: 'applied', currentRevision: 1 } })

    const retained = bridge.getSnapshot()?.taskSnapshot
    const secondBase = snapshot({ baseRevision: 2, quota: { short: { remainingPercent: 78 } } })
    delete secondBase.taskSnapshot
    ipcHandlers.get('eypc-float:snapshot')?.({}, { ...secondBase, version: 2 })
    expect(bridge.getSnapshot()?.taskSnapshot).toBe(retained)
    expect(snapshots).toHaveLength(2)

    const repeatedBase = snapshot({ baseRevision: 2, quota: { short: { remainingPercent: 77 } } })
    delete repeatedBase.taskSnapshot
    ipcHandlers.get('eypc-float:snapshot')?.({}, { ...repeatedBase, version: 2 })
    expect(bridge.getSnapshot()?.quota).toEqual({ short: { remainingPercent: 78 } })
    expect(snapshots).toHaveLength(2)

    const secondPackage = taskPackage(2, { phase: 'waiting-input' })
    ipcHandlers.get('eypc-float:task-package')?.({}, { taskSnapshot: secondPackage, sentRevision: 2 })
    expect(snapshots).toHaveLength(3)
    expect(sent.at(-1)).toMatchObject({ channel: 'eypc-float:task-package-ack', payload: { stage: 'received', currentRevision: 2 } })
    ipcHandlers.get('eypc-float:task-package')?.({}, { taskSnapshot: secondPackage, sentRevision: 2 })
    expect(snapshots).toHaveLength(4)
    expect(sent.at(-1)?.payload).toMatchObject({ stage: 'received', revision: 2 })
    expect(bridge.ackTaskSnapshot('applied', 2)).toBe(true)

    ipcHandlers.get('eypc-float:task-package')?.({}, { taskSnapshot: firstPackage, sentRevision: 1 })
    expect(snapshots).toHaveLength(4)
    expect(sent.at(-1)).toMatchObject({
      channel: 'eypc-float:task-package-ack',
      payload: { stage: 'rejected', reason: 'older-revision', currentRevision: 2 }
    })
  })

  it('attributes visible rows to their sent package, build and expanded window generation', () => {
    vi.useFakeTimers()
    vi.setSystemTime(10_000)
    const host = loadPreloadHarness({ captureDiagnostics: true, runtimeIdentity: true })
    const renderer = loadFloatRendererPreloadHarness()
    const key = 'a'.repeat(32)
    host.taskKernel.publishEvidence(companionDraft(1, { key, providerPin: true, providerPinAuthority: 'app-server' }))
    host.bridge.sync({ visible: true, snapshot: { ...snapshot({ baseRevision: 1 }), version: 2 } })
    host.windowLoadedCallbacks[0]?.()
    const initial = host.sent.find(item => item.channel === 'eypc-float:snapshot')
    renderer.ipcHandlers.get(initial!.channel)?.({}, initial!.payload)
    const revision = host.taskKernel.getLatest().packageRevision
    const semanticRevision = host.taskKernel.getLatest().tasks[0].semanticRevision
    // The bridge must reject a legacy message even from a caller outside TypeScript.
    expect(Reflect.apply(renderer.bridge.ackTaskSnapshot, renderer.bridge, ['visible', revision, { keys: [key] }])).toBe(false)
    expect(renderer.bridge.ackTaskSnapshot('visible', revision, {
      sampledAt: Date.now(), expansionId: 1, firstFrame: true, tab: 'dynamic',
      keys: [key, 'invalid'],
      rows: [{ key, phase: 'running', semanticRevision, group: 'active', pinSource: 'native', pinned: true },
        { key: 'invalid', phase: 'running', semanticRevision }]
    })).toBe(true)
    const ack = renderer.sent.at(-1)!
    expect(ack.payload).toMatchObject({
      stage: 'visible', currentRevision: revision, keys: [key], builtAt: TEST_RUNTIME_IDENTITY.builtAt
    })
    const deliver = (patch: Record<string, unknown> = {}) => host.ipcHandlers.get(ack.channel)?.({}, { ...ack.payload, ...patch })
    const records = () => host.diagnosticEvents.filter(event => event.event === 'float-task-presented')
    deliver()
    expect(records()).toHaveLength(0)

    const latestState = () => host.sent.filter(item => item.channel === 'eypc-float:state').at(-1)?.payload as {
      presentationId: number; windowGeneration: number; transition: { id: number; phase: string }
    }
    const collapsed = latestState()
    host.ipcHandlers.get('eypc-float:presentation-ready')?.({}, { id: collapsed.presentationId, windowGeneration: collapsed.windowGeneration })
    setExpansion(host.ipcHandlers, true, false, false)
    const expanding = latestState()
    // A stale frame must not complete the current expansion.
    host.ipcHandlers.get('eypc-float:transition-ready')?.({}, {
      id: expanding.transition.id, windowGeneration: expanding.windowGeneration,
      presentationId: expanding.presentationId, packageRevision: revision - 1
    })
    expect(latestState().transition.phase).toBe('expanding')
    acknowledgeFloatTransition(host.ipcHandlers)
    expect(latestState()).toMatchObject({ expanded: true, nativeVisible: true })
    host.floatWindow.hide()
    deliver()
    expect(records()).toHaveLength(0)
    host.floatWindow.showInactive()
    deliver({ windowGeneration: Number(ack.payload.windowGeneration) + 1 })
    deliver({ builtAt: '2026-11-23T02:00:01.000Z' })
    deliver({ keys: ['b'.repeat(32)] })
    expect(records()).toHaveLength(0)
    deliver({ rows: [{ key, phase: 'stopped', semanticRevision }] })
    deliver({ rows: [{ key, phase: 'stopped', semanticRevision: semanticRevision + 9 }] })
    deliver({ rows: [{ key, phase: 'stopped', semanticRevision: semanticRevision + 9 }] })
    expect(records()).toEqual([semanticRevision, semanticRevision + 9].map((observed) => expect.objectContaining({
      outcome: 'mismatch', phase: 'stopped',
      details: expect.objectContaining({ expectedPhase: 'running', semanticRevision: observed, expectedSemanticRevision: semanticRevision })
    })))
    deliver({ rows: [{ key, phase: 'running', semanticRevision, group: 'pinned', pinSource: 'none', pinned: false }] })
    expect(records().at(-1)).toMatchObject({
      outcome: 'mismatch', details: { group: 'pinned', expectedGroup: 'active', expectedPinSource: 'native', pinned: false }
    })

    host.taskKernel.publishEvidence(companionDraft(2, { key, phase: 'waiting-input' }))
    deliver()
    deliver()
    const visible = records().filter((event) => event.outcome === 'visible')
    expect(visible).toHaveLength(1)
    expect(visible[0]).toMatchObject({
      outcome: 'visible', packageRevision: revision, taskRef: expect.stringMatching(/^h:/), phase: 'running',
      details: { windowGeneration: ack.payload.windowGeneration, builtAt: TEST_RUNTIME_IDENTITY.builtAt, semanticRevision,
        group: 'active', pinSource: 'native', pinned: true }
    })
  })

  it('correlates transient create results without expanding the float Node dependency allowlist', async () => {
    const { bridge, ipcHandlers, sent } = loadFloatRendererPreloadHarness()
    const pending = bridge.createThread({ modelId: 'gpt-5.6-sol', prompt: 'temporary test draft' })
    const frame = sent.at(-1)

    expect(frame).toMatchObject({ channel: 'eypc-float:thread-create', payload: { requestId: expect.stringMatching(/^ftr_[A-Za-z0-9_-]{6,80}$/) } })
    ipcHandlers.get('eypc-float:thread-create-result')?.({}, {
      requestId: frame?.payload.requestId,
      result: { outcome: 'opened', modelId: 'gpt-5.6-sol', retryAllowed: false }
    })

    await expect(pending).resolves.toMatchObject({ outcome: 'opened', modelId: 'gpt-5.6-sol', retryAllowed: false })
  })

  it('requests a transient focus return without changing persistent float visibility', () => {
    const { bridge, sent } = loadFloatRendererPreloadHarness()

    expect(bridge.returnFocus()).toBe(true)
    expect(sent.at(-1)).toEqual({ channel: 'eypc-float:return-focus', payload: {} })
  })

  it('hides the existing float window when the renderer returns focus', () => {
    const { bridge, ipcHandlers, floatWindow } = loadPreloadHarness()
    bridge.sync({ visible: true, snapshot: snapshot(), position: {} })

    ipcHandlers.get('eypc-float:return-focus')?.({}, {})

    expect(floatWindow.hide).toHaveBeenCalledTimes(1)
  })

  it('uses exact compact dimensions for the water and horizontal card skins', () => {
    const { geometry } = loadPreloadHarness()

    expect({ ...geometry.codexFloatDesiredSize(snapshot({ style: 'water' }), false) }).toEqual({ width: 94, height: 94 })
    expect({ ...geometry.codexFloatDesiredSize(snapshot({ style: 'card' }), false) }).toEqual({ width: 166, height: 92 })
  })

  it('derives expanded height from visible content and clamps it to 280–460px', () => {
    const { geometry } = loadPreloadHarness()
    const minimum = snapshot({ conversationInboxEnabled: false, expandedFields: [], quota: {}, conversations: { ongoing: [], completedUnread: [], completed: [], hidden: [], pending: [] } })
    const ordinary = snapshot()
    const crowded = snapshot({
      conversations: {
        ongoing: Array.from({ length: 3 }, (_, index) => ({ key: `ongoing-${index}` })),
        completedUnread: Array.from({ length: 2 }, (_, index) => ({ key: `unread-${index}` })),
        completed: Array.from({ length: 3 }, (_, index) => ({ key: `completed-${index}` })),
        hidden: [],
        pending: Array.from({ length: 3 }, (_, index) => ({ key: `pending-${index}` }))
      }
    })

    expect(geometry.codexFloatExpandedHeight(minimum)).toBe(280)
    expect(geometry.codexFloatExpandedHeight(ordinary)).toBe(370)
    expect(geometry.codexFloatExpandedHeight(crowded)).toBe(460)
    expect({ ...geometry.codexFloatDesiredSize(crowded, true) }).toEqual({ width: 360, height: 460 })
  })

  it('sizes by the largest tab without adding obsolete status-group headings', () => {
    const { geometry } = loadPreloadHarness()
    const oneRow = snapshot({
      expandedFields: ['tasks'],
      quota: {},
      conversations: { ongoing: [{ state: 'running' }], completedUnread: [], completed: [], hidden: [], pending: [] }
    })
    const sameGroup = snapshot({
      expandedFields: ['tasks'],
      quota: {},
      conversations: { ongoing: [{ state: 'running' }, { state: 'running' }], completedUnread: [], completed: [], hidden: [], pending: [] }
    })
    const distinctGroups = snapshot({
      expandedFields: ['tasks'],
      quota: {},
      conversations: { ongoing: [{ state: 'waiting-input' }, { state: 'recent-activity' }], completedUnread: [], completed: [], hidden: [], pending: [] }
    })

    expect(geometry.codexFloatExpandedHeight(oneRow)).toBe(280)
    expect(geometry.codexFloatExpandedHeight(sameGroup)).toBe(321)
    expect(geometry.codexFloatExpandedHeight(distinctGroups)).toBe(321)
  })

  it.each([
    ['left', { x: 1932, y: 120, width: 104, height: 104 }, { x: 1932, y: 120, width: 360, height: 280 }],
    ['right', { x: 3244, y: 120, width: 104, height: 104 }, { x: 2988, y: 120, width: 360, height: 280 }],
    ['top', { x: 2300, y: -88, width: 104, height: 104 }, { x: 2300, y: -88, width: 360, height: 280 }],
    ['bottom', { x: 2300, y: 684, width: 104, height: 104 }, { x: 2300, y: 508, width: 360, height: 280 }]
  ])('keeps the %s edge while resizing on a non-primary monitor', (edge, current, expected) => {
    const { geometry, displays } = loadPreloadHarness()

    const result = geometry.resizeFloatBounds(current, { width: 360, height: 280 }, displays[1], edge)

    expect({ ...result.bounds }).toEqual(expected)
    expect(result.edge).toBe(edge)
  })

  it('recomputes a live window for style, fields and task-count snapshot changes', () => {
    const { bridge, bounds, ipcHandlers, floatWindow, taskKernel } = loadPreloadHarness()
    const position = { displayId: 'right', x: 3244, y: 120, edge: 'right' }

    expect(bridge.sync({ visible: true, snapshot: snapshot(), position })).toBe(true)
    expect(bounds()).toEqual({ x: 3266, y: 125, width: 94, height: 94 })
    expect(floatWindow.setAlwaysOnTop).toHaveBeenCalledWith(true, 'floating')
    expect(floatWindow.setVisibleOnAllWorkspaces).toHaveBeenCalledWith(true, { visibleOnFullScreen: true })
    expect(bridge.diagnostics()).toMatchObject({ supported: true, alwaysOnTop: true, allWorkspaces: true, visibleOnFullScreen: true })

    expect(bridge.sync({ visible: true, snapshot: snapshot({ style: 'card' }), position })).toBe(true)
    expect(bounds()).toEqual({ x: 3199, y: 120, width: 166, height: 92 })

    setExpansion(ipcHandlers, true, false)
    expect(bounds()).toEqual({ x: 3000, y: 125, width: 360, height: 370 })

    const crowded = snapshot({
      style: 'card',
      conversations: {
        ongoing: Array.from({ length: 3 }, (_, index) => ({ key: `ongoing-${index}` })),
        completedUnread: Array.from({ length: 3 }, (_, index) => ({ key: `unread-${index}` })),
        completed: Array.from({ length: 3 }, (_, index) => ({ key: `completed-${index}` })),
        hidden: [],
        pending: Array.from({ length: 3 }, (_, index) => ({ key: `pending-${index}` }))
      }
    })
    taskKernel.publishEvidence(companionDraftWithTaskCount(2, 12))
    expect(taskKernel.getLatest().tasks).toHaveLength(12)
    expect(bridge.sync({ visible: true, snapshot: crowded, position })).toBe(true)
    expect(bounds()).toEqual({ x: 3000, y: 125, width: 360, height: 460 })

    expect(bridge.sync({ visible: true, snapshot: snapshot({ style: 'card', expandedFields: [] }), position })).toBe(true)
    expect(bounds()).toEqual({ x: 3000, y: 125, width: 360, height: 280 })
  })

  it('expands, shows, focuses and notifies the child when globally activated', () => {
    const { bridge, bounds, floatWindow, sent, ipcHandlers, windowLoadedCallbacks } = loadPreloadHarness()
    const position = { displayId: 'right', x: 3244, y: 120, edge: 'right' }
    bridge.sync({ visible: true, snapshot: snapshot(), position })
    windowLoadedCallbacks[0]?.()
    acknowledgeFloatPresentation(ipcHandlers)

    expect(bridge.activate()).toBe(true)
    acknowledgeFloatTransition(ipcHandlers)
    expect(bounds()).toEqual({ x: 3000, y: 125, width: 360, height: 370 })
    expect(floatWindow.show).toHaveBeenCalledTimes(1)
    expect(floatWindow.focus).toHaveBeenCalledTimes(1)
    expect(sent.some((item) => item.channel === 'eypc-float:activate')).toBe(true)
  })

  it('resizes from the inward corner, preserves the edge and saves geometry only on end', () => {
    const { bridge, bounds, ipcHandlers } = loadPreloadHarness()
    const actions: Array<{ actionId: string; args: Record<string, unknown> }> = []
    bridge.onAction((action) => actions.push(action))
    const position = { displayId: 'right', x: 3244, y: 120, edge: 'right' }
    bridge.sync({ visible: true, snapshot: snapshot(), position, expandedSizes: [] })
    setExpansion(ipcHandlers, true, true)
    const original = bounds()

    ipcHandlers.get('eypc-float:resize-start')?.({}, { screenX: original.x, screenY: original.y + original.height, corner: 'bottom-left' })
    ipcHandlers.get('eypc-float:resize-move')?.({}, { screenX: original.x - 100, screenY: original.y + 400 })
    expect(bounds()).toEqual({ x: 2888, y: 125, width: 460, height: 400 })
    expect(actions).toHaveLength(0)

    ipcHandlers.get('eypc-float:resize-end')?.()
    expect(actions).toEqual([{
      actionId: 'codex.float.geometry.save',
      args: {
        position: { displayId: 'right', x: 3244, y: 120, edge: 'right' },
        expandedSize: expect.objectContaining({ displayId: 'right', width: 460, height: 400 })
      }
    }])
  })

  it('restores the starting bounds on resize cancel and never persists it', () => {
    const { bridge, bounds, ipcHandlers } = loadPreloadHarness()
    const actions: Array<{ actionId: string }> = []
    bridge.onAction((action) => actions.push(action))
    bridge.sync({ visible: true, snapshot: snapshot(), position: { displayId: 'right', x: 3244, y: 120, edge: 'right' }, expandedSizes: [] })
    setExpansion(ipcHandlers, true, true)
    const original = { ...bounds() }

    ipcHandlers.get('eypc-float:resize-start')?.({}, { screenX: original.x, screenY: original.y + original.height, corner: 'bottom-left' })
    ipcHandlers.get('eypc-float:resize-move')?.({}, { screenX: 2600, screenY: 700 })
    expect(bounds()).not.toEqual(original)
    ipcHandlers.get('eypc-float:resize-cancel')?.()

    expect(bounds()).toEqual(original)
    expect(actions).toHaveLength(0)
  })

  it('expires a lost resize interaction so later expansion changes cannot remain locked', async () => {
    vi.useFakeTimers()
    const { bridge, bounds, ipcHandlers } = loadPreloadHarness()
    bridge.sync({ visible: true, snapshot: snapshot(), position: { displayId: 'right', x: 3244, y: 120, edge: 'right' }, expandedSizes: [] })
    setExpansion(ipcHandlers, true, true)
    const expanded = bounds()

    ipcHandlers.get('eypc-float:resize-start')?.({}, {
      screenX: expanded.x,
      screenY: expanded.y + expanded.height,
      corner: 'bottom-left',
      interactionId: 'resize-test-1'
    })
    await vi.advanceTimersByTimeAsync(10_001)
    setExpansion(ipcHandlers, false, false)

    expect(bounds()).toEqual({ x: 3266, y: 125, width: 94, height: 94 })
  })

  it('does not convert auto size to a manual preference when the resize handle is only clicked', () => {
    const { bridge, bounds, ipcHandlers } = loadPreloadHarness()
    const actions: Array<{ actionId: string }> = []
    bridge.onAction((action) => actions.push(action))
    bridge.sync({ visible: true, snapshot: snapshot(), position: { displayId: 'right', x: 3244, y: 120, edge: 'right' }, expandedSizes: [] })
    setExpansion(ipcHandlers, true, true)
    const original = bounds()
    ipcHandlers.get('eypc-float:resize-start')?.({}, { screenX: original.x, screenY: original.y + original.height, corner: 'bottom-left' })
    ipcHandlers.get('eypc-float:resize-end')?.()
    expect(actions).toHaveLength(0)
  })

  it('restores a recent per-display size, clamps it to work area and resets size independently from position', () => {
    const { bridge, bounds, ipcHandlers } = loadPreloadHarness()
    const position = { displayId: 'removed-display', x: 3244, y: 120, edge: 'right' }
    const expandedSizes = [{ displayId: 'removed-display', width: 5000, height: 5000, updatedAt: 200 }]
    bridge.sync({ visible: true, snapshot: snapshot(), position, expandedSizes })
    setExpansion(ipcHandlers, true, true)
    expect(bounds()).toEqual({ x: 1944, y: -76, width: 1416, height: 876 })

    expect(bridge.resetGeometry({ position: { ...position, displayId: 'right' }, expandedSizes: [{ displayId: 'left', width: 700, height: 600, updatedAt: 100 }] })).toBe(true)
    expect(bounds()).toEqual({ x: 3000, y: 125, width: 360, height: 370 })
  })

  it('restores the saved bottom anchor after inward corner expansion', () => {
    const { bridge, bounds, ipcHandlers } = loadPreloadHarness()
    const position = { displayId: 'right', x: 3000, y: 684, edge: 'bottom' }

    expect(bridge.sync({ visible: true, snapshot: snapshot(), position })).toBe(true)
    expect(bounds()).toEqual({ x: 3005, y: 706, width: 94, height: 94 })

    expect(bridge.sync({ visible: true, snapshot: snapshot({ style: 'card' }), position })).toBe(true)
    expect(bounds()).toEqual({ x: 3000, y: 713, width: 166, height: 92 })

    setExpansion(ipcHandlers, true, true)
    expect(bounds()).toEqual({ x: 2801, y: 430, width: 360, height: 370 })
    setExpansion(ipcHandlers, false, false)
    expect(bounds()).toEqual({ x: 3000, y: 713, width: 166, height: 92 })
  })

  it('keeps a visible float across remount close and non-kill pluginOut', () => {
    const { bridge, createCount, floatWindow, triggerPluginOut, isFloatDestroyed } = loadPreloadHarness()
    const position = { displayId: 'right', x: 3244, y: 120, edge: 'right' }

    expect(bridge.sync({ visible: true, snapshot: snapshot(), position })).toBe(true)
    expect(createCount()).toBe(1)
    floatWindow.close.mockClear()

    // Simulate mainHide remount: renderer may destroy the child without clearing
    // the last sync(visible:true) intent.
    bridge.close()
    expect(isFloatDestroyed()).toBe(true)
    expect(createCount()).toBe(1)

    triggerPluginOut(false)
    triggerPluginOut(false)
    expect(createCount()).toBe(1)

    expect(bridge.sync({ visible: true, snapshot: snapshot(), position })).toBe(true)
    expect(createCount()).toBe(2)
    expect(isFloatDestroyed()).toBe(false)
  })

  it('recreates a stalled persistent float once and respects the recovery cooldown', async () => {
    vi.useFakeTimers()
    const { bridge, createCount, ipcHandlers, sent } = loadPreloadHarness()
    bridge.sync({ visible: true, snapshot: snapshot(), position: { displayId: 'right', x: 3244, y: 120, edge: 'right' } })
    expect(createCount()).toBe(1)

    await vi.advanceTimersByTimeAsync(8_001)
    expect(createCount()).toBe(2)
    expect(bridge.diagnostics()).toMatchObject({ health: { alive: true, persistent: true, interaction: 'idle' } })

    ipcHandlers.get('eypc-float:heartbeat')?.({}, { sequence: 9 })
    expect(sent.at(-1)).toMatchObject({ channel: 'eypc-float:heartbeat-ack', payload: { sequence: 9 } })
    expect(bridge.diagnostics()).toMatchObject({ health: { recoveryDeadline: 0 } })

    await vi.advanceTimersByTimeAsync(8_001)
    expect(createCount()).toBe(2)
  })

  it('emits a renderer heartbeat every two seconds and records its acknowledgement', async () => {
    vi.useFakeTimers()
    const { bridge, ipcHandlers, sent } = loadFloatRendererPreloadHarness()

    await vi.advanceTimersByTimeAsync(2_001)
    expect(sent.at(-1)).toMatchObject({ channel: 'eypc-float:heartbeat', payload: { sequence: 1 } })
    ipcHandlers.get('eypc-float:heartbeat-ack')?.({}, { sequence: 1, receivedAt: Date.now() })
    expect(bridge.getHealth()).toMatchObject({ heartbeatSequence: 1, lastHeartbeatAckAt: expect.any(Number) })
  })

  it('closes a leftover EyPc Codex window when preload is reconstructed after reload', () => {
    const leftover = {
      getTitle: () => 'EyPc Codex',
      isDestroyed: () => leftover.__closed === true,
      close: vi.fn(() => { leftover.__closed = true }),
      __closed: false,
      webContents: { send: vi.fn() }
    }
    loadPreloadHarness({ leftoverWindows: [leftover] })
    expect(leftover.close).toHaveBeenCalled()
  })

  it('recreates a persistent float on workbench re-enter and identity mismatch', async () => {
    vi.useFakeTimers()
    const { bridge, createCount, triggerPluginEnter, ipcHandlers } = loadPreloadHarness()
    const position = { displayId: 'right', x: 3244, y: 120, edge: 'right' }
    expect(bridge.sync({ visible: true, snapshot: snapshot(), position })).toBe(true)
    expect(createCount()).toBe(1)

    triggerPluginEnter({ code: 'eypc-window-slot-1' })
    expect(createCount()).toBe(1)

    triggerPluginEnter({ code: 'eypc-main' })
    expect(createCount()).toBe(2)

    triggerPluginEnter({ code: 'eypc-ports' })
    expect(createCount()).toBe(2)

    await vi.advanceTimersByTimeAsync(5_001)
    ipcHandlers.get('eypc-float:recreate')?.({}, { code: 'identity-mismatch' })
    expect(createCount()).toBe(3)
  })

  it('ignores a retired window load callback after recreation and after close', () => {
    vi.useFakeTimers()
    const { bridge, triggerPluginEnter, floatWindow, windowLoadedCallbacks, ipcHandlers } = loadPreloadHarness()
    bridge.sync({ visible: true, snapshot: snapshot() })
    triggerPluginEnter({ code: 'eypc-main' })
    expect(windowLoadedCallbacks).toHaveLength(2)
    floatWindow.showInactive.mockClear()
    floatWindow.webContents.send.mockClear()
    windowLoadedCallbacks[0]!()
    expect(floatWindow.showInactive).not.toHaveBeenCalled()
    expect(floatWindow.webContents.send).not.toHaveBeenCalled()
    windowLoadedCallbacks[1]!()
    acknowledgeFloatPresentation(ipcHandlers)
    expect(floatWindow.showInactive).toHaveBeenCalledOnce()
    bridge.close()
    floatWindow.showInactive.mockClear()
    windowLoadedCallbacks[1]!()
    expect(floatWindow.showInactive).not.toHaveBeenCalled()
  })

  it('recreates when the main renderer identity changes or the float reports a newer revision than the host', async () => {
    vi.useFakeTimers()
    const { bridge, createCount, ipcHandlers, taskKernel, sent } = loadPreloadHarness()
    const position = { displayId: 'right', x: 3244, y: 120, edge: 'right' }
    const withIdentity = (rendererAssetId: string) => ({
      ...snapshot({ baseRevision: 1 }),
      version: 2 as const,
      runtimeIdentity: {
        status: 'host-loaded',
        expected: { rendererAssetId },
        actual: { hostAssetId: 'host-test-current' }
      }
    })

    expect(bridge.sync({ visible: true, snapshot: withIdentity('renderer-old'), position })).toBe(true)
    expect(createCount()).toBe(1)
    expect(bridge.sync({ visible: true, snapshot: withIdentity('renderer-new'), position })).toBe(true)
    expect(createCount()).toBe(2)

    await vi.advanceTimersByTimeAsync(5_001)
    taskKernel.publishEvidence(companionDraft(1))
    ipcHandlers.get('eypc-float:task-package-ack')?.({}, {
      revision: 1,
      sentRevision: 1,
      currentRevision: 9,
      windowGeneration: (sent.filter(item => item.channel === 'eypc-float:task-package').at(-1)?.payload as { windowGeneration?: number } | undefined)?.windowGeneration,
      stage: 'rejected',
      reason: 'older-revision'
    })
    expect(createCount()).toBe(3)
  })

  it('closes the float only on sync(visible:false) or kill pluginOut', () => {
    const position = { displayId: 'right', x: 3244, y: 120, edge: 'right' }

    {
      const { bridge, createCount, triggerPluginOut, isFloatDestroyed } = loadPreloadHarness()
      expect(bridge.sync({ visible: true, snapshot: snapshot(), position })).toBe(true)
      expect(bridge.sync({ visible: false })).toBe(true)
      expect(isFloatDestroyed()).toBe(true)
      triggerPluginOut(false)
      expect(bridge.sync({ visible: true, snapshot: snapshot(), position })).toBe(true)
      expect(createCount()).toBe(2)
    }

    {
      const { bridge, createCount, triggerPluginOut, isFloatDestroyed } = loadPreloadHarness()
      expect(bridge.sync({ visible: true, snapshot: snapshot(), position })).toBe(true)
      triggerPluginOut(true)
      expect(isFloatDestroyed()).toBe(true)
      expect(bridge.sync({ visible: true, snapshot: snapshot(), position })).toBe(true)
      expect(createCount()).toBe(2)
    }
  })
})

describe('edge rail native interaction contract', () => {
  const position = { version: 2, displayId: 'right', edge: 'right', edgeOffset: .5, x: 3352, y: 290 }
  const state = (sent: Array<{ channel: string; payload: any }>) => sent.filter((item) => item.channel === 'eypc-float:state').at(-1)!.payload
  it('preserves the line anchor when pinned, restores after cancellation, and never saves a click', () => {
    const h = loadPreloadHarness()
    const actions: unknown[] = []
    h.bridge.onAction((action) => actions.push(action))
    h.bridge.sync({ visible: true, snapshot: snapshot({ style: 'edge' }), position })
    setExpansion(h.ipcHandlers, true, true)
    const before = state(h.sent)
    expect(before.pinned).toBe(true)
    expect(before.placement.bounds.x + before.placement.rail.x).toBe(3352)
    expect(h.floatWindow.setAlwaysOnTop).toHaveBeenCalledWith(true, 'pop-up-menu')
    h.ipcHandlers.get('eypc-float:drag-start')!({}, { screenX: 3357, screenY: 300 })
    expect(h.bounds()).toEqual(before.placement.bounds)
    expect(state(h.sent).placement.rail).toEqual(before.placement.rail)
    expect(state(h.sent)).toMatchObject({ expanded: false, pinned: true, dragging: true })
    h.ipcHandlers.get('eypc-float:drag-move')!({}, { screenX: 3300, screenY: 320 })
    expect(h.bounds()).toMatchObject({ width: before.placement.bounds.width, height: before.placement.bounds.height })
    h.ipcHandlers.get('eypc-float:drag-move')!({}, { screenX: 3357, screenY: 300 })
    h.ipcHandlers.get('eypc-float:drag-end')!({}, {})
    expect(state(h.sent)).toMatchObject({ expanded: true, pinned: true, dragging: false })
    expect(actions).toEqual([])
    h.ipcHandlers.get('eypc-float:drag-start')!({}, { screenX: 3357, screenY: 300 })
    h.ipcHandlers.get('eypc-float:drag-move')!({}, { screenX: -500, screenY: 100 })
    h.ipcHandlers.get('eypc-float:interaction-cancel')!({}, {})
    expect(state(h.sent).placement).toEqual(before.placement)
    expect(actions).toEqual([])
    h.bridge.close()
  })
  it('keeps a cross-screen drag at the released point and retains it on stale sync', () => {
    const h = loadPreloadHarness()
    const actions: any[] = []
    h.bridge.onAction((action) => actions.push(action))
    h.bridge.sync({ visible: true, snapshot: snapshot({ style: 'edge' }), position })
    h.ipcHandlers.get('eypc-float:drag-start')!({}, { screenX: 3357, screenY: 300 })
    h.ipcHandlers.get('eypc-float:drag-move')!({}, { screenX: -600, screenY: 5 })
    h.ipcHandlers.get('eypc-float:drag-end')!({}, {})
    expect(actions).toHaveLength(1)
    expect(actions[0].args.displayStyle).toBeUndefined()
    expect(actions[0].args.position).toMatchObject({ version: 2, displayId: 'left', edge: 'right', placed: 'free', x: -605, y: -5 })
    const placed = state(h.sent).placement
    expect(actions[0].args.position.x).toBe(h.bounds().x + placed.rail.x)
    expect(placed.rail).toMatchObject({ width: 8, height: 120 })
    const dropped = { ...h.bounds() }
    h.bridge.sync({ visible: true, snapshot: snapshot({ style: 'edge' }), position })
    expect(h.bounds()).toEqual(dropped)
    h.bridge.close()
  })
  it('persists native readback and restores the same normalized point on a fresh window', () => {
    const h = loadPreloadHarness()
    const actions: any[] = []
    h.bridge.onAction((action) => actions.push(action))
    h.bridge.sync({ visible: true, snapshot: snapshot({ style: 'edge' }), position })
    h.ipcHandlers.get('eypc-float:drag-start')!({}, { screenX: 3357, screenY: 300 })
    h.ipcHandlers.get('eypc-float:drag-move')!({}, { screenX: 3300, screenY: 450 })
    const nativeSet = h.floatWindow.setBounds.getMockImplementation()!
    h.floatWindow.setBounds.mockImplementationOnce((bounds) => nativeSet({ ...bounds, y: bounds.y + 9 }))
    h.ipcHandlers.get('eypc-float:drag-end')!({}, {})
    const saved = actions[0].args.position
    expect(saved.y).toBe(449)
    expect(saved.y).toBe(h.bounds().y + state(h.sent).placement.rail.y)
    const fresh = loadPreloadHarness()
    fresh.bridge.sync({ visible: true, snapshot: snapshot({ style: 'edge' }), position: saved })
    expect(fresh.bounds()).toEqual(h.bounds())
    h.bridge.close()
    fresh.bridge.close()
  })
  it('does not rewrite ownership when the native window ignores a move', () => {
    const h = loadPreloadHarness()
    const actions: any[] = []
    h.bridge.onAction((action) => actions.push(action))
    h.bridge.sync({ visible: true, snapshot: snapshot({ style: 'edge' }), position })
    h.ipcHandlers.get('eypc-float:drag-start')!({}, { screenX: 3357, screenY: 300 })
    h.floatWindow.setBounds.mockImplementationOnce(() => undefined)
    h.ipcHandlers.get('eypc-float:drag-move')!({}, { screenX: -600, screenY: 5 })
    h.ipcHandlers.get('eypc-float:drag-end')!({}, {})
    expect(actions).toEqual([])
    h.bridge.close()
  })
  it.each(['water', 'card', 'edge'] as const)('rounds fractional screen-pointer deltas before %s native bounds calls', (style) => {
    const h = loadPreloadHarness()
    const actions: any[] = []
    h.bridge.onAction((action) => actions.push(action))
    h.bridge.sync({ visible: true, snapshot: snapshot({ style }), position })
    const before = { ...h.bounds() }
    h.ipcHandlers.get('eypc-float:drag-start')!({}, { screenX: 3300.2, screenY: 300.4 })
    h.ipcHandlers.get('eypc-float:drag-move')!({}, { screenX: 3288.8, screenY: 325.9 })
    expect(h.bounds()).toEqual({ ...before, x: Math.round(before.x - 11.4), y: Math.round(before.y + 25.5) })
    expect(h.bounds()).not.toEqual(before)
    h.ipcHandlers.get('eypc-float:drag-end')!({}, {})
    expect(actions).toHaveLength(1)
    expect(Object.values(h.bounds()).every(Number.isInteger)).toBe(true)
    h.bridge.close()
  })
  it('does not persist failed native positioning', () => {
    const h = loadPreloadHarness()
    const actions: any[] = []
    h.bridge.onAction((action) => actions.push(action))
    h.bridge.sync({ visible: true, snapshot: snapshot({ style: 'edge' }), position })
    h.ipcHandlers.get('eypc-float:drag-start')!({}, { screenX: 3357, screenY: 300 })
    h.ipcHandlers.get('eypc-float:drag-move')!({}, { screenX: 3000, screenY: 200 })
    h.floatWindow.setBounds.mockImplementationOnce(() => { throw new Error('native positioning failed') })
    h.ipcHandlers.get('eypc-float:drag-end')!({}, {})
    expect(actions).toEqual([])
    expect(state(h.sent).placement.bounds.x + state(h.sent).placement.rail.x).toBe(3352)
    h.bridge.close()
  })
  it('returns to an absent preferred screen after reconnect without rewriting its preference', () => {
    const h = loadPreloadHarness()
    const actions: any[] = []
    h.bridge.onAction((action) => actions.push(action))
    const preferred = { ...position, displayId: 'external', displayHint: { bounds: { x: 4000, y: 0, width: 1200, height: 800 } } }
    h.bridge.sync({ visible: true, snapshot: snapshot({ style: 'edge' }), position: preferred })
    expect(state(h.sent).placement.bounds.x + state(h.sent).placement.rail.x).toBe(3352)
    h.displays.push({ id: 'external', bounds: preferred.displayHint.bounds, workArea: preferred.displayHint.bounds })
    h.bridge.sync({ visible: true, snapshot: snapshot({ style: 'edge' }), position: preferred })
    expect(state(h.sent).placement.bounds.x + state(h.sent).placement.rail.x).toBe(5192)
    expect(actions).toEqual([])
    h.bridge.close()
  })
})


describe('float movement and corner parking', () => {
  const position = { version: 2, displayId: 'right', edge: 'right', edgeOffset: .5 }
  const state = (h: ReturnType<typeof loadPreloadHarness>) => h.sent.filter((item) => item.channel === 'eypc-float:state').at(-1)!.payload as any
  const compactY = (h: ReturnType<typeof loadPreloadHarness>) => h.bounds().y + state(h).compactOffset.y

  it.each(['water', 'card'] as const)('drags parked %s to the top after macOS stops moving the native viewport', (style) => {
    const top = -68
    const x = style === 'water' ? 3266 : 3204
    const savedStart = { ...position, x, y: 650, placed: 'free' }
    const parked = () => {
      const h = loadPreloadHarness({ minimumY: top })
      h.displays[1]!.workArea = { ...h.displays[1]!.bounds, y: top, height: 868 }
      Object.assign(h.floatWindow, { setIgnoreMouseEvents: vi.fn() })
      return h
    }
    const h = parked()
    const actions: any[] = []
    h.bridge.onAction((action) => actions.push(action))
    h.bridge.sync({ visible: true, snapshot: snapshot({ style }), position: savedStart })
    expect(state(h).parked).toBe(true)
    expect(compactY(h)).toBe(650)
    const before = h.bounds()
    h.ipcHandlers.get('eypc-float:drag-start')!({}, { screenX: x + 40, screenY: 715 })
    h.ipcHandlers.get('eypc-float:drag-move')!({}, { screenX: x + 40, screenY: 155 })
    expect(h.bounds()).toMatchObject({ y: top, width: before.width, height: before.height })
    expect(compactY(h)).toBe(90)
    h.ipcHandlers.get('eypc-float:drag-move')!({}, { screenX: x + 40, screenY: top + 65 })
    expect(compactY(h)).toBe(top)
    h.ipcHandlers.get('eypc-float:drag-end')!({}, {})
    expect(actions).toHaveLength(1)
    const saved = actions[0].args.position
    expect(saved).toMatchObject({ x, y: top, placed: 'free', displayId: 'right' })
    expect(compactY(h)).toBe(top)
    const reloaded = parked()
    reloaded.bridge.sync({ visible: true, snapshot: snapshot({ style }), position: saved })
    expect(compactY(reloaded)).toBe(top)
    const viewport = reloaded.bounds()
    setExpansion(reloaded.ipcHandlers, true, false)
    expect(state(reloaded)).toMatchObject({ expanded: true, corner: 'top-right' })
    expect(reloaded.bounds()).toEqual(viewport)
    setExpansion(reloaded.ipcHandlers, false, false)
    expect(compactY(reloaded)).toBe(top)
    h.bridge.close(); reloaded.bridge.close()
  })

  it('saves a parked water drop even when only the compact anchor moves inside the viewport', () => {
    const top = -68
    const h = loadPreloadHarness({ minimumY: top })
    h.displays[1]!.workArea = { ...h.displays[1]!.bounds, y: top, height: 650 }
    Object.assign(h.floatWindow, { setIgnoreMouseEvents: vi.fn() })
    const actions: any[] = []
    h.bridge.onAction((action) => actions.push(action))
    h.bridge.sync({ visible: true, snapshot: snapshot({ style: 'water' }),
      position: { ...position, x: 3266, y: 260, placed: 'free' } })
    const before = h.bounds()
    expect(before.y).toBe(top)
    h.ipcHandlers.get('eypc-float:drag-start')!({}, { screenX: 3306, screenY: 325 })
    h.ipcHandlers.get('eypc-float:drag-move')!({}, { screenX: 3306, screenY: 65 })
    expect(h.bounds()).toEqual(before)
    expect(compactY(h)).toBe(0)
    h.ipcHandlers.get('eypc-float:drag-end')!({}, {})
    expect(actions).toHaveLength(1)
    expect(actions[0].args.position).toMatchObject({ placed: 'free', y: 0 })
    h.bridge.close()
  })

  it.each(['water', 'card'] as const)('moves %s without docking or changing style', (style) => {
    const h = loadPreloadHarness()
    h.displays[1]!.workArea = { ...h.displays[1]!.bounds, y: -68, height: 868 }
    const nativeSet = h.floatWindow.setBounds.getMockImplementation()!
    h.floatWindow.setBounds.mockImplementation((bounds) => nativeSet({ ...bounds, y: Math.max(-68, bounds.y) }))
    const actions: any[] = []
    h.bridge.onAction((action) => actions.push(action))
    h.bridge.sync({ visible: true, snapshot: snapshot({ style, baseRevision: 10 }), position })
    const before = h.bounds()
    h.ipcHandlers.get('eypc-float:drag-start')!({}, { screenX: before.x + 20, screenY: before.y + 20 })
    h.ipcHandlers.get('eypc-float:drag-move')!({}, { screenX: before.x + 20, screenY: -100 })
    h.ipcHandlers.get('eypc-float:drag-end')!({}, {})
    expect(actions).toHaveLength(1)
    expect(actions[0].args.displayStyle).toBeUndefined()
    expect(actions[0].args.position).toMatchObject({ placed: 'free', edge: 'right', displayId: 'right' })
    expect(state(h).style).toBe(style)
    expect(state(h).edge).toBe('right')
    const dropped = h.bounds()
    h.bridge.sync({ visible: true, snapshot: snapshot({ style, baseRevision: 11 }), position })
    expect(state(h).style).toBe(style)
    expect(h.bounds()).toEqual(dropped)
    h.bridge.close()
  })
  it.each(['water', 'card'] as const)('parks %s on the nearest vertical corner when settings select the edge rail', (style) => {
    const h = loadPreloadHarness()
    h.displays[1]!.workArea = { ...h.displays[1]!.bounds, y: -68, height: 868 }
    const nativeSet = h.floatWindow.setBounds.getMockImplementation()!
    h.floatWindow.setBounds.mockImplementation((bounds) => nativeSet({ ...bounds, y: Math.max(-68, bounds.y) }))
    const actions: any[] = []
    h.bridge.onAction((action) => actions.push(action))
    h.bridge.sync({ visible: true, snapshot: snapshot({ style, baseRevision: 10 }), position })
    h.bridge.sync({ visible: true, snapshot: snapshot({ style: 'edge', baseRevision: 11 }), position })
    expect(actions).toHaveLength(1)
    expect(actions[0].args.displayStyle).toBeUndefined()
    expect(actions[0].args.position).toMatchObject({ edge: 'right', x: 3352, y: -68, displayId: 'right' })
    expect(actions[0].args.position.placed).toBeUndefined()
    expect(state(h)).toMatchObject({ style: 'edge', edge: 'right', expanded: false, placement: { rail: { width: 8, height: 120 } } })
    const parked = h.bounds()
    expect(parked.y + state(h).placement.rail.y).toBe(-68)
    const saved = actions[0].args.position
    h.bridge.sync({ visible: true, snapshot: snapshot({ style: 'edge', baseRevision: 12 }), position: saved })
    expect(h.bounds()).toEqual(parked)
    const fresh = loadPreloadHarness({ minimumY: -68 })
    fresh.displays[1]!.workArea = h.displays[1]!.workArea
    const freshSet = fresh.floatWindow.setBounds.getMockImplementation()!
    fresh.floatWindow.setBounds.mockImplementation((bounds) => freshSet({ ...bounds, y: Math.max(-68, bounds.y) }))
    fresh.bridge.sync({ visible: true, snapshot: snapshot({ style: 'edge' }), position: saved })
    expect(fresh.bounds()).toEqual(parked)
    h.bridge.sync({ visible: true, snapshot: snapshot({ style, baseRevision: 13 }), position: saved })
    expect(state(h).style).toBe(style)
    h.bridge.close(); fresh.bridge.close()
  })
  it.each(['cancel', 'failed', 'click'])('retains water style and settings on %s', (finish) => {
    const h = loadPreloadHarness()
    const actions: any[] = []
    h.bridge.onAction((action) => actions.push(action))
    h.bridge.sync({ visible: true, snapshot: snapshot({ style: 'water' }), position })
    const before = h.bounds()
    h.ipcHandlers.get('eypc-float:drag-start')!({}, { screenX: 3300, screenY: 300 })
    if (finish !== 'click') h.ipcHandlers.get('eypc-float:drag-move')!({}, { screenX: 3300, screenY: 100 })
    if (finish === 'failed') h.floatWindow.setBounds.mockImplementationOnce(() => { throw new Error('write rejected') })
    h.ipcHandlers.get(finish === 'cancel' ? 'eypc-float:interaction-cancel' : 'eypc-float:drag-end')!({}, {})
    expect(state(h).style).toBe('water')
    expect(h.bounds()).toEqual(before)
    expect(actions).toEqual([])
    h.bridge.close()
  })
})


it('pins a free water drop to the same corner on the second hover', async () => {
  const h = loadPreloadHarness()
  const position = { version: 2, displayId: 'right', x: 3266, y: -100, edge: 'right' as const, placed: 'free' as const }
  h.bridge.sync({ visible: true, snapshot: snapshot(), position })
  const collapsed = { ...h.bounds() }
  expect(collapsed).toMatchObject({ x: 3266, y: -100, width: 94, height: 94 })
  setExpansion(h.ipcHandlers, true, false)
  const opened = { ...h.bounds() }
  expect(opened.x + opened.width).toBe(collapsed.x + collapsed.width)
  expect(opened.y).toBe(collapsed.y)
  expect(opened.width).toBeGreaterThan(collapsed.width)
  expect(opened.height).toBeGreaterThan(collapsed.height)

  h.floatWindow.setOpacity = (value: number) => {
    if (value === 1) h.floatWindow.setBounds({ x: 1, y: 2, width: collapsed.width, height: collapsed.height })
  }
  setExpansion(h.ipcHandlers, false, false)
  expect(h.bounds()).toEqual(collapsed)
  await new Promise((resolve) => setTimeout(resolve, 60))
  expect(h.bounds()).toEqual(collapsed)

  const stripped = { version: 2, displayId: 'right', x: 3266, y: -100, edge: 'right' as const }
  h.bridge.sync({ visible: true, snapshot: snapshot({ baseRevision: 2 }), position: stripped })
  setExpansion(h.ipcHandlers, true, false)
  expect(h.bounds()).toEqual(opened)
  setExpansion(h.ipcHandlers, false, false)
  await new Promise((resolve) => setTimeout(resolve, 60))
  expect(h.bounds()).toEqual(collapsed)
  h.bridge.close()
})

it('keeps Windows water in the per-pixel rendering path across repeated expansion', async () => {
  vi.useFakeTimers()
  const h = loadPreloadHarness({ platform: 'win32', captureDiagnostics: true })
  const setOpacity = vi.fn()
  h.floatWindow.setOpacity = setOpacity
  h.bridge.sync({
    visible: true, snapshot: snapshot(),
    position: { version: 2, displayId: 'right', x: 3266, y: -100, edge: 'right', placed: 'free' }
  })
  const collapsed = { ...h.bounds() }
  for (let iteration = 0; iteration < 3; iteration += 1) {
    setExpansion(h.ipcHandlers, true, false)
    expect(h.bounds().x + h.bounds().width).toBe(collapsed.x + collapsed.width)
    expect(h.bounds().y).toBe(collapsed.y)
    setExpansion(h.ipcHandlers, false, false)
    await vi.advanceTimersByTimeAsync(60)
    expect(h.bounds()).toEqual(collapsed)
  }
  expect(setOpacity).not.toHaveBeenCalled()
  expect(h.floatWindow.webContents.invalidate).toHaveBeenCalledTimes(6)
  expect(h.diagnosticEvents.filter((entry) => entry.event === 'backing-repaint')).toHaveLength(6)
  h.bridge.close()
})

it.each(['water', 'card', 'edge'] as const)('reaches pixel capture through the Windows entry and IPC across repeated %s expansion', async (style) => {
  vi.useFakeTimers()
  const h = loadPreloadHarness({ platform: 'win32', captureDiagnostics: true, capturePaint: true })
  h.bridge.sync({
    visible: true, snapshot: snapshot({ style }),
    position: { version: 2, displayId: 'right', x: 3266, y: -100, edge: 'right', placed: 'free' }
  })
  for (let requestId = 1; requestId <= 4; requestId += 1) {
    const expanded = requestId % 2 === 1
    h.ipcHandlers.get('eypc-float:expansion')?.({}, { expanded, requestId })
    acknowledgeFloatTransition(h.ipcHandlers)
    await vi.advanceTimersByTimeAsync(200)
  }
  expect(h.capturePage).toHaveBeenCalledTimes(4)
  expect(h.captureDisplay).toHaveBeenCalledTimes(8)
  const initialSequence = style === 'edge' ? 0 : 1
  expect(h.diagnosticEvents.filter((entry) => entry.scope === 'float-paint' && entry.event === 'capture')).toMatchObject([
    { outcome: 'observed', details: { requestId: 1, sequence: initialSequence + 1, expanded: true } },
    { outcome: 'observed', details: { requestId: 2, sequence: initialSequence + 2, expanded: false } },
    { outcome: 'observed', details: { requestId: 3, sequence: initialSequence + 3, expanded: true } },
    { outcome: 'observed', details: { requestId: 4, sequence: initialSequence + 4, expanded: false } }
  ])
  h.bridge.close()
})

it('captures the latest Windows IPC geometry after an older capture becomes stale', async () => {
  vi.useFakeTimers()
  const h = loadPreloadHarness({ platform: 'win32', captureDiagnostics: true, capturePaint: true })
  let finish: ((value: any) => void) | undefined
  h.captureDisplay.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve }))
  h.bridge.sync({ visible: true, snapshot: snapshot(), position: {} })
  for (let requestId = 1; requestId <= 3; requestId += 1) {
    h.ipcHandlers.get('eypc-float:expansion')?.({}, { expanded: requestId % 2 === 1, requestId })
    acknowledgeFloatTransition(h.ipcHandlers)
    await vi.advanceTimersByTimeAsync(150)
  }
  finish?.([])
  await vi.advanceTimersByTimeAsync(0)
  expect(h.diagnosticEvents.filter((entry) => entry.scope === 'float-paint' && entry.event === 'capture')).toMatchObject([
    { outcome: 'stale', details: { requestId: 1, sequence: 2 } },
    { outcome: 'observed', details: { requestId: 3, sequence: 4, expanded: true } }
  ])
  expect(h.capturePage).toHaveBeenCalledTimes(1)
  h.bridge.close()
})

it('reports the loaded Windows paint module and its debug gate without taking pixels', async () => {
  vi.useFakeTimers()
  const h = loadPreloadHarness({
    platform: 'win32', captureDiagnostics: true, capturePaint: true, diagnosticsLevel: 'info'
  })
  h.bridge.sync({ visible: true, snapshot: snapshot(), position: {} })
  setExpansion(h.ipcHandlers, true, false)
  await vi.advanceTimersByTimeAsync(200)
  expect(h.diagnosticEvents).toContainEqual(expect.objectContaining({
    scope: 'float-paint', event: 'module-load', outcome: 'ready'
  }))
  expect(h.diagnosticEvents).toContainEqual(expect.objectContaining({
    scope: 'float-paint', event: 'capture-skipped', outcome: 'debug-required'
  }))
  expect(h.captureDisplay).not.toHaveBeenCalled()
  expect(h.capturePage).not.toHaveBeenCalled()
  h.bridge.close()
})

it('drops delayed Windows collapsed repaint when the next expansion has already begun', async () => {
  vi.useFakeTimers()
  const h = loadPreloadHarness({ platform: 'win32', captureDiagnostics: true })
  h.bridge.sync({ visible: true, snapshot: snapshot(), position: {} })
  setExpansion(h.ipcHandlers, true, false)
  setExpansion(h.ipcHandlers, false, false)
  setExpansion(h.ipcHandlers, true, false)
  const expanded = { ...h.bounds() }
  await vi.advanceTimersByTimeAsync(60)
  expect(h.floatWindow.webContents.invalidate).not.toHaveBeenCalled()
  expect(h.bounds()).toEqual(expanded)
  h.bridge.close()
})

it('records Windows expansion bounds, settled bounds and renderer visibility without page content', async () => {
  const h = loadPreloadHarness({ platform: 'win32', captureDiagnostics: true })
  const position = { version: 2, displayId: 'right', x: 3266, y: -100, edge: 'right', placed: 'free' }
  h.bridge.sync({ visible: true, snapshot: snapshot(), position })
  setExpansion(h.ipcHandlers, true, false)
  const expansion = h.diagnosticEvents.find((entry) => entry.event === 'expansion' && entry.details?.expanded === true)
  expect(expansion).toMatchObject({
    scope: 'float-geometry', outcome: 'applied',
    details: { sequence: 2, expanded: true, free: true, before: { x: 3266, y: -100 }, target: h.bounds(), actual: h.bounds() }
  })
  h.ipcHandlers.get('eypc-float:render-observed')?.({}, {
    expanded: true, panelPresent: true, panelVisible: true, viewportWidth: 360, viewportHeight: 400, content: 'private'
  })
  expect(h.diagnosticEvents.find((entry) => entry.event === 'renderer-observed')?.details).toMatchObject({
    expanded: true, panelPresent: true, panelVisible: true, viewportWidth: 360
  })
  expect(JSON.stringify(h.diagnosticEvents)).not.toContain('private')
  await new Promise((resolve) => setTimeout(resolve, 180))
  expect(h.diagnosticEvents.find((entry) => entry.event === 'expansion-settled' && entry.details?.sequence === 2)).toMatchObject({
    outcome: 'matched', details: { sequence: 2, actual: h.bounds() }
  })
  h.bridge.close()
})

it('reports the rendered Windows panel after an expansion state change', async () => {
  const h = loadFloatRendererPreloadHarness('win32')
  h.ipcHandlers.get('eypc-float:state')?.({}, { expanded: true })
  await new Promise((resolve) => setTimeout(resolve, 150))
  expect(h.sent).toContainEqual({
    channel: 'eypc-float:render-observed',
    payload: expect.objectContaining({
      expanded: true, panelPresent: true, compactPresent: false, panelVisible: true,
      viewportWidth: 360, viewportHeight: 400, panelWidth: 348, panelHeight: 388,
      intersectsViewport: true, documentVisible: true, panelOpacity: 1
    })
  })
})

it.each([{ x: 500 }, { opacity: '0' }])('does not report a clipped or transparent Windows panel as visible: %j', async (renderOptions) => {
  const h = loadFloatRendererPreloadHarness('win32', renderOptions)
  h.ipcHandlers.get('eypc-float:state')?.({}, { expanded: true, expansionRequestId: 7, geometrySequence: 3, windowGeneration: 2 })
  await new Promise((resolve) => setTimeout(resolve, 150))
  expect(h.sent.find((entry) => entry.channel === 'eypc-float:render-observed')?.payload).toMatchObject({
    requestId: 7, geometrySequence: 3, windowGeneration: 2, panelPresent: true, panelVisible: false
  })
})

it('records repeated Windows requests and interactions without flooding pointer frames', async () => {
  const renderer = loadFloatRendererPreloadHarness('win32')
  renderer.bridge.setExpansion(true)
  renderer.bridge.setExpansion(true)
  expect(renderer.sent.filter((entry) => entry.channel === 'eypc-float:expansion').map((entry) => entry.payload.requestId)).toEqual([1, 2])
  const details = { blocked: true, reason: 'host-expanded', hostExpanded: true }
  renderer.bridge.observeInteraction('compact-hover', details)
  renderer.bridge.observeInteraction('compact-hover', details)
  expect(renderer.sent.filter((entry) => entry.channel === 'eypc-float:interaction-observed')).toHaveLength(1)
  renderer.bridge.observeInteraction('hover-leave', {})
  renderer.bridge.observeInteraction('compact-hover', details)
  expect(renderer.sent.filter((entry) => entry.channel === 'eypc-float:interaction-observed')).toHaveLength(3)
  renderer.ipcHandlers.get('eypc-float:state')?.({}, { expanded: true, expansionRequestId: 1 })
  await new Promise((resolve) => setTimeout(resolve, 150))
  renderer.ipcHandlers.get('eypc-float:state')?.({}, { expanded: true, expansionRequestId: 2 })
  await new Promise((resolve) => setTimeout(resolve, 150))
  expect(renderer.sent.filter((entry) => entry.channel === 'eypc-float:render-observed').map((entry) => entry.payload.requestId)).toEqual([1, 2])
})

it('records ignored Windows expansion and native failures with their request ids', () => {
  const h = loadPreloadHarness({ platform: 'win32', captureDiagnostics: true })
  h.bridge.sync({ visible: true, snapshot: snapshot(), position: {} })
  h.ipcHandlers.get('eypc-float:drag-start')?.({}, { screenX: 2500, screenY: 300 })
  h.ipcHandlers.get('eypc-float:expansion')?.({}, { expanded: true, requestId: 4 })
  expect(h.diagnosticEvents.find((entry) => entry.event === 'expansion-request')).toMatchObject({
    outcome: 'ignored-interaction', details: { requestId: 4, dragging: true }
  })
  h.ipcHandlers.get('eypc-float:interaction-cancel')?.({}, {})
  const getBounds = h.floatWindow.getBounds
  h.floatWindow.getBounds = () => { throw new TypeError('private native failure') }
  h.ipcHandlers.get('eypc-float:expansion')?.({}, { expanded: true, requestId: 5 })
  expect(h.diagnosticEvents.find((entry) => entry.event === 'expansion' && entry.outcome === 'failed')).toMatchObject({
    code: 'native-call-failed', details: { requestId: 5, errorName: 'TypeError' }
  })
  expect(JSON.stringify(h.diagnosticEvents)).not.toContain('private native failure')
  h.floatWindow.getBounds = getBounds
  h.bridge.close()
})

it('crops only the water top padding and restores its paint anchor after cancel and expansion', () => {
  const h = loadPreloadHarness()
  const position = { version: 2, displayId: 'right', edge: 'top', edgeOffset: .5 }
  h.bridge.sync({ visible: true, snapshot: snapshot({ style: 'water' }), position })
  const before = h.bounds()
  expect(before).toMatchObject({ y: -100, width: 94, height: 94 })
  h.ipcHandlers.get('eypc-float:drag-start')!({}, { screenX: before.x + 40, screenY: -40 })
  h.ipcHandlers.get('eypc-float:drag-move')!({}, { screenX: before.x + 70, screenY: 40 })
  h.ipcHandlers.get('eypc-float:interaction-cancel')!({}, {})
  expect(h.bounds()).toEqual(before)
  setExpansion(h.ipcHandlers, true, false)
  setExpansion(h.ipcHandlers, false, false)
  expect(h.bounds()).toEqual(before)
  h.bridge.close()
})
