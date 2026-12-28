import { Buffer } from 'node:buffer'
import crypto from 'node:crypto'
import { EventEmitter } from 'node:events'
import { appendFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import * as pathModule from 'node:path'
import { performance } from 'node:perf_hooks'
import { resolve } from 'node:path'
import vm from 'node:vm'
import { afterEach, describe, expect, it, vi } from 'vitest'

// A timed-out async test never reaches its own finally block. Its fake
// clock must not freeze the following test's host and App Server timers.
afterEach(() => {
  if (vi.isFakeTimers()) vi.useRealTimers()
})

// The Host can defer its fallback inventory read by 1 s. Only use this
// for initial membership, never for the latency of subsequent live events.
function waitForColdInventory<T>(check: () => T) {
  return vi.waitFor(check, { timeout: 2_500 })
}

const nodeRequire = createRequire(import.meta.url)
const TEST_PRELOAD_ROOT = process.env.EYPC_TEST_PRELOAD_ROOT || resolve(process.cwd(), 'preload')
const TEST_RUNTIME_IDENTITY = {
  revision: 'runtime-identity-v2',
  artifactState: 'artifact-ready',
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

describe('first-turn scheduling before bulk projection', () => {
  it.each([
    { label: 'a current first turn', current: true, lifetime: 100, wait: true },
    { label: 'an obsolete scope', current: false, lifetime: 100, wait: false },
    { label: 'an expired first turn', current: true, lifetime: 0, wait: false }
  ])('checks queued reads for $label and respects the original deadline', async ({ current, lifetime, wait }) => {
    vi.useFakeTimers()
    const { createFirstTurnScheduling } = nodeRequire(resolve(TEST_PRELOAD_ROOT, 'codex/first-turn-scheduling.cjs'))
    const reads = new Map<Promise<void>, Map<string, { scope: string; firstTurnUntil: number }>>()
    const scheduler = createFirstTurnScheduling({
      timers: { setTimeout, clearTimeout }, reads, scopeCurrent: (scope: string) => scope === 'current'
    })
    const deadline = Date.now() + lifetime
    // Model an already queued native callback. A microtask-only yield can miss
    // its foreground read and let a synchronous projection run ahead of it.
    const events: string[] = []
    setTimeout(() => {
      events.push('queued')
      reads.set(new Promise<void>(() => {}), new Map([
        ['root', { scope: current ? 'current' : 'stale', firstTurnUntil: deadline }]
      ]))
    }, 0)
    const bulk = scheduler.beforeBulkWork().then(() => events.push('bulk'))
    await vi.advanceTimersByTimeAsync(0)
    if (wait) {
      await vi.advanceTimersByTimeAsync(lifetime - 1)
      expect(events).toEqual(['queued'])
      await vi.advanceTimersByTimeAsync(1)
    }
    expect(events).toEqual(['queued', 'bulk'])
    await bulk
  })
})

function storageForIsolatedPreload() {
  const data = new Map<string, unknown>()
  return { getItem: (key: string) => data.get(key), setItem: (key: string, value: unknown) => { data.set(key, value) } }
}

function handshakeTestRuntime(platform: Record<string, any>) {
  const handshake = platform.runtimeIdentity.handshake({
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
  if (handshake.status !== 'host-loaded') throw new Error('test preload identity handshake failed')
}

interface RpcFrame {
  id?: number
  method: string
  params?: Record<string, unknown>
}

class FakeCodexProcess extends EventEmitter {
  pid = 101
  stdout = new EventEmitter()
  stderr = new EventEmitter()
  exitCode: number | null = null
  killed = false
  endCalls = 0
  writes: RpcFrame[] = []
  threadRecencyOffset = 0
  bulkInventoryCount = 0
  transientTurnsFailures = 0
  holdFirstPromptPages = false
  archiveThreadId = '42345678-1234-4234-8234-123456789abc'
  archiveThreadStatus: string | null = 'notLoaded'
  archiveThreadRecency = 2_000_000_070
  archivedIds = new Set<string>()
  unarchivedListReadCount = 0
  archivedListReadCount = 0
  revertArchiveOnArchivedListRead = 0
  omittedIds = new Set<string>()
  inventoryPageSize = 0
  cursorLoop = false
  projectBatchMode = false
  archiveNoopIds = new Set<string>()
  emptyTurnIds = new Set<string>()
  unavailableLatestTurnIds = new Set<string>()
  missingTurnStartedAtIds = new Set<string>()
  missingTurnCompletedAtIds = new Set<string>()
  inProgressTurnIds = new Set<string>()
  turnOverrides = new Map<string, { id: string; status: 'inProgress' | 'completed' | 'interrupted' | 'failed'; startedAt: number | null; completedAt?: number }>()
  failedTurnIds = new Set<string>()
  interruptedTurnIds = new Set<string>()
  rolloutTexts = new Map<string, string>()
  externalOpenRolloutIds = new Set<string>()
  createdThreadId = '92345678-1234-4234-8234-123456789abc'
  createdModelOverride = ''
  failTurnStart = false
  failCreateCleanup = false
  supportsDefaultCollaborationMode = false
  omitPlanExecutionModel = false
  failThreadResume = false
  invalidExecuteTurnStart = false
  includeCreatedThreadInInventory = false
  statusOverrides = new Map<string, string>()
  forkedFromIds = new Map<string, string>()
  sessionIds = new Map<string, string>()
  threadSources = new Map<string, unknown>()
  parentThreadIds = new Map<string, string>()
  createdThreadReadMisses = 0
  holdNextLatestTurnRead = false
  heldLatestTurnReads: RpcFrame[] = []
  goalStates = new Map<string, { status: 'active' | 'paused' | 'blocked' | 'usageLimited' | 'budgetLimited' | 'complete'; updatedAt: number }>()
  unsupportedGoalGet = false
  transientGoalFailures = 0
  holdNextGoalRead = false
  heldGoalReads: RpcFrame[] = []
  heldMethods = new Set<string>()

  constructor(
    private readonly failInitialize = false,
    private readonly exitOnEnd = true,
    private readonly failMissingNode = false,
    public unsupportedTurnsList = false
  ) {
    super()
  }

  private lineageFor(threadId: string) {
    return {
      ...(this.threadSources.has(threadId) ? { threadSource: this.threadSources.get(threadId) } : {}),
      ...(this.parentThreadIds.has(threadId) ? { parentThreadId: this.parentThreadIds.get(threadId) } : {}),
      ...(this.sessionIds.has(threadId) ? { sessionId: this.sessionIds.get(threadId) } : {}),
      ...(this.forkedFromIds.has(threadId) ? { forkedFromId: this.forkedFromIds.get(threadId) } : {})
    }
  }

  stdin = {
    write: (line: string, sent?: () => void) => {
      if (sent) queueMicrotask(sent)
      const frame = JSON.parse(line) as RpcFrame
      this.writes.push(frame)
      if (!Number.isInteger(frame.id)) return true
      if (this.heldMethods.has(frame.method)) return true
      if (this.failMissingNode && frame.method === 'initialize') {
        queueMicrotask(() => {
          this.stderr.emit('data', 'env: node: No such file or directory\n')
          this.exitCode = 127
          this.emit('exit', 127)
        })
        return true
      }
      if (this.failInitialize && frame.method === 'initialize') {
        queueMicrotask(() => this.stdout.emit('data', `${JSON.stringify({ id: frame.id, error: { code: -32_000, message: 'initialize failed' } })}\n`))
        return true
      }
      if (this.unsupportedTurnsList && frame.method === 'thread/turns/list') {
        queueMicrotask(() => this.stdout.emit('data', `${JSON.stringify({ id: frame.id, error: { code: -32601, message: 'method not found' } })}\n`))
        return true
      }
      if (this.unsupportedGoalGet && frame.method === 'thread/goal/get') {
        queueMicrotask(() => this.stdout.emit('data', `${JSON.stringify({ id: frame.id, error: { code: -32601, message: 'method not found' } })}\n`))
        return true
      }
      if (this.transientGoalFailures > 0 && frame.method === 'thread/goal/get') {
        this.transientGoalFailures -= 1
        queueMicrotask(() => this.stdout.emit('data', `${JSON.stringify({ id: frame.id, error: { code: -32_000, message: 'transient goal read failure' } })}\n`))
        return true
      }
      if (this.transientTurnsFailures > 0 && frame.method === 'thread/turns/list') {
        this.transientTurnsFailures -= 1
        queueMicrotask(() => this.stdout.emit('data', `${JSON.stringify({ id: frame.id, error: { code: -32_000, message: 'transient turn read failure' } })}\n`))
        return true
      }
      if (this.failThreadResume && frame.method === 'thread/resume') {
        queueMicrotask(() => this.stdout.emit('data', `${JSON.stringify({ id: frame.id, error: { code: -32_000, message: 'thread resume failed' } })}\n`))
        return true
      }
      if (this.holdFirstPromptPages && frame.method === 'thread/turns/list' && frame.params?.limit === 50) return true
      if (frame.method === 'thread/turns/list' && frame.params?.limit === 1) {
        if (this.unavailableLatestTurnIds.has(String(frame.params.threadId))) {
          queueMicrotask(() => this.stdout.emit('data', `${JSON.stringify({ id: frame.id, error: { code: -32_000, message: 'latest turn unavailable' } })}\n`))
          return true
        }
        if (this.holdNextLatestTurnRead) {
          this.holdNextLatestTurnRead = false
          this.heldLatestTurnReads.push(frame)
          return true
        }
      }
      if (frame.method === 'thread/goal/get' && this.holdNextGoalRead) {
        this.holdNextGoalRead = false
        this.heldGoalReads.push(frame)
        return true
      }
      const result = this.responseFor(frame.method, frame.params)
      queueMicrotask(() => this.stdout.emit('data', `${JSON.stringify({ id: frame.id, result })}\n`))
      return true
    },
    end: () => {
      this.endCalls += 1
      if (!this.exitOnEnd || this.exitCode !== null) return
      this.exitCode = 0
      queueMicrotask(() => this.emit('exit', 0))
    }
  }

  private responseFor(method: string, params?: Record<string, unknown>) {
    if (method === 'initialize') return {}
    if (method === 'account/rateLimits/read') {
      return {
        rateLimitsByLimitId: {
          codex: {
            limitId: 'codex',
            planType: 'pro',
            primary: { usedPercent: 20, resetsAt: 2_000_000_000, windowDurationMins: 300 },
            secondary: { usedPercent: 65, resetsAt: 2_000_600_000, windowDurationMins: 10_080 }
          },
          codex_bengalfox: {
            limitId: 'codex_bengalfox',
            limitName: 'GPT-5.3-Codex-Spark',
            primary: { usedPercent: 5, resetsAt: 2_000_700_000, windowDurationMins: 10_080 }
          }
        }
      }
    }
    if (method === 'account/read') return { requiresOpenaiAuth: false, account: { planType: 'pro', accountId: 'private-account' } }
    if (method === 'config/read') return { config: { model: 'gpt-5.6', model_reasoning_effort: 'high', service_tier: 'priority', secret: 'private-config' } }
    if (method === 'model/list') return {
      data: [
        { id: 'gpt-5.6-sol', displayName: 'GPT-5.6 Sol', isDefault: true, inputModalities: ['text'] },
        { id: 'gpt-5.3-codex-spark', displayName: 'GPT-5.3 Codex Spark', inputModalities: ['text'] }
      ]
    }
    if (method === 'collaborationMode/list') return {
      data: this.supportsDefaultCollaborationMode ? [{ mode: 'default' }] : []
    }
    if (method === 'thread/start') return {
      model: this.createdModelOverride || params?.model,
      cwd: typeof params?.cwd === 'string' ? params.cwd : '/tmp/chats',
      thread: {
        id: this.createdThreadId
      }
    }
    if (method === 'turn/start') {
      if (this.failTurnStart) throw new Error('turn start failed')
      if (params?.collaborationMode && this.invalidExecuteTurnStart) return {}
      return { turn: { id: 'turn-created', status: 'inProgress', startedAt: 2_100_000_000 } }
    }
    if (method === 'thread/resume') {
      return {
        thread: {
          id: params?.threadId,
          ...(this.omitPlanExecutionModel ? {} : {
            model: 'gpt-5.6-sol',
            reasoningEffort: 'high'
          })
        }
      }
    }
    if (method === 'thread/list') {
      if (params?.archived === true) {
        this.archivedListReadCount += 1
        if (this.revertArchiveOnArchivedListRead > 0 && this.archivedListReadCount >= this.revertArchiveOnArchivedListRead) {
          this.archivedIds.delete(this.archiveThreadId)
        }
        return this.page([...this.archivedIds].map((id) => ({ id, name: '已归档', status: { type: 'notLoaded', activeFlags: [] }, recencyAt: 2_000_000_000 })), params)
      }
      this.unarchivedListReadCount += 1
      if (this.bulkInventoryCount > 0) {
        return this.page(Array.from({ length: this.bulkInventoryCount }, (_, index) => ({
            id: `${(index + 1).toString(16).padStart(8, '0')}-1234-4234-8234-123456789abc`,
            name: `批量任务 ${index + 1}`,
            status: { type: 'notLoaded', activeFlags: [] },
            recencyAt: 2_100_000_000 - index
          })).filter((thread) => !this.archivedIds.has(thread.id)), params)
      }
      const rows = [
          {
            id: '12345678-1234-4234-8234-123456789abc',
            name: '完善 Codex 悬浮球',
            status: { type: 'active', activeFlags: ['waitingOnUserInput', 'waitingOnApproval', 'privateFlag'] },
            createdAt: 1_800_000_000,
            recencyAt: 2_000_000_100,
            preview: 'private prompt',
            cwd: '/private/workspace',
            turns: [{ text: 'private response' }]
          },
          { id: '22345678-1234-4234-8234-123456789abc', name: '运行中', status: { type: 'active', activeFlags: [] }, recencyAt: 2_000_000_090 },
          { id: '32345678-1234-4234-8234-123456789abc', name: '空闲', status: { type: 'idle', activeFlags: ['waitingOnUserInput'] }, recencyAt: 2_000_000_080 },
          {
            id: '42345678-1234-4234-8234-123456789abc',
            name: '跨端未知',
            status: { type: 'notLoaded', activeFlags: ['waitingOnApproval'] },
            recencyAt: 2_000_000_070 + this.threadRecencyOffset,
            ...(this.rolloutTexts.has(FIXED_THREAD_IDS[3])
              ? { path: `/tmp/.codex/sessions/${FIXED_THREAD_IDS[3]}.jsonl` }
              : {})
          },
          { id: '52345678-1234-4234-8234-123456789abc', name: '系统异常', status: { type: 'systemError', activeFlags: ['waitingOnApproval'] }, recencyAt: 2_000_000_060 },
          ...(this.includeCreatedThreadInInventory
            ? [{ id: this.createdThreadId, name: '刚创建的待输入任务', status: { type: 'active', activeFlags: [] }, recencyAt: 2_000_000_110 }]
            : [])
        ]
      return this.page(rows
        .filter((thread) => !this.archivedIds.has(thread.id) && !this.omittedIds.has(thread.id))
        .map((thread) => ({
          ...thread,
          ...(this.statusOverrides.has(thread.id)
            ? { status: { type: this.statusOverrides.get(thread.id), activeFlags: [] } }
            : {}),
          ...this.lineageFor(thread.id)
        })), params)
    }
    if (method === 'thread/turns/list') {
      const threadId = typeof params?.threadId === 'string' ? params.threadId : ''
      if (this.emptyTurnIds.has(threadId)) return { data: [] }
      const override = this.turnOverrides.get(threadId)
      if (override) {
        return {
          data: [{
            ...override,
            items: [{ text: 'private overridden turn body that must not cross the bridge' }]
          }]
        }
      }
      const isFirstBulkThread = threadId === '00000001-1234-4234-8234-123456789abc'
      const inProgress = this.inProgressTurnIds.has(threadId) || (this.projectBatchMode && isFirstBulkThread)
      const failed = this.failedTurnIds.has(threadId)
      const interrupted = this.interruptedTurnIds.has(threadId)
      return {
        data: [{
          id: `turn-${threadId}`,
          status: inProgress ? 'inProgress' : failed ? 'failed' : interrupted ? 'interrupted' : 'completed',
          ...(this.missingTurnStartedAtIds.has(threadId) ? {} : { startedAt: 1_900_000_000 }),
          ...(inProgress || failed || interrupted || this.missingTurnCompletedAtIds.has(threadId) ? {} : { completedAt: 2_000_000_071 }),
          items: [{ text: 'private turn body that must not cross the bridge' }]
        }]
      }
    }
    if (method === 'thread/goal/get') {
      const threadId = typeof params?.threadId === 'string' ? params.threadId : ''
      const goal = this.goalStates.get(threadId)
      return { goal: goal ? { ...goal, threadId, objective: 'private objective', createdAt: 1_800_000_000, timeUsedSeconds: 17, tokensUsed: 42 } : null }
    }
    if (method === 'thread/read') {
      if (params?.threadId === this.createdThreadId) {
        if (this.createdThreadReadMisses > 0) {
          this.createdThreadReadMisses -= 1
          return { thread: { id: this.archiveThreadId, status: { type: 'notLoaded', activeFlags: [] } } }
        }
        return {
          thread: {
            id: this.createdThreadId,
            name: '刚创建的待输入任务',
            status: { type: 'active', activeFlags: [] },
            recencyAt: 2_000_000_110,
            cwd: '/tmp/chats',
            ...(this.rolloutTexts.has(this.createdThreadId)
              ? { source: 'cli', path: '/tmp/.codex/sessions/' + this.createdThreadId + '.jsonl' } : {}),
            model: 'gpt-5.6-sol',
            reasoningEffort: 'high',
            ...this.lineageFor(this.createdThreadId)
          }
        }
      }
      if (this.projectBatchMode && typeof params?.threadId === 'string') {
        const index = Number.parseInt(params.threadId.slice(0, 8), 16) - 1
        const isBulk = this.bulkInventoryCount > 0
        const fixedRecency = [2_000_000_100, 2_000_000_090, 2_000_000_080, 2_000_000_070 + this.threadRecencyOffset, 2_000_000_060]
        return {
          thread: {
            id: params.threadId,
            name: `批量任务 ${index + 1}`,
            status: { type: index === 0 ? 'active' : 'notLoaded', activeFlags: [] },
            recencyAt: isBulk ? 2_100_000_000 - index : fixedRecency[index]
          }
        }
      }
      return {
        thread: {
          id: this.archiveThreadId,
          name: '跨端未知',
          status: this.archiveThreadStatus ? { type: this.archiveThreadStatus, activeFlags: [] } : {},
          recencyAt: this.archiveThreadRecency,
          preview: 'private archive preview',
          cwd: '/private/archive-workspace',
          ...(this.omitPlanExecutionModel ? {} : {
            model: 'gpt-5.6-sol',
            reasoningEffort: 'high'
          }),
          turns: [{ text: 'private archive turn' }],
          ...this.lineageFor(this.archiveThreadId)
        }
      }
    }
    if (method === 'thread/archive') {
      if (this.failCreateCleanup && params?.threadId === this.createdThreadId) throw new Error('cleanup failed')
      if (typeof params?.threadId === 'string' && !this.archiveNoopIds.has(params.threadId)) this.archivedIds.add(params.threadId)
      return {}
    }
    throw new Error(`unexpected RPC method: ${method}`)
  }

  private page<T>(rows: T[], params?: Record<string, unknown>) {
    const pageSize = this.inventoryPageSize > 0 ? this.inventoryPageSize : Math.max(1, rows.length)
    const cursor = typeof params?.cursor === 'string' ? params.cursor : ''
    const offset = cursor.startsWith('offset:') ? Number.parseInt(cursor.slice(7), 10) || 0 : 0
    const data = rows.slice(offset, offset + pageSize)
    if (offset + pageSize >= rows.length) return { data }
    return { data, nextCursor: this.cursorLoop ? 'loop' : `offset:${offset + pageSize}` }
  }

  releaseHeldLatestTurnReads() {
    for (const frame of this.heldLatestTurnReads.splice(0)) {
      const result = this.responseFor(frame.method, frame.params)
      queueMicrotask(() => this.stdout.emit('data', `${JSON.stringify({ id: frame.id, result })}\n`))
    }
  }

  releaseHeldGoalReads() {
    for (const frame of this.heldGoalReads.splice(0)) {
      const result = this.responseFor(frame.method, frame.params)
      queueMicrotask(() => this.stdout.emit('data', `${JSON.stringify({ id: frame.id, result })}\n`))
    }
  }
}

class FakeCodexDesktopSocket extends EventEmitter {
  writable = true
  failArchiveBroadcast = false
  streamOwnerConnected = true
  activeSnapshotThreadIds = new Set<string>()
  waitingInputSnapshotThreadIds = new Set<string>([FIXED_THREAD_IDS[0]])
  waitingApprovalSnapshotThreadIds = new Set<string>()
  planImplementationSnapshotThreadIds = new Set<string>()
  planChoiceSnapshotThreadIds = new Set<string>()
  unreadSnapshotThreadIds = new Set<string>([FIXED_THREAD_IDS[3]])
  sideConversationParents = new Map<string, string>()
  writes: Array<Record<string, any>> = []

  open() {
    this.writable = true
    queueMicrotask(() => this.emit('connect'))
    return this
  }

  write(frame: Buffer, callback?: () => void) {
    const length = frame.readUInt32LE(0)
    const message = JSON.parse(frame.subarray(4, length + 4).toString('utf8')) as Record<string, any>
    this.writes.push(message)
    if (this.failArchiveBroadcast && message.type === 'broadcast' && message.method === 'thread-archived') {
      throw new Error('archive broadcast failed')
    }
    queueMicrotask(() => callback?.())
    if (message.type === 'request' && message.method === 'initialize') {
      this.push({
        type: 'response',
        method: 'initialize',
        requestId: message.requestId,
        resultType: 'success',
        result: { clientId: 'eypc-test-client' }
      })
    }
    if (this.streamOwnerConnected && message.type === 'broadcast' && message.method === 'thread-stream-following-changed' && message.params?.following === true) {
      const threadId = message.params.conversationId as string
      const waitingInput = this.waitingInputSnapshotThreadIds.has(threadId)
      const waitingApproval = this.waitingApprovalSnapshotThreadIds.has(threadId)
      const planImplementation = this.planImplementationSnapshotThreadIds.has(threadId)
      const planChoice = this.planChoiceSnapshotThreadIds.has(threadId)
      const activeSnapshot = waitingInput || waitingApproval || planImplementation || planChoice || this.activeSnapshotThreadIds.has(threadId)
      const sideParentThreadId = this.sideConversationParents.get(threadId)
      this.push({
        type: 'broadcast',
        method: 'thread-stream-state-changed',
        sourceClientId: 'codex-desktop-owner',
        version: 11,
        params: {
          hostId: 'local',
          conversationId: threadId,
          change: {
            type: 'snapshot',
            revision: 1,
            conversationState: {
              ...(sideParentThreadId ? { sideConversation: true, forkedFromId: sideParentThreadId } : {}),
              threadRuntimeStatus: { type: activeSnapshot ? 'active' : 'idle', activeFlags: [] },
              resumeState: '',
              hasUnreadTurn: this.unreadSnapshotThreadIds.has(threadId),
              requests: [
                ...(waitingInput ? [{ type: 'userInput', method: 'requestUserInput' }] : []),
                ...(waitingApproval ? [{ type: 'approval', method: 'requestApproval' }] : []),
                ...(planImplementation ? [{ type: 'plan', method: 'item/plan/requestImplementation' }] : []),
                ...(planChoice ? [{ type: 'plan', method: 'item/plan/requestChoice', requestId: 'refollow-plan-choice' }] : [])
              ],
              conversation: [{ role: 'user', content: 'private desktop snapshot content' }]
            }
          }
        }
      })
    }
    return true
  }

  push(message: Record<string, any>) {
    queueMicrotask(() => {
      if (!this.writable) return
      const body = Buffer.from(JSON.stringify(message), 'utf8')
      const frame = Buffer.allocUnsafe(body.length + 4)
      frame.writeUInt32LE(body.length, 0)
      body.copy(frame, 4)
      this.emit('data', frame)
    })
  }

  destroy() {
    if (!this.writable) return
    this.writable = false
    queueMicrotask(() => this.emit('close'))
  }
}

type ExecFileCallback = (error: Error | null, stdout: string, stderr: string) => void

function noSystemProxyExecFile(
  _command: string,
  _args: string[],
  _options: Record<string, unknown>,
  callback: ExecFileCallback
) {
  queueMicrotask(() => callback(null, '', ''))
}

const FIXED_THREAD_IDS = [1, 2, 3, 4, 5].map((index) => `${index}2345678-1234-4234-8234-123456789abc`)
const BULK_THREAD_IDS = Array.from({ length: 240 }, (_, index) => `${(index + 1).toString(16).padStart(8, '0')}-1234-4234-8234-123456789abc`)

function abortedTurn(threadId: string, turnId = 'turn-' + threadId, startedAt = 1_900_000_000) {
  return JSON.stringify({
    type: 'event_msg', timestamp: new Date((startedAt + 1) * 1000).toISOString(),
    payload: { type: 'turn_aborted', turn_id: turnId, started_at: startedAt }
  })
}

function nativeRegistryText() {
  return JSON.stringify({
    'local-projects': {
      'local-test': { id: 'local-test', name: 'Test Project', rootPaths: ['/tmp/project'], createdAt: 1, updatedAt: 1 }
    },
    'project-order': ['local-test'],
    'pinned-project-ids': ['local-test'],
    'pinned-thread-ids': [FIXED_THREAD_IDS[0]],
    'thread-project-assignments': {},
    'projectless-thread-ids': [...new Set([...FIXED_THREAD_IDS, ...BULK_THREAD_IDS, '92345678-1234-4234-8234-123456789abc'])]
  })
}

function nativeRegistryTextWithUnread(threadIds: string[], pinnedThreadIds?: string[]) {
  const value = JSON.parse(nativeRegistryText()) as Record<string, unknown>
  value['electron-persisted-atom-state'] = JSON.stringify({
    'unread-thread-ids-by-host-v1': JSON.stringify({ local: threadIds })
  })
  if (pinnedThreadIds) value['pinned-thread-ids'] = pinnedThreadIds
  return JSON.stringify(value)
}

function v7EvidenceDraft(input: Record<string, any>) {
  const { tasks: taskRows = [], relations = [], ...draft } = input
  const providers = {
    codex: input.providers?.codex === true,
    claude: input.providers?.claude === true,
    cursor: input.providers?.cursor === true
  }
  const sourceGenerations = {
    codex: Number(input.sourceGenerations?.codex) || 0,
    claude: Number(input.sourceGenerations?.claude) || 0,
    cursor: Number(input.sourceGenerations?.cursor) || 0
  }
  const lanes = Object.fromEntries((['codex', 'claude', 'cursor'] as const).map((provider) => [provider, Object.fromEntries(
    ['membership', 'activity', 'interaction', 'unread', 'planArtifact', 'metadata', 'topology'].map((channel) => [
      channel,
      Number(input.sourceLaneGenerations?.[provider]?.[channel]
        ?? (channel === 'interaction' || channel === 'planArtifact'
          ? input.sourceLaneGenerations?.[provider]?.activity
          : undefined)
        ?? sourceGenerations[provider])
    ])
  )])) as Record<string, Record<string, number>>
  const evidenceBatches = Object.fromEntries((['codex', 'claude', 'cursor'] as const).map((provider) => [provider, {
    revision: 'companion-provider-evidence-batch-v3',
    provider,
    channels: Object.fromEntries(['membership', 'activity', 'interaction', 'unread', 'planArtifact', 'metadata', 'topology'].map((channel) => [channel, {
      mode: 'delta',
      complete: false,
      generation: lanes[provider][channel],
      removedKeys: []
    }])),
    nodes: taskRows.filter((task: Record<string, any>) => task.provider === provider).map((task: Record<string, any>) => ({
      key: task.key,
      provider,
      family: task.family || `${provider}:${task.key}`,
      role: task.role === 'child' ? 'child' : 'root',
      membership: 'present',
      activity: {
        kind: task.phase === 'running' ? 'turn-running'
          : task.phase === 'waiting-input' || task.phase === 'waiting-approval' ? 'turn-completed'
              : task.phase === 'completed' ? 'turn-completed'
                : task.phase === 'stopped' ? task.error === true ? 'turn-failed' : 'turn-interrupted'
                  : 'unknown',
        causalKey: task.causalKey || '',
        sequence: Number(task.phaseRevision) || Number(task.statusEnteredAt) || lanes[provider].activity || Number(task.revisionAt) || 1,
        exact: task.freshness !== 'verifying',
        observedAt: Number(input.acceptedAt) || Date.now(),
        statusEnteredAt: Number(task.statusEnteredAt) || 0,
        turnStartedAt: Number(task.turnStartedAt) || 0,
        terminalAt: Number(task.terminalAt) || 0
      },
      unread: {
        known: task.unreadKnown !== false && typeof task.unread === 'boolean',
        value: task.unread === true,
        sequence: lanes[provider].unread || Number(task.unreadRevision) || 0
      },
      planArtifact: {
        revision: 'companion-plan-artifact-v1',
        state: task.planReady === true || task.planImplementation === true
          ? 'available'
          : task.planLifecycleState === 'cleared'
            ? task.planClearReason === 'cancel' ? 'cancelled'
              : task.planClearReason === 'archive' || task.planClearReason === 'removal' ? 'removed'
                : task.planClearReason === 'execution-start' ? 'executing' : 'consumed'
            : 'unknown',
        sequence: Number(task.planLifecycleRevision) || 0,
        actionable: task.planReady === true || task.planImplementation === true,
        reason: ['cancel', 'execution-start', 'archive', 'removal'].includes(String(task.planClearReason)) ? task.planClearReason : ''
      },
      metadata: { ...task, partial: false },
      capabilities: Object.entries(task.capabilities || {})
        .filter(([, enabled]) => enabled === true)
        .map(([name]) => name === 'executePlan' ? 'execute-plan' : name),
      standaloneEligible: task.standaloneEligible !== false,
      error: task.error === true
    })),
    interactions: taskRows.filter((task: Record<string, any>) => task.provider === provider
      && (task.phase === 'waiting-input' || task.phase === 'waiting-approval')).map((task: Record<string, any>) => {
      const kind = task.phase === 'waiting-approval'
        ? 'approval'
        : task.planImplementation === true ? 'plan-implementation' : 'user-input'
      const sequence = Number(task.phaseRevision) || Number(task.statusEnteredAt) || Number(task.revisionAt) || 1
      return {
        revision: 'companion-interaction-evidence-v1',
        provider,
        taskKey: task.key,
        branchRef: task.role === 'child' ? 'child' : 'root',
        interactionRef: crypto.createHash('sha256').update(`${provider}\0${task.key}\0${kind}\0${sequence}`).digest('hex').slice(0, 32),
        kind,
        state: 'opened',
        sequence,
        turnEpoch: Number(task.turnStartedAt) || 0,
        requestSetRevision: sequence,
        authority: 'provider-live',
        exact: task.freshness !== 'verifying'
      }
    }),
    interactionSets: taskRows.filter((task: Record<string, any>) => task.provider === provider).map((task: Record<string, any>) => ({
      revision: 'companion-interaction-evidence-v1',
      provider,
      taskKey: task.key,
      requestSetRevision: Number(task.phaseRevision) || Number(task.statusEnteredAt) || Number(task.revisionAt) || 1,
      complete: true
    })),
    relations: relations.filter((relation: Record<string, any>) => relation.provider === provider),
    relationMode: 'delta',
    relationsComplete: false,
    removedRelationChildKeys: [],
    health: providers[provider] ? 'ready' : 'unavailable'
  }]))
  return {
    ...draft,
    schema: 'companion-task-evidence-draft-v7',
    providers,
    sourceGenerations,
    sourceLaneGenerations: lanes,
    providerHealth: input.providerHealth || Object.fromEntries((['codex', 'claude', 'cursor'] as const).map((provider) => [provider, {
      status: providers[provider] ? 'ready' : 'disabled',
      generation: sourceGenerations[provider],
      errorCode: ''
    }])),
    evidenceBatches
  }
}

function seedSingleCodexKernelTask(context: Record<string, any>, snapshot: Record<string, any>, task: Record<string, any>) {
  const kernel = context.platform.companionKernel
  const generation = Number(snapshot.value.activityGeneration) || 1
  kernel.attach({ enabled: true, providers: { codex: true, claude: false } })
  seedBridgeSnapshot(kernel,
    v7EvidenceDraft({
      producer: 'host-preflight',
      sourceTaskStateRevision: 'task-state-v12',
      draftRevision: 1,
      acceptedAt: Date.now(),
      enabled: true,
      providers: { codex: true, claude: false },
      complete: true,
      focusedKey: '',
      sourceGenerations: { codex: generation, claude: 0 },
      sourceLaneGenerations: {
        codex: { membership: generation, activity: generation, unread: generation },
        claude: { membership: 0, activity: 0, unread: 0 }
      },
      tasks: [{
        key: task.key,
        provider: 'codex',
        kind: 'codex-thread',
        phase: 'completed',
        cycleTier: 'none',
        dynamicGroup: 'completed',
        actionAlias: task.actionAlias,
        revisionAt: Math.max(1, Number(task.updatedAt) || Number(task.lastTurnStartedAt) || 1),
        membershipRevision: generation,
        phaseRevision: generation,
        unreadRevision: generation,
        visibilityRevision: generation,
        statusEnteredAt: Math.max(1, Number(task.lastTurnCompletedAt) || Number(task.lastTurnStartedAt) || 1),
        lastQuestionAt: Number(task.lastTurnStartedAt) || 1,
        createdAt: Number(task.createdAt) || 0,
        displayOrder: 0,
        cycleOrder: 0,
        attentionOrder: 0,
        hidden: false,
        unreadKnown: true,
        unread: task.hasUnreadTurn === true,
        planImplementation: false,
        planReady: false,
        planLifecycleRevision: 0,
        paused: false,
        turnMode: 'default',
        idleConfirmed: true,
        localPin: false,
        dynamicEligible: true,
        capabilities: { open: true, archive: true, pause: false, resume: false, executePlan: false }
      }]
    })
  )
  return kernel
}

// A full provider snapshot establishes cache coverage before live deltas arrive.
function seedBridgeSnapshot(kernel: Record<string, any>, draft: ReturnType<typeof v7EvidenceDraft>) {
  for (const [provider, enabled] of Object.entries(draft.providers)) {
    if (!enabled) continue
    const membership = draft.evidenceBatches[provider].channels.membership
    Object.assign(membership, { mode: 'snapshot', complete: true })
    const result = kernel.publishEvidence(draft, { provider, epoch: kernel.providerEpoch(provider) })
    expect(result).not.toBeNull()
    expect(kernel.isProviderCached(provider)).toBe(true)
  }
  return kernel.getPackage()
}

function seedSingleClaudeKernelTask(
  context: Record<string, any>,
  overrides: Record<string, any> = {}
) {
  const kernel = context.platform.companionKernel
  kernel.attach({ enabled: true, providers: { codex: false, claude: true } })
  const capabilities = {
    open: true,
    archive: true,
    pause: false,
    resume: false,
    executePlan: false,
    ...(overrides.capabilities || {})
  }
  seedBridgeSnapshot(kernel,
    v7EvidenceDraft({
      producer: 'host-preflight',
      sourceTaskStateRevision: 'task-state-v12',
      draftRevision: 1,
      acceptedAt: 100,
      enabled: true,
      providers: { codex: false, claude: true },
      complete: true,
      focusedKey: '',
      sourceGenerations: { codex: 0, claude: 1 },
      sourceLaneGenerations: {
        codex: { membership: 0, activity: 0, unread: 0 },
        claude: { membership: 1, activity: 1, unread: 1 }
      },
      tasks: [{
        key: 'claude:local-a',
        provider: 'claude',
        kind: 'claude-session',
        phase: 'completed',
        cycleTier: 'none',
        dynamicGroup: 'completed',
        actionAlias: 'local-a',
        revisionAt: 100,
        membershipRevision: 100,
        phaseRevision: 100,
        unreadRevision: 0,
        visibilityRevision: 100,
        statusEnteredAt: 100,
        lastQuestionAt: 90,
        createdAt: 80,
        displayOrder: 0,
        cycleOrder: 0,
        attentionOrder: 0,
        hidden: false,
        unreadKnown: false,
        unread: false,
        planImplementation: false,
        planReady: false,
        planLifecycleRevision: 0,
        paused: false,
        turnMode: 'unknown',
        idleConfirmed: true,
        localPin: false,
        dynamicEligible: true,
        ...overrides,
        capabilities
      }]
    })
  )
  return kernel
}

const CODEXHOST_RUNTIME_PID = 4242
const CODEXHOST_CHILD_PID = 4243
const CODEXHOST_CLI_PATH = '/opt/codexhost/bin/codexhost'
const CODEXHOST_LIST_MARKER = '\u0000codexhost-list'

/**
 * Answers the rendezvous probe `preload/codex/codexhost-discovery.cjs` runs
 * before it can call the delegation CLI: find the Host Runtime process, read
 * one harness child's environment, then list Threads. Returns `null` for any
 * command this harness does not own so the ordinary stub still applies.
 */
function codexhostExecFileReply(command: string, args: string[]): string | null {
  if (command === 'ps' && args[0] === '-axww') {
    return `  ${CODEXHOST_RUNTIME_PID} /opt/node/bin/node /opt/codexhost/host-runtime/dist/main.js app-server\n`
  }
  if (command === 'pgrep' && args[0] === '-P' && args[1] === String(CODEXHOST_RUNTIME_PID)) {
    return `${CODEXHOST_CHILD_PID}\n`
  }
  if (command === 'ps' && args[0] === 'eww' && args[2] === String(CODEXHOST_CHILD_PID)) {
    return `  ${CODEXHOST_CHILD_PID} node CODEXHOST_RUNTIME_ENDPOINT=http://127.0.0.1:8931`
      + ` CODEXHOST_RUNTIME_TOKEN=${'a1b2c3d4'.repeat(4)}`
      + ` CODEXHOST_CLI_PATH=${CODEXHOST_CLI_PATH}\n`
  }
  if (command === CODEXHOST_CLI_PATH && args[0] === 'thread' && args[1] === 'list') {
    return CODEXHOST_LIST_MARKER
  }
  return null
}

function loadCodexBridge(
  child: FakeCodexProcess,
  readRegistry: (candidate: string, readIndex: number) => string = () => nativeRegistryText(),
  desktopSocket: FakeCodexDesktopSocket | null = null,
  useHostDate = false,
  useElectronShell = true,
  claudeBridgeOverride: Record<string, any> | null = null,
  enableFloatHarness = false,
  dbStorageHarness: { values: Map<string, unknown>; failWrites?: boolean; writes?: string[] } | null = { values: new Map() },
  codexhostThreads: Array<Record<string, unknown>> | null = null,
  nativeHarness: {
    platform?: 'darwin' | 'win32'
    fileSystem?: Record<string, unknown>
    legacyTransport?: boolean
    desktopRunning?: () => boolean
    sideInventory?: null | Array<{ id: string; parent: string; archived: 0 | 1 }>
  } = {}
) {
  const sideInventory = nativeHarness.sideInventory === undefined ? [] : nativeHarness.sideInventory
  let indexReadCount = 0
  function indexRows(withPaths: boolean) {
    const ids = child.bulkInventoryCount > 0
      ? BULK_THREAD_IDS.slice(0, child.bulkInventoryCount)
      : [...FIXED_THREAD_IDS, ...(child.includeCreatedThreadInInventory ? [child.createdThreadId] : [])]
    return ids.filter(id => !child.omittedIds.has(id)).sort().map((id, offset) => {
      const source = child.threadSources.get(id)
      // The RPC supplies lineage. A native spawn edge requires a separate
      // verified thread_spawn_edges row, not a copy of the RPC relationship.
      const kind = typeof source === 'object' && source && 'subAgent' in source
        ? 'subagent' : typeof source === 'string' ? source : 'user'
      const attached = sideInventory?.find(row => row.id === id)
      const at = 1_700_000_100 - 10 * offset
      const fields = [id, child.archivedIds.has(id) ? 1 : 0, kind, 'openai', null, 1, at, at * 1000, at * 1000,
        ...(withPaths ? [null] : []), attached?.parent ?? null, null, null, 0, 0, 0]
      return Object.fromEntries(fields.map((value, index) => [String.fromCharCode(97 + index), value]))
    })
  }
  const preload = readFileSync(resolve(TEST_PRELOAD_ROOT, 'index.js'), 'utf8')
  const spawn = vi.fn(() => child)
  const execFile = vi.fn((command: string, args: string[], options: Record<string, unknown>, callback: ExecFileCallback) => {
    if (sideInventory && command === '/usr/bin/sqlite3'
      && args[2] === 'file:/tmp/.codex/state_5.sqlite?mode=ro'
      && args[3]?.includes('SELECT t.id AS a,')) {
      indexReadCount++
      const rows = indexRows(args[3].includes('t.rollout_path AS'))
      queueMicrotask(() => callback(null, JSON.stringify(rows), ''))
      return
    }
    if (sideInventory && command === '/usr/bin/sqlite3'
      && args[2] === 'file:/tmp/.codex/state_5.sqlite?mode=ro'
      && args[3]?.includes('attached_thread_parent_id AS parent')) {
      queueMicrotask(() => callback(null, JSON.stringify(sideInventory), ''))
      return
    }
    if (nativeHarness.desktopRunning && command.endsWith('tasklist.exe')) {
      queueMicrotask(() => callback(null, nativeHarness.desktopRunning?.() ? '"Codex.exe","4242"\n' : '', ''))
      return
    }
    const codexhost = codexhostThreads ? codexhostExecFileReply(command, args) : null
    if (codexhost !== null) {
      queueMicrotask(() => callback(null, codexhost === CODEXHOST_LIST_MARKER
        ? JSON.stringify({ threads: codexhostThreads, nextCursor: null })
        : codexhost, ''))
      return
    }
    if (command === '/usr/bin/pgrep' && args[0] === '-x') {
      const running = nativeHarness.desktopRunning?.() ?? true
      queueMicrotask(() => running
        ? callback(null, '4242\n', '')
        : callback(Object.assign(new Error('process not found'), { code: 1 }), '', ''))
      return
    }
    if (command !== '/usr/sbin/lsof') {
      noSystemProxyExecFile(command, args, options, callback)
      return
    }
    const output = [...child.externalOpenRolloutIds]
      .map((threadId) => `/tmp/.codex/sessions/${threadId}.jsonl`)
      .filter((candidate) => args.includes(candidate))
      .map((candidate, index) => `p${900 + index}\nccodex\nf10\nau\nn${candidate}`)
      .join('\n')
    if (output) queueMicrotask(() => callback(null, `${output}\n`, ''))
    else {
      const error = Object.assign(new Error('no open rollout'), { code: 1 })
      queueMicrotask(() => callback(error, '', ''))
    }
  })
  const openExternal = vi.fn(async () => undefined)
  const shellOpenExternal = vi.fn(() => undefined)
  const registryReads: string[] = []
  const nativeStateWatchers: Array<{
    directory: string
    active: boolean
    listener: (event: string, filename: string) => void
    errorListeners: Array<() => void>
  }> = []
  const nativeFileWatchers = new Map<string, {
    interval: number
    listener: (current?: Record<string, unknown>, previous?: Record<string, unknown>) => void
  }>()
  const pluginEnterListeners: Array<(action: { code?: string } | null) => void> = []
  const pluginOutListeners: Array<(isKill: boolean) => void> = []
  const notifications: string[] = []
  const diagnosticEvents: Array<Record<string, any>> = []
  const electronIpcListeners = new Map<string, Array<(event: unknown, payload: Record<string, unknown>) => void>>()
  const floatSends: Array<{ channel: string; payload: Record<string, any>; sentAt: number }> = []
  const floatAppliedSamples: Array<{ revision: number; at: number }> = []
  let floatAppliedAt = 0
  const ipcRenderer = {
    on(channel: string, listener: (event: unknown, payload: Record<string, unknown>) => void) {
      const listeners = electronIpcListeners.get(channel) || []
      listeners.push(listener)
      electronIpcListeners.set(channel, listeners)
    }
  }
  const emitFloatApplied = (revision: number, windowGeneration: number) => {
    if (!revision) return
    queueMicrotask(() => {
      floatAppliedAt = Date.now()
      floatAppliedSamples.push({ revision, at: performance.now() })
      for (const listener of electronIpcListeners.get('eypc-float:task-package-ack') || []) {
        listener({}, { stage: 'applied', sentRevision: revision, currentRevision: revision, windowGeneration })
      }
    })
  }
  const createFloatWindow = (_entry: string, options: Record<string, any>, ready: () => void) => {
    let destroyed = false
    let bounds = { x: options.x, y: options.y, width: options.width, height: options.height }
    const window = {
      webContents: {
        send(channel: string, payload: Record<string, any>) {
          floatSends.push({ channel, payload, sentAt: Date.now() })
          if (channel === 'eypc-float:state' && payload.transition?.phase === 'expanding') {
            queueMicrotask(() => {
              for (const listener of electronIpcListeners.get('eypc-float:transition-ready') || []) {
                listener({}, { id: payload.transition.id, windowGeneration: payload.windowGeneration,
                  presentationId: payload.presentationId, packageRevision: payload.latestTaskRevision })
              }
            })
          }
          if (channel === 'eypc-float:task-package') emitFloatApplied(Number(payload?.sentRevision), payload.windowGeneration)
          if (channel === 'eypc-float:snapshot') emitFloatApplied(Number(payload?.taskSnapshot?.packageRevision), payload.windowGeneration)
        },
        on() {}
      },
      isDestroyed: () => destroyed,
      close: () => { destroyed = true },
      getBounds: () => ({ ...bounds }),
      setBounds: (value: Record<string, number>) => { bounds = { ...bounds, ...value } },
      setAlwaysOnTop() {},
      isAlwaysOnTop: () => true,
      setVisibleOnAllWorkspaces() {},
      isVisibleOnAllWorkspaces: () => true,
      setResizable() {},
      setMovable() {},
      show() {},
      showInactive() {},
      hide() {},
      focus() {},
      on() {},
      loadURL: async () => undefined
    }
    queueMicrotask(ready)
    return window
  }
  const rolloutInodes = new Map<string, number>()
  const rolloutTextForPath = (candidate: string) => {
    const filename = pathModule.basename(candidate, '.jsonl')
    return child.rolloutTexts.get(filename)
  }
  const sandbox = {
    window: {} as Record<string, unknown>,
    globalThis: {} as Record<string, unknown>,
    process: {
      platform: nativeHarness.platform || 'darwin',
      arch: 'arm64',
      env: { CODEX_HOME: '/tmp/.codex', CODEX_CLI_PATH: '/tmp/codex' },
      cwd: () => '/host/eypc',
      getuid: () => 501
    },
    utools: {
      onPluginEnter: (listener: (action: { code?: string } | null) => void) => pluginEnterListeners.push(listener),
      onPluginOut: (listener: (isKill: boolean) => void) => pluginOutListeners.push(listener),
      showNotification: (message: string) => notifications.push(message),
      shellOpenExternal,
      ...(dbStorageHarness
        ? {
            dbStorage: {
              getItem: (key: string) => dbStorageHarness.values.get(key),
              setItem: (key: string, value: unknown) => {
                dbStorageHarness.writes?.push(key)
                if (dbStorageHarness.failWrites) return false
                dbStorageHarness.values.set(key, value)
                return true
              }
            }
          }
        : {}),
      ...(enableFloatHarness
        ? {
            createBrowserWindow: createFloatWindow,
            getAllDisplays: () => [{ id: 'display-1', bounds: { x: 0, y: 0, width: 1440, height: 900 }, workArea: { x: 0, y: 0, width: 1440, height: 900 } }],
            getCursorScreenPoint: () => ({ x: 720, y: 450 })
          }
        : {})
    },
    setTimeout,
    clearTimeout,
    setImmediate,
    queueMicrotask,
    require(name: string) {
      if (name === './runtime-identity.cjs') return TEST_RUNTIME_IDENTITY
      if (name === './claude/index.cjs' && claudeBridgeOverride) {
        return { createClaudeBridge: () => claudeBridgeOverride }
      }
      if (name === './companion/task-kernel.cjs') return nodeRequire(resolve(TEST_PRELOAD_ROOT, 'companion/task-kernel.cjs'))
      if (name === './companion/persisted-side-state.cjs') return nodeRequire(resolve(TEST_PRELOAD_ROOT, 'companion/persisted-side-state.cjs'))
      if (String(name).endsWith('/diagnostics.cjs')) return {
        createRuntimeDiagnostics: () => ({
          revision: 'eypc-runtime-diagnostics-v3',
          record: (entry: Record<string, unknown>) => {
            diagnosticEvents.push(entry)
            return entry
          },
          configure: () => null,
          cleanup: () => true,
          clear: () => ({ outcome: 'empty', removedFiles: 0, failedFiles: 0, remainingFiles: 0, remainingBytes: 0 }),
          ensureDirectory: () => true,
          snapshot: () => ({
            revision: 'eypc-runtime-diagnostics-v3',
            status: 'ok',
            updatedAt: 0,
            sessionId: 'codex-bridge-test',
            processId: 1,
            settings: { enabled: true, level: 'debug', userConfigured: false, defaultsRevision: 3 },
            directory: '/tmp/eypc-diagnostics',
            activeFile: '',
            totals: { events: diagnosticEvents.length, filtered: 0, debug: 0, info: 0, error: 0, slow: 0, writeFailures: 0 },
            storage: { fileCount: 0, totalBytes: 0, maxFileBytes: 8_388_608, maxTotalBytes: 67_108_864, retentionDays: 14 },
            recent: diagnosticEvents
          })
        })
      }
      if (name === 'node:buffer') return { Buffer }
      if (name === 'node:child_process') return { execFile, spawn }
      if (name === 'node:crypto') return crypto
      if (name === 'node:net') return { connect: vi.fn(() => desktopSocket?.open()) }
      if (name === 'node:fs') return {
        existsSync: (candidate: string) => candidate === '/tmp/codex'
          || Boolean(sideInventory && candidate === '/usr/bin/sqlite3')
          || Boolean(desktopSocket && candidate === '/tmp/.codex/ipc/ipc.sock'),
        lstatSync: (candidate: string) => {
          if (desktopSocket && candidate === '/tmp/.codex/ipc') return { isDirectory: () => true, uid: 501, mode: 0o700 }
          if (desktopSocket && candidate === '/tmp/.codex/ipc/ipc.sock') return { isSocket: () => true, uid: 501, mode: 0o600 }
          throw new Error('not found')
        },
        readdirSync: (directory: string) => sideInventory && directory === '/tmp/.codex'
          ? ['state_5.sqlite'] : [],
        readFileSync: (candidate: string) => {
          registryReads.push(candidate)
          return readRegistry(candidate, registryReads.length - 1)
        },
        realpathSync: (candidate: string) => candidate,
        statSync: (candidate: string) => {
          if (sideInventory && candidate === '/tmp/.codex/state_5.sqlite') return { isFile: () => true, size: 4096, dev: 1, ino: 10, mtimeMs: 1 }
          if (candidate === '/tmp/codex') return { isFile: () => true, size: 1 }
          if (candidate === '/tmp/.codex/.codex-global-state.json' || candidate === '/tmp/.codex/.codex-global-state.json.bak') return { isFile: () => true, size: 1024 }
          const rolloutText = rolloutTextForPath(candidate)
          if (rolloutText !== undefined) {
            if (!rolloutInodes.has(candidate)) rolloutInodes.set(candidate, 100 + rolloutInodes.size)
            return { isFile: () => true, dev: 1, ino: rolloutInodes.get(candidate), size: Buffer.byteLength(rolloutText), mtimeMs: 1_900_000_000 }
          }
          return { isFile: () => false, size: 1 }
        },
        openSync: (candidate: string) => candidate,
        readSync: (descriptor: string, buffer: Buffer, offset: number, length: number, position: number) => {
          const source = Buffer.from(rolloutTextForPath(descriptor) || '', 'utf8')
          return source.copy(buffer, offset, position, position + length)
        },
        closeSync: () => undefined,
        promises: {},
        watch: (directory: string, _options: Record<string, unknown>, listener: (event: string, filename: string) => void) => {
          const record = { directory, active: true, listener, errorListeners: [] as Array<() => void> }
          nativeStateWatchers.push(record)
          const watcher = {
            close() { record.active = false },
            unref() {},
            on(event: string, errorListener: () => void) {
              if (event === 'error') record.errorListeners.push(errorListener)
              return watcher
            }
          }
          return watcher
        },
        watchFile: (candidate: string, options: { interval?: number }, listener: () => void) => {
          nativeFileWatchers.set(candidate, { interval: Number(options?.interval) || 0, listener })
        },
        unwatchFile: (candidate: string) => { nativeFileWatchers.delete(candidate) },
        ...nativeHarness.fileSystem
      }
      if (name === 'node:path') return pathModule
      if (name === 'node:os') return { homedir: () => '/tmp' }
      if (name === 'electron') return { ipcRenderer, ...(useElectronShell ? { shell: { openExternal } } : {}) }
      // The entry loads its own module groups by relative path; this shim stands
      // in for the module system, so it resolves those from `preload/` the way
      // the real one does. Naming each module here would mean every future
      // extraction breaks the run before anyone notices.
      if (name.endsWith('/codex/desktop-ipc-endpoint.cjs') && (nativeHarness.legacyTransport ?? Boolean(desktopSocket))) {
        const ipc = nodeRequire(resolve(TEST_PRELOAD_ROOT, 'codex/desktop-ipc-endpoint.cjs'))
        // Only fixtures exercising IPC explicitly construct the legacy transport.
        return { ...ipc, createCodexDesktopIpcEndpoint: (deps: object) =>
          ipc.createCodexDesktopIpcEndpoint({ ...deps, enableTransport: true }) }
      }
      if (name.startsWith('.')) return nodeRequire(resolve(TEST_PRELOAD_ROOT, name))
      throw new Error(`unexpected require: ${name}`)
    }
  }
  if (useHostDate) Object.assign(sandbox, { Date })
  sandbox.globalThis = sandbox
  vm.runInNewContext(`${preload}\nglobalThis.__codexNativeTest = { invalidateCodexThreadList, requestCodexRpc, parseCodexNativeRegistryText, readCodexNativeRegistry, readCodexNativePrimaryState, removeCodexProject, codexProjectActionAlias, codexNativeStringList: (...args) => codexNativeRegistry.codexNativeStringList(...args), codexThreadNativeProject, codexResolveParentActivity, codexInventoryThreadTopology: codexInventoryThreadTopologyModule.codexInventoryThreadTopology, codexRolloutHasPendingUserInputText, codexRolloutPendingPlanStateText, codexRolloutRuntimeStateText, resetCodexThreadSessionState, markCodexThreadTurnStatusDirty, codexObservationForThread: (thread) => codexBranchObservationV7(companionCodexFallbackBranchV7(thread)), applyCodexActivityToCompanionKernel, applyClaudeStateToCompanionKernel, applyClaudeUnreadToCompanionKernel, applyClaudeInventoryDeltaToCompanionKernel, privateBranchEvidence: (threadId) => codexPrivateBranchEvidence(threadId, codexActivityInventory.get(threadId)), openedReadAcknowledgements: () => [...codexDesktopOpenedReadAcknowledgements.entries()], openCompanionCodexTarget, expireCompanionCodexAlias: (key) => { for (const entry of codexThreadActions.values()) if (entry.key === key) entry.expiresAt = 0 }, companionHostReconciliationPending: () => companionHostReconcileInFlight.size > 0 || companionHostReconcilePendingProviders.size > 0 };`, sandbox, { filename: 'preload.js' })
  vm.runInNewContext(`Object.assign(globalThis.__codexNativeTest, {
    preflightTaskPackageV7: preflightCompanionTaskPackageV7,
    nextLiveEvidenceSequence: codexNextLiveEvidenceSequence,
    syntheticInteractionBundle: companionSyntheticInteractionBundleV7,
    replaceCodexEvidence: (replacement) => {
      const previous = companionCodexEvidenceV7;
      companionCodexEvidenceV7 = replacement;
      return previous;
    }
  });`, sandbox, { filename: 'preload-native-test-hooks.js' })
  const exposedPlatform = (sandbox.window as { eypcPlatform: Record<string, any> }).eypcPlatform
  if (!dbStorageHarness?.failWrites) handshakeTestRuntime(exposedPlatform)
  const internalKernel = vm.runInNewContext('companionTaskKernel', sandbox) as Record<string, any>
  const testPlatform: Record<string, any> = { ...exposedPlatform, companionKernel: internalKernel }

  return {
    targetedInventory: () => vm.runInNewContext(`({
      queue: queueCodexTargetedInventoryRead, hints: codexWatchedRolloutCandidates,
      meter: resourceUsage, cache: codexThreadTurnStatusCache, wake: codexWakeWatchedRolloutCandidates
    })`, sandbox) as {
      queue: (id: string, hint?: object, at?: number) => boolean
      hints: Map<string, object>
      wake: () => void
      meter: { count: (name: string, value?: number) => void }
      cache: Map<string, { turn: { id: string } }>
    },
    taskConfiguration: () => vm.runInNewContext('companionTaskConfiguration()', sandbox) as Record<string, any>,
    bridge: (sandbox.window as {
      eypcPlatform: {
        codex: {
          readSnapshot(options: Record<string, unknown>): Promise<Record<string, any>>
          inspectEnvironment(): Promise<Record<string, unknown>>
          readActivitySnapshot(options?: { phaseOnly?: boolean }): Promise<Record<string, any>>
          onActivityChanged(listener: (delta: Record<string, any>) => void): () => void
          openThread(actionAlias: string): Promise<Record<string, any>>
          createThread(request: Record<string, unknown>): Promise<Record<string, any>>
          archiveThread(actionAlias: string, request: Record<string, unknown>): Promise<Record<string, any>>
          archiveProject(actionAlias: string, request: Record<string, unknown>): Promise<Record<string, any>>
          close(options?: { preserveDesktop?: boolean }): void
        }
      }
    }).eypcPlatform.codex,
    native: (sandbox as unknown as {
      __codexNativeTest: {
        requestCodexRpc(method: string, params: Record<string, unknown>): Promise<unknown>
        parseCodexNativeRegistryText(text: string): Record<string, any>
        readCodexNativeRegistry(options?: { includeThreadPins: boolean }): Record<string, any>
        readCodexNativePrimaryState(): Record<string, any>
        removeCodexProject(actionAlias: string, request: Record<string, unknown>): Promise<Record<string, any>>
        codexProjectActionAlias(project: Record<string, unknown>, fingerprint: string, now: number): string
        codexNativeStringList(value: unknown, maximum?: number, field?: string): string[]
        preflightTaskPackageV7(input: Record<string, unknown>): Promise<Record<string, any>>
        replaceCodexEvidence(replacement: (...args: any[]) => any): (...args: any[]) => any
        codexThreadNativeProject(thread: Record<string, unknown>, registry: Record<string, any>): Record<string, any> | null
        codexResolveParentActivity(own: Record<string, unknown>, children: Record<string, unknown>[], options?: Record<string, unknown>): Record<string, any>
        codexInventoryThreadTopology(rows: Record<string, unknown>[]): {
          relations: Map<string, string>
          depths: Map<string, number>
          isolated: Set<string>
        }
        codexRolloutHasPendingUserInputText(text: string): boolean
        codexRolloutPendingPlanStateText(text: string): { known: boolean; pending: boolean }
        codexRolloutRuntimeStateText(text: string): { known: boolean; phase: string; edge: string; startedAt: number; edgeAt: number }
        resetCodexThreadSessionState(): void
        markCodexThreadTurnStatusDirty(threadId: string): void
        codexObservationForThread(thread: Record<string, unknown>): Record<string, any>
        applyCodexActivityToCompanionKernel(delta: Record<string, unknown>): boolean
        applyClaudeStateToCompanionKernel(): boolean
        applyClaudeUnreadToCompanionKernel(): Promise<boolean>
        applyClaudeInventoryDeltaToCompanionKernel(delta: Record<string, unknown>): boolean
        invalidateCodexThreadList(reason: string): void
        privateBranchEvidence(threadId: string): Record<string, any> | null
        openedReadAcknowledgements(): Array<[string, Record<string, unknown>]>
        openCompanionCodexTarget(target: Record<string, unknown>, request?: { cacheOnly?: boolean }): Promise<Record<string, unknown>>
        expireCompanionCodexAlias(key: string): void
        companionHostReconciliationPending(): boolean
        nextLiveEvidenceSequence(): number
        syntheticInteractionBundle(input: Record<string, any>): Record<string, any>
      }
    }).__codexNativeTest,
    registryReads,
    spawn,
    openExternal,
    shellOpenExternal,
    notifications,
    diagnosticEvents,
    floatSends,
    floatAppliedSamples,
    floatAppliedAt: () => floatAppliedAt,
    dbStorageHarness,
    // Most bridge tests seed Host-private evidence directly. Keep that test
    // authority separate from the production facade, whose surface is asserted
    // through `publicPlatform`.
    platform: testPlatform,
    publicPlatform: exposedPlatform as Record<string, any>,
    triggerPluginEnter: (action: { code?: string } | null) => pluginEnterListeners.forEach((listener) => listener(action)),
    triggerPluginOut: (isKill: boolean) => pluginOutListeners.forEach((listener) => listener(isKill)),
    indexReads: () => indexReadCount,
    triggerNativeStateChange: (event = 'change') => nativeStateWatchers
      .filter((watcher) => watcher.active && watcher.directory === '/tmp/.codex')
      .forEach((watcher) => watcher.listener(event, '.codex-global-state.json')),
    triggerNativeStateRecoveryCheck: () => nativeFileWatchers.get('/tmp/.codex/.codex-global-state.json')
      ?.listener({ mtimeMs: 2 }, { mtimeMs: 1 }),
    triggerNativeStateWatchError: () => {
      const watcher = nativeStateWatchers.find((candidate) => candidate.active && candidate.directory === '/tmp/.codex')
      watcher?.errorListeners.forEach((listener) => listener())
    },
    nativeStateWatcherCount: () => nativeStateWatchers
      .filter((watcher) => watcher.active && watcher.directory === '/tmp/.codex').length,
    nativeStateRecoveryInterval: () => nativeFileWatchers.get('/tmp/.codex/.codex-global-state.json')?.interval || 0,
    triggerRolloutChange: (threadId: string) => nativeStateWatchers
      .filter((watcher) => watcher.active && watcher.directory === '/tmp/.codex/sessions')
      .forEach((watcher) => watcher.listener('change', `${threadId}.jsonl`)),
    triggerRolloutRecoveryCheck: (threadId: string) => nativeFileWatchers.get(`/tmp/.codex/sessions/${threadId}.jsonl`)
      ?.listener({ mtimeMs: 2 }, { mtimeMs: 1 }),
    triggerCodexMembershipChange: (root: 'sessions' | 'archived_sessions' = 'archived_sessions') => nativeStateWatchers
      .filter((watcher) => watcher.active && watcher.directory === `/tmp/.codex/${root}`)
      .forEach((watcher) => watcher.listener('rename', 'private-member.jsonl')),
    triggerCodexMembershipRecoveryCheck: (root: 'sessions' | 'archived_sessions' = 'archived_sessions') => nativeFileWatchers
      .get(`/tmp/.codex/${root}`)?.listener({ mtimeMs: 2 }, { mtimeMs: 1 }),
    triggerCodexMembershipWatchError: (root: 'sessions' | 'archived_sessions' = 'archived_sessions') => {
      const watcher = nativeStateWatchers.find((candidate) => candidate.active && candidate.directory === `/tmp/.codex/${root}`)
      watcher?.errorListeners.forEach((listener) => listener())
    },
    codexMembershipWatcherCount: (root: 'sessions' | 'archived_sessions' = 'archived_sessions') => nativeStateWatchers
      .filter((watcher) => watcher.active && watcher.directory === `/tmp/.codex/${root}`).length,
    codexMembershipRecoveryInterval: (root: 'sessions' | 'archived_sessions' = 'archived_sessions') => nativeFileWatchers
      .get(`/tmp/.codex/${root}`)?.interval || 0
  }
}


it('overlaps archive proof with the cold index and keeps the complete active fallback', async () => {
  const child = new FakeCodexProcess()
  child.heldMethods.add('thread/list')
  const { bridge } = loadCodexBridge(child)
  const pages = () => child.writes.filter(frame => frame.method === 'thread/list')
  try {
    const read = bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })
    await vi.waitFor(() => expect(pages()).toHaveLength(2), { timeout: 1500 })
    const indexed = pages().find(frame => frame.params?.useStateDbOnly)
    const archive = pages().find(frame => frame.params?.archived)
    expect(indexed?.params?.archived).toBe(false)
    expect(archive).toBeDefined()
    child.heldMethods.delete('thread/list')
    // Archive arrives before the index. The unproven index cannot replace the active list.
    for (const frame of [archive!, indexed!]) {
      child.stdout.emit('data', JSON.stringify({ id: frame.id, result: { data: [] } }) + '\n')
    }
    const result = await read
    expect(result).toMatchObject({ ok: true, value: { completeness: 'verified' } })
    expect(result.value.threads).toHaveLength(FIXED_THREAD_IDS.length)
    expect(pages().filter(frame => frame.params?.archived)).toHaveLength(1)
    expect(pages().filter(frame => !frame.params?.archived && !frame.params?.useStateDbOnly)).toHaveLength(1)
  } finally { bridge.close() }
})

describe('targeted inventory expiry', () => {
  async function fixture() {
    vi.useFakeTimers()
    const child = new FakeCodexProcess()
    const context = loadCodexBridge(child, undefined, null, true)
    const snapshot = await readInventoryWithFakeTimers(context)
    const kernel = seedSingleCodexKernelTask(context, snapshot, snapshot.value.threads[3])
    await vi.advanceTimersByTimeAsync(10)
    const { queue, hints, meter, cache, wake } = context.targetedInventory()
    const count = vi.spyOn(meter, 'count')
    const start = context.diagnosticEvents.length
    const id = child.createdThreadId
    const hint = { path: `/tmp/.codex/sessions/${id}.jsonl`, observedAt: Date.now(), wakes: 0, nextWakeAt: Date.now() + 160 }
    const events = () => context.diagnosticEvents.slice(start).filter(e =>
      e.event === 'codex-task-sync' && e.details.stage === 'inventory-targeted-read')
    const reads = () => child.writes.filter(frame => frame.method === 'thread/turns/list' && frame.params?.threadId === id)
    const expired = () => count.mock.calls.filter(([name]) => name === 'expired').length
    const key = crypto.createHash('sha256').update(id).digest('hex').slice(0, 32)
    const current = () => kernel.getPackage().tasks.find((task: Record<string, any>) => task.key === key)
    return { child, id, hint, queue, hints, cache, events, reads, expired, current, wake, bridge: context.bridge }
  }

  it('counts a missing rollout before dispatch and admits the first readable write', async () => {
    const { child, id, hint, hints, queue, reads, events, expired, current, bridge } = await fixture()
    try {
      hints.set(id, hint)
      expect(queue(id, hint)).toBe(true)
      await vi.advanceTimersByTimeAsync(0)
      expect(reads()).toHaveLength(0)
      expect(expired()).toBe(1)
      expect(events()).toMatchObject([{ outcome: 'expired', durationMs: 0, details: { reason: 'rollout-unavailable' } }])
      expect(events()[0].details.requestedAt).toBeUndefined()
      expect(current()).toBeUndefined()
      child.rolloutTexts.set(id, '{}')
      child.inProgressTurnIds.add(id)
      await vi.advanceTimersByTimeAsync(1)
      expect(queue(id, hint)).toBe(true)
      await vi.advanceTimersByTimeAsync(0)
      expect(reads()).toHaveLength(1)
      expect(current()?.phase).toBe('running')
      expect(expired()).toBe(1)
    } finally { bridge.close() }
  })

  it('counts the initial missing file and four bounded wakes without sending Turn reads', async () => {
    const { id, hint, hints, queue, reads, events, expired, wake, bridge } = await fixture()
    try {
      hints.set(id, hint)
      expect(queue(id, hint)).toBe(true)
      wake()
      await vi.advanceTimersByTimeAsync(5_600)
      expect(reads()).toHaveLength(0)
      expect(expired()).toBe(5)
      expect(events().map(event => [event.outcome, event.details.reason, event.details.queuedAt - hint.observedAt]))
        .toEqual([0, 160, 500, 1_500, 4_500].map(ms => ['expired', 'rollout-unavailable', ms]))
    } finally { bridge.close() }
  })

  it.each(['cache', 'published root'])('identifies an older response against the %s after dispatch', async source => {
    const { child, id, queue, cache, events, expired, current, bridge } = await fixture()
    try {
      child.rolloutTexts.set(id, '{}')
      child.inProgressTurnIds.add(id)
      expect(queue(id)).toBe(true)
      await vi.advanceTimersByTimeAsync(10)
      expect(current()?.phase).toBe('running')
      // Without a cached Turn, the order check is against the live root.
      if (source === 'published root') cache.delete(id)
      const at = Date.now()
      child.turnOverrides.set(id, { id: 'old', status: 'completed', startedAt: 1_800_000_000, completedAt: 1_800_000_020 })
      expect(queue(id)).toBe(true)
      await vi.advanceTimersByTimeAsync(0)
      if (source === 'cache') expect(cache.get(id)?.turn.id).toBe(`turn-${id}`)
      expect(current()?.phase).toBe('running')
      expect(expired()).toBe(0)
      const failures = events().filter(event => event.outcome === 'expired')
      expect(failures).toMatchObject([{ details: { queuedAt: at, requestedAt: at, reason: 'turn-superseded' } }])
      expect(failures[0].details.receivedAt).toBe(source === 'cache' ? undefined : at)
    } finally { bridge.close() }
  })

  it('keeps an unresolved attached read visible without reusing cached response times', async () => {
    const { child, id, queue, cache, events, expired, bridge } = await fixture()
    try {
      const side = BULK_THREAD_IDS[0]
      child.rolloutTexts.set(id, '{}')
      child.threadSources.set(id, 'user')
      const write = child.stdin.write
      child.stdin.write = (line, sent) => {
        const frame = JSON.parse(line)
        if (frame.method !== 'thread/read' || frame.params.threadId !== side) return write(line, sent)
        queueMicrotask(() => child.stdout.emit('data', JSON.stringify({ id: frame.id, result: { thread: {
          id: side, threadSource: 'user', attachedToThreadId: id, status: { type: 'notLoaded', activeFlags: [] }
        } } }) + '\n'))
        return true
      }
      expect(queue(side)).toBe(true)
      await vi.advanceTimersByTimeAsync(10)
      const saved = cache.get(side)
      expect(saved?.turn.id).toBe(`turn-${side}`)
      const at = Date.now()
      child.emptyTurnIds.add(side)
      const before = child.writes.length
      expect(queue(side)).toBe(true)
      await vi.advanceTimersByTimeAsync(0)
      expect(child.writes.slice(before).filter(frame => frame.method === 'thread/turns/list' && frame.params?.threadId === side))
        .toHaveLength(2)
      expect(cache.get(side)).toBe(saved)
      expect(expired()).toBe(0)
      const failures = events().filter(event => event.outcome === 'expired')
      expect(failures).toMatchObject([{ details: { queuedAt: at, requestedAt: at, reason: 'read-unavailable' } }])
      expect(failures[0].details.receivedAt).toBeUndefined()
      child.emptyTurnIds.delete(side)
      child.turnOverrides.set(side, { id: 'next', status: 'inProgress', startedAt: 2_000_000_090 })
      await vi.advanceTimersByTimeAsync(1)
      expect(cache.get(side)?.turn.id).toBe('next')
    } finally { bridge.close() }
  })

  // Keep the first Turn result in flight behind membership verification.
  async function inFlight(delay = 0, watched = false) {
    const state = await fixture()
    const { child, id, queue, hint, hints, events } = state
    child.rolloutTexts.set(id, '{}')
    if (!watched) child.inProgressTurnIds.add(id)
    child.heldMethods.add('thread/read')
    const write = child.stdin.write
    if (delay) child.stdin.write = (line, sent) => write(line, sent && (() => { setTimeout(sent, delay) }))
    const at = Date.now()
    if (watched) hints.set(id, hint)
    expect(queue(id, watched ? hint : undefined)).toBe(true)
    await vi.advanceTimersByTimeAsync(delay)
    child.stdin.write = write
    expect(events()).toMatchObject([{ outcome: 'requested', details: { queuedAt: at, requestedAt: at + delay } }])
    child.inProgressTurnIds.delete(id)
    if (watched) child.turnOverrides.set(id, { id: 'next', status: 'inProgress', startedAt: 2_000_000_090 })
    const release = async () => {
      child.heldMethods.delete('thread/read')
      const request = child.writes.find(frame => frame.method === 'thread/read' && frame.params?.threadId === id)!
      child.stdout.emit('data', JSON.stringify({ id: request.id, result: { thread: {
        id, threadSource: 'user', cwd: '/tmp/chats', path: hint.path, status: { type: 'active', activeFlags: [] }
      } } }) + '\n')
      await vi.advanceTimersByTimeAsync(1)
    }
    return { ...state, release, at }
  }

  it('merges a strictly earlier wake into the submitted read', async () => {
    const { id, queue, reads, current, release, at, bridge } = await inFlight()
    try {
      expect(queue(id, undefined, at - 1)).toBe(true)
      await release()
      expect(reads()).toHaveLength(1)
      expect(current()?.phase).toBe('running')
    } finally { bridge.close() }
  })

  it.each([0, 2])('keeps a wake after submission with a %i ms delayed write receipt', async delay => {
    const { id, queue, reads, current, expired, release, at, bridge } = await inFlight(delay)
    try {
      const wake = at + (delay ? 1 : 0)
      expect(queue(id, undefined, wake)).toBe(true)
      expect(queue(id, undefined, wake)).toBe(true)
      await release()
      expect({ reads: reads().length, phase: current()?.phase, expired: expired() })
        .toEqual({ reads: 2, phase: 'completed', expired: 0 })
    } finally { bridge.close() }
  })

  it('does not retire a watched hint needed by a queued follow-up', async () => {
    const { id, hint, hints, queue, reads, current, expired, release, bridge } = await inFlight(0, true)
    try {
      await vi.advanceTimersByTimeAsync(1)
      expect(queue(id, hint)).toBe(true)
      await release()
      expect({ reads: reads().length, phase: current()?.phase, expired: expired() })
        .toEqual({ reads: 2, phase: 'running', expired: 0 })
      expect(hints.has(id)).toBe(false)
    } finally { bridge.close() }
  })

  it('rejects a replaced hint even when its file is readable', async () => {
    const { id, child, hint, hints, queue, reads, events, expired, bridge } = await fixture()
    try {
      child.rolloutTexts.set(id, '{}')
      hints.set(id, hint)
      expect(queue(id, hint)).toBe(true)
      hints.set(id, { ...hint })
      await vi.advanceTimersByTimeAsync(0)
      expect(reads()).toHaveLength(0)
      expect(expired()).toBe(1)
      expect(events()).toMatchObject([{ outcome: 'expired', details: { reason: 'member-changed' } }])
    } finally { bridge.close() }
  })

  it('reports the original queue deadline exactly once and still dispatches late', async () => {
    const { id, queue, reads, current, events, expired, release, bridge } = await inFlight()
    try {
      await vi.advanceTimersByTimeAsync(1)
      const queuedAt = Date.now()
      expect(queue(id)).toBe(true)
      await vi.advanceTimersByTimeAsync(999)
      expect(expired()).toBe(0)
      expect(queue(id)).toBe(true)
      await vi.advanceTimersByTimeAsync(1)
      expect(expired()).toBe(1)
      expect(events().filter(event => event.outcome === 'expired')).toMatchObject([{
        durationMs: 1000, details: { queuedAt, reason: 'queue-deadline' }
      }])
      await release()
      expect(reads()).toHaveLength(2)
      expect(current()?.phase).toBe('completed')
      expect(expired()).toBe(1)
      expect(events().filter(event => event.outcome === 'requested').at(-1)?.details)
        .toMatchObject({ queuedAt, requestedAt: queuedAt + 1_000 })
    } finally { bridge.close() }
  })
})

describe('Codex App Server preload bridge', () => {
  it('adopts Desktop unread for an external Thread the Host has no record for', async () => {
    // The live shape behind 880e66ab: a Host that reports no unread for the
    // Thread (older Host, or a record predating persisted unread) while the
    // Desktop atom still remembers it as unread. Desktop-true must win.
    const child = new FakeCodexProcess()
    const externalId = 'cccccccc-1234-4234-8234-123456789abc'
    const { bridge } = loadCodexBridge(
      child,
      () => nativeRegistryTextWithUnread([externalId]),
      null, false, true, null, false, undefined,
      [{
        threadId: externalId,
        harnessId: 'grok',
        // Interrupted, so the completed-Turn fallback cannot answer and the
        // Desktop atom is the only remaining evidence.
        status: 'interrupted',
        // hasUnreadTurn deliberately absent: the Host has no record.
        cwd: '/tmp/project',
        title: '260901-完成未读感知'
      }]
    )

    const snapshot = await bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })
    const external = (snapshot.value.threads as Array<Record<string, any>>)
      .find((entry) => entry.codexhostHarnessId === 'grok')

    expect(external).toMatchObject({ hasUnreadTurn: true, unreadAuthority: 'desktop-persisted' })
    bridge.close()
  })

  it('keeps the CodexHost Harness identity on an external Thread and off native ones', async () => {
    const child = new FakeCodexProcess()
    const externalId = 'aaaaaaaa-1234-4234-8234-123456789abc'
    const { bridge } = loadCodexBridge(child, undefined, null, false, true, null, false, undefined, [
      {
        threadId: externalId,
        harnessId: 'claude-code',
        status: 'completed',
        hasUnreadTurn: false,
        cwd: '/tmp/project',
        title: '260901-供应商调优'
      },
      // A native Codex row is already in the official inventory; the lane
      // drops it instead of hosting the same task twice.
      {
        threadId: 'bbbbbbbb-1234-4234-8234-123456789abc',
        harnessId: 'codex',
        status: 'completed',
        cwd: '/tmp/project',
        title: '原生会话'
      }
    ])

    const snapshot = await bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })
    expect(snapshot).toMatchObject({ ok: true })
    const threads = snapshot.value.threads as Array<Record<string, any>>
    const external = threads.filter((entry) => entry.codexhostHarnessId !== undefined)

    expect(external).toHaveLength(1)
    expect(external[0]).toMatchObject({ codexhostHarnessId: 'claude-code', name: 'cc · 260901-供应商调优' })
    expect(threads.filter((entry) => entry.name === 'cx · 原生会话')).toHaveLength(0)
    bridge.close()
  })

  it('does not official-follow extra-process ids, so Host running stays live without a notLoaded shadow', async () => {
    const child = new FakeCodexProcess()
    const desktopSocket = new FakeCodexDesktopSocket()
    const externalId = 'dddddddd-1234-4234-8234-123456789abc'
    const context = loadCodexBridge(
      child,
      () => nativeRegistryText(),
      desktopSocket,
      false, true, null, false, undefined,
      [{
        threadId: externalId,
        harnessId: 'grok',
        status: 'running',
        cwd: '/tmp/project',
        title: '260901-对话发现'
      }]
    )

    const snapshot = await context.bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })
    await vi.waitFor(() => {
      expect(desktopSocket.writes.some((message) => (
        message.method === 'thread-stream-following-changed'
        && message.params?.following === true
        && message.params?.conversationId !== externalId
      ))).toBe(true)
    })

    // Official thread/follow cannot answer these ids. Following them plants a
    // notLoaded idle snapshot that later hides Host running/completed rows.
    expect(desktopSocket.writes.some((message) => (
      message.method === 'thread-stream-following-changed'
      && message.params?.conversationId === externalId
    ))).toBe(false)
    expect((snapshot.value.threads as Array<Record<string, any>>)
      .find((entry) => entry.codexhostHarnessId === 'grok')).toMatchObject({
      status: 'active',
      lastTurnStatus: 'inProgress',
      name: 'gr · 260901-对话发现'
    })
    expect(context.diagnosticEvents).toContainEqual(expect.objectContaining({
      event: 'codexhost-published',
      outcome: 'projected',
      count: 1,
      details: expect.objectContaining({ discovered: 1 })
    }))
    context.bridge.close()
  })

  it('answers an extra-process id with no Goal, so Host running/completed is not outranked by goal-verifying', async () => {
    // The live shape behind af54797a / 5d686475 after the notLoaded shadow was
    // removed: the row reached the Kernel yet sat in `unknown` — never active,
    // never completed-unread, absent from every group. Extra-process ids are
    // (correctly) excluded from thread/goal/get, but a missing Goal cache entry
    // read as unknown/verifying, and that goal-verifying candidate outranks the
    // inventory-authority Host evidence in the Kernel's reducer.
    const child = new FakeCodexProcess()
    const completedId = 'eeeeeeee-1234-4234-8234-123456789abc'
    const runningId = 'ffffffff-1234-4234-8234-123456789abc'
    const context = loadCodexBridge(
      child,
      () => nativeRegistryText(),
      null, false, true, null, false, undefined,
      [{
        threadId: completedId,
        harnessId: 'grok',
        status: 'completed',
        hasUnreadTurn: true,
        cwd: '/tmp/project',
        title: '260902-完成未读'
      }, {
        threadId: runningId,
        harnessId: 'claude-code',
        status: 'running',
        cwd: '/tmp/project',
        title: '260902-进行中'
      }]
    )
    const { codexBranchObservationV7 } = nodeRequire('../../preload/companion/evidence-adapter-v7.cjs') as {
      codexBranchObservationV7(branch: Record<string, unknown>): { candidates: Array<{ kind: string; authority: string }>; unread: boolean }
    }

    await context.bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })

    // Nothing asks the App Server about ids it cannot answer.
    expect(child.writes.some((frame) => frame.method === 'thread/goal/get'
      && [completedId, runningId].includes(String((frame.params as Record<string, unknown>)?.threadId)))).toBe(false)

    // companionCodexEvidenceV7 stamps `hostExternal` on the branch; mirror it.
    const completedBranch = context.native.privateBranchEvidence(completedId)?.branches?.[0] as Record<string, any>
    expect(completedBranch).toMatchObject({ goalStatus: 'none', goalFreshness: 'fresh' })
    const completed = codexBranchObservationV7({ ...completedBranch, hostExternal: true })
    expect(completed.candidates.map((candidate) => candidate.kind)).toEqual(['turn-completed'])
    expect(completed.candidates.some((candidate) => candidate.authority === 'goal-verifying')).toBe(false)
    expect(completed.unread).toBe(true)

    const runningBranch = context.native.privateBranchEvidence(runningId)?.branches?.[0] as Record<string, any>
    expect(runningBranch).toMatchObject({ goalStatus: 'none', goalFreshness: 'fresh' })
    const running = codexBranchObservationV7({ ...runningBranch, hostExternal: true })
    expect(running.candidates.map((candidate) => candidate.kind)).toEqual(['turn-running'])
    expect(running.candidates.some((candidate) => candidate.authority === 'goal-verifying')).toBe(false)
    context.bridge.close()
  })

  it('keeps an extra-process completion unread after an unconfirmed deep link', async () => {
    const child = new FakeCodexProcess()
    const externalId = 'abababab-1234-4234-8234-123456789abc'
    const context = loadCodexBridge(
      child,
      () => nativeRegistryText(),
      null, false, true, null, false, undefined,
      [{
        threadId: externalId,
        harnessId: 'grok',
        status: 'completed',
        hasUnreadTurn: true,
        cwd: '/tmp/project',
        title: '260902-快捷键打开即读'
      }]
    )
    const external = () => context.bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })
      .then((snapshot) => (snapshot.value.threads as Array<Record<string, any>>).find((row) => row.codexhostHarnessId === 'grok'))
    const before = await external()
    expect(before).toMatchObject({ hasUnreadTurn: true, unreadAuthority: 'desktop-persisted' })

    await expect(context.native.openCompanionCodexTarget({
      key: before!.key,
      provider: 'codex',
      actionAlias: before!.actionAlias,
      revisionAt: before!.updatedAt,
      phase: 'completed'
    })).resolves.toMatchObject({ outcome: 'dispatched' })
    expect(context.native.openedReadAcknowledgements()).toHaveLength(0)
    expect(await external()).toMatchObject({ hasUnreadTurn: true, unreadAuthority: 'desktop-persisted' })
    expect(context.native.privateBranchEvidence(externalId)?.branches?.[0]).toMatchObject({ hasUnreadTurn: true, unreadKnown: true })
    context.bridge.close()
  })

  it('drops an extra-process row the Desktop archived even while the Host list still carries it', async () => {
    // Live shape behind 6e62d596 (2026-09-02): the Desktop archive removed the
    // Grok row, a scan already in flight republished it from the cached Host
    // roster with a newer membership revision, and the row sat in 待继续 until
    // the next full membership publish. The archive must forget the roster entry.
    const child = new FakeCodexProcess()
    const desktopSocket = new FakeCodexDesktopSocket()
    const externalId = 'acacacac-1234-4234-8234-123456789abc'
    const context = loadCodexBridge(
      child,
      () => nativeRegistryText(),
      desktopSocket,
      false, true, null, false, undefined,
      [{
        threadId: externalId,
        harnessId: 'grok',
        status: 'completed',
        hasUnreadTurn: false,
        cwd: '/tmp/project',
        title: '260902-归档后残留'
      }]
    )
    const external = () => context.bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })
      .then((snapshot) => (snapshot.value.threads as Array<Record<string, any>>).find((row) => row.codexhostHarnessId === 'grok'))
    expect(await external()).toBeTruthy()
    await vi.waitFor(() => expect(desktopSocket.writes.length).toBeGreaterThan(0))
    const deltas: Array<Record<string, any>> = []
    const stop = context.bridge.onActivityChanged((delta: Record<string, any>) => deltas.push(delta))
    desktopSocket.push({
      type: 'broadcast',
      method: 'thread-archived',
      sourceClientId: 'codex-desktop-owner',
      version: 2,
      params: { hostId: 'local', conversationId: externalId }
    })
    await new Promise((resolve) => setTimeout(resolve, 80))
    stop()
    expect(deltas.some((delta) => Array.isArray(delta.archivedKeys) && delta.archivedKeys.length === 1)).toBe(true)
    // The roster forgot the id: the next scan, still served from the cached Host
    // page that names the thread, must not publish the row again.
    expect(await external()).toBeUndefined()
    context.bridge.close()
  })

  it('records the non-private Runtime Identity handshake once per semantic identity', () => {
    const context = loadCodexBridge(new FakeCodexProcess())
    const handshakes = () => context.diagnosticEvents.filter((event) => event.event === 'runtime-identity-handshake')

    expect(handshakes()).toEqual([expect.objectContaining({
      scope: 'runtime-identity',
      outcome: 'host-loaded',
      details: expect.objectContaining({
        actualHostAssetId: TEST_RUNTIME_IDENTITY.hostAssetId,
        actualRendererAssetId: TEST_RUNTIME_IDENTITY.rendererAssetId,
        actualKernelRevision: TEST_RUNTIME_IDENTITY.kernelRevision,
        actualTaskPackageRevision: TEST_RUNTIME_IDENTITY.taskPackageRevision,
        artifactState: 'artifact-ready'
      })
    })])
    handshakeTestRuntime(context.platform)
    expect(handshakes()).toHaveLength(1)
    expect(JSON.stringify(handshakes())).not.toMatch(/prompt|objective|threadId|path/i)
    context.bridge.close()
  })

  it('copies V6 Plan pause receipts into the isolated V7 namespace once and preserves rollback data', () => {
    const legacyKey = 'eypc/companion/plan-pause/v1'
    const v7Key = 'eypc/companion/v7/plan-pause'
    const legacy = {
      version: 1,
      receipts: [{ key: 'abcdef0123456789', planLifecycleRevision: 7, paused: true, updatedAt: 123 }]
    }
    const values = new Map<string, unknown>([[legacyKey, legacy]])
    const firstWrites: string[] = []
    const first = loadCodexBridge(new FakeCodexProcess(), undefined, null, false, true, null, false, { values, writes: firstWrites })

    expect(values.get(legacyKey)).toBe(legacy)
    expect(values.get(v7Key)).toEqual({
      version: 7,
      receipts: [{ key: 'abcdef0123456789', planLifecycleRevision: 7, paused: true, updatedAt: 123 }]
    })
    expect(firstWrites.filter((key) => key === v7Key)).toHaveLength(1)
    expect(first.platform.companionKernel).toBeTruthy()
    first.bridge.close()

    const secondWrites: string[] = []
    const second = loadCodexBridge(new FakeCodexProcess(), undefined, null, false, true, null, false, { values, writes: secondWrites })
    expect(secondWrites).not.toContain(v7Key)
    expect(values.get(legacyKey)).toBe(legacy)
    expect(second.platform.companionKernel).toBeTruthy()
    second.bridge.close()
  })

  it('isolates known paused keys when their migration cannot be persisted', () => {
    const values = new Map<string, unknown>([[
      'eypc/companion/plan-pause/v1',
      { version: 1, receipts: [{ key: 'abcdef0123456789', planLifecycleRevision: 7, paused: true, updatedAt: 123 }] }
    ]])
    const legacyKey = [...values.keys()][0]!
    const context = loadCodexBridge(new FakeCodexProcess(), undefined, null, false, true, null, false, { values, failWrites: true })

    const kernel = context.platform.companionKernel
    expect(kernel).toBeTruthy()
    const providers = { codex: true, claude: false, cursor: false }
    const protectedKey = (values.get(legacyKey) as { receipts: Array<{ key: string }> }).receipts[0]!.key
    const unaffectedKey = 'fedcba9876543210'
    const receipt = kernel.attach({ enabled: true, providers })
    const result = kernel.syncPackage({ lease: receipt.lease, draft: v7EvidenceDraft({
      producer: 'host-evidence', draftRevision: 1, acceptedAt: Date.now(), enabled: true, providers, complete: true,
      sourceGenerations: { codex: 1 }, tasks: [protectedKey, unaffectedKey].map(key => ({
        key, provider: 'codex', kind: 'codex-thread', phase: 'completed', revisionAt: 7, planReady: true, planLifecycleRevision: 7
      }))
    }) })
    expect(result.tasks.map((task: { key: string }) => task.key)).toEqual([unaffectedKey])
    expect(context.diagnosticEvents).toContainEqual(expect.objectContaining({
      scope: 'companion-storage',
      event: 'v7-plan-pause-migration',
      outcome: 'degraded',
      details: { namespace: 'v7', legacyPreserved: true }
    }))
    expect(values.has('eypc/companion/v7/plan-pause')).toBe(false)
    context.bridge.close()
    for (const invalid of [{ version: 99, receipts: [] }, { version: 1, receipts: [{ paused: true }] }]) {
      values.set(legacyKey, invalid)
      const blocked = loadCodexBridge(new FakeCodexProcess(), undefined, null, false, true, null, false, { values, failWrites: true })
      expect(blocked.platform.companionKernel).toBeNull()
      blocked.bridge.close()
    }
  })

  it('exposes only the V6 command surface and dispatches a first-class Cursor root through it', async () => {
    const context = loadCodexBridge(new FakeCodexProcess())
    handshakeTestRuntime(context.publicPlatform)
    const kernel = context.platform.companionKernel
    const publicKernel = context.publicPlatform.companionKernel
    const cursorRevision = Date.now()
    kernel.attach({ enabled: true, providers: { codex: true, claude: false, cursor: true }, dynamicTaskWindowHours: 36 })
    const readyPackage = seedBridgeSnapshot(kernel,
      v7EvidenceDraft({
        producer: 'host-preflight',
        sourceTaskStateRevision: 'task-state-v12',
        draftRevision: 1,
        acceptedAt: Date.now(),
        enabled: true,
        providers: { codex: true, claude: false, cursor: true },
        complete: true,
        focusedKey: '',
        sourceGenerations: { codex: 1, claude: 0, cursor: 1 },
        sourceLaneGenerations: {
          codex: { membership: 1, activity: 1, interaction: 1, unread: 1, planArtifact: 1, metadata: 1, topology: 1 },
          claude: { membership: 0, activity: 0, interaction: 0, unread: 0, planArtifact: 0, metadata: 0, topology: 0 },
          cursor: { membership: 1, activity: 1, interaction: 1, unread: 1, planArtifact: 1, metadata: 1, topology: 1 }
        },
        providerHealth: {
          codex: { status: 'ready', generation: 1, errorCode: '' },
          claude: { status: 'disabled', generation: 0, errorCode: '' },
          cursor: { status: 'ready', generation: 1, errorCode: '' }
        },
        tasks: [{
          key: 'cursor:aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
          provider: 'cursor',
          kind: 'cursor-session',
          family: 'cursor:aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
          role: 'root',
          phase: 'running',
          cycleTier: 'active',
          dynamicGroup: 'active',
          actionAlias: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
          revisionAt: cursorRevision,
          membershipRevision: cursorRevision,
          phaseRevision: cursorRevision,
          unreadRevision: cursorRevision,
          visibilityRevision: cursorRevision,
          statusEnteredAt: cursorRevision,
          lastQuestionAt: cursorRevision,
          createdAt: cursorRevision - 100,
          hidden: false,
          unreadKnown: true,
          unread: false,
          planImplementation: false,
          planReady: false,
          planLifecycleRevision: 0,
          paused: false,
          turnMode: 'unknown',
          idleConfirmed: false,
          localPin: false,
          dynamicEligible: true,
          capabilities: { open: true, archive: false, pause: false, resume: false, executePlan: false }
        }]
      })
    )
    expect(readyPackage).toMatchObject({ complete: true, views: { cycleKeys: ['cursor:aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee'] } })
    expect(publicKernel).not.toHaveProperty('publishAuxiliaryCycleTasks')
    expect(publicKernel).not.toHaveProperty('syncPackage')
    expect(publicKernel).not.toHaveProperty('dispatch')
    expect(publicKernel).not.toHaveProperty('getPackage')
    await expect(publicKernel.dispatchCommand({
      revision: 'companion-task-command-v1',
      operationId: 'cursor-production-cycle-1',
      command: 'cycle',
      selector: { direction: 1 },
      source: 'global-shortcut',
      expectedRevision: { snapshot: readyPackage.packageRevision, topology: readyPackage.topologyRevision }
    })).resolves.toMatchObject({
      outcome: 'dispatched',
      provider: 'cursor',
      key: 'cursor:aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee'
    })
    context.bridge.close()
  })

  it('treats an exact Claude unread snapshot as known across unread and inventory lanes', async () => {
    const noopWatch = () => () => undefined
    const context = loadCodexBridge(
      new FakeCodexProcess(),
      () => nativeRegistryText(),
      null,
      false,
      true,
      {
        inspect: () => ({ available: true }),
        readCodeStateSnapshot: () => ({
          generation: 3,
          stateGeneration: 3,
          readAt: 350,
          sessions: [{
            sessionId: 'local-b',
            phase: 'completed',
            stateCompatibility: 'compatible',
            stateGeneration: 3,
            phaseUpdatedAt: 300,
            turnStartedAt: 250,
            lastStopAt: 300,
            lastActivityAt: 300,
            metadataUpdatedAt: 300,
            createdAt: 100
          }]
        }),
        readCodeUnread: async () => ({ ids: [], generation: 2, readAt: 200 }),
        watchCodeState: noopWatch,
        watchCodeSessions: noopWatch,
        watchCodeUnread: noopWatch,
        close: () => undefined
      }
    )
    const kernel = seedSingleClaudeKernelTask(context)

    await expect(context.native.applyClaudeUnreadToCompanionKernel()).resolves.toBe(true)
    expect(kernel.getPackage().tasks.find((task: Record<string, any>) => task.key === 'claude:local-a'))
      .toMatchObject({ phase: 'completed', unreadKnown: true, unread: false })

    expect(context.native.applyClaudeInventoryDeltaToCompanionKernel({
      acceptedAt: 300,
      mutations: [{
        mutation: 'upsert',
        key: 'claude:local-b',
        session: {
          sessionId: 'local-b',
          phase: 'completed',
          stateCompatibility: 'compatible',
          stateGeneration: 300,
          phaseUpdatedAt: 300,
          turnStartedAt: 250,
          lastStopAt: 300,
          lastActivityAt: 300,
          metadataUpdatedAt: 300,
          createdAt: 100
        }
      }]
    })).toBe(true)
    expect(kernel.getPackage().tasks.find((task: Record<string, any>) => task.key === 'claude:local-b'))
      .toMatchObject({ phase: 'unknown', unreadKnown: true, unread: false })
    expect(context.native.applyClaudeStateToCompanionKernel()).toBe(true)
    expect(kernel.getPackage().tasks.find((task: Record<string, any>) => task.key === 'claude:local-b'))
      .toMatchObject({ phase: 'completed', unreadKnown: true, unread: false })
    expect(context.diagnosticEvents.filter((event) => event.event === 'claude-unread-v7').at(-1))
      .toMatchObject({ outcome: 'accepted' })
    expect(context.diagnosticEvents.filter((event) => event.event === 'claude-inventory-v7').at(-1))
      .toMatchObject({ outcome: 'accepted' })
    context.bridge.close()
  })

  it('keeps Claude inventory delivery off the activity, interaction and unread waterlines', () => {
    const noopWatch = () => () => undefined
    const context = loadCodexBridge(
      new FakeCodexProcess(),
      () => nativeRegistryText(),
      null,
      false,
      true,
      {
        inspect: () => ({ available: true }),
        readCodeStateSnapshot: () => ({
          generation: 2,
          stateGeneration: 2,
          readAt: 400,
          sessions: [{
            sessionId: 'local-a',
            phase: 'completed',
            stateCompatibility: 'compatible',
            stateGeneration: 2,
            phaseUpdatedAt: 200,
            turnStartedAt: 100,
            lastStopAt: 200,
            lastActivityAt: 180,
            metadataUpdatedAt: 150,
            createdAt: 80
          }]
        }),
        watchCodeState: noopWatch,
        watchCodeSessions: noopWatch,
        watchCodeUnread: noopWatch,
        close: () => undefined
      }
    )
    const kernel = seedSingleClaudeKernelTask(context, {
      phase: 'running',
      dynamicGroup: 'active',
      idleConfirmed: false,
      capabilities: { archive: false }
    })

    const before = { ...kernel.getPackage().sourceLaneGenerations.claude }
    expect(context.native.applyClaudeInventoryDeltaToCompanionKernel({
      generation: 90,
      acceptedAt: 300,
      mutations: [{
        mutation: 'upsert',
        key: 'claude:local-a',
        session: {
          sessionId: 'local-a',
          phase: 'running',
          stateCompatibility: 'compatible',
          stateGeneration: 1,
          phaseUpdatedAt: 150,
          turnStartedAt: 100,
          lastActivityAt: 150,
          metadataUpdatedAt: 300,
          createdAt: 80
        }
      }]
    })).toBe(true)

    const afterInventory = kernel.getPackage()
    expect(afterInventory.sourceLaneGenerations.claude).toMatchObject({
      activity: before.activity,
      interaction: before.interaction,
      unread: before.unread,
      topology: before.topology
    })
    expect(afterInventory.tasks.find((task: Record<string, any>) => task.key === 'claude:local-a'))
      .toMatchObject({ phase: 'running' })

    expect(context.native.applyClaudeStateToCompanionKernel()).toBe(true)
    const afterState = kernel.getPackage()
    expect(afterState.sourceLaneGenerations.claude.activity).toBe(2)
    expect(afterState.tasks.find((task: Record<string, any>) => task.key === 'claude:local-a'))
      .toMatchObject({ phase: 'completed' })
    context.bridge.close()
  })

  it.each([0, 2])('accepts Claude App completion after a later Hook start with %i children', (childCount) => {
    const code = nodeRequire(resolve(process.cwd(), 'preload/claude/code-sessions.cjs'))
    const localId = 'local_11111111-1111-4111-8111-111111111111'
    const cliId = '22222222-2222-4222-8222-222222222222'
    const metadata = { sessionId: localId, cliSessionId: cliId, createdAt: 80, lastActivityAt: 100 }
    const noopWatch = () => () => undefined
    let generation = 2
    let hook: Record<string, any> = {
      phase: 'running', lastEvent: 'pre-tool', turnStartedAt: 1_020, lastEventAt: 1_100,
      subagents: Object.fromEntries(Array.from({ length: childCount }, (_, index) => [`agent-${index}`, {
        agentId: `agent-${index}`, active: true, startedAt: 1_100, lastActivityAt: 1_100
      }]))
    }
    let app: Record<string, any> = {
      sessionId: localId, phase: 'running', turnStartedAt: 1_000, phaseUpdatedAt: 1_000,
      lastEventAt: 1_000, evidenceProvenance: 'live-append'
    }
    const context = loadCodexBridge(new FakeCodexProcess(), () => nativeRegistryText(), null, false, true, {
      inspect: () => ({ available: true }),
      readCodeStateSnapshot: () => ({
        generation, readAt: 3_000 + generation,
        sessions: code.correlateCodeSessions([metadata], new Map([[cliId, hook]]), new Map(), {
          compatibility: 'compatible', generation, entries: [app]
        }, { now: 3_000 }).sessions
      }),
      watchCodeState: noopWatch, watchCodeSessions: noopWatch, watchCodeUnread: noopWatch,
      close: () => undefined
    })
    const kernel = seedSingleClaudeKernelTask(context, { key: `claude:${localId}`, actionAlias: localId })
    context.native.applyClaudeStateToCompanionKernel()
    expect(kernel.getPackage().tasks[0].phase).toBe('running')
    expect(kernel.getPackage().tasks[0].topology.liveCount).toBe(childCount + 1)
    generation += 1
    hook = { ...hook, phase: 'completed', lastEvent: 'stop', lastStopAt: 2_000, lastEventAt: 2_000,
      subagents: Object.fromEntries(Object.entries(hook.subagents).map(([key, value]) => [key, {
        ...(value as Record<string, unknown>), active: false, stoppedAt: 1_900, lastActivityAt: 1_900
      }])) }
    app = { ...app, phase: 'completed', lastStopAt: 2_000, phaseUpdatedAt: 2_000,
      lastEventAt: 2_000, evidenceProvenance: 'exact-terminal' }
    context.native.applyClaudeStateToCompanionKernel()
    expect(kernel.getPackage().tasks[0]).toMatchObject({ phase: 'completed', topology: { liveCount: 0 } })
    generation += 1
    hook = { ...hook, phase: 'running', lastEvent: 'pre-tool', turnStartedAt: 2_500, lastEventAt: 2_600 }
    context.native.applyClaudeStateToCompanionKernel()
    expect(kernel.getPackage().tasks[0].phase).toBe('running')
    context.bridge.close()
  })

  it('clears Claude liveCount when hook children go inactive and the parent fold is stopped', () => {
    const noopWatch = () => () => undefined
    let generation = 2
    let session: Record<string, unknown> = {
      sessionId: 'local-a',
      phase: 'running',
      stateCompatibility: 'compatible',
      stateGeneration: 2,
      phaseUpdatedAt: 1_000,
      turnStartedAt: 1_000,
      lastActivityAt: 1_000,
      metadataUpdatedAt: 1_000,
      createdAt: 800,
      topologyComplete: true,
      subagents: [{
        agentId: 'agent-a',
        active: true,
        startedAt: 1_000,
        stoppedAt: 0,
        lastActivityAt: 1_000
      }]
    }
    const context = loadCodexBridge(
      new FakeCodexProcess(),
      () => nativeRegistryText(),
      null,
      false,
      true,
      {
        inspect: () => ({ available: true }),
        readCodeStateSnapshot: () => ({
          generation,
          stateGeneration: generation,
          readAt: 400 + generation,
          topologyComplete: true,
          sessions: [session]
        }),
        watchCodeState: noopWatch,
        watchCodeSessions: noopWatch,
        watchCodeUnread: noopWatch,
        close: () => undefined
      }
    )
    const kernel = seedSingleClaudeKernelTask(context, {
      phase: 'running',
      dynamicGroup: 'active',
      idleConfirmed: false,
      capabilities: { archive: false }
    })

    expect(context.native.applyClaudeStateToCompanionKernel()).toBe(true)
    expect(kernel.getPackage().tasks.find((task: Record<string, any>) => task.key === 'claude:local-a'))
      .toMatchObject({ phase: 'running', topology: { liveCount: 2 } })

    generation = 3
    session = {
      ...session,
      phase: 'stopped',
      stateGeneration: 3,
      phaseUpdatedAt: 1_000,
      lastStopAt: 1_000,
      lastActivityAt: 1_000,
      subagents: [{
        agentId: 'agent-a',
        active: false,
        startedAt: 1_000,
        stoppedAt: 1_000,
        lastActivityAt: 1_000
      }]
    }
    expect(context.native.applyClaudeStateToCompanionKernel()).toBe(true)
    expect(kernel.getPackage().tasks.find((task: Record<string, any>) => task.key === 'claude:local-a'))
      .toMatchObject({ phase: 'stopped', topology: { liveCount: 0 } })
    expect(kernel.getPackage().views.counts.active).toBe(0)
    context.bridge.close()
  })

  it('does not manufacture a Claude read from an inventory mutation without unread authority', () => {
    const noopWatch = () => () => undefined
    const context = loadCodexBridge(
      new FakeCodexProcess(),
      () => nativeRegistryText(),
      null,
      false,
      true,
      {
        inspect: () => ({ available: true }),
        watchCodeState: noopWatch,
        watchCodeSessions: noopWatch,
        watchCodeUnread: noopWatch,
        close: () => undefined
      }
    )
    const kernel = seedSingleClaudeKernelTask(context, {
      unreadKnown: true,
      unread: true
    })

    expect(context.native.applyClaudeInventoryDeltaToCompanionKernel({
      generation: 50,
      acceptedAt: 300,
      mutations: [{
        mutation: 'upsert',
        key: 'claude:local-a',
        session: {
          sessionId: 'local-a',
          phase: 'completed',
          stateCompatibility: 'compatible',
          stateGeneration: 1,
          phaseUpdatedAt: 300,
          turnStartedAt: 90,
          lastStopAt: 300,
          lastActivityAt: 300,
          metadataUpdatedAt: 300,
          createdAt: 80
        }
      }]
    })).toBe(true)

    expect(kernel.getPackage().sourceLaneGenerations.claude.unread).toBe(1)
    expect(kernel.getPackage().tasks.find((task: Record<string, any>) => task.key === 'claude:local-a'))
      .toMatchObject({ phase: 'completed', unreadKnown: true, unread: true })
    context.bridge.close()
  })

  it('resolves nested same-session forks to one root and leaves missing, mismatched or cyclic forks standalone', () => {
    const context = loadCodexBridge(new FakeCodexProcess())
    const rootId = FIXED_THREAD_IDS[0]
    const childId = 'a2345678-1234-4234-8234-123456789abc'
    const nestedId = 'b2345678-1234-4234-8234-123456789abc'
    const missingId = 'c2345678-1234-4234-8234-123456789abc'
    const mismatchedId = 'd2345678-1234-4234-8234-123456789abc'
    const cycleAId = 'e2345678-1234-4234-8234-123456789abc'
    const cycleBId = 'f2345678-1234-4234-8234-123456789abc'
    const topology = context.native.codexInventoryThreadTopology([
      { id: rootId, sessionId: 'session-root' },
      { id: childId, sessionId: 'session-root', forkedFromId: rootId },
      { id: nestedId, sessionId: 'session-root', forkedFromId: childId },
      { id: missingId, sessionId: 'session-root', forkedFromId: '02345678-1234-4234-8234-123456789abc' },
      { id: mismatchedId, sessionId: 'session-other', forkedFromId: rootId },
      { id: cycleAId, sessionId: 'session-cycle', forkedFromId: cycleBId },
      { id: cycleBId, sessionId: 'session-cycle', forkedFromId: cycleAId }
    ])

    expect(topology.relations.get(childId)).toBe(rootId)
    expect(topology.relations.get(nestedId)).toBe(rootId)
    expect(topology.depths.get(childId)).toBe(1)
    expect(topology.depths.get(nestedId)).toBe(2)
    expect(topology.relations.has(missingId)).toBe(false)
    expect(topology.relations.has(mismatchedId)).toBe(false)
    expect(topology.relations.has(cycleAId)).toBe(false)
    expect(topology.relations.has(cycleBId)).toBe(false)
    expect([...topology.isolated]).toEqual(expect.arrayContaining([
      missingId,
      mismatchedId,
      cycleAId,
      cycleBId
    ]))
    context.bridge.close()
  })

  it('links a forkless subagent row to the root its parentThreadId names', () => {
    const context = loadCodexBridge(new FakeCodexProcess())
    const rootId = FIXED_THREAD_IDS[0]
    const subagentId = 'a3345678-1234-4234-8234-123456789abc'
    const orphanSubagentId = 'b3345678-1234-4234-8234-123456789abc'
    const plainRootId = 'c3345678-1234-4234-8234-123456789abc'
    const topology = context.native.codexInventoryThreadTopology([
      // A root makes no parent claim; its sessionId is its own id.
      { id: rootId, sessionId: rootId },
      // A subagent run: no forkedFromId, parentThreadId names the root and
      // its sessionId stays its own id (the RPC boundary shape).
      { id: subagentId, sessionId: subagentId, parentThreadId: rootId },
      // The same claim with the root absent from the inventory is an orphan.
      { id: orphanSubagentId, sessionId: orphanSubagentId, parentThreadId: '02345678-1234-4234-8234-123456789abc' },
      // A session id naming another thread is not a claim by itself.
      { id: plainRootId, sessionId: rootId }
    ])

    expect(topology.relations.get(subagentId)).toBe(rootId)
    expect(topology.depths.get(subagentId)).toBe(1)
    expect(topology.relations.has(rootId)).toBe(false)
    expect(topology.relations.has(plainRootId)).toBe(false)
    expect(topology.relations.has(orphanSubagentId)).toBe(false)
    expect([...topology.isolated]).toEqual([orphanSubagentId])
    context.bridge.close()
  })

  it('keeps the Claude Node Host and Float package lane live while Main is hidden', async () => {
    const realFs = nodeRequire('node:fs') as typeof import('node:fs')
    const claudeModule = nodeRequire(resolve(process.cwd(), 'preload/claude/index.cjs')) as {
      createClaudeBridge(dependencies: Record<string, unknown>): Record<string, any>
    }
    const root = mkdtempSync(pathModule.join(tmpdir(), 'eypc-hidden-claude-host-'))
    const claudeHome = pathModule.join(root, '.claude')
    const appData = pathModule.join(root, 'Claude')
    const codeRoot = pathModule.join(appData, 'claude-code-sessions')
    const codeDirectory = pathModule.join(codeRoot, 'org', 'user')
    const logDirectory = pathModule.join(root, 'logs')
    const dataDirectory = pathModule.join(root, 'eypc-data')
    const localId = 'local_11111111-1111-4111-8111-111111111111'
    const cliId = '22222222-2222-4222-8222-222222222222'
    mkdirSync(claudeHome, { recursive: true })
    mkdirSync(codeDirectory, { recursive: true })
    mkdirSync(logDirectory, { recursive: true })
    mkdirSync(dataDirectory, { recursive: true })
    writeFileSync(pathModule.join(logDirectory, 'main.log'), '')
    writeFileSync(pathModule.join(codeDirectory, `${localId}.json`), JSON.stringify({
      sessionId: localId,
      cliSessionId: cliId,
      title: 'Hidden Host regression',
      cwd: '/work/project',
      originCwd: '/work/project',
      createdAt: 1_000,
      lastActivityAt: 2_000,
      lastFocusedAt: 2_000,
      model: 'claude-opus-5',
      isArchived: false,
      completedTurns: 1
    }))

    const directoryWatchers = new Map<string, (event: string, filename: string | null) => void>()
    const fileWatchers = new Map<string, { interval: number; listener: () => void }>()
    const controlledFs = new Proxy(realFs, {
      get(target, key) {
        if (key === 'watch') return (directory: string, _options: unknown, listener: (event: string, filename: string | null) => void) => {
          directoryWatchers.set(directory, listener)
          return { on: () => undefined, close: () => undefined }
        }
        if (key === 'watchFile') return (filePath: string, options: { interval?: number }, listener: () => void) => {
          fileWatchers.set(filePath, { interval: Number(options?.interval) || 0, listener })
        }
        if (key === 'unwatchFile') return (filePath: string) => { fileWatchers.delete(filePath) }
        return Reflect.get(target, key)
      }
    })
    const claudeBridge = claudeModule.createClaudeBridge({
      fs: controlledFs,
      path: pathModule,
      os: { homedir: () => root, tmpdir },
      platform: 'darwin',
      process: { platform: 'darwin', env: { PATH: '' } },
      env: { PATH: '' },
      claudeHome,
      claudeAppDataRoot: appData,
      claudeCodeRoot: codeRoot,
      claudeLogDirectory: logDirectory,
      claudeAppVersion: '1.28929.0',
      dataDirectory
    })
    writeFileSync(claudeBridge.queuePath, '')
    const initial = claudeBridge.readCodeSnapshot({ now: Date.now() })
    const context = loadCodexBridge(
      new FakeCodexProcess(),
      () => nativeRegistryText(),
      null,
      true,
      true,
      claudeBridge,
      true
    )
    const kernel = context.platform.companionKernel
    const generation = Math.max(1, Number(initial.generation) || 0)
    kernel.attach({ enabled: true, providers: { codex: false, claude: true }, dynamicTaskWindowHours: 36 })
    seedBridgeSnapshot(kernel,
      v7EvidenceDraft({
        producer: 'host-preflight',
        sourceTaskStateRevision: 'task-state-v12',
        draftRevision: 1,
        acceptedAt: Date.now(),
        enabled: true,
        providers: { codex: false, claude: true },
        complete: true,
        focusedKey: '',
        sourceGenerations: { codex: 0, claude: generation },
        sourceLaneGenerations: {
          codex: { membership: 0, activity: 0, unread: 0 },
          claude: { membership: generation, activity: generation, unread: generation }
        },
        tasks: [{
          key: `claude:${localId}`,
          provider: 'claude',
          kind: 'claude-session',
          phase: 'unknown',
          cycleTier: 'none',
          dynamicGroup: 'none',
          actionAlias: localId,
          revisionAt: 2_000,
          membershipRevision: 2_000,
          phaseRevision: 2_000,
          unreadRevision: 2_000,
          visibilityRevision: 2_000,
          statusEnteredAt: 2_000,
          lastQuestionAt: 2_000,
          createdAt: 1_000,
          displayOrder: 0,
          cycleOrder: 0,
          attentionOrder: 0,
          hidden: false,
          unread: false,
          planImplementation: false,
          planReady: false,
          planLifecycleRevision: 0,
          paused: false,
          turnMode: 'unknown',
          idleConfirmed: false,
          localPin: false,
          dynamicEligible: true,
          capabilities: { open: true, archive: false, pause: false, resume: false, executePlan: false }
        }]
      })
    )
    context.platform.float.sync({
      visible: true,
      snapshot: {
        version: 2,
        baseRevision: 1,
        style: 'water',
        expandedFields: ['tasks'],
        conversationInboxEnabled: true,
        quota: {},
        conversations: { ongoing: [], stopped: [], hidden: [], completedUnread: [], completed: [] }
      },
      position: { displayId: 'display-1', edge: 'right' }
    })
    await vi.waitFor(() => expect(context.floatAppliedAt()).toBeGreaterThan(0))
    context.triggerPluginOut(false)

    const promptAt = Date.now()
    appendFileSync(claudeBridge.queuePath,
      `${JSON.stringify({ s: cliId, e: 'UserPromptSubmit', t: promptAt, p: 42 })}\n`
      + `${JSON.stringify({ s: cliId, e: 'SubagentStart', a: 'background-a', t: promptAt, p: 42 })}\n`)
    directoryWatchers.get(dataDirectory)?.('change', 'eypc-claude-events.jsonl')
    await vi.waitFor(() => expect(kernel.getPackage().tasks[0].phase).toBe('running'))
    expect(kernel.getPackage().tasks[0].topology.liveCount).toBe(2)
    await vi.waitFor(() => expect(context.floatAppliedAt()).toBeGreaterThanOrEqual(promptAt))
    expect(context.floatAppliedAt() - promptAt).toBeLessThanOrEqual(250)

    const stopAt = Date.now()
    // Hidden Host recovery must fold the completion prefix even when another
    // session produces more than 2,000 later events before its next read.
    appendFileSync(claudeBridge.queuePath,
      `${JSON.stringify({ s: cliId, e: 'Stop', t: stopAt, p: 42 })}\n`
      + `${JSON.stringify({ s: cliId, e: 'SubagentStop', a: 'background-a', t: stopAt, p: 42 })}\n`
      + Array.from({ length: 2_100 }, () =>
        `${JSON.stringify({ s: 'unrelated-session', e: 'PostToolUse', t: stopAt, p: 43 })}\n`).join(''))
    const recovery = fileWatchers.get(claudeBridge.queuePath)
    expect(recovery?.interval).toBe(1_000)
    await new Promise((resolvePromise) => setTimeout(resolvePromise, recovery?.interval || 1_000))
    recovery?.listener()
    await vi.waitFor(() => expect(kernel.getPackage().tasks[0].phase).toBe('completed'))
    expect(kernel.getPackage().tasks[0].topology.liveCount).toBe(0)
    await vi.waitFor(() => expect(context.floatAppliedAt()).toBeGreaterThanOrEqual(stopAt))
    expect(context.floatAppliedAt() - stopAt).toBeLessThanOrEqual(1_250)

    expect(context.floatSends.some((entry) => entry.channel === 'eypc-float:task-package'
      && entry.payload.taskSnapshot.tasks[0].phase === 'running')).toBe(true)
    expect(context.floatSends.some((entry) => entry.channel === 'eypc-float:task-package'
      && entry.payload.taskSnapshot.tasks[0].phase === 'completed')).toBe(true)
    context.triggerPluginOut(true)
    claudeBridge.close()
  }, 10_000)

  it('distinguishes exact branch terminals from stale connector activity and keeps an open question', () => {
    const context = loadCodexBridge(new FakeCodexProcess())
    const staleActive = {
      status: 'active',
      statusAuthority: 'app-server-live',
      activityEvidence: 'activity-event',
      activeFlags: [],
      lastTurnStatus: 'interrupted'
    }

    expect(context.native.codexObservationForThread({
      ...staleActive,
      lastTurnEvidence: 'turn-completed',
      idleConfirmed: true
    }).candidates).toContainEqual(expect.objectContaining({ kind: 'turn-interrupted', authority: 'terminal', exact: true }))
    expect(context.native.codexObservationForThread({
      ...staleActive,
      lastTurnEvidence: 'inventory'
    }).candidates).toContainEqual(expect.objectContaining({ kind: 'turn-running' }))
    expect(context.native.codexObservationForThread({
      ...staleActive,
      activeFlags: ['waitingOnUserInput'],
      lastTurnEvidence: 'turn-completed'
    })).toMatchObject({ interactionKind: 'user-input' })
    expect(context.native.codexObservationForThread({
      ...staleActive,
      lastTurnStatus: 'failed',
      lastTurnEvidence: 'turn-completed'
    }).candidates).toContainEqual(expect.objectContaining({ kind: 'turn-failed', authority: 'terminal', exact: true }))
    expect(context.native.codexObservationForThread({
      ...staleActive, idleConfirmed: true, lastTurnStatus: 'failed', lastTurnEvidence: 'inventory'
    }).candidates).toContainEqual(expect.objectContaining({ kind: 'turn-running', authority: 'live-turn' }))
    context.triggerPluginOut(true)
  })

  it('keeps an active Goal running across automatic Turns and publishes completion once the Goal completes', async () => {
    const child = new FakeCodexProcess()
    child.statusOverrides.set(FIXED_THREAD_IDS[1], 'idle')
    const threadId = FIXED_THREAD_IDS[3]
    child.goalStates.set(threadId, { status: 'active', updatedAt: 2_000_000_050 })
    const context = loadCodexBridge(
      child,
      () => nativeRegistryTextWithUnread([threadId]),
      null,
      true,
      true,
      null,
      true
    )
    const kernel = context.platform.companionKernel
    kernel.attach({ enabled: true, providers: { codex: true, claude: false }, dynamicTaskWindowHours: 36 })
    await waitForColdInventory(() => expect(kernel.getPackage().tasks
      .find((task: Record<string, any>) => task.displayName === '跨端未知')).toMatchObject({
      phase: 'running',
      unread: true,
      dynamicGroup: 'active'
    }))
    const task = kernel.getPackage().tasks.find((value: Record<string, any>) => value.displayName === '跨端未知')
    expect(kernel.getPackage().views.counts).toMatchObject({ active: 1, unread: 0 })

    context.platform.float.sync({
      visible: true,
      snapshot: {
        version: 2,
        baseRevision: 1,
        style: 'water',
        expandedFields: ['tasks'],
        conversationInboxEnabled: true,
        quota: {},
        conversations: { ongoing: [], stopped: [], hidden: [], completedUnread: [], completed: [] }
      },
      position: { displayId: 'display-1', edge: 'right' }
    })
    await vi.waitFor(() => expect(context.floatAppliedAt()).toBeGreaterThan(0))
    const floatBaseline = context.floatSends.length
    const phases: string[] = []
    const stopPackage = kernel.onPackage((value: Record<string, any>) => {
      const candidate = value.tasks.find((entry: Record<string, any>) => entry.key === task.key)
      if (candidate) phases.push(candidate.phase)
    })

    child.stdout.emit('data', `${JSON.stringify({
      method: 'turn/completed',
      params: {
        threadId,
        turn: { status: 'completed', startedAt: 2_000_000_100, completedAt: 2_000_000_120 }
      }
    })}\n`)
    await vi.waitFor(() => expect(context.native.privateBranchEvidence(threadId)?.branches?.[0]).toMatchObject({
      goalStatus: 'active',
      goalFreshness: 'fresh'
    }))
    expect(kernel.getPackage().tasks.find((entry: Record<string, any>) => entry.key === task.key))
      .toMatchObject({ phase: 'running', unread: true, terminalAt: 0 })
    expect(kernel.getPackage().views.counts).toMatchObject({ active: 1, unread: 0 })
    expect(phases).not.toContain('completed')

    child.stdout.emit('data', `${JSON.stringify({
      method: 'turn/started',
      params: { threadId, turn: { status: 'inProgress', startedAt: 2_000_000_200 } }
    })}\n`)
    await vi.waitFor(() => expect(context.native.privateBranchEvidence(threadId)?.branches?.[0]).toMatchObject({
      lastTurnStatus: 'inProgress',
      goalStatus: 'active',
      goalFreshness: 'fresh'
    }))
    expect(kernel.getPackage().tasks.find((entry: Record<string, any>) => entry.key === task.key))
      .toMatchObject({ phase: 'running', unread: true, terminalAt: 0 })
    expect(kernel.getPackage().views.counts).toMatchObject({ active: 1, unread: 0 })
    expect(phases).not.toContain('completed')

    const turnFloatPhases = context.floatSends.slice(floatBaseline)
      .filter((entry) => entry.channel === 'eypc-float:task-package')
      .flatMap((entry) => entry.payload.taskSnapshot.tasks)
      .filter((entry: Record<string, any>) => entry.key === task.key)
      .map((entry: Record<string, any>) => entry.phase)
    expect(turnFloatPhases).toContain('running')
    expect(turnFloatPhases).not.toContain('completed')

    // Deliberately omit thread/goal/updated. The terminal candidate must
    // single-flight re-read the now-complete Goal before publishing completion.
    child.goalStates.set(threadId, { status: 'complete', updatedAt: 2_000_000_300 })
    child.stdout.emit('data', `${JSON.stringify({
      method: 'turn/completed',
      params: {
        threadId,
        turn: { status: 'completed', startedAt: 2_000_000_200, completedAt: 2_000_000_220 }
      }
    })}\n`)
    await vi.waitFor(() => expect(context.native.privateBranchEvidence(threadId)?.branches?.[0]).toMatchObject({
      lastTurnStatus: 'completed',
      goalStatus: 'complete',
      goalFreshness: 'fresh'
    }))
    await vi.waitFor(() => expect(kernel.getPackage().tasks
      .find((entry: Record<string, any>) => entry.key === task.key)).toMatchObject({
      phase: 'completed',
      unread: true,
      dynamicGroup: 'unread'
    }))
    expect(kernel.getPackage().views.counts).toMatchObject({ active: 0, unread: 1 })
    await vi.waitFor(() => expect(context.floatSends.some((entry) => entry.channel === 'eypc-float:task-package'
      && entry.payload.taskSnapshot.tasks.some((candidate: Record<string, any>) => candidate.key === task.key
        && candidate.phase === 'completed'
        && candidate.unread === true))).toBe(true))
    expect(phases.filter((phase) => phase === 'completed')).toHaveLength(1)

    const goalNotification = {
      method: 'thread/goal/updated',
      params: {
        threadId,
        goal: {
          status: 'complete',
          updatedAt: 2_000_000_300,
          objective: 'private objective from notification',
          timeUsedSeconds: 91,
          tokensUsed: 101
        }
      }
    }
    child.stdout.emit('data', `${JSON.stringify(goalNotification)}\n`)
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 0))
    expect(phases.filter((phase) => phase === 'completed')).toHaveLength(1)

    const stableRevision = kernel.getPackage().packageRevision
    const stableFloatCount = context.floatSends.length
    child.stdout.emit('data', `${JSON.stringify(goalNotification)}\n`)
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 0))
    expect(kernel.getPackage().packageRevision).toBe(stableRevision)
    expect(context.floatSends).toHaveLength(stableFloatCount)

    const beforeOpen = kernel.getPackage()
    await expect(kernel.dispatchCommand({
      revision: 'companion-task-command-v1',
      operationId: 'goal-open-unread-0001',
      command: 'open',
      selector: { key: task.key },
      source: 'test',
      expectedRevision: { snapshot: beforeOpen.packageRevision, topology: beforeOpen.topologyRevision },
      payload: {}
    })).resolves.toMatchObject({
      outcome: 'dispatched',
      confirmsRead: false,
      handoff: { stage: 'dispatched', nativeVisible: false }
    })
    expect(kernel.getPackage()).toMatchObject({
      tasks: expect.arrayContaining([expect.objectContaining({
        key: task.key,
        phase: 'completed',
        unread: true,
        dynamicGroup: 'unread'
      })]),
      views: { counts: { active: 0, unread: 1 } }
    })
    await context.bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })
    expect(kernel.getPackage().tasks.find((entry: Record<string, any>) => entry.key === task.key))
      .toMatchObject({ phase: 'completed', unread: true })

    child.stdout.emit('data', `${JSON.stringify({
      method: 'thread/goal/updated',
      params: {
        threadId,
        goal: { status: 'active', updatedAt: 2_000_000_050, objective: 'stale private objective' }
      }
    })}\n`)
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 0))
    expect(kernel.getPackage().tasks.find((entry: Record<string, any>) => entry.key === task.key))
      .toMatchObject({ phase: 'completed', unread: true })

    const publicPayloads = JSON.stringify({
      activity: await context.bridge.readActivitySnapshot(),
      taskPackage: kernel.getPackage(),
      float: context.floatSends
    })
    expect(publicPayloads).not.toContain('goalStatus')
    expect(publicPayloads).not.toContain('private objective')
    expect(publicPayloads).not.toContain('timeUsedSeconds')
    expect(publicPayloads).not.toContain('tokensUsed')
    expect(context.native.privateBranchEvidence(threadId)?.branches?.[0]).toMatchObject({
      goalStatus: 'complete',
      goalFreshness: 'fresh',
      goalUpdatedAt: 2_000_000_300_000
    })
    stopPackage()
    context.triggerPluginOut(true)
  })

  it('maps every non-active Goal state to the existing stopped / pending-continuation group', async () => {
    for (const goalStatus of ['paused', 'blocked', 'usageLimited', 'budgetLimited'] as const) {
      const child = new FakeCodexProcess()
      const threadId = FIXED_THREAD_IDS[3]
      child.goalStates.set(threadId, { status: goalStatus, updatedAt: 2_000_000_050 })
      const context = loadCodexBridge(child)
      const kernel = context.platform.companionKernel
      kernel.attach({ enabled: true, providers: { codex: true, claude: false }, dynamicTaskWindowHours: 36 })
      await waitForColdInventory(() => expect(kernel.getPackage().tasks
        .find((task: Record<string, any>) => task.displayName === '跨端未知')).toMatchObject({
        phase: 'stopped',
        dynamicGroup: 'stopped'
      }))
      const task = kernel.getPackage().tasks.find((value: Record<string, any>) => value.displayName === '跨端未知')
      expect(kernel.getPackage().views.groups.stopped).toContain(task.key)
      expect(context.native.privateBranchEvidence(threadId)?.branches?.[0]).toMatchObject({
        goalStatus,
        goalFreshness: 'fresh'
      })
      expect(JSON.stringify(await context.bridge.readActivitySnapshot())).not.toContain('goalStatus')
      context.triggerPluginOut(true)
    }
  })

  it('returns to the existing completed-Turn projection when a Goal is cleared', async () => {
    const child = new FakeCodexProcess()
    const threadId = FIXED_THREAD_IDS[3]
    child.goalStates.set(threadId, { status: 'active', updatedAt: 2_000_000_050 })
    const context = loadCodexBridge(child)
    const kernel = context.platform.companionKernel
    kernel.attach({ enabled: true, providers: { codex: true, claude: false }, dynamicTaskWindowHours: 36 })
    await waitForColdInventory(() => expect(kernel.getPackage().tasks
      .find((task: Record<string, any>) => task.displayName === '跨端未知')).toMatchObject({ phase: 'running' }))
    const task = kernel.getPackage().tasks.find((value: Record<string, any>) => value.displayName === '跨端未知')

    child.goalStates.delete(threadId)
    child.stdout.emit('data', `${JSON.stringify({
      method: 'thread/goal/cleared',
      params: { threadId }
    })}\n`)
    await vi.waitFor(() => expect(context.native.privateBranchEvidence(threadId)?.branches?.[0]).toMatchObject({
      goalStatus: 'none',
      goalFreshness: 'fresh'
    }))
    await vi.waitFor(() => expect(kernel.getPackage().tasks
      .find((entry: Record<string, any>) => entry.key === task.key)).toMatchObject({ phase: 'completed' }))
    expect(JSON.stringify(await context.bridge.readActivitySnapshot())).not.toContain('goalStatus')
    context.triggerPluginOut(true)
  })

  it('preserves the last nonterminal phase as verifying when Goal reads fail transiently', async () => {
    const child = new FakeCodexProcess()
    const threadId = FIXED_THREAD_IDS[1]
    child.inProgressTurnIds.add(threadId)
    child.transientGoalFailures = 20
    const context = loadCodexBridge(child)
    const kernel = context.platform.companionKernel
    kernel.attach({ enabled: true, providers: { codex: true, claude: false }, dynamicTaskWindowHours: 36 })
    await waitForColdInventory(() => expect(context.native.privateBranchEvidence(threadId)?.branches?.[0]).toMatchObject({
      goalStatus: 'unknown',
      goalFreshness: 'verifying'
    }))
    child.stdout.emit('data', `${JSON.stringify({
      method: 'turn/started',
      params: { threadId, turn: { status: 'inProgress', startedAt: 2_000_000_010 } }
    })}\n`)
    await vi.waitFor(() => expect(kernel.getPackage().tasks
      .find((task: Record<string, any>) => task.displayName === '运行中')).toMatchObject({ phase: 'running' }))
    const task = kernel.getPackage().tasks.find((value: Record<string, any>) => value.displayName === '运行中')
    const phases: string[] = []
    const stopPackage = kernel.onPackage((value: Record<string, any>) => {
      const candidate = value.tasks.find((entry: Record<string, any>) => entry.key === task.key)
      if (candidate) phases.push(candidate.phase)
    })

    child.inProgressTurnIds.delete(threadId)
    child.stdout.emit('data', `${JSON.stringify({
      method: 'turn/completed',
      params: {
        threadId,
        turn: { status: 'completed', startedAt: 2_000_000_010, completedAt: 2_000_000_020 }
      }
    })}\n`)

    await vi.waitFor(() => expect(context.native.privateBranchEvidence(threadId)?.branches?.[0]).toMatchObject({
      lastTurnStatus: 'completed',
      goalStatus: 'unknown',
      goalFreshness: 'verifying'
    }))
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 0))
    expect(kernel.getPackage().tasks.find((entry: Record<string, any>) => entry.key === task.key)).toMatchObject({
      phase: 'running',
      freshness: 'verifying',
      terminalAt: 0
    })
    expect(phases).not.toContain('completed')
    expect(child.writes.filter((frame) => frame.method === 'thread/goal/get'
      && frame.params?.threadId === threadId).length).toBeGreaterThanOrEqual(2)

    child.transientGoalFailures = 0
    child.goalStates.set(threadId, { status: 'active', updatedAt: 2_000_000_100 })
    child.stdout.emit('data', `${JSON.stringify({
      method: 'thread/goal/updated',
      params: { threadId, goal: { status: 'active', updatedAt: 2_000_000_100 } }
    })}\n`)
    await vi.waitFor(() => expect(kernel.getPackage().tasks
      .find((entry: Record<string, any>) => entry.key === task.key)).toMatchObject({
      phase: 'running',
      freshness: 'fresh'
    }))
    expect(phases).not.toContain('completed')
    stopPackage()
    context.triggerPluginOut(true)
  })

  it('never publishes completion while the terminal Goal recheck is timing out', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(2_000_000_000_000)
    try {
      const child = new FakeCodexProcess()
      child.holdNextGoalRead = true
      const context = loadCodexBridge(child, () => nativeRegistryText(), null, true)
      const snapshotPromise = context.bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })
      await vi.advanceTimersByTimeAsync(1_001)
      expect(child.heldGoalReads).toHaveLength(1)
      const threadId = String(child.heldGoalReads[0].params?.threadId || '')

      await vi.advanceTimersByTimeAsync(5_000)
      const snapshot = await snapshotPromise
      const taskIndex = FIXED_THREAD_IDS.indexOf(threadId)
      const sourceTask = snapshot.value.threads[taskIndex]
      const kernel = context.platform.companionKernel
      kernel.attach({ enabled: true, providers: { codex: true, claude: false }, dynamicTaskWindowHours: 36 })
      await vi.advanceTimersByTimeAsync(10)

      child.holdNextGoalRead = true
      child.stdout.emit('data', `${JSON.stringify({
        method: 'turn/started',
        params: { threadId, turn: { status: 'inProgress', startedAt: 2_000_000_010 } }
      })}\n`)
      await vi.advanceTimersByTimeAsync(0)
      expect(child.heldGoalReads).toHaveLength(2)
      expect(kernel.getPackage().tasks.find((entry: Record<string, any>) => entry.key === sourceTask.key))
        .toMatchObject({ phase: 'running' })
      // The terminal recheck is independent of the in-flight start query.
      child.holdNextGoalRead = true
      const phases: string[] = []
      const stopPackage = kernel.onPackage((value: Record<string, any>) => {
        const candidate = value.tasks.find((entry: Record<string, any>) => entry.key === sourceTask.key)
        if (candidate) phases.push(candidate.phase)
      })

      child.stdout.emit('data', `${JSON.stringify({
        method: 'turn/completed',
        params: {
          threadId,
          turn: { status: 'completed', startedAt: 2_000_000_010, completedAt: 2_000_000_020 }
        }
      })}\n`)
      await vi.advanceTimersByTimeAsync(4_999)
      expect(child.heldGoalReads).toHaveLength(3)
      expect(kernel.getPackage().tasks.find((entry: Record<string, any>) => entry.key === sourceTask.key)).toMatchObject({
        phase: 'running',
        freshness: 'verifying',
        terminalAt: 0
      })
      expect(phases).not.toContain('completed')

      await vi.advanceTimersByTimeAsync(1)
      expect(kernel.getPackage().tasks.find((entry: Record<string, any>) => entry.key === sourceTask.key)).toMatchObject({
        phase: 'running',
        freshness: 'verifying',
        terminalAt: 0
      })
      expect(phases).not.toContain('completed')
      stopPackage()
      context.triggerPluginOut(true)
    } finally {
      vi.useRealTimers()
    }
  })

  it('rejects a late Goal query and lets a strictly newer Turn open a fresh execution epoch', async () => {
    const child = new FakeCodexProcess()
    const threadId = FIXED_THREAD_IDS[3]
    // Goal and Turn timestamps are intentionally equal at provider precision;
    // the later App Server stream sequence must still open a new epoch.
    child.goalStates.set(threadId, { status: 'complete', updatedAt: 2_000_000_100 })
    const context = loadCodexBridge(child)
    const kernel = context.platform.companionKernel
    kernel.attach({ enabled: true, providers: { codex: true, claude: false }, dynamicTaskWindowHours: 36 })
    await waitForColdInventory(() => expect(kernel.getPackage().tasks
      .find((task: Record<string, any>) => task.displayName === '跨端未知')).toMatchObject({ phase: 'completed' }))
    const task = kernel.getPackage().tasks.find((value: Record<string, any>) => value.displayName === '跨端未知')

    child.holdNextGoalRead = true
    child.stdout.emit('data', `${JSON.stringify({
      method: 'turn/started',
      params: { threadId, turn: { status: 'inProgress', startedAt: 2_000_000_100 } }
    })}\n`)
    await vi.waitFor(() => expect(child.heldGoalReads).toHaveLength(1))
    await vi.waitFor(() => expect(kernel.getPackage().tasks
      .find((entry: Record<string, any>) => entry.key === task.key)).toMatchObject({ phase: 'running' }))

    child.stdout.emit('data', `${JSON.stringify({
      method: 'thread/goal/updated',
      params: { threadId, goal: { status: 'active', updatedAt: 2_000_000_200 } }
    })}\n`)
    await vi.waitFor(() => expect(context.native.privateBranchEvidence(threadId)?.branches?.[0]).toMatchObject({
      goalStatus: 'active',
      goalFreshness: 'fresh',
      goalUpdatedAt: 2_000_000_200_000
    }))

    // The held RPC still returns the old completed Goal. Its request baseline
    // must lose to the newer notification sequence and updatedAt.
    child.releaseHeldGoalReads()
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 0))
    expect(context.native.privateBranchEvidence(threadId)?.branches?.[0]).toMatchObject({
      goalStatus: 'active',
      goalFreshness: 'fresh',
      goalUpdatedAt: 2_000_000_200_000
    })
    expect(kernel.getPackage().tasks.find((entry: Record<string, any>) => entry.key === task.key))
      .toMatchObject({ phase: 'running', terminalAt: 0 })
    context.triggerPluginOut(true)
  })

  it('requires a new Goal read after the Turn ends while a pre-terminal read is verifying', async () => {
    const child = new FakeCodexProcess()
    const threadId = FIXED_THREAD_IDS[1]
    child.inProgressTurnIds.add(threadId)
    child.transientGoalFailures = 20
    const context = loadCodexBridge(child)
    try {
      context.platform.companionKernel.attach({ enabled: true, providers: { codex: true, claude: false } })
      const goal = () => context.native.privateBranchEvidence(threadId)?.branches?.[0]
      await waitForColdInventory(() => expect(goal()).toMatchObject({ goalFreshness: 'verifying' }))
      child.transientGoalFailures = 0
      child.holdNextGoalRead = true
      const turn = { id: 'goal-read-boundary', startedAt: 2_000_000_010 }
      const notify = (method: string, payload: Record<string, unknown>) => child.stdout.emit('data', `${JSON.stringify({
        method, params: { threadId, turn: { ...turn, ...payload } }
      })}\n`)
      notify('turn/started', { status: 'inProgress' })
      await vi.waitFor(() => expect(child.heldGoalReads).toHaveLength(1))
      const [beforeTerminal] = child.heldGoalReads
      const goalReads = () => child.writes.filter(frame => frame.method === 'thread/goal/get' && frame.params?.threadId === threadId)
      const readsBeforeTerminal = goalReads().length

      child.inProgressTurnIds.delete(threadId)
      child.goalStates.set(threadId, { status: 'complete', updatedAt: 2_000_000_030 })
      notify('turn/completed', { status: 'completed', completedAt: 2_000_000_020 })
      notify('turn/completed', { status: 'completed', completedAt: 2_000_000_020 })
      await vi.waitFor(() => expect(goal()).toMatchObject({ goalStatus: 'complete', goalFreshness: 'fresh' }))
      expect(goalReads()).toHaveLength(readsBeforeTerminal + 1)

      child.stdout.emit('data', `${JSON.stringify({ id: beforeTerminal.id, result: { goal: {
        threadId, status: 'active', objective: 'older read', updatedAt: 2_000_000_100, createdAt: 1_800_000_000
      } } })}\n`)
      await new Promise<void>(resolve => setImmediate(resolve))
      expect(goal()).toMatchObject({ goalStatus: 'complete', goalFreshness: 'fresh' })
    } finally {
      context.triggerPluginOut(true)
    }
  })

  it('falls back to the existing Turn lifecycle only when Goal RPC is explicitly unsupported', async () => {
    const child = new FakeCodexProcess()
    const threadId = FIXED_THREAD_IDS[3]
    child.unsupportedGoalGet = true
    const context = loadCodexBridge(child)
    const kernel = context.platform.companionKernel
    kernel.attach({ enabled: true, providers: { codex: true, claude: false }, dynamicTaskWindowHours: 36 })
    await waitForColdInventory(() => expect(kernel.getPackage().tasks
      .find((task: Record<string, any>) => task.displayName === '跨端未知')).toMatchObject({ phase: 'completed' }))
    const task = kernel.getPackage().tasks.find((value: Record<string, any>) => value.displayName === '跨端未知')
    expect(context.native.privateBranchEvidence(threadId)?.branches?.[0]).toMatchObject({
      goalStatus: 'none',
      goalFreshness: 'fresh'
    })

    child.stdout.emit('data', `${JSON.stringify({
      method: 'turn/started',
      params: { threadId, turn: { status: 'inProgress', startedAt: 2_000_000_100 } }
    })}\n`)
    await vi.waitFor(() => expect(kernel.getPackage().tasks
      .find((entry: Record<string, any>) => entry.key === task.key)).toMatchObject({ phase: 'running' }))
    child.stdout.emit('data', `${JSON.stringify({
      method: 'turn/completed',
      params: {
        threadId,
        turn: { status: 'completed', startedAt: 2_000_000_100, completedAt: 2_000_000_120 }
      }
    })}\n`)
    await vi.waitFor(() => expect(kernel.getPackage().tasks
      .find((entry: Record<string, any>) => entry.key === task.key)).toMatchObject({ phase: 'completed' }))
    expect(child.writes.some((frame) => frame.method === 'thread/goal/get')).toBe(true)
    context.triggerPluginOut(true)
  })

  it('requires a matching persisted abort before enabling continue on an idle task', async () => {
    const child = new FakeCodexProcess()
    const threadId = FIXED_THREAD_IDS[3]
    child.statusOverrides.set(threadId, 'idle')
    child.interruptedTurnIds.add(threadId)
    child.rolloutTexts.set(threadId, abortedTurn(threadId))
    const context = loadCodexBridge(child)
    const snapshot = await context.bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })
    const interrupted = snapshot.value.threads.find((thread: Record<string, unknown>) => thread.lastTurnStatus === 'interrupted')
    expect(interrupted).toMatchObject({
      lastTurnStatus: 'interrupted',
      lastTurnEvidence: 'turn-completed'
    })
    expect(context.native.codexObservationForThread(interrupted).candidates)
      .toContainEqual(expect.objectContaining({ kind: 'turn-interrupted' }))
    const kernel = context.platform.companionKernel
    kernel.attach({ enabled: true, providers: { codex: true, claude: false } })
    await vi.waitFor(() => expect(kernel.getLatest().tasks
      .find((task: Record<string, any>) => task.key === interrupted.key))
      .toMatchObject({ phase: 'stopped', capabilities: { continueTask: true } }))
    context.triggerPluginOut(true)
  })

  it('reconciles a membership-only task event into the process Kernel without a Renderer', async () => {
    const child = new FakeCodexProcess()
    const context = loadCodexBridge(child)
    const snapshot = await context.bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })
    const task = snapshot.value.threads[0]
    const kernel = context.platform.companionKernel
    const receipt = kernel.attach({ enabled: true, providers: { codex: true, claude: false } })
    kernel.syncPackage({
      lease: receipt.lease,
draft: v7EvidenceDraft({
        producer: 'renderer',
        sourceTaskStateRevision: 'task-state-v12',
        draftRevision: 1,
        acceptedAt: Date.now(),
        enabled: true,
        providers: { codex: true, claude: false },
        complete: true,
        focusedKey: '',
        sourceGenerations: { codex: Number(snapshot.value.activityGeneration) || 1, claude: 0 },
        tasks: [{
          key: task.key,
          provider: 'codex',
          kind: 'codex-thread',
          phase: 'running',
          cycleTier: 'active',
          dynamicGroup: 'active',
          actionAlias: task.actionAlias,
          revisionAt: Math.max(1, Number(task.activityRevision) || Number(task.lastTurnStartedAt) || Number(task.updatedAt) || 1),
          statusEnteredAt: Math.max(1, Number(task.lastTurnStartedAt) || Number(task.updatedAt) || 1),
          displayOrder: 0,
          cycleOrder: 0,
          attentionOrder: 0,
          hidden: false,
          unread: false,
          planImplementation: false,
          localPin: false,
          dynamicEligible: true,
          capabilities: { open: true, archive: false }
        }]
      })
    })

    child.includeCreatedThreadInInventory = true
    child.stdout.emit('data', `${JSON.stringify({
      method: 'thread/started',
      params: { thread: { id: child.createdThreadId } }
    })}\n`)

    await waitForColdInventory(() => expect(kernel.getPackage().tasks.length).toBeGreaterThan(1))
    // The membership-only event first triggers cold preflight. The subsequent
    // provider evidence is newer and becomes the package's causal source.
    expect(kernel.getPackage()).toMatchObject({
      complete: true,
      sourceTaskStateRevision: 'task-state-v12:provider-evidence-v7',
      providers: { codex: true, claude: false }
    })
    context.triggerPluginOut(true)
  })

  it('activates the quick task view straight from a cold global entry without waiting for the Renderer', async () => {
    const context = loadCodexBridge(new FakeCodexProcess(), () => nativeRegistryText(), null, true, true, null, true)
    context.platform.float.sync({
      visible: true,
      snapshot: {
        version: 2,
        baseRevision: 1,
        style: 'water',
        expandedFields: ['tasks'],
        conversationInboxEnabled: true,
        quota: {},
        conversations: { ongoing: [], stopped: [], hidden: [], completedUnread: [], completed: [] }
      },
      position: { displayId: 'display-1', edge: 'right' }
    })
    await vi.waitFor(() => expect(context.floatSends.length).toBeGreaterThan(0))
    const forwarded: Array<{ code?: string } | null> = []
    const stop = context.platform.onEnterPayload((payload: { code?: string } | null) => forwarded.push(payload))

    context.triggerPluginEnter({ code: 'eypc-companion-quick' })

    await vi.waitFor(() => expect(context.floatSends.some(entry => entry.channel === 'eypc-float:activate')).toBe(true))
    const activations = context.floatSends.filter((entry) => entry.channel === 'eypc-float:activate')
    expect(activations).toHaveLength(1)
    expect(activations[0].payload).toMatchObject({ command: 'quick' })
    // 宿主自己拥有悬浮子窗口，所以冷启动一次到位，不把同一个意图再重放给 Renderer。
    expect(forwarded).toEqual([])
    expect(context.platform.getEnterPayload()).toBeNull()

    // 其它 code 不得被这条快速通道吞掉。
    context.triggerPluginEnter({ code: 'eypc-main' })
    expect(context.floatSends.filter((entry) => entry.channel === 'eypc-float:activate')).toHaveLength(1)
    expect(forwarded).toEqual([{ code: 'eypc-main' }])
    stop()
    context.triggerPluginOut(true)
  })

  it('removes a Codex task after an external Desktop archive without any archive broadcast', async () => {
    const child = new FakeCodexProcess()
    const context = loadCodexBridge(child)
    const snapshot = await context.bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })
    const archivedTask = snapshot.value.threads[3]
    const kernel = seedSingleCodexKernelTask(context, snapshot, archivedTask)
    context.triggerPluginEnter(null)
    await vi.waitFor(() => expect(context.codexMembershipWatcherCount('archived_sessions')).toBe(1))
    await vi.waitFor(() => expect(context.native.companionHostReconciliationPending()).toBe(false))

    const deltas: Array<Record<string, any>> = []
    const stop = context.bridge.onActivityChanged((delta) => deltas.push(delta))
    const unarchivedReadsBefore = child.unarchivedListReadCount
    const archivedReadsBefore = child.archivedListReadCount
    child.archivedIds.add(FIXED_THREAD_IDS[3])

    context.triggerCodexMembershipChange('archived_sessions')

    await vi.waitFor(() => expect(deltas.some((delta) => Array.isArray(delta.archivedKeys)
      && delta.archivedKeys.includes(archivedTask.key))).toBe(true))
    await vi.waitFor(() => expect(kernel.getLatest().tasks.some((task: Record<string, any>) => task.key === archivedTask.key)).toBe(false))
    expect(child.unarchivedListReadCount).toBeGreaterThan(unarchivedReadsBefore)
    expect(child.archivedListReadCount).toBeGreaterThan(archivedReadsBefore)
    expect(deltas.find((delta) => delta.archivedKeys?.includes(archivedTask.key))).toMatchObject({
      inventoryChanged: true,
      inventoryRefreshPriority: 'urgent',
      archivedKeys: [archivedTask.key]
    })
    expect(JSON.stringify(deltas)).not.toContain(FIXED_THREAD_IDS[3])
    stop()
    context.triggerPluginOut(true)
  })

  it('recovers a dropped Codex archive watcher event within the one-second StatWatcher lane and rebuilds the watcher', async () => {
    const child = new FakeCodexProcess()
    const context = loadCodexBridge(child)
    const snapshot = await context.bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })
    const archivedTask = snapshot.value.threads[3]
    const kernel = seedSingleCodexKernelTask(context, snapshot, archivedTask)
    context.triggerPluginEnter(null)
    await vi.waitFor(() => expect(context.native.companionHostReconciliationPending()).toBe(false))
    expect(context.codexMembershipRecoveryInterval('archived_sessions')).toBe(1_000)

    child.archivedIds.add(FIXED_THREAD_IDS[3])
    const startedAt = Date.now()
    context.triggerCodexMembershipRecoveryCheck('archived_sessions')

    await vi.waitFor(() => expect(kernel.getLatest().tasks.some((task: Record<string, any>) => task.key === archivedTask.key)).toBe(false))
    expect(Date.now() - startedAt).toBeLessThanOrEqual(1_250)

    const readsBeforeRebuild = context.indexReads()
    context.triggerCodexMembershipWatchError('archived_sessions')
    await vi.waitFor(() => expect(context.codexMembershipWatcherCount('archived_sessions')).toBe(1))
    await vi.waitFor(() => expect(context.indexReads()).toBeGreaterThan(readsBeforeRebuild))
    context.triggerPluginOut(true)
  })

  it('never recovers a dirty thread through thread/read after archived inventory already contains it', async () => {
    const child = new FakeCodexProcess()
    const context = loadCodexBridge(child)
    context.platform.companionKernel.attach({ enabled: true, providers: { codex: true, claude: false } })
    context.triggerPluginEnter(null)
    const baseline = await context.bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })
    const archivedKey = baseline.value.threads[3].key
    context.native.markCodexThreadTurnStatusDirty(FIXED_THREAD_IDS[3])
    child.archivedIds.add(FIXED_THREAD_IDS[3])
    const exactReadsBefore = child.writes.filter((frame) => frame.method === 'thread/read'
      && frame.params?.threadId === FIXED_THREAD_IDS[3]).length

    const before = child.archivedListReadCount
    context.triggerCodexMembershipChange()
    await waitForColdInventory(() => expect(child.archivedListReadCount).toBeGreaterThan(before))
    const refreshed = await context.bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })

    expect(refreshed).toMatchObject({ ok: true })
    expect(refreshed.value.threads.some((thread: Record<string, any>) => thread.key === archivedKey)).toBe(false)
    expect(child.writes.filter((frame) => frame.method === 'thread/read'
      && frame.params?.threadId === FIXED_THREAD_IDS[3])).toHaveLength(exactReadsBefore)
    expect(child.archivedListReadCount).toBeGreaterThan(0)
    context.triggerPluginOut(true)
  })

  it('allows a later external archive after local verify-1 proved the task was still unarchived', async () => {
    const child = new FakeCodexProcess()
    // Exercise the post-write check on the independent path. The running
    // desktop guard has a separate test proving that no write is issued.
    const context = loadCodexBridge(child, undefined, null, false, true, null, false, undefined, null, {
      desktopRunning: () => false
    })
    const baseline = await context.bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })
    const completed = baseline.value.threads[3]
    seedSingleCodexKernelTask(context, baseline, completed)
    context.triggerPluginEnter(null)
    await vi.waitFor(() => expect(context.codexMembershipWatcherCount('archived_sessions')).toBe(1))
    await vi.waitFor(() => expect(context.native.companionHostReconciliationPending()).toBe(false))
    child.archiveThreadId = FIXED_THREAD_IDS[3]
    child.archiveThreadStatus = 'notLoaded'
    child.archiveThreadRecency = completed.updatedAt
    child.archiveNoopIds.add(FIXED_THREAD_IDS[3])

    await expect(context.bridge.archiveThread(completed.actionAlias, {
      expectedUpdatedAt: completed.updatedAt,
      expectedRevisionAt: completed.lastTurnCompletedAt,
      expectedCompletionAt: completed.lastTurnCompletedAt,
      expectedLastTurnStartedAt: completed.lastTurnStartedAt,
      expectedSourceFingerprint: baseline.value.sourceFingerprint,
      evidence: 'completed',
      operationId: 'archive-verify-one-0005',
      source: 'archive-button'
    })).resolves.toMatchObject({
      outcome: 'indeterminate',
      errorCode: 'archive-verify-1-failed'
    })
    expect((await context.bridge.readActivitySnapshot()).value.entries.some((entry: Record<string, any>) => entry.key === completed.key)).toBe(true)

    const deltas: Array<Record<string, any>> = []
    const stop = context.bridge.onActivityChanged((delta) => deltas.push(delta))
    child.archiveNoopIds.delete(FIXED_THREAD_IDS[3])
    child.archivedIds.add(FIXED_THREAD_IDS[3])
    context.triggerCodexMembershipChange('archived_sessions')

    await vi.waitFor(() => expect(deltas.some((delta) => delta.archivedKeys?.includes(completed.key))).toBe(true))
    expect((await context.bridge.readActivitySnapshot()).value.entries.some((entry: Record<string, any>) => entry.key === completed.key)).toBe(false)
    stop()
    context.triggerPluginOut(true)
  })

  it('rebuilds one private task alias after lifecycle reset and shares one tasks-only preflight across concurrent opens', async () => {
    const child = new FakeCodexProcess()
    const context = loadCodexBridge(child)
    const snapshot = await context.bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })
    const staleTask = snapshot.value.threads[0]
    const inventoryReadsBefore = child.writes.filter((frame) => frame.method === 'thread/list' && frame.params?.archived === false).length

    context.native.resetCodexThreadSessionState()
    const target = {
      key: staleTask.key,
      provider: 'codex',
      actionAlias: staleTask.actionAlias,
      revisionAt: staleTask.updatedAt,
      phase: 'waiting-input'
    }
    const results = await Promise.all([
      context.native.openCompanionCodexTarget(target),
      context.native.openCompanionCodexTarget(target)
    ])

    expect(results).toEqual([
      expect.objectContaining({
        outcome: 'dispatched',
        confirmsRead: false,
        handoff: expect.objectContaining({ stage: 'dispatched' })
      }),
      expect.objectContaining({
        outcome: 'dispatched',
        confirmsRead: false,
        handoff: expect.objectContaining({ stage: 'dispatched' })
      })
    ])
    expect(child.writes.filter((frame) => frame.method === 'thread/list' && frame.params?.archived === false))
      .toHaveLength(inventoryReadsBefore + 1)
    expect(context.openExternal).toHaveBeenCalledTimes(2)
    await expect(context.native.openCompanionCodexTarget(target)).resolves.toMatchObject({
      outcome: 'dispatched',
      confirmsRead: false,
      handoff: { stage: 'dispatched' }
    })
    expect(child.writes.filter((frame) => frame.method === 'thread/list' && frame.params?.archived === false))
      .toHaveLength(inventoryReadsBefore + 1)
    expect(context.openExternal).toHaveBeenCalledTimes(3)
    expect(context.platform.companionKernel.getLatest().tasks.every((task: Record<string, unknown>) => !('actionAlias' in task))).toBe(true)
    context.triggerPluginOut(true)
  })

  it('renews an expired alias from the exact private inventory mapping without a full scan', async () => {
    const child = new FakeCodexProcess()
    const context = loadCodexBridge(child)
    const snapshot = await context.bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })
    const staleTask = snapshot.value.threads[0]
    const inventoryReadsBefore = child.writes.filter((frame) => frame.method === 'thread/list' && frame.params?.archived === false).length
    context.native.expireCompanionCodexAlias(staleTask.key)

    await expect(context.native.openCompanionCodexTarget({
      key: staleTask.key,
      provider: 'codex',
      actionAlias: staleTask.actionAlias,
      revisionAt: staleTask.updatedAt,
      phase: 'waiting-input'
    })).resolves.toMatchObject({ outcome: 'dispatched', confirmsRead: false, handoff: { stage: 'dispatched' } })

    expect(child.writes.filter((frame) => frame.method === 'thread/list' && frame.params?.archived === false))
      .toHaveLength(inventoryReadsBefore)
    expect(context.openExternal).toHaveBeenCalledTimes(1)
    context.triggerPluginOut(true)
  })

  it('uses the stable cached Codex target after alias expiry and ends missing quick opens without reading inventory', async () => {
    const child = new FakeCodexProcess()
    const context = loadCodexBridge(child)
    const snapshot = await context.bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })
    const cachedTask = snapshot.value.threads[0]
    const inventoryReads = () => child.writes.filter((frame) => frame.method === 'thread/list').length
    const before = inventoryReads()
    context.native.expireCompanionCodexAlias(cachedTask.key)

    await expect(context.native.openCompanionCodexTarget({ key: cachedTask.key }, { cacheOnly: true }))
      .resolves.toMatchObject({ outcome: 'dispatched', confirmsRead: false })
    await expect(context.native.openCompanionCodexTarget({ key: 'f'.repeat(32) }, { cacheOnly: true }))
      .resolves.toMatchObject({ outcome: 'unavailable', errorCode: 'stale-target' })
    expect(inventoryReads()).toBe(before)
    expect(context.openExternal).toHaveBeenCalledTimes(1)
    context.triggerPluginOut(true)
  })

  it('fails closed when a stale exact key disappears during recovery and never opens another task', async () => {
    const child = new FakeCodexProcess()
    const context = loadCodexBridge(child)
    const snapshot = await context.bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })
    const staleTask = snapshot.value.threads[0]
    child.omittedIds.add(FIXED_THREAD_IDS[0])
    context.native.resetCodexThreadSessionState()

    await expect(context.native.openCompanionCodexTarget({
      key: staleTask.key,
      provider: 'codex',
      actionAlias: staleTask.actionAlias,
      revisionAt: staleTask.updatedAt,
      phase: 'waiting-input'
    })).resolves.toMatchObject({ outcome: 'failed', errorCode: 'target-missing' })

    expect(context.openExternal).not.toHaveBeenCalled()
    expect(context.platform.companionKernel.getLatest().tasks.some((task: Record<string, unknown>) => task.key === staleTask.key)).toBe(false)
    context.triggerPluginOut(true)
  })

  it('keeps same-generation phase and unread lanes independent and still reconciles membership', async () => {
    const child = new FakeCodexProcess()
    const context = loadCodexBridge(child)
    const snapshot = await context.bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })
    const task = snapshot.value.threads[0]
    const generation = Number(snapshot.value.activityGeneration) || 1
    const kernel = context.platform.companionKernel
    kernel.attach({ enabled: true, providers: { codex: true, claude: false } })
    seedBridgeSnapshot(kernel,
      v7EvidenceDraft({
        producer: 'host-preflight',
        sourceTaskStateRevision: 'task-state-v12',
        draftRevision: 1,
        acceptedAt: Date.now(),
        enabled: true,
        providers: { codex: true, claude: false },
        complete: true,
        focusedKey: '',
        sourceGenerations: { codex: generation, claude: 0 },
        sourceLaneGenerations: {
          codex: { membership: generation, activity: generation, unread: Math.max(0, generation - 1) },
          claude: { membership: 0, activity: 0, unread: 0 }
        },
        tasks: [{
          key: task.key,
          provider: 'codex',
          kind: 'codex-thread',
          phase: 'running',
          cycleTier: 'active',
          dynamicGroup: 'active',
          actionAlias: task.actionAlias,
          revisionAt: 1,
          statusEnteredAt: 1,
          displayOrder: 0,
          cycleOrder: 0,
          attentionOrder: 0,
          hidden: false,
          unread: false,
          planImplementation: false,
          localPin: false,
          dynamicEligible: true,
          capabilities: { open: true, archive: false }
        }]
      })
    )

    expect(context.native.applyCodexActivityToCompanionKernel({
      generation: generation + 1,
      receivedAt: 2_000_000_000_000,
      inventoryChanged: false,
      entries: [{ key: task.key, status: 'active', lastTurnStatus: 'inProgress' }]
    })).toBe(true)
    expect(kernel.getPackage().sourceLaneGenerations.codex).toMatchObject({
      activity: generation + 1,
      unread: Math.max(0, generation - 1)
    })

    expect(context.native.applyCodexActivityToCompanionKernel({
      generation: generation + 1,
      receivedAt: 2_000_000_000_001,
      inventoryChanged: false,
      entries: [{ key: task.key, readStateOnly: true, hasUnreadTurn: true, unreadAuthority: 'desktop-live' }]
    })).toBe(true)
    expect(kernel.getPackage()).toMatchObject({
      sourceLaneGenerations: { codex: { activity: generation + 1, unread: generation + 1 } },
      tasks: [expect.objectContaining({ key: task.key, unread: true })]
    })

    const initialIndex = context.indexReads()
    context.triggerPluginEnter(null)
    await vi.waitFor(() => expect(context.codexMembershipWatcherCount('sessions')).toBe(1))
    context.triggerCodexMembershipRecoveryCheck('sessions')
    await vi.waitFor(() => expect(context.indexReads()).toBeGreaterThan(initialIndex))
    child.rolloutTexts.set(child.createdThreadId, JSON.stringify({ type: 'session_meta', payload: { id: child.createdThreadId } }))
    child.threadSources.set(child.createdThreadId, 'user')
    child.includeCreatedThreadInInventory = true
    context.triggerCodexMembershipChange('sessions')
    expect(context.native.applyCodexActivityToCompanionKernel({
      generation: generation + 1,
      receivedAt: 2_000_000_000_002,
      inventoryChanged: true,
      entries: []
    })).toBe(true)
    const addedKey = crypto.createHash('sha256').update(child.createdThreadId).digest('hex').slice(0, 32)
    await waitForColdInventory(() => expect(kernel.getPackage().tasks.some((row: any) => row.key === addedKey)).toBe(true))
    await vi.waitFor(() => expect(context.native.companionHostReconciliationPending()).toBe(false))
    context.triggerPluginOut(true)
  })

  it('does not let a hydration-only active row overwrite corroborated terminal history', async () => {
    const child = new FakeCodexProcess()
    const context = loadCodexBridge(child)
    const snapshot = await context.bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })
    const sourceTask = snapshot.value.threads[0]
    const generation = Number(snapshot.value.activityGeneration) || 1
    const kernel = context.platform.companionKernel
    kernel.attach({ enabled: true, providers: { codex: true, claude: false } })
    seedBridgeSnapshot(kernel,
      v7EvidenceDraft({
        producer: 'host-preflight',
        sourceTaskStateRevision: 'task-state-v12',
        draftRevision: 1,
        acceptedAt: 1,
        enabled: true,
        providers: { codex: true, claude: false },
        complete: true,
        focusedKey: '',
        sourceGenerations: { codex: generation, claude: 0 },
        sourceLaneGenerations: {
          codex: { membership: generation, activity: generation, unread: generation },
          claude: { membership: 0, activity: 0, unread: 0 }
        },
        tasks: []
      })
    )

    expect(context.native.applyCodexActivityToCompanionKernel({
      generation: generation + 1,
      receivedAt: 2_000_000_000_000,
      inventoryChanged: false,
      entries: [{
        key: sourceTask.key,
        actionAlias: sourceTask.actionAlias,
        status: 'active',
        statusAuthority: 'app-server-live',
        activityEvidence: 'initial-snapshot',
        lastTurnStatus: 'inProgress'
      }]
    })).toBe(true)

    expect(kernel.getPackage()).toMatchObject({
      tasks: [expect.objectContaining({
        key: sourceTask.key,
        phase: 'completed',
        freshness: 'verifying',
        dynamicGroup: 'completed'
      })],
      views: {
        groups: { active: [] },
        counts: { active: 0 }
      }
    })
    context.triggerPluginOut(true)
  })

  it('restores a running owner turn after reload when a separate server reports it interrupted', async () => {
    const child = new FakeCodexProcess()
    const threadId = FIXED_THREAD_IDS[3]
    const key = crypto.createHash('sha256').update(threadId).digest('hex').slice(0, 32)
    const turnId = 'synthetic-reload-live-turn'
    const startedAt = 1_950_000_000_000
    child.statusOverrides.set(threadId, 'notLoaded')
    child.turnOverrides.set(threadId, { id: turnId, status: 'interrupted', startedAt: startedAt / 1000 })
    const socket = new FakeCodexDesktopSocket()
    socket.streamOwnerConnected = false
    const context = loadCodexBridge(child, () => nativeRegistryText(), socket)
    try {
      const kernel = context.platform.companionKernel
      const task = () => kernel.getLatest().tasks.find((row: Record<string, any>) => row.key === key)
      kernel.attach({ enabled: true, providers: { codex: true, claude: false } })
      await waitForColdInventory(() => expect(task()).toMatchObject({ phase: 'unknown', freshness: 'verifying' }))
      expect(task().capabilities.continueTask).not.toBe(true)
      socket.push({ type: 'broadcast', method: 'thread-stream-state-changed', sourceClientId: 'codex-desktop-owner', version: 11,
        params: { hostId: 'local', conversationId: threadId, change: { type: 'snapshot', revision: 9, conversationState: {
          threadRuntimeStatus: { type: 'active', activeFlags: [] }, requests: [], turns: [], hasUnreadTurn: false,
          turnHistory: { kind: 'canonical', history: {
            islands: [{ entries: [{ value: 'current' }] }],
            entitiesByKey: { current: { turnId, status: 'inProgress', turnStartedAtMs: startedAt, items: [] } }
          } }
        } } } })
      await new Promise(resolve => setTimeout(resolve, 0))
      expect(task().phase).toBe('unknown')
      socket.push({ type: 'broadcast', method: 'thread-stream-state-changed', sourceClientId: 'codex-desktop-owner', version: 11,
        params: { hostId: 'local', conversationId: threadId, change: { type: 'snapshot', revision: 10, conversationState: {
          threadRuntimeStatus: { type: 'active', activeFlags: [] }, requests: [], turns: [], hasUnreadTurn: false,
          turnHistory: { kind: 'canonical', history: {
            islands: [{ newerBoundary: { status: 'exhausted' }, entries: [{ value: 'current' }] }],
            entitiesByKey: { current: { turnId, status: 'inProgress', turnStartedAtMs: startedAt, items: [] } }
          } }
        } } } })
      await vi.waitFor(() => expect(task()).toMatchObject({ phase: 'running' }))
    } finally { context.bridge.close() }
  })

  it('promotes a cold refollow active snapshot from the same fresh inProgress Turn without repeat publications', async () => {
    const child = new FakeCodexProcess()
    const threadId = FIXED_THREAD_IDS[3]
    const key = crypto.createHash('sha256').update(threadId).digest('hex').slice(0, 32)
    child.statusOverrides.set(FIXED_THREAD_IDS[1], 'idle')
    child.inProgressTurnIds.add(threadId)
    const desktopSocket = new FakeCodexDesktopSocket()
    desktopSocket.activeSnapshotThreadIds.add(threadId)
    const context = loadCodexBridge(child, () => nativeRegistryText(), desktopSocket)
    const kernel = context.platform.companionKernel
    const publications: Array<Record<string, any>> = []
    const stopPackage = kernel.onPackage((value: Record<string, any>) => {
      if (value.complete && value.tasks.length) publications.push(value)
    })
    try {
      kernel.attach({ enabled: true, providers: { codex: true, claude: false } })
      await waitForColdInventory(() => expect(publications[0]).toBeDefined())
      expect(publications[0].tasks.find((task: Record<string, unknown>) => task.key === key)).toMatchObject({
        phase: 'running',
        idleConfirmed: false,
        dynamicGroup: 'active',
        capabilities: { open: true, archive: false }
      })
      expect((await context.bridge.readActivitySnapshot()).value.entries
        .find((entry: Record<string, unknown>) => entry.key === key)).toMatchObject({
        status: 'active',
        statusAuthority: 'desktop-live',
        activityEvidence: 'initial-snapshot',
        lastTurnStatus: 'inProgress',
        activeEvidenceSequence: expect.any(Number)
      })
      await vi.waitFor(() => expect(context.native.companionHostReconciliationPending()).toBe(false))
      const turnReads = child.writes.filter((frame) => frame.method === 'thread/turns/list'
        && frame.params?.threadId === threadId && frame.params?.limit === 1)
      expect(turnReads).toHaveLength(1)
      const stablePackage = kernel.getPackage()
      const baselinePublicationCount = publications.length
      const listReads = child.unarchivedListReadCount
      const options = { includeQuota: false, includeConfig: false, includeThreads: true }
      const verified = await context.bridge.readSnapshot({ ...options, inventoryPolicy: 'reuse-verified' })
      expect(verified.ok).toBe(true)
      expect(verified.value.inventoryRevision).toEqual(expect.stringMatching(/^[a-f0-9]{64}:[a-f0-9]{32}:\d+:\d+:\d+$/))
      for (let index = 0; index < 20; index += 1) {
        const result = await context.bridge.readSnapshot({ ...options, inventoryPolicy: 'reuse-verified' })
        expect(result).toMatchObject({ ok: true, receivedAt: verified.receivedAt,
          value: { inventoryRevision: verified.value.inventoryRevision } })
      }
      expect(child.unarchivedListReadCount).toBe(listReads)
      expect((await context.bridge.readSnapshot(options)).ok).toBe(true)
      expect(child.unarchivedListReadCount).toBe(listReads)
      expect(kernel.getPackage().tasks).toEqual(stablePackage.tasks)
      expect(kernel.getPackage().packageRevision).toBe(stablePackage.packageRevision)
      expect(publications).toHaveLength(baselinePublicationCount)
    } finally {
      stopPackage()
      context.triggerPluginOut(true)
    }
  })

  it('reconciles the current account inventory while the superseded list is still in flight', async () => {
    const child = new FakeCodexProcess()
    child.heldMethods.add('thread/list')
    const context = loadCodexBridge(child)
    const kernel = context.platform.companionKernel
    const listCalls = () => child.writes.filter(frame => frame.method === 'thread/list' && frame.params?.archived === false)
    try {
      kernel.attach({ enabled: true, providers: { codex: true, claude: false } })
      const mainRead = context.bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })
      await vi.waitFor(() => expect(listCalls()).toHaveLength(1))
      const [oldList] = listCalls()
      child.heldMethods.delete('thread/list')
      child.stdout.emit('data', `${JSON.stringify({ method: 'account/updated', params: {} })}\n`)
      await waitForColdInventory(() => expect(kernel.getPackage().tasks.length).toBe(FIXED_THREAD_IDS.length))
      child.stdout.emit('data', `${JSON.stringify({ id: oldList.id, result: { data: [] } })}\n`)
      const current = await mainRead
      expect(current).toMatchObject({ ok: true, value: { completeness: 'verified' } })
      expect(current.value.threads).toHaveLength(FIXED_THREAD_IDS.length)
      expect(listCalls().filter(frame => !frame.params?.useStateDbOnly)).toHaveLength(1)
      expect(listCalls().filter(frame => frame.params?.useStateDbOnly)).toHaveLength(4)
    } finally {
      context.triggerPluginOut(true)
    }
  })

  it('fetches a current Goal without joining a superseded inventory Goal read', async () => {
    const child = new FakeCodexProcess()
    child.holdNextGoalRead = true
    const context = loadCodexBridge(child)
    const kernel = context.platform.companionKernel
    const options = { includeQuota: false, includeConfig: false, includeThreads: true }
    try {
      kernel.attach({ enabled: true, providers: { codex: true, claude: false } })
      const firstRead = context.bridge.readSnapshot(options)
      await waitForColdInventory(() => expect(child.heldGoalReads).toHaveLength(1))
      const [held] = child.heldGoalReads
      const threadId = String(held.params?.threadId)
      const removed = FIXED_THREAD_IDS.find(candidate => candidate !== threadId)
      child.goalStates.set(threadId, { status: 'active', updatedAt: 2_000_000_200 })
      child.stdout.emit('data', `${JSON.stringify({ method: 'thread/deleted', params: { threadId: removed } })}\n`)

      const secondRead = context.bridge.readSnapshot(options)
      const goalRequests = () => child.writes.filter(frame => frame.method === 'thread/goal/get' && frame.params?.threadId === threadId)
      await waitForColdInventory(() => expect(goalRequests()).toHaveLength(2))
      expect(await secondRead).toMatchObject({ ok: true, value: { inventoryRevision: expect.any(String) } })
      expect(context.native.privateBranchEvidence(threadId)?.branches?.[0])
        .toMatchObject({ goalStatus: 'active', goalUpdatedAt: 2_000_000_200_000 })
      child.stdout.emit('data', `${JSON.stringify({ id: held.id, result: { goal: null } })}\n`)
      const current = await firstRead
      expect(current).toMatchObject({ ok: true, value: { inventoryRevision: expect.any(String) } })
      expect(context.native.privateBranchEvidence(threadId)?.branches?.[0])
        .toMatchObject({ goalStatus: 'active', goalUpdatedAt: 2_000_000_200_000 })
      expect(goalRequests()).toHaveLength(2)
    } finally {
      context.triggerPluginOut(true)
    }
  })

  it.each([false, true])('keeps the complete Codex roster when one latest Turn is unavailable (warm=%s)', async (warm) => {
    const child = new FakeCodexProcess()
    const threadId = FIXED_THREAD_IDS[3]
    const key = crypto.createHash('sha256').update(threadId).digest('hex').slice(0, 32)
    child.statusOverrides.set(threadId, 'idle')
    child.interruptedTurnIds.add(threadId)
    if (warm) child.rolloutTexts.set(threadId, abortedTurn(threadId))
    else child.unavailableLatestTurnIds.add(threadId)
    const context = loadCodexBridge(child)
    const kernel = context.platform.companionKernel
    const task = () => kernel.getPackage().tasks.find((row: Record<string, unknown>) => row.key === key)
    const readCount = () => child.writes.filter(frame => frame.method === 'thread/turns/list'
      && frame.params?.threadId === threadId && frame.params?.limit === 1).length
    let firstDegraded = 0
    const stop = kernel.onPackage((pkg: any) => {
      if (!firstDegraded && pkg.complete && pkg.providerHealth?.codex?.status === 'degraded') firstDegraded = readCount()
    })
    try {
      kernel.attach({ enabled: true, providers: { codex: true, claude: false } })
      if (warm) {
        await waitForColdInventory(() => expect(task()).toMatchObject({ phase: 'stopped' }))
        await vi.waitFor(() => expect(context.native.companionHostReconciliationPending()).toBe(false))
        child.unavailableLatestTurnIds.add(threadId)
        child.stdout.emit('data', `${JSON.stringify({ method: 'thread/unarchived', params: { threadId } })}\n`)
      }
      await waitForColdInventory(() => expect(kernel.getPackage()).toMatchObject({
        complete: true,
        providerHealth: { codex: { status: 'degraded' } }
      }))
      expect(kernel.getPackage().tasks.length).toBe(FIXED_THREAD_IDS.length)
      expect(task()).toMatchObject(warm
        ? { phase: 'stopped' }
        : { phase: 'unknown', freshness: 'verifying', capabilities: { continueTask: false } })
      // Count at first publication. A background recovery can already
      // have started by the time a real-time waitFor polls the result.
      expect(firstDegraded).toBe(warm ? 3 : 2)
    } finally {
      stop()
      context.triggerPluginOut(true)
    }
  })

  it('consumes a hot previous/next entry in preload without forwarding a duplicate Renderer payload', async () => {
    const context = loadCodexBridge(new FakeCodexProcess())
    const snapshot = await context.bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })
    const task = snapshot.value.threads[0]
    const kernel = context.platform.companionKernel
    expect(kernel.publishEvidence(v7EvidenceDraft({
        producer: 'host-evidence',
        sourceTaskStateRevision: 'task-state-v12',
        draftRevision: 1,
        acceptedAt: Date.now(),
        enabled: true,
        providers: { codex: true, claude: false },
        complete: true,
        focusedKey: '',
        sourceGenerations: { codex: Number(snapshot.value.activityGeneration) || 1, claude: 0 },
        tasks: [{
          key: task.key,
          provider: 'codex',
          kind: 'codex-thread',
          phase: 'waiting-input',
          cycleTier: 'attention',
          dynamicGroup: 'input',
          actionAlias: task.actionAlias,
          revisionAt: Math.max(1, Number(task.activityRevision) || Number(task.lastTurnStartedAt) || Number(task.updatedAt) || 1),
          statusEnteredAt: Math.max(1, Number(task.waitingSince) || Number(task.updatedAt) || 1),
          displayOrder: 0,
          cycleOrder: 0,
          attentionOrder: 0,
          hidden: false,
          unread: false,
          planImplementation: false,
          localPin: false,
          dynamicEligible: true,
          capabilities: { open: true, archive: false }
        }]
    }))).toMatchObject({
      enabled: true,
      complete: true,
      views: { cycleKeys: [task.key] }
    })
    const forwarded: Array<{ code?: string } | null> = []
    const stop = context.platform.onEnterPayload((payload: { code?: string } | null) => forwarded.push(payload))

    const entryRefreshes = () => context.diagnosticEvents.filter((entry: any) => entry.scope === 'task-recovery'
      && entry.event === 'codex-inventory-membership' && entry.details?.reason === 'plugin-enter').length
    const refreshesBefore = entryRefreshes()
    context.triggerPluginEnter({ code: 'eypc-codex-task-next' })

    expect(context.platform.getEnterPayload()).toBeNull()
    expect(forwarded).toEqual([])
    await vi.waitFor(() => expect(kernel.diagnostics().navigation).toMatchObject({ maxConcurrent: 1, dispatched: { codex: 1, claude: 0 } }))
    for (let index = 0; index < 200; index++) await Promise.resolve()
    expect(entryRefreshes()).toBe(refreshesBefore)
    context.triggerPluginEnter({ code: 'eypc-codex-task-previous' })
    await vi.waitFor(() => expect(kernel.diagnostics().navigation.dispatched.codex).toBe(2))
    for (let index = 0; index < 200; index++) await Promise.resolve()
    expect(entryRefreshes()).toBe(refreshesBefore)
    context.triggerPluginEnter({ code: 'eypc-main' })
    expect(forwarded).toEqual([{ code: 'eypc-main' }])
    expect(entryRefreshes()).toBe(refreshesBefore)
    stop()
    context.triggerPluginOut(true)
  })

  it('classifies a failed thread inventory startup', async () => {
    const context = loadCodexBridge(new FakeCodexProcess(true))
    await expect(context.native.requestCodexRpc('thread/list', {})).rejects.toMatchObject({
      code: 'protocol-error', diagnosticPhase: 'startup', rpcCode: -32000
    })
    context.triggerPluginOut(true)
  })

  it('warms in the background without replaying a cold previous/next press', async () => {
    const context = loadCodexBridge(new FakeCodexProcess())
    const kernel = context.platform.companionKernel
    kernel.attach({ enabled: true, providers: { codex: true, claude: false } })
    expect(kernel.getLatest().complete).toBe(false)
    context.triggerPluginEnter({ code: 'eypc-codex-task-next' })
    // Preflight diagnostics precede the asynchronous kernel publication.
    await vi.waitFor(() => {
      expect(context.diagnosticEvents.some((entry: any) => entry.scope === 'task-recovery'
        && entry.event === 'cold-preflight-v7' && entry.outcome === 'accepted')).toBe(true)
      expect(kernel.getLatest().complete).toBe(true)
    }, { timeout: 2_500 })
    expect(kernel.diagnostics().navigation.dispatched.codex).toBe(0)
    context.triggerPluginOut(true)
  })

  it('recovers only an unresolved persisted request_user_input call from a bounded rollout tail', () => {
    const { bridge, native } = loadCodexBridge(new FakeCodexProcess())
    const call = (callId: string) => JSON.stringify({ type: 'response_item', payload: { type: 'function_call', name: 'request_user_input', call_id: callId } })
    const output = (callId: string) => JSON.stringify({ type: 'response_item', payload: { type: 'function_call_output', call_id: callId } })
    const userMessage = JSON.stringify({ type: 'event_msg', payload: { type: 'user_message' } })

    expect(native.codexRolloutHasPendingUserInputText(call('pending'))).toBe(true)
    expect(native.codexRolloutHasPendingUserInputText([call('resolved'), output('resolved')].join('\n'))).toBe(false)
    expect(native.codexRolloutHasPendingUserInputText([call('cancelled'), userMessage].join('\n'))).toBe(false)
    expect(native.codexRolloutHasPendingUserInputText([
      call('aborted'),
      JSON.stringify({ type: 'event_msg', payload: { type: 'turn_aborted' } })
    ].join('\n'))).toBe(false)
    expect(native.codexRolloutHasPendingUserInputText(JSON.stringify({ type: 'response_item', payload: { type: 'function_call', name: 'exec', call_id: 'other' } }))).toBe(false)
    bridge.close()
  })

  it('reduces rollout live append and exact terminal edges without treating cold history as current by itself', () => {
    const { bridge, native } = loadCodexBridge(new FakeCodexProcess())
    const started = JSON.stringify({
      timestamp: '2030-03-17T17:48:20.000Z',
      type: 'event_msg',
      payload: { type: 'task_started' }
    })
    const reasoning = JSON.stringify({
      timestamp: '2030-03-17T17:48:21.000Z',
      type: 'response_item',
      payload: { type: 'reasoning' }
    })
    const complete = JSON.stringify({
      timestamp: '2030-03-17T17:48:22.000Z',
      type: 'event_msg',
      payload: { type: 'task_complete' }
    })
    const aborted = JSON.stringify({
      timestamp: '2030-03-17T17:48:23.000Z',
      type: 'event_msg',
      payload: { type: 'turn_aborted' }
    })

    expect(native.codexRolloutRuntimeStateText([started, reasoning].join('\n'))).toMatchObject({
      known: true,
      phase: 'active',
      edge: 'live-append',
      startedAt: Date.parse('2030-03-17T17:48:20.000Z')
    })
    expect(native.codexRolloutRuntimeStateText([started, reasoning, complete].join('\n'))).toMatchObject({
      phase: 'completed',
      edge: 'task-complete'
    })
    expect(native.codexRolloutRuntimeStateText([started, reasoning, aborted].join('\n'))).toMatchObject({
      phase: 'interrupted',
      edge: 'turn-aborted'
    })
    bridge.close()
  })

  it('recovers an ownerless active task only when its exact rollout is live and externally held', async () => {
    const child = new FakeCodexProcess()
    child.interruptedTurnIds.add(FIXED_THREAD_IDS[3])
    child.externalOpenRolloutIds.add(FIXED_THREAD_IDS[3])
    child.rolloutTexts.set(FIXED_THREAD_IDS[3], [
      JSON.stringify({ timestamp: '2030-03-17T17:48:20.000Z', type: 'event_msg',
        payload: { type: 'task_started', turn_id: `turn-${FIXED_THREAD_IDS[3]}` } }),
      JSON.stringify({ timestamp: '2030-03-17T17:48:21.000Z', type: 'response_item', payload: { type: 'reasoning' } })
    ].join('\n'))
    const { bridge } = loadCodexBridge(child)
    const snapshot = await bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })
    const task = snapshot.value.threads.find((thread: Record<string, any>) => thread.name === '跨端未知')

    await vi.waitFor(async () => expect((await bridge.readActivitySnapshot()).value.entries
      .find((entry: Record<string, any>) => entry.key === task.key)).toMatchObject({
        status: 'active',
        activeFlags: [],
        statusAuthority: 'app-server-live',
        activityEvidence: 'activity-event',
        lastTurnStatus: 'inProgress'
      }))
    bridge.close()
  })

  it('does not promote a cold completed or aborted rollout even when it contains an unmatched task start', async () => {
    const child = new FakeCodexProcess()
    child.interruptedTurnIds.add(FIXED_THREAD_IDS[3])
    child.rolloutTexts.set(FIXED_THREAD_IDS[3], [
      JSON.stringify({ timestamp: '2030-03-17T17:48:20.000Z', type: 'event_msg', payload: { type: 'task_started' } }),
      JSON.stringify({ timestamp: '2030-03-17T17:48:21.000Z', type: 'response_item', payload: { type: 'reasoning' } }),
      JSON.stringify({ timestamp: '2030-03-17T17:48:22.000Z', type: 'event_msg', payload: { type: 'turn_aborted' } })
    ].join('\n'))
    const { bridge } = loadCodexBridge(child)
    const snapshot = await bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })
    const task = snapshot.value.threads.find((thread: Record<string, any>) => thread.name === '跨端未知')

    await new Promise((resolve) => setTimeout(resolve, 10))
    expect((await bridge.readActivitySnapshot()).value.entries.find((entry: Record<string, any>) => entry.key === task.key)).toMatchObject({
      status: 'notLoaded',
      lastTurnStatus: 'interrupted'
    })
    bridge.close()
  })

  it('keeps a completed task terminal when opening it leaves a transient external rollout handle', async () => {
    const child = new FakeCodexProcess()
    child.externalOpenRolloutIds.add(FIXED_THREAD_IDS[3])
    child.rolloutTexts.set(FIXED_THREAD_IDS[3], [
      JSON.stringify({ timestamp: '2030-03-17T17:48:20.000Z', type: 'event_msg', payload: { type: 'task_started' } }),
      JSON.stringify({ timestamp: '2030-03-17T17:48:21.000Z', type: 'response_item', payload: { type: 'reasoning' } }),
      JSON.stringify({ timestamp: '2030-03-17T17:48:22.000Z', type: 'event_msg', payload: { type: 'task_complete' } })
    ].join('\n'))
    const { bridge } = loadCodexBridge(child)
    const snapshot = await bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })
    const task = snapshot.value.threads.find((thread: Record<string, any>) => thread.name === '跨端未知')

    await new Promise((resolve) => setTimeout(resolve, 10))
    expect((await bridge.readActivitySnapshot()).value.entries.find((entry: Record<string, any>) => entry.key === task.key)).toMatchObject({
      status: 'notLoaded',
      lastTurnStatus: 'completed'
    })
    bridge.close()
  })

  it('opens and closes one rollout live epoch from append, task_complete and turn_aborted edges', async () => {
    const child = new FakeCodexProcess()
    child.interruptedTurnIds.add(FIXED_THREAD_IDS[3])
    const baseline = JSON.stringify({
      timestamp: '2030-03-17T17:48:19.000Z',
      type: 'event_msg',
      payload: { type: 'turn_aborted', turn_id: `turn-${FIXED_THREAD_IDS[3]}` }
    })
    child.rolloutTexts.set(FIXED_THREAD_IDS[3], baseline)
    const context = loadCodexBridge(child)
    const snapshot = await context.bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })
    const task = snapshot.value.threads.find((thread: Record<string, any>) => thread.name === '跨端未知')
    const started = JSON.stringify({
      timestamp: '2030-03-17T17:48:20.000Z',
      type: 'event_msg',
      payload: { type: 'task_started', turn_id: 'rollout-live-1' }
    })
    const reasoning = JSON.stringify({
      timestamp: '2030-03-17T17:48:21.000Z',
      type: 'response_item',
      payload: { type: 'reasoning' }
    })
    child.rolloutTexts.set(FIXED_THREAD_IDS[3], [baseline, started, reasoning].join('\n'))
    context.triggerRolloutChange(FIXED_THREAD_IDS[3])

    await vi.waitFor(async () => expect((await context.bridge.readActivitySnapshot()).value.entries
      .find((entry: Record<string, any>) => entry.key === task.key)).toMatchObject({
        status: 'active',
        lastTurnStatus: 'inProgress',
        statusAuthority: 'app-server-live'
      }))

    const complete = JSON.stringify({
      timestamp: '2030-03-17T17:48:22.000Z',
      type: 'event_msg',
      payload: { type: 'task_complete', turn_id: 'rollout-live-1' }
    })
    child.rolloutTexts.set(FIXED_THREAD_IDS[3], [baseline, started, reasoning, complete].join('\n'))
    context.triggerRolloutChange(FIXED_THREAD_IDS[3])
    await vi.waitFor(async () => expect((await context.bridge.readActivitySnapshot()).value.entries
      .find((entry: Record<string, any>) => entry.key === task.key)).toMatchObject({
        status: 'notLoaded',
        lastTurnStatus: 'completed'
      }))

    const restarted = JSON.stringify({
      timestamp: '2030-03-17T17:48:23.000Z',
      type: 'event_msg',
      payload: { type: 'task_started', turn_id: 'rollout-live-2' }
    })
    const aborted = JSON.stringify({
      timestamp: '2030-03-17T17:48:24.000Z',
      type: 'event_msg',
      payload: { type: 'turn_aborted', turn_id: 'rollout-live-2' }
    })
    child.rolloutTexts.set(FIXED_THREAD_IDS[3], [baseline, started, reasoning, complete, restarted, reasoning].join('\n'))
    context.triggerRolloutChange(FIXED_THREAD_IDS[3])
    await vi.waitFor(async () => expect((await context.bridge.readActivitySnapshot()).value.entries
      .find((entry: Record<string, any>) => entry.key === task.key)?.status).toBe('active'))
    child.rolloutTexts.set(FIXED_THREAD_IDS[3], [baseline, started, reasoning, complete, restarted, reasoning, aborted].join('\n'))
    context.triggerRolloutChange(FIXED_THREAD_IDS[3])
    await vi.waitFor(async () => expect((await context.bridge.readActivitySnapshot()).value.entries
      .find((entry: Record<string, any>) => entry.key === task.key)).toMatchObject({
        status: 'notLoaded',
        lastTurnStatus: 'interrupted'
      }))
    context.bridge.close()
  })

  it('does not let an inventory refresh consume a live rollout append before runtime reduction', async () => {
    const child = new FakeCodexProcess()
    child.interruptedTurnIds.add(FIXED_THREAD_IDS[3])
    const baseline = JSON.stringify({
      timestamp: '2030-03-17T17:48:19.000Z',
      type: 'event_msg',
      payload: { type: 'turn_aborted', turn_id: `turn-${FIXED_THREAD_IDS[3]}` }
    })
    child.rolloutTexts.set(FIXED_THREAD_IDS[3], baseline)
    const { bridge } = loadCodexBridge(child)
    const snapshot = await bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })
    const task = snapshot.value.threads.find((thread: Record<string, any>) => thread.name === '跨端未知')

    const activeRollout = [
      baseline,
      JSON.stringify({
        timestamp: '2030-03-17T17:48:20.000Z',
        type: 'event_msg',
        payload: { type: 'task_started', turn_id: 'rollout-live-1' }
      }),
      JSON.stringify({
        timestamp: '2030-03-17T17:48:21.000Z',
        type: 'response_item',
        payload: { type: 'reasoning' }
      })
    ]
    child.rolloutTexts.set(FIXED_THREAD_IDS[3], activeRollout.join('\n'))

    await bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })

    const recovered = (await bridge.readActivitySnapshot()).value.entries
      .find((entry: Record<string, any>) => entry.key === task.key)
    expect(recovered).toMatchObject({
      status: 'active',
      lastTurnStatus: 'inProgress',
      statusAuthority: 'app-server-live'
    })
    expect(recovered.idleConfirmed).not.toBe(true)

    child.rolloutTexts.set(FIXED_THREAD_IDS[3], [
      ...activeRollout,
      JSON.stringify({
        timestamp: '2030-03-17T17:48:22.000Z',
        type: 'event_msg',
        payload: { type: 'task_complete', turn_id: 'rollout-live-1' }
      })
    ].join('\n'))
    await bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })
    expect((await bridge.readActivitySnapshot()).value.entries
      .find((entry: Record<string, any>) => entry.key === task.key)).toMatchObject({
      status: 'notLoaded',
      lastTurnStatus: 'completed'
    })
    bridge.close()
  })

  it('does not emit semantic activity deltas for 1,000 unchanged rollout observations', async () => {
    const child = new FakeCodexProcess()
    child.interruptedTurnIds.add(FIXED_THREAD_IDS[3])
    child.externalOpenRolloutIds.add(FIXED_THREAD_IDS[3])
    child.rolloutTexts.set(FIXED_THREAD_IDS[3], [
      JSON.stringify({ timestamp: '2030-03-17T17:48:20.000Z', type: 'event_msg',
        payload: { type: 'task_started', turn_id: `turn-${FIXED_THREAD_IDS[3]}` } }),
      JSON.stringify({ timestamp: '2030-03-17T17:48:21.000Z', type: 'response_item', payload: { type: 'reasoning' } })
    ].join('\n'))
    const { bridge } = loadCodexBridge(child)
    await bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })
    await vi.waitFor(async () => expect((await bridge.readActivitySnapshot()).value.entries
      .some((entry: Record<string, any>) => entry.status === 'active' && entry.statusAuthority === 'app-server-live')).toBe(true))
    const deltas: Record<string, any>[] = []
    const stop = bridge.onActivityChanged((delta: Record<string, any>) => deltas.push(delta))

    await Promise.all(Array.from({ length: 1_000 }, () => bridge.readActivitySnapshot({ phaseOnly: true })))
    expect(deltas).toEqual([])
    stop()
    bridge.close()
  })

  it.each(['FileChange', 'patch_apply_begin', 'patch_apply_end'])('Plan equal-clock lifecycle consumes ordered %s once and rejects old Plan replay', (kind) => {
    const { createCodexRolloutEvidence } = nodeRequire('../../preload/codex/rollout-evidence.cjs')
    const evidence = createCodexRolloutEvidence({ record: (v: unknown) => v && typeof v === 'object' ? v : {}, timestampMs: (v: unknown) => Number(v) || 0 })
    const at = '2026-11-06T01:00:00.000Z'
    const row = (payload: Record<string, unknown>, timestamp = at) => JSON.stringify({ type: 'event_msg', timestamp, payload })
    const start = (mode: string, timestamp = at) => row({ type: 'task_started', collaboration_mode_kind: mode }, timestamp)
    const plan = row({ type: 'item_completed', item: { type: 'Plan', id: 'plan-a' } })
    const mutation = kind === 'FileChange' ? row({ type: 'item_completed', item: { type: kind } }) : row({ type: kind })
    const parse = (rows: string[]) => evidence.codexRolloutPendingPlanStateText(rows.join('\n'))
    const initial = [start('plan'), plan]
    const ready = parse(initial)
    const execution = [...initial, start('default'), mutation]
    const cleared = parse(execution)
    expect(cleared).toMatchObject({ planReady: false, planLifecycleState: 'cleared', planClearReason: 'execution-start' })
    expect(cleared.planLifecycleRevision).toBe(ready.planLifecycleRevision + 1)
    expect(evidence.codexRolloutPlanClearPatch(ready, cleared)).toMatchObject({ planReady: false, planLifecycleRevision: cleared.planLifecycleRevision })
    expect(parse([...execution, mutation, plan, plan])).toEqual(cleared)
    expect(parse([...initial, plan])).toEqual(ready)
    expect(parse([start('default'), plan, mutation])).toMatchObject({ planReady: true })
    expect(parse([...initial, mutation, start('default')])).toMatchObject({ planReady: true })
    expect(parse([...initial, start('default', '2026-11-06T00:59:59.000Z'), mutation])).toMatchObject({ planReady: true })
    const oldMutation = mutation.replace(at, '2026-11-06T00:59:59.000Z')
    expect(parse([...initial, start('default'), oldMutation])).toMatchObject({ planReady: true })
    expect(parse([...initial, start('default'), row({ type: 'item_completed', item: { type: 'CommandExecution' } })])).toMatchObject({ planReady: true })
    const newPlan = row({ type: 'item_completed', item: { type: 'Plan', id: 'plan-b' } })
    const next = parse([...execution, start('plan'), newPlan, plan])
    expect(next).toMatchObject({ planReady: true, planLifecycleState: 'ready', planLifecycleRevision: cleared.planLifecycleRevision + 1 })
  })

  it.each(['plan_implementation', 'plan_feedback', 'composer', 'queue'])('uses exact %s attribution to consume the latest Plan without requiring file edits', (trigger) => {
    const { createCodexRolloutEvidence } = nodeRequire('../../preload/codex/rollout-evidence.cjs')
    const evidence = createCodexRolloutEvidence({ record: (v: unknown) => v && typeof v === 'object' ? v : {}, timestampMs: (v: unknown) => Number(v) || 0 })
    const row = (timestamp: string, payload: Record<string, unknown>) => JSON.stringify({ timestamp, type: 'event_msg', payload })
    const initial = [
      row('2030-01-01T00:00:00Z', { type: 'task_started', collaboration_mode_kind: 'plan' }),
      row('2030-01-01T00:00:01Z', { type: 'item_completed', item: { type: 'Plan', id: 'plan-a' } })
    ]
    const execute = row('2030-01-01T00:00:02Z', { type: 'task_started', collaboration_mode_kind: 'default', turn_attribution: { turn_trigger: trigger, parent_turn_id: null } })
    const parse = (rows: string[]) => evidence.codexRolloutPendingPlanStateText(rows.join('\n'))
    const result = parse([...initial, execute, row('2030-01-01T00:00:03Z', { type: 'task_complete' })])
    expect(result.planReady).toBe(trigger !== 'plan_implementation')
    if (trigger === 'plan_implementation') {
      expect(evidence.codexRolloutPlanClearPatch(parse(initial), result)).toMatchObject({ planReady: false, planClearReason: 'execution-start' })
      expect(parse([...initial, execute, execute])).toEqual(parse([...initial, execute]))
      expect(parse([execute, ...initial]).planReady).toBe(true)
      expect(parse([...initial, execute, row('2030-01-01T00:00:04Z', { type: 'item_completed', item: { type: 'Plan', id: 'plan-b' } })]).planReady).toBe(true)
    }
  })

  it('retains a completed Plan across supplementary/default and interrupted Turns', () => {
    const { bridge, native } = loadCodexBridge(new FakeCodexProcess())
    const started = (mode: string, timestamp = '') => JSON.stringify({
      ...(timestamp ? { timestamp } : {}),
      type: 'event_msg',
      payload: { type: 'task_started', collaboration_mode_kind: mode }
    })
    const item = (type: string, timestamp = '') => JSON.stringify({
      ...(timestamp ? { timestamp } : {}),
      type: 'event_msg',
      payload: { type: 'item_completed', item: { type, text: 'private body' } }
    })

    expect(native.codexRolloutPendingPlanStateText([started('plan'), item('Plan')].join('\n'))).toMatchObject({
      known: true,
      pending: false,
      planReady: true
    })
    expect(native.codexRolloutPendingPlanStateText([started('plan'), item('Plan'), started('default'), item('AgentMessage')].join('\n'))).toMatchObject({
      known: true,
      pending: false,
      planReady: true,
      planLifecycleState: 'ready',
      turnMode: 'default'
    })
    expect(native.codexRolloutPendingPlanStateText([started('plan'), item('Plan'), started('default'), item('CommandExecution')].join('\n'))).toMatchObject({
      known: true,
      planReady: true,
      planLifecycleState: 'ready'
    })
    expect(native.codexRolloutPendingPlanStateText([
      started('plan'),
      item('Plan'),
      JSON.stringify({ type: 'event_msg', payload: { type: 'turn_aborted' } })
    ].join('\n'))).toMatchObject({
      known: true,
      pending: false,
      planReady: true,
      planLifecycleState: 'ready'
    })
    expect(native.codexRolloutPendingPlanStateText(started('default'))).toMatchObject({
      known: false,
      pending: false,
      planLifecycleState: 'unknown'
    })
    expect(native.codexRolloutPendingPlanStateText(item('AgentMessage'))).toMatchObject({
      known: false,
      pending: false
    })
    expect(native.codexRolloutPendingPlanStateText([
      started('plan', '2030-03-17T17:48:20.000Z'),
      item('Plan', '2030-03-17T17:48:21.000Z'),
      started('default', '2030-03-17T17:49:20.000Z'),
      item('FileChange', '2030-03-17T17:49:21.000Z')
    ].join('\n'))).toMatchObject({
      known: true,
      pending: false,
      planReady: false,
      planLifecycleState: 'cleared',
      planClearReason: 'execution-start',
      planLifecycleRevision: Date.parse('2030-03-17T17:49:21.000Z'),
      turnMode: 'default'
    })
    expect(native.codexRolloutPendingPlanStateText([
      started('plan', '2030-03-17T17:48:20.000Z'),
      item('Plan', '2030-03-17T17:48:21.000Z'),
      started('default', '2030-03-17T17:49:20.000Z'),
      JSON.stringify({ timestamp: '2030-03-17T17:49:20.500Z', type: 'event_msg', payload: { type: 'patch_apply_begin' } })
    ].join('\n'))).toMatchObject({
      planReady: false,
      planLifecycleState: 'cleared',
      planClearReason: 'execution-start',
      planLifecycleRevision: Date.parse('2030-03-17T17:49:20.500Z')
    })
    bridge.close()
  })

  it.each(['structural file work', 'native implementation'])('projects a completed default Turn with %s as consumed instead of reviving its older Plan', async (evidence) => {
    const child = new FakeCodexProcess()
    child.rolloutTexts.set(FIXED_THREAD_IDS[3], [
      JSON.stringify({ timestamp: '2030-03-17T17:48:20.000Z', type: 'event_msg', payload: { type: 'task_started', collaboration_mode_kind: 'plan' } }),
      JSON.stringify({ timestamp: '2030-03-17T17:48:21.000Z', type: 'event_msg', payload: { type: 'item_completed', item: { type: 'Plan', text: 'private plan body' } } }),
      JSON.stringify({ timestamp: '2030-03-17T17:49:20.000Z', type: 'event_msg', payload: { type: 'task_started', collaboration_mode_kind: 'default', ...(evidence === 'native implementation' ? { turn_attribution: { turn_trigger: 'plan_implementation' } } : {}) } }),
      JSON.stringify({ timestamp: '2030-03-17T17:49:21.000Z', type: 'event_msg', payload: evidence === 'native implementation' ? { type: 'task_complete' } : { type: 'item_completed', item: { type: 'FileChange', changes: [{ path: '/private/changed' }] } } })
    ].join('\n'))
    const context = loadCodexBridge(child)
    const snapshot = await context.bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })
    const task = snapshot.value.threads.find((entry: Record<string, any>) => entry.name === '跨端未知')

    expect(task).toMatchObject({
      planReady: false,
      planLifecycleState: 'cleared',
      planClearReason: 'execution-start',
      turnMode: 'default',
      lastTurnStatus: 'completed'
    })
    expect(JSON.stringify(task)).not.toContain('/private/changed')

    const kernel = context.platform.companionKernel
    kernel.attach({ enabled: true, providers: { codex: true, claude: false, cursor: false } })
    await vi.waitFor(() => expect(kernel.getLatest().tasks.find((entry: Record<string, any>) => entry.key === task.key))
      .toMatchObject({ phase: 'completed', planReady: false, planLifecycleState: 'cleared' }))
    context.bridge.close()
  })

  it('closes the matching Plan interaction atomically while retaining its artifact across request removal', async () => {
    const child = new FakeCodexProcess()
    child.rolloutTexts.set(FIXED_THREAD_IDS[3], [
      JSON.stringify({ type: 'event_msg', payload: { type: 'task_started', collaboration_mode_kind: 'plan' } }),
      JSON.stringify({ type: 'event_msg', payload: { type: 'item_completed', item: { type: 'Plan', text: 'private plan body' } } })
    ].join('\n'))
    const desktopSocket = new FakeCodexDesktopSocket()
    desktopSocket.waitingInputSnapshotThreadIds.clear()
    desktopSocket.unreadSnapshotThreadIds.delete(FIXED_THREAD_IDS[3])
    const context = loadCodexBridge(child, () => nativeRegistryText(), desktopSocket)
    const baseline = await context.bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })
    const taskKey = baseline.value.threads.find((thread: Record<string, any>) => thread.name === '跨端未知').key
    const kernel = context.platform.companionKernel
    kernel.attach({ enabled: true, providers: { codex: true, claude: false, cursor: false } })
    await vi.waitFor(() => expect(kernel.getLatest().tasks.find((task: Record<string, any>) => task.key === taskKey))
      .toMatchObject({ phase: 'completed', planReady: true, planLifecycleState: 'ready' }))

    const planRequest = {
      type: 'plan',
      method: 'item/plan/requestImplementation',
      requestId: 'plan-card-instance'
    }
    desktopSocket.push({
      type: 'broadcast',
      method: 'thread-stream-state-changed',
      sourceClientId: 'codex-desktop-owner',
      version: 11,
      params: {
        hostId: 'local',
        conversationId: FIXED_THREAD_IDS[3],
        change: {
          type: 'snapshot',
          revision: 2,
          conversationState: {
            threadRuntimeStatus: { type: 'idle', activeFlags: [] },
            resumeState: '',
            hasUnreadTurn: false,
            requests: [planRequest]
          }
        }
      }
    })
    await new Promise((resolve) => setTimeout(resolve, 0))
    await vi.waitFor(() => expect(kernel.getLatest().tasks.find((task: Record<string, any>) => task.key === taskKey))
      .toMatchObject({ phase: 'waiting-input', planReady: true, planImplementation: true }))

    child.stdout.emit('data', `${JSON.stringify({
      method: 'serverRequest/resolved',
      params: { threadId: FIXED_THREAD_IDS[3], requestId: 'plan-card-instance' }
    })}\n`)
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect((await context.bridge.readActivitySnapshot()).value.entries
      .find((entry: Record<string, any>) => entry.key === taskKey)).toMatchObject({
      planReady: true,
      planLifecycleState: 'ready'
    })
    expect(kernel.getLatest().tasks.find((task: Record<string, any>) => task.key === taskKey))
      .toMatchObject({ phase: 'completed', planReady: true, planLifecycleState: 'ready', planImplementation: false })

    desktopSocket.push({
      type: 'broadcast',
      method: 'thread-stream-state-changed',
      sourceClientId: 'codex-desktop-owner',
      version: 11,
      params: {
        hostId: 'local',
        conversationId: FIXED_THREAD_IDS[3],
        change: {
          type: 'patches',
          baseRevision: 2,
          revision: 3,
          patches: [{ op: 'replace', path: ['requests'], value: [] }]
        }
      }
    })
    await vi.waitFor(() => expect(kernel.getLatest().tasks.find((task: Record<string, any>) => task.key === taskKey))
      .toMatchObject({ phase: 'completed', planReady: true, planLifecycleState: 'ready', planImplementation: false }))

    // A later full Desktop snapshot may replay the already-resolved native
    // request. The stable anonymous instance and persisted Kernel tombstone must
    // keep it closed; only a genuinely new request identity may reopen waiting.
    desktopSocket.push({
      type: 'broadcast',
      method: 'thread-stream-state-changed',
      sourceClientId: 'codex-desktop-owner',
      version: 11,
      params: {
        hostId: 'local',
        conversationId: FIXED_THREAD_IDS[3],
        change: {
          type: 'snapshot',
          revision: 4,
          conversationState: {
            threadRuntimeStatus: { type: 'idle', activeFlags: [] },
            resumeState: '',
            hasUnreadTurn: false,
            requests: [planRequest]
          }
        }
      }
    })
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(kernel.getLatest().tasks.find((task: Record<string, any>) => task.key === taskKey))
      .toMatchObject({ phase: 'completed', planReady: true, planImplementation: false })

    desktopSocket.push({
      type: 'broadcast',
      method: 'thread-stream-state-changed',
      sourceClientId: 'codex-desktop-owner',
      version: 11,
      params: {
        hostId: 'local',
        conversationId: FIXED_THREAD_IDS[3],
        change: {
          type: 'snapshot',
          revision: 5,
          conversationState: {
            threadRuntimeStatus: { type: 'idle', activeFlags: [] },
            resumeState: '',
            hasUnreadTurn: false,
            requests: [{ ...planRequest, requestId: 'plan-card-instance-next' }]
          }
        }
      }
    })
    await vi.waitFor(() => expect(kernel.getLatest().tasks.find((task: Record<string, any>) => task.key === taskKey))
      .toMatchObject({ phase: 'waiting-input', planReady: true, planImplementation: true }))
    expect(JSON.stringify(kernel.getLatest())).not.toContain('plan-card-instance')
    context.triggerPluginOut(true)
  })

  it('keeps an exact completed-Plan request open across a bare request-array disappearance', async () => {
    const child = new FakeCodexProcess()
    child.rolloutTexts.set(FIXED_THREAD_IDS[3], [
      JSON.stringify({ type: 'event_msg', payload: { type: 'task_started', collaboration_mode_kind: 'plan' } }),
      JSON.stringify({ type: 'event_msg', payload: { type: 'item_completed', item: { type: 'Plan', text: 'private plan body' } } })
    ].join('\n'))
    const desktopSocket = new FakeCodexDesktopSocket()
    desktopSocket.waitingInputSnapshotThreadIds.clear()
    desktopSocket.unreadSnapshotThreadIds.add(FIXED_THREAD_IDS[3])
    const context = loadCodexBridge(child, () => nativeRegistryTextWithUnread([FIXED_THREAD_IDS[3]]), desktopSocket)
    const baseline = await context.bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })
    const taskKey = baseline.value.threads.find((thread: Record<string, any>) => thread.name === '跨端未知').key
    const kernel = context.platform.companionKernel
    kernel.attach({ enabled: true, providers: { codex: true, claude: false, cursor: false } })
    const planRequest = {
      type: 'plan',
      method: 'item/plan/requestImplementation',
      requestId: 'still-visible-plan-card'
    }

    desktopSocket.push({
      type: 'broadcast',
      method: 'thread-stream-state-changed',
      sourceClientId: 'codex-desktop-owner',
      version: 11,
      params: {
        hostId: 'local',
        conversationId: FIXED_THREAD_IDS[3],
        change: {
          type: 'snapshot',
          revision: 2,
          conversationState: {
            threadRuntimeStatus: { type: 'idle', activeFlags: [] },
            resumeState: '',
            hasUnreadTurn: true,
            requests: [planRequest]
          }
        }
      }
    })
    await vi.waitFor(() => expect(kernel.getLatest().tasks.find((task: Record<string, any>) => task.key === taskKey))
      .toMatchObject({ phase: 'waiting-input', unread: true, planImplementation: true, dynamicGroup: 'input' }))

    desktopSocket.push({
      type: 'broadcast',
      method: 'thread-stream-state-changed',
      sourceClientId: 'codex-desktop-owner',
      version: 11,
      params: {
        hostId: 'local',
        conversationId: FIXED_THREAD_IDS[3],
        change: {
          type: 'patches',
          baseRevision: 2,
          revision: 3,
          patches: [{ op: 'replace', path: ['requests'], value: [] }]
        }
      }
    })
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(kernel.getLatest().tasks.find((task: Record<string, any>) => task.key === taskKey))
      .toMatchObject({ phase: 'waiting-input', unread: true, planImplementation: true, dynamicGroup: 'input' })

    child.stdout.emit('data', `${JSON.stringify({
      method: 'serverRequest/resolved',
      params: { threadId: FIXED_THREAD_IDS[3], requestId: 'still-visible-plan-card' }
    })}\n`)
    await vi.waitFor(() => expect(kernel.getLatest().tasks.find((task: Record<string, any>) => task.key === taskKey))
      .toMatchObject({ phase: 'completed', unread: true, planImplementation: false, dynamicGroup: 'unread' }))
    expect(JSON.stringify(kernel.getLatest())).not.toContain('still-visible-plan-card')
    context.triggerPluginOut(true)
  })

  it.each([
    [{ type: 'plan', method: 'item/plan/requestChoice' }, 'idle'],
    [{ type: 'plan', method: 'item/plan/requestUserInput' }, 'idle'],
    [{ type: 'planChoice' }, 'idle'],
    [{ type: 'plan', method: 'item/plan/requestImplementation' }, 'idle'],
    [{ type: 'plan', method: 'item/plan/requestChoice' }, 'active'],
    [{ type: 'plan', method: 'item/plan/requestUserInput' }, 'active'],
    [{ type: 'planChoice' }, 'active'],
    [{ type: 'plan', method: 'item/plan/requestImplementation' }, 'active']
  ])('publishes current %j Plan input before unread with runtime %s', async (requestShape, runtime) => {
    const child = new FakeCodexProcess()
    child.rolloutTexts.set(FIXED_THREAD_IDS[3], [
      JSON.stringify({ type: 'event_msg', payload: { type: 'task_started', collaboration_mode_kind: 'plan' } }),
      JSON.stringify({ type: 'event_msg', payload: { type: 'item_completed', item: { type: 'Plan', text: 'private plan body' } } })
    ].join('\n'))
    const desktopSocket = new FakeCodexDesktopSocket()
    // A Desktop active snapshot alone cannot revive a completed Turn.
    if (runtime === 'active') {
      child.inProgressTurnIds.add(FIXED_THREAD_IDS[3])
      desktopSocket.activeSnapshotThreadIds.add(FIXED_THREAD_IDS[3])
    }
    desktopSocket.waitingInputSnapshotThreadIds.clear()
    desktopSocket.waitingApprovalSnapshotThreadIds.clear()
    desktopSocket.unreadSnapshotThreadIds.add(FIXED_THREAD_IDS[3])
    const context = loadCodexBridge(child, () => nativeRegistryTextWithUnread([FIXED_THREAD_IDS[3]]), desktopSocket)
    const baseline = await context.bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })
    const taskKey = baseline.value.threads.find((thread: Record<string, any>) => thread.name === '跨端未知').key
    const kernel = context.platform.companionKernel
    kernel.attach({ enabled: true, providers: { codex: true, claude: false, cursor: false } })
    const request = { ...requestShape, requestId: 'plan-choice-fixture' }
    const snapshot = (revision: number) => ({
      type: 'broadcast', method: 'thread-stream-state-changed', sourceClientId: 'codex-desktop-owner', version: 11,
      params: { hostId: 'local', conversationId: FIXED_THREAD_IDS[3], change: {
        type: 'snapshot', revision, conversationState: {
          threadRuntimeStatus: { type: runtime, activeFlags: [] }, resumeState: '', hasUnreadTurn: true, requests: [request]
        }
      } }
    })

    if (runtime === 'active') {
      await waitForColdInventory(() => expect(kernel.getLatest().tasks.find((task: Record<string, any>) => task.key === taskKey))
        .toMatchObject({ phase: 'running', unread: true, planImplementation: false }))
    }
    desktopSocket.push(snapshot(2))
    await vi.waitFor(() => {
      const current = kernel.getLatest()
      expect(current.tasks.find((task: Record<string, any>) => task.key === taskKey))
        .toMatchObject({ phase: 'waiting-input', unread: true, planImplementation: true, dynamicGroup: 'input' })
      expect(current.views.groups.input).toContain(taskKey)
      expect(current.views.groups.unread).not.toContain(taskKey)
      expect(current.views.attentionKeys.input).toContain(taskKey)
      expect(current.views.attentionKeys.completedUnread).not.toContain(taskKey)
      expect(current.views.counts).toMatchObject({ input: 1, unread: 0 })
    })

    if (runtime === 'idle' && 'method' in requestShape && requestShape.method === 'item/plan/requestChoice') {
      await expect(kernel.dispatch({ action: 'open-attention', kind: 'input' }))
        .resolves.toMatchObject({ outcome: 'dispatched', key: taskKey })
      expect(kernel.getLatest().tasks.find((task: Record<string, any>) => task.key === taskKey))
        .toMatchObject({ phase: 'waiting-input', unread: true })
    }

    child.stdout.emit('data', `${JSON.stringify({
      method: 'serverRequest/resolved', params: { threadId: FIXED_THREAD_IDS[3], requestId: 'plan-choice-fixture' }
    })}\n`)
    await vi.waitFor(() => expect(kernel.getLatest().tasks.find((task: Record<string, any>) => task.key === taskKey))
      .toMatchObject(runtime === 'idle'
        ? { phase: 'completed', unread: true, dynamicGroup: 'unread' }
        : { phase: 'running', unread: true, dynamicGroup: 'active' }))

    desktopSocket.push(snapshot(3))
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(kernel.getLatest().tasks.find((task: Record<string, any>) => task.key === taskKey)?.phase).not.toBe('waiting-input')
    expect(JSON.stringify(kernel.getLatest())).not.toContain('plan-choice-fixture')
    context.triggerPluginOut(true)
  })

  it('preserves a patched Plan choice across bare request removal until its exact resolution', async () => {
    const child = new FakeCodexProcess()
    const desktopSocket = new FakeCodexDesktopSocket()
    desktopSocket.waitingInputSnapshotThreadIds.clear()
    desktopSocket.unreadSnapshotThreadIds.add(FIXED_THREAD_IDS[3])
    const context = loadCodexBridge(child, () => nativeRegistryTextWithUnread([FIXED_THREAD_IDS[3]]), desktopSocket)
    try {
      const baseline = await context.bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })
      const taskKey = baseline.value.threads.find((thread: Record<string, any>) => thread.name === '跨端未知').key
      const kernel = context.platform.companionKernel
      kernel.attach({ enabled: true, providers: { codex: true, claude: false, cursor: false } })
      const patch = (baseRevision: number, revision: number, requests: unknown[]) => ({
        type: 'broadcast', method: 'thread-stream-state-changed', sourceClientId: 'codex-desktop-owner', version: 11,
        params: { hostId: 'local', conversationId: FIXED_THREAD_IDS[3], change: {
          type: 'patches', baseRevision, revision, patches: [{ op: 'replace', path: ['requests'], value: requests }]
        } }
      })
      desktopSocket.push(patch(1, 2, [{ type: 'plan', method: 'item/plan/requestChoice', requestId: 'patched-plan-choice' }]))
      await vi.waitFor(() => expect(kernel.getLatest().tasks.find((task: Record<string, any>) => task.key === taskKey))
        .toMatchObject({ phase: 'waiting-input', unread: true, dynamicGroup: 'input' }))
      desktopSocket.push(patch(2, 3, []))
      await new Promise<void>((resolve) => setImmediate(resolve))
      expect(kernel.getLatest().tasks.find((task: Record<string, any>) => task.key === taskKey))
        .toMatchObject({ phase: 'waiting-input', unread: true, dynamicGroup: 'input' })
      child.stdout.emit('data', `${JSON.stringify({ method: 'serverRequest/resolved',
        params: { threadId: FIXED_THREAD_IDS[3], requestId: 'patched-plan-choice' } })}\n`)
      await vi.waitFor(() => expect(kernel.getLatest().tasks.find((task: Record<string, any>) => task.key === taskKey))
        .toMatchObject({ phase: 'completed', unread: true, dynamicGroup: 'unread' }))
    } finally {
      context.triggerPluginOut(true)
    }
  })

  it('publishes 100 Plan choices to the matching Float applied ACK while unrelated reads are pending', async () => {
    const child = new FakeCodexProcess()
    child.rolloutTexts.set(FIXED_THREAD_IDS[3], [
      JSON.stringify({ type: 'event_msg', payload: { type: 'task_started', collaboration_mode_kind: 'plan' } }),
      JSON.stringify({ type: 'event_msg', payload: { type: 'item_completed', item: { type: 'Plan' } } })
    ].join('\n'))
    const desktopSocket = new FakeCodexDesktopSocket()
    desktopSocket.waitingInputSnapshotThreadIds.clear()
    desktopSocket.waitingApprovalSnapshotThreadIds.clear()
    desktopSocket.unreadSnapshotThreadIds.add(FIXED_THREAD_IDS[3])
    const context = loadCodexBridge(child, () => nativeRegistryTextWithUnread([FIXED_THREAD_IDS[3]]), desktopSocket, true, true, null, true)
    try {
      const baseline = await context.bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })
      const taskKey = baseline.value.threads.find((thread: Record<string, any>) => thread.name === '跨端未知').key
      const kernel = context.platform.companionKernel
      kernel.attach({ enabled: true, providers: { codex: true, claude: false, cursor: false } })
      context.platform.float.sync({
        visible: true,
        snapshot: { version: 2, baseRevision: 1, style: 'water', expandedFields: ['tasks'],
          conversationInboxEnabled: true, quota: {},
          conversations: { ongoing: [], stopped: [], hidden: [], completedUnread: [], completed: [] } },
        position: { displayId: 'display-1', edge: 'right' }
      })
      await vi.waitFor(() => expect(context.floatAppliedAt()).toBeGreaterThan(0))
      context.triggerPluginOut(false)

      const quotaBefore = child.writes.filter((frame) => frame.method === 'account/rateLimits/read').length
      const inventoryBefore = child.writes.filter((frame) => frame.method === 'thread/list').length
      child.heldMethods.add('account/rateLimits/read')
      child.heldMethods.add('thread/list')
      void context.bridge.readSnapshot({ includeQuota: true, includeConfig: false, includeThreads: false }).catch(() => undefined)
      // readSnapshot can reuse an existing roster. Hold a distinct list RPC alongside quota.
      void context.native.requestCodexRpc('thread/list', { archived: false, limit: 1 }).catch(() => undefined)
      await vi.waitFor(() => {
        expect(child.writes.filter((frame) => frame.method === 'account/rateLimits/read').length).toBeGreaterThan(quotaBefore)
        expect(child.writes.filter((frame) => frame.method === 'thread/list').length).toBeGreaterThan(inventoryBefore)
        // Include the independent startup pin query in the held reads, outside the latency window.
        expect(child.writes.some((frame) => frame.method === 'thread/list' && frame.params?.sectionId)).toBe(true)
        expect(child.writes.some((frame) => frame.method === 'thread/list' && frame.params?.limit === 1)).toBe(true)
      })
      const heldReads = child.writes.filter((frame) => ['account/rateLimits/read', 'thread/list'].includes(frame.method)).length
      const inputToKernel: number[] = []
      const inputToFloat: number[] = []
      let startedAt = 0
      let kernelAt = 0
      const phases: string[] = []
      const stop = kernel.onPackage((value: Record<string, any>) => {
        const current = value.tasks.find((task: Record<string, any>) => task.key === taskKey)
        if (startedAt && current) {
          phases.push(current.phase)
          if (current.phase === 'waiting-input' && !kernelAt) kernelAt = performance.now()
        }
      })

      for (let index = 0; index < 100; index += 1) {
        const requestId = `plan-latency-fixture-${index}`
        startedAt = performance.now()
        kernelAt = 0
        phases.length = 0
        desktopSocket.push({ type: 'broadcast', method: 'thread-stream-state-changed', sourceClientId: 'codex-desktop-owner', version: 11,
          params: { hostId: 'local', conversationId: FIXED_THREAD_IDS[3], change: {
            type: 'snapshot', revision: index + 2, conversationState: {
              threadRuntimeStatus: { type: 'idle', activeFlags: [] }, resumeState: '', hasUnreadTurn: true,
              requests: [{ type: 'plan', method: 'item/plan/requestChoice', requestId }]
            }
          } } })
        await new Promise<void>((resolve) => setImmediate(resolve))
        const current = kernel.getLatest()
        expect(current.tasks.find((task: Record<string, any>) => task.key === taskKey))
          .toMatchObject({ phase: 'waiting-input', unread: true, dynamicGroup: 'input' })
        expect(phases).not.toContain('completed')
        const applied = context.floatAppliedSamples.findLast((sample) => sample.revision === current.packageRevision)
        expect(kernelAt).toBeGreaterThanOrEqual(startedAt)
        expect(applied).toBeDefined()
        inputToKernel.push(kernelAt - startedAt)
        inputToFloat.push(applied!.at - startedAt)
        startedAt = 0
        child.stdout.emit('data', `${JSON.stringify({ method: 'serverRequest/resolved',
          params: { threadId: FIXED_THREAD_IDS[3], requestId } })}\n`)
        await new Promise<void>((resolve) => setImmediate(resolve))
        expect(kernel.getLatest().tasks.find((task: Record<string, any>) => task.key === taskKey))
          .toMatchObject({ phase: 'completed', unread: true, dynamicGroup: 'unread' })
      }
      stop()
      const p95 = (values: number[]) => [...values].sort((a, b) => a - b)[Math.ceil(values.length * 0.95) - 1]
      expect(inputToKernel).toHaveLength(100)
      expect(p95(inputToKernel)).toBeLessThanOrEqual(50)
      expect(Math.max(...inputToKernel)).toBeLessThanOrEqual(200)
      expect(p95(inputToFloat)).toBeLessThanOrEqual(250)
      expect(child.writes.filter((frame) => ['account/rateLimits/read', 'thread/list'].includes(frame.method))).toHaveLength(heldReads)
    } finally {
      child.heldMethods.clear()
      context.triggerPluginOut(true)
    }
  })

  it('recovers a Plan choice after a missed Desktop revision and applies the Float snapshot within 1.25s', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(2_100_000_000_000)
    const child = new FakeCodexProcess()
    const desktopSocket = new FakeCodexDesktopSocket()
    desktopSocket.waitingInputSnapshotThreadIds.clear()
    desktopSocket.unreadSnapshotThreadIds.add(FIXED_THREAD_IDS[3])
    const context = loadCodexBridge(child, () => nativeRegistryTextWithUnread([FIXED_THREAD_IDS[3]]), desktopSocket, true, true, null, true)
    try {
      const baseline = await readInventoryWithFakeTimers({ bridge: context.bridge })
      await vi.advanceTimersByTimeAsync(0)
      const taskKey = baseline.value.threads.find((thread: Record<string, any>) => thread.name === '跨端未知').key
      const kernel = context.platform.companionKernel
      kernel.attach({ enabled: true, providers: { codex: true, claude: false, cursor: false } })
      context.platform.float.sync({
        visible: true,
        snapshot: { version: 2, baseRevision: 1, style: 'water', expandedFields: ['tasks'],
          conversationInboxEnabled: true, quota: {},
          conversations: { ongoing: [], stopped: [], hidden: [], completedUnread: [], completed: [] } },
        position: { displayId: 'display-1', edge: 'right' }
      })
      await vi.advanceTimersByTimeAsync(0)
      // Finish the initial pin-section query and its one retry before measuring recovery.
      await vi.advanceTimersByTimeAsync(650)
      expect(kernel.getLatest().complete).toBe(true)
      expect(context.floatAppliedAt()).toBeGreaterThan(0)
      const baselineReads = child.writes.filter((frame) => frame.method === 'thread/list').length
      const recoveryAt = Date.now()
      const threadId = FIXED_THREAD_IDS[3]
      const followCount = () => desktopSocket.writes.filter((frame) =>
        frame.method === 'thread-stream-following-changed'
          && frame.params?.conversationId === threadId && frame.params.following === true
      ).length
      const beforeGap = followCount()
      const push = desktopSocket.push.bind(desktopSocket)
      const stream = (sourceClientId: string, change: Record<string, unknown>) => push({
        type: 'broadcast', method: 'thread-stream-state-changed', sourceClientId, version: 11,
        params: { hostId: 'local', conversationId: threadId, change }
      })
      const gap = (baseRevision: number) => stream('codex-desktop-owner', {
        type: 'patches', baseRevision, revision: baseRevision + 1,
        patches: [{ op: 'replace', path: ['hasUnreadTurn'], value: true }]
      })
      const choice = (owner: string, revision: number, requestId: string) => stream(owner, {
        type: 'snapshot', revision, conversationState: {
          threadRuntimeStatus: { type: 'active', activeFlags: [] }, resumeState: '', hasUnreadTurn: true,
          requests: [{ type: 'plan', method: 'item/plan/requestChoice', requestId }]
        }
      })
      // Only the owner's response to an actual refollow carries the recovered revision.
      desktopSocket.push = (message) => {
        const change = message.params?.change
        if (message.params?.conversationId === threadId && change?.type === 'snapshot' && change.revision === 1) {
          change.revision = 3
        }
        push(message)
      }
      desktopSocket.planChoiceSnapshotThreadIds.add(threadId)
      desktopSocket.streamOwnerConnected = false
      gap(2)
      await vi.advanceTimersByTimeAsync(600)
      choice('codex-desktop-owner', 1, 'stale-plan-choice')
      await vi.advanceTimersByTimeAsync(399)
      expect(kernel.getLatest().tasks.find((task: Record<string, any>) => task.key === taskKey)?.phase).not.toBe('waiting-input')
      desktopSocket.streamOwnerConnected = true
      await vi.advanceTimersByTimeAsync(1)
      expect(followCount() - beforeGap).toBe(6)
      const current = kernel.getLatest()
      expect(current.tasks.find((task: Record<string, any>) => task.key === taskKey))
        .toMatchObject({ phase: 'waiting-input', unread: true, dynamicGroup: 'input' })
      expect(context.floatSends).toEqual(expect.arrayContaining([expect.objectContaining({
        channel: 'eypc-float:task-package',
        payload: expect.objectContaining({ sentRevision: current.packageRevision })
      })]))
      expect(context.floatAppliedSamples.some((sample) => sample.revision === current.packageRevision)).toBe(true)
      expect(context.floatAppliedAt()).toBeGreaterThanOrEqual(recoveryAt + 1_000)
      expect(context.floatAppliedAt() - recoveryAt).toBeLessThanOrEqual(1_250)
      await vi.advanceTimersByTimeAsync(250)
      expect(followCount() - beforeGap).toBe(6)
      // A second gap starts with a sticky Plan. A valid owner takeover cancels the remaining retries.
      const beforeTakeover = followCount()
      desktopSocket.streamOwnerConnected = false
      gap(4)
      await vi.advanceTimersByTimeAsync(50)
      expect(followCount() - beforeTakeover).toBe(2)
      expect(kernel.getLatest().tasks.find((task: Record<string, any>) => task.key === taskKey))
        .toMatchObject({ phase: 'waiting-input', unread: true })
      choice('next-owner', 5, 'next-plan-choice')
      await vi.advanceTimersByTimeAsync(1_200)
      expect(followCount() - beforeTakeover).toBe(2)
      expect(child.writes.filter((frame) => frame.method === 'thread/list')).toHaveLength(baselineReads)
    } finally {
      context.triggerPluginOut(true)
      vi.useRealTimers()
    }
  })

  it('keeps a completed unread Plan terminal before any current interaction is observed', async () => {
    const child = new FakeCodexProcess()
    child.rolloutTexts.set(FIXED_THREAD_IDS[3], [
      JSON.stringify({ type: 'event_msg', payload: { type: 'task_started', collaboration_mode_kind: 'plan' } }),
      JSON.stringify({ type: 'event_msg', payload: { type: 'item_completed', item: { type: 'Plan', text: 'private plan body' } } })
    ].join('\n'))
    const { bridge } = loadCodexBridge(
      child,
      () => nativeRegistryTextWithUnread([FIXED_THREAD_IDS[3]])
    )

    const snapshot = await bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })
    expect(snapshot.value.threads.find((thread: Record<string, any>) => thread.name === '跨端未知')).toMatchObject({
      status: 'notLoaded',
      activeFlags: [],
      planImplementationOnly: false,
      planReady: true,
      statusAuthority: 'connector',
      hasUnreadTurn: true,
      lastTurnStatus: 'completed'
    })
    expect(JSON.stringify(snapshot)).not.toContain('private plan body')
    bridge.close()
  })

  it('executes a completed Plan on the first click and preserves model settings', async () => {
    const child = new FakeCodexProcess()
    child.supportsDefaultCollaborationMode = true
    child.rolloutTexts.set(FIXED_THREAD_IDS[3], [
      JSON.stringify({ type: 'event_msg', payload: { type: 'task_started', collaboration_mode_kind: 'plan' } }),
      JSON.stringify({ type: 'event_msg', payload: { type: 'item_completed', item: { type: 'Plan', text: 'private plan body' } } })
    ].join('\n'))
    const context = loadCodexBridge(child)
    const kernel = context.platform.companionKernel
    kernel.attach({ enabled: true, providers: { codex: true, claude: false } })
    await waitForColdInventory(() => {
      const task = kernel.getLatest().tasks.find((value: Record<string, any>) => value.displayName === '跨端未知')
      // RAW-179#1, refined 2026-11-25. A Plan artifact alone has no open interaction.
      expect(task).toMatchObject({
        phase: 'completed', planReady: true, planImplementation: false, unread: false,
        dynamicGroup: 'completed', cycleTier: 'none'
      })
      expect(kernel.getLatest().views.groups.input).not.toContain(task.key)
      expect(kernel.getLatest().views.attentionKeys.input).not.toContain(task.key)
      expect(task.capabilities.executePlan).toBe(true)
    })
    const task = kernel.getLatest().tasks.find((value: Record<string, any>) => value.displayName === '跨端未知')
    const intent = {
      action: 'execute-plan',
      key: task.key,
      planLifecycleRevision: task.planLifecycleRevision,
      source: 'execute-plan-button'
    }


    await expect(kernel.dispatch(intent)).resolves.toMatchObject({ outcome: 'executed' })
    expect(context.openExternal).toHaveBeenCalledWith(`codex://threads/${FIXED_THREAD_IDS[3]}`)
    const resume = child.writes.find((frame) => frame.method === 'thread/resume')
    expect(resume?.params).toEqual({ threadId: FIXED_THREAD_IDS[3], excludeTurns: true })
    expect(child.writes.filter((frame) => frame.method === 'turn/start')).toHaveLength(1)
    const start = child.writes.find((frame) => frame.method === 'turn/start' && frame.params?.collaborationMode)
    expect(start?.params).toEqual({
      threadId: FIXED_THREAD_IDS[3],
      input: [{ type: 'text', text: '请按已完成的 Plan 开始执行。' }],
      collaborationMode: {
        mode: 'default',
        settings: {
          model: 'gpt-5.6-sol',
          reasoning_effort: 'high',
          developer_instructions: null
        }
      }
    })
    expect(child.writes.findIndex((frame) => frame.method === 'thread/resume'))
      .toBeLessThan(child.writes.findIndex((frame) => frame.method === 'turn/start' && frame.params?.collaborationMode))
    await vi.waitFor(() => expect(kernel.getLatest().tasks.find((value: Record<string, any>) => value.key === task.key))
      .toMatchObject({ phase: 'running', planReady: false, paused: false }))
    expect(JSON.stringify(kernel.getLatest())).not.toContain('请按已完成的 Plan 开始执行。')
    expect(JSON.stringify(context.diagnosticEvents)).not.toContain('请按已完成的 Plan 开始执行。')
    context.triggerPluginOut(true)
  })

  // 261113/task-action-path/task-card.md, Plan execution step 5 requires explicit default mode.
  it('refuses Plan execution without a confirmed default mode and preserves the artifact', async () => {
    const child = new FakeCodexProcess()
    child.rolloutTexts.set(FIXED_THREAD_IDS[3], [
      JSON.stringify({ type: 'event_msg', payload: { type: 'task_started', collaboration_mode_kind: 'plan' } }),
      JSON.stringify({ type: 'event_msg', payload: { type: 'item_completed', item: { type: 'Plan', text: 'private plan body' } } })
    ].join('\n'))
    const context = loadCodexBridge(child)
    const kernel = context.platform.companionKernel
    kernel.attach({ enabled: true, providers: { codex: true, claude: false } })
    await waitForColdInventory(() => expect(kernel.getLatest().complete).toBe(true))
    const task = kernel.getLatest().tasks.find((value: Record<string, any>) => value.displayName === '跨端未知')
    expect(task).toMatchObject({ planReady: true })
    expect(task.capabilities.executePlan).toBe(true)
    const intent = { action: 'execute-plan', key: task.key, planLifecycleRevision: task.planLifecycleRevision }
    await expect(kernel.dispatch(intent)).resolves.toMatchObject({ outcome: 'failed', errorCode: 'default-mode-unavailable' })
    expect(child.writes.filter((frame) => frame.method === 'collaborationMode/list')).toHaveLength(1)
    expect(context.openExternal).not.toHaveBeenCalled()
    expect(child.writes.filter((frame) => frame.method === 'thread/resume')).toHaveLength(0)
    expect(child.writes.filter((frame) => frame.method === 'turn/start')).toHaveLength(0)
    expect(kernel.getLatest().tasks.find((value: Record<string, any>) => value.key === task.key))
      .toMatchObject({ phase: 'completed', planReady: true, planLifecycleRevision: task.planLifecycleRevision })
    expect(JSON.stringify(kernel.getLatest())).not.toContain('请按已完成的 Plan 开始执行。')
    expect(JSON.stringify(context.diagnosticEvents)).not.toContain('请按已完成的 Plan 开始执行。')
    context.triggerPluginOut(true)
  })

  it('refuses Plan execution when default mode exists but the original model is unknown', async () => {
    const child = new FakeCodexProcess()
    child.supportsDefaultCollaborationMode = true
    child.omitPlanExecutionModel = true
    child.rolloutTexts.set(FIXED_THREAD_IDS[3], [
      JSON.stringify({ type: 'event_msg', payload: { type: 'task_started', collaboration_mode_kind: 'plan' } }),
      JSON.stringify({ type: 'event_msg', payload: { type: 'item_completed', item: { type: 'Plan', text: 'private plan body' } } })
    ].join('\n'))
    const context = loadCodexBridge(child)
    const kernel = context.platform.companionKernel
    kernel.attach({ enabled: true, providers: { codex: true, claude: false } })
    await waitForColdInventory(() => expect(kernel.getLatest().tasks.find((value: Record<string, any>) => value.displayName === '跨端未知')?.capabilities.executePlan).toBe(true))
    const task = kernel.getLatest().tasks.find((value: Record<string, any>) => value.displayName === '跨端未知')
    const intent = { action: 'execute-plan', key: task.key, planLifecycleRevision: task.planLifecycleRevision }
    await expect(kernel.dispatch(intent)).resolves.toMatchObject({ outcome: 'failed', errorCode: 'execution-settings-unavailable' })
    expect(child.writes.filter((frame) => frame.method === 'collaborationMode/list')).toHaveLength(1)
    expect(child.writes.filter((frame) => frame.method === 'thread/resume')).toEqual([
      expect.objectContaining({ params: { threadId: FIXED_THREAD_IDS[3], excludeTurns: true } })
    ])
    expect(child.writes.filter((frame) => frame.method === 'turn/start')).toHaveLength(0)
    expect(kernel.getLatest().tasks.find((value: Record<string, any>) => value.key === task.key))
      .toMatchObject({ phase: 'completed', planReady: true, planLifecycleRevision: task.planLifecycleRevision })
    expect(JSON.stringify(kernel.getLatest())).not.toContain('请按已完成的 Plan 开始执行。')
    expect(JSON.stringify(context.diagnosticEvents)).not.toContain('请按已完成的 Plan 开始执行。')
    context.triggerPluginOut(true)
  })

  it('renews an expired Plan alias for the exact task key before executing', async () => {
    const child = new FakeCodexProcess()
    child.supportsDefaultCollaborationMode = true
    child.rolloutTexts.set(FIXED_THREAD_IDS[3], [
      JSON.stringify({ type: 'event_msg', payload: { type: 'task_started', collaboration_mode_kind: 'plan' } }),
      JSON.stringify({ type: 'event_msg', payload: { type: 'item_completed', item: { type: 'Plan', text: 'private plan body' } } })
    ].join('\n'))
    const context = loadCodexBridge(child)
    const kernel = context.platform.companionKernel
    kernel.attach({ enabled: true, providers: { codex: true, claude: false } })
    await waitForColdInventory(() => expect(kernel.getLatest().tasks.find((value: Record<string, any>) => value.displayName === '跨端未知')?.capabilities.executePlan).toBe(true))
    const task = kernel.getLatest().tasks.find((value: Record<string, any>) => value.displayName === '跨端未知')
    const intent = { action: 'execute-plan', key: task.key, planLifecycleRevision: task.planLifecycleRevision }
    context.native.expireCompanionCodexAlias(task.key)
    await expect(kernel.dispatch(intent)).resolves.toMatchObject({ outcome: 'executed', key: task.key })
    expect(context.openExternal).toHaveBeenCalledWith(`codex://threads/${FIXED_THREAD_IDS[3]}`)
    expect(child.writes.filter((frame) => frame.method === 'turn/start')).toHaveLength(1)
    context.triggerPluginOut(true)
  })

  it.each([
    ['open', (child: FakeCodexProcess, context: ReturnType<typeof loadCodexBridge>) => context.openExternal.mockRejectedValueOnce(new Error('open failed')), 'open'],
    ['resume', (child: FakeCodexProcess) => { child.failThreadResume = true }, 'resume']
  ])('keeps the Plan ready when the %s execution stage fails', async (_stage, arrange, blockedMethod) => {
    const child = new FakeCodexProcess()
    child.supportsDefaultCollaborationMode = true
    child.rolloutTexts.set(FIXED_THREAD_IDS[3], [
      JSON.stringify({ type: 'event_msg', payload: { type: 'task_started', collaboration_mode_kind: 'plan' } }),
      JSON.stringify({ type: 'event_msg', payload: { type: 'item_completed', item: { type: 'Plan', text: 'private plan body' } } })
    ].join('\n'))
    const context = loadCodexBridge(child)
    arrange(child, context)
    const kernel = context.platform.companionKernel
    kernel.attach({ enabled: true, providers: { codex: true, claude: false } })
    await waitForColdInventory(() => expect(kernel.getLatest().tasks.find((value: Record<string, any>) => value.displayName === '跨端未知')?.capabilities.executePlan).toBe(true))
    const task = kernel.getLatest().tasks.find((value: Record<string, any>) => value.displayName === '跨端未知')
    const intent = { action: 'execute-plan', key: task.key, planLifecycleRevision: task.planLifecycleRevision }
    await expect(kernel.dispatch(intent)).resolves.toMatchObject({ outcome: 'failed' })
    expect(kernel.getLatest().tasks.find((value: Record<string, any>) => value.key === task.key)).toMatchObject({ planReady: true })
    if (blockedMethod === 'open') expect(child.writes.filter((frame) => frame.method === 'thread/resume')).toHaveLength(0)
    if (blockedMethod === 'resume') expect(child.writes.filter((frame) => frame.method === 'turn/start' && frame.params?.collaborationMode)).toHaveLength(0)
    context.triggerPluginOut(true)
  })

  it('returns indeterminate and never resends when turn/start has no confirmable result', async () => {
    const child = new FakeCodexProcess()
    child.supportsDefaultCollaborationMode = true
    child.invalidExecuteTurnStart = true
    child.rolloutTexts.set(FIXED_THREAD_IDS[3], [
      JSON.stringify({ type: 'event_msg', payload: { type: 'task_started', collaboration_mode_kind: 'plan' } }),
      JSON.stringify({ type: 'event_msg', payload: { type: 'item_completed', item: { type: 'Plan', text: 'private plan body' } } })
    ].join('\n'))
    const context = loadCodexBridge(child)
    const kernel = context.platform.companionKernel
    kernel.attach({ enabled: true, providers: { codex: true, claude: false } })
    await waitForColdInventory(() => expect(kernel.getLatest().tasks.find((value: Record<string, any>) => value.displayName === '跨端未知')?.capabilities.executePlan).toBe(true))
    const task = kernel.getLatest().tasks.find((value: Record<string, any>) => value.displayName === '跨端未知')
    const intent = { action: 'execute-plan', key: task.key, planLifecycleRevision: task.planLifecycleRevision }
    await expect(kernel.dispatch(intent)).resolves.toMatchObject({ outcome: 'indeterminate' })
    expect(child.writes.filter((frame) => frame.method === 'turn/start' && frame.params?.collaborationMode)).toHaveLength(1)
    expect(kernel.getLatest().tasks.find((value: Record<string, any>) => value.key === task.key)).toMatchObject({ planReady: true })
    context.triggerPluginOut(true)
  })

  it('publishes an exact completed Plan item as an artifact without fabricating a waiting interaction', async () => {
    const child = new FakeCodexProcess()
    child.inProgressTurnIds.add(FIXED_THREAD_IDS[1])
    const { bridge } = loadCodexBridge(
      child,
      () => nativeRegistryTextWithUnread([FIXED_THREAD_IDS[1]])
    )
    const baseline = await bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })
    const task = baseline.value.threads.find((thread: Record<string, any>) => thread.name === '运行中')
    const deltas: Array<Record<string, any>> = []
    const stop = bridge.onActivityChanged((delta) => deltas.push(delta))

    child.stdout.emit('data', JSON.stringify({
      method: 'item/completed',
      params: {
        threadId: FIXED_THREAD_IDS[1],
        item: { type: 'Plan', text: 'private plan body' }
      }
    }) + '\n' + JSON.stringify({
      method: 'turn/completed',
      params: {
        threadId: FIXED_THREAD_IDS[1],
        turn: { status: 'completed', startedAt: 1_900_000_000, completedAt: 2_000_000_071 }
      }
    }) + '\n')
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(deltas.at(-1)).toMatchObject({
      entries: [{
        key: task.key,
        status: 'notLoaded',
        activeFlags: [],
        planImplementationOnly: false,
        planReady: true,
        lastTurnStatus: 'completed'
      }]
    })
    expect(JSON.stringify(deltas)).not.toContain('private plan body')
    stop()
    bridge.close()
  })

  it.each([
    { status: 'notLoaded', expected: 'inventory' },
    { status: 'notLoaded', ended: true, expected: 'inventory' },
    { status: 'notLoaded', persistedAbort: true, expected: 'turn-completed' },
    { status: 'idle', expected: 'inventory' }
  ])('requires native terminal proof even for an idle or dated detached interruption ($status, $ended, $persistedAbort)', async (sample) => {
    const target = FIXED_THREAD_IDS[3]
    const startedAt = 1_900_000_000
    const child = new FakeCodexProcess()
    child.statusOverrides.set(target, sample.status)
    child.turnOverrides.set(target, { id: 'current', status: 'interrupted', startedAt,
      ...(sample.ended ? { completedAt: startedAt + 1 } : {}) })
    if (sample.persistedAbort) child.rolloutTexts.set(target, JSON.stringify({
      type: 'event_msg',
      timestamp: new Date((startedAt + 1) * 1000).toISOString(),
      payload: { type: 'turn_aborted', turn_id: 'current', started_at: startedAt }
    }))
    const { bridge } = loadCodexBridge(child)
    try {
      const snapshot = await bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })
      const task = snapshot.value.threads.find((thread: Record<string, any>) => thread.name === '跨端未知')
      expect(task).toMatchObject({ lastTurnStatus: 'interrupted', lastTurnEvidence: sample.expected })
    } finally {
      bridge.close()
    }
  })

  it('projects an interrupted App Server row as waiting-input when its safe rollout has an unresolved request', async () => {
    const child = new FakeCodexProcess()
    child.interruptedTurnIds.add(FIXED_THREAD_IDS[3])
    child.rolloutTexts.set(FIXED_THREAD_IDS[3], JSON.stringify({
      type: 'response_item',
      payload: { type: 'function_call', name: 'request_user_input', call_id: 'pending' }
    }))
    const { bridge } = loadCodexBridge(child)

    const snapshot = await bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })

    expect(snapshot.value.threads.find((thread: Record<string, any>) => thread.name === '跨端未知')).toMatchObject({
      status: 'active',
      activeFlags: ['waitingOnUserInput'],
      statusAuthority: 'persisted-decision',
      lastTurnStatus: 'interrupted'
    })
    expect(JSON.stringify(snapshot)).not.toContain('pending')
    bridge.close()
  })

  it('keeps an unresolved request above an exact interrupted terminal, then lets a newer Turn resume', async () => {
    const child = new FakeCodexProcess()
    child.interruptedTurnIds.add(FIXED_THREAD_IDS[3])
    child.rolloutTexts.set(FIXED_THREAD_IDS[3], JSON.stringify({
      type: 'response_item',
      payload: { type: 'function_call', name: 'request_user_input', call_id: 'pending' }
    }))
    const { bridge } = loadCodexBridge(child)
    const snapshot = await bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })
    const task = snapshot.value.threads.find((thread: Record<string, any>) => thread.name === '跨端未知')

    child.stdout.emit('data', `${JSON.stringify({
      method: 'turn/completed',
      params: {
        threadId: FIXED_THREAD_IDS[3],
        turn: { status: 'interrupted', startedAt: 1_900_000_000 }
      }
    })}\n`)
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect((await bridge.readActivitySnapshot()).value.entries.find((entry: Record<string, any>) => entry.key === task.key)).toMatchObject({
      status: 'active',
      activeFlags: ['waitingOnUserInput'],
      lastTurnStatus: 'interrupted',
      lastTurnEvidence: 'turn-completed'
    })

    child.stdout.emit('data', `${JSON.stringify({
      method: 'turn/started',
      params: {
        threadId: FIXED_THREAD_IDS[3],
        turn: { status: 'inProgress', startedAt: 1_900_000_100 }
      }
    })}\n`)
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect((await bridge.readActivitySnapshot()).value.entries.find((entry: Record<string, any>) => entry.key === task.key)).toMatchObject({
      status: 'active',
      activeFlags: [],
      statusAuthority: 'app-server-live',
      lastTurnStatus: 'inProgress',
      lastTurnEvidence: 'turn-started'
    })
    bridge.close()
  })

  it('clears persisted input-decision authority on an exact newer Turn lifecycle', async () => {
    const child = new FakeCodexProcess()
    child.interruptedTurnIds.add(FIXED_THREAD_IDS[3])
    child.rolloutTexts.set(FIXED_THREAD_IDS[3], JSON.stringify({
      type: 'response_item',
      payload: { type: 'function_call', name: 'request_user_input', call_id: 'pending' }
    }))
    const { bridge } = loadCodexBridge(child)
    const snapshot = await bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })
    const task = snapshot.value.threads.find((thread: Record<string, any>) => thread.name === '跨端未知')

    child.stdout.emit('data', `${JSON.stringify({
      method: 'turn/started',
      params: {
        threadId: FIXED_THREAD_IDS[3],
        turn: { status: 'inProgress', startedAt: 1_900_000_100 }
      }
    })}\n`)
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect((await bridge.readActivitySnapshot()).value.entries.find((entry: Record<string, any>) => entry.key === task.key)).toMatchObject({
      status: 'active',
      activeFlags: [],
      statusAuthority: 'app-server-live',
      lastTurnStatus: 'inProgress',
      lastTurnStartedAt: 1_900_000_100_000
    })

    child.stdout.emit('data', `${JSON.stringify({
      method: 'turn/completed',
      params: {
        threadId: FIXED_THREAD_IDS[3],
        turn: { status: 'completed', startedAt: 1_900_000_100, completedAt: 1_900_000_120 }
      }
    })}\n`)
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect((await bridge.readActivitySnapshot()).value.entries.find((entry: Record<string, any>) => entry.key === task.key)).toMatchObject({
      status: 'notLoaded',
      activeFlags: [],
      planImplementationOnly: false,
      statusAuthority: 'connector',
      lastTurnStatus: 'completed',
      lastTurnStartedAt: 1_900_000_100_000
    })
    bridge.close()
  })

  describe('exec request_user_input', () => {
    const id = FIXED_THREAD_IDS[3]
    const key = crypto.createHash('sha256').update(id).digest('hex').slice(0, 32)
    const turnId = 'turn-' + id
    const startedAt = 1_900_000_000
    const callId = 'call_qa_question'
    const input = '// @exec: {"yield_time_ms": 1000}\n'
      + 'text(await tools.message_user__request_user_input({questions:[{header:"test",id:"q",question:"choose",'
      + 'options:[{label:"a",description:"one"},{label:"b",description:"two"}]}]}))\n'
    const line = (seconds: number, type: string, payload: object) =>
      JSON.stringify({ timestamp: new Date((startedAt + seconds) * 1000).toISOString(), type, payload }) + '\n'
    const start = line(0, 'event_msg', { type: 'task_started', turn_id: turnId, started_at: startedAt })
    // The completed exec record can still be waiting. Neither response has a top-level turn_id.
    const scope = { internal_chat_message_metadata_passthrough: { turn_id: turnId } }
    const otherTurn = { internal_chat_message_metadata_passthrough: { turn_id: 'turn-qa-other' } }
    const request = (code = input, metadata: object = scope) => line(1, 'response_item', {
      type: 'custom_tool_call', name: 'exec', status: 'completed', call_id: callId, input: code, ...metadata
    })
    const output = (seconds: number, call_id: string, metadata: object = scope) => line(seconds, 'response_item', {
      type: 'custom_tool_call_output', call_id, output: 'qa-answer-marker', ...metadata
    })
    const answer = (metadata: object = scope) => output(1 + 24 * 60, callId, metadata)

    function attach(tail = '') {
      const child = new FakeCodexProcess()
      child.statusOverrides.set(id, 'active')
      child.inProgressTurnIds.add(id)
      if (tail) child.externalOpenRolloutIds.add(id)
      let text = start + tail
      child.rolloutTexts.set(id, text)
      const { bridge, native, platform, triggerRolloutRecoveryCheck } = loadCodexBridge(child)
      const kernel = platform.companionKernel
      const byKey = (rows: Record<string, any>[]) => rows.find(row => row.key === key)
      const current = () => byKey(kernel.getPackage().tasks)
      const changes: Record<string, any>[] = []
      const stop = bridge.onActivityChanged(delta => {
        const entry = byKey(delta.entries)
        if (entry) changes.push(entry)
      })
      kernel.attach({ enabled: true, providers: { codex: true, claude: false } })
      return {
        child, native, current, changes,
        openCount: () => kernel.diagnostics().openInteractionCount,
        activity: async () => byKey((await bridge.readActivitySnapshot({ phaseOnly: true })).value.entries),
        append(row: string) {
          text += row
          child.rolloutTexts.set(id, text)
          triggerRolloutRecoveryCheck(id)
        },
        close() {
          stop()
          bridge.close()
        }
      }
    }

    it.each([
      { scenario: 'an unanswered call', tail: request(), waiting: true },
      { scenario: 'a long unanswered call', tail: request(input.replace('one', 'x'.repeat(5000))), waiting: true },
      { scenario: 'a foreign Turn call', tail: request(input, otherTurn), waiting: false },
      { scenario: 'an already answered call', tail: request() + answer(), waiting: false },
      { scenario: 'a quoted example', tail: request('text(' + JSON.stringify(input) + ')'), waiting: false },
      { scenario: 'a commented example', tail: request('/*\n' + input + '*/\ntext("example")'), waiting: false }
    ])('projects $scenario on cold attach to a live rollout', async ({ tail, waiting }) => {
      const view = attach(tail)
      try {
        await waitForColdInventory(() => expect(view.current()).toMatchObject({
          phase: waiting ? 'waiting-input' : 'running', freshness: 'fresh'
        }))
        const entry = await view.activity()
        expect(entry).toMatchObject({
          status: 'active', lastTurnStatus: 'inProgress',
          activeFlags: waiting ? ['waitingOnUserInput'] : []
        })
        if (waiting) {
          expect(entry).toMatchObject({ statusAuthority: 'persisted-decision', waitingSince: (startedAt + 1) * 1000 })
          view.append(answer())
          expect(view.current()?.phase).toBe('running')
          expect(await view.activity()).toMatchObject({ status: 'active', activeFlags: [] })
        } else {
          expect(entry).not.toHaveProperty('waitingSince')
          for (const change of view.changes) expect(change.activeFlags).not.toContain('waitingOnUserInput')
        }
      } finally { view.close() }
    })

    it.each(['exec', 'direct', 'with approval', 'approval only', 'approval with unrelated output', 'approval first'])('matches the reply after a late native flag (%s)', async mode => {
      const view = attach()
      const notify = (method: string, params: object) => view.child.stdout.emit('data',
        JSON.stringify({ method, params: { threadId: id, ...params } }) + '\n')
      const direct = mode === 'direct'
      const approval = mode.includes('approval')
      try {
        await waitForColdInventory(() => expect(view.current()).toBeDefined())
        notify('turn/started', { turn: { id: turnId, status: 'inProgress', startedAt } })
        await vi.waitFor(() => expect(view.current()?.phase).toBe('running'))
        await vi.waitFor(() => expect(view.native.companionHostReconciliationPending()).toBe(false))
        if (mode === 'approval first') {
          notify('thread/status/changed', { status: { type: 'active', activeFlags: ['waitingOnApproval'] } })
          expect(view.current()?.phase).toBe('waiting-approval')
        }
        view.append(direct ? line(1, 'response_item', {
          type: 'function_call', name: 'request_user_input', call_id: callId, turn_id: turnId
        }) : request())
        if (mode !== 'approval first') {
          expect(view.current()?.phase).toBe('waiting-input')
          const flags = mode === 'approval only' ? [] : ['waitingOnUserInput']
          if (approval) flags.push('waitingOnApproval')
          notify('thread/status/changed', { status: { type: 'active', activeFlags: flags } })
        } else {
          expect((await view.activity())?.activeFlags).toEqual(expect.arrayContaining(['waitingOnApproval', 'waitingOnUserInput']))
        }
        expect(view.current()?.phase).toBe(approval ? 'waiting-approval' : 'waiting-input')
        if (mode === 'approval with unrelated output') {
          view.append(output(60, 'unrelated'))
          expect(view.current()?.phase).toBe('waiting-approval')
          expect((await view.activity())?.activeFlags).toContain('waitingOnApproval')
        }
        // Check the package before a poll or a later empty notification can rescue the edge.
        view.append(direct ? line(1441, 'response_item', {
          type: 'function_call_output', call_id: callId, turn_id: turnId, output: 'ok'
        }) : answer())
        expect({ phase: view.current()?.phase, remaining: (await view.activity())?.activeFlags })
          .toEqual({ phase: approval ? 'waiting-approval' : 'running', remaining: approval ? ['waitingOnApproval'] : [] })
        if (approval) {
          notify('thread/status/changed', { status: { type: 'active', activeFlags: [] } })
          await vi.waitFor(() => expect(view.current()?.phase).toBe('running'))
        }
      } finally { view.close() }
    })

    it('keeps a second open exec question when the first reply arrives', async () => {
      const view = attach()
      try {
        await waitForColdInventory(() => expect(view.current()).toBeDefined())
        view.child.stdout.emit('data', JSON.stringify({ method: 'turn/started', params: {
          threadId: id, turn: { id: turnId, status: 'inProgress', startedAt }
        } }) + '\n')
        await vi.waitFor(() => expect(view.current()?.phase).toBe('running'))
        await vi.waitFor(() => expect(view.native.companionHostReconciliationPending()).toBe(false))
        view.append(request())
        expect(view.current()?.phase).toBe('waiting-input')
        const single = view.openCount()
        const second = 'call_qa_next'
        view.append(line(3, 'response_item', {
          type: 'custom_tool_call', name: 'exec', status: 'completed', input, call_id: second, ...scope
        }))
        expect(view.openCount()).toBe(single + 1)
        view.append(output(30, callId))
        expect(view.openCount()).toBe(single)
        expect(view.current()?.phase).toBe('waiting-input')
        expect((await view.activity())?.activeFlags).toEqual(['waitingOnUserInput'])
        view.append(output(31, callId))
        expect(view.current()?.phase).toBe('waiting-input')
        view.append(output(32, second))
        expect(view.current()?.phase).toBe('running')
        expect((await view.activity())?.activeFlags).toEqual([])
      } finally { view.close() }
    })

    async function withCurrentTurn(check: (v: ReturnType<typeof attach>, emit: (method: string, data: object, rid?: string | number) => void) => Promise<void>) {
      const view = attach()
      const emit = (method: string, data: object, rid?: string | number) => view.child.stdout.emit('data',
        JSON.stringify({ method, id: rid, params: { threadId: id, ...data } }) + '\n')
      try {
        await waitForColdInventory(() => expect(view.current()).toBeDefined())
        emit('turn/started', { turn: { id: turnId, status: 'inProgress', startedAt } })
        await vi.waitFor(() => expect(view.current()?.phase).toBe('running'))
        await vi.waitFor(() => expect(view.native.companionHostReconciliationPending()).toBe(false))
        await check(view, emit)
      } finally { view.close() }
    }

    it.each(['exec', 'direct'])('keeps the exact pending %s across generic running signals', async mode => {
      await withCurrentTurn(async (view, emit) => {
        const direct = mode === 'direct'
        view.append(direct ? line(1, 'response_item', { type: 'function_call', name: 'request_user_input',
          call_id: callId, turn_id: turnId }) : request())
        expect(view.current()?.phase).toBe('waiting-input')
        emit('thread/status/changed', { status: { type: 'active', activeFlags: [] } })
        expect(view.current()?.phase).toBe('waiting-input')
        expect((await view.activity())?.activeFlags).toEqual(['waitingOnUserInput'])
        emit('turn/started', { turn: { id: turnId, status: 'inProgress', startedAt } })
        expect(view.current()?.phase).toBe('waiting-input')
        expect((await view.activity())?.activeFlags).toEqual(['waitingOnUserInput'])
        view.append(direct ? line(10, 'response_item', { type: 'function_call_output', call_id: callId,
          turn_id: turnId, output: 'ok' }) : answer())
        expect(view.current()?.phase).toBe('running')
      })
    })

    it('keeps both coarse waits independently until each flag leaves', async () => {
      await withCurrentTurn(async (view, emit) => {
        const notify = (...activeFlags: string[]) => emit('thread/status/changed', { status: { type: 'active', activeFlags } })
        const before = view.openCount()
        notify('waitingOnUserInput', 'waitingOnApproval')
        expect(view.current()?.phase).toBe('waiting-approval')
        expect(view.openCount() - before).toBe(2)
        notify('waitingOnApproval', 'waitingOnUserInput')
        expect(view.openCount() - before).toBe(2)
        notify('waitingOnUserInput')
        expect(view.current()?.phase).toBe('waiting-input')
        expect(view.openCount() - before).toBe(1)
        notify()
        expect(view.openCount()).toBe(before)
        expect(view.current()?.phase).toBe('running')
      })
    })

    it('distinguishes concurrent native requests without relying on a desktop socket', async () => {
      await withCurrentTurn(async (view, emit) => {
        const before = view.openCount()
        const ask = 'item/tool/requestUserInput'
        const approval = 'item/permissions/requestApproval'
        const resolve = (requestId: string | number, tid = turnId) =>
          emit('serverRequest/resolved', { requestId, turnId: tid })
        emit(ask, { turnId }, 7)
        emit(ask, { turnId }, 7)
        expect(view.current()?.phase).toBe('waiting-input')
        expect(view.openCount() - before).toBe(1)
        emit(approval, { turnId }, '7')
        emit(approval, { turnId }, 'another')
        expect(view.current()?.phase).toBe('waiting-approval')
        expect(view.openCount() - before).toBe(3)
        resolve(7, 'wrong-turn')
        resolve('unrelated')
        expect(view.openCount() - before).toBe(3)
        resolve('7')
        expect(view.current()?.phase).toBe('waiting-approval')
        expect(view.openCount() - before).toBe(2)
        resolve('another')
        expect(view.current()?.phase).toBe('waiting-input')
        resolve(7)
        expect(view.current()?.phase).toBe('running')
        expect(view.openCount()).toBe(before)
        emit(ask, { turnId }, 7)
        emit('tool/example', { turnId }, 'unknown')
        emit(ask, { turnId: 'earlier' }, 'unrelated')
        expect(view.openCount()).toBe(before)
        expect(JSON.stringify([view.changes, view.current()])).not.toContain('another')
      })
    })

    it('matches the documented resolution without inventing a Turn or mixing reused ids', async () => {
      await withCurrentTurn(async (view, emit) => {
        const ask = 'item/tool/requestUserInput'
        const before = view.openCount()
        const close = (requestId: string) => emit('serverRequest/resolved', { requestId })
        emit(ask, { turnId }, 'first')
        close('first')
        expect(view.openCount()).toBe(before)
        emit(ask, { turnId }, 'reuse')
        expect(view.openCount()).toBe(before + 1)
        const next = 'next-life'
        emit('turn/started', { turn: { id: next, status: 'inProgress', startedAt: startedAt + 50 } })
        expect(view.current()?.phase).toBe('running')
        emit(ask, { turnId: next }, 'reuse')
        expect(view.current()?.phase).toBe('waiting-input')
        close('reuse')
        expect(view.current()?.phase).toBe('waiting-input')
        emit('serverRequest/resolved', { requestId: 'reuse', turnId: next })
        expect(view.openCount()).toBe(before)
      })
    })

    it('does not let a coarse status duplicate or revive an answered native request', async () => {
      await withCurrentTurn(async (view, emit) => {
        const before = view.openCount()
        emit('item/commandExecution/requestApproval', { turnId, itemId: 'cmd' }, 100)
        emit('thread/status/changed', { status: { type: 'active', activeFlags: ['waitingOnApproval'] } })
        expect(view.openCount()).toBe(before + 1)
        emit('serverRequest/resolved', { requestId: 100 })
        expect(view.current()?.phase).toBe('running')
        expect((await view.activity())?.activeFlags).toEqual([])
        emit('item/commandExecution/requestApproval', { turnId, itemId: 'cmd' }, 101)
        expect(view.current()?.phase).toBe('waiting-approval')
        emit('serverRequest/resolved', { requestId: 101 })
        expect(view.openCount()).toBe(before)
      })
    })

    it.each(['execCommandApproval', 'applyPatchApproval', 'mcpServer/elicitation/request'])(
      'binds a live scoped %s without borrowing a caller id', async method => {
        await withCurrentTurn(async (view, emit) => {
          const params = method.startsWith('mcp') ? { turnId: null } : { threadId: undefined, conversationId: id }
          emit(method, { ...params, callId: 'tool' }, 'wire')
          expect(view.current()?.phase).toBe('waiting-approval')
          emit('serverRequest/resolved', { requestId: 'tool' })
          expect(view.current()?.phase).toBe('waiting-approval')
          emit('serverRequest/resolved', { requestId: 'wire' })
          expect(view.current()?.phase).toBe('running')
        })
      })

    it('separates the server owner from a persisted call with the same identifier', async () => {
      await withCurrentTurn(async (view, emit) => {
        const before = view.openCount()
        emit('item/permissions/requestApproval', { turnId }, callId)
        view.append(request())
        expect(view.openCount()).toBe(before + 2)
        expect(view.current()?.phase).toBe('waiting-approval')
        emit('serverRequest/resolved', { requestId: callId })
        expect(view.current()?.phase).toBe('waiting-input')
        view.append(answer())
        expect(view.current()?.phase).toBe('running')
        expect(view.openCount()).toBe(before)
      })
    })

    it('keeps the remaining waiter after each of two kinds of partial answer', async () => {
      await withCurrentTurn(async (view, emit) => {
        const before = view.openCount()
        const notify = (...activeFlags: string[]) => emit('thread/status/changed', { status: { type: 'active', activeFlags } })
        const direct = line(2, 'response_item', { type: 'function_call', name: 'request_user_input', call_id: 'call-two', turn_id: turnId })
        view.append(request() + direct)
        notify('waitingOnApproval', 'waitingOnUserInput')
        expect(view.openCount() - before).toBe(3)
        view.append(output(4, callId))
        expect(view.openCount() - before).toBe(2)
        notify()
        expect(view.current()?.phase).toBe('waiting-input')
        expect(view.openCount() - before).toBe(1)
        view.append(line(5, 'response_item', { type: 'function_call_output', call_id: 'call-two', output: 'ok' }))
        expect(view.current()?.phase).toBe('running')
        view.append(direct)
        expect(view.openCount()).toBe(before)
      })
    })

    it('closes blocking instances on a terminal and ignores a late reply from the old Turn', async () => {
      await withCurrentTurn(async (view, emit) => {
        const before = view.openCount()
        view.append(request())
        emit('item/fileChange/requestApproval', { turnId }, 'confirm')
        expect(view.openCount() - before).toBe(2)
        emit('turn/completed', { turn: { id: turnId, status: 'completed', startedAt, completedAt: startedAt + 2 } })
        expect(view.openCount()).toBe(before)
        const next = 'turn-after-close'
        emit('turn/started', { turn: { id: next, status: 'inProgress', startedAt: startedAt + 4 } })
        emit('item/tool/requestUserInput', { turnId: next }, 'keep')
        view.append(answer())
        expect(view.current()?.phase).toBe('waiting-input')
        emit('serverRequest/resolved', { requestId: 'keep' })
        expect(view.current()?.phase).toBe('running')
      })
    })

    it('accepts only a matching async reply after completion and never reopens a blocking request', async () => {
      await withCurrentTurn(async (view, emit) => {
        const before = view.openCount()
        const ask = 'item/tool/requestUserInput'
        emit(ask, { turnId, isBlocking: false }, 'async-life')
        emit('item/commandExecution/requestApproval', { turnId }, 'block-life')
        expect(view.openCount()).toBe(before + 2)
        emit('turn/completed', { turn: { id: turnId, status: 'completed', startedAt, completedAt: startedAt + 2 } })
        expect(view.openCount()).toBe(before + 1)
        emit(ask, { turnId }, 'too-late')
        emit('serverRequest/resolved', { requestId: 'other' })
        emit('serverRequest/resolved', { requestId: 'block-life' })
        expect(view.openCount()).toBe(before + 1)
        emit('serverRequest/resolved', { requestId: 'async-life' })
        expect(view.openCount()).toBe(before)
        emit('turn/started', { turn: { id: turnId, status: 'inProgress', startedAt } })
        expect((await view.activity())?.activeFlags).not.toContain('waitingOnApproval')
        expect(view.openCount()).toBe(before)
      })
    })

    it('never derives approvals from unrelated RPCs or invalid scopes', async () => {
      await withCurrentTurn(async (view, emit) => {
        const method = 'item/fileChange/requestApproval'
        emit(method, { turnId, threadId: 'wrong' }, 1)
        emit(method, { turnId: 'other' }, 2)
        emit(method, { turnId }, '')
        emit(method, { turnId }, Number.MAX_SAFE_INTEGER + 1)
        emit(method, { turnId })
        emit('item/tool/call', { turnId }, 'dynamic')
        emit('item/autoApprovalReview/started', { turnId }, 'auto')
        emit('account/chatgptAuthTokens/refresh', { turnId }, 3)
        emit('attestation/generate', { turnId }, 4)
        expect(view.current()?.phase).toBe('running')
      })
    })

    it.each(['rollout only', 'native flag first'])('keeps a live wait until the matching custom output (%s)', async source => {
      const view = attach()
      const notify = (method: string, params: object) => view.child.stdout.emit('data',
        JSON.stringify({ method, params: { threadId: id, ...params } }) + '\n')
      try {
        await waitForColdInventory(() => expect(view.current()).toBeDefined())
        notify('turn/started', { turn: { id: turnId, status: 'inProgress', startedAt } })
        await vi.waitFor(() => expect(view.current()?.phase).toBe('running'))
        await vi.waitFor(() => expect(view.native.companionHostReconciliationPending()).toBe(false))
        if (source === 'native flag first') {
          notify('thread/status/changed', { status: { type: 'active', activeFlags: ['waitingOnUserInput'] } })
          await vi.waitFor(() => expect(view.current()?.phase).toBe('waiting-input'))
          expect(view.changes.at(-1)?.activeFlags).toEqual(['waitingOnUserInput'])
        }

        const before = view.changes.length
        const sample = async (row: string) => {
          view.append(row)
          // Sample publication before a read can recover a missed watcher callback.
          const phase = view.current()?.phase
          const entry = await view.activity()
          return { phase, flags: entry?.activeFlags, waitingSince: entry?.waitingSince }
        }
        // Also cover the unscoped form where only task_started identifies the Turn.
        const metadata = source === 'native flag first' ? scope : {}
        const opened = await sample(request(input, metadata))
        const unrelated = await sample(output(60, 'call_qa_other', metadata))
        const foreign = await sample(output(120, callId, otherTurn))
        const beforeAnswer = view.changes.length
        const resumed = await sample(answer(metadata))
        const waiting = { phase: 'waiting-input', flags: ['waitingOnUserInput'], waitingSince: (startedAt + 1) * 1000 }
        expect({ opened, unrelated, foreign, resumed }).toEqual({
          opened: waiting, unrelated: waiting, foreign: waiting, resumed: { phase: 'running', flags: [], waitingSince: undefined }
        })
        const pending = view.changes.slice(before, beforeAnswer)
        if (source === 'rollout only') expect(pending.length).toBeGreaterThan(0)
        for (const entry of pending) expect(entry.activeFlags).toEqual(['waitingOnUserInput'])
        expect(view.changes.slice(beforeAnswer)).toContainEqual(expect.objectContaining({ status: 'active', activeFlags: [] }))
        expect(JSON.stringify([view.changes, view.current()])).not.toMatch(/call_qa_|message_user__request_user_input|qa-answer-marker/)
      } finally { view.close() }
    })
  })

  it.each(['file', 'stdio'])('keeps every incremental request edge after a %s start without repaging on duplicate stat notifications', async (source) => {
    const child = new FakeCodexProcess()
    const id = FIXED_THREAD_IDS[3]
    child.statusOverrides.set(id, 'active')
    child.inProgressTurnIds.add(id)
    const turn_id = 'turn-' + id
    const startedAt = source === 'file' ? 1_900_000_100 : 1_900_000_000
    let text = JSON.stringify({ timestamp: new Date(startedAt * 1000).toISOString(), type: 'event_msg',
      payload: { type: 'task_started', turn_id, started_at: startedAt } }) + '\n'
    child.rolloutTexts.set(id, source === 'file' ? JSON.stringify({ type: 'turn_context', payload: { id: 'seed' } }) : text)
    const context = loadCodexBridge(child)
    const { bridge, triggerRolloutRecoveryCheck } = context
    const key = crypto.createHash('sha256').update(id).digest('hex').slice(0, 32)
    const kernel = context.platform.companionKernel
    kernel.attach({ enabled: true, providers: { codex: true, claude: false } })
    const current = () => kernel.getPackage().tasks.find((entry: Record<string, any>) => entry.key === key)
    const pages = () => child.writes.filter((r) => r.method === 'thread/list').length
    await waitForColdInventory(() => expect(current()).toMatchObject({ phase: 'unknown', freshness: 'verifying' }))
    if (source === 'file') {
      child.rolloutTexts.set(id, text)
      triggerRolloutRecoveryCheck(id)
    } else {
      child.stdout.emit('data', JSON.stringify({
        method: 'turn/started', params: { threadId: id, turn: { id: turn_id, status: 'inProgress', startedAt } }
      }) + '\n')
    }
    await vi.waitFor(() => expect(current()?.phase).toBe('running'))
    await vi.waitFor(() => expect(context.native.companionHostReconciliationPending()).toBe(false))
    const start = pages()
    try {
      for (let edge = 0; edge < 40; edge++) {
        const open = edge % 2 === 0
        const call_id = 'edge-' + Math.floor(edge / 2)
        const payload = open ? { type: 'function_call', name: 'request_user_input', call_id }
          : { type: 'function_call_output', call_id, output: 'ok' }
        text += JSON.stringify({ timestamp: new Date((startedAt + edge + 1) * 1000).toISOString(), type: 'response_item', payload: { ...payload, turn_id } }) + '\n'
        child.rolloutTexts.set(id, text)
        triggerRolloutRecoveryCheck(id)
        const phase = open ? 'waiting-input' : 'running'
        await vi.waitFor(() => expect(current()?.phase, 'edge ' + edge).toBe(phase), { timeout: 1000, interval: 5 })
        for (let repeat = 0; repeat < 25; repeat++) triggerRolloutRecoveryCheck(id)
        expect(current()?.phase, 'edge ' + edge).toBe(phase)
      }
      expect(pages()).toBe(start)
    } finally { bridge.close() }
  })

  it('recovers both rollout waiting edges through the Host stat watcher when the file callback is dropped', async () => {
    const child = new FakeCodexProcess()
    child.interruptedTurnIds.add(FIXED_THREAD_IDS[3])
    child.rolloutTexts.set(FIXED_THREAD_IDS[3], JSON.stringify({
      type: 'response_item',
      payload: { type: 'function_call', name: 'exec', call_id: 'baseline' }
    }))
    const { bridge, registryReads, triggerRolloutRecoveryCheck } = loadCodexBridge(child)
    const snapshot = await bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })
    const task = snapshot.value.threads.find((thread: Record<string, any>) => thread.name === '跨端未知')
    const inventoryReads = child.writes.filter((frame) => frame.method === 'thread/list').length
    const latestTurnReads = child.writes.filter((frame) => frame.method === 'thread/turns/list').length
    const unreadReads = registryReads.length
    const request = JSON.stringify({
      type: 'response_item',
      payload: { type: 'function_call', name: 'request_user_input', call_id: 'pending-edge' }
    })
    const output = JSON.stringify({
      type: 'response_item',
      payload: { type: 'function_call_output', call_id: 'pending-edge', output: 'private answer' }
    })

    const deltas: Array<Record<string, any>> = []
    const stop = bridge.onActivityChanged((delta: Record<string, any>) => deltas.push(delta))

    // Deliberately do not invoke the directory callback. The process-owned
    // StatWatcher is the bounded 1s recovery path and runs without Renderer.
    child.rolloutTexts.set(FIXED_THREAD_IDS[3], request)
    triggerRolloutRecoveryCheck(FIXED_THREAD_IDS[3])
    expect(deltas.at(-1)?.entries.find((entry: Record<string, any>) => entry.key === task.key)).toMatchObject({
      status: 'active',
      activeFlags: ['waitingOnUserInput'],
      statusAuthority: 'persisted-decision'
    })

    child.rolloutTexts.set(FIXED_THREAD_IDS[3], `${request}\n${output}`)
    triggerRolloutRecoveryCheck(FIXED_THREAD_IDS[3])
    expect(deltas.at(-1)?.entries.find((entry: Record<string, any>) => entry.key === task.key)).toMatchObject({
      status: 'active',
      activeFlags: [],
      statusAuthority: 'app-server-live'
    })
    expect(child.writes.filter((frame) => frame.method === 'thread/list')).toHaveLength(inventoryReads)
    expect(child.writes.filter((frame) => frame.method === 'thread/turns/list')).toHaveLength(latestTurnReads)
    expect(registryReads).toHaveLength(unreadReads)
    expect(JSON.stringify(deltas)).not.toContain('private answer')
    stop()
    bridge.close()
  })

  it('applies rollout resume before refollow verification even while the current Desktop owner replays its old waiting shadow', async () => {
    const child = new FakeCodexProcess()
    child.interruptedTurnIds.add(FIXED_THREAD_IDS[3])
    const request = JSON.stringify({
      type: 'response_item',
      payload: { type: 'function_call', name: 'request_user_input', call_id: 'current-owner-pending' }
    })
    const output = JSON.stringify({
      type: 'response_item',
      payload: { type: 'function_call_output', call_id: 'current-owner-pending', output: 'private answer' }
    })
    child.rolloutTexts.set(FIXED_THREAD_IDS[3], request)
    const desktopSocket = new FakeCodexDesktopSocket()
    desktopSocket.waitingInputSnapshotThreadIds.clear()
    desktopSocket.waitingInputSnapshotThreadIds.add(FIXED_THREAD_IDS[3])
    const { bridge } = loadCodexBridge(child, () => nativeRegistryText(), desktopSocket)
    const snapshot = await bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })
    await new Promise((resolve) => setTimeout(resolve, 0))
    const task = snapshot.value.threads.find((thread: Record<string, any>) => thread.name === '跨端未知')
    expect((await bridge.readActivitySnapshot()).value.entries.find((entry: Record<string, any>) => entry.key === task.key)).toMatchObject({
      status: 'active',
      activeFlags: ['waitingOnUserInput'],
      statusAuthority: 'desktop-live'
    })

    child.rolloutTexts.set(FIXED_THREAD_IDS[3], `${request}\n${output}`)
    const resumed = await bridge.readActivitySnapshot({ phaseOnly: true })
    expect(resumed.value.entries.find((entry: Record<string, any>) => entry.key === task.key)).toMatchObject({
      status: 'active',
      activeFlags: []
    })

    await new Promise((resolve) => setTimeout(resolve, 0))
    await new Promise((resolve) => setTimeout(resolve, 0))
    const replayed = await bridge.readActivitySnapshot({ phaseOnly: true })
    expect(replayed.value.entries.find((entry: Record<string, any>) => entry.key === task.key)).toMatchObject({
      status: 'active',
      activeFlags: []
    })
    expect(JSON.stringify(replayed)).not.toContain('private answer')
    bridge.close()
  })

  it('resolves the complete parent activity priority table through one pure reducer', () => {
    const { bridge, native } = loadCodexBridge(new FakeCodexProcess())
    const cases = [
      {
        name: 'own status fallback',
        own: { status: 'notLoaded', activeFlags: [] },
        children: [],
        options: {},
        expected: { status: 'notLoaded', activeFlags: [], hasActive: false, hasSystemError: false, appServerActive: false, desktopActiveSince: 0 }
      },
      {
        name: 'main active',
        own: { status: 'active', activeFlags: [], desktopActiveSince: 1_900_000_008_000 },
        children: [],
        options: {},
        expected: { status: 'active', activeFlags: [], hasActive: true, appServerActive: false, desktopActiveSince: 1_900_000_008_000 }
      },
      {
        name: 'child input wins system error',
        own: { status: 'idle', activeFlags: [] },
        children: [
          { status: 'systemError', activeFlags: [] },
          { status: 'active', activeFlags: ['waitingOnUserInput'], desktopActiveSince: 1_900_000_010_000 }
        ],
        options: {},
        expected: { status: 'active', activeFlags: ['waitingOnUserInput'], hasInput: true, hasSystemError: true, appServerActive: false, desktopActiveSince: 1_900_000_010_000 }
      },
      {
        name: 'plan-only child keeps the privacy-safe subtype',
        own: { status: 'active', activeFlags: [] },
        children: [{ status: 'active', activeFlags: ['waitingOnUserInput'], planImplementationOnly: true }],
        options: {},
        expected: { status: 'active', activeFlags: ['waitingOnUserInput'], planImplementationOnly: true, hasInput: true, appServerActive: false }
      },
      {
        name: 'ordinary waiting child outranks a simultaneous plan subtype',
        own: { status: 'active', activeFlags: ['waitingOnUserInput'], planImplementationOnly: true },
        children: [{ status: 'active', activeFlags: ['waitingOnApproval'] }],
        options: {},
        expected: { status: 'active', planImplementationOnly: false, hasInput: true, hasApproval: true, appServerActive: false }
      },
      {
        name: 'causally newer App Server running ignores a refollowed child waiting epoch',
        own: { status: 'active', activeFlags: [], desktopActiveSince: 1_900_000_012_000 },
        children: [{ status: 'active', activeFlags: ['waitingOnApproval'], desktopActiveSince: 1_900_000_020_000 }],
        options: { appServerActive: true },
        expected: { status: 'active', activeFlags: [], hasApproval: false, appServerActive: true, desktopActiveSince: 0 }
      },
      {
        name: 'child system error',
        own: { status: 'idle', activeFlags: [] },
        children: [{ status: 'systemError', activeFlags: [] }],
        options: {},
        expected: { status: 'systemError', activeFlags: [], hasSystemError: true, appServerActive: false, desktopActiveSince: 0 }
      },
      {
        name: 'app server fallback wins system error',
        own: { status: 'idle', activeFlags: [] },
        children: [{ status: 'systemError', activeFlags: [] }],
        options: { appServerActive: true, connectorActiveFlags: ['waitingOnApproval'] },
        expected: { status: 'active', activeFlags: ['waitingOnApproval'], hasSystemError: true, appServerActive: true, desktopActiveSince: 0 }
      },
      {
        name: 'App Server winner keeps only its authoritative Plan waiting subtype',
        own: { status: 'active', activeFlags: [] },
        children: [{ status: 'active', activeFlags: ['waitingOnApproval'] }],
        options: {
          appServerActive: true,
          connectorActiveFlags: ['waitingOnUserInput'],
          connectorPlanImplementationOnly: true
        },
        expected: {
          status: 'active',
          activeFlags: ['waitingOnUserInput'],
          planImplementationOnly: true,
          hasInput: true,
          hasApproval: false,
          appServerActive: true
        }
      }
    ]

    for (const testCase of cases) {
      const result = JSON.parse(JSON.stringify(native.codexResolveParentActivity(testCase.own, testCase.children, testCase.options)))
      expect(result, testCase.name).toMatchObject(testCase.expected)
    }
    bridge.close()
  })

  it('creates a model-pinned thread through the dedicated bridge and opens only a thread deep link', async () => {
    const child = new FakeCodexProcess()
    const { bridge, openExternal } = loadCodexBridge(child)
    const snapshot = await bridge.readSnapshot({ includeQuota: true, includeConfig: true, includeThreads: true })
    const chats = snapshot.value.projects.find((project: Record<string, unknown>) => project.key === 'chats')
    const prompt = '用语音输入的临时提示词'
    const result = await bridge.createThread({
      target: {
        projectKey: 'chats',
        projectAlias: chats.actionAlias,
        projectName: 'Chats',
        projectKind: 'chats',
        projectFingerprint: snapshot.value.sourceFingerprint
      },
      modelId: 'gpt-5.6-sol',
      contextFingerprint: snapshot.value.newThreadContextFingerprint,
      mode: 'send-and-open',
      selectionKind: 'auto',
      prompt
    })

    expect(result).toMatchObject({
      outcome: 'created',
      modelId: 'gpt-5.6-sol',
      retryAllowed: false,
      handoff: { stage: 'dispatched', nativeVisible: false, confirmsRead: false }
    })
    expect(child.writes.find((frame) => frame.method === 'thread/start')?.params).toMatchObject({
      model: 'gpt-5.6-sol',
      allowProviderModelFallback: false,
      ephemeral: false
    })
    expect(child.writes.find((frame) => frame.method === 'turn/start')?.params).toEqual({
      threadId: child.createdThreadId,
      input: [{ type: 'text', text: prompt }]
    })
    expect(openExternal).toHaveBeenCalledWith(`codex://threads/${child.createdThreadId}`)
    expect(JSON.stringify(result)).not.toContain(prompt)
    expect(openExternal.mock.calls.flat().join(' ')).not.toContain(prompt)
    bridge.close()
  })

  it('returns a fresh safe context when the frozen quota/catalog/project fingerprint is stale', async () => {
    const child = new FakeCodexProcess()
    const { bridge } = loadCodexBridge(child)
    const snapshot = await bridge.readSnapshot({ includeQuota: true, includeConfig: true, includeThreads: true })
    const chats = snapshot.value.projects.find((project: Record<string, unknown>) => project.key === 'chats')
    const result = await bridge.createThread({
      target: { projectKey: 'chats', projectAlias: chats.actionAlias, projectName: 'Chats', projectKind: 'chats', projectFingerprint: snapshot.value.sourceFingerprint },
      modelId: 'gpt-5.6-sol',
      contextFingerprint: 'f'.repeat(64),
      mode: 'create-empty',
      selectionKind: 'auto'
    })
    expect(result).toMatchObject({
      outcome: 'stale-selection',
      errorCode: 'selection-stale',
      context: {
        modelCatalog: { status: 'ok', models: expect.arrayContaining([expect.objectContaining({ id: 'gpt-5.6-sol' })]) },
        projectFingerprint: snapshot.value.sourceFingerprint
      }
    })
    expect(JSON.stringify(result.context)).not.toContain('/tmp')
    expect(child.writes.some((frame) => frame.method === 'thread/start')).toBe(false)
    bridge.close()
  })

  it('cleans a zero-turn thread after first-turn failure and stops retry when cleanup cannot be confirmed', async () => {
    const child = new FakeCodexProcess()
    const { bridge } = loadCodexBridge(child)
    const snapshot = await bridge.readSnapshot({ includeQuota: true, includeConfig: true, includeThreads: true })
    const chats = snapshot.value.projects.find((project: Record<string, unknown>) => project.key === 'chats')
    const request = {
      target: { projectKey: 'chats', projectAlias: chats.actionAlias, projectName: 'Chats', projectKind: 'chats', projectFingerprint: snapshot.value.sourceFingerprint },
      modelId: 'gpt-5.6-sol',
      contextFingerprint: snapshot.value.newThreadContextFingerprint,
      mode: 'send-and-open',
      selectionKind: 'auto',
      prompt: '保留在编辑器内存中的草稿'
    }
    child.failTurnStart = true
    await expect(bridge.createThread(request)).resolves.toMatchObject({ outcome: 'failed', errorCode: 'turn-start-failed', retryAllowed: true })
    expect(child.writes).toContainEqual(expect.objectContaining({ method: 'thread/archive', params: { threadId: child.createdThreadId } }))

    child.failCreateCleanup = true
    await expect(bridge.createThread(request)).resolves.toMatchObject({ outcome: 'failed', errorCode: 'cleanup-failed', retryAllowed: false })
    bridge.close()
  })

  it('keeps a started turn alive when deep-link opening fails and returns a short-lived reopen alias', async () => {
    const child = new FakeCodexProcess()
    const { bridge, openExternal } = loadCodexBridge(child)
    const snapshot = await bridge.readSnapshot({ includeQuota: true, includeConfig: true, includeThreads: true })
    const chats = snapshot.value.projects.find((project: Record<string, unknown>) => project.key === 'chats')
    openExternal.mockRejectedValueOnce(new Error('open failed'))
    const result = await bridge.createThread({
      target: { projectKey: 'chats', projectAlias: chats.actionAlias, projectName: 'Chats', projectKind: 'chats', projectFingerprint: snapshot.value.sourceFingerprint },
      modelId: 'gpt-5.6-sol',
      contextFingerprint: snapshot.value.newThreadContextFingerprint,
      mode: 'send-and-open',
      selectionKind: 'auto',
      prompt: '首轮已经成功启动'
    })
    expect(result).toMatchObject({ outcome: 'reopen-available', errorCode: 'open-failed', reopenAlias: expect.stringMatching(/^ct_/) })
    expect(child.writes.filter((frame) => frame.method === 'thread/archive' && frame.params?.threadId === child.createdThreadId)).toHaveLength(0)
    bridge.close()
  })

  it('uses the desktop bridge watchdog and confirms a payload-less completion with one targeted Turn read', async () => {
    const child = new FakeCodexProcess()
    const { bridge } = loadCodexBridge(child, undefined, null, false, true, null, false, undefined, null, { legacyTransport: true })
    const baseline = await bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })
    expect(baseline).toMatchObject({ ok: true, value: { completeness: 'verified' } })
    const writesBeforeActivity = child.writes.length

    const activity = await bridge.readActivitySnapshot()
    expect(activity).toMatchObject({ ok: true, value: { version: 2, inventoryChanged: false, desktopBridgeState: 'failed' } })
    expect(activity.value.entries).toHaveLength(5)
    expect(child.writes.slice(writesBeforeActivity)).toEqual([])

    const deltas: Array<Record<string, any>> = []
    const stop = bridge.onActivityChanged((delta) => deltas.push(delta))
    child.stdout.emit('data', `${JSON.stringify({ method: 'thread/status/changed', params: { threadId: FIXED_THREAD_IDS[0], status: { type: 'active', activeFlags: [] } } })}\n`)
    expect(deltas.at(-1)).toMatchObject({
      version: 2,
      desktopBridgeState: 'failed',
      inventoryChanged: false,
      entries: [{ key: baseline.value.threads[0].key, status: 'active', activeFlags: [], statusAuthority: 'app-server-live', unreadAuthority: 'unavailable' }]
    })

    const statusReadsBeforeCompletion = child.writes.filter((frame) => frame.method === 'thread/turns/list' && frame.params?.limit === 1).length
    child.stdout.emit('data', `${JSON.stringify({ method: 'turn/completed', params: { threadId: FIXED_THREAD_IDS[0] } })}\n`)
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(deltas.at(-1)).toMatchObject({
      inventoryChanged: false,
      entries: [{
        key: baseline.value.threads[0].key,
        lastTurnStatus: 'completed',
        lastTurnEvidence: 'turn-completed'
      }]
    })
    expect(child.writes.filter((frame) => frame.method === 'thread/turns/list' && frame.params?.limit === 1)).toHaveLength(statusReadsBeforeCompletion + 1)
    stop()
    bridge.close()
  })

  it('retries a payload-less exact completion after 25ms instead of waiting for full inventory', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(2_000_000_100_000)
    try {
      const child = new FakeCodexProcess()
      child.inProgressTurnIds.add(FIXED_THREAD_IDS[1])
      const { bridge } = loadCodexBridge(child)
      const baseline = await readInventoryWithFakeTimers({ bridge })
      const task = baseline.value.threads[1]
      const deltas: Array<Record<string, any>> = []
      const stop = bridge.onActivityChanged((delta) => deltas.push(delta))
      const targetedReads = () => child.writes.filter((frame) => frame.method === 'thread/turns/list'
        && frame.params?.limit === 1
        && frame.params?.threadId === FIXED_THREAD_IDS[1]).length
      const fullReadsBefore = child.writes.filter((frame) => frame.method === 'thread/list').length
      const readsBefore = targetedReads()

      child.stdout.emit('data', `${JSON.stringify({ method: 'turn/completed', params: { threadId: FIXED_THREAD_IDS[1] } })}\n`)
      await vi.advanceTimersByTimeAsync(0)
      expect(targetedReads()).toBe(readsBefore + 1)
      expect(deltas.flatMap((delta) => delta.entries || []).some((entry: Record<string, any>) => entry.lastTurnStatus === 'completed')).toBe(false)
      child.inProgressTurnIds.delete(FIXED_THREAD_IDS[1])

      await vi.advanceTimersByTimeAsync(24)
      expect(targetedReads()).toBe(readsBefore + 1)
      await vi.advanceTimersByTimeAsync(1)
      expect(targetedReads()).toBe(readsBefore + 2)
      expect(deltas.at(-1)).toMatchObject({
        inventoryChanged: false,
        entries: [{
          key: task.key,
          lastTurnStatus: 'completed',
          lastTurnEvidence: 'turn-completed'
        }]
      })
      expect(child.writes.filter((frame) => frame.method === 'thread/list')).toHaveLength(fullReadsBefore)
      stop()
      bridge.close()
    } finally {
      vi.useRealTimers()
    }
  })

  it('publishes fresh started and completed Turn notifications immediately without latest-Turn rereads', async () => {
    const child = new FakeCodexProcess()
    const { bridge } = loadCodexBridge(child)
    const baseline = await bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })
    const deltas: Array<Record<string, any>> = []
    const stop = bridge.onActivityChanged((delta) => deltas.push(delta))

    child.stdout.emit('data', `${JSON.stringify({ method: 'thread/status/changed', params: { threadId: FIXED_THREAD_IDS[0], status: { type: 'active', activeFlags: [] } } })}\n`)
    const statusReadsBefore = child.writes.filter((frame) => frame.method === 'thread/turns/list' && frame.params?.limit === 1).length
    child.stdout.emit('data', `${JSON.stringify({
      method: 'turn/started',
      params: {
        threadId: FIXED_THREAD_IDS[0],
        turn: {
          id: 'private-turn-id',
          status: 'inProgress',
          startedAt: 2_000_000_200,
          items: [{ text: 'private started body' }]
        }
      }
    })}\n`)
    expect(deltas.at(-1)).toMatchObject({
      inventoryChanged: false,
      entries: [{
        key: baseline.value.threads[0].key,
        lastTurnStatus: 'inProgress',
        lastTurnStartedAt: 2_000_000_200_000,
        lastTurnEvidence: 'turn-started'
      }]
    })
    child.stdout.emit('data', `${JSON.stringify({
      method: 'turn/completed',
      params: {
        threadId: FIXED_THREAD_IDS[0],
        turn: {
          id: 'private-turn-id',
          status: 'completed',
          startedAt: 2_000_000_200,
          completedAt: 2_000_000_201,
          items: [{ text: 'private completion body' }]
        }
      }
    })}\n`)

    expect(deltas.at(-1)).toMatchObject({
      inventoryChanged: false,
      entries: [{
        key: baseline.value.threads[0].key,
        lastTurnStatus: 'completed',
        lastTurnStartedAt: 2_000_000_200_000,
        lastTurnCompletedAt: 2_000_000_201_000,
        lastTurnEvidence: 'turn-completed'
      }]
    })
    expect(child.writes.filter((frame) => frame.method === 'thread/turns/list' && frame.params?.limit === 1)).toHaveLength(statusReadsBefore)
    expect(JSON.stringify(deltas)).not.toContain(FIXED_THREAD_IDS[0])
    expect(JSON.stringify(deltas)).not.toContain('private-turn-id')
    expect(JSON.stringify(deltas)).not.toContain('private started body')
    expect(JSON.stringify(deltas)).not.toContain('private completion body')
    stop()
    bridge.close()
  })

  it('accepts an exact completed notification without completedAt and uses startedAt as the revision', async () => {
    const child = new FakeCodexProcess()
    child.inProgressTurnIds.add(FIXED_THREAD_IDS[3])
    const { bridge } = loadCodexBridge(child)
    const baseline = await bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })
    const task = baseline.value.threads[3]

    child.stdout.emit('data', `${JSON.stringify({
      method: 'turn/completed',
      params: {
        threadId: FIXED_THREAD_IDS[3],
        turn: { status: 'completed', startedAt: 1_900_000_000 }
      }
    })}\n`)

    const entry = (await bridge.readActivitySnapshot()).value.entries.find((item: Record<string, any>) => item.key === task.key)
    expect(entry).toMatchObject({
      lastTurnStatus: 'completed',
      lastTurnStartedAt: 1_900_000_000_000,
      lastTurnEvidence: 'turn-completed'
    })
    expect(entry).not.toHaveProperty('lastTurnCompletedAt')
    bridge.close()
  })

  it('accepts a same-revision exact completion without completedAt over an unresolved active snapshot', async () => {
    const child = new FakeCodexProcess()
    child.missingTurnCompletedAtIds.add(FIXED_THREAD_IDS[3])
    const desktopSocket = new FakeCodexDesktopSocket()
    desktopSocket.activeSnapshotThreadIds.add(FIXED_THREAD_IDS[3])
    desktopSocket.unreadSnapshotThreadIds.delete(FIXED_THREAD_IDS[3])
    const { bridge } = loadCodexBridge(child, () => nativeRegistryText(), desktopSocket)
    const baseline = await bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })
    await Promise.resolve()
    await Promise.resolve()
    const task = baseline.value.threads[3]

    expect((await bridge.readActivitySnapshot()).value.entries.find((entry: Record<string, any>) => entry.key === task.key)).toMatchObject({
      status: 'active',
      lastTurnStatus: 'completed',
      lastTurnStartedAt: 1_900_000_000_000,
      lastTurnEvidence: 'inventory'
    })

    child.stdout.emit('data', `${JSON.stringify({
      method: 'turn/completed',
      params: {
        threadId: FIXED_THREAD_IDS[3],
        turn: { status: 'completed', startedAt: 1_900_000_000 }
      }
    })}\n`)
    await Promise.resolve()

    const completed = (await bridge.readActivitySnapshot()).value.entries.find((entry: Record<string, any>) => entry.key === task.key)
    expect(completed).toMatchObject({
      status: 'active',
      lastTurnStatus: 'completed',
      lastTurnStartedAt: 1_900_000_000_000,
      lastTurnEvidence: 'turn-completed'
    })
    expect(completed).not.toHaveProperty('lastTurnCompletedAt')
    bridge.close()
  })

  it('keeps exact completion provenance and the activity sequence across a full inventory rebuild', async () => {
    const child = new FakeCodexProcess()
    child.inProgressTurnIds.add(FIXED_THREAD_IDS[1])
    const { bridge } = loadCodexBridge(child)
    const baseline = await bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })
    const task = baseline.value.threads[1]
    const baselineActivity = await bridge.readActivitySnapshot()
    expect(baseline.value.activityGeneration).toBe(baselineActivity.value.generation)

    child.inProgressTurnIds.delete(FIXED_THREAD_IDS[1])
    child.stdout.emit('data', `${JSON.stringify({
      method: 'turn/completed',
      params: {
        threadId: FIXED_THREAD_IDS[1],
        turn: { status: 'completed', startedAt: 1_900_000_000, completedAt: 2_000_000_071 }
      }
    })}\n`)
    await Promise.resolve()

    const exact = (await bridge.readActivitySnapshot()).value
    expect(exact.generation).toBeGreaterThan(baselineActivity.value.generation)
    expect(exact.entries.find((entry: Record<string, any>) => entry.key === task.key)).toMatchObject({
      lastTurnStatus: 'completed',
      lastTurnEvidence: 'turn-completed'
    })

    const rebuilt = await bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })
    const rebuiltActivity = (await bridge.readActivitySnapshot()).value
    expect(rebuilt.value.activityGeneration).toBe(rebuiltActivity.generation)
    expect(rebuiltActivity.entries.find((entry: Record<string, any>) => entry.key === task.key)).toMatchObject({
      lastTurnStatus: 'completed',
      lastTurnEvidence: 'turn-completed'
    })
    bridge.close()
  })

  it('does not let a full inventory rebuild overwrite exact live inProgress evidence', async () => {
    const child = new FakeCodexProcess()
    child.interruptedTurnIds.add(FIXED_THREAD_IDS[1])
    const context = loadCodexBridge(child)
    const { bridge } = context
    const baseline = await bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })
    const task = baseline.value.threads[1]
    const kernel = seedSingleCodexKernelTask(context, baseline, task)

    child.stdout.emit('data', `${JSON.stringify({
      method: 'turn/started',
      params: {
        threadId: FIXED_THREAD_IDS[1],
        turn: { status: 'inProgress', startedAt: 1_900_000_000 }
      }
    })}\n`)
    await Promise.resolve()
    expect((await bridge.readActivitySnapshot()).value.entries.find((entry: Record<string, any>) => entry.key === task.key)).toMatchObject({
      status: 'active',
      statusAuthority: 'app-server-live',
      lastTurnStatus: 'inProgress',
      lastTurnEvidence: 'turn-started'
    })
    expect(kernel.getLatest().tasks.find((candidate: Record<string, any>) => candidate.key === task.key)).toMatchObject({
      phase: 'running'
    })

    const liveGeneration = Number((await bridge.readActivitySnapshot()).value.generation) || 1
    const packageRevisionBeforeStaleReplay = kernel.getLatest().packageRevision
    expect(context.native.applyCodexActivityToCompanionKernel({
      generation: liveGeneration + 1,
      receivedAt: 2_000_000_000_000,
      inventoryChanged: false,
      entries: [{
        key: task.key,
        status: 'idle',
        statusAuthority: 'connector',
        lastTurnStatus: 'interrupted',
        lastTurnEvidence: 'targeted-after-exit',
        lastTurnStartedAt: 1_800_000_000_000,
        idleConfirmed: true
      }]
    })).toBe(true)
    expect(kernel.getLatest().tasks.find((candidate: Record<string, any>) => candidate.key === task.key)).toMatchObject({
      phase: 'running'
    })
    expect(kernel.getLatest().packageRevision).toBe(packageRevisionBeforeStaleReplay)
    expect(context.diagnosticEvents.filter((event) => event.scope === 'task-push' && event.event === 'codex-evidence-v7').at(-1))
      .toMatchObject({ outcome: 'semantic-noop' })

    await bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })
    expect((await bridge.readActivitySnapshot()).value.entries.find((entry: Record<string, any>) => entry.key === task.key)).toMatchObject({
      status: 'active',
      statusAuthority: 'app-server-live',
      lastTurnStatus: 'inProgress',
      lastTurnEvidence: 'turn-started'
    })
    expect(context.native.privateBranchEvidence(FIXED_THREAD_IDS[1])?.branches?.[0]).toMatchObject({
      status: 'active',
      lastTurnStatus: 'inProgress',
      lastTurnEvidence: 'turn-started'
    })
    expect(kernel.getLatest().tasks.find((candidate: Record<string, any>) => candidate.key === task.key)).toMatchObject({
      phase: 'running'
    })
    bridge.close()
  })

  it('retains the anonymous activity mapping while one verified inventory row is quarantined', async () => {
    const child = new FakeCodexProcess()
    const context = loadCodexBridge(child)
    const { bridge } = context
    context.platform.companionKernel.attach({ enabled: true, providers: { codex: true, claude: false } })
    context.triggerPluginEnter(null)
    const baseline = await bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })
    const task = baseline.value.threads[3]

    child.omittedIds.add(FIXED_THREAD_IDS[3])
    const before = child.archivedListReadCount
    context.triggerCodexMembershipChange('sessions')
    await waitForColdInventory(() => expect(child.archivedListReadCount).toBeGreaterThan(before))
    const missing = await bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })
    expect(missing.value.threads.some((thread: Record<string, any>) => thread.key === task.key)).toBe(false)

    child.stdout.emit('data', `${JSON.stringify({
      method: 'thread/status/changed',
      params: { threadId: FIXED_THREAD_IDS[3], status: { type: 'active', activeFlags: [] } }
    })}\n`)
    await Promise.resolve()

    expect((await bridge.readActivitySnapshot()).value.entries.find((entry: Record<string, any>) => entry.key === task.key)).toMatchObject({
      status: 'active',
      statusAuthority: 'app-server-live',
      lastTurnStatus: 'inProgress'
    })
    expect((await bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })).value.threads
      .some((thread: Record<string, any>) => thread.key === task.key)).toBe(false)
    expect((await bridge.readActivitySnapshot()).value.entries.find((entry: Record<string, any>) => entry.key === task.key)).toMatchObject({
      status: 'active',
      statusAuthority: 'app-server-live'
    })
    bridge.close()
  })

  it('settles a same-revision completed active snapshot without requiring completedAt', async () => {
    vi.useFakeTimers()
    try {
      const child = new FakeCodexProcess()
      child.missingTurnCompletedAtIds.add(FIXED_THREAD_IDS[3])
      const desktopSocket = new FakeCodexDesktopSocket()
      desktopSocket.activeSnapshotThreadIds.add(FIXED_THREAD_IDS[3])
      desktopSocket.unreadSnapshotThreadIds.delete(FIXED_THREAD_IDS[3])
      const { bridge } = loadCodexBridge(child, () => nativeRegistryText(), desktopSocket, true)
      const baseline = await readInventoryWithFakeTimers({ bridge })
      await Promise.resolve()
      await Promise.resolve()
      const task = baseline.value.threads[3]

      await vi.advanceTimersByTimeAsync(1_400)

      const completed = (await bridge.readActivitySnapshot()).value.entries.find((entry: Record<string, any>) => entry.key === task.key)
      expect(completed).toMatchObject({
        status: 'idle',
        lastTurnStatus: 'completed',
        lastTurnStartedAt: 1_900_000_000_000,
        lastTurnEvidence: 'snapshot-corroborated'
      })
      expect(completed).not.toHaveProperty('lastTurnCompletedAt')
      bridge.close()
    } finally {
      vi.useRealTimers()
    }
  })

  it('reuses one bounded corroboration cycle across repeated identical active snapshots', async () => {
    vi.useFakeTimers()
    try {
      const child = new FakeCodexProcess()
      child.missingTurnCompletedAtIds.add(FIXED_THREAD_IDS[3])
      const desktopSocket = new FakeCodexDesktopSocket()
      desktopSocket.activeSnapshotThreadIds.add(FIXED_THREAD_IDS[3])
      desktopSocket.unreadSnapshotThreadIds.delete(FIXED_THREAD_IDS[3])
      const { bridge } = loadCodexBridge(child, () => nativeRegistryText(), desktopSocket, true)
      const baseline = await readInventoryWithFakeTimers({ bridge })
      await Promise.resolve()
      await Promise.resolve()
      const task = baseline.value.threads[3]
      const repeatActiveSnapshot = () => desktopSocket.push({
        type: 'broadcast',
        method: 'thread-stream-state-changed',
        sourceClientId: 'codex-desktop-owner',
        version: 11,
        params: {
          hostId: 'local',
          conversationId: FIXED_THREAD_IDS[3],
          change: {
            type: 'snapshot',
            revision: 1,
            conversationState: {
              threadRuntimeStatus: { type: 'active', activeFlags: [] },
              resumeState: '',
              hasUnreadTurn: false,
              requests: []
            }
          }
        }
      })

      for (let elapsed = 200; elapsed <= 1_200; elapsed += 200) {
        await vi.advanceTimersByTimeAsync(200)
        repeatActiveSnapshot()
        await Promise.resolve()
        await Promise.resolve()
      }
      await vi.advanceTimersByTimeAsync(200)

      expect((await bridge.readActivitySnapshot()).value.entries.find((entry: Record<string, any>) => entry.key === task.key)).toMatchObject({
        status: 'idle',
        lastTurnStatus: 'completed',
        lastTurnStartedAt: 1_900_000_000_000,
        lastTurnEvidence: 'snapshot-corroborated'
      })
      bridge.close()
    } finally {
      vi.useRealTimers()
    }
  })

  it('does not promote unchanged inventory completion when an active shadow exits', async () => {
    vi.useFakeTimers()
    try {
      const child = new FakeCodexProcess()
      const desktopSocket = new FakeCodexDesktopSocket()
      desktopSocket.activeSnapshotThreadIds.add(FIXED_THREAD_IDS[3])
      desktopSocket.unreadSnapshotThreadIds.delete(FIXED_THREAD_IDS[3])
      const { bridge } = loadCodexBridge(child, () => nativeRegistryText(), desktopSocket, true)
      const baseline = await readInventoryWithFakeTimers({ bridge })
      await Promise.resolve()
      await Promise.resolve()
      const task = baseline.value.threads[3]
      const deltas: Array<Record<string, any>> = []
      const stop = bridge.onActivityChanged((delta) => deltas.push(delta))

      desktopSocket.push({
        type: 'broadcast',
        method: 'thread-stream-state-changed',
        sourceClientId: 'codex-desktop-owner',
        version: 11,
        params: {
          hostId: 'local',
          conversationId: FIXED_THREAD_IDS[3],
          change: {
            type: 'patches',
            baseRevision: 1,
            revision: 2,
            patches: [{ op: 'replace', path: ['threadRuntimeStatus', 'type'], value: 'idle' }]
          }
        }
      })
      await Promise.resolve()
      await Promise.resolve()
      await vi.advanceTimersByTimeAsync(1_400)

      expect((await bridge.readActivitySnapshot()).value.entries.find((entry: Record<string, any>) => entry.key === task.key)).toMatchObject({
        status: 'idle',
        lastTurnStatus: 'completed',
        lastTurnEvidence: 'inventory'
      })
      expect(deltas.flatMap((delta) => delta.entries || [])
        .filter((entry: Record<string, any>) => entry.key === task.key)
        .some((entry: Record<string, any>) => entry.lastTurnEvidence === 'targeted-after-exit')).toBe(false)
      stop()
      bridge.close()
    } finally {
      vi.useRealTimers()
    }
  })

  it('promotes a late native unread write over a stale completion snapshot false', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(2_000_000_300_000)
    try {
      let nativeUnread = false
      const child = new FakeCodexProcess()
      const desktopSocket = new FakeCodexDesktopSocket()
      desktopSocket.unreadSnapshotThreadIds.delete(FIXED_THREAD_IDS[0])
      const { bridge, triggerNativeStateChange } = loadCodexBridge(
        child,
        () => nativeRegistryTextWithUnread(nativeUnread ? [FIXED_THREAD_IDS[0]] : []),
        desktopSocket,
        true
      )
      const baseline = await readInventoryWithFakeTimers({ bridge })
      await Promise.resolve()
      await Promise.resolve()
      const task = baseline.value.threads[0]
      const deltas: Array<Record<string, any>> = []
      const stop = bridge.onActivityChanged((delta) => deltas.push(delta))

      desktopSocket.push({
        type: 'broadcast',
        method: 'thread-stream-state-changed',
        sourceClientId: 'codex-desktop-owner',
        version: 11,
        params: {
          hostId: 'local',
          conversationId: FIXED_THREAD_IDS[0],
          change: {
            type: 'patches',
            baseRevision: 1,
            revision: 2,
            patches: [{ op: 'replace', path: ['hasUnreadTurn'], value: false }]
          }
        }
      })
      await Promise.resolve()

      child.stdout.emit('data', `${JSON.stringify({
        method: 'turn/completed',
        params: {
          threadId: FIXED_THREAD_IDS[0],
          turn: { status: 'completed', startedAt: 2_000_000_200, completedAt: 2_000_000_201 }
        }
      })}\n`)
      await Promise.resolve()
      expect((await bridge.readActivitySnapshot()).value.entries.find((entry: Record<string, any>) => entry.key === task.key)).toMatchObject({
        lastTurnStatus: 'completed',
        hasUnreadTurn: false
      })

      nativeUnread = true
      triggerNativeStateChange()
      await vi.advanceTimersByTimeAsync(0)

      expect(deltas.at(-1)).toMatchObject({
        entries: [{
          key: task.key,
          readStateOnly: true,
          hasUnreadTurn: true,
          unreadAuthority: 'desktop-persisted'
        }]
      })
      expect(deltas.at(-1)?.entries?.[0]).not.toHaveProperty('status')
      stop()
      bridge.close()
    } finally {
      vi.useRealTimers()
    }
  })

  it('treats a Desktop pin mirror change as an inbound pin signal and asks for a tasks-only membership rescan', async () => {
    let pinned = [FIXED_THREAD_IDS[0]]
    const child = new FakeCodexProcess()
    const context = loadCodexBridge(child, () => nativeRegistryTextWithUnread([], pinned))
    context.platform.companionKernel.attach({ enabled: true, providers: { codex: true, claude: false } })
    await context.bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })
    const mirrorEvents = () => context.diagnosticEvents.filter((entry) => entry.scope === 'codex-pin-mirror')
    // The inventory read seeds the baseline without announcing a change.
    expect(mirrorEvents()).toHaveLength(0)

    // Unread-only churn is not a pin signal.
    context.triggerNativeStateChange()
    expect(mirrorEvents()).toHaveLength(0)

    // A Desktop pin (mirror order changes) is: once per change, not per event.
    pinned = [FIXED_THREAD_IDS[1], FIXED_THREAD_IDS[0]]
    context.triggerNativeStateChange()
    context.triggerNativeStateRecoveryCheck()
    expect(mirrorEvents()).toEqual([expect.objectContaining({ event: 'changed', outcome: 'reconciliation-requested' })])

    // A Desktop unpin fires again; a re-read of the same mirror does not.
    pinned = []
    context.triggerNativeStateChange('rename')
    context.triggerNativeStateChange()
    expect(mirrorEvents()).toHaveLength(2)
    context.bridge.close()
  })

  it('recovers missed and atomic native unread writes in Host, rebuilds fs.watch and suppresses 1,000 no-op pushes', async () => {
    let nativeUnread = false
    const child = new FakeCodexProcess()
    const context = loadCodexBridge(
      child,
      () => nativeRegistryTextWithUnread(nativeUnread ? [FIXED_THREAD_IDS[2]] : [])
    )
    const baseline = await context.bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })
    const task = baseline.value.threads[2]
    const deltas: Array<Record<string, any>> = []
    const stop = context.bridge.onActivityChanged((delta: Record<string, any>) => deltas.push(delta))

    expect(context.nativeStateRecoveryInterval()).toBe(1_000)
    expect(context.nativeStateWatcherCount()).toBe(1)
    context.triggerNativeStateWatchError()
    await Promise.resolve()
    expect(context.nativeStateWatcherCount()).toBe(1)
    expect(context.diagnosticEvents).toContainEqual(expect.objectContaining({
      scope: 'codex-unread-watcher',
      event: 'directory-watch',
      outcome: 'failed',
      code: 'watch-error'
    }))

    // The native directory event is deliberately dropped.
    nativeUnread = true
    context.triggerNativeStateRecoveryCheck()
    expect(deltas.at(-1)).toMatchObject({
      entries: [{ key: task.key, readStateOnly: true, hasUnreadTurn: true, unreadAuthority: 'desktop-persisted' }]
    })

    const stableDeltaCount = deltas.length
    for (let index = 0; index < 1_000; index += 1) context.triggerNativeStateRecoveryCheck()
    expect(deltas).toHaveLength(stableDeltaCount)

    // A rename models the atomic replace used by the native state writer.
    nativeUnread = false
    context.triggerNativeStateChange('rename')
    expect(deltas.at(-1)).toMatchObject({
      entries: [{ key: task.key, readStateOnly: true, hasUnreadTurn: false, unreadAuthority: 'desktop-persisted' }]
    })

    stop()
    context.bridge.close()
  })

  it('keeps Codex unread recovery and Float publication live while Main is background-hidden', async () => {
    let nativeUnread = false
    const context = loadCodexBridge(
      new FakeCodexProcess(),
      () => nativeRegistryTextWithUnread(nativeUnread ? [FIXED_THREAD_IDS[2]] : []),
      null,
      true,
      true,
      null,
      true
    )
    const snapshot = await context.bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })
    const task = snapshot.value.threads[2]
    const kernel = context.platform.companionKernel
    kernel.attach({ enabled: true, providers: { codex: true, claude: false }, dynamicTaskWindowHours: 36 })
    await vi.waitFor(() => expect(kernel.getPackage()).toMatchObject({ complete: true }))
    context.platform.float.sync({
      visible: true,
      snapshot: {
        version: 2,
        baseRevision: 1,
        style: 'water',
        expandedFields: ['tasks'],
        conversationInboxEnabled: true,
        quota: {},
        conversations: { ongoing: [], stopped: [], hidden: [], completedUnread: [], completed: [] }
      },
      position: { displayId: 'display-1', edge: 'right' }
    })
    await vi.waitFor(() => expect(context.floatAppliedAt()).toBeGreaterThan(0))
    const baselineRevision = kernel.getPackage().packageRevision
    context.triggerPluginOut(false)

    nativeUnread = true
    context.triggerNativeStateRecoveryCheck()

    await vi.waitFor(() => expect(kernel.getPackage().tasks.find((candidate: Record<string, any>) => candidate.key === task.key))
      .toMatchObject({ phase: 'completed', unread: true }))
    expect(kernel.getPackage().packageRevision).toBe(baselineRevision + 1)
    expect(context.floatSends.some((entry) => entry.channel === 'eypc-float:task-package'
      && Number(entry.payload?.sentRevision) === kernel.getPackage().packageRevision)).toBe(true)
    const stableRevision = kernel.getPackage().packageRevision
    const stableTaskSends = context.floatSends.filter((entry) => entry.channel === 'eypc-float:task-package').length
    for (let index = 0; index < 1_000; index += 1) context.triggerNativeStateRecoveryCheck()
    expect(kernel.getPackage().packageRevision).toBe(stableRevision)
    expect(context.floatSends.filter((entry) => entry.channel === 'eypc-float:task-package')).toHaveLength(stableTaskSends)
    context.triggerPluginOut(true)
  })

  it('forces a latest-Turn terminal reconciliation when persisted unread follows exact active evidence', async () => {
    let nativeUnread = false
    const child = new FakeCodexProcess()
    child.inProgressTurnIds.add(FIXED_THREAD_IDS[1])
    const context = loadCodexBridge(
      child,
      () => nativeRegistryTextWithUnread(nativeUnread ? [FIXED_THREAD_IDS[1]] : []),
      null,
      true
    )
    const snapshot = await context.bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })
    const task = snapshot.value.threads[1]
    const kernel = context.platform.companionKernel
    kernel.attach({ enabled: true, providers: { codex: true, claude: false }, dynamicTaskWindowHours: 36 })
    await vi.waitFor(() => expect(kernel.getPackage()).toMatchObject({ complete: true }))

    child.stdout.emit('data', `${JSON.stringify({
      method: 'turn/started',
      params: {
        threadId: FIXED_THREAD_IDS[1],
        turn: { status: 'inProgress', startedAt: 1_900_000_000 }
      }
    })}\n`)
    await Promise.resolve()
    await vi.waitFor(() => expect(kernel.getPackage().tasks.find((candidate: Record<string, any>) => candidate.key === task.key))
      .toMatchObject({ phase: 'running' }))
    const targetedReadsBefore = child.writes.filter((frame) => frame.method === 'thread/turns/list'
      && frame.params?.limit === 1
      && frame.params?.threadId === FIXED_THREAD_IDS[1]).length

    // The completion event is intentionally missed; only persisted unread
    // changes. Exact active must no longer suppress the targeted Turn read.
    child.inProgressTurnIds.delete(FIXED_THREAD_IDS[1])
    nativeUnread = true
    context.triggerNativeStateRecoveryCheck()

    await vi.waitFor(() => expect(kernel.getPackage().tasks.find((candidate: Record<string, any>) => candidate.key === task.key))
      .toMatchObject({ phase: 'completed', unread: true }))
    expect(child.writes.filter((frame) => frame.method === 'thread/turns/list'
      && frame.params?.limit === 1
      && frame.params?.threadId === FIXED_THREAD_IDS[1])).toHaveLength(targetedReadsBefore + 1)
    expect((await context.bridge.readActivitySnapshot()).value.entries
      .find((entry: Record<string, any>) => entry.key === task.key)).toMatchObject({
      lastTurnStatus: 'completed',
      lastTurnEvidence: 'targeted-after-exit',
      hasUnreadTurn: true,
      unreadAuthority: 'desktop-persisted'
    })
    context.triggerPluginOut(true)
  })

  it('uses a late native unread write to reconcile a stale interrupted Turn without a task switch', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(2_000_000_350_000)
    try {
      let nativeUnread = false
      const child = new FakeCodexProcess()
      child.interruptedTurnIds.add(FIXED_THREAD_IDS[3])
      const desktopSocket = new FakeCodexDesktopSocket()
      desktopSocket.unreadSnapshotThreadIds.delete(FIXED_THREAD_IDS[3])
      const { bridge, triggerNativeStateChange } = loadCodexBridge(
        child,
        () => nativeRegistryTextWithUnread(nativeUnread ? [FIXED_THREAD_IDS[3]] : []),
        desktopSocket,
        true
      )
      const baseline = await readInventoryWithFakeTimers({ bridge })
      await Promise.resolve()
      await Promise.resolve()
      const task = baseline.value.threads[3]
      expect((await bridge.readActivitySnapshot()).value.entries.find((entry: Record<string, any>) => entry.key === task.key)).toMatchObject({
        status: 'idle',
        lastTurnStatus: 'interrupted',
        hasUnreadTurn: false
      })

      const deltas: Array<Record<string, any>> = []
      const stop = bridge.onActivityChanged((delta) => deltas.push(delta))
      const statusReadsBefore = child.writes.filter((frame) => frame.method === 'thread/turns/list' && frame.params?.limit === 1).length
      child.interruptedTurnIds.delete(FIXED_THREAD_IDS[3])
      nativeUnread = true
      triggerNativeStateChange()
      await vi.advanceTimersByTimeAsync(0)
      await Promise.resolve()
      await Promise.resolve()

      expect(child.writes.filter((frame) => frame.method === 'thread/turns/list' && frame.params?.limit === 1).length).toBe(statusReadsBefore + 1)
      expect(deltas).toContainEqual(expect.objectContaining({
        entries: [expect.objectContaining({
          key: task.key,
          hasUnreadTurn: true,
          unreadAuthority: 'desktop-persisted'
        })]
      }))
      const completedEntries = deltas.flatMap((delta) => delta.entries || [])
        .filter((entry: Record<string, any>) => entry.key === task.key && entry.lastTurnStatus === 'completed')
      expect(completedEntries.at(-1)).toMatchObject({
        status: 'idle',
        lastTurnStatus: 'completed',
        lastTurnEvidence: 'targeted-after-exit',
        hasUnreadTurn: true,
        unreadAuthority: 'desktop-persisted'
      })
      expect(JSON.stringify(deltas)).not.toContain(FIXED_THREAD_IDS[3])
      stop()
      bridge.close()
    } finally {
      vi.useRealTimers()
    }
  })

  it('uses an initially true native unread state to wake one bounded Turn verification cycle', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(2_000_000_350_000)
    try {
      const child = new FakeCodexProcess()
      child.interruptedTurnIds.add(FIXED_THREAD_IDS[3])
      let unread = true
      const { bridge, triggerNativeStateChange } = loadCodexBridge(
        child,
        () => nativeRegistryTextWithUnread(unread ? [FIXED_THREAD_IDS[3]] : []),
        null,
        true
      )

      const baseline = await readInventoryWithFakeTimers({ bridge })
      await Promise.resolve()
      await Promise.resolve()

      const targetedReads = () => child.writes.filter((frame) => frame.method === 'thread/turns/list'
        && frame.params?.limit === 1
        && frame.params?.threadId === FIXED_THREAD_IDS[3]).length
      // The successful inventory read already verified the initial unread edge.
      const task = baseline.value.threads.find((row: Record<string, any>) => row.name === '跨端未知')
      expect(task).toMatchObject({
        hasUnreadTurn: true, unreadAuthority: 'desktop-persisted',
        lastTurnStatus: 'interrupted', lastTurnEvidence: 'inventory'
      })
      const current = async () => (await bridge.readActivitySnapshot()).value.entries
        .find((entry: Record<string, any>) => entry.key === task.key)
      await current()
      await current()
      await vi.advanceTimersByTimeAsync(1_001)
      expect(targetedReads()).toBe(1)

      unread = false
      triggerNativeStateChange()
      await vi.advanceTimersByTimeAsync(0)
      expect(await current()).toMatchObject({ hasUnreadTurn: false, lastTurnStatus: 'interrupted' })
      expect(targetedReads()).toBe(1)
      child.interruptedTurnIds.delete(FIXED_THREAD_IDS[3])
      unread = true
      triggerNativeStateChange()
      await vi.advanceTimersByTimeAsync(0)
      expect(await current()).toMatchObject({
        hasUnreadTurn: true, unreadAuthority: 'desktop-persisted',
        lastTurnStatus: 'completed', lastTurnEvidence: 'targeted-after-exit'
      })
      expect(targetedReads()).toBe(2)

      await bridge.readActivitySnapshot()
      await bridge.readActivitySnapshot()
      await Promise.resolve()
      expect(targetedReads()).toBe(2)
      bridge.close()
    } finally {
      vi.useRealTimers()
    }
  })

  it('uses unread true to verify a stale active task without inferring completion from unread', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(2_000_000_375_000)
    try {
      let nativeUnread = false
      const child = new FakeCodexProcess()
      child.inProgressTurnIds.add(FIXED_THREAD_IDS[1])
      const desktopSocket = new FakeCodexDesktopSocket()
      desktopSocket.activeSnapshotThreadIds.add(FIXED_THREAD_IDS[1])
      desktopSocket.unreadSnapshotThreadIds.delete(FIXED_THREAD_IDS[1])
      const { bridge, triggerNativeStateChange } = loadCodexBridge(
        child,
        () => nativeRegistryTextWithUnread(nativeUnread ? [FIXED_THREAD_IDS[1]] : []),
        desktopSocket,
        true
      )
      const baseline = await readInventoryWithFakeTimers({ bridge })
      await Promise.resolve()
      await Promise.resolve()
      const task = baseline.value.threads[1]
      const statusReadsForTask = () => child.writes.filter((frame) => frame.method === 'thread/turns/list'
        && frame.params?.limit === 1
        && frame.params?.threadId === FIXED_THREAD_IDS[1]).length
      const statusReadsBefore = statusReadsForTask()

      child.inProgressTurnIds.delete(FIXED_THREAD_IDS[1])
      nativeUnread = true
      triggerNativeStateChange()
      await vi.advanceTimersByTimeAsync(0)
      await Promise.resolve()
      await Promise.resolve()

      // A later unread edge rechecks the cold inventory+snapshot live epoch
      // once; it must not infer completion from unread alone.
      expect(statusReadsForTask()).toBe(statusReadsBefore + 1)
      expect((await bridge.readActivitySnapshot()).value.entries.find((entry: Record<string, any>) => entry.key === task.key)).toMatchObject({
        status: 'active',
        lastTurnStatus: 'completed',
        lastTurnEvidence: 'targeted-after-exit',
        hasUnreadTurn: true,
        unreadAuthority: 'desktop-persisted'
      })
      bridge.close()
    } finally {
      vi.useRealTimers()
    }
  })

  it('retries corroboration when unread true arrives after an active completed inventory snapshot', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(2_000_000_390_000)
    try {
      let nativeUnread = false
      const child = new FakeCodexProcess()
      const desktopSocket = new FakeCodexDesktopSocket()
      desktopSocket.streamOwnerConnected = false
      desktopSocket.activeSnapshotThreadIds.add(FIXED_THREAD_IDS[3])
      desktopSocket.unreadSnapshotThreadIds.delete(FIXED_THREAD_IDS[3])
      const { bridge, triggerNativeStateChange } = loadCodexBridge(
        child,
        () => nativeRegistryTextWithUnread(nativeUnread ? [FIXED_THREAD_IDS[3]] : []),
        desktopSocket,
        true
      )
      const baseline = await readInventoryWithFakeTimers({ bridge })
      await Promise.resolve()
      await Promise.resolve()
      const task = baseline.value.threads[3]
      child.holdNextLatestTurnRead = true
      desktopSocket.streamOwnerConnected = true
      desktopSocket.push({
        type: 'broadcast',
        method: 'client-status-changed',
        sourceClientId: 'codex-desktop-owner',
        version: 0,
        params: { clientId: 'codex-desktop-owner', status: 'connected' }
      })
      await Promise.resolve()
      await Promise.resolve()
      await Promise.resolve()
      await vi.advanceTimersByTimeAsync(0)
      expect(child.heldLatestTurnReads).toHaveLength(1)

      nativeUnread = true
      triggerNativeStateChange()
      await vi.advanceTimersByTimeAsync(1_400)
      await Promise.resolve()
      await Promise.resolve()

      expect((await bridge.readActivitySnapshot()).value.entries.find((entry: Record<string, any>) => entry.key === task.key)).toMatchObject({
        status: 'idle',
        lastTurnStatus: 'completed',
        lastTurnEvidence: 'snapshot-corroborated',
        hasUnreadTurn: true,
        unreadAuthority: 'desktop-persisted'
      })
      bridge.close()
    } finally {
      vi.useRealTimers()
    }
  })

  it('applies the shared late-unread path to an ordinary active completion', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(2_000_000_400_000)
    try {
      let nativeUnread = false
      const child = new FakeCodexProcess()
      child.inProgressTurnIds.add(FIXED_THREAD_IDS[1])
      const desktopSocket = new FakeCodexDesktopSocket()
      desktopSocket.activeSnapshotThreadIds.add(FIXED_THREAD_IDS[1])
      desktopSocket.unreadSnapshotThreadIds.delete(FIXED_THREAD_IDS[1])
      const { bridge, triggerNativeStateChange } = loadCodexBridge(
        child,
        () => nativeRegistryTextWithUnread(nativeUnread ? [FIXED_THREAD_IDS[1]] : []),
        desktopSocket,
        true
      )
      const baseline = await readInventoryWithFakeTimers({ bridge })
      await Promise.resolve()
      await Promise.resolve()
      const task = baseline.value.threads[1]
      const deltas: Array<Record<string, any>> = []
      const stop = bridge.onActivityChanged((delta) => deltas.push(delta))

      child.inProgressTurnIds.delete(FIXED_THREAD_IDS[1])
      child.stdout.emit('data', `${JSON.stringify({
        method: 'turn/completed',
        params: {
          threadId: FIXED_THREAD_IDS[1],
          turn: { status: 'completed', startedAt: 2_000_000_300, completedAt: 2_000_000_301 }
        }
      })}\n`)
      await Promise.resolve()
      nativeUnread = true
      triggerNativeStateChange()
      await vi.advanceTimersByTimeAsync(0)

      expect(deltas.at(-1)).toMatchObject({
        entries: [{ key: task.key, readStateOnly: true, hasUnreadTurn: true, unreadAuthority: 'desktop-persisted' }]
      })
      expect((await bridge.readActivitySnapshot()).value.entries.find((entry: Record<string, any>) => entry.key === task.key)).toMatchObject({
        lastTurnStatus: 'completed',
        lastTurnEvidence: 'turn-completed',
        hasUnreadTurn: true
      })
      stop()
      bridge.close()
    } finally {
      vi.useRealTimers()
    }
  })

  it('accepts the editor v1 read event without hostId and requires a persisted reread to clear unread', async () => {
    const child = new FakeCodexProcess()
    const desktopSocket = new FakeCodexDesktopSocket()
    desktopSocket.unreadSnapshotThreadIds.add(FIXED_THREAD_IDS[2])
    let unread = true
    const context = loadCodexBridge(
      child,
      () => nativeRegistryTextWithUnread(unread ? [FIXED_THREAD_IDS[2]] : []),
      desktopSocket
    )
    const { bridge } = context
    const baseline = await bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })
    await new Promise((resolve) => setTimeout(resolve, 0))
    const task = baseline.value.threads[2]

    expect((await bridge.readActivitySnapshot()).value.entries.find((entry: Record<string, any>) => entry.key === task.key)).toMatchObject({
      lastTurnStatus: 'completed',
      hasUnreadTurn: true,
      unreadAuthority: 'desktop-persisted'
    })

    const deltas: Array<Record<string, any>> = []
    const stop = bridge.onActivityChanged((delta) => deltas.push(delta))
    const readsBefore = context.registryReads.length
    const clear = () => desktopSocket.push({
      type: 'broadcast',
      method: 'thread-read-state-changed',
      sourceClientId: 'codex-desktop-owner',
      version: 1,
      params: { conversationId: FIXED_THREAD_IDS[2], hasUnreadTurn: false }
    })
    const current = async () => (await bridge.readActivitySnapshot()).value.entries
      .find((entry: Record<string, any>) => entry.key === task.key)
    clear()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(context.diagnosticEvents).toContainEqual(expect.objectContaining({
      event: 'desktop-read-notification', outcome: 'received',
      details: expect.objectContaining({ version: 1, bindingKnown: false, unread: false })
    }))
    expect(context.registryReads.length).toBeGreaterThan(readsBefore)
    expect(deltas.flatMap(delta => delta.entries)).not.toContainEqual(expect.objectContaining({ key: task.key, hasUnreadTurn: false }))
    expect(await current()).toMatchObject({ hasUnreadTurn: true, unreadAuthority: 'desktop-persisted' })
    unread = false
    clear()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(deltas.flatMap(delta => delta.entries)).toContainEqual(expect.objectContaining({
      key: task.key, hasUnreadTurn: false, unreadAuthority: 'desktop-persisted'
    }))
    expect(await current()).toMatchObject({
      lastTurnStatus: 'completed', hasUnreadTurn: false,
      unreadAuthority: 'desktop-persisted'
    })
    expect((await bridge.readActivitySnapshot()).value.desktopBridgeState).toBe('connected')
    stop()
    bridge.close()
  })

  it('lets a current refollow read snapshot clear a stale persisted unread after a missed event', async () => {
    const child = new FakeCodexProcess()
    const desktopSocket = new FakeCodexDesktopSocket()
    desktopSocket.unreadSnapshotThreadIds.delete(FIXED_THREAD_IDS[2])
    const { bridge } = loadCodexBridge(
      child,
      () => nativeRegistryTextWithUnread([FIXED_THREAD_IDS[2]]),
      desktopSocket
    )
    const baseline = await bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })
    await new Promise((resolve) => setTimeout(resolve, 0))
    const task = baseline.value.threads[2]

    expect((await bridge.readActivitySnapshot()).value.entries.find((entry: Record<string, any>) => entry.key === task.key)).toMatchObject({
      lastTurnStatus: 'completed',
      hasUnreadTurn: false,
      unreadAuthority: 'desktop-live'
    })
    bridge.close()
  })

  it('accepts unrevisioned editor v6 stream snapshots and patches without weakening newer versions', async () => {
    const child = new FakeCodexProcess()
    const desktopSocket = new FakeCodexDesktopSocket()
    const { bridge } = loadCodexBridge(child, () => nativeRegistryText(), desktopSocket)
    const baseline = await bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })
    await new Promise((resolve) => setTimeout(resolve, 0))
    const task = baseline.value.threads[1]

    desktopSocket.push({
      type: 'broadcast',
      method: 'thread-stream-state-changed',
      sourceClientId: 'codex-desktop-owner',
      version: 6,
      params: {
        hostId: 'local',
        conversationId: FIXED_THREAD_IDS[1],
        change: {
          type: 'snapshot',
          conversationState: {
            threadRuntimeStatus: { type: 'active', activeFlags: [] },
            requests: [{ type: 'approval', method: 'requestApproval' }],
            hasUnreadTurn: false
          }
        }
      }
    })
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect((await bridge.readActivitySnapshot()).value.entries.find((entry: Record<string, any>) => entry.key === task.key)).toMatchObject({
      status: 'active',
      activeFlags: ['waitingOnApproval'],
      statusAuthority: 'desktop-live'
    })

    desktopSocket.push({
      type: 'broadcast',
      method: 'thread-stream-state-changed',
      sourceClientId: 'codex-desktop-owner',
      version: 6,
      params: {
        hostId: 'local',
        conversationId: FIXED_THREAD_IDS[1],
        change: {
          type: 'patches',
          patches: [
            { op: 'replace', path: ['threadRuntimeStatus'], value: { type: 'idle', activeFlags: [] } },
            { op: 'replace', path: ['requests'], value: [] }
          ]
        }
      }
    })
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect((await bridge.readActivitySnapshot()).value).toMatchObject({ desktopBridgeState: 'connected' })
    expect((await bridge.readActivitySnapshot()).value.entries.find((entry: Record<string, any>) => entry.key === task.key)).toMatchObject({
      status: 'idle',
      activeFlags: [],
      statusAuthority: 'desktop-live'
    })
    bridge.close()
  })

  it('keeps a completed unread task and its known Side Chats unread after deep-link dispatch', async () => {
    const child = new FakeCodexProcess()
    const desktopSocket = new FakeCodexDesktopSocket()
    const parentThreadId = FIXED_THREAD_IDS[2]
    const sideThreadId = 'a2345678-1234-4234-8234-123456789abc'
    desktopSocket.unreadSnapshotThreadIds.add(sideThreadId)
    desktopSocket.sideConversationParents.set(sideThreadId, parentThreadId)
    const { bridge, native, openExternal } = loadCodexBridge(
      child,
      () => nativeRegistryTextWithUnread([sideThreadId]),
      desktopSocket
    )
    const baseline = await bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })
    await new Promise((resolve) => setTimeout(resolve, 0))
    const task = baseline.value.threads[2]

    desktopSocket.push({
      type: 'broadcast',
      method: 'thread-stream-state-changed',
      sourceClientId: 'codex-desktop-owner',
      version: 11,
      params: {
        hostId: 'local',
        conversationId: sideThreadId,
        change: {
          type: 'snapshot',
          revision: 1,
          conversationState: {
            sideConversation: true,
            forkedFromId: parentThreadId,
            threadRuntimeStatus: { type: 'active', activeFlags: [] },
            requests: [],
            hasUnreadTurn: true
          }
        }
      }
    })
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect((await bridge.readActivitySnapshot()).value.entries.find((entry: Record<string, any>) => entry.key === task.key)).toMatchObject({
      hasUnreadTurn: true
    })
    const privateEvidence = native.privateBranchEvidence(parentThreadId)
    expect(privateEvidence?.branches).toEqual(expect.arrayContaining([
      expect.objectContaining({ branchKind: 'main', unreadKnown: true, hasUnreadTurn: false }),
      expect.objectContaining({ branchKind: 'side', unreadKnown: true, hasUnreadTurn: true })
    ]))
    expect(JSON.stringify(privateEvidence)).not.toContain(parentThreadId)
    expect(JSON.stringify(privateEvidence)).not.toContain(sideThreadId)
    const deltas: Array<Record<string, any>> = []
    const stop = bridge.onActivityChanged((delta) => deltas.push(delta))

    openExternal.mockRejectedValueOnce(new Error('open failed'))
    await expect(bridge.openThread(task.actionAlias)).resolves.toMatchObject({ outcome: 'failed' })
    expect((await bridge.readActivitySnapshot()).value.entries.find((entry: Record<string, any>) => entry.key === task.key)).toMatchObject({
      hasUnreadTurn: true
    })

    await expect(bridge.openThread(task.actionAlias)).resolves.toMatchObject({
      outcome: 'dispatched',
      confirmsRead: false,
      handoff: { stage: 'dispatched', nativeVisible: false }
    })
    expect(openExternal).toHaveBeenNthCalledWith(1, `codex://threads/${parentThreadId}`)
    expect(openExternal).toHaveBeenNthCalledWith(2, `codex://threads/${parentThreadId}`)
    expect(openExternal).not.toHaveBeenCalledWith(`codex://threads/${sideThreadId}`)
    expect((await bridge.readActivitySnapshot()).value.entries.find((entry: Record<string, any>) => entry.key === task.key)).toMatchObject({
      hasUnreadTurn: true,
      unreadAuthority: 'desktop-persisted'
    })
    expect(native.openedReadAcknowledgements()).toEqual([])
    expect(deltas).toEqual([])
    stop()
    bridge.close()
  })

  it('keeps a completed task unread after the accepted uTools fallback dispatch and a repeated inventory read', async () => {
    const child = new FakeCodexProcess()
    const threadId = FIXED_THREAD_IDS[2]
    const { bridge, shellOpenExternal } = loadCodexBridge(
      child,
      () => nativeRegistryTextWithUnread([threadId]),
      null,
      false,
      false
    )
    const baseline = await bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })
    const task = baseline.value.threads[2]
    expect(task).toMatchObject({ hasUnreadTurn: true, lastTurnStatus: 'completed' })

    await expect(bridge.openThread(task.actionAlias)).resolves.toMatchObject({ outcome: 'dispatched' })
    expect(shellOpenExternal).toHaveBeenCalledWith(`codex://threads/${threadId}`)
    expect((await bridge.readActivitySnapshot()).value.entries.find((entry: Record<string, any>) => entry.key === task.key)).toMatchObject({
      hasUnreadTurn: true,
      unreadAuthority: 'desktop-persisted'
    })

    const repeated = await bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })
    expect(repeated.value.threads[2]).toMatchObject({
      key: task.key,
      hasUnreadTurn: true,
      unreadAuthority: 'desktop-persisted'
    })
    bridge.close()
  })

  it('publishes a Side read when its root still has its own native unread', async () => {
    const child = new FakeCodexProcess()
    const desktopSocket = new FakeCodexDesktopSocket()
    const root = FIXED_THREAD_IDS[2]!
    const side = 'a2345678-1234-4234-8234-123456789abc'
    let unread = [root, side]
    desktopSocket.sideConversationParents.set(side, root)
    desktopSocket.unreadSnapshotThreadIds.add(root)
    desktopSocket.unreadSnapshotThreadIds.add(side)
    const context = loadCodexBridge(child, () => nativeRegistryTextWithUnread(unread), desktopSocket)
    const deltas: Array<Record<string, unknown>> = []
    const stop = context.bridge.onActivityChanged((delta: Record<string, unknown>) => deltas.push(delta))
    try {
      const snapshot = await context.bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })
      const task = snapshot.value.threads[2]
      await vi.waitFor(async () => expect((await context.bridge.readActivitySnapshot()).value.desktopBridgeState).toBe('connected'))
      desktopSocket.push({
        type: 'broadcast', method: 'thread-stream-state-changed', sourceClientId: 'codex-desktop-owner', version: 11,
        params: { hostId: 'local', conversationId: side, change: { type: 'snapshot', revision: 1,
          conversationState: { sideConversation: true, forkedFromId: root, threadRuntimeStatus: { type: 'idle' },
            requests: [], hasUnreadTurn: true } } }
      })
      await vi.waitFor(() => expect(context.native.privateBranchEvidence(root)?.branches)
        .toContainEqual(expect.objectContaining({ branchKind: 'side', hasUnreadTurn: true })))
      deltas.length = 0
      unread = [root]
      context.triggerNativeStateChange()
      expect(deltas).toContainEqual(expect.objectContaining({
        entries: expect.arrayContaining([expect.objectContaining({ key: task.key, readStateOnly: true, hasUnreadTurn: true })])
      }))
      expect(context.native.privateBranchEvidence(root)?.branches).toEqual(expect.arrayContaining([
        expect.objectContaining({ branchKind: 'main', hasUnreadTurn: true }),
        expect.objectContaining({ branchKind: 'side', hasUnreadTurn: false })
      ]))
    } finally {
      stop()
      context.triggerPluginOut(true)
    }
  })

  it('does not fabricate a native read acknowledgement while Desktop IPC is unavailable', async () => {
    const child = new FakeCodexProcess()
    const { bridge } = loadCodexBridge(
      child,
      () => nativeRegistryTextWithUnread([FIXED_THREAD_IDS[2]])
    )
    const baseline = await bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })
    const task = baseline.value.threads[2]
    expect((await bridge.readActivitySnapshot()).value.entries.find((entry: Record<string, any>) => entry.key === task.key)).toMatchObject({
      hasUnreadTurn: true,
      unreadAuthority: 'desktop-persisted'
    })

    await expect(bridge.openThread(task.actionAlias)).resolves.toMatchObject({ outcome: 'dispatched', confirmsRead: false })
    expect((await bridge.readActivitySnapshot()).value.entries.find((entry: Record<string, any>) => entry.key === task.key)).toMatchObject({
      hasUnreadTurn: true,
      unreadAuthority: 'desktop-persisted'
    })
    bridge.close()
  })

  it('opens a hot unread target without listing threads and only applies its bound persisted read', async () => {
    const child = new FakeCodexProcess()
    const threadId = FIXED_THREAD_IDS[2]!
    const siblingId = FIXED_THREAD_IDS[3]!
    const account = 'synthetic-account'
    const user = 'synthetic-user'
    const digest = (input: unknown[]) => crypto.createHash('sha256').update(JSON.stringify(input)).digest('hex')
    const identityKey = digest(['chatgpt', account, user])
    const executionHostKey = `local:${digest(['local', 'local', null])}`
    let nativeIds = [threadId, siblingId]
    let rendererOwner = digest([user, account])
    let holdRead: Promise<void> | undefined
    let resumeRead: (() => void) | undefined
    const nativeState = () => JSON.stringify({
      ...JSON.parse(nativeRegistryText()),
      'electron-renderer-content-owner': rendererOwner,
      'environment-catalog-cache-v2': { accountId: account, userId: user },
      'electron-thread-read-state-v1': {
        version: 1,
        unreadByIdentity: { [identityKey]: { [executionHostKey]: nativeIds } },
        legacyMigration: { identityKey, adoptedHostIds: { local: executionHostKey } }
      }
    })
    const openState = vi.fn(async () => {
      const content = Buffer.from(nativeState(), 'utf8')
      return {
        stat: async () => ({ isFile: () => true, size: content.length }),
        read: async (buffer: Buffer, offset: number, count: number, position: number) => {
          await holdRead
          return { bytesRead: content.copy(buffer, offset, position, position + count) }
        },
        close: async () => undefined
      }
    })
    const context = loadCodexBridge(child, nativeState, null, true, true, null, false, undefined, null, {
      fileSystem: { promises: { open: openState } }, sideInventory: []
    })
    try {
      const kernel = context.platform.companionKernel
      kernel.attach({ enabled: true, providers: { codex: true, claude: false }, dynamicTaskWindowHours: 36 })
      await vi.waitFor(() => expect(kernel.getLatest()).toMatchObject({ complete: true }), { timeout: 2_500 })
      const targetKey = crypto.createHash('sha256').update(threadId).digest('hex').slice(0, 32)
      const siblingKey = crypto.createHash('sha256').update(siblingId).digest('hex').slice(0, 32)
      expect(kernel.getLatest().views.attentionKeys.completedUnread[0]).toBe(targetKey)
      const inventoryCount = child.writes.filter(frame => frame.method === 'thread/list').length
      context.triggerPluginEnter({ code: 'eypc-codex-completed-unread' })
      await vi.waitFor(() => expect(context.openExternal).toHaveBeenCalledExactlyOnceWith(`codex://threads/${threadId}`))
      expect(kernel.getLatest().tasks.find((task: { key: string }) => task.key === targetKey).unread).toBe(true)
      nativeIds = []
      await vi.waitFor(() => expect(kernel.getLatest().tasks.find((task: { key: string }) => task.key === targetKey).unread).toBe(false))
      expect(kernel.getLatest().tasks.find((task: { key: string }) => task.key === siblingKey).unread).toBe(true)
      expect(child.writes.filter(frame => frame.method === 'thread/list')).toHaveLength(inventoryCount)
      expect(openState).toHaveBeenCalledTimes(1)
      const operationId = context.diagnosticEvents.find(event => event.event === 'shortcut-enter')?.operationId
      expect(context.diagnosticEvents).toContainEqual(expect.objectContaining({
        event: 'codex-open-native-read', operationId, outcome: 'confirmed',
        details: expect.objectContaining({ evidence: 'desktop-persisted' })
      }))

      nativeIds = [threadId, siblingId]
      context.triggerNativeStateChange()
      holdRead = new Promise<void>(resolve => { resumeRead = resolve })
      await expect(kernel.dispatch({ action: 'open', key: targetKey, source: 'manual-row-open', operationId: 'open-late-read' }))
        .resolves.toMatchObject({ outcome: 'dispatched' })
      nativeIds = []
      await vi.waitFor(() => expect(openState).toHaveBeenCalledTimes(2))
      nativeIds = [threadId, siblingId]
      child.stdout.emit('data', `${JSON.stringify({
        method: 'turn/completed',
        params: { threadId, turn: { id: 'new-completion', status: 'completed', startedAt: 2_100_000_000, completedAt: 2_100_000_001 } }
      })}\n`)
      await vi.waitFor(() => expect(kernel.getLatest().tasks.find((task: { key: string }) => task.key === targetKey))
        .toMatchObject({ unread: true, terminalAt: 2_100_000_001_000 }))
      resumeRead?.()
      await vi.waitFor(() => expect(context.diagnosticEvents).toContainEqual(expect.objectContaining({
        event: 'codex-open-native-read', operationId: 'open-late-read', outcome: 'superseded'
      })))
      expect(kernel.getLatest().tasks.find((task: { key: string }) => task.key === targetKey).unread).toBe(true)
      rendererOwner = 'signed-out'
      context.triggerNativeStateChange()
      expect(context.diagnosticEvents).toContainEqual(expect.objectContaining({
        event: 'desktop-unread-read', outcome: 'failed',
        details: expect.objectContaining({ reason: 'binding-unavailable', bindingKnown: false })
      }))
    } finally {
      resumeRead?.()
      context.triggerPluginOut(true)
    }
  })

  it('does not create a sticky read acknowledgement through an IPC reset and refollow', async () => {
    const child = new FakeCodexProcess()
    const desktopSocket = new FakeCodexDesktopSocket()
    const threadId = FIXED_THREAD_IDS[2]
    desktopSocket.unreadSnapshotThreadIds.add(threadId)
    const { bridge } = loadCodexBridge(
      child,
      () => nativeRegistryTextWithUnread([threadId]),
      desktopSocket
    )
    const baseline = await bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })
    await new Promise((resolve) => setTimeout(resolve, 0))
    const task = baseline.value.threads[2]

    await expect(bridge.openThread(task.actionAlias)).resolves.toMatchObject({ outcome: 'dispatched', confirmsRead: false })
    expect((await bridge.readActivitySnapshot()).value.entries.find((entry: Record<string, any>) => entry.key === task.key)).toMatchObject({
      hasUnreadTurn: true
    })

    desktopSocket.push({
      type: 'broadcast',
      method: 'ipc-connection-reset',
      sourceClientId: 'codex-desktop-owner',
      version: 1,
      params: {}
    })
    await new Promise((resolve) => setTimeout(resolve, 0))
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect((await bridge.readActivitySnapshot()).value.entries.find((entry: Record<string, any>) => entry.key === task.key)).toMatchObject({
      hasUnreadTurn: true
    })
    bridge.close()
  })

  it('keeps deep-link dispatch pending across mainHide rebuild without masking a new Turn', async () => {
    const child = new FakeCodexProcess(false, false)
    const desktopSocket = new FakeCodexDesktopSocket()
    const threadId = FIXED_THREAD_IDS[2]
    desktopSocket.unreadSnapshotThreadIds.add(threadId)
    const { bridge } = loadCodexBridge(
      child,
      () => nativeRegistryTextWithUnread([threadId]),
      desktopSocket
    )
    const baseline = await bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })
    await new Promise((resolve) => setTimeout(resolve, 0))
    const task = baseline.value.threads[2]

    await expect(bridge.openThread(task.actionAlias)).resolves.toMatchObject({ outcome: 'dispatched', confirmsRead: false })
    bridge.close()

    const reopened = await bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(reopened.value.threads[2]).toMatchObject({
      key: task.key,
      hasUnreadTurn: true
    })
    expect((await bridge.readActivitySnapshot()).value.entries.find((entry: Record<string, any>) => entry.key === task.key)).toMatchObject({
      hasUnreadTurn: true
    })

    bridge.close()
    child.inProgressTurnIds.add(threadId)
    const resumed = await bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })
    expect(resumed.value.threads[2]).toMatchObject({
      key: task.key,
      lastTurnStatus: 'inProgress',
      hasUnreadTurn: true,
      unreadAuthority: 'desktop-persisted'
    })
    bridge.close()
  })

  it('keeps deep-link dispatch from overriding late unread evidence for the same completion or a new Turn', async () => {
    const child = new FakeCodexProcess()
    const desktopSocket = new FakeCodexDesktopSocket()
    const threadId = FIXED_THREAD_IDS[2]
    desktopSocket.unreadSnapshotThreadIds.add(threadId)
    const { bridge } = loadCodexBridge(
      child,
      () => nativeRegistryTextWithUnread([threadId]),
      desktopSocket
    )
    const baseline = await bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })
    await new Promise((resolve) => setTimeout(resolve, 0))
    const task = baseline.value.threads[2]

    await expect(bridge.openThread(task.actionAlias)).resolves.toMatchObject({ outcome: 'dispatched', confirmsRead: false })
    const deltas: Array<Record<string, any>> = []
    const stop = bridge.onActivityChanged((delta) => deltas.push(delta))
    desktopSocket.push({
      type: 'broadcast',
      method: 'thread-read-state-changed',
      sourceClientId: 'codex-desktop-owner',
      version: 2,
      params: { hostId: 'local', conversationId: threadId, hasUnreadTurn: true }
    })
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect((await bridge.readActivitySnapshot()).value.entries.find((entry: Record<string, any>) => entry.key === task.key)).toMatchObject({
      hasUnreadTurn: true,
      unreadAuthority: 'desktop-live'
    })
    expect(deltas.at(-1)).toMatchObject({
      entries: [{ key: task.key, readStateOnly: true, hasUnreadTurn: true, unreadAuthority: 'desktop-live' }]
    })

    child.stdout.emit('data', `${JSON.stringify({
      method: 'turn/completed',
      params: {
        threadId,
        turn: {
          id: `turn-${threadId}`,
          status: 'completed',
          startedAt: 1_900_000_000,
          completedAt: 2_000_000_072
        }
      }
    })}\n`)
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect((await bridge.readActivitySnapshot()).value.entries.find((entry: Record<string, any>) => entry.key === task.key)).toMatchObject({
      hasUnreadTurn: true,
      unreadAuthority: 'desktop-live'
    })

    child.stdout.emit('data', `${JSON.stringify({ method: 'turn/completed', params: { threadId } })}\n`)
    await new Promise((resolve) => setTimeout(resolve, 0))
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect((await bridge.readActivitySnapshot()).value.entries.find((entry: Record<string, any>) => entry.key === task.key)).toMatchObject({
      hasUnreadTurn: true,
      unreadAuthority: 'desktop-live'
    })

    child.stdout.emit('data', `${JSON.stringify({
      method: 'turn/started',
      params: { threadId, turn: { id: 'new-turn-after-read', status: 'inProgress', startedAt: 2_000_000_200 } }
    })}\n`)
    child.stdout.emit('data', `${JSON.stringify({
      method: 'turn/completed',
      params: { threadId, turn: { id: 'new-turn-after-read', status: 'completed', startedAt: 2_000_000_200, completedAt: 2_000_000_201 } }
    })}\n`)
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect((await bridge.readActivitySnapshot()).value.entries.find((entry: Record<string, any>) => entry.key === task.key)).toMatchObject({
      hasUnreadTurn: true,
      unreadAuthority: 'desktop-live'
    })
    stop()
    bridge.close()
  })

  it('lets parseable native unread absence clear a stale snapshot true while preserving a later exact event', async () => {
    const child = new FakeCodexProcess()
    const desktopSocket = new FakeCodexDesktopSocket()
    desktopSocket.unreadSnapshotThreadIds.add(FIXED_THREAD_IDS[3])
    const { bridge } = loadCodexBridge(
      child,
      () => nativeRegistryTextWithUnread([]),
      desktopSocket
    )
    const baseline = await bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })
    await new Promise((resolve) => setTimeout(resolve, 0))
    await new Promise((resolve) => setTimeout(resolve, 0))
    const task = baseline.value.threads[3]

    expect((await bridge.readActivitySnapshot()).value.entries.find((entry: Record<string, any>) => entry.key === task.key)).toMatchObject({
      hasUnreadTurn: false,
      unreadAuthority: 'desktop-persisted'
    })

    desktopSocket.push({
      type: 'broadcast',
      method: 'thread-read-state-changed',
      sourceClientId: 'codex-desktop-owner',
      version: 2,
      params: { hostId: 'local', conversationId: FIXED_THREAD_IDS[3], hasUnreadTurn: true }
    })
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect((await bridge.readActivitySnapshot()).value.entries.find((entry: Record<string, any>) => entry.key === task.key)).toMatchObject({
      hasUnreadTurn: true,
      unreadAuthority: 'desktop-live'
    })
    bridge.close()
  })

  it('lets a later native unread set without the thread clear a stale exact unread event', async () => {
    let nativeUnread = true
    const child = new FakeCodexProcess()
    const desktopSocket = new FakeCodexDesktopSocket()
    const threadId = FIXED_THREAD_IDS[2]
    desktopSocket.unreadSnapshotThreadIds.add(threadId)
    const context = loadCodexBridge(
      child,
      () => nativeRegistryTextWithUnread(nativeUnread ? [threadId] : []),
      desktopSocket
    )
    const baseline = await context.bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })
    await new Promise((resolve) => setTimeout(resolve, 0))
    const task = baseline.value.threads[2]
    expect((await context.bridge.readActivitySnapshot()).value.entries.find((entry: Record<string, any>) => entry.key === task.key)).toMatchObject({
      hasUnreadTurn: true,
      unreadAuthority: 'desktop-persisted'
    })

    desktopSocket.push({
      type: 'broadcast',
      method: 'thread-read-state-changed',
      sourceClientId: 'codex-desktop-owner',
      version: 2,
      params: { hostId: 'local', conversationId: threadId, hasUnreadTurn: true }
    })
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect((await context.bridge.readActivitySnapshot()).value.entries.find((entry: Record<string, any>) => entry.key === task.key)).toMatchObject({
      hasUnreadTurn: true,
      unreadAuthority: 'desktop-live'
    })

    nativeUnread = false
    desktopSocket.unreadSnapshotThreadIds.delete(threadId)
    context.triggerNativeStateChange('rename')
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect((await context.bridge.readActivitySnapshot()).value.entries.find((entry: Record<string, any>) => entry.key === task.key)).toMatchObject({
      hasUnreadTurn: false,
      unreadAuthority: 'desktop-persisted'
    })
    context.bridge.close()
  })

  it('retains the last parsed native nonmembership across a transient unread-file read failure', async () => {
    const child = new FakeCodexProcess()
    const desktopSocket = new FakeCodexDesktopSocket()
    const threadId = FIXED_THREAD_IDS[3]
    desktopSocket.unreadSnapshotThreadIds.add(threadId)
    let nativeUnreadReadable = true
    const { bridge } = loadCodexBridge(
      child,
      () => nativeUnreadReadable ? nativeRegistryTextWithUnread([]) : nativeRegistryText(),
      desktopSocket
    )
    const baseline = await bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })
    await new Promise((resolve) => setTimeout(resolve, 0))
    const task = baseline.value.threads[3]
    expect((await bridge.readActivitySnapshot()).value.entries.find((entry: Record<string, any>) => entry.key === task.key)).toMatchObject({
      hasUnreadTurn: false,
      unreadAuthority: 'desktop-persisted'
    })

    const deltas: Array<Record<string, any>> = []
    const stop = bridge.onActivityChanged((delta) => deltas.push(delta))
    nativeUnreadReadable = false
    const refreshed = await bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })
    expect(refreshed.value.threads.find((thread: Record<string, any>) => thread.key === task.key)).toMatchObject({
      hasUnreadTurn: false,
      unreadAuthority: 'desktop-persisted'
    })
    desktopSocket.push({
      type: 'broadcast',
      method: 'ipc-connection-reset',
      sourceClientId: 'codex-desktop-owner',
      version: 1,
      params: {}
    })
    await new Promise((resolve) => setTimeout(resolve, 0))
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect((await bridge.readActivitySnapshot()).value.entries.find((entry: Record<string, any>) => entry.key === task.key)).toMatchObject({
      hasUnreadTurn: false,
      unreadAuthority: 'desktop-persisted'
    })
    expect(deltas.flatMap((delta) => delta.entries || [])).not.toContainEqual(expect.objectContaining({
      key: task.key,
      hasUnreadTurn: true
    }))
    stop()
    bridge.close()
  })

  it('keeps exact live unread when the persisted unread set is absent and a legacy clear arrives', async () => {
    const desktopSocket = new FakeCodexDesktopSocket()
    const threadId = FIXED_THREAD_IDS[3]
    desktopSocket.unreadSnapshotThreadIds.add(threadId)
    const context = loadCodexBridge(new FakeCodexProcess(), () => nativeRegistryText(), desktopSocket)
    try {
      const baseline = await context.bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })
      await new Promise(resolve => setTimeout(resolve, 0))
      const task = baseline.value.threads[3]
      expect(context.diagnosticEvents).toContainEqual(expect.objectContaining({
        event: 'desktop-unread-read', outcome: 'failed', details: expect.objectContaining({ size: -1 })
      }))
      const activity = async () => (await context.bridge.readActivitySnapshot()).value.entries
        .find((entry: Record<string, any>) => entry.key === task.key)
      expect(await activity()).toMatchObject({ hasUnreadTurn: true, unreadAuthority: 'desktop-live' })
      context.triggerNativeStateChange('rename')
      await new Promise(resolve => setTimeout(resolve, 0))
      expect(await activity()).toMatchObject({ hasUnreadTurn: true, unreadAuthority: 'desktop-live' })
      desktopSocket.push({
        type: 'broadcast', method: 'thread-read-state-changed', sourceClientId: 'codex-desktop-owner', version: 2,
        params: { hostId: 'local', conversationId: threadId, hasUnreadTurn: false }
      })
      await new Promise(resolve => setTimeout(resolve, 0))
      expect(await activity()).toMatchObject({ hasUnreadTurn: true, unreadAuthority: 'desktop-live' })
    } finally { context.bridge.close() }
  })

  it('applies the same unread authority order when aggregating a Side Chat', async () => {
    const child = new FakeCodexProcess()
    const desktopSocket = new FakeCodexDesktopSocket()
    const sideThreadId = 'a2345678-1234-4234-8234-123456789abc'
    const { bridge } = loadCodexBridge(
      child,
      () => nativeRegistryTextWithUnread([]),
      desktopSocket
    )
    const baseline = await bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })
    await new Promise((resolve) => setTimeout(resolve, 0))
    const parent = baseline.value.threads[3]

    desktopSocket.push({
      type: 'broadcast',
      method: 'thread-stream-state-changed',
      sourceClientId: 'codex-desktop-owner',
      version: 11,
      params: {
        hostId: 'local',
        conversationId: sideThreadId,
        change: {
          type: 'snapshot',
          revision: 1,
          conversationState: {
            sideConversation: true,
            forkedFromId: FIXED_THREAD_IDS[3],
            threadRuntimeStatus: { type: 'idle', activeFlags: [] },
            resumeState: '',
            hasUnreadTurn: true,
            requests: []
          }
        }
      }
    })
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect((await bridge.readActivitySnapshot()).value.entries.find((entry: Record<string, any>) => entry.key === parent.key)).toMatchObject({
      hasUnreadTurn: false,
      unreadAuthority: 'desktop-persisted'
    })

    desktopSocket.push({
      type: 'broadcast',
      method: 'thread-read-state-changed',
      sourceClientId: 'codex-desktop-owner',
      version: 2,
      params: { hostId: 'local', conversationId: sideThreadId, hasUnreadTurn: true }
    })
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect((await bridge.readActivitySnapshot()).value.entries.find((entry: Record<string, any>) => entry.key === parent.key)).toMatchObject({
      hasUnreadTurn: true,
      unreadAuthority: 'desktop-live'
    })
    bridge.close()
  })

  it('lets a Side Chat refollow read snapshot clear its stale persisted unread in the parent aggregate', async () => {
    const child = new FakeCodexProcess()
    const desktopSocket = new FakeCodexDesktopSocket()
    const sideThreadId = 'a2345678-1234-4234-8234-123456789abc'
    const { bridge } = loadCodexBridge(
      child,
      () => nativeRegistryTextWithUnread([sideThreadId]),
      desktopSocket
    )
    const baseline = await bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })
    await new Promise((resolve) => setTimeout(resolve, 0))
    const parent = baseline.value.threads[3]

    desktopSocket.push({
      type: 'broadcast',
      method: 'thread-stream-state-changed',
      sourceClientId: 'codex-desktop-owner',
      version: 11,
      params: {
        hostId: 'local',
        conversationId: sideThreadId,
        change: {
          type: 'snapshot',
          revision: 1,
          conversationState: {
            sideConversation: true,
            forkedFromId: FIXED_THREAD_IDS[3],
            threadRuntimeStatus: { type: 'idle', activeFlags: [] },
            resumeState: '',
            hasUnreadTurn: false,
            requests: []
          }
        }
      }
    })
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect((await bridge.readActivitySnapshot()).value.entries.find((entry: Record<string, any>) => entry.key === parent.key)).toMatchObject({
      hasUnreadTurn: false,
      unreadAuthority: 'desktop-live'
    })
    bridge.close()
  })

  it('accepts a resumed interrupted Turn completion whose second-granular timestamp does not exceed the live active observation', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(2_000_000_071_900)
    try {
      const child = new FakeCodexProcess()
      child.interruptedTurnIds.add(FIXED_THREAD_IDS[3])
      const desktopSocket = new FakeCodexDesktopSocket()
      desktopSocket.activeSnapshotThreadIds.add(FIXED_THREAD_IDS[3])
      const { bridge } = loadCodexBridge(child, () => nativeRegistryText(), desktopSocket, true)
      const baseline = await readInventoryWithFakeTimers({ bridge })
      await Promise.resolve()
      await Promise.resolve()

      const task = baseline.value.threads[3]
      expect((await bridge.readActivitySnapshot()).value.entries.find((entry: Record<string, any>) => entry.key === task.key)).toMatchObject({
        status: 'active',
        statusAuthority: 'desktop-live',
        activityEvidence: 'initial-snapshot',
        lastTurnStatus: 'interrupted',
        lastTurnStartedAt: 1_900_000_000_000
      })
      expect((await bridge.readActivitySnapshot()).value.entries.find((entry: Record<string, any>) => entry.key === task.key)).not.toHaveProperty('desktopActiveSince')

      const statusReadsBefore = child.writes.filter((frame) => frame.method === 'thread/turns/list' && frame.params?.limit === 1).length
      const deltas: Array<Record<string, any>> = []
      const stop = bridge.onActivityChanged((delta) => deltas.push(delta))
      child.interruptedTurnIds.delete(FIXED_THREAD_IDS[3])
      child.stdout.emit('data', `${JSON.stringify({
        method: 'turn/completed',
        params: {
          threadId: FIXED_THREAD_IDS[3],
          turn: {
            id: 'turn-' + FIXED_THREAD_IDS[3],
            status: 'completed',
            startedAt: 1_900_000_000,
            completedAt: 2_000_000_071,
            items: [{ text: 'private fast completion body' }]
          }
        }
      })}\n`)
      await Promise.resolve()

      expect(deltas.at(-1)).toMatchObject({
        inventoryChanged: false,
        entries: [{
          key: task.key,
          status: 'active',
          statusAuthority: 'desktop-live',
          lastTurnStatus: 'completed',
          lastTurnStartedAt: 1_900_000_000_000,
          lastTurnCompletedAt: 2_000_000_071_000,
          lastTurnEvidence: 'turn-completed'
        }]
      })
      expect(child.writes.filter((frame) => frame.method === 'thread/turns/list' && frame.params?.limit === 1)).toHaveLength(statusReadsBefore)
      expect(JSON.stringify(deltas)).not.toContain(FIXED_THREAD_IDS[3])
      expect(JSON.stringify(deltas)).not.toContain('private-fast-turn-id')
      expect(JSON.stringify(deltas)).not.toContain('private fast completion body')
      desktopSocket.push({
        type: 'broadcast',
        method: 'thread-read-state-changed',
        sourceClientId: 'codex-desktop-owner',
        version: 2,
        params: { hostId: 'local', conversationId: FIXED_THREAD_IDS[3], hasUnreadTurn: true }
      })
      await Promise.resolve()
      expect(deltas.at(-1)).toMatchObject({
        entries: [{ key: task.key, hasUnreadTurn: true, unreadAuthority: 'desktop-live' }]
      })
      stop()
      bridge.close()
    } finally {
      vi.useRealTimers()
    }
  })

  it('promotes an exact same-revision started event after a completed outcome', async () => {
    const child = new FakeCodexProcess()
    const desktopSocket = new FakeCodexDesktopSocket()
    desktopSocket.activeSnapshotThreadIds.add(FIXED_THREAD_IDS[3])
    const { bridge } = loadCodexBridge(child, () => nativeRegistryText(), desktopSocket)
    const baseline = await bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })
    await new Promise((resolve) => setTimeout(resolve, 0))
    const task = baseline.value.threads[3]
    const deltas: Array<Record<string, any>> = []
    const stop = bridge.onActivityChanged((delta) => deltas.push(delta))

    child.stdout.emit('data', `${JSON.stringify({
      method: 'turn/started',
      params: {
        threadId: FIXED_THREAD_IDS[3],
        turn: { status: 'inProgress', startedAt: 1_900_000_000 }
      }
    })}\n`)
    await Promise.resolve()

    expect(deltas.at(-1)).toMatchObject({
      inventoryChanged: false,
      entries: [{
        key: task.key,
        status: 'active',
        statusAuthority: 'app-server-live',
        lastTurnStatus: 'inProgress',
        lastTurnStartedAt: 1_900_000_000_000
      }]
    })
    stop()
    bridge.close()
  })

  async function replyWithCreatedThread(child: FakeCodexProcess) {
    const id = child.createdThreadId
    const requests = () => child.writes.filter(frame => frame.method === 'thread/read' && frame.params?.threadId === id)
    await vi.waitFor(() => expect(requests()).toHaveLength(1))
    child.heldMethods.delete('thread/read')
    const turn = child.turnOverrides.get(id)!
    child.rolloutTexts.set(id, JSON.stringify({
      timestamp: new Date(turn.startedAt! * 1000).toISOString(), type: 'event_msg',
      payload: { type: 'task_started', turn_id: turn.id }
    }))
    child.stdout.emit('data', `${JSON.stringify({
      id: requests()[0].id,
      result: { thread: {
        id, name: '刚创建的待输入任务', threadSource: 'user', cwd: '/tmp/chats',
        path: `/tmp/.codex/sessions/${id}.jsonl`, recencyAt: 2_000_000_110,
        status: { type: 'active', activeFlags: [] }
      } }
    })}\n`)
  }

  function startCreatedThread(child: FakeCodexProcess, id = `turn-${child.createdThreadId}`, startedAt = 1_900_000_000) {
    const turn = { id, status: 'inProgress' as const, startedAt }
    child.turnOverrides.set(child.createdThreadId, turn)
    child.stdout.emit('data', `${JSON.stringify({
      method: 'turn/started',
      params: {
        threadId: child.createdThreadId, turn
      }
    })}\n`)
  }

  it('marks the nested thread/started identity dirty so a new task rereads only its latest Turn', async () => {
    // Without a cached provider, the nested ID must request urgent inventory.
    const fallbackChild = new FakeCodexProcess()
    const fallback = loadCodexBridge(fallbackChild).bridge
    await expect(fallback.readSnapshot({ includeQuota: true, includeConfig: false, includeThreads: false })).resolves.toMatchObject({ ok: true })
    const fallbackDeltas: Array<Record<string, any>> = []
    const unsubscribe = fallback.onActivityChanged(delta => fallbackDeltas.push(delta))
    fallbackChild.stdout.emit('data', `${JSON.stringify({
      method: 'thread/started', params: { thread: { id: fallbackChild.createdThreadId } }
    })}\n`)
    expect(fallbackDeltas.at(-1)).toMatchObject({
      inventoryChanged: true, inventoryRefreshPriority: 'urgent',
      entries: [{ status: 'notLoaded', displayName: '新 Codex 任务' }]
    })
    unsubscribe()
    fallback.close()

    const child = new FakeCodexProcess()
    const context = loadCodexBridge(child)
    const { bridge } = context
    await expect(bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })).resolves.toMatchObject({ ok: true })
    const kernel = context.platform.companionKernel
    kernel.attach({ enabled: true, providers: { codex: true, claude: false } })
    await waitForColdInventory(() => expect(kernel.getPackage().complete).toBe(true))
    await vi.waitFor(() => expect(context.native.companionHostReconciliationPending()).toBe(false))
    const deltas: Array<Record<string, any>> = []
    const stop = bridge.onActivityChanged((delta) => deltas.push(delta))
    const before = child.writes.length

    // Hold roster pagination: the new member must resolve through its own read.
    child.heldMethods.add('thread/list')
    child.includeCreatedThreadInInventory = true
    child.heldMethods.add('thread/read')
    child.stdout.emit('data', `${JSON.stringify({
      method: 'thread/started',
      params: {
        thread: {
          id: child.createdThreadId,
          name: 'private new task',
          cwd: '/private/new-task',
          preview: 'private new-task body'
        }
      }
    })}\n`)
    expect(deltas.at(-1)).toMatchObject({
      inventoryChanged: false,
      entries: [expect.objectContaining({
        key: expect.stringMatching(/^[a-f0-9]{32}$/),
        displayName: '新 Codex 任务',
        status: 'notLoaded', statusAuthority: 'connector'
      })]
    })
    const created = deltas.at(-1)!.entries[0]
    expect(created).not.toHaveProperty('lastTurnStatus')
    startCreatedThread(child)
    expect(deltas.at(-1)?.entries).toMatchObject([{
      key: created.key, status: 'active', lastTurnStatus: 'inProgress', statusAuthority: 'app-server-live'
    }])
    await replyWithCreatedThread(child)
    await vi.waitFor(() => expect(kernel.getPackage().tasks).toContainEqual(expect.objectContaining({
      key: created.key, displayName: '刚创建的待输入任务', phase: 'running'
    })))
    const reads = child.writes.slice(before).filter(frame => frame.method === 'thread/turns/list')
    expect(reads.map(frame => frame.params)).toMatchObject([{
      threadId: child.createdThreadId, limit: 2, sortDirection: 'desc', itemsView: 'notLoaded'
    }])
    expect(JSON.stringify(deltas)).not.toContain(child.createdThreadId)
    expect(JSON.stringify(deltas)).not.toContain('private new task')
    expect(JSON.stringify(deltas)).not.toContain('/private/new-task')
    expect(JSON.stringify(deltas)).not.toContain('private new-task body')
    stop()
    bridge.close()
  })

  it('admits a new thread immediately even before project metadata and the first inventory fingerprint exist', async () => {
    const child = new FakeCodexProcess()
    let ready = false
    const context = loadCodexBridge(child, () => {
      if (!ready) throw new Error('registry still starting')
      return nativeRegistryText()
    })
    const kernel = context.platform.companionKernel
    kernel.attach({ enabled: true, providers: { codex: true, claude: false } })
    seedBridgeSnapshot(kernel,
      v7EvidenceDraft({
        producer: 'host-preflight',
        sourceTaskStateRevision: 'task-state-v12',
        draftRevision: 1,
        acceptedAt: Date.now(),
        enabled: true,
        providers: { codex: true, claude: false },
        complete: true,
        focusedKey: '',
        sourceGenerations: { codex: 0, claude: 0 },
        sourceLaneGenerations: {
          codex: { membership: 0, activity: 0, unread: 0 },
          claude: { membership: 0, activity: 0, unread: 0 }
        },
        tasks: []
      })
    )
    await expect(context.bridge.readSnapshot({ includeQuota: true, includeConfig: false, includeThreads: false })).resolves.toMatchObject({ ok: true })
    const deltas: Array<Record<string, any>> = []
    const stop = context.bridge.onActivityChanged((delta) => deltas.push(delta))

    child.holdNextGoalRead = true
    const announce = () => child.stdout.emit('data', `${JSON.stringify({
      method: 'thread/started',
      params: {
        thread: {
          id: child.createdThreadId,
          name: 'private title that must wait for metadata',
          cwd: '/private/new-task-before-registry',
          preview: 'private body'
        }
      }
    })}\n`)

    announce()
    expect(deltas.at(-1)).toMatchObject({
      inventoryChanged: false, sourceFingerprint: '',
      entries: [expect.objectContaining({
        displayName: '新 Codex 任务',
        projectKey: 'chats',
        projectName: 'Chats',
        status: 'notLoaded',
        actionAlias: expect.stringMatching(/^ct_/)
      })]
    })
    const created = deltas.at(-1)!.entries[0]
    expect(created).not.toHaveProperty('lastTurnStatus')
    expect(kernel.getPackage()).toMatchObject({
      complete: true,
      tasks: [{ key: created.key, phase: 'unknown', capabilities: { open: false, archive: false } }]
    })
    startCreatedThread(child)
    await vi.waitFor(() => expect(child.heldGoalReads.map(frame => frame.params?.threadId)).toEqual([child.createdThreadId]))
    expect(deltas.at(-1)?.entries).toMatchObject([{
      key: created.key, status: 'active', lastTurnStatus: 'inProgress', statusAuthority: 'app-server-live'
    }])
    expect(kernel.getPackage()).toMatchObject({
      complete: true,
      tasks: [expect.objectContaining({
        provider: 'codex',
        phase: 'running',
        displayName: '新 Codex 任务',
        projectKey: 'chats',
        capabilities: expect.objectContaining({ open: false, archive: false })
      })]
    })
    child.stdout.emit('data', `${JSON.stringify({
      method: 'turn/completed',
      params: {
        threadId: child.createdThreadId,
        turn: { id: `turn-${child.createdThreadId}`, status: 'completed', startedAt: 1_900_000_000, completedAt: 1_900_000_001 }
      }
    })}\n`)
    expect(deltas.at(-1)?.entries).toMatchObject([{
      key: created.key, lastTurnStatus: 'completed', lastTurnEvidence: 'turn-completed'
    }])
    await vi.waitFor(() => expect(kernel.getPackage().tasks).toMatchObject([{
      key: created.key, phase: 'completed', capabilities: { open: false }
    }]))
    startCreatedThread(child, 'next-turn', 1_900_000_002)
    expect(deltas.at(-1)?.entries).toMatchObject([{
      key: created.key, status: 'active', lastTurnStatus: 'inProgress', lastTurnEvidence: 'turn-started'
    }])
    child.releaseHeldGoalReads()
    ready = true
    child.includeCreatedThreadInInventory = true
    child.heldMethods.add('thread/read')
    announce()
    await replyWithCreatedThread(child)
    await vi.waitFor(() => expect(kernel.getPackage()).toMatchObject({
      complete: true,
      tasks: [expect.objectContaining({
        key: created.key, phase: 'running', displayName: '刚创建的待输入任务',
        capabilities: expect.objectContaining({ open: true, archive: false })
      })]
    }))
    expect(JSON.stringify(deltas)).not.toContain(child.createdThreadId)
    expect(JSON.stringify(deltas)).not.toContain('private title')
    expect(JSON.stringify(deltas)).not.toContain('/private/new-task-before-registry')
    expect(JSON.stringify(deltas)).not.toContain('private body')
    stop()
    context.bridge.close()
  })

  it('retains an unknown Desktop waiting-input shadow and registers it by exact read while thread/list still lags', async () => {
    const child = new FakeCodexProcess()
    const desktopSocket = new FakeCodexDesktopSocket()
    const { bridge } = loadCodexBridge(child, () => nativeRegistryText(), desktopSocket)
    await expect(bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })).resolves.toMatchObject({ ok: true })
    await new Promise((resolve) => setTimeout(resolve, 0))
    const deltas: Array<Record<string, any>> = []
    const stop = bridge.onActivityChanged((delta) => deltas.push(delta))
    const statusReadsBefore = child.writes.filter((frame) => frame.method === 'thread/turns/list'
      && frame.params?.limit === 1
      && frame.params?.threadId === child.createdThreadId).length

    desktopSocket.activeSnapshotThreadIds.add(child.createdThreadId)
    desktopSocket.waitingInputSnapshotThreadIds.add(child.createdThreadId)
    desktopSocket.push({
      type: 'broadcast',
      method: 'thread-stream-state-changed',
      sourceClientId: 'codex-desktop-owner',
      version: 11,
      params: {
        hostId: 'local',
        conversationId: child.createdThreadId,
        change: {
          type: 'snapshot',
          revision: 1,
          conversationState: {
            threadRuntimeStatus: { type: 'active', activeFlags: [] },
            resumeState: '',
            hasUnreadTurn: false,
            requests: [{ type: 'userInput', method: 'requestUserInput' }],
            conversation: [{ role: 'assistant', content: 'private new-task body' }]
          }
        }
      }
    })
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(deltas.at(-1)).toMatchObject({ inventoryChanged: true, inventoryRefreshPriority: 'urgent', entries: [] })

    const refreshed = await bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })
    await new Promise((resolve) => setTimeout(resolve, 0))
    const created = refreshed.value.threads.find((thread: Record<string, any>) => thread.name === '刚创建的待输入任务')
    expect(created).toMatchObject({ status: 'active', activeFlags: ['waitingOnUserInput'], statusAuthority: 'desktop-live' })
    const statusReadsAfter = child.writes.filter((frame) => frame.method === 'thread/turns/list'
      && frame.params?.limit === 1
      && frame.params?.threadId === child.createdThreadId).length
    expect(statusReadsAfter - statusReadsBefore).toBe(1)
    expect(child.writes.filter((frame) => frame.method === 'thread/read' && frame.params?.threadId === child.createdThreadId)).toHaveLength(1)
    expect(deltas.at(-1)).toMatchObject({
      inventoryChanged: false,
      entries: [expect.objectContaining({ key: created.key, status: 'active', activeFlags: ['waitingOnUserInput'], statusAuthority: 'desktop-live' })]
    })
    expect(JSON.stringify(deltas)).not.toContain(child.createdThreadId)
    expect(JSON.stringify(refreshed.value)).not.toContain('private new-task body')
    stop()
    bridge.close()
  })

  it('keeps an unregistered live shadow across one missed exact read until inventory catches up', async () => {
    const child = new FakeCodexProcess()
    const desktopSocket = new FakeCodexDesktopSocket()
    const { bridge } = loadCodexBridge(child, () => nativeRegistryText(), desktopSocket)
    await expect(bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })).resolves.toMatchObject({ ok: true })
    await new Promise((resolve) => setTimeout(resolve, 0))

    child.createdThreadReadMisses = 1
    desktopSocket.streamOwnerConnected = false
    desktopSocket.push({
      type: 'broadcast',
      method: 'thread-stream-state-changed',
      sourceClientId: 'codex-desktop-owner',
      version: 11,
      params: {
        hostId: 'local',
        conversationId: child.createdThreadId,
        change: {
          type: 'snapshot',
          revision: 1,
          conversationState: {
            threadRuntimeStatus: { type: 'active', activeFlags: [] },
            resumeState: '',
            hasUnreadTurn: false,
            requests: [{ type: 'userInput', method: 'requestUserInput' }],
            conversation: [{ role: 'assistant', content: 'private pending body' }]
          }
        }
      }
    })
    await new Promise((resolve) => setTimeout(resolve, 0))

    const missed = await bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })
    expect(missed.value.threads.some((thread: Record<string, any>) => thread.name === '刚创建的待输入任务')).toBe(false)

    child.includeCreatedThreadInInventory = true
    const recovered = await bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })
    const created = recovered.value.threads.find((thread: Record<string, any>) => thread.name === '刚创建的待输入任务')
    expect(created).toMatchObject({ status: 'active', activeFlags: ['waitingOnUserInput'], statusAuthority: 'desktop-live' })
    expect(JSON.stringify(recovered.value)).not.toContain('private pending body')
    bridge.close()
  })

  it('keeps an active-to-active Plan request waiting until a causal newer Turn starts', async () => {
    const child = new FakeCodexProcess()
    const desktopSocket = new FakeCodexDesktopSocket()
    desktopSocket.activeSnapshotThreadIds.add(FIXED_THREAD_IDS[1])
    const { bridge } = loadCodexBridge(child, () => nativeRegistryText(), desktopSocket)
    const baseline = await bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })
    await new Promise((resolve) => setTimeout(resolve, 0))
    const task = baseline.value.threads.find((thread: Record<string, any>) => thread.name === '运行中')
    const deltas: Array<Record<string, any>> = []
    const stop = bridge.onActivityChanged((delta) => deltas.push(delta))
    child.stdout.emit('data', `${JSON.stringify({
      method: 'turn/completed',
      params: {
        threadId: FIXED_THREAD_IDS[1],
        turn: { id: `turn-${FIXED_THREAD_IDS[1]}`, status: 'completed', startedAt: 1_900_000_000, completedAt: 2_000_000_071 }
      }
    })}\n`)
    await Promise.resolve()
    expect((await bridge.readActivitySnapshot()).value.entries.find((entry: Record<string, any>) => entry.key === task.key)).toMatchObject({
      status: 'active',
      lastTurnStatus: 'completed',
      lastTurnEvidence: 'turn-completed'
    })
    const statusReadsBefore = child.writes.filter((frame) => frame.method === 'thread/turns/list' && frame.params?.limit === 1).length

    desktopSocket.push({
      type: 'broadcast',
      method: 'thread-stream-state-changed',
      sourceClientId: 'codex-desktop-owner',
      version: 11,
      params: {
        hostId: 'local',
        conversationId: FIXED_THREAD_IDS[1],
        change: {
          type: 'patches',
          baseRevision: 1,
          revision: 2,
          patches: [
            { op: 'replace', path: ['resumeState'], value: 'needs_resume' },
            {
              op: 'add',
              path: ['requests', 0],
              value: {
                type: 'serverRequest', requestId: 'current-plan',
                method: 'item/plan/requestImplementation',
                planContent: 'private plan body'
              }
            }
          ]
        }
      }
    })
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(deltas.at(-1)).toMatchObject({
      inventoryChanged: false,
      entries: [{
        key: task.key,
        status: 'active',
        activeFlags: ['waitingOnUserInput'],
        planImplementationOnly: true,
        statusAuthority: 'desktop-live',
        activityEvidence: 'activity-event',
        activityRevision: 2,
        lastTurnStatus: 'completed'
      }]
    })
    expect(deltas.at(-1)?.entries?.[0]).toHaveProperty('lastTurnEvidence', 'turn-completed')
    const statusReadsAfter = child.writes.filter((frame) => frame.method === 'thread/turns/list' && frame.params?.limit === 1).length
    expect(statusReadsAfter).toBe(statusReadsBefore)
    expect(JSON.stringify(deltas)).not.toContain('private plan body')

    desktopSocket.push({
      type: 'broadcast',
      method: 'thread-stream-state-changed',
      sourceClientId: 'codex-desktop-owner',
      version: 11,
      params: {
        hostId: 'local',
        conversationId: FIXED_THREAD_IDS[1],
        change: {
          type: 'patches',
          baseRevision: 2,
          revision: 3,
          patches: [{ op: 'remove', path: ['requests', 0] }]
        }
      }
    })
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect((await bridge.readActivitySnapshot()).value.entries.find((entry: Record<string, any>) => entry.key === task.key)).toMatchObject({
      activeFlags: ['waitingOnUserInput'],
      planImplementationOnly: true,
      statusAuthority: 'desktop-live',
      lastTurnStatus: 'completed',
      lastTurnEvidence: 'turn-completed',
      activityRevision: 3
    })

    child.stdout.emit('data', `${JSON.stringify({
      method: 'turn/started',
      params: {
        threadId: FIXED_THREAD_IDS[1],
        turn: { id: 'plan-next', status: 'inProgress', startedAt: 2_000_000_072 }
      }
    })}\n`)
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect((await bridge.readActivitySnapshot()).value.entries.find((entry: Record<string, any>) => entry.key === task.key)).toMatchObject({
      activeFlags: [],
      planImplementationOnly: false,
      statusAuthority: 'app-server-live',
      lastTurnStatus: 'inProgress'
    })

    // The Desktop owner can refollow by replaying the previous waiting epoch
    // after the causal turn/started edge. That replacement snapshot must not
    // bounce the task back to waiting (or expose its stale unread bit) while
    // the newer App Server Turn is running.
    desktopSocket.push({
      type: 'broadcast',
      method: 'thread-stream-state-changed',
      sourceClientId: 'codex-desktop-owner',
      version: 11,
      params: {
        hostId: 'local',
        conversationId: FIXED_THREAD_IDS[1],
        change: {
          type: 'snapshot',
          revision: 4,
          conversationState: {
            threadRuntimeStatus: { type: 'active', activeFlags: ['waitingOnUserInput'] },
            resumeState: 'needs_resume',
            hasUnreadTurn: true,
            requests: [{
              type: 'serverRequest', requestId: 'current-plan',
              method: 'item/plan/requestImplementation',
              planContent: 'private stale plan body'
            }]
          }
        }
      }
    })
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect((await bridge.readActivitySnapshot()).value.entries.find((entry: Record<string, any>) => entry.key === task.key)).toMatchObject({
      status: 'active',
      activeFlags: [],
      planImplementationOnly: false,
      statusAuthority: 'app-server-live',
      lastTurnStatus: 'inProgress'
    })
    expect(JSON.stringify(deltas)).not.toContain('item/plan/requestImplementation')
    expect(JSON.stringify(deltas)).not.toContain('private stale plan body')
    stop()
    bridge.close()
  })

  it('decodes a fragmented large Desktop snapshot with linear copy volume before publishing input', async () => {
    const threadId = FIXED_THREAD_IDS[1]
    const child = new FakeCodexProcess()
    child.inProgressTurnIds.add(threadId)
    const socket = new FakeCodexDesktopSocket()
    socket.streamOwnerConnected = false
    const context = loadCodexBridge(child, () => nativeRegistryTextWithUnread([]), socket)
    let spy: ReturnType<typeof vi.spyOn> | undefined
    try {
      const baseline = await context.bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })
      const task = baseline.value.threads.find((row: any) => row.key === crypto.createHash('sha256').update(threadId).digest('hex').slice(0, 32))
      const kernel = seedSingleCodexKernelTask(context, baseline, task)
      const body = Buffer.from(JSON.stringify({
        type: 'broadcast', method: 'thread-stream-state-changed', sourceClientId: 'fixture-owner', version: 11,
        params: { hostId: 'local', conversationId: threadId, change: { type: 'snapshot', revision: 100, conversationState: {
          threadRuntimeStatus: { type: 'active', activeFlags: [] }, requests: [], turns: [],
          ignoredPrivateToolData: 'private-output'.repeat(170_000),
          turnHistory: { kind: 'canonical', history: {
            islands: [{ entries: [{ value: 'current' }] }], entitiesByKey: {
              current: { turnId: 'current', status: 'inProgress', turnStartedAtMs: 1_900_000_000_000,
                items: [{ type: 'agentMessage', id: 'new-question', questions: [{}] }] }
            }
          } }
        } } }
      }))
      const frame = Buffer.alloc(body.length + 4)
      frame.writeUInt32LE(body.length)
      body.copy(frame, 4)
      const concat = Buffer.concat
      let copied = 0
      spy = vi.spyOn(Buffer, 'concat').mockImplementation((buffers: readonly Uint8Array[], length?: number) => {
        copied += length ?? buffers.reduce((sum, value) => sum + value.length, 0)
        return concat(buffers, length)
      }) as any
      for (let offset = 0; offset < frame.length; offset += 8_192) socket.emit('data', frame.subarray(offset, offset + 8_192))
      spy!.mockRestore()
      await vi.waitFor(() => expect(kernel.getLatest().tasks.find((row: any) => row.key === task.key)?.phase).toBe('waiting-input'))
      expect(copied).toBeLessThanOrEqual(frame.length * 2)
      expect(JSON.stringify(kernel.getLatest())).not.toContain('private-output')
    } finally { spy?.mockRestore(); context.bridge.close() }
  })

  it('subscribes the inventory owner when the independent connector is notLoaded and interrupted', async () => {
    const targetId = FIXED_THREAD_IDS[1]
    class ActiveOwnerSocket extends FakeCodexDesktopSocket {
      streamOwnerConnected = false
      write(frame: Buffer, callback?: () => void) {
        const message = JSON.parse(frame.subarray(4, frame.readUInt32LE(0) + 4).toString())
        const result = super.write(frame, callback)
        if (message.method === 'thread-owner-discovery' && message.params?.conversationId === targetId) this.push({
          type: 'response', method: message.method, requestId: message.requestId,
          resultType: 'success', handledByClientId: 'active-owner', result: {}
        })
        if (message.method === 'thread-stream-following-changed' && message.params?.conversationId === targetId
          && message.params?.following && message.targetClientIds?.includes('active-owner')) this.push({
          type: 'broadcast', method: 'thread-stream-state-changed', sourceClientId: 'active-owner', version: 11,
          params: { hostId: 'local', conversationId: targetId, change: {
            type: 'snapshot', revision: 100, conversationState: {
              threadRuntimeStatus: { type: 'active', activeFlags: [] }, requests: [], turns: [],
              turnHistory: { kind: 'canonical', history: {
                islands: [{ newerBoundary: { status: 'exhausted' }, entries: [{ value: 'current' }] }], entitiesByKey: {
                  current: { turnId: 'current', status: 'inProgress', turnStartedAtMs: 1_900_000_000_000, items: [] }
                }
              } }
            }
          } }
        })
        return result
      }
    }
    const child = new FakeCodexProcess()
    child.statusOverrides.set(targetId, 'notLoaded')
    child.turnOverrides.set(targetId, { id: 'current', status: 'interrupted', startedAt: 1_900_000_000 })
    const socket = new ActiveOwnerSocket()
    const context = loadCodexBridge(child, () => nativeRegistryTextWithUnread([]), socket)
    try {
      const baseline = await context.bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })
      const task = baseline.value.threads.find((row: any) => row.key === crypto.createHash('sha256').update(targetId).digest('hex').slice(0, 32))
      const kernel = context.platform.companionKernel
      kernel.attach({ enabled: true, providers: { codex: true, claude: false } })
      await vi.waitFor(() => expect(socket.writes.some((row) => row.method === 'thread-stream-following-changed'
        && row.params?.conversationId === targetId && row.targetClientIds?.includes('active-owner'))).toBe(true))
      await vi.waitFor(() => expect(kernel.getLatest().tasks.find((row: any) => row.key === task.key)?.phase).toBe('running'))
      const patch = (revision: number, value: any[]) => socket.push({
        type: 'broadcast', method: 'thread-stream-state-changed', sourceClientId: 'active-owner', version: 11,
        params: { hostId: 'local', conversationId: targetId, change: {
          type: 'patches', baseRevision: revision - 1, revision,
          patches: [{ op: 'replace', path: ['turnHistory', 'history', 'entitiesByKey', 'current', 'items'], value }]
        } }
      })
      const question = { type: 'agentMessage', id: 'new-question', questions: [{}] }
      patch(101, [question])
      await vi.waitFor(() => expect(kernel.getLatest().tasks.find((row: any) => row.key === task.key)?.phase).toBe('waiting-input'))
      expect(kernel.getLatest().views.groups.input).toContain(task.key)
      patch(102, [question, { type: 'steeringUserMessage', status: 'accepted', input: [{ type: 'text', text: 'private accepted answer' }] }])
      await vi.waitFor(() => expect(kernel.getLatest().tasks.find((row: any) => row.key === task.key)?.phase).toBe('running'))
      expect(kernel.getLatest().views.groups.input).not.toContain(task.key)
      expect(JSON.stringify(kernel.getLatest())).not.toContain('private accepted answer')
      expect(socket.writes.filter((row) => row.method === 'thread-owner-discovery' && row.params?.conversationId === targetId)).toHaveLength(1)
    } finally { context.bridge.close() }
  })

  it('reconciles a stale async wait through an exact owner snapshot before updating Kernel', async () => {
    const targetId = FIXED_THREAD_IDS[1]
    const turnId = `turn-${targetId}`
    class OwnerSnapshotSocket extends FakeCodexDesktopSocket {
      write(frame: Buffer, callback?: () => void) {
        const message = JSON.parse(frame.subarray(4, frame.readUInt32LE(0) + 4).toString())
        const targeted = message.method === 'thread-stream-following-changed'
          && message.params?.conversationId === targetId && message.params?.following === true
          && message.targetClientIds?.includes('current-owner')
        const connected = this.streamOwnerConnected
        if (targeted) this.streamOwnerConnected = false
        const result = super.write(frame, callback)
        this.streamOwnerConnected = connected
        if (message.method === 'thread-owner-discovery') this.push({
          type: 'response', method: message.method, requestId: message.requestId,
          resultType: 'success', handledByClientId: 'current-owner', result: {}
        })
        if (targeted) this.push({
          type: 'broadcast', method: 'thread-stream-state-changed', sourceClientId: 'current-owner', version: 11,
          params: { hostId: 'local', conversationId: targetId, change: {
            type: 'snapshot', revision: 200, conversationState: {
              threadRuntimeStatus: { type: 'active', activeFlags: [] }, requests: [], turns: [],
              turnHistory: { kind: 'canonical', history: {
                islands: [{ newerBoundary: { status: 'exhausted' }, entries: [{ value: 'answered' }] }], entitiesByKey: {
                  answered: { turnId, status: 'inProgress', turnStartedAtMs: 1_900_000_000_000, items: [] }
                }
              } }
            }
          } }
        })
        return result
      }
    }
    const child = new FakeCodexProcess()
    child.inProgressTurnIds.add(targetId)
    const socket = new OwnerSnapshotSocket()
    const context = loadCodexBridge(child, () => nativeRegistryTextWithUnread([]), socket)
    let clock: ReturnType<typeof vi.spyOn> | undefined
    try {
      const baseline = await context.bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })
      const task = baseline.value.threads.find((row: any) => row.key === crypto.createHash('sha256').update(targetId).digest('hex').slice(0, 32))
      const kernel = context.platform.companionKernel
      kernel.attach({ enabled: true, providers: { codex: true, claude: false } })
      await vi.waitFor(() => expect(kernel.getLatest().tasks.find((row: any) => row.key === task.key)).toBeDefined())
      socket.push({ type: 'broadcast', method: 'thread-stream-state-changed', sourceClientId: 'stale-owner', version: 11,
        params: { hostId: 'local', conversationId: targetId, change: {
          type: 'snapshot', revision: 100, conversationState: {
            threadRuntimeStatus: { type: 'active', activeFlags: [] }, requests: [], turns: [],
            turnHistory: { kind: 'canonical', history: {
              islands: [{ entries: [{ value: 'old-question' }] }], entitiesByKey: {
                'old-question': { turnId: 'previous', status: 'completed', turnStartedAtMs: 1_899_000_000_000,
                  items: [{ type: 'agentMessage', id: 'old-question', questions: [{}] }] }
              }
            } }
          }
        } }
      })
      await vi.waitFor(() => expect(kernel.getLatest().tasks.find((row: any) => row.key === task.key)?.phase).toBe('waiting-input'))
      const later = Date.now() + 21_000
      clock = vi.spyOn(Date, 'now').mockReturnValue(later)
      await context.bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })
      await vi.waitFor(() => expect(socket.writes.some((row) => row.method === 'thread-owner-discovery'
        && row.params?.conversationId === targetId)).toBe(true))
      await vi.waitFor(() => expect(kernel.getLatest().tasks.find((row: any) => row.key === task.key)?.phase).toBe('running'))
      expect(kernel.getLatest().views.groups.input).not.toContain(task.key)
    } finally { clock?.mockRestore(); context.bridge.close() }
  })

  it.each(['exact reply', 'normal insertion'])('keeps a question across repeated same-turn start until accepted %s', async (replyKind) => {
    const child = new FakeCodexProcess()
    child.inProgressTurnIds.add(FIXED_THREAD_IDS[1])
    const desktopSocket = new FakeCodexDesktopSocket()
    const { bridge, platform } = loadCodexBridge(child, () => nativeRegistryText(), desktopSocket)
    const baseline = await bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })
    await new Promise((resolve) => setTimeout(resolve, 0))
    const task = baseline.value.threads[1]
    const kernel = platform.companionKernel
    kernel.attach({ enabled: true, providers: { codex: true, claude: false, cursor: false } })
    const push = (change: Record<string, unknown>) => desktopSocket.push({
      type: 'broadcast', method: 'thread-stream-state-changed', sourceClientId: 'codex-desktop-owner', version: 11,
      params: { hostId: 'local', conversationId: FIXED_THREAD_IDS[1], change }
    })
    push({ type: 'snapshot', revision: 100, conversationState: {
      threadRuntimeStatus: { type: 'active', activeFlags: [] }, requests: [], turns: [],
      turnHistory: { kind: 'canonical', history: {
        islands: [{ entries: [{ value: 'current' }] }],
        entitiesByKey: { current: { turnId: 'current-live', status: 'inProgress', turnStartedAtMs: 1_900_000_000_000, items: [
          { type: 'agentMessage', id: 'current-q', questions: [{ title: 'private question' }] }
        ] } }
      } }
    } })
    await vi.waitFor(() => expect(kernel.getLatest().tasks.find((row: Record<string, any>) => row.key === task.key)?.phase).toBe('waiting-input'))
    child.stdout.emit('data', `${JSON.stringify({ method: 'turn/started', params: {
      threadId: FIXED_THREAD_IDS[1], turn: { id: 'current-live', status: 'inProgress', startedAt: 1_900_000_000 }
    } })}\n`)
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect((await bridge.readActivitySnapshot({ phaseOnly: true })).value.entries.find((row: Record<string, any>) => row.key === task.key)?.activeFlags).toContain('waitingOnUserInput')
    expect(kernel.getLatest().tasks.find((row: Record<string, any>) => row.key === task.key)?.phase).toBe('waiting-input')
    push({ type: 'patches', baseRevision: 100, revision: 101, patches: [
      { op: 'add', path: ['turnHistory', 'history', 'entitiesByKey', 'current', 'items', 1], value: {
        type: 'steeringUserMessage', status: 'accepted', input: [{ type: 'text', text:
          replyKind === 'normal insertion' ? 'private continuation' : '<send_user_message_question_reply>' + JSON.stringify({ questionItemId: JSON.stringify(['request_user_input_async', 'current-q', 0]), question: 'private question', answer: 'private answer' }) + '</send_user_message_question_reply>' }]
      } }
    ] })
    await vi.waitFor(() => expect(kernel.getLatest().tasks.find((row: Record<string, any>) => row.key === task.key)?.phase).not.toBe('waiting-input'))
    expect(JSON.stringify(kernel.getLatest())).not.toContain('private question')
    bridge.close()
  })

  it.each(['completed', 'later-completed', 'interrupted', 'failed'])('keeps a Desktop-only Side question attached across %s and refollow', async (outcome) => {
    const parentThreadId = FIXED_THREAD_IDS[2]
    const sideThreadId = 'a2345678-1234-4234-8234-123456789abc'
    const child = new FakeCodexProcess()
    const desktopSocket = new FakeCodexDesktopSocket()
    const context = loadCodexBridge(child, () => nativeRegistryTextWithUnread([]), desktopSocket)
    try {
      const baseline = await context.bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })
      const parent = baseline.value.threads[2]
      const kernel = seedSingleCodexKernelTask(context, baseline, parent)
      const snapshot = (revision: number, status: string) => ({ type: 'snapshot', revision, conversationState: {
        sideConversation: true, forkedFromId: parentThreadId,
        threadRuntimeStatus: { type: status === 'completed' ? 'idle' : 'active', activeFlags: [] },
        requests: [], turns: [], hasUnreadTurn: false,
        turnHistory: { kind: 'canonical', history: {
          islands: [{ entries: [{ value: 'current' }] }],
          entitiesByKey: { current: { turnId: 'side-question-turn', status, turnStartedAtMs: 1_900_000_000_000,
            items: [{ type: 'agentMessage', id: 'side-question', questions: [{ title: 'synthetic question' }] }] } }
        } }
      } })
      const push = (change: Record<string, unknown>) => desktopSocket.push({
        type: 'broadcast', method: 'thread-stream-state-changed', sourceClientId: 'codex-desktop-owner', version: 11,
        params: { hostId: 'local', conversationId: sideThreadId, change }
      })
      push(snapshot(100, 'inProgress'))
      await vi.waitFor(() => expect(kernel.getLatest().tasks.find((row: Record<string, any>) => row.key === parent.key))
        .toMatchObject({ phase: 'waiting-input', topology: { memberCount: 2 } }))
      push(snapshot(101, 'completed'))
      for (let index = 0; index < 3; index++) {
        await context.bridge.readActivitySnapshot({ phaseOnly: true })
        expect(kernel.getLatest().tasks.find((row: Record<string, any>) => row.key === parent.key)?.phase).toBe('waiting-input')
      }
      push(snapshot(102, 'completed'))
      await new Promise(resolve => setTimeout(resolve, 0))
      expect(kernel.getLatest().tasks.find((row: Record<string, any>) => row.key === parent.key)?.phase).toBe('waiting-input')
      if (outcome !== 'completed') {
        const change: Record<string, any> = snapshot(103, 'inProgress')
        change.conversationState.threadRuntimeStatus = { type: 'idle', activeFlags: [] }
        change.conversationState.turnHistory.history.entitiesByKey.aborted = {
          turnId: 'aborted-generation', status: outcome === 'later-completed' ? 'completed' : outcome, turnStartedAtMs: 1_900_000_000_500, items: []
        }
        change.conversationState.turnHistory.history.islands = [{ entries: [{ value: 'current' }, { value: 'aborted' }] }]
        push(change)
        await new Promise(resolve => setTimeout(resolve, 0))
        expect(kernel.getLatest().tasks.find((row: Record<string, any>) => row.key === parent.key)?.phase).toBe('waiting-input')
        await context.bridge.readActivitySnapshot({ phaseOnly: true })
        expect(kernel.getLatest().tasks.find((row: Record<string, any>) => row.key === parent.key)?.phase).toBe('waiting-input')
      }
      push({ type: 'patches', baseRevision: outcome === 'completed' ? 102 : 103, revision: 104, patches: [
        { op: 'add', path: ['turnHistory', 'history', 'entitiesByKey', 'answer'], value: {
          turnId: 'side-answer-turn', status: 'completed', turnStartedAtMs: 1_900_000_001_000,
          items: [{ type: 'userMessage', content: [{ type: 'text', text: '<send_user_message_question_reply>'
            + JSON.stringify({ questionItemId: JSON.stringify(['request_user_input_async', 'side-question', 0]), question: 'synthetic question', answer: 'synthetic answer' })
            + '</send_user_message_question_reply>' }] }]
        } },
        { op: 'replace', path: ['turnHistory', 'history', 'islands'], value: [{ entries: [{ value: 'current' }, { value: 'answer' }] }] }
      ] })
      if (outcome !== 'completed') {
        // The older Side Turn still presents this question. A different Turn cannot answer its slot.
        await new Promise(resolve => setTimeout(resolve, 0))
        expect(kernel.getLatest().tasks.find((row: Record<string, any>) => row.key === parent.key)?.phase).toBe('waiting-input')
        push({ type: 'patches', baseRevision: 104, revision: 105, patches: [
          { op: 'add', path: ['turnHistory', 'history', 'entitiesByKey', 'current', 'items', 1], value: {
            type: 'userMessage', content: [{ type: 'text', text: '<send_user_message_question_reply>'
              + JSON.stringify({ questionItemId: JSON.stringify(['request_user_input_async', 'side-question', 0]), question: 'synthetic question', answer: 'synthetic answer' })
              + '</send_user_message_question_reply>' }]
          } }
        ] })
      }
      await vi.waitFor(() => expect(kernel.getLatest().tasks.find((row: Record<string, any>) => row.key === parent.key)?.phase).not.toBe('waiting-input'))
      expect(kernel.getLatest().tasks.filter((row: Record<string, any>) => row.key === parent.key)).toHaveLength(1)
      expect(kernel.getLatest().tasks.some((row: Record<string, any>) => row.key.startsWith('codex-child:'))).toBe(false)
    } finally { context.bridge.close() }
  })

  it('maintains an unanswered canonical question after completion until a next-turn accepted answer', async () => {
    const child = new FakeCodexProcess()
    child.inProgressTurnIds.add(FIXED_THREAD_IDS[1])
    const desktopSocket = new FakeCodexDesktopSocket()
    const { bridge, platform } = loadCodexBridge(child, () => nativeRegistryText(), desktopSocket)
    const baseline = await bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })
    await new Promise((resolve) => setTimeout(resolve, 0))
    const task = baseline.value.threads[1]
    const kernel = platform.companionKernel
    kernel.attach({ enabled: true, providers: { codex: true, claude: false, cursor: false } })
    const push = (change: Record<string, unknown>) => desktopSocket.push({
      type: 'broadcast', method: 'thread-stream-state-changed', sourceClientId: 'codex-desktop-owner', version: 11,
      params: { hostId: 'local', conversationId: FIXED_THREAD_IDS[1], change }
    })
    push({ type: 'snapshot', revision: 100, conversationState: {
      threadRuntimeStatus: { type: 'active', activeFlags: [] }, requests: [], turns: [],
      turnHistory: { kind: 'canonical', history: {
        islands: [{ entries: [{ value: 'current' }] }],
        entitiesByKey: { current: { turnId: 'current-live', status: 'inProgress', turnStartedAtMs: 1_900_000_000_000, items: [
          { type: 'agentMessage', id: 'current-q', questions: [{ title: 'private question' }] }
        ] } }
      } }
    } })
    await vi.waitFor(() => expect(kernel.getLatest().tasks.find((row: Record<string, any>) => row.key === task.key)?.phase).toBe('waiting-input'))
    push({ type: 'patches', baseRevision: 100, revision: 101, patches: [
      { op: 'replace', path: ['turnHistory', 'history', 'entitiesByKey', 'current', 'status'], value: 'completed' },
      { op: 'replace', path: ['threadRuntimeStatus'], value: { type: 'idle', activeFlags: [] } }
    ] })
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(kernel.getLatest().tasks.find((row: Record<string, any>) => row.key === task.key)?.phase).toBe('waiting-input')
    child.stdout.emit('data', `${JSON.stringify({ method: 'turn/completed', params: {
      threadId: FIXED_THREAD_IDS[1], turn: { id: 'current-live', status: 'completed', startedAt: 1_900_000_000, completedAt: 1_900_000_002 }
    } })}\n`)
    for (let index = 0; index < 3; index += 1) {
      await bridge.readActivitySnapshot({ phaseOnly: true })
      expect(kernel.getLatest().tasks.find((row: Record<string, any>) => row.key === task.key)?.phase).toBe('waiting-input')
    }
    push({ type: 'snapshot', revision: 102, conversationState: {
      threadRuntimeStatus: { type: 'idle', activeFlags: [] }, requests: [], turns: [],
      turnHistory: { kind: 'canonical', history: { islands: [{ entries: [{ value: 'current' }] }],
        entitiesByKey: { current: { turnId: 'current-live', status: 'completed', turnStartedAtMs: 1_900_000_000_000,
          items: [{ type: 'agentMessage', id: 'current-q', questions: [{ title: 'private question' }] }] } } } }
    } })
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(kernel.getLatest().tasks.find((row: Record<string, any>) => row.key === task.key)?.phase).toBe('waiting-input')
    push({ type: 'patches', baseRevision: 102, revision: 103, patches: [
      { op: 'add', path: ['turnHistory', 'history', 'entitiesByKey', 'answer'], value: {
        turnId: 'answer-turn', status: 'completed', turnStartedAtMs: 1_900_000_001_000,
        items: [{ type: 'userMessage', content: [{ type: 'text', text:
          '<send_user_message_question_reply>' + JSON.stringify({ questionItemId: JSON.stringify(['request_user_input_async', 'current-q', 0]), question: 'private question', answer: 'private answer' }) + '</send_user_message_question_reply>' }] }]
      } },
      { op: 'replace', path: ['turnHistory', 'history', 'islands'], value: [{ entries: [{ value: 'current' }, { value: 'answer' }] }] }
    ] })
    await vi.waitFor(() => expect(kernel.getLatest().tasks.find((row: Record<string, any>) => row.key === task.key)?.phase).not.toBe('waiting-input'))
    expect(JSON.stringify(kernel.getLatest())).not.toContain('private question')
    bridge.close()
  })

  it.each(['interrupted', 'failed'] as const)('snapshot running recovery corrects independent server %s for the same owner Turn', async (status) => {
    const child = new FakeCodexProcess()
    const threadId = FIXED_THREAD_IDS[1]
    const turnId = 'same-owner-turn'
    child.turnOverrides.set(threadId, { id: turnId, status, startedAt: 1_900_000_000 })
    const socket = new FakeCodexDesktopSocket()
    const context = loadCodexBridge(child, () => nativeRegistryText(), socket)
    try {
      const baseline = await context.bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })
      await new Promise((resolve) => setTimeout(resolve, 0))
      const task = baseline.value.threads[1]
      const kernel = context.platform.companionKernel
      kernel.attach({ enabled: true, providers: { codex: true, claude: false, cursor: false } })
      const push = (revision: number, complete: boolean, ownerTurn = turnId) => socket.push({
        type: 'broadcast', method: 'thread-stream-state-changed', sourceClientId: 'codex-desktop-owner', version: 11,
        params: { hostId: 'local', conversationId: threadId, change: { type: 'snapshot', revision, conversationState: {
          threadRuntimeStatus: { type: 'active', activeFlags: [] }, requests: [], turns: [],
          turnHistory: { kind: 'canonical', history: {
            islands: [{ entries: [{ value: 'current' }], newerBoundary: { status: complete ? 'exhausted' : 'loading' } }],
            entitiesByKey: { current: { turnId: ownerTurn, status: 'inProgress', turnStartedAtMs: 1_900_000_000_000, items: [] } }
          } }
        } } }
      })
      // A detached latest-Turn read cannot corroborate its own terminal status.
      const decisions = async () => (await context.bridge.readActivitySnapshot({ phaseOnly: true })).value.decisionDiagnostics
      const before = await decisions()
      push(100, false)
      await vi.waitFor(async () => expect((await decisions()).staleTurnDiscarded).toBeGreaterThan(before.staleTurnDiscarded))
      expect((await decisions()).snapshotConflictSuppressed).toBe(0)
      await vi.waitFor(() => expect(kernel.getLatest().tasks.find((row: Record<string, any>) => row.key === task.key)?.phase)
        .toBe(status === 'failed' ? 'stopped' : 'unknown'))
      const prior = context.native.privateBranchEvidence(threadId)?.branches?.[0]
      expect(prior).toMatchObject({ lastTurnStatus: status, lastTurnEvidence: 'inventory' })
      // A complete snapshot for a different Turn at the same time is insufficient.
      push(101, true, 'different-turn')
      await new Promise(resolve => setTimeout(resolve, 0))
      expect(kernel.getLatest().tasks.find((row: Record<string, any>) => row.key === task.key)?.phase)
        .toBe(status === 'failed' ? 'stopped' : 'unknown')
      // Same identity and same start: recovery must not depend on inventing a new Turn.
      push(102, true)
      await vi.waitFor(() => expect(kernel.getLatest().tasks.find((row: Record<string, any>) => row.key === task.key)?.phase).toBe('running'))
      const sequence = context.native.privateBranchEvidence(threadId)?.branches?.[0]?.activeEvidenceSequence
      expect(sequence).toBeGreaterThan(0)
      push(103, true)
      await new Promise((resolve) => setTimeout(resolve, 0))
      expect(context.native.privateBranchEvidence(threadId)?.branches?.[0]?.activeEvidenceSequence).toBe(sequence)
    } finally { context.bridge.close() }
  })

  it('snapshot running recovery isolates a Side from a newer completed parent', async () => {
    const child = new FakeCodexProcess()
    const parentId = FIXED_THREAD_IDS[3]
    const sideId = 'b2345678-1234-4234-8234-123456789abc'
    child.turnOverrides.set(parentId, { id: 'parent-terminal', status: 'completed', startedAt: 2_100_000_000, completedAt: 2_100_000_010 })
    const socket = new FakeCodexDesktopSocket()
    const context = loadCodexBridge(child, () => nativeRegistryTextWithUnread([]), socket)
    try {
      const baseline = await context.bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })
      await new Promise((resolve) => setTimeout(resolve, 0))
      const parent = baseline.value.threads[3]
      const kernel = seedSingleCodexKernelTask(context, baseline, parent)
      socket.push({ type: 'broadcast', method: 'thread-stream-state-changed', sourceClientId: 'codex-desktop-owner', version: 11,
        params: { hostId: 'local', conversationId: sideId, change: { type: 'snapshot', revision: 100, conversationState: {
          sideConversation: true, ephemeral: true, forkedFromId: parentId,
          threadRuntimeStatus: { type: 'active', activeFlags: [] }, requests: [], turns: [],
          turnHistory: { kind: 'canonical', history: {
            islands: [{ entries: [{ value: 'current' }], newerBoundary: { status: 'exhausted' } }],
            entitiesByKey: { current: { turnId: 'side-live', status: 'inProgress', turnStartedAtMs: 2_000_000_000_000, items: [] } }
          } }
        } } } })
      await vi.waitFor(() => expect(kernel.getLatest().tasks.find((row: Record<string, any>) => row.key === parent.key)?.phase).toBe('running'))
      expect(context.native.privateBranchEvidence(parentId)?.branches?.some((branch: Record<string, any>) => branch.branchKind === 'side' && branch.activeEvidenceSequence > 0)).toBe(true)
    } finally {
      context.bridge.close()
    }
  })

  it('snapshot running recovery requires complete dated owner evidence and exact branch boundaries', () => {
    const { createCodexDesktopActivityResolution } = nodeRequire('../../preload/codex/desktop-activity-resolution.cjs')
    const resolution = createCodexDesktopActivityResolution({
      timestampMs: (value: unknown) => Number(value) || 0, validThreadId: (value: unknown) => typeof value === 'string' && value.length > 0,
      isConfirmedTurnEvidence: () => true, waitingEvidenceVisible: () => false,
      desktopRequestFlag: () => '', desktopIsPlanImplementationRequest: () => false
    })
    const witness = resolution.codexDesktopSnapshotRunningWitness
    const shadow = { ownerClientId: 'owner', revision: 2, canonicalLatestComplete: true, runtime: { type: 'active' },
      currentCanonicalTurn: { turnRef: 'new', status: 'inProgress', startedAt: 200 } }
    const identity = { threadId: 'side', parentThreadId: 'parent' }
    expect(witness(shadow, null, identity)).toBe(true)
    for (const delta of [
      { canonicalLatestComplete: false }, { ownerClientId: '' }, { ownerDisconnectedAt: 1 }, { revision: -1 }, { runtime: { type: 'idle' } },
      ...[0, -1, NaN, Infinity].map((startedAt) => ({ currentCanonicalTurn: { ...shadow.currentCanonicalTurn, startedAt } }))
    ]) expect(witness({ ...shadow, ...delta }, null, identity)).toBe(false)
    for (const lastTurnStatus of ['completed', 'interrupted', 'failed']) {
      expect(witness(shadow, null, { ...identity, known: { lastTurnStatus }, knownTurnRef: 'old' })).toBe(false)
      expect(witness(shadow, null, { ...identity, known: { lastTurnStatus, lastTurnStartedAt: 100 }, knownTurnRef: 'new' })).toBe(false)
      expect(witness(shadow, null, { ...identity, known: { lastTurnStatus, lastTurnStartedAt: 100, lastTurnCompletedAt: 250 }, knownTurnRef: 'old' })).toBe(false)
      const branchTerminal = { parentThreadId: 'parent', branchThreadId: 'side', lastTurnStatus, turnStartedAt: 250, terminalAt: 300 }
      expect(witness(shadow, null, { ...identity, branchTerminal })).toBe(false)
      expect(witness(shadow, null, { ...identity, branchTerminal: { ...branchTerminal, branchThreadId: 'parent' } })).toBe(true)
      expect(witness(shadow, { ...shadow, currentCanonicalTurn: { turnRef: 'new', status: lastTurnStatus, startedAt: 100 } }, identity)).toBe(false)
    }
    for (const lastTurnStatus of ['interrupted', 'failed']) {
      for (const lastTurnEvidence of ['inventory', 'targeted-after-exit', 'snapshot-corroborated', 'turn-completed']) {
        const source = { lastTurnStatus, lastTurnEvidence, lastTurnStartedAt: 200 }
        const independent = ['inventory', 'targeted-after-exit'].includes(lastTurnEvidence)
        expect(witness(shadow, null, { ...identity, known: source, knownTurnRef: 'new' })).toBe(independent)
        expect(witness(shadow, null, { ...identity, known: source, knownTurnRef: 'different' })).toBe(false)
        expect(witness(shadow, null, { ...identity, branchTerminal: { ...source, ...identity,
          branchThreadId: 'side', turnStartedAt: 200, terminalAt: 200 } })).toBe(independent)
      }
    }
    expect(witness(shadow, { ...shadow, revision: 2 }, identity)).toBe(false)
    expect(witness(shadow, { ...shadow, currentCanonicalTurn: { ...shadow.currentCanonicalTurn, startedAt: 300 } }, identity)).toBe(false)
  })

  it.each(['completed', 'interrupted', 'failed'] as const)('snapshot running recovery rejects owner-terminal replay of %s and accepts only a newer Turn once', async (status) => {
    const child = new FakeCodexProcess()
    const threadId = FIXED_THREAD_IDS[1]
    child.turnOverrides.set(threadId, { id: 'settled-turn', status, startedAt: 1_900_000_000, completedAt: 2_000_000_000 })
    const desktopSocket = new FakeCodexDesktopSocket()
    const context = loadCodexBridge(child, () => nativeRegistryText(), desktopSocket)
    try {
      const baseline = await context.bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })
      await new Promise((resolve) => setTimeout(resolve, 0))
      const task = baseline.value.threads[1]
      const kernel = context.platform.companionKernel
      kernel.attach({ enabled: true, providers: { codex: true, claude: false, cursor: false } })
      const push = (revision: number, turnId: string, startedAt: number, ownerStatus = 'inProgress') => desktopSocket.push({
        type: 'broadcast', method: 'thread-stream-state-changed', sourceClientId: 'codex-desktop-owner', version: 11,
        params: { hostId: 'local', conversationId: threadId, change: { type: 'snapshot', revision, conversationState: {
          threadRuntimeStatus: { type: ownerStatus === 'inProgress' ? 'active' : 'idle', activeFlags: [] }, requests: [], turns: [],
          turnHistory: { kind: 'canonical', history: {
            islands: [{ entries: [{ value: 'current' }], newerBoundary: { status: 'exhausted' } }],
            entitiesByKey: { current: { turnId, status: ownerStatus, turnStartedAtMs: startedAt * 1000, items: [] } }
          } }
        } } }
      })
      push(99, 'settled-turn', 1_900_000_000, status)
      await new Promise((resolve) => setTimeout(resolve, 0))
      push(100, 'settled-turn', 1_900_000_000)
      await new Promise((resolve) => setTimeout(resolve, 0))
      expect(kernel.getLatest().tasks.find((row: Record<string, any>) => row.key === task.key)?.phase).not.toBe('running')
      push(101, 'newer-turn', 2_100_000_000)
      await vi.waitFor(() => expect(kernel.getLatest().tasks.find((row: Record<string, any>) => row.key === task.key)?.phase).toBe('running'))
      const sequence = context.native.privateBranchEvidence(threadId)?.branches?.[0]?.activeEvidenceSequence
      expect(sequence).toBeGreaterThan(0)
      push(102, 'newer-turn', 2_100_000_000)
      await new Promise((resolve) => setTimeout(resolve, 0))
      expect(context.native.privateBranchEvidence(threadId)?.branches?.[0]?.activeEvidenceSequence).toBe(sequence)
    } finally {
      context.bridge.close()
    }
  })

  it('recovers canonical live progress when an independent interrupted read cannot settle an active snapshot', async () => {
    const child = new FakeCodexProcess()
    child.interruptedTurnIds.add(FIXED_THREAD_IDS[1])
    const desktopSocket = new FakeCodexDesktopSocket()
    const { bridge, platform } = loadCodexBridge(child, () => nativeRegistryText(), desktopSocket)
    const baseline = await bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })
    await new Promise((resolve) => setTimeout(resolve, 0))
    const task = baseline.value.threads[1]
    const kernel = platform.companionKernel
    kernel.attach({ enabled: true, providers: { codex: true, claude: false, cursor: false } })
    const push = (change: Record<string, unknown>) => desktopSocket.push({
      type: 'broadcast', method: 'thread-stream-state-changed', sourceClientId: 'codex-desktop-owner', version: 11,
      params: { hostId: 'local', conversationId: FIXED_THREAD_IDS[1], change }
    })
    const decisions = async () => (await bridge.readActivitySnapshot({ phaseOnly: true })).value.decisionDiagnostics
    const before = await decisions()
    push({ type: 'snapshot', revision: 100, conversationState: {
      threadRuntimeStatus: { type: 'active', activeFlags: [] }, requests: [], turns: [],
      turnHistory: { kind: 'canonical', history: {
        islands: [{ entries: [{ value: 'current' }] }],
        entitiesByKey: { current: { turnId: 'current-live', status: 'inProgress', items: [] } }
      } }
    } })
    await vi.waitFor(async () => expect((await decisions()).staleTurnDiscarded).toBeGreaterThan(before.staleTurnDiscarded))
    expect((await decisions()).snapshotConflictSuppressed).toBe(0)
    await vi.waitFor(() => expect(kernel.getLatest().tasks.find((row: Record<string, any>) => row.key === task.key)?.phase).toBe('unknown'))
    push({ type: 'patches', baseRevision: 100, revision: 101, patches: [
      { op: 'add', path: ['turnHistory', 'history', 'entitiesByKey', 'current', 'items', 0], value: { type: 'reasoning', text: 'private live progress' } }
    ] })
    await vi.waitFor(() => expect(kernel.getLatest().tasks.find((row: Record<string, any>) => row.key === task.key)?.phase).toBe('running'))
    expect(JSON.stringify(kernel.getLatest())).not.toContain('private live progress')
    bridge.close()
  })

  it('clears an answered canonical question even while runtime waiting flags lag, without reviving on refollow', async () => {
    const child = new FakeCodexProcess()
    child.inProgressTurnIds.add(FIXED_THREAD_IDS[1])
    const desktopSocket = new FakeCodexDesktopSocket()
    const { bridge, platform } = loadCodexBridge(child, () => nativeRegistryText(), desktopSocket)
    const baseline = await bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })
    await new Promise((resolve) => setTimeout(resolve, 0))
    const task = baseline.value.threads[1]
    const kernel = platform.companionKernel
    kernel.attach({ enabled: true, providers: { codex: true, claude: false, cursor: false } })
    const push = (change: Record<string, unknown>) => desktopSocket.push({
      type: 'broadcast', method: 'thread-stream-state-changed', sourceClientId: 'codex-desktop-owner', version: 11,
      params: { hostId: 'local', conversationId: FIXED_THREAD_IDS[1], change }
    })
    const state = { threadRuntimeStatus: { type: 'active', activeFlags: ['waitingOnUserInput'] }, requests: [], turns: [],
      turnHistory: { kind: 'canonical', history: {
        islands: [{ entries: [{ value: 'current' }] }],
        entitiesByKey: { current: { turnId: 'current-live', status: 'inProgress', items: [
          { type: 'agentMessage', id: 'current-q', questions: [{ title: 'private question' }] }
        ] } }
      } }
    }
    push({ type: 'snapshot', revision: 200, conversationState: state })
    await vi.waitFor(() => expect(kernel.getLatest().tasks.find((row: Record<string, any>) => row.key === task.key)?.phase).toBe('waiting-input'))
    push({ type: 'patches', baseRevision: 200, revision: 201, patches: [
      { op: 'add', path: ['turnHistory', 'history', 'entitiesByKey', 'current', 'items', 1], value: {
        type: 'steeringUserMessage', status: 'accepted', input: [{ type: 'text', text:
          '<send_user_message_question_reply>' + JSON.stringify({ questionItemId: JSON.stringify(['request_user_input_async', 'current-q', 0]), question: 'private question', answer: 'private answer' }) + '</send_user_message_question_reply>' }]
      } }
    ] })
    await new Promise((resolve) => setTimeout(resolve, 0))
    await vi.waitFor(() => expect(kernel.getLatest().tasks.find((row: Record<string, any>) => row.key === task.key)?.phase).toBe('running'))
    push({ type: 'snapshot', revision: 202, conversationState: state })
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(kernel.getLatest().tasks.find((row: Record<string, any>) => row.key === task.key)?.phase).toBe('running')
    push({ type: 'patches', baseRevision: 202, revision: 203, patches: [
      { op: 'add', path: ['turnHistory', 'history', 'entitiesByKey', 'current', 'items', 1], value: {
        type: 'agentMessage', id: 'next-q', questions: [{ title: 'private next question' }]
      } }
    ] })
    await vi.waitFor(() => expect(kernel.getLatest().tasks.find((row: Record<string, any>) => row.key === task.key)?.phase).toBe('waiting-input'))
    expect(JSON.stringify(kernel.getLatest())).not.toContain('private answer')
    bridge.close()
  })

  it('restores running from a live Turn patch while runtime and inventory still say interrupted', async () => {
    const child = new FakeCodexProcess()
    child.interruptedTurnIds.add(FIXED_THREAD_IDS[1])
    const desktopSocket = new FakeCodexDesktopSocket()
    const { bridge, platform } = loadCodexBridge(child, () => nativeRegistryText(), desktopSocket)
    const baseline = await bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })
    await new Promise((resolve) => setTimeout(resolve, 0))
    const task = baseline.value.threads[1]
    const kernel = platform.companionKernel
    kernel.attach({ enabled: true, providers: { codex: true, claude: false, cursor: false } })
    const push = (change: Record<string, unknown>) => desktopSocket.push({
      type: 'broadcast', method: 'thread-stream-state-changed', sourceClientId: 'codex-desktop-owner', version: 11,
      params: { hostId: 'local', conversationId: FIXED_THREAD_IDS[1], change }
    })
    push({ type: 'snapshot', revision: 100, conversationState: {
      threadRuntimeStatus: { type: 'idle', activeFlags: [] }, requests: [],
      turns: [{ turnId: `turn-${FIXED_THREAD_IDS[1]}`, turnStartedAtMs: 1_900_000_000_000, status: 'interrupted', items: [] }]
    } })
    await new Promise((resolve) => setTimeout(resolve, 0))
    child.interruptedTurnIds.delete(FIXED_THREAD_IDS[1])
    child.inProgressTurnIds.add(FIXED_THREAD_IDS[1])
    push({ type: 'patches', baseRevision: 100, revision: 101, patches: [
      { op: 'replace', path: ['turns', 0, 'status'], value: 'inProgress' }
    ] })
    await vi.waitFor(() => expect(kernel.getLatest().tasks.find((row: Record<string, any>) => row.key === task.key)?.phase).toBe('running'))
    const runningCount = kernel.getPackage().views.counts.active
    expect(runningCount).toBeGreaterThan(0)
    child.inProgressTurnIds.delete(FIXED_THREAD_IDS[1])
    push({ type: 'patches', baseRevision: 101, revision: 102, patches: [
      { op: 'replace', path: ['turns', 0, 'status'], value: 'completed' }
    ] })
    await vi.waitFor(() => expect(kernel.getLatest().tasks.find((row: Record<string, any>) => row.key === task.key)?.phase).not.toBe('running'))
    expect(kernel.getPackage().views.counts.active).toBe(runningCount - 1)
    bridge.close()
  })

  it('keeps running counts stable through ordinary canonical progress without resubscribing', async () => {
    const child = new FakeCodexProcess()
    child.inProgressTurnIds.add(FIXED_THREAD_IDS[0])
    const desktopSocket = new FakeCodexDesktopSocket()
    desktopSocket.waitingInputSnapshotThreadIds.clear()
    child.statusOverrides.set(FIXED_THREAD_IDS[0], 'active')
    const { bridge, platform } = loadCodexBridge(child, () => nativeRegistryText(), desktopSocket)
    const baseline = await bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })
    await new Promise((resolve) => setTimeout(resolve, 0))
    const task = baseline.value.threads[0]
    const kernel = platform.companionKernel
    kernel.attach({ enabled: true, providers: { codex: true, claude: false, cursor: false } })
    const push = (change: Record<string, unknown>) => desktopSocket.push({
      type: 'broadcast', method: 'thread-stream-state-changed', sourceClientId: 'codex-desktop-owner', version: 11,
      params: { hostId: 'local', conversationId: FIXED_THREAD_IDS[0], change }
    })
    push({ type: 'snapshot', revision: 10, conversationState: {
      threadRuntimeStatus: { type: 'active', activeFlags: [] }, requests: [], turns: [],
      turnHistory: { kind: 'canonical', history: { islands: [{ entries: [{ value: 'entity' }] }], entitiesByKey: {
        entity: { turnId: 'running-turn', status: 'inProgress', items: [{ id: 'tool', type: 'commandExecution', status: 'inProgress' }] }
      } } }
    } })
    await vi.waitFor(() => expect(kernel.getLatest().tasks.find((value: Record<string, any>) => value.key === task.key)?.phase).toBe('running'))
    const runningKeys = () => kernel.getLatest().tasks.filter((value: Record<string, any>) => value.phase === 'running').map((value: Record<string, any>) => value.key).sort()
    const expectedRunning = runningKeys()
    const expectedCount = kernel.getPackage().views.counts.active
    const follows = () => desktopSocket.writes.filter((frame) => frame.method === 'thread-stream-following-changed').length
    const before = follows()
    const recoveriesBefore = (await bridge.readActivitySnapshot({ phaseOnly: true })).value.decisionDiagnostics.waitingEdgeResubscribe
    for (let index = 0; index < 20; index += 1) {
      push({ type: 'patches', baseRevision: 10 + index, revision: 11 + index, patches: [
        { op: 'replace', path: ['turnHistory', 'history', 'entitiesByKey', 'entity', 'items', 0, 'status'], value: index % 2 ? 'completed' : 'inProgress' },
        { op: 'add', path: ['turnHistory', 'history', 'entitiesByKey', 'entity', 'items', 0, 'aggregatedOutput'], value: 'private tool progress' },
        { op: 'replace', path: ['turnHistory', 'history', 'entitiesByKey', 'entity', 'durationMs'], value: index * 100 }
      ] })
      await new Promise((resolve) => setTimeout(resolve, 0))
      expect((await bridge.readActivitySnapshot({ phaseOnly: true })).value.decisionDiagnostics.waitingEdgeResubscribe).toBe(recoveriesBefore)
      expect(follows()).toBe(before)
      expect(runningKeys()).toEqual(expectedRunning)
      expect(kernel.getPackage().views.counts.active).toBe(expectedCount)
    }
    // A real question still changes the public group immediately.
    push({ type: 'patches', baseRevision: 30, revision: 31, patches: [{ op: 'add', path: ['turnHistory', 'history', 'entitiesByKey', 'entity', 'items', 1], value: { type: 'agentMessage', id: 'current-question', questions: [{ title: 'private question' }] } }] })
    await vi.waitFor(() => expect(kernel.getLatest().tasks.find((value: Record<string, any>) => value.key === task.key)?.phase).toBe('waiting-input'))
    expect(follows()).toBe(before)
    expect(kernel.getPackage().views.counts.active).toBe(expectedCount - 1)
    for (let index = 0; index < 3; index++) {
      push({ type: 'patches', baseRevision: 31 + index, revision: 32 + index, patches: [
        { op: 'replace', path: ['turnHistory', 'history', 'entitiesByKey', 'entity', 'items', 0, 'aggregatedOutput'], value: 'private later progress' }
      ] })
      await new Promise((resolve) => setTimeout(resolve, 0))
      expect(kernel.getLatest().tasks.find((value: Record<string, any>) => value.key === task.key)?.phase).toBe('waiting-input')
    }
    expect(JSON.stringify(kernel.getLatest())).not.toContain('private tool progress')
    bridge.close()
  })

  it('tracks GPT async questions through desktop snapshots, partial answers and terminal patches', async () => {
    const child = new FakeCodexProcess()
    const desktopSocket = new FakeCodexDesktopSocket()
    const { bridge, platform } = loadCodexBridge(child, () => nativeRegistryText(), desktopSocket)
    const baseline = await bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })
    await new Promise((resolve) => setTimeout(resolve, 0))
    const task = baseline.value.threads[1]
    const kernel = platform.companionKernel
    kernel.attach({ enabled: true, providers: { codex: true, claude: false, cursor: false } })
    const push = (change: Record<string, unknown>) => desktopSocket.push({
      type: 'broadcast', method: 'thread-stream-state-changed', sourceClientId: 'codex-desktop-owner', version: 11,
      params: { hostId: 'local', conversationId: FIXED_THREAD_IDS[1], change }
    })
    const activity = async () => { await new Promise((resolve) => setTimeout(resolve, 0)); return (await bridge.readActivitySnapshot()).value.entries.find((entry: Record<string, any>) => entry.key === task.key) }
    const answer = (index: number) => ({ type: 'userMessage', content: [{ type: 'text', text:
      '<send_user_message_question_reply>' + JSON.stringify({ questionItemId: JSON.stringify(['request_user_input_async', 'private-question-id', index]), question: 'private question', answer: 'private answer' }) + '</send_user_message_question_reply>' }] })
    push({ type: 'snapshot', revision: 1, conversationState: {
      threadRuntimeStatus: { type: 'active', activeFlags: [] }, requests: [], hasUnreadTurn: false,
      turns: [{ turnId: 'async-turn', status: 'inProgress', items: [{ type: 'agentMessage', id: 'private-question-id', questions: [{ title: 'private question' }, { title: 'second private question' }] }] }]
    } })
    expect(await activity()).toMatchObject({ status: 'active', activeFlags: ['waitingOnUserInput'] })
    expect(JSON.stringify(await activity())).not.toContain('private')
    await vi.waitFor(() => expect(kernel.getLatest().tasks.find((value: Record<string, any>) => value.key === task.key)).toMatchObject({ phase: 'waiting-input', dynamicGroup: 'input' }))
    push({ type: 'patches', baseRevision: 1, revision: 2, patches: [{ op: 'add', path: ['turns', 0, 'items', 1], value: answer(0) }] })
    expect(await activity()).toMatchObject({ activeFlags: ['waitingOnUserInput'] })
    push({ type: 'patches', baseRevision: 2, revision: 3, patches: [{ op: 'add', path: ['turns', 0, 'items', 2], value: answer(1) }] })
    expect((await activity()).activeFlags).not.toContain('waitingOnUserInput')
    push({ type: 'patches', baseRevision: 3, revision: 4, patches: [{ op: 'add', path: ['turns', 0, 'items', 3], value: { type: 'agentMessage', id: 'new-question', questions: [{ title: 'new private question' }] } }] })
    expect(await activity()).toMatchObject({ activeFlags: ['waitingOnUserInput'] })
    push({ type: 'patches', baseRevision: 4, revision: 5, patches: [{ op: 'replace', path: ['turns', 0, 'status'], value: 'completed' }] })
    expect((await activity()).activeFlags).toContain('waitingOnUserInput')
    push({ type: 'patches', baseRevision: 5, revision: 6, patches: [{ op: 'replace', path: ['turns', 0, 'status'], value: 'interrupted' }] })
    expect((await activity()).activeFlags).not.toContain('waitingOnUserInput')
    bridge.close()
  })

  it('preserves a question across partial history and publishes an exact same-Turn swap once', async () => {
    const child = new FakeCodexProcess()
    const threadId = FIXED_THREAD_IDS[1]
    const turnId = `turn-${threadId}`
    const startedAt = Date.now() - 10_000
    child.threadSources.set(threadId, 'user')
    child.turnOverrides.set(threadId, { id: turnId, status: 'inProgress', startedAt })
    const desktopSocket = new FakeCodexDesktopSocket()
    const { bridge, native, platform } = loadCodexBridge(child, () => nativeRegistryText(), desktopSocket)
    const kernel = platform.companionKernel
    const publications: Array<Record<string, any>> = []
    const unsubscribe = kernel.onPackage((value: Record<string, any>) => publications.push(value))
    const push = (change: Record<string, unknown>) => desktopSocket.push({
      type: 'broadcast', method: 'thread-stream-state-changed', sourceClientId: 'codex-desktop-owner', version: 11,
      params: { hostId: 'local', conversationId: threadId, change }
    })
    const question = (id: string) => ({ id, type: 'agentMessage', questions: [{}] })
    const turn = (items: unknown[], itemsView = 'full') => ({
      turnId, status: 'inProgress', turnStartedAtMs: startedAt, itemsView, items
    })
    const snapshot = (revision: number, suppliedTurn: unknown) => push({ type: 'snapshot', revision, conversationState: {
      threadSource: 'user', threadRuntimeStatus: { type: 'active', activeFlags: [] }, requests: [],
      hasUnreadTurn: false, turns: [suppliedTurn]
    } })
    try {
      const baseline = await bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })
      await new Promise((resolve) => setTimeout(resolve, 0))
      const key = baseline.value.threads[1].key
      const member = (value = kernel.getPackage()) => kernel.getCodexDiagnosticMembers(value).get(key)?.[0]
      const phase = (value = kernel.getPackage()) => value.tasks.find((task: Record<string, any>) => task.key === key)?.phase
      kernel.attach({ enabled: true, providers: { codex: true, claude: false, cursor: false } })

      snapshot(10, turn([question('call_question_one')]))
      await vi.waitFor(() => expect(member()?.openRequestRefs).toHaveLength(1))
      const opened = kernel.getPackage()
      const firstRef = member(opened).openRequestRefs[0]
      const inputCount = opened.views.counts.input
      expect(phase(opened)).toBe('waiting-input')

      snapshot(11, turn([], 'partial'))
      await vi.waitFor(() => expect(native.privateBranchEvidence(threadId)?.branches[0]?.requestCoverageIncomplete).toBe(true))
      await vi.waitFor(() => expect(kernel.getPackage().packageRevision).toBeGreaterThan(opened.packageRevision))
      const partial = kernel.getPackage()
      expect(member(partial)).toBeDefined()
      expect(member(partial).openRequestRefs).toBeUndefined()
      expect(phase(partial)).toBe('waiting-input')
      expect(partial.views.counts.input).toBe(inputCount)

      const answer = { id: 'answer-one', type: 'userMessage', content: [{ type: 'text', text:
        '<send_user_message_question_reply>' + JSON.stringify({
          questionItemId: JSON.stringify(['request_user_input_async', 'call_question_one', 0]),
          question: 'fixture question', answer: 'fixture answer'
        }) + '</send_user_message_question_reply>' }] }
      push({ type: 'patches', baseRevision: 11, revision: 12, patches: [
        { op: 'replace', path: ['turns', 0], value: turn([answer, question('call_question_two')]) },
        { op: 'replace', path: ['requests'], value: [] }
      ] })
      await vi.waitFor(() => expect(member()?.openRequestRefs).toHaveLength(1))
      const swapped = kernel.getPackage()
      expect(swapped.packageRevision).toBe(partial.packageRevision + 1)
      expect(publications.filter((value) => value.packageRevision > partial.packageRevision)).toEqual([swapped])
      expect(phase(swapped)).toBe('waiting-input')
      expect(swapped.views.counts.input).toBe(inputCount)
      expect(member(swapped).openRequestRefs[0]).not.toBe(firstRef)
      expect(member(opened).openRequestRefs).toEqual([firstRef])
    } finally {
      unsubscribe()
      bridge.close()
    }
  })

  it('timestamps exact requests, falls back to first observation, and retains Plan input until runtime resumes', async () => {
    const child = new FakeCodexProcess()
    const desktopSocket = new FakeCodexDesktopSocket()
    const { bridge } = loadCodexBridge(child, () => nativeRegistryText(), desktopSocket)
    const baseline = await bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })
    await new Promise((resolve) => setTimeout(resolve, 0))
    const task = baseline.value.threads[1]
    const observedAfter = Date.now()
    const explicitTimes = [
      observedAfter - 5_000,
      observedAfter - 4_000,
      observedAfter - 3_000,
      observedAfter - 2_000,
      observedAfter - 1_000
    ]
    const requests = [
      { type: 'commandExecution', method: 'item/commandExecution/requestApproval', startedAt: explicitTimes[0] },
      { type: 'fileChange', method: 'item/fileChange/requestApproval', startedAt: explicitTimes[1] },
      { type: 'elicitation', method: 'mcpServer/elicitation/request', startedAt: explicitTimes[2] },
      { type: 'userInput', method: 'item/tool/requestUserInput', startedAt: explicitTimes[3] },
      { type: 'plan', method: 'item/plan/requestImplementation', startedAt: explicitTimes[4] },
      {
        type: 'permissions',
        method: 'item/permissions/requestApproval',
        requestId: 'raw-request-id',
        params: { command: 'private command', cwd: '/private/path' }
      }
    ]
    desktopSocket.push({
      type: 'broadcast',
      method: 'thread-stream-state-changed',
      sourceClientId: 'codex-desktop-owner',
      version: 11,
      params: {
        hostId: 'local',
        conversationId: FIXED_THREAD_IDS[1],
        change: {
          type: 'snapshot',
          revision: 1,
          conversationState: {
            threadRuntimeStatus: { type: 'idle', activeFlags: [] },
            requests,
            hasUnreadTurn: false
          }
        }
      }
    })
    await new Promise((resolve) => setTimeout(resolve, 0))
    const first = (await bridge.readActivitySnapshot()).value.entries.find((entry: Record<string, any>) => entry.key === task.key)
    expect(first).toMatchObject({
      status: 'active',
      activeFlags: expect.arrayContaining(['waitingOnApproval', 'waitingOnUserInput']),
      statusAuthority: 'desktop-live'
    })
    expect(first.waitingSince).toBeGreaterThanOrEqual(observedAfter)

    desktopSocket.push({
      type: 'broadcast',
      method: 'thread-stream-state-changed',
      sourceClientId: 'codex-desktop-owner',
      version: 11,
      params: {
        hostId: 'local',
        conversationId: FIXED_THREAD_IDS[1],
        change: {
          type: 'snapshot',
          revision: 2,
          conversationState: {
            threadRuntimeStatus: { type: 'idle', activeFlags: [] },
            requests,
            hasUnreadTurn: false
          }
        }
      }
    })
    await new Promise((resolve) => setTimeout(resolve, 0))
    const replayed = (await bridge.readActivitySnapshot()).value.entries.find((entry: Record<string, any>) => entry.key === task.key)
    expect(replayed.waitingSince).toBe(first.waitingSince)

    desktopSocket.push({
      type: 'broadcast',
      method: 'thread-stream-state-changed',
      sourceClientId: 'codex-desktop-owner',
      version: 11,
      params: {
        hostId: 'local',
        conversationId: FIXED_THREAD_IDS[1],
        change: {
          type: 'patches',
          baseRevision: 2,
          revision: 3,
          patches: [{ op: 'remove', path: ['requests', 5] }]
        }
      }
    })
    await new Promise((resolve) => setTimeout(resolve, 0))
    const fallback = (await bridge.readActivitySnapshot()).value.entries.find((entry: Record<string, any>) => entry.key === task.key)
    expect(fallback.waitingSince).toBe(explicitTimes[4])

    desktopSocket.push({
      type: 'broadcast',
      method: 'thread-stream-state-changed',
      sourceClientId: 'codex-desktop-owner',
      version: 11,
      params: {
        hostId: 'local',
        conversationId: FIXED_THREAD_IDS[1],
        change: {
          type: 'patches',
          baseRevision: 3,
          revision: 4,
          patches: [{ op: 'replace', path: ['requests'], value: [] }]
        }
      }
    })
    await new Promise((resolve) => setTimeout(resolve, 0))
    const retainedPlan = (await bridge.readActivitySnapshot()).value.entries.find((entry: Record<string, any>) => entry.key === task.key)
    expect(retainedPlan).toMatchObject({ status: 'active', activeFlags: ['waitingOnUserInput'], waitingSince: explicitTimes[4] })

    desktopSocket.push({
      type: 'broadcast',
      method: 'thread-stream-state-changed',
      sourceClientId: 'codex-desktop-owner',
      version: 11,
      params: {
        hostId: 'local',
        conversationId: FIXED_THREAD_IDS[1],
        change: {
          type: 'patches',
          baseRevision: 4,
          revision: 5,
          patches: [{ op: 'replace', path: ['threadRuntimeStatus'], value: { type: 'active', activeFlags: [] } }]
        }
      }
    })
    await new Promise((resolve) => setTimeout(resolve, 0))
    const resumed = (await bridge.readActivitySnapshot()).value.entries.find((entry: Record<string, any>) => entry.key === task.key)
    expect(resumed).toMatchObject({ status: 'active', activeFlags: [] })
    expect(resumed).not.toHaveProperty('waitingSince')
    const publicPayload = JSON.stringify((await bridge.readActivitySnapshot()).value)
    expect(publicPayload).not.toContain('raw-request-id')
    expect(publicPayload).not.toContain('private command')
    expect(publicPayload).not.toContain('/private/path')
    expect(publicPayload).not.toContain('requestApproval')
    bridge.close()
  })

  it('keeps distinct first-observation times for identical untimestamped approvals across full snapshots', async () => {
    const child = new FakeCodexProcess()
    const desktopSocket = new FakeCodexDesktopSocket()
    const { bridge } = loadCodexBridge(child, () => nativeRegistryText(), desktopSocket)
    const baseline = await bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })
    const task = baseline.value.threads[1]
    const approval = (requestId: string) => ({
      type: 'permissions',
      method: 'item/permissions/requestApproval',
      requestId
    })
    const snapshot = (revision: number, requests: Record<string, unknown>[]) => ({
      type: 'broadcast',
      method: 'thread-stream-state-changed',
      sourceClientId: 'codex-desktop-owner',
      version: 11,
      params: {
        hostId: 'local',
        conversationId: FIXED_THREAD_IDS[1],
        change: {
          type: 'snapshot',
          revision,
          conversationState: {
            threadRuntimeStatus: { type: 'idle', activeFlags: [] },
            requests,
            hasUnreadTurn: false
          }
        }
      }
    })

    desktopSocket.push(snapshot(1, [approval('approval-a')]))
    await new Promise((resolve) => setTimeout(resolve, 10))
    const first = (await bridge.readActivitySnapshot()).value.entries.find((entry: Record<string, any>) => entry.key === task.key)

    desktopSocket.push(snapshot(2, [approval('approval-a'), approval('approval-b')]))
    await new Promise((resolve) => setTimeout(resolve, 10))
    const second = (await bridge.readActivitySnapshot()).value.entries.find((entry: Record<string, any>) => entry.key === task.key)
    expect(second.waitingSince).toBeGreaterThan(first.waitingSince)

    desktopSocket.push(snapshot(3, [approval('approval-b')]))
    await new Promise((resolve) => setTimeout(resolve, 0))
    const remaining = (await bridge.readActivitySnapshot()).value.entries.find((entry: Record<string, any>) => entry.key === task.key)
    expect(remaining.waitingSince).toBe(second.waitingSince)
    expect(JSON.stringify((await bridge.readActivitySnapshot()).value)).not.toContain('approval-b')
    bridge.close()
  })

  it('uses the latest unresolved Side Chat request time for the parent attention instance', async () => {
    const child = new FakeCodexProcess()
    const desktopSocket = new FakeCodexDesktopSocket()
    const { bridge } = loadCodexBridge(child, () => nativeRegistryText(), desktopSocket)
    const baseline = await bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })
    await new Promise((resolve) => setTimeout(resolve, 0))
    const parent = baseline.value.threads[1]
    const sideThreadId = 'a2345678-1234-4234-8234-123456789abc'
    const parentAt = Date.now() - 2_000
    const childAt = Date.now() - 1_000
    const snapshot = (conversationId: string, requests: Record<string, any>[], sideConversation = false) => ({
      type: 'broadcast',
      method: 'thread-stream-state-changed',
      sourceClientId: 'codex-desktop-owner',
      version: 11,
      params: {
        hostId: 'local',
        conversationId,
        change: {
          type: 'snapshot',
          revision: 1,
          conversationState: {
            ...(sideConversation ? { sideConversation: true, forkedFromId: FIXED_THREAD_IDS[1] } : {}),
            threadRuntimeStatus: { type: 'idle', activeFlags: [] },
            requests,
            hasUnreadTurn: false
          }
        }
      }
    })
    desktopSocket.push(snapshot(FIXED_THREAD_IDS[1], [
      { type: 'userInput', method: 'item/tool/requestUserInput', startedAt: parentAt }
    ]))
    desktopSocket.push(snapshot(sideThreadId, [
      { type: 'permissions', method: 'item/permissions/requestApproval', startedAt: childAt }
    ], true))
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect((await bridge.readActivitySnapshot()).value.entries.find((entry: Record<string, any>) => entry.key === parent.key)).toMatchObject({
      activeFlags: expect.arrayContaining(['waitingOnUserInput', 'waitingOnApproval']),
      waitingSince: childAt
    })
    bridge.close()
  })

  it('defers a hydration-only active patch after completion until a real Turn starts', async () => {
    const child = new FakeCodexProcess()
    const desktopSocket = new FakeCodexDesktopSocket()
    desktopSocket.activeSnapshotThreadIds.add(FIXED_THREAD_IDS[1])
    const { bridge } = loadCodexBridge(child, () => nativeRegistryText(), desktopSocket)
    const baseline = await bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })
    await new Promise((resolve) => setTimeout(resolve, 0))
    const task = baseline.value.threads.find((thread: Record<string, any>) => thread.name === '运行中')
    child.stdout.emit('data', `${JSON.stringify({
      method: 'turn/completed',
      params: {
        threadId: FIXED_THREAD_IDS[1],
        turn: { status: 'completed', startedAt: 1_900_000_000, completedAt: 2_000_000_072 }
      }
    })}\n`)
    await Promise.resolve()
    expect((await bridge.readActivitySnapshot()).value.entries.find((entry: Record<string, any>) => entry.key === task.key)).toMatchObject({
      status: 'active',
      lastTurnStatus: 'completed',
      lastTurnEvidence: 'turn-completed'
    })

    desktopSocket.push({
      type: 'broadcast',
      method: 'thread-stream-state-changed',
      sourceClientId: 'codex-desktop-owner',
      version: 11,
      params: {
        hostId: 'local',
        conversationId: FIXED_THREAD_IDS[1],
        change: {
          type: 'patches',
          baseRevision: 1,
          revision: 2,
          patches: [{ op: 'replace', path: ['threadRuntimeStatus', 'type'], value: 'active' }]
        }
      }
    })
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect((await bridge.readActivitySnapshot()).value.entries.find((entry: Record<string, any>) => entry.key === task.key)).toMatchObject({
      status: 'active',
      activeFlags: [],
      statusAuthority: 'desktop-live',
      activityEvidence: 'initial-snapshot',
      lastTurnStatus: 'completed'
    })

    child.stdout.emit('data', `${JSON.stringify({
      method: 'turn/started',
      params: {
        threadId: FIXED_THREAD_IDS[1],
        turn: { status: 'inProgress', startedAt: 2_000_000_073 }
      }
    })}\n`)
    await Promise.resolve()
    expect((await bridge.readActivitySnapshot()).value.entries.find((entry: Record<string, any>) => entry.key === task.key)).toMatchObject({
      status: 'active',
      statusAuthority: 'app-server-live',
      activityEvidence: 'activity-event',
      lastTurnStatus: 'inProgress'
    })
    bridge.close()
  })

  it('folds an inventory-listed Side Chat into its paginated root without treating dispatch as read evidence', async () => {
    const child = new FakeCodexProcess()
    child.statusOverrides.set(FIXED_THREAD_IDS[1], 'idle')
    const parentThreadId = FIXED_THREAD_IDS[3]
    const sideThreadId = child.createdThreadId
    child.includeCreatedThreadInInventory = true
    child.inventoryPageSize = 1
    child.sessionIds.set(parentThreadId, 'shared-side-session')
    child.sessionIds.set(sideThreadId, 'shared-side-session')
    child.forkedFromIds.set(sideThreadId, parentThreadId)
    const desktopSocket = new FakeCodexDesktopSocket()
    desktopSocket.streamOwnerConnected = false
    const context = loadCodexBridge(child, () => nativeRegistryTextWithUnread([sideThreadId]), desktopSocket)
    const baseline = await context.bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })
    const parent = baseline.value.threads.find((thread: Record<string, any>) => thread.name === '跨端未知')

    expect(parent).toBeTruthy()
    expect(baseline.value.threads).toHaveLength(5)
    expect(baseline.value.threads.some((thread: Record<string, any>) => thread.name === '刚创建的待输入任务')).toBe(false)
    expect(JSON.stringify(baseline.value)).not.toContain(sideThreadId)
    expect(child.writes.filter((frame) => frame.method === 'thread/list' && frame.params?.archived !== true).length).toBeGreaterThan(1)

    const privateEvidence = context.native.privateBranchEvidence(parentThreadId)
    expect(privateEvidence).toMatchObject({
      key: parent.key,
      branches: expect.arrayContaining([
        expect.objectContaining({ branchKind: 'main' }),
        expect.objectContaining({
          branchKind: 'side',
          lastTurnStatus: 'completed',
          unreadKnown: true,
          hasUnreadTurn: true
        })
      ])
    })
    expect(JSON.stringify(privateEvidence)).not.toContain(sideThreadId)

    const kernel = seedSingleCodexKernelTask(context, baseline, parent)
    expect(kernel.getPackage()).toMatchObject({
      // V7 gives terminal unread evidence priority over interaction guesses.
      tasks: [{ key: parent.key, phase: 'completed', unreadKnown: true, unread: true }],
      views: { counts: { active: 0, unread: 1 } }
    })
    expect(kernel.getPackage().tasks).toHaveLength(1)

    child.turnOverrides.set(sideThreadId, {
      id: `live-${sideThreadId}`,
      status: 'inProgress',
      startedAt: 2_000_000_200
    })
    child.stdout.emit('data', `${JSON.stringify({
      method: 'turn/started',
      params: {
        threadId: sideThreadId,
        turn: { id: `live-${sideThreadId}`, status: 'inProgress', startedAt: 2_000_000_200 }
      }
    })}\n`)
    await vi.waitFor(() => expect(context.native.privateBranchEvidence(parentThreadId)?.branches).toEqual(expect.arrayContaining([
      expect.objectContaining({ branchKind: 'side', lastTurnStatus: 'inProgress' })
    ])))
    const appServerBranches = context.native.privateBranchEvidence(parentThreadId)?.branches || []
    const sideRef = appServerBranches.find((branch: Record<string, any>) => branch.branchKind === 'side')?.ref
    expect(appServerBranches.find((branch: Record<string, any>) => branch.branchKind === 'side')).toMatchObject({
      statusAuthority: 'app-server-live',
      lastTurnStatus: 'inProgress'
    })
    expect(appServerBranches.find((branch: Record<string, any>) => branch.branchKind === 'main')).not.toMatchObject({
      statusAuthority: 'app-server-live',
      lastTurnStatus: 'inProgress'
    })
    expect(kernel.getPackage().tasks.find((task: Record<string, any>) => task.key === parent.key))
      .toMatchObject({ phase: 'running', unreadKnown: true, unread: true })
    expect(kernel.getPackage().views.counts).toMatchObject({ active: 1, unread: 0 })

    // The live App Server event arrives before Desktop's topology/activity
    // snapshot. The later snapshot must enrich the same private branch, not
    // recreate the Side Chat as a public root.
    desktopSocket.push({
      type: 'broadcast',
      method: 'thread-stream-state-changed',
      sourceClientId: 'codex-desktop-owner',
      version: 11,
      params: {
        hostId: 'local',
        conversationId: sideThreadId,
        change: {
          type: 'snapshot',
          revision: 1,
          conversationState: {
            sideConversation: true,
            forkedFromId: parentThreadId,
            threadRuntimeStatus: { type: 'active', activeFlags: [] },
            resumeState: '',
            hasUnreadTurn: true,
            requests: []
          }
        }
      }
    })
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(context.native.privateBranchEvidence(parentThreadId)?.branches
      .find((branch: Record<string, any>) => branch.branchKind === 'side')?.ref).toBe(sideRef)
    expect(kernel.getPackage().tasks.find((task: Record<string, any>) => task.key === parent.key))
      .toMatchObject({ phase: 'running', unread: true })
    expect(kernel.getPackage().views.counts).toMatchObject({ active: 1, unread: 0 })

    child.turnOverrides.set(sideThreadId, {
      id: `live-${sideThreadId}`,
      status: 'completed',
      startedAt: 2_000_000_200,
      completedAt: 2_000_000_220
    })
    child.stdout.emit('data', `${JSON.stringify({
      method: 'turn/completed',
      params: {
        threadId: sideThreadId,
        turn: {
          id: `live-${sideThreadId}`,
          status: 'completed',
          startedAt: 2_000_000_200,
          completedAt: 2_000_000_220
        }
      }
    })}\n`)
    await vi.waitFor(() => expect(context.native.privateBranchEvidence(parentThreadId)?.branches).toEqual(expect.arrayContaining([
      expect.objectContaining({ branchKind: 'side', lastTurnStatus: 'completed' })
    ])))
    // Turn completion alone closes the execution edge, while the prior Desktop
    // snapshot still says active. The matching idle patch supplies the exact
    // lifecycle closure required before V6 may terminalize the root.
    desktopSocket.push({
      type: 'broadcast',
      method: 'thread-stream-state-changed',
      sourceClientId: 'codex-desktop-owner',
      version: 11,
      params: {
        hostId: 'local',
        conversationId: sideThreadId,
        change: {
          type: 'patches',
          baseRevision: 1,
          revision: 2,
          patches: [{ op: 'replace', path: ['threadRuntimeStatus', 'type'], value: 'idle' }]
        }
      }
    })
    await vi.waitFor(() => expect(kernel.getPackage().tasks.find((task: Record<string, any>) => task.key === parent.key))
      .toMatchObject({ phase: 'completed', unreadKnown: true, unread: true }))
    expect(kernel.getPackage().tasks.find((task: Record<string, any>) => task.key === parent.key))
      .toMatchObject({ phase: 'completed', unreadKnown: true, unread: true })
    expect(kernel.getPackage().views.counts).toMatchObject({ active: 0, unread: 1 })

    await expect(context.bridge.openThread(parent.actionAlias)).resolves.toMatchObject({
      outcome: 'dispatched',
      confirmsRead: false,
      handoff: { stage: 'dispatched' }
    })
    expect(context.native.openedReadAcknowledgements()).toEqual([])
    expect(kernel.getPackage().tasks.find((task: Record<string, any>) => task.key === parent.key))
      .toMatchObject({ phase: 'completed', unreadKnown: true, unread: true })
    expect(kernel.getPackage().views.counts).toMatchObject({ active: 0, unread: 1 })
    expect(kernel.getPackage().views.counts).toMatchObject({ active: 0, unread: 1 })
    await context.bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })
    expect(context.native.openedReadAcknowledgements()).toEqual([])
    expect(context.native.privateBranchEvidence(parentThreadId)?.branches).toEqual(expect.arrayContaining([
      expect.objectContaining({ branchKind: 'side', unreadKnown: true, hasUnreadTurn: true })
    ]))
    expect(kernel.getPackage().tasks.find((task: Record<string, any>) => task.key === parent.key))
      .toMatchObject({ phase: 'completed', unread: true })

    child.archivedIds.add(sideThreadId)
    context.triggerCodexMembershipRecoveryCheck()
    await vi.waitFor(() => expect(context.native.privateBranchEvidence(parentThreadId)?.branches).toHaveLength(1))
    await context.bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })
    expect(context.native.privateBranchEvidence(parentThreadId)?.branches).toHaveLength(1)
    expect(kernel.getPackage().tasks.filter((task: Record<string, any>) => task.key === parent.key)).toHaveLength(1)
    expect(kernel.getPackage().tasks.some((task: Record<string, any>) => task.displayName === '刚创建的待输入任务')).toBe(false)
    expect(JSON.stringify(context.diagnosticEvents)).not.toContain(sideThreadId)
    expect(context.diagnosticEvents).toContainEqual(expect.objectContaining({
      event: 'side-topology-decision',
      outcome: 'merged'
    }))
    context.bridge.close()
  })

  it('persists Desktop Side relation hints and recovers the running child after a preload reload', async () => {
    const parentThreadId = FIXED_THREAD_IDS[2]
    const sideThreadId = 'a2345678-1234-4234-8234-123456789abc'
    const dbStorageHarness = { values: new Map<string, unknown>(), writes: [] as string[] }
    const child = new FakeCodexProcess()
    child.turnOverrides.set(sideThreadId, { id: `live-${sideThreadId}`, status: 'inProgress', startedAt: 2_000_000_300 })
    const desktopSocket = new FakeCodexDesktopSocket()
    desktopSocket.sideConversationParents.set(sideThreadId, parentThreadId)
    desktopSocket.activeSnapshotThreadIds.add(sideThreadId)
    const first = loadCodexBridge(child, () => nativeRegistryText(), desktopSocket, false, true, null, false, dbStorageHarness)
    await first.bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })
    await new Promise((resolve) => setTimeout(resolve, 0))
    desktopSocket.push({
      type: 'broadcast',
      method: 'thread-stream-state-changed',
      sourceClientId: 'codex-desktop-owner',
      version: 11,
      params: {
        hostId: 'local',
        conversationId: sideThreadId,
        change: {
          type: 'snapshot',
          revision: 1,
          conversationState: {
            sideConversation: true,
            forkedFromId: parentThreadId,
            threadRuntimeStatus: { type: 'active', activeFlags: [] },
            resumeState: '',
            requests: []
          }
        }
      }
    })
    await new Promise((resolve) => setTimeout(resolve, 80))
    const stored = dbStorageHarness.values.get('eypc/codex/desktop-side-relations/v1') as Record<string, any>
    expect(stored).toMatchObject({ version: 1 })
    expect(stored.relations).toEqual([{ threadId: sideThreadId, parentThreadId, observedAt: expect.any(Number) }])
    first.bridge.close()

    // A fresh preload process over the same dbStorage models the plugin reload.
    const child2 = new FakeCodexProcess()
    child2.turnOverrides.set(sideThreadId, { id: `live-${sideThreadId}`, status: 'inProgress', startedAt: 2_000_000_300 })
    const desktopSocket2 = new FakeCodexDesktopSocket()
    desktopSocket2.sideConversationParents.set(sideThreadId, parentThreadId)
    desktopSocket2.activeSnapshotThreadIds.add(sideThreadId)
    const second = loadCodexBridge(child2, () => nativeRegistryText(), desktopSocket2, false, true, null, false, dbStorageHarness)
    const baseline = await second.bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })
    const task = baseline.value.threads[2]
    expect(second.diagnosticEvents).toContainEqual(expect.objectContaining({
      event: 'side-relation-hints-restored',
      details: expect.objectContaining({ count: 1 })
    }))
    await vi.waitFor(() => expect(desktopSocket2.writes.some((message) => message.method === 'thread-stream-following-changed'
      && message.params?.conversationId === sideThreadId
      && message.params?.following === true)).toBe(true))
    await vi.waitFor(async () => {
      expect((await second.bridge.readActivitySnapshot()).value.entries
        .find((entry: Record<string, any>) => entry.key === task.key)).toMatchObject({ status: 'active' })
    })
    const privateEvidence = second.native.privateBranchEvidence(parentThreadId)
    expect(privateEvidence?.branches).toEqual(expect.arrayContaining([
      expect.objectContaining({ branchKind: 'side' })
    ]))
    expect(JSON.stringify(privateEvidence)).not.toContain(sideThreadId)
    expect(JSON.stringify(second.diagnosticEvents)).not.toContain(sideThreadId)

    // Archiving the child retires the relation and the persisted hint together.
    desktopSocket2.push({
      type: 'broadcast',
      method: 'thread-archived',
      sourceClientId: 'codex-desktop-owner',
      version: 2,
      params: { hostId: 'local', conversationId: sideThreadId }
    })
    await new Promise((resolve) => setTimeout(resolve, 80))
    const cleared = dbStorageHarness.values.get('eypc/codex/desktop-side-relations/v1') as Record<string, any>
    expect(cleared.relations).toEqual([])
    second.bridge.close()
  })

  it('does not fabricate running from a restored side relation hint alone', async () => {
    const parentThreadId = FIXED_THREAD_IDS[2]
    const sideThreadId = 'a2345678-1234-4234-8234-123456789abc'
    const dbStorageHarness = { values: new Map<string, unknown>(), writes: [] as string[] }
    dbStorageHarness.values.set('eypc/codex/desktop-side-relations/v1', {
      version: 1,
      relations: [{ threadId: sideThreadId, parentThreadId, observedAt: Date.now() }],
      updatedAt: Date.now()
    })
    const child = new FakeCodexProcess()
    const desktopSocket = new FakeCodexDesktopSocket()
    // Nobody rebroadcasts the followed child: the hint alone must stay inert.
    desktopSocket.streamOwnerConnected = false
    const context = loadCodexBridge(child, () => nativeRegistryText(), desktopSocket, false, true, null, false, dbStorageHarness)
    const baseline = await context.bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })
    const task = baseline.value.threads[2]
    expect(context.diagnosticEvents).toContainEqual(expect.objectContaining({
      event: 'side-relation-hints-restored',
      details: expect.objectContaining({ count: 1 })
    }))
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect((await context.bridge.readActivitySnapshot()).value.entries
      .find((entry: Record<string, any>) => entry.key === task.key)).toMatchObject({ status: 'idle' })
    context.bridge.close()
  })

  it('drops expired persisted side relation hints instead of restoring them', async () => {
    const parentThreadId = FIXED_THREAD_IDS[2]
    const sideThreadId = 'a2345678-1234-4234-8234-123456789abc'
    const dbStorageHarness = { values: new Map<string, unknown>(), writes: [] as string[] }
    dbStorageHarness.values.set('eypc/codex/desktop-side-relations/v1', {
      version: 1,
      relations: [{ threadId: sideThreadId, parentThreadId, observedAt: Date.now() - 49 * 60 * 60 * 1000 }],
      updatedAt: Date.now()
    })
    const child = new FakeCodexProcess()
    const desktopSocket = new FakeCodexDesktopSocket()
    const context = loadCodexBridge(child, () => nativeRegistryText(), desktopSocket, false, true, null, false, dbStorageHarness)
    await context.bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(context.diagnosticEvents).not.toContainEqual(expect.objectContaining({
      event: 'side-relation-hints-restored'
    }))
    expect(desktopSocket.writes.some((message) => message.method === 'thread-stream-following-changed'
      && message.params?.conversationId === sideThreadId)).toBe(false)
    context.bridge.close()
  })

  it('opens live from a fresh inProgress latest turn on an idle inventory Side row and re-verifies instead of trusting cache', async () => {
    const child = new FakeCodexProcess()
    const parentThreadId = FIXED_THREAD_IDS[3]
    const sideThreadId = child.createdThreadId
    child.includeCreatedThreadInInventory = true
    child.sessionIds.set(parentThreadId, 'shared-side-session')
    child.sessionIds.set(sideThreadId, 'shared-side-session')
    child.forkedFromIds.set(sideThreadId, parentThreadId)
    child.statusOverrides.set(sideThreadId, 'idle')
    const desktopSocket = new FakeCodexDesktopSocket()
    desktopSocket.streamOwnerConnected = false
    const context = loadCodexBridge(child, () => nativeRegistryText(), desktopSocket)
    const baseline = await context.bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })
    const parent = baseline.value.threads.find((thread: Record<string, any>) => thread.name === '跨端未知')
    expect(parent).toBeTruthy()
    const kernel = seedSingleCodexKernelTask(context, baseline, parent)
    expect(kernel.getPackage().tasks.find((task: Record<string, any>) => task.key === parent.key))
      .toMatchObject({ phase: 'completed' })

    // The turn starts while the App Server row still reads idle: the fresh
    // targeted latest-Turn read is the verification and must open live.
    child.turnOverrides.set(sideThreadId, { id: `live-${sideThreadId}`, status: 'inProgress', startedAt: 2_000_000_200 })
    context.native.markCodexThreadTurnStatusDirty(sideThreadId)
    const liveSnapshot = await context.bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })
    const liveBranches = context.native.privateBranchEvidence(parentThreadId)?.branches || []
    expect(liveBranches.find((branch: Record<string, any>) => branch.branchKind === 'side')).toMatchObject({
      statusAuthority: 'app-server-live',
      lastTurnStatus: 'inProgress'
    })
    // The same branch evidence flows into the Kernel with the next activity
    // push, exactly as the event lane and host reconciliation deliver it.
    expect(context.native.applyCodexActivityToCompanionKernel({
      generation: Number(liveSnapshot.value.activityGeneration) + 1,
      receivedAt: 2_000_000_000_000,
      inventoryChanged: false,
      entries: [{ key: parent.key }]
    })).toBe(true)
    expect(kernel.getPackage().tasks.find((task: Record<string, any>) => task.key === parent.key))
      .toMatchObject({ phase: 'running' })
    expect(context.diagnosticEvents).toContainEqual(expect.objectContaining({
      event: 'side-topology-decision',
      details: expect.objectContaining({ recoveredLiveCount: 1 })
    }))

    // The turn later completes. A dirty-driven rescan of another thread must
    // not trust the cached inProgress: the contradictory row is re-read fresh
    // and settles as completed.
    child.turnOverrides.set(sideThreadId, {
      id: `live-${sideThreadId}`,
      status: 'completed',
      startedAt: 2_000_000_200,
      completedAt: 2_000_000_260
    })
    context.native.markCodexThreadTurnStatusDirty(FIXED_THREAD_IDS[0])
    const settledSnapshot = await context.bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })
    const settledBranches = context.native.privateBranchEvidence(parentThreadId)?.branches || []
    expect(settledBranches.find((branch: Record<string, any>) => branch.branchKind === 'side')).toMatchObject({
      lastTurnStatus: 'completed'
    })
    expect(context.native.applyCodexActivityToCompanionKernel({
      generation: Number(settledSnapshot.value.activityGeneration) + 1,
      receivedAt: 2_000_000_000_001,
      inventoryChanged: false,
      entries: [{ key: parent.key }]
    })).toBe(true)
    expect(kernel.getPackage().tasks.find((task: Record<string, any>) => task.key === parent.key))
      .toMatchObject({ phase: 'completed' })
    expect(JSON.stringify(context.diagnosticEvents)).not.toContain(sideThreadId)
    context.bridge.close()
  })

  it('expires a former standalone child alias when later inventory lineage attaches it to a root', async () => {
    const child = new FakeCodexProcess()
    child.includeCreatedThreadInInventory = true
    const parentThreadId = FIXED_THREAD_IDS[2]
    const sideThreadId = child.createdThreadId
    const { bridge, openExternal, native } = loadCodexBridge(child, () => nativeRegistryText())
    const standalone = await bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })
    const staleChild = standalone.value.threads.find((thread: Record<string, any>) => thread.name === '刚创建的待输入任务')
    expect(staleChild?.actionAlias).toEqual(expect.any(String))

    native.invalidateCodexThreadList('state-file')
    const unchanged = await bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })
    expect(unchanged.value.threads.find((row: Record<string, any>) => row.key === staleChild.key)?.actionAlias).toBe(staleChild.actionAlias)

    child.sessionIds.set(parentThreadId, 'shared-session')
    child.sessionIds.set(sideThreadId, 'shared-session')
    child.forkedFromIds.set(sideThreadId, parentThreadId)
    native.invalidateCodexThreadList('state-file')
    const rooted = await bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })
    expect(rooted.value.threads.some((thread: Record<string, any>) => thread.name === '刚创建的待输入任务')).toBe(false)
    await expect(bridge.openThread(staleChild.actionAlias)).resolves.toMatchObject({
      outcome: 'failed',
      errorCode: 'expired-alias'
    })
    expect(openExternal).not.toHaveBeenCalledWith(`codex://threads/${sideThreadId}`)
    bridge.close()
  })

  it('queries Side Chat Turns by child id and replays multiple child activity after inventory rebuild', async () => {
    const child = new FakeCodexProcess()
    child.interruptedTurnIds.add(FIXED_THREAD_IDS[3])
    const desktopSocket = new FakeCodexDesktopSocket()
    const { bridge } = loadCodexBridge(child, () => nativeRegistryText(), desktopSocket)
    const baseline = await bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })
    await new Promise((resolve) => setTimeout(resolve, 0))
    const parent = baseline.value.threads[3]
    const firstChildId = child.createdThreadId
    const secondChildId = 'a2345678-1234-4234-8234-123456789abc'
    child.inProgressTurnIds.add(firstChildId)

    desktopSocket.push({
      type: 'broadcast',
      method: 'thread-stream-state-changed',
      sourceClientId: 'codex-desktop-owner',
      version: 11,
      params: {
        hostId: 'local',
        conversationId: firstChildId,
        change: {
          type: 'snapshot',
          revision: 1,
          conversationState: {
            sideConversation: true,
            forkedFromId: FIXED_THREAD_IDS[3],
            threadRuntimeStatus: { type: 'active', activeFlags: [] },
            resumeState: '',
            hasUnreadTurn: false,
            requests: []
          }
        }
      }
    })
    await new Promise((resolve) => setTimeout(resolve, 0))
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(child.writes.some((frame) => frame.method === 'thread/turns/list' && frame.params?.limit === 1 && frame.params?.threadId === firstChildId)).toBe(true)
    expect((await bridge.readActivitySnapshot()).value.entries.find((entry: Record<string, any>) => entry.key === parent.key)).toMatchObject({
      status: 'active',
      lastTurnStatus: 'inProgress'
    })

    desktopSocket.push({
      type: 'broadcast',
      method: 'thread-stream-state-changed',
      sourceClientId: 'codex-desktop-owner',
      version: 11,
      params: {
        hostId: 'local',
        conversationId: firstChildId,
        change: {
          type: 'patches',
          baseRevision: 1,
          revision: 2,
          patches: [{ op: 'add', path: ['requests', 0], value: { type: 'userInput', method: 'requestUserInput' } }]
        }
      }
    })
    desktopSocket.push({
      type: 'broadcast',
      method: 'thread-stream-state-changed',
      sourceClientId: 'codex-desktop-owner',
      version: 11,
      params: {
        hostId: 'local',
        conversationId: secondChildId,
        change: {
          type: 'snapshot',
          revision: 1,
          conversationState: {
            sideConversation: true,
            forkedFromId: FIXED_THREAD_IDS[3],
            threadRuntimeStatus: { type: 'active', activeFlags: ['waitingOnApproval'] },
            resumeState: '',
            hasUnreadTurn: false,
            requests: []
          }
        }
      }
    })
    await new Promise((resolve) => setTimeout(resolve, 0))
    await new Promise((resolve) => setTimeout(resolve, 0))

    const active = (await bridge.readActivitySnapshot()).value.entries.find((entry: Record<string, any>) => entry.key === parent.key)
    expect(active).toMatchObject({
      status: 'active',
      activeFlags: expect.arrayContaining(['waitingOnUserInput', 'waitingOnApproval']),
      lastTurnStatus: 'inProgress'
    })

    await bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })
    expect((await bridge.readActivitySnapshot()).value.entries.find((entry: Record<string, any>) => entry.key === parent.key)).toMatchObject({
      status: 'active',
      activeFlags: expect.arrayContaining(['waitingOnUserInput', 'waitingOnApproval']),
      lastTurnStatus: 'inProgress'
    })

    const readsBeforeExit = child.writes.filter((frame) => frame.method === 'thread/turns/list' && frame.params?.limit === 1).length
    desktopSocket.push({
      type: 'broadcast',
      method: 'thread-stream-state-changed',
      sourceClientId: 'codex-desktop-owner',
      version: 11,
      params: {
        hostId: 'local',
        conversationId: firstChildId,
        change: {
          type: 'patches',
          baseRevision: 2,
          revision: 3,
          patches: [
            { op: 'remove', path: ['requests', 0] },
            { op: 'replace', path: ['threadRuntimeStatus', 'type'], value: 'idle' }
          ]
        }
      }
    })
    desktopSocket.push({
      type: 'broadcast',
      method: 'thread-stream-state-changed',
      sourceClientId: 'codex-desktop-owner',
      version: 11,
      params: {
        hostId: 'local',
        conversationId: secondChildId,
        change: {
          type: 'patches',
          baseRevision: 1,
          revision: 2,
          patches: [{ op: 'replace', path: ['threadRuntimeStatus', 'type'], value: 'idle' }]
        }
      }
    })
    await new Promise((resolve) => setTimeout(resolve, 0))
    await new Promise((resolve) => setTimeout(resolve, 0))

    const exitReads = child.writes
      .filter((frame) => frame.method === 'thread/turns/list' && frame.params?.limit === 1)
      .slice(readsBeforeExit)
    expect(exitReads.some((frame) => frame.params?.threadId === secondChildId)).toBe(true)
    bridge.close()
  })

  it('rebuilds current runtime and unresolved-request states from refollow snapshots after an IPC reset', async () => {
    const child = new FakeCodexProcess()
    const desktopSocket = new FakeCodexDesktopSocket()
    const { bridge } = loadCodexBridge(child, () => nativeRegistryTextWithUnread([]), desktopSocket)
    const baseline = await bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })
    await new Promise((resolve) => setTimeout(resolve, 0))

    desktopSocket.waitingInputSnapshotThreadIds.delete(FIXED_THREAD_IDS[0])
    desktopSocket.waitingApprovalSnapshotThreadIds.add(FIXED_THREAD_IDS[1])
    desktopSocket.planImplementationSnapshotThreadIds.add(FIXED_THREAD_IDS[2])
    desktopSocket.activeSnapshotThreadIds.add(FIXED_THREAD_IDS[3])
    child.inProgressTurnIds.add(FIXED_THREAD_IDS[3])
    desktopSocket.push({
      type: 'broadcast',
      method: 'ipc-connection-reset',
      sourceClientId: 'codex-desktop-owner',
      version: 1,
      params: {}
    })
    await new Promise((resolve) => setTimeout(resolve, 0))
    await new Promise((resolve) => setTimeout(resolve, 0))
    await new Promise((resolve) => setTimeout(resolve, 0))

    const entries = (await bridge.readActivitySnapshot()).value.entries
    expect(entries.find((entry: Record<string, any>) => entry.key === baseline.value.threads[0].key)).toMatchObject({
      status: 'idle',
      activeFlags: [],
      lastTurnStatus: 'completed'
    })
    expect(entries.find((entry: Record<string, any>) => entry.key === baseline.value.threads[1].key)).toMatchObject({
      status: 'active',
      activeFlags: ['waitingOnApproval'],
      planImplementationOnly: false
    })
    expect(entries.find((entry: Record<string, any>) => entry.key === baseline.value.threads[2].key)).toMatchObject({
      status: 'active',
      activeFlags: ['waitingOnUserInput'],
      planImplementationOnly: true
    })
    expect(entries.find((entry: Record<string, any>) => entry.key === baseline.value.threads[3].key)).toMatchObject({
      status: 'active',
      activeFlags: [],
      lastTurnStatus: 'inProgress'
    })
    bridge.close()
  })

  it('retains only known Side Chat topology across bridge close/reopen and reconciles a recovered idle child', async () => {
    const child = new FakeCodexProcess(false, false)
    child.interruptedTurnIds.add(FIXED_THREAD_IDS[3])
    const desktopSocket = new FakeCodexDesktopSocket()
    const knownChildId = child.createdThreadId
    const unknownChildId = 'b2345678-1234-4234-8234-123456789abc'
    desktopSocket.sideConversationParents.set(knownChildId, FIXED_THREAD_IDS[3])
    desktopSocket.waitingInputSnapshotThreadIds.add(knownChildId)
    child.inProgressTurnIds.add(knownChildId)
    const { bridge, native } = loadCodexBridge(child, () => nativeRegistryTextWithUnread([]), desktopSocket)
    const baseline = await bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })
    await new Promise((resolve) => setTimeout(resolve, 0))
    const parent = baseline.value.threads[3]

    desktopSocket.push({
      type: 'broadcast',
      method: 'thread-stream-state-changed',
      sourceClientId: 'codex-desktop-owner',
      version: 11,
      params: {
        hostId: 'local',
        conversationId: knownChildId,
        change: {
          type: 'snapshot',
          revision: 1,
          conversationState: {
            sideConversation: true,
            forkedFromId: FIXED_THREAD_IDS[3],
            threadRuntimeStatus: { type: 'active', activeFlags: [] },
            resumeState: '',
            hasUnreadTurn: false,
            requests: [{ type: 'userInput', method: 'requestUserInput' }]
          }
        }
      }
    })
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect((await bridge.readActivitySnapshot()).value.entries.find((entry: Record<string, any>) => entry.key === parent.key)).toMatchObject({
      status: 'active',
      activeFlags: ['waitingOnUserInput']
    })

    const writesBeforeServerReset = desktopSocket.writes.length
    desktopSocket.waitingInputSnapshotThreadIds.delete(knownChildId)
    child.inProgressTurnIds.delete(knownChildId)
    native.resetCodexThreadSessionState()
    await bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })
    await new Promise((resolve) => setTimeout(resolve, 0))
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(desktopSocket.writes.slice(writesBeforeServerReset).some((message) => message.method === 'thread-stream-following-changed'
      && message.params?.conversationId === knownChildId
      && message.params?.following === true)).toBe(true)

    bridge.close()
    await new Promise((resolve) => setTimeout(resolve, 0))
    const writesBeforeReopen = desktopSocket.writes.length
    const latestTurnReadsBeforeReopen = child.writes.filter((frame) => frame.method === 'thread/turns/list'
      && frame.params?.limit === 1
      && frame.params?.threadId === knownChildId).length
    desktopSocket.unreadSnapshotThreadIds.delete(knownChildId)
    desktopSocket.sideConversationParents.set(unknownChildId, FIXED_THREAD_IDS[3])

    const reopened = await bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })
    await new Promise((resolve) => setTimeout(resolve, 0))
    await new Promise((resolve) => setTimeout(resolve, 0))
    await new Promise((resolve) => setTimeout(resolve, 0))

    const reopenWrites = desktopSocket.writes.slice(writesBeforeReopen)
    expect(reopenWrites.some((message) => message.method === 'thread-stream-following-changed'
      && message.params?.conversationId === knownChildId
      && message.params?.following === true)).toBe(true)
    expect(reopenWrites.some((message) => message.method === 'thread-stream-following-changed'
      && message.params?.conversationId === unknownChildId)).toBe(false)
    expect(child.writes.filter((frame) => frame.method === 'thread/turns/list'
      && frame.params?.limit === 1
      && frame.params?.threadId === knownChildId).length).toBeGreaterThan(latestTurnReadsBeforeReopen)
    expect((await bridge.readActivitySnapshot()).value.entries.find((entry: Record<string, any>) => entry.key === reopened.value.threads[3].key)).toMatchObject({
      status: 'idle',
      activeFlags: [],
      lastTurnStatus: 'interrupted',
      hasUnreadTurn: false
    })
    const recoveredBranches = native.privateBranchEvidence(FIXED_THREAD_IDS[3])?.branches || []
    expect(recoveredBranches.find((branch: Record<string, any>) => branch.branchKind === 'main')).toMatchObject({ lastTurnStatus: 'interrupted' })
    expect(recoveredBranches.find((branch: Record<string, any>) => branch.branchKind === 'side')).toMatchObject({ lastTurnStatus: 'completed' })
    bridge.close()
  })

  it('retires a Desktop-only active Side after complete inventory and exact empty-Turn checks agree it is gone', async () => {
    vi.useFakeTimers()
    try {
      const child = new FakeCodexProcess()
      const desktopSocket = new FakeCodexDesktopSocket()
      const context = loadCodexBridge(child, () => nativeRegistryTextWithUnread([]), desktopSocket)
      const { bridge, native } = context
      const baseline = await readInventoryWithFakeTimers({ bridge })
      await vi.advanceTimersByTimeAsync(0)
      const parentThreadId = FIXED_THREAD_IDS[3]
      const parent = baseline.value.threads[3]
      const kernel = seedSingleCodexKernelTask(context, baseline, parent)
      const publicDeltas: Array<Array<Record<string, any>>> = []
      const stopPublicDeltas = bridge.onActivityChanged((...args: Array<Record<string, any>>) => publicDeltas.push(args))
      const sideThreadId = 'a2345678-1234-4234-8234-123456789abc'

      // The initial idle snapshot can already trigger the first exact read.
      child.emptyTurnIds.add(sideThreadId)
      desktopSocket.push({
        type: 'broadcast',
        method: 'thread-stream-state-changed',
        sourceClientId: 'codex-desktop-owner',
        version: 11,
        params: {
          hostId: 'local',
          conversationId: sideThreadId,
          change: {
            type: 'snapshot',
            revision: 1,
            conversationState: {
              sideConversation: true,
              forkedFromId: parentThreadId,
              threadRuntimeStatus: { type: 'idle', activeFlags: [] },
              resumeState: '',
              hasUnreadTurn: false,
              requests: []
            }
          }
        }
      })
      child.stdout.emit('data', `${JSON.stringify({
        method: 'turn/completed',
        params: {
          threadId: parentThreadId,
          turn: { status: 'completed', startedAt: 2_000_000_100, completedAt: 2_000_000_120 }
        }
      })}\n`)
      await vi.advanceTimersByTimeAsync(0)

      child.transientTurnsFailures = 1
      desktopSocket.push({
        type: 'broadcast',
        method: 'thread-stream-state-changed',
        sourceClientId: 'codex-desktop-owner',
        version: 11,
        params: {
          hostId: 'local',
          conversationId: sideThreadId,
          change: {
            type: 'patches',
            baseRevision: 1,
            revision: 2,
            patches: [{
              op: 'replace',
              path: ['threadRuntimeStatus'],
              value: { type: 'active', activeFlags: [] }
            }]
          }
        }
      })
      await vi.advanceTimersByTimeAsync(0)
      expect((await bridge.readActivitySnapshot()).value.entries
        .find((entry: Record<string, any>) => entry.key === parent.key)).toMatchObject({ status: 'active' })

      await vi.advanceTimersByTimeAsync(3_100)
      expect(child.transientTurnsFailures).toBe(0)

      expect((await bridge.readActivitySnapshot()).value.entries
        .find((entry: Record<string, any>) => entry.key === parent.key)).toMatchObject({ status: 'active' })
      expect(native.privateBranchEvidence(parentThreadId)?.branches).toHaveLength(2)
      const sideNodeKey = `codex-child:${native.privateBranchEvidence(parentThreadId)?.branches
        .find((branch: Record<string, any>) => branch.branchKind === 'side')?.ref}`
      expect(kernel.getLatest().tasks.find((task: Record<string, any>) => task.key === parent.key))
        .toMatchObject({ phase: 'running', topology: { memberCount: 2 } })

      desktopSocket.push({
        type: 'broadcast',
        method: 'thread-stream-state-changed',
        sourceClientId: 'codex-desktop-owner',
        version: 11,
        params: {
          hostId: 'local',
          conversationId: sideThreadId,
          change: {
            type: 'patches',
            baseRevision: 2,
            revision: 3,
            patches: [{
              op: 'replace',
              path: ['threadRuntimeStatus'],
              value: { type: 'idle', activeFlags: [] }
            }]
          }
        }
      })
      await vi.advanceTimersByTimeAsync(0)
      desktopSocket.push({
        type: 'broadcast',
        method: 'thread-stream-state-changed',
        sourceClientId: 'codex-desktop-owner',
        version: 11,
        params: {
          hostId: 'local',
          conversationId: sideThreadId,
          change: {
            type: 'patches',
            baseRevision: 3,
            revision: 4,
            patches: [{
              op: 'replace',
              path: ['threadRuntimeStatus'],
              value: { type: 'active', activeFlags: [] }
            }]
          }
        }
      })
      const retiredPackages: Array<Record<string, any>> = []
      const rootKeysBeforeRetirement = kernel.getLatest().tasks.map((task: Record<string, any>) => task.key).sort()
      const stopKernel = kernel.subscribe(kernel.getLatest().packageRevision, (snapshot: Record<string, any>) => {
        if (snapshot.tasks.find((task: Record<string, any>) => task.key === parent.key)?.topology.memberCount === 1) {
          retiredPackages.push(snapshot)
        }
      })
      await vi.advanceTimersByTimeAsync(3_100)

      expect(child.writes.filter((frame) => frame.method === 'thread/turns/list'
        && frame.params?.limit === 1
        && frame.params?.threadId === sideThreadId).length).toBeGreaterThanOrEqual(6)
      expect((await bridge.readActivitySnapshot()).value.entries
        .find((entry: Record<string, any>) => entry.key === parent.key)).toMatchObject({
          status: 'idle',
          lastTurnStatus: 'completed'
        })
      expect(native.privateBranchEvidence(parentThreadId)?.branches).toHaveLength(1)
      expect(kernel.getLatest().tasks.find((task: Record<string, any>) => task.key === parent.key))
        .toMatchObject({ phase: 'completed', topology: { memberCount: 1 } })
      expect(kernel.getLatest().tasks.some((task: Record<string, any>) => task.key === sideNodeKey)).toBe(false)
      expect(kernel.getLatest().tasks.map((task: Record<string, any>) => task.key).sort()).toEqual(rootKeysBeforeRetirement)
      expect(native.companionHostReconciliationPending()).toBe(false)
      expect(retiredPackages).toHaveLength(1)
      expect(retiredPackages[0].tasks.find((task: Record<string, any>) => task.key === parent.key)?.phase).toBe('completed')
      expect(publicDeltas.length).toBeGreaterThan(0)
      expect(publicDeltas.every((args) => args.length === 1 && !('removedMemberKeys' in args[0]))).toBe(true)
      stopKernel()
      stopPublicDeltas()
      bridge.close()
    } finally {
      vi.useRealTimers()
    }
  })

  it.each([[4, false], [2, true]] as const)('confirms cold idle Side terminals and preserves root unread (%s members, unread=%s)', async (memberCount, unread) => {
    vi.useFakeTimers()
    try {
      const child = new FakeCodexProcess()
      const parentThreadId = FIXED_THREAD_IDS[3]
      const sideThreadIds = ['a', 'b', 'c', 'd'].slice(0, memberCount).map((prefix) => `${prefix}2345678-1234-4234-8234-123456789abc`)
      child.turnOverrides.set(parentThreadId, { id: 'synthetic-parent', status: 'completed', startedAt: 2_000_000_500, completedAt: 2_000_000_520 })
      for (const sideThreadId of sideThreadIds) child.turnOverrides.set(sideThreadId, { id: 'synthetic-side', status: 'completed', startedAt: 2_000_000_100, completedAt: 2_000_000_120 })
      const desktopSocket = new FakeCodexDesktopSocket()
      if (!unread) desktopSocket.unreadSnapshotThreadIds.clear()
      const context = loadCodexBridge(child, () => nativeRegistryTextWithUnread(unread ? [parentThreadId] : []), desktopSocket)
      const { bridge, native } = context
      const baseline = await readInventoryWithFakeTimers({ bridge })
      await vi.advanceTimersByTimeAsync(0)
      const parent = baseline.value.threads.find((entry: Record<string, any>) => entry.key === crypto.createHash('sha256').update(parentThreadId).digest('hex').slice(0, 32))
      const kernel = seedSingleCodexKernelTask(context, baseline, parent)
      for (const sideThreadId of sideThreadIds) {
        desktopSocket.sideConversationParents.set(sideThreadId, parentThreadId)
        desktopSocket.push({ type: 'broadcast', method: 'thread-stream-state-changed', sourceClientId: 'codex-desktop-owner', version: 11,
          params: { hostId: 'local', conversationId: sideThreadId, change: { type: 'snapshot', revision: 1, conversationState: {
            sideConversation: true, forkedFromId: parentThreadId, threadRuntimeStatus: { type: 'idle', activeFlags: [] },
            hasUnreadTurn: false, resumeState: '', requests: []
          } } }
        })
      }
      await vi.advanceTimersByTimeAsync(3_100)
      for (const sideThreadId of sideThreadIds) expect(child.writes.some(frame => frame.method === 'thread/turns/list' && frame.params?.threadId === sideThreadId && frame.params?.itemsView === 'notLoaded')).toBe(true)
      expect(native.privateBranchEvidence(parentThreadId)?.branches.filter((branch: Record<string, any>) => branch.branchKind === 'side').every((branch: Record<string, any>) => branch.lastTurnStatus === 'completed')).toBe(true)
      expect(kernel.getLatest().tasks.find((task: Record<string, any>) => task.key === parent.key)).toMatchObject({ phase: 'completed', unreadKnown: true, unread, dynamicGroup: unread ? 'unread' : 'completed' })
      desktopSocket.push({ type: 'broadcast', method: 'ipc-connection-reset', sourceClientId: 'codex-desktop-owner', version: 1, params: {} })
      await vi.advanceTimersByTimeAsync(3_100)
      expect(kernel.getLatest().tasks.find((task: Record<string, any>) => task.key === parent.key)).toMatchObject({ phase: 'completed', unreadKnown: true, unread })
      bridge.close()
    } finally { vi.useRealTimers() }
  })

  it.each(['new-running', 'waiting-input', 'read-failed', 'no-turns'])('keeps cold Side verification conservative for %s', async (mode) => {
    vi.useFakeTimers()
    try {
      const child = new FakeCodexProcess()
      const parentThreadId = FIXED_THREAD_IDS[3]
      const sideThreadId = 'a2345678-1234-4234-8234-123456789abc'
      child.turnOverrides.set(parentThreadId, { id: 'synthetic-parent', status: 'completed', startedAt: 2_000_000_500, completedAt: 2_000_000_520 })
      child.turnOverrides.set(sideThreadId, { id: 'synthetic-old', status: 'completed', startedAt: 2_000_000_100, completedAt: 2_000_000_120 })
      const desktopSocket = new FakeCodexDesktopSocket()
      const context = loadCodexBridge(child, () => nativeRegistryTextWithUnread([]), desktopSocket)
      const { bridge, native } = context
      const baseline = await readInventoryWithFakeTimers({ bridge })
      await vi.advanceTimersByTimeAsync(0)
      const parent = baseline.value.threads.find((entry: Record<string, any>) => entry.key === crypto.createHash('sha256').update(parentThreadId).digest('hex').slice(0, 32))
      const kernel = seedSingleCodexKernelTask(context, baseline, parent)
      if (mode === 'read-failed') child.transientTurnsFailures = 100
      else if (mode === 'no-turns') child.emptyTurnIds.add(sideThreadId)
      else child.holdNextLatestTurnRead = true
      desktopSocket.push({ type: 'broadcast', method: 'thread-stream-state-changed', sourceClientId: 'codex-desktop-owner', version: 11,
        params: { hostId: 'local', conversationId: sideThreadId, change: { type: 'snapshot', revision: 1, conversationState: {
          sideConversation: true, forkedFromId: parentThreadId, threadRuntimeStatus: { type: 'idle', activeFlags: [] },
          hasUnreadTurn: false, resumeState: '', requests: []
        } } }
      })
      await vi.advanceTimersByTimeAsync(0)
      if (mode === 'new-running' || mode === 'waiting-input') {
        expect(child.heldLatestTurnReads).toHaveLength(1)
        desktopSocket.push({ type: 'broadcast', method: 'thread-stream-state-changed', sourceClientId: 'codex-desktop-owner', version: 11,
          params: { hostId: 'local', conversationId: sideThreadId, change: { type: 'patches', baseRevision: 1, revision: 2, patches: [
            { op: 'replace', path: ['threadRuntimeStatus'], value: { type: 'active', activeFlags: mode === 'waiting-input' ? ['waitingOnUserInput'] : [] } },
            { op: 'replace', path: ['turns'], value: [{ turnId: 'synthetic-new', turnStartedAtMs: 2_000_000_200_000, status: 'inProgress', items: [] }] }
          ] } }
        })
        await vi.advanceTimersByTimeAsync(0)
        child.releaseHeldLatestTurnReads()
        child.turnOverrides.set(sideThreadId, { id: 'synthetic-new', status: 'inProgress', startedAt: 2_000_000_200 })
      }
      await vi.advanceTimersByTimeAsync(3_100)
      const root = kernel.getLatest().tasks.find((task: Record<string, any>) => task.key === parent.key)
      expect(root).toMatchObject({ phase: mode === 'new-running' ? 'running' : mode === 'waiting-input' ? 'waiting-input' : 'unknown', capabilities: { archive: false } })
      expect(native.privateBranchEvidence(parentThreadId)?.branches.find((branch: Record<string, any>) => branch.branchKind === 'side')?.lastTurnStatus).not.toBe('completed')
      bridge.close()
    } finally { vi.useRealTimers() }
  })

  it.each(['snapshot', 'activity-event'])('settles older Side terminals independently of a newer completed parent Turn (%s)', async (evidence) => {
    vi.useFakeTimers()
    try {
      const child = new FakeCodexProcess()
      const parentThreadId = FIXED_THREAD_IDS[3]
      const sideThreadIds = ['a', 'b', 'c', 'd'].map((prefix) => `${prefix}2345678-1234-4234-8234-123456789abc`)
      child.turnOverrides.set(parentThreadId, { id: 'synthetic-parent-newer', status: 'completed', startedAt: 2_000_000_500, completedAt: 2_000_000_520 })
      for (const sideThreadId of sideThreadIds) child.turnOverrides.set(sideThreadId, { id: 'synthetic-side-older', status: 'completed', startedAt: 2_000_000_100, completedAt: 2_000_000_120 })
      const desktopSocket = new FakeCodexDesktopSocket()
      const context = loadCodexBridge(child, () => nativeRegistryTextWithUnread([]), desktopSocket)
      const { bridge, native } = context
      const baseline = await readInventoryWithFakeTimers({ bridge })
      await vi.advanceTimersByTimeAsync(0)
      const parent = baseline.value.threads.find((entry: Record<string, any>) => entry.key === crypto.createHash('sha256').update(parentThreadId).digest('hex').slice(0, 32))
      const kernel = seedSingleCodexKernelTask(context, baseline, parent)
      child.stdout.emit('data', `${JSON.stringify({ method: 'turn/completed', params: {
        threadId: parentThreadId, turn: { id: 'synthetic-parent-newer', status: 'completed', startedAt: 2_000_000_500, completedAt: 2_000_000_521 }
      } })}\n`)
      await vi.advanceTimersByTimeAsync(0)
      // Do not expose the final Turns to the idle snapshot before the live event.
      if (evidence === 'activity-event') for (const id of sideThreadIds) child.emptyTurnIds.add(id)
      for (const sideThreadId of sideThreadIds) desktopSocket.push({
        type: 'broadcast', method: 'thread-stream-state-changed', sourceClientId: 'codex-desktop-owner', version: 11,
        params: { hostId: 'local', conversationId: sideThreadId, change: {
          type: 'snapshot', revision: 1, conversationState: {
            sideConversation: true, forkedFromId: parentThreadId,
            threadRuntimeStatus: { type: evidence === 'snapshot' ? 'active' : 'idle', activeFlags: [] },
            ...(evidence === 'activity-event' ? { turns: [] } : {}),
            resumeState: '', hasUnreadTurn: false, requests: []
          }
        } }
      })
      await vi.advanceTimersByTimeAsync(0)
      if (evidence === 'activity-event') {
        for (const sideThreadId of sideThreadIds) desktopSocket.push({
          type: 'broadcast', method: 'thread-stream-state-changed', sourceClientId: 'codex-desktop-owner', version: 11,
          params: { hostId: 'local', conversationId: sideThreadId, change: { type: 'patches', baseRevision: 1, revision: 2,
            patches: [
              { op: 'replace', path: ['threadRuntimeStatus'], value: { type: 'active', activeFlags: [] } },
              { op: 'replace', path: ['turns'], value: [{ turnId: 'synthetic-side-older', status: 'inProgress', turnStartedAtMs: 2_000_000_100_000, items: [] }] }
            ]
          } }
        })
        await vi.advanceTimersByTimeAsync(0)
        expect(kernel.getPackage().tasks.find((task: Record<string, any>) => task.key === parent.key)).toMatchObject({ phase: 'running' })
        const running = native.privateBranchEvidence(parentThreadId)?.branches.filter((branch: any) => branch.branchKind === 'side')
        expect(running).toHaveLength(4)
        for (const branch of running) expect(branch).toMatchObject({ lastTurnStatus: 'inProgress', turnStartedAt: 2_000_000_100_000 })
        for (const id of sideThreadIds) child.emptyTurnIds.delete(id)
      }
      await vi.advanceTimersByTimeAsync(3_100)
      for (const sideThreadId of sideThreadIds) expect(child.writes.some((frame) => frame.method === 'thread/turns/list' && frame.params?.threadId === sideThreadId && frame.params?.itemsView === 'notLoaded')).toBe(true)
      const branches = native.privateBranchEvidence(parentThreadId)?.branches || []
      expect(branches).toHaveLength(5)
      for (const branch of branches.filter((branch: Record<string, any>) => branch.branchKind === 'side')) expect(branch).toMatchObject({
        lastTurnStatus: 'completed', lastTurnEvidence: 'snapshot-corroborated', turnStartedAt: 2_000_000_100_000
      })
      expect(branches.find((branch: Record<string, any>) => branch.branchKind === 'main')).toMatchObject({
        lastTurnStatus: 'completed', turnStartedAt: 2_000_000_500_000
      })
      const root = kernel.getPackage().tasks.find((task: Record<string, any>) => task.key === parent.key)
      expect(root).toMatchObject({ phase: 'completed' })
      bridge.close()
    } finally { vi.useRealTimers() }
  })

  it('records one Side Chat terminal while another branch remains active', async () => {
    vi.useFakeTimers()
    try {
      const child = new FakeCodexProcess()
      child.interruptedTurnIds.add(FIXED_THREAD_IDS[3])
      const desktopSocket = new FakeCodexDesktopSocket()
      const { bridge, native, publicPlatform } = loadCodexBridge(child, () => nativeRegistryText(), desktopSocket)
      const baseline = await readInventoryWithFakeTimers({ bridge })
      await vi.advanceTimersByTimeAsync(0)
      const parent = baseline.value.threads[3]
      const terminalChildId = child.createdThreadId
      const activeChildId = 'b2345678-1234-4234-8234-123456789abc'
      child.inProgressTurnIds.add(activeChildId)

      const sideSnapshot = (conversationId: string) => ({
        type: 'broadcast',
        method: 'thread-stream-state-changed',
        sourceClientId: 'codex-desktop-owner',
        version: 11,
        params: {
          hostId: 'local',
          conversationId,
          change: {
            type: 'snapshot',
            revision: 1,
            conversationState: {
              sideConversation: true,
              forkedFromId: FIXED_THREAD_IDS[3],
              threadRuntimeStatus: { type: 'active', activeFlags: [] },
              resumeState: '',
              hasUnreadTurn: false,
              requests: []
            }
          }
        }
      })
      desktopSocket.push(sideSnapshot(terminalChildId))
      desktopSocket.push(sideSnapshot(activeChildId))
      await vi.advanceTimersByTimeAsync(1_400)

      const activity = await bridge.readActivitySnapshot()
      expect(activity.value.entries.find((entry: Record<string, any>) => entry.key === parent.key)).toMatchObject({
        status: 'active',
        lastTurnStatus: 'inProgress'
      })
      expect(activity.value.decisionDiagnostics).toMatchObject({
        branchTerminalDeferred: expect.any(Number),
        snapshotConflictSuppressed: expect.any(Number),
        staleTurnDiscarded: expect.any(Number)
      })
      expect(activity.value.decisionDiagnostics.branchTerminalDeferred).toBeGreaterThan(0)
      expect(JSON.stringify(activity.value.decisionDiagnostics)).not.toContain(terminalChildId)
      expect(JSON.stringify(activity.value.decisionDiagnostics)).not.toContain(activeChildId)
      const branchEvidence = native.privateBranchEvidence(FIXED_THREAD_IDS[3])
      const branches = branchEvidence?.branches || []
      expect(branches.filter((branch: Record<string, unknown>) => (
        branch.lastTurnStatus === 'completed'
        || branch.lastTurnStatus === 'interrupted'
        || branch.lastTurnStatus === 'failed'
      ))).toHaveLength(2)
      expect(branches).toContainEqual(expect.objectContaining({ lastTurnStatus: 'inProgress' }))
      expect(branches.every((branch: Record<string, unknown>) => /^[a-f0-9]{32}$/.test(String(branch.ref)))).toBe(true)
      expect(JSON.stringify(branchEvidence)).not.toContain(FIXED_THREAD_IDS[3])
      expect(JSON.stringify(branchEvidence)).not.toContain(terminalChildId)
      expect(JSON.stringify(branchEvidence)).not.toContain(activeChildId)
      expect(publicPlatform.companionKernel.publishCodexBranchEvidence).toBeUndefined()
      bridge.close()
    } finally {
      vi.useRealTimers()
    }
  })

  it.each(['running', 'waiting-input', 'plan-choice'])('keeps the root %s and unread when another Side completes', async (remainingPhase) => {
    vi.useFakeTimers()
    try {
      const child = new FakeCodexProcess()
      child.interruptedTurnIds.add(FIXED_THREAD_IDS[3])
      const desktopSocket = new FakeCodexDesktopSocket()
      const context = loadCodexBridge(child, () => nativeRegistryTextWithUnread([]), desktopSocket)
      const { bridge, native, publicPlatform } = context
      const baseline = await readInventoryWithFakeTimers({ bridge })
      await vi.advanceTimersByTimeAsync(0)
      const parent = baseline.value.threads[3]
      const kernel = seedSingleCodexKernelTask(context, baseline, parent)
      const terminalChildId = child.createdThreadId
      const activeChildId = 'b2345678-1234-4234-8234-123456789abc'
      child.inProgressTurnIds.add(activeChildId)

      const sideSnapshot = (conversationId: string) => ({
        type: 'broadcast',
        method: 'thread-stream-state-changed',
        sourceClientId: 'codex-desktop-owner',
        version: 11,
        params: {
          hostId: 'local',
          conversationId,
          change: {
            type: 'snapshot',
            revision: 1,
            conversationState: {
              sideConversation: true,
              forkedFromId: FIXED_THREAD_IDS[3],
              threadRuntimeStatus: { type: 'active', activeFlags: conversationId === activeChildId && remainingPhase === 'waiting-input' ? ['waitingOnUserInput'] : [] },
              resumeState: '',
              hasUnreadTurn: false,
              requests: conversationId === activeChildId && remainingPhase === 'plan-choice'
                ? [{ type: 'plan', method: 'item/plan/requestChoice', requestId: 'side-plan-choice' }]
                : []
            }
          }
        }
      })
      desktopSocket.push(sideSnapshot(terminalChildId))
      desktopSocket.push(sideSnapshot(activeChildId))
      await vi.advanceTimersByTimeAsync(0)
      child.turnOverrides.set(terminalChildId, { id: 'synthetic-side-terminal', status: 'completed', startedAt: 2_000_000_200, completedAt: 2_000_000_220 })
      child.stdout.emit('data', `${JSON.stringify({ method: 'turn/completed', params: {
        threadId: terminalChildId, turn: { id: 'synthetic-side-terminal', status: 'completed', startedAt: 2_000_000_200, completedAt: 2_000_000_220 }
      } })}\n`)
      await vi.advanceTimersByTimeAsync(1_400)

      const activity = await bridge.readActivitySnapshot()
      expect(activity.value.entries.find((entry: Record<string, any>) => entry.key === parent.key)).toMatchObject({
        status: 'active',
        lastTurnStatus: 'inProgress'
      })
      expect(activity.value.decisionDiagnostics).toMatchObject({
        branchTerminalDeferred: expect.any(Number),
        snapshotConflictSuppressed: expect.any(Number),
        staleTurnDiscarded: expect.any(Number)
      })
      expect(JSON.stringify(activity.value.decisionDiagnostics)).not.toContain(terminalChildId)
      expect(JSON.stringify(activity.value.decisionDiagnostics)).not.toContain(activeChildId)
      const branchEvidence = native.privateBranchEvidence(FIXED_THREAD_IDS[3])
      const branches = branchEvidence?.branches || []
      expect(branches).toContainEqual(expect.objectContaining({ branchKind: 'side', lastTurnStatus: 'completed' }))
      expect(branches).toContainEqual(expect.objectContaining({ branchKind: 'main', lastTurnStatus: 'interrupted' }))
      if (remainingPhase === 'running') {
        expect(branches).toContainEqual(expect.objectContaining({ branchKind: 'side', lastTurnStatus: 'inProgress' }))
      } else {
        expect(branches).toContainEqual(expect.objectContaining({ branchKind: 'side', activeFlags: ['waitingOnUserInput'] }))
      }
      expect(branches.every((branch: Record<string, unknown>) => /^[a-f0-9]{32}$/.test(String(branch.ref)))).toBe(true)
      expect(JSON.stringify(branchEvidence)).not.toContain(FIXED_THREAD_IDS[3])
      expect(JSON.stringify(branchEvidence)).not.toContain(terminalChildId)
      expect(JSON.stringify(branchEvidence)).not.toContain(activeChildId)
      // Exercise the production read-state gateway after one member's exact
      // terminal. The other member's current wait/run must remain actionable.
      desktopSocket.push({ type: 'broadcast', method: 'thread-read-state-changed',
        sourceClientId: 'codex-desktop-owner', version: 3,
        params: { hostId: 'local', conversationId: terminalChildId, hasUnreadTurn: true,
          context: { identity: { kind: 'chatgpt', accountId: 'synthetic-account', userId: 'synthetic-user' }, executionHostKey: 'synthetic-local-host' } }
      })
      await vi.advanceTimersByTimeAsync(0)
      const expectedPhase = remainingPhase === 'plan-choice' ? 'waiting-input' : remainingPhase
      expect(kernel.getLatest().tasks.find((task: Record<string, any>) => task.key === parent.key))
        .toMatchObject({ phase: expectedPhase, unreadKnown: true, unread: true, topology: { memberCount: 3 }, capabilities: { archive: false } })
      expect(kernel.getLatest().tasks.filter((task: Record<string, any>) => task.key === parent.key)).toHaveLength(1)
      expect(kernel.getLatest().tasks.some((task: Record<string, any>) => task.key.startsWith('codex-child:'))).toBe(false)
      expect(kernel.getLatest().tasks.find((task: Record<string, any>) => task.key === parent.key)?.dynamicGroup).toBe(expectedPhase === 'running' ? 'active' : 'input')
      if (expectedPhase === 'waiting-input') {
        expect(kernel.getLatest().views.attentionKeys.input).toContain(parent.key)
        expect(kernel.getLatest().views.attentionKeys.completedUnread).not.toContain(parent.key)
      }
      await bridge.readActivitySnapshot({ phaseOnly: true })
      expect(kernel.getLatest().tasks.find((task: Record<string, any>) => task.key === parent.key))
        .toMatchObject({ phase: expectedPhase, unread: true })
      expect(publicPlatform.companionKernel.publishCodexBranchEvidence).toBeUndefined()
      bridge.close()
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps an interrupted main eligible to continue when a completed Side is read in Codex', async () => {
    const child = new FakeCodexProcess()
    const mainId = FIXED_THREAD_IDS[3]
    const sideId = FIXED_THREAD_IDS[2]
    child.statusOverrides.set(mainId, 'idle')
    child.statusOverrides.set(sideId, 'idle')
    child.interruptedTurnIds.add(mainId)
    child.rolloutTexts.set(mainId, abortedTurn(mainId))
    child.parentThreadIds.set(sideId, mainId)
    let unreadThreadIds = [sideId]
    const context = loadCodexBridge(child, () => nativeRegistryTextWithUnread(unreadThreadIds))
    const kernel = context.platform.companionKernel
    const mainKey = crypto.createHash('sha256').update(mainId).digest('hex').slice(0, 32)
    const root = () => kernel.getLatest().tasks.find((task: Record<string, any>) => task.key === mainKey)
    const interrupted = {
      phase: 'stopped',
      capabilities: { continueTask: true },
      codexStatus: { main: { turn: 'turn-interrupted' }, sides: [expect.objectContaining({ turn: 'turn-completed' })] }
    }
    try {
      kernel.attach({ enabled: true, providers: { codex: true, claude: false } })
      await waitForColdInventory(() => expect(root()).toMatchObject({ ...interrupted, unread: true }))
      expect(kernel.getLatest().views.attentionKeys.completedUnread).toContain(mainKey)

      unreadThreadIds = []
      context.triggerNativeStateChange('rename')
      await vi.waitFor(() => expect(root()).toMatchObject({ ...interrupted, unreadKnown: true, unread: false }))
      expect(kernel.getLatest().views.attentionKeys.completedUnread).not.toContain(mainKey)
      expect(kernel.getLatest().views.groups.stopped).toContain(mainKey)
    } finally {
      context.triggerPluginOut(true)
    }
  })

  it('projects private Codex Desktop snapshots into live authority and dispatches archive broadcasts after verification', async () => {
    const child = new FakeCodexProcess()
    const desktopSocket = new FakeCodexDesktopSocket()
    const { bridge } = loadCodexBridge(child, () => nativeRegistryText(), desktopSocket)
    const baseline = await bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })
    await new Promise((resolve) => setTimeout(resolve, 0))

    const activity = await bridge.readActivitySnapshot()
    expect(activity).toMatchObject({ ok: true, value: { version: 2, desktopBridgeState: 'connected' } })
    expect(activity.value.entries.find((entry: Record<string, any>) => entry.key === baseline.value.threads[0].key)).toMatchObject({
      status: 'active',
      activeFlags: ['waitingOnUserInput'],
      statusAuthority: 'desktop-live',
      activityEvidence: 'initial-snapshot',
      activityRevision: 1,
      hasUnreadTurn: false,
      unreadAuthority: 'desktop-live'
    })
    expect(activity.value.entries.find((entry: Record<string, any>) => entry.key === baseline.value.threads[0].key))
      .not.toHaveProperty('desktopActiveSince')
    expect(activity.value.entries.find((entry: Record<string, any>) => entry.key === baseline.value.threads[3].key)).toMatchObject({
      status: 'idle',
      hasUnreadTurn: true,
      unreadAuthority: 'desktop-live'
    })
    expect(JSON.stringify(activity.value)).not.toContain(FIXED_THREAD_IDS[0])
    expect(JSON.stringify(activity.value)).not.toContain('private desktop snapshot content')

    const liveTask = baseline.value.threads[0]
    child.archiveThreadId = FIXED_THREAD_IDS[0]
    child.archiveThreadStatus = 'notLoaded'
    child.archiveThreadRecency = liveTask.updatedAt
    await expect(bridge.archiveThread(liveTask.actionAlias, {
      expectedUpdatedAt: liveTask.updatedAt,
      expectedRevisionAt: liveTask.lastTurnCompletedAt,
      expectedCompletionAt: liveTask.lastTurnCompletedAt,
      expectedLastTurnStartedAt: liveTask.lastTurnStartedAt,
      expectedSourceFingerprint: baseline.value.sourceFingerprint,
      evidence: 'completed'
    })).resolves.toMatchObject({ outcome: 'failed', errorCode: 'active-task' })
    expect(child.writes).not.toContainEqual(expect.objectContaining({ method: 'thread/archive', params: { threadId: FIXED_THREAD_IDS[0] } }))

    const completed = baseline.value.threads[3]
    child.archiveThreadId = FIXED_THREAD_IDS[3]
    child.archiveThreadStatus = 'notLoaded'
    child.archiveThreadRecency = completed.updatedAt
    const archivePromise = bridge.archiveThread(completed.actionAlias, {
      expectedUpdatedAt: completed.updatedAt,
      expectedRevisionAt: completed.lastTurnCompletedAt,
      expectedCompletionAt: completed.lastTurnCompletedAt,
      expectedLastTurnStartedAt: completed.lastTurnStartedAt,
      expectedSourceFingerprint: baseline.value.sourceFingerprint,
      evidence: 'completed'
    })
    await vi.waitFor(() => expect(desktopSocket.writes).toContainEqual(expect.objectContaining({
      type: 'broadcast',
      method: 'thread-archived'
    })))
    desktopSocket.push({
      type: 'broadcast',
      method: 'thread-archived',
      sourceClientId: 'codex-desktop-owner',
      version: 2,
      params: { hostId: 'local', conversationId: FIXED_THREAD_IDS[3] }
    })
    const archiveResult = await archivePromise
    expect(archiveResult).toMatchObject({ outcome: 'archived', desktopSync: 'dispatched', nativeAck: 'acknowledged:desktop' })
    expect((await bridge.readActivitySnapshot()).value.entries.some((entry: Record<string, any>) => entry.key === completed.key)).toBe(false)
    expect(desktopSocket.writes).toContainEqual(expect.objectContaining({
      type: 'broadcast',
      method: 'thread-archived',
      version: 2,
      params: { hostId: 'local', conversationId: FIXED_THREAD_IDS[3], cwd: '/private/archive-workspace' }
    }))

    desktopSocket.streamOwnerConnected = false
    desktopSocket.push({
      type: 'broadcast',
      method: 'client-status-changed',
      sourceClientId: 'desktop-broker',
      version: 0,
      params: { clientId: 'codex-desktop-owner', status: 'disconnected' }
    })
    await new Promise((resolve) => setTimeout(resolve, 0))
    const disconnectedActivity = await bridge.readActivitySnapshot()
    expect(disconnectedActivity.value.entries.find((entry: Record<string, any>) => entry.key === baseline.value.threads[0].key)).toMatchObject({
      status: 'active',
      activeFlags: ['waitingOnUserInput'],
      statusAuthority: 'desktop-live',
      unreadAuthority: 'desktop-live'
    })
    bridge.close()
  })

  it('keeps the task and alias when Desktop sync fails, then allows a verified retry', async () => {
    const child = new FakeCodexProcess()
    const desktopSocket = new FakeCodexDesktopSocket()
    desktopSocket.failArchiveBroadcast = true
    const context = loadCodexBridge(child, () => nativeRegistryText(), desktopSocket)
    const baseline = await context.bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })
    await vi.waitFor(async () => {
      expect((await context.bridge.readActivitySnapshot()).value.desktopBridgeState).toBe('connected')
    })
    const completed = baseline.value.threads[3]
    child.archiveThreadId = FIXED_THREAD_IDS[3]
    child.archiveThreadStatus = 'notLoaded'
    child.archiveThreadRecency = completed.updatedAt
    const request = {
      expectedUpdatedAt: completed.updatedAt,
      expectedRevisionAt: completed.lastTurnCompletedAt,
      expectedCompletionAt: completed.lastTurnCompletedAt,
      expectedLastTurnStartedAt: completed.lastTurnStartedAt,
      expectedSourceFingerprint: baseline.value.sourceFingerprint,
      evidence: 'completed'
    }

    await expect(context.bridge.archiveThread(completed.actionAlias, {
      ...request,
      operationId: 'archive-sync-failure-0001',
      source: 'archive-button'
    })).resolves.toMatchObject({
      outcome: 'indeterminate',
      operationId: 'archive-sync-failure-0001',
      errorCode: 'archive-desktop-sync-failed',
      message: expect.stringContaining('ure-0001')
    })
    expect((await context.bridge.readActivitySnapshot()).value.entries.some((entry: Record<string, any>) => entry.key === completed.key)).toBe(true)
    expect(context.notifications.at(-1)).toContain('ure-0001')
    expect(child.writes.filter((frame) => frame.method === 'thread/archive')).toHaveLength(1)
    const failedStages = context.diagnosticEvents.filter((event) => event.scope === 'archive-transaction'
      && event.operationId === 'archive-sync-failure-0001')
    expect(failedStages.map((event) => [event.event, event.outcome])).toEqual([
      ['archive-intent', 'started'],
      ['archive-confirmation-confirmed', 'confirmed'],
      ['archive-preflight', 'observed'],
      ['archive-preflight', 'verified'],
      ['archive-provider-write', 'completed'],
      ['archive-server-verify-1', 'verified'],
      ['archive-desktop-sync', 'indeterminate'],
      ['archive-local-retained', 'indeterminate'],
      ['archive-reconciliation', 'retained']
    ])
    expect(failedStages.every((event) => event.provider === 'codex'
      && /^h:[0-9a-f]{16}$/.test(String(event.taskRef || ''))
      && event.source === 'archive-button')).toBe(true)
    expect(failedStages.filter((event) => event.event === 'archive-intent')).toHaveLength(1)
    expect(failedStages.filter((event) => event.event === 'archive-confirmation-confirmed')).toHaveLength(1)
    expect(failedStages.find((event) => event.event === 'archive-desktop-sync')).toMatchObject({
      level: 'error',
      code: 'archive-desktop-sync-failed'
    })

    desktopSocket.failArchiveBroadcast = false
    const retry = context.bridge.archiveThread(completed.actionAlias, {
      ...request,
      operationId: 'archive-sync-retry-0002',
      source: 'archive-button'
    })
    await vi.waitFor(() => expect(desktopSocket.writes.filter((message) => message.method === 'thread-archived')).toHaveLength(2))
    desktopSocket.push({
      type: 'broadcast',
      method: 'thread-archived',
      sourceClientId: 'codex-desktop-owner',
      version: 2,
      params: { hostId: 'local', conversationId: FIXED_THREAD_IDS[3] }
    })
    await expect(retry).resolves.toMatchObject({
      outcome: 'archived',
      operationId: 'archive-sync-retry-0002',
      nativeAck: 'acknowledged:desktop'
    })
    expect(child.writes.filter((frame) => frame.method === 'thread/archive')).toHaveLength(2)
    expect((await context.bridge.readActivitySnapshot()).value.entries.some((entry: Record<string, any>) => entry.key === completed.key)).toBe(false)
    const successfulStages = context.diagnosticEvents.filter((event) => event.scope === 'archive-transaction'
      && event.operationId === 'archive-sync-retry-0002')
    expect(successfulStages.map((event) => event.event)).toEqual(expect.arrayContaining([
      'archive-intent',
      'archive-confirmation-confirmed',
      'archive-preflight',
      'archive-provider-write',
      'archive-server-verify-1',
      'archive-desktop-sync',
      'archive-native-ack',
      'archive-server-verify-2',
      'archive-kernel-commit',
      'archive-ui-removal',
      'archive-reconciliation'
    ]))
    expect(successfulStages.filter((event) => event.event === 'archive-intent')).toHaveLength(1)
    expect(successfulStages.filter((event) => event.event === 'archive-confirmation-confirmed')).toHaveLength(1)
    expect(successfulStages.every((event) => event.operationId === 'archive-sync-retry-0002')).toBe(true)
    context.bridge.close()
  })

  it('uses local changes with a live stdio server and never dials a discoverable desktop socket by default', async () => {
    const child = new FakeCodexProcess()
    const socket = new FakeCodexDesktopSocket()
    const opened = vi.spyOn(socket, 'open')
    const { bridge } = loadCodexBridge(child, undefined, socket, false, true, null, false, undefined, null, {
      legacyTransport: false, desktopRunning: () => true
    })
    try {
      const baseline = await bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })
      expect(baseline.value.completeness).toBe('verified')
      for (let pass = 0; pass < 3; pass++) {
        expect(await bridge.inspectEnvironment()).toMatchObject({
          connectionState: 'connected', desktopBridgeState: 'paused', statusFeedMode: 'local-incremental'
        })
        const fresh = await bridge.readActivitySnapshot()
        expect(fresh.value.desktopBridgeState).toBe('paused')
        expect(fresh.value.entries).toHaveLength(5)
      }
      const deltas: Array<Record<string, any>> = []
      const stop = bridge.onActivityChanged((delta) => deltas.push(delta))
      child.stdout.emit('data', JSON.stringify({ method: 'thread/status/changed', params: {
        threadId: FIXED_THREAD_IDS[0], status: { type: 'active', activeFlags: [] }
      } }) + '\n')
      expect(deltas.at(-1)).toMatchObject({
        desktopBridgeState: 'paused', inventoryChanged: false,
        entries: [{ key: baseline.value.threads[0].key, statusAuthority: 'app-server-live', status: 'active' }]
      })
      stop()
      const completed = baseline.value.threads[3]
      child.archiveThreadId = FIXED_THREAD_IDS[3]
      child.archiveThreadStatus = 'notLoaded'
      child.archiveThreadRecency = completed.updatedAt
      await expect(bridge.archiveThread(completed.actionAlias, {
        expectedUpdatedAt: completed.updatedAt, expectedRevisionAt: completed.lastTurnCompletedAt,
        expectedCompletionAt: completed.lastTurnCompletedAt, expectedLastTurnStartedAt: completed.lastTurnStartedAt,
        expectedSourceFingerprint: baseline.value.sourceFingerprint, evidence: 'completed',
        operationId: 'archive-local-guard-0001', source: 'archive-button'
      })).resolves.toMatchObject({ outcome: 'failed', errorCode: 'archive-desktop-state-indeterminate' })
      expect(child.writes.filter(frame => frame.method === 'thread/archive')).toEqual([])
      expect(child.writes.some(frame => frame.method === 'thread/turns/list')).toBe(true)
      expect(opened).not.toHaveBeenCalled()
      expect(socket.writes).toEqual([])
    } finally {
      bridge.close()
    }
  })

  it('keeps the task when the delayed second server verification contradicts the first', async () => {
    const child = new FakeCodexProcess()
    const context = loadCodexBridge(child, undefined, null, false, true, null, false, undefined, null, {
      desktopRunning: () => false
    })
    const baseline = await context.bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })
    const completed = baseline.value.threads[3]
    child.archiveThreadId = FIXED_THREAD_IDS[3]
    child.archiveThreadStatus = 'notLoaded'
    child.archiveThreadRecency = completed.updatedAt

    const readsBeforeArchive = child.archivedListReadCount
    child.revertArchiveOnArchivedListRead = readsBeforeArchive + 2
    await expect(context.bridge.archiveThread(completed.actionAlias, {
      expectedUpdatedAt: completed.updatedAt,
      expectedRevisionAt: completed.lastTurnCompletedAt,
      expectedCompletionAt: completed.lastTurnCompletedAt,
      expectedLastTurnStartedAt: completed.lastTurnStartedAt,
      expectedSourceFingerprint: baseline.value.sourceFingerprint,
      evidence: 'completed',
      operationId: 'archive-verify-two-0003',
      source: 'archive-button'
    })).resolves.toMatchObject({
      outcome: 'indeterminate',
      operationId: 'archive-verify-two-0003',
      errorCode: 'archive-verify-2-failed',
      message: expect.stringContaining('two-0003')
    })
    expect(child.archivedListReadCount - readsBeforeArchive).toBe(2)
    expect(child.writes.filter((frame) => frame.method === 'thread/archive')).toHaveLength(1)
    expect((await context.bridge.readActivitySnapshot()).value.entries.some((entry: Record<string, any>) => entry.key === completed.key)).toBe(true)
    expect(context.notifications.at(-1)).toContain('two-0003')
    context.bridge.close()
  })

  it('keeps the task when Desktop receives the sync broadcast but never emits a native archive ACK', async () => {
    const child = new FakeCodexProcess()
    const desktopSocket = new FakeCodexDesktopSocket()
    const context = loadCodexBridge(child, () => nativeRegistryText(), desktopSocket)
    const baseline = await context.bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })
    const completed = baseline.value.threads[3]
    const kernel = seedSingleCodexKernelTask(context, baseline, completed)
    context.triggerPluginEnter(null)
    await vi.waitFor(() => expect(context.codexMembershipWatcherCount('archived_sessions')).toBe(1))
    await vi.waitFor(() => expect(context.native.companionHostReconciliationPending()).toBe(false))
    await vi.waitFor(async () => {
      expect((await context.bridge.readActivitySnapshot()).value.desktopBridgeState).toBe('connected')
    })
    child.archiveThreadId = FIXED_THREAD_IDS[3]
    child.archiveThreadStatus = 'notLoaded'
    child.archiveThreadRecency = completed.updatedAt

    const archivePromise = context.bridge.archiveThread(completed.actionAlias, {
      expectedUpdatedAt: completed.updatedAt,
      expectedRevisionAt: completed.lastTurnCompletedAt,
      expectedCompletionAt: completed.lastTurnCompletedAt,
      expectedLastTurnStartedAt: completed.lastTurnStartedAt,
      expectedSourceFingerprint: baseline.value.sourceFingerprint,
      evidence: 'completed',
      operationId: 'archive-native-timeout-0004',
      source: 'archive-button'
    })
    await vi.waitFor(() => expect(desktopSocket.writes).toContainEqual(expect.objectContaining({
      type: 'broadcast',
      method: 'thread-archived'
    })))
    const indexReadsBeforeRecovery = context.indexReads()
    context.triggerCodexMembershipChange('archived_sessions')
    await vi.waitFor(() => expect(context.indexReads()).toBeGreaterThan(indexReadsBeforeRecovery))
    expect((await context.bridge.readActivitySnapshot()).value.entries.some((entry: Record<string, any>) => entry.key === completed.key)).toBe(true)

    await expect(archivePromise).resolves.toMatchObject({
      outcome: 'indeterminate',
      operationId: 'archive-native-timeout-0004',
      errorCode: 'archive-native-ack-timeout',
      message: expect.stringContaining('out-0004')
    })
    expect(desktopSocket.writes).toContainEqual(expect.objectContaining({ type: 'broadcast', method: 'thread-archived' }))
    expect(child.writes.filter((frame) => frame.method === 'thread/archive')).toHaveLength(1)
    expect((await context.bridge.readActivitySnapshot()).value.entries.some((entry: Record<string, any>) => entry.key === completed.key)).toBe(true)
    const retained = await context.bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })
    expect(retained.ok).toBe(true)
    expect(retained.value.threads.filter((row: any) => row.key === completed.key)).toHaveLength(1)
    expect(kernel.getLatest().tasks.filter((row: any) => row.key === completed.key)).toHaveLength(1)
    await expect(context.bridge.openThread(completed.actionAlias)).resolves.toMatchObject({ outcome: 'dispatched' })
    expect(context.notifications.at(-1)).toContain('out-0004')
    context.bridge.close()
  }, 10_000)

  it('retains sticky input and Plan requests across owner loss but drops ordinary active state and accepts newer evidence', async () => {
    const child = new FakeCodexProcess()
    const desktopSocket = new FakeCodexDesktopSocket()
    desktopSocket.waitingInputSnapshotThreadIds.clear()
    desktopSocket.waitingInputSnapshotThreadIds.add(FIXED_THREAD_IDS[4])
    desktopSocket.planImplementationSnapshotThreadIds.add(FIXED_THREAD_IDS[3])
    desktopSocket.activeSnapshotThreadIds.add(FIXED_THREAD_IDS[1])
    const { bridge } = loadCodexBridge(child, () => nativeRegistryText(), desktopSocket)
    const baseline = await bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })
    await new Promise((resolve) => setTimeout(resolve, 0))

    desktopSocket.streamOwnerConnected = false
    desktopSocket.push({
      type: 'broadcast',
      method: 'client-status-changed',
      sourceClientId: 'desktop-broker',
      version: 0,
      params: { clientId: 'codex-desktop-owner', status: 'disconnected' }
    })
    await new Promise((resolve) => setTimeout(resolve, 0))

    const afterDisconnect = await bridge.readActivitySnapshot()
    const byKey = new Map(afterDisconnect.value.entries.map((entry: Record<string, any>) => [entry.key, entry]))
    expect(byKey.get(baseline.value.threads[4].key)).toMatchObject({
      status: 'active',
      activeFlags: ['waitingOnUserInput'],
      statusAuthority: 'desktop-live'
    })
    expect(byKey.get(baseline.value.threads[3].key)).toMatchObject({
      status: 'active',
      activeFlags: ['waitingOnUserInput'],
      planImplementationOnly: true,
      statusAuthority: 'desktop-live'
    })
    expect(byKey.get(baseline.value.threads[1].key)).toMatchObject({
      status: 'active',
      activeFlags: [],
      statusAuthority: 'connector'
    })

    desktopSocket.push({
      type: 'broadcast',
      method: 'thread-stream-state-changed',
      sourceClientId: 'codex-desktop-owner-2',
      version: 11,
      params: {
        hostId: 'local',
        conversationId: FIXED_THREAD_IDS[4],
        change: {
          type: 'snapshot',
          revision: 1,
          conversationState: {
            threadRuntimeStatus: { type: 'idle', activeFlags: [] },
            resumeState: '',
            hasUnreadTurn: false,
            requests: []
          }
        }
      }
    })
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect((await bridge.readActivitySnapshot()).value.entries.find((entry: Record<string, any>) => entry.key === baseline.value.threads[4].key)).toMatchObject({
      status: 'idle',
      activeFlags: [],
      statusAuthority: 'desktop-live'
    })

    child.stdout.emit('data', `${JSON.stringify({
      method: 'turn/started',
      params: { threadId: FIXED_THREAD_IDS[3], turn: { status: 'inProgress', startedAt: 2_100_000_000 } }
    })}\n`)
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect((await bridge.readActivitySnapshot()).value.entries.find((entry: Record<string, any>) => entry.key === baseline.value.threads[3].key)).toMatchObject({
      status: 'active',
      activeFlags: [],
      planImplementationOnly: false,
      statusAuthority: 'app-server-live'
    })
    bridge.close()
  })

  it('clears a current-owner waiting instance on newer running evidence and blocks stale replay until a new request instance arrives', async () => {
    const child = new FakeCodexProcess()
    const desktopSocket = new FakeCodexDesktopSocket()
    const { bridge } = loadCodexBridge(child, () => nativeRegistryText(), desktopSocket)
    const baseline = await bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })
    await new Promise((resolve) => setTimeout(resolve, 0))
    const task = baseline.value.threads[0]
    const streamState = (change: Record<string, any>) => desktopSocket.push({
      type: 'broadcast',
      method: 'thread-stream-state-changed',
      sourceClientId: 'codex-desktop-owner',
      version: 11,
      params: { hostId: 'local', conversationId: FIXED_THREAD_IDS[0], change }
    })
    const oldRequest = { type: 'userInput', method: 'requestUserInput', requestId: 'old-waiting-instance' }

    streamState({
      type: 'patches',
      baseRevision: 1,
      revision: 2,
      patches: [{ op: 'replace', path: ['requests'], value: [oldRequest] }]
    })
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect((await bridge.readActivitySnapshot()).value.entries.find((entry: Record<string, any>) => entry.key === task.key)).toMatchObject({
      status: 'active',
      activeFlags: ['waitingOnUserInput'],
      statusAuthority: 'desktop-live'
    })

    child.stdout.emit('data', `${JSON.stringify({
      method: 'turn/started',
      params: {
        threadId: FIXED_THREAD_IDS[0],
        turn: { status: 'inProgress', startedAt: 2_100_000_000 }
      }
    })}\n`)
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect((await bridge.readActivitySnapshot()).value.entries.find((entry: Record<string, any>) => entry.key === task.key)).toMatchObject({
      status: 'active',
      activeFlags: [],
      planImplementationOnly: false,
      lastTurnStatus: 'inProgress'
    })

    streamState({
      type: 'patches',
      baseRevision: 2,
      revision: 3,
      patches: [{ op: 'replace', path: ['hasUnreadTurn'], value: true }]
    })
    streamState({
      type: 'snapshot',
      revision: 4,
      conversationState: {
        threadRuntimeStatus: { type: 'active', activeFlags: [] },
        resumeState: '',
        hasUnreadTurn: true,
        requests: [oldRequest]
      }
    })
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect((await bridge.readActivitySnapshot()).value.entries.find((entry: Record<string, any>) => entry.key === task.key)).toMatchObject({
      status: 'active',
      activeFlags: []
    })

    desktopSocket.push({
      type: 'broadcast',
      method: 'thread-stream-following-changed',
      sourceClientId: 'codex-desktop-owner',
      version: 1,
      params: { hostId: 'local', conversationId: FIXED_THREAD_IDS[0], following: false }
    })
    await new Promise((resolve) => setTimeout(resolve, 0))
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect((await bridge.readActivitySnapshot()).value.entries.find((entry: Record<string, any>) => entry.key === task.key)).toMatchObject({
      status: 'active',
      activeFlags: []
    })

    // A follow change retains the same owner's revision 4. Its automatic revision 1 replay is stale.
    const newRequest = { type: 'approval', method: 'requestApproval', requestId: 'new-waiting-instance' }
    streamState({
      type: 'patches',
      baseRevision: 4,
      revision: 5,
      patches: [{ op: 'replace', path: ['requests'], value: [newRequest] }]
    })
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect((await bridge.readActivitySnapshot()).value.entries.find((entry: Record<string, any>) => entry.key === task.key)).toMatchObject({
      status: 'active',
      activeFlags: ['waitingOnApproval'],
      statusAuthority: 'desktop-live'
    })

    child.stdout.emit('data', `${JSON.stringify({
      method: 'thread/status/changed',
      params: { threadId: FIXED_THREAD_IDS[0], status: { type: 'active', activeFlags: [] } }
    })}\n`)
    await new Promise((resolve) => setTimeout(resolve, 0))
    streamState({
      type: 'snapshot',
      revision: 6,
      conversationState: {
        threadRuntimeStatus: { type: 'active', activeFlags: [] },
        resumeState: '',
        hasUnreadTurn: true,
        requests: [newRequest]
      }
    })
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect((await bridge.readActivitySnapshot()).value.entries.find((entry: Record<string, any>) => entry.key === task.key)).toMatchObject({
      status: 'active',
      activeFlags: []
    })
    bridge.close()
  })

  it('retires coarse Plan waiting on resume and keeps exact replacement and first-observation questions', async () => {
    const child = new FakeCodexProcess()
    const desktopSocket = new FakeCodexDesktopSocket()
    desktopSocket.waitingInputSnapshotThreadIds.clear()
    const { bridge } = loadCodexBridge(child, () => nativeRegistryText(), desktopSocket)
    const baseline = await bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })
    await new Promise((resolve) => setTimeout(resolve, 0))
    const planTask = baseline.value.threads[1]
    const questionTask = baseline.value.threads[2]
    const firstWaitTask = baseline.value.threads[3]
    const streamState = (threadId: string, change: Record<string, any>) => desktopSocket.push({
      type: 'broadcast',
      method: 'thread-stream-state-changed',
      sourceClientId: 'codex-desktop-owner',
      version: 11,
      params: { hostId: 'local', conversationId: threadId, change }
    })
    const planRequest = { type: 'plan', method: 'item/plan/requestImplementation' }
    const questionRequest = { type: 'userInput', method: 'requestUserInput', requestId: 'leftover-question-request' }
    const firstWaitRequest = { type: 'userInput', method: 'requestUserInput', requestId: 'first-wait-request' }

    streamState(FIXED_THREAD_IDS[1], {
      type: 'snapshot',
      revision: 1,
      conversationState: {
        threadRuntimeStatus: { type: 'idle', activeFlags: [] },
        resumeState: '',
        hasUnreadTurn: false,
        requests: [planRequest]
      }
    })
    streamState(FIXED_THREAD_IDS[2], {
      type: 'patches',
      baseRevision: 1,
      revision: 2,
      patches: [
        { op: 'replace', path: ['threadRuntimeStatus'], value: { type: 'active', activeFlags: ['waitingOnUserInput'] } },
        { op: 'replace', path: ['requests'], value: [questionRequest] }
      ]
    })
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect((await bridge.readActivitySnapshot()).value.entries.find((entry: Record<string, any>) => entry.key === planTask.key)).toMatchObject({
      status: 'active',
      activeFlags: ['waitingOnUserInput'],
      planImplementationOnly: true
    })
    expect((await bridge.readActivitySnapshot()).value.entries.find((entry: Record<string, any>) => entry.key === questionTask.key)).toMatchObject({
      status: 'active',
      activeFlags: ['waitingOnUserInput']
    })

    streamState(FIXED_THREAD_IDS[1], {
      type: 'patches',
      baseRevision: 1,
      revision: 2,
      patches: [{ op: 'replace', path: ['threadRuntimeStatus'], value: { type: 'active', activeFlags: [] } }]
    })
    streamState(FIXED_THREAD_IDS[2], {
      type: 'snapshot',
      revision: 3,
      conversationState: {
        threadRuntimeStatus: { type: 'active', activeFlags: [] },
        resumeState: '',
        hasUnreadTurn: false,
        requests: [{ ...questionRequest, requestId: 'replacement-question' }]
      }
    })
    streamState(FIXED_THREAD_IDS[3], {
      type: 'snapshot',
      revision: 1,
      conversationState: {
        threadRuntimeStatus: { type: 'active', activeFlags: [] },
        resumeState: '',
        hasUnreadTurn: false,
        requests: [firstWaitRequest]
      }
    })
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect((await bridge.readActivitySnapshot()).value.entries.find((entry: Record<string, any>) => entry.key === planTask.key)).toMatchObject({
      status: 'active',
      activeFlags: [],
      planImplementationOnly: false
    })
    expect((await bridge.readActivitySnapshot()).value.entries.find((entry: Record<string, any>) => entry.key === questionTask.key)).toMatchObject({
      status: 'active',
      activeFlags: ['waitingOnUserInput'],
      planImplementationOnly: false
    })
    expect((await bridge.readActivitySnapshot()).value.entries.find((entry: Record<string, any>) => entry.key === firstWaitTask.key)).toMatchObject({
      status: 'active',
      activeFlags: ['waitingOnUserInput']
    })
    bridge.close()
  })

  it('uses serverRequest/resolved to clear only the matching request and conservatively resubscribes when correlation is missing', async () => {
    const child = new FakeCodexProcess()
    const desktopSocket = new FakeCodexDesktopSocket()
    desktopSocket.waitingInputSnapshotThreadIds.clear()
    const { bridge } = loadCodexBridge(child, () => nativeRegistryText(), desktopSocket)
    const baseline = await bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })
    await new Promise((resolve) => setTimeout(resolve, 0))
    const task = baseline.value.threads[1]
    const requests = [
      { type: 'userInput', method: 'requestUserInput', requestId: 'input-request' },
      { type: 'permissions', method: 'item/permissions/requestApproval', requestId: 'approval-request' }
    ]
    desktopSocket.push({
      type: 'broadcast',
      method: 'thread-stream-state-changed',
      sourceClientId: 'codex-desktop-owner',
      version: 11,
      params: {
        hostId: 'local',
        conversationId: FIXED_THREAD_IDS[1],
        change: {
          type: 'snapshot',
          revision: 2,
          conversationState: {
            threadRuntimeStatus: { type: 'active', activeFlags: ['waitingOnUserInput', 'waitingOnApproval'] },
            resumeState: '',
            hasUnreadTurn: false,
            requests
          }
        }
      }
    })
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect((await bridge.readActivitySnapshot()).value.entries.find((entry: Record<string, any>) => entry.key === task.key)).toMatchObject({
      activeFlags: ['waitingOnUserInput', 'waitingOnApproval']
    })

    desktopSocket.streamOwnerConnected = false
    child.stdout.emit('data', `${JSON.stringify({
      method: 'serverRequest/resolved',
      params: { threadId: FIXED_THREAD_IDS[1], requestId: 'unmatched-request' }
    })}\n`)
    await new Promise((resolve) => setTimeout(resolve, 0))
    const unmatched = await bridge.readActivitySnapshot()
    expect(unmatched.value.entries.find((entry: Record<string, any>) => entry.key === task.key)).toMatchObject({
      activeFlags: ['waitingOnUserInput', 'waitingOnApproval']
    })
    expect(unmatched.value.decisionDiagnostics.waitingEdgeResubscribe).toBeGreaterThan(0)

    child.stdout.emit('data', `${JSON.stringify({
      method: 'serverRequest/resolved',
      params: { threadId: FIXED_THREAD_IDS[1], requestId: 'input-request' }
    })}\n`)
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect((await bridge.readActivitySnapshot()).value.entries.find((entry: Record<string, any>) => entry.key === task.key)).toMatchObject({
      status: 'active',
      activeFlags: ['waitingOnApproval']
    })

    child.stdout.emit('data', `${JSON.stringify({
      method: 'serverRequest/resolved',
      params: { threadId: FIXED_THREAD_IDS[1], requestId: 'approval-request' }
    })}\n`)
    await new Promise((resolve) => setTimeout(resolve, 0))
    const resolved = await bridge.readActivitySnapshot()
    expect(resolved.value.entries.find((entry: Record<string, any>) => entry.key === task.key)).toMatchObject({
      status: 'active',
      activeFlags: []
    })
    expect(JSON.stringify(resolved)).not.toContain('input-request')
    expect(JSON.stringify(resolved)).not.toContain('approval-request')
    bridge.close()
  })

  it('holds an unbound early resolution through a stale snapshot and accepts a proven new opening', async () => {
    const child = new FakeCodexProcess()
    const desktopSocket = new FakeCodexDesktopSocket()
    desktopSocket.waitingInputSnapshotThreadIds.clear()
    const { bridge, triggerPluginOut } = loadCodexBridge(child, () => nativeRegistryText(), desktopSocket)
    try {
      const baseline = await bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })
      const task = baseline.value.threads[1]
      const threadId = FIXED_THREAD_IDS[1]
      desktopSocket.streamOwnerConnected = false
      const request = { type: 'userInput', method: 'item/tool/requestOptionPicker', requestId: 7 }
      const push = (change: Record<string, any>) => desktopSocket.push({
        type: 'broadcast', method: 'thread-stream-state-changed', sourceClientId: 'codex-desktop-owner', version: 11,
        params: { hostId: 'local', conversationId: threadId, change }
      })
      const snapshot = (revision: number, requests: unknown[]) => push({
        type: 'snapshot', revision, conversationState: {
          threadRuntimeStatus: { type: 'active', activeFlags: requests.length ? ['waitingOnUserInput'] : [] }, requests
        }
      })
      const flags = async () => (await bridge.readActivitySnapshot()).value.entries
        .find((entry: Record<string, any>) => entry.key === task.key)?.activeFlags
      snapshot(2, [])
      await new Promise(setImmediate)
      child.stdout.emit('data', `${JSON.stringify({ method: 'serverRequest/resolved', params: { threadId, requestId: 7 } })}\n`)
      snapshot(3, [request])
      await new Promise(setImmediate)
      expect(await flags()).toEqual([])
      snapshot(4, [])
      push({ type: 'patches', baseRevision: 4, revision: 5, patches: [{ op: 'add', path: ['requests', 0], value: request }] })
      await new Promise(setImmediate)
      expect(await flags()).toEqual(['waitingOnUserInput'])
    } finally {
      triggerPluginOut(true)
    }
  })

  it('keeps known Desktop questions and slot indices through partial request coverage', async () => {
    const child = new FakeCodexProcess()
    const socket = new FakeCodexDesktopSocket()
    socket.waitingInputSnapshotThreadIds.clear()
    const context = loadCodexBridge(child, () => nativeRegistryText(), socket)
    const threadId = FIXED_THREAD_IDS[1]
    const command = { id: 1, method: 'item/commandExecution/requestApproval' }
    const question = { id: 2, method: 'item/tool/requestOptionPicker' }
    const unrecognized = { id: 3, method: 'fixture/unknownRequest' }
    const push = (change: Record<string, unknown>) => socket.push({
      type: 'broadcast', method: 'thread-stream-state-changed', sourceClientId: 'codex-desktop-owner', version: 11,
      params: { hostId: 'local', conversationId: threadId, change }
    })
    const snapshot = (revision: number, requests: unknown[], activeFlags: string[] = []) => push({
      type: 'snapshot', revision, conversationState: { threadRuntimeStatus: { type: 'active', activeFlags }, requests }
    })
    const patch = (baseRevision: number, revision: number, patches: unknown[]) => push({
      type: 'patches', baseRevision, revision, patches
    })
    try {
      const baseline = await context.bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })
      const key = baseline.value.threads[1].key
      socket.streamOwnerConnected = false
      const flags = async () => (await context.bridge.readActivitySnapshot()).value.entries
        .find((entry: Record<string, unknown>) => entry.key === key)?.activeFlags?.slice().sort()

      snapshot(10, [unrecognized, question, command], ['fixtureFutureFlag'])
      await vi.waitFor(async () => expect(await flags()).toEqual(['waitingOnApproval', 'waitingOnUserInput']))
      const reasons = (stage: string) => context.diagnosticEvents.filter(event =>
        event.event === 'codex-task-sync' && event.details?.stage === stage).map(event => event.details?.reason)
      expect(reasons('stream-received')).toContain('request-and-runtime-unsupported')
      patch(10, 11, [{ op: 'remove', path: ['requests', 1] }])
      await vi.waitFor(async () => expect(await flags()).toEqual(['waitingOnApproval']))

      patch(11, 12, [
        { op: 'remove', path: ['requests', 0] },
        { op: 'add', path: ['requests', 0], value: question },
        { op: 'add', path: ['requests', 1], value: unrecognized },
        { op: 'add', path: ['threadRuntimeStatus', 'activeFlags', 1], value: 'waitingOnApproval' },
        { op: 'remove', path: ['threadRuntimeStatus', 'activeFlags', 0] }
      ])
      await vi.waitFor(async () => expect(await flags()).toEqual(['waitingOnApproval', 'waitingOnUserInput']))
      patch(12, 13, [{ op: 'remove', path: ['requests', 0] }])
      await vi.waitFor(async () => expect(await flags()).toEqual(['waitingOnApproval']))
      patch(13, 14, [
        { op: 'remove', path: ['requests', 1] },
        { op: 'remove', path: ['threadRuntimeStatus', 'activeFlags', 0] }
      ])
      await vi.waitFor(async () => expect(await flags()).toEqual([]))

      patch(14, 15, [{ op: 'add', path: ['requests', 0], value: null }])
      await vi.waitFor(() => expect(reasons('stream-rejected')).toContain('patch-value-invalid'))
    } finally {
      context.triggerPluginOut(true)
    }
  })

  it('keeps a previously confirmed native question in V7 when a mixed snapshot omits it', async () => {
    const child = new FakeCodexProcess()
    const threadId = FIXED_THREAD_IDS[1]
    const turnId = `turn-${threadId}`
    const startedAt = Date.now() - 10_000
    child.threadSources.set(threadId, 'user')
    child.turnOverrides.set(threadId, { id: turnId, status: 'inProgress', startedAt })
    const socket = new FakeCodexDesktopSocket()
    socket.waitingInputSnapshotThreadIds.clear()
    const context = loadCodexBridge(child, () => nativeRegistryText(), socket)
    const kernel = context.platform.companionKernel
    const question = { id: 'known-question', method: 'item/tool/requestUserInput', params: { threadId, turnId } }
    const unknown = { id: 'opaque-request', method: 'fixture/unknownRequest' }
    const snapshot = (revision: number, requests: unknown[]) => socket.push({
      type: 'broadcast', method: 'thread-stream-state-changed', sourceClientId: 'codex-desktop-owner', version: 11,
      params: { hostId: 'local', conversationId: threadId, change: { type: 'snapshot', revision, conversationState: {
        threadSource: 'user', threadRuntimeStatus: { type: 'active', activeFlags: [] }, requests, hasUnreadTurn: false,
        turns: [{ turnId, status: 'inProgress', turnStartedAtMs: startedAt, itemsView: 'full', items: [] }]
      } } }
    })
    try {
      const baseline = await context.bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })
      const key = baseline.value.threads[1].key
      socket.streamOwnerConnected = false
      const member = (pack = kernel.getPackage()) => kernel.getCodexDiagnosticMembers(pack).get(key)?.[0]
      const phase = (pack = kernel.getPackage()) => pack.tasks.find((task: Record<string, unknown>) => task.key === key)?.phase
      kernel.attach({ enabled: true, providers: { codex: true, claude: false, cursor: false } })

      snapshot(10, [question])
      await vi.waitFor(() => expect(member()?.openRequestRefs).toHaveLength(1))
      const opened = kernel.getPackage()
      expect(phase(opened)).toBe('waiting-input')

      snapshot(11, [unknown])
      await vi.waitFor(() => {
        expect(kernel.getPackage().packageRevision).toBeGreaterThan(opened.packageRevision)
        expect(member()?.openRequestRefs).toBeUndefined()
        expect(phase()).toBe('waiting-input')
      })
      expect(kernel.getPackage().views.counts.input).toBe(opened.views.counts.input)

      snapshot(12, [])
      await vi.waitFor(() => {
        expect(member()?.openRequestRefs).toEqual([])
        expect(phase()).toBe('running')
      })
      expect(member(opened)?.openRequestRefs).toHaveLength(1)

      snapshot(13, [{ ...question, id: 'second-question' }])
      await vi.waitFor(() => expect(member()?.openRequestRefs).toHaveLength(1))
      snapshot(14, [unknown])
      await vi.waitFor(() => expect(member()?.openRequestRefs).toBeUndefined())
      const resolveQuestion = (scope: Record<string, string>) => child.stdout.emit('data', `${JSON.stringify({
        method: 'serverRequest/resolved', params: { threadId, requestId: 'second-question', ...scope }
      })}\n`)
      resolveQuestion({})
      expect(phase()).toBe('waiting-input')
      resolveQuestion({ turnId, requestMethod: question.method })
      await vi.waitFor(() => expect(phase()).toBe('running'))
      expect(member()?.openRequestRefs).toBeUndefined()
    } finally {
      context.triggerPluginOut(true)
    }
  })

  it.each(['turn', 'owner', 'both'])('keeps a reused request id independent after a %s change', async (change) => {
    const child = new FakeCodexProcess()
    const desktopSocket = new FakeCodexDesktopSocket()
    desktopSocket.waitingInputSnapshotThreadIds.clear()
    const { bridge, triggerPluginOut } = loadCodexBridge(child, () => nativeRegistryText(), desktopSocket)
    try {
      const baseline = await bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })
      const task = baseline.value.threads[1]
      const threadId = FIXED_THREAD_IDS[1]
      const method = 'item/tool/requestOptionPicker'
      desktopSocket.streamOwnerConnected = false
      const snapshot = (owner: string, revision: number, turnId: string, requestId: number | string) => desktopSocket.push({
        type: 'broadcast', method: 'thread-stream-state-changed', sourceClientId: owner, version: 11,
        params: { hostId: 'local', conversationId: threadId, change: {
          type: 'snapshot', revision, conversationState: {
            threadRuntimeStatus: { type: 'active', activeFlags: [] },
            turns: [{ turnId, status: 'inProgress' }],
            requests: [{ type: 'userInput', method, requestId, params: { turnId, threadId } }]
          }
        } }
      })
      const resolveRequest = (requestId: number | string, turnId?: string) => child.stdout.emit('data', `${JSON.stringify({
        method: 'serverRequest/resolved', params: { threadId, requestId, ...(turnId ? { turnId, requestMethod: method } : {}) }
      })}\n`)
      const flags = async () => (await bridge.readActivitySnapshot()).value.entries
        .find((entry: Record<string, any>) => entry.key === task.key)?.activeFlags

      snapshot('codex-desktop-owner', 2, 'first-turn', 7)
      await vi.waitFor(async () => expect(await flags()).toEqual(['waitingOnUserInput']))
      resolveRequest('7')
      expect(await flags()).toEqual(['waitingOnUserInput'])
      resolveRequest(7)
      expect(await flags()).toEqual([])

      const ownerChanged = change !== 'turn'
      const nextOwner = ownerChanged ? 'codex-desktop-owner-2' : 'codex-desktop-owner'
      const nextTurn = change === 'owner' ? 'first-turn' : 'second-turn'
      const nextRevision = ownerChanged ? 1 : 3
      if (ownerChanged) {
        desktopSocket.push({ type: 'broadcast', method: 'client-status-changed', sourceClientId: 'desktop-broker', version: 0,
          params: { clientId: 'codex-desktop-owner', status: 'disconnected' } })
      }
      snapshot(nextOwner, nextRevision, nextTurn, 7)
      await vi.waitFor(async () => expect(await flags()).toEqual(['waitingOnUserInput']))
      resolveRequest(7)
      expect(await flags()).toEqual(['waitingOnUserInput'])
      resolveRequest(7, nextTurn)
      if (nextTurn === 'first-turn') {
        expect(await flags()).toEqual(['waitingOnUserInput'])
        desktopSocket.push({ type: 'broadcast', method: 'thread-stream-state-changed', sourceClientId: nextOwner, version: 11,
          params: { hostId: 'local', conversationId: threadId, change: {
            type: 'patches', baseRevision: nextRevision, revision: nextRevision + 1,
            patches: [{ op: 'replace', path: ['requests'], value: [] }]
          } } })
        await new Promise(setImmediate)
      }
      expect(await flags()).toEqual([])
    } finally {
      triggerPluginOut(true)
    }
  })

  it('records runtime waiting-flag removal as a causal barrier against stale full snapshots', async () => {
    const child = new FakeCodexProcess()
    const desktopSocket = new FakeCodexDesktopSocket()
    desktopSocket.waitingInputSnapshotThreadIds.clear()
    const { bridge } = loadCodexBridge(child, () => nativeRegistryText(), desktopSocket)
    const baseline = await bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })
    await new Promise((resolve) => setTimeout(resolve, 0))
    const task = baseline.value.threads[1]
    const push = (change: Record<string, any>) => desktopSocket.push({
      type: 'broadcast',
      method: 'thread-stream-state-changed',
      sourceClientId: 'codex-desktop-owner',
      version: 11,
      params: { hostId: 'local', conversationId: FIXED_THREAD_IDS[1], change }
    })

    push({
      type: 'snapshot',
      revision: 2,
      conversationState: {
        threadRuntimeStatus: { type: 'active', activeFlags: ['waitingOnApproval'] },
        resumeState: '',
        hasUnreadTurn: false,
        requests: []
      }
    })
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect((await bridge.readActivitySnapshot()).value.entries.find((entry: Record<string, any>) => entry.key === task.key)).toMatchObject({
      activeFlags: ['waitingOnApproval']
    })

    push({
      type: 'patches',
      baseRevision: 2,
      revision: 3,
      patches: [{ op: 'replace', path: ['threadRuntimeStatus', 'activeFlags'], value: [] }]
    })
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect((await bridge.readActivitySnapshot()).value.entries.find((entry: Record<string, any>) => entry.key === task.key)).toMatchObject({
      status: 'active',
      activeFlags: []
    })

    push({
      type: 'snapshot',
      revision: 4,
      conversationState: {
        threadRuntimeStatus: { type: 'active', activeFlags: ['waitingOnApproval'] },
        resumeState: '',
        hasUnreadTurn: false,
        requests: []
      }
    })
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect((await bridge.readActivitySnapshot()).value.entries.find((entry: Record<string, any>) => entry.key === task.key)).toMatchObject({
      status: 'active',
      activeFlags: []
    })
    bridge.close()
  })

  it('applies the same waiting-clear barrier to a Side Chat turn and rejects its stale request snapshot', async () => {
    const child = new FakeCodexProcess()
    const desktopSocket = new FakeCodexDesktopSocket()
    desktopSocket.waitingInputSnapshotThreadIds.clear()
    const { bridge } = loadCodexBridge(child, () => nativeRegistryText(), desktopSocket)
    const baseline = await bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })
    await new Promise((resolve) => setTimeout(resolve, 0))
    const parent = baseline.value.threads[1]
    const sideThreadId = 'a2345678-1234-4234-8234-123456789abc'
    const sideRequest = { type: 'plan', method: 'item/plan/requestImplementation', requestId: 'side-plan-request' }
    const pushSideSnapshot = (revision: number) => desktopSocket.push({
      type: 'broadcast',
      method: 'thread-stream-state-changed',
      sourceClientId: 'codex-desktop-owner',
      version: 11,
      params: {
        hostId: 'local',
        conversationId: sideThreadId,
        change: {
          type: 'snapshot',
          revision,
          conversationState: {
            sideConversation: true,
            forkedFromId: FIXED_THREAD_IDS[1],
            threadRuntimeStatus: { type: 'active', activeFlags: [] },
            resumeState: '',
            hasUnreadTurn: false,
            requests: [sideRequest]
          }
        }
      }
    })
    pushSideSnapshot(1)
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect((await bridge.readActivitySnapshot()).value.entries.find((entry: Record<string, any>) => entry.key === parent.key)).toMatchObject({
      activeFlags: ['waitingOnUserInput'],
      planImplementationOnly: true
    })

    child.stdout.emit('data', `${JSON.stringify({
      method: 'turn/started',
      params: { threadId: sideThreadId, turn: { status: 'inProgress', startedAt: 2_100_000_000 } }
    })}\n`)
    await new Promise((resolve) => setTimeout(resolve, 0))
    pushSideSnapshot(2)
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect((await bridge.readActivitySnapshot()).value.entries.find((entry: Record<string, any>) => entry.key === parent.key)).toMatchObject({
      status: 'active',
      activeFlags: [],
      planImplementationOnly: false,
      lastTurnStatus: 'inProgress'
    })
    bridge.close()
  })

  it('bounds a revision-gap resubscribe to 1.25s without guessing or scanning full inventory', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(2_100_000_000_000)
    try {
      const child = new FakeCodexProcess()
      const desktopSocket = new FakeCodexDesktopSocket()
      const { bridge } = loadCodexBridge(child, () => nativeRegistryText(), desktopSocket, true)
      const baseline = await readInventoryWithFakeTimers({ bridge })
      await vi.advanceTimersByTimeAsync(0)
      const task = baseline.value.threads[0]
      const inventoryReads = child.writes.filter((frame) => frame.method === 'thread/list').length
      const followWrites = () => desktopSocket.writes.filter((frame) =>
        frame.method === 'thread-stream-following-changed'
        && frame.params?.conversationId === FIXED_THREAD_IDS[0]
      ).length
      const followsBeforeGap = followWrites()

      desktopSocket.streamOwnerConnected = false
      desktopSocket.push({
        type: 'broadcast',
        method: 'thread-stream-state-changed',
        sourceClientId: 'codex-desktop-owner',
        version: 11,
        params: {
          hostId: 'local',
          conversationId: FIXED_THREAD_IDS[0],
          change: {
            type: 'patches',
            baseRevision: 99,
            revision: 100,
            patches: [{ op: 'replace', path: ['requests'], value: [] }]
          }
        }
      })
      await Promise.resolve()
      await Promise.resolve()
      await vi.advanceTimersByTimeAsync(1_249)

      const conservative = await bridge.readActivitySnapshot({ phaseOnly: true })
      expect(conservative.value.entries.find((entry: Record<string, any>) => entry.key === task.key)).toMatchObject({
        status: 'active',
        activeFlags: ['waitingOnUserInput']
      })
      expect(conservative.value.decisionDiagnostics.waitingEdgeRecoveryExpired).toBe(0)
      expect(followWrites() - followsBeforeGap).toBe(12)
      expect(child.writes.filter((frame) => frame.method === 'thread/list')).toHaveLength(inventoryReads)

      await vi.advanceTimersByTimeAsync(1)
      const expired = await bridge.readActivitySnapshot({ phaseOnly: true })
      expect(expired.value.decisionDiagnostics).toMatchObject({
        waitingEdgeResubscribe: 1,
        waitingEdgeRecoveryExpired: 1
      })
      expect(followWrites() - followsBeforeGap).toBeLessThanOrEqual(12)
      expect(child.writes.filter((frame) => frame.method === 'thread/list')).toHaveLength(inventoryReads)
      bridge.close()
    } finally {
      vi.useRealTimers()
    }
  })

  it('cancels a revision-gap resubscribe as soon as exact App Server evidence arrives', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(2_100_000_000_000)
    try {
      const child = new FakeCodexProcess()
      const desktopSocket = new FakeCodexDesktopSocket()
      const { bridge } = loadCodexBridge(child, () => nativeRegistryText(), desktopSocket, true)
      const baseline = await readInventoryWithFakeTimers({ bridge })
      await vi.advanceTimersByTimeAsync(0)
      const task = baseline.value.threads[0]
      const followWrites = () => desktopSocket.writes.filter((frame) =>
        frame.method === 'thread-stream-following-changed'
        && frame.params?.conversationId === FIXED_THREAD_IDS[0]
      ).length

      desktopSocket.streamOwnerConnected = false
      desktopSocket.push({
        type: 'broadcast',
        method: 'thread-stream-state-changed',
        sourceClientId: 'codex-desktop-owner',
        version: 11,
        params: {
          hostId: 'local',
          conversationId: FIXED_THREAD_IDS[0],
          change: {
            type: 'patches',
            baseRevision: 99,
            revision: 100,
            patches: [{ op: 'replace', path: ['requests'], value: [] }]
          }
        }
      })
      await vi.advanceTimersByTimeAsync(300)

      child.stdout.emit('data', `${JSON.stringify({
        method: 'turn/started',
        params: {
          threadId: FIXED_THREAD_IDS[0],
          turn: { status: 'inProgress', startedAt: 2_100_000_100 }
        }
      })}\n`)
      await Promise.resolve()
      const followsAfterEvidence = followWrites()
      await vi.advanceTimersByTimeAsync(1_250)

      const current = await bridge.readActivitySnapshot({ phaseOnly: true })
      expect(current.value.entries.find((entry: Record<string, any>) => entry.key === task.key)).toMatchObject({
        status: 'active',
        activeFlags: [],
        statusAuthority: 'app-server-live'
      })
      expect(current.value.decisionDiagnostics).toMatchObject({
        waitingEdgeResubscribe: 1,
        waitingEdgeRecoveryExpired: 0
      })
      expect(followWrites()).toBe(followsAfterEvidence)
      bridge.close()
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps App Server aliases and Desktop observation hot across a non-kill pluginOut', async () => {
    const child = new FakeCodexProcess(false, false)
    const desktopSocket = new FakeCodexDesktopSocket()
    desktopSocket.planImplementationSnapshotThreadIds.add(FIXED_THREAD_IDS[3])
    const { bridge, spawn, triggerPluginOut } = loadCodexBridge(child, () => nativeRegistryText(), desktopSocket)
    const baseline = await bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })
    await new Promise((resolve) => setTimeout(resolve, 0))
    const planTask = baseline.value.threads[3]
    expect((await bridge.readActivitySnapshot()).value.entries.find((entry: Record<string, any>) => entry.key === planTask.key)).toMatchObject({
      activeFlags: ['waitingOnUserInput'],
      planImplementationOnly: true,
      statusAuthority: 'desktop-live'
    })
    const unfollowsBefore = desktopSocket.writes.filter((message) => message.method === 'thread-stream-following-changed' && message.params?.following === false).length

    triggerPluginOut(false)
    expect(child.endCalls).toBe(0)
    expect(spawn).toHaveBeenCalledTimes(1)
    expect(desktopSocket.writable).toBe(true)
    expect(desktopSocket.writes.filter((message) => message.method === 'thread-stream-following-changed' && message.params?.following === false)).toHaveLength(unfollowsBefore)
    const inventoryReadsBeforeOpen = child.writes.filter((frame) => frame.method === 'thread/list' || frame.method === 'thread/turns/list').length
    await expect(bridge.openThread(planTask.actionAlias)).resolves.toMatchObject({ outcome: 'dispatched' })
    expect(child.writes.filter((frame) => frame.method === 'thread/list' || frame.method === 'thread/turns/list')).toHaveLength(inventoryReadsBeforeOpen)

    const reopened = await bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })
    expect(spawn).toHaveBeenCalledTimes(1)
    expect(reopened.value.threads.find((thread: Record<string, any>) => thread.key === planTask.key)).toMatchObject({
      status: 'active',
      activeFlags: ['waitingOnUserInput'],
      planImplementationOnly: true,
      statusAuthority: 'desktop-live'
    })

    triggerPluginOut(true)
    expect(child.endCalls).toBe(1)
    expect(desktopSocket.writable).toBe(false)
  })

  it('keeps stopped authority while Codex Desktop switches its followed task', async () => {
    const child = new FakeCodexProcess()
    child.interruptedTurnIds.add(FIXED_THREAD_IDS[3])
    const desktopSocket = new FakeCodexDesktopSocket()
    const { bridge } = loadCodexBridge(child, () => nativeRegistryText(), desktopSocket)
    const baseline = await bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })
    await new Promise((resolve) => setTimeout(resolve, 0))

    const task = baseline.value.threads[3]
    expect((await bridge.readActivitySnapshot()).value.entries.find((entry: Record<string, any>) => entry.key === task.key)).toMatchObject({
      status: 'idle',
      statusAuthority: 'desktop-live',
      lastTurnStatus: 'interrupted'
    })

    const deltas: Array<Record<string, any>> = []
    const stop = bridge.onActivityChanged((delta) => deltas.push(delta))
    const writesBeforeSwitch = desktopSocket.writes.length
    desktopSocket.push({
      type: 'broadcast',
      method: 'thread-stream-following-changed',
      sourceClientId: 'codex-desktop-owner',
      version: 1,
      params: { hostId: 'local', conversationId: FIXED_THREAD_IDS[3], following: false }
    })
    await new Promise((resolve) => setTimeout(resolve, 0))
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(desktopSocket.writes.slice(writesBeforeSwitch)).toContainEqual(expect.objectContaining({
      type: 'broadcast',
      method: 'thread-stream-following-changed',
      targetClientIds: ['codex-desktop-owner'],
      params: { hostId: 'local', conversationId: FIXED_THREAD_IDS[3], following: true }
    }))
    const switchedEntries = deltas.flatMap((delta) => delta.entries || [])
      .filter((entry: Record<string, any>) => entry.key === task.key)
    expect(switchedEntries).toEqual([])
    expect((await bridge.readActivitySnapshot()).value.entries.find((entry: Record<string, any>) => entry.key === task.key)).toMatchObject({
      status: 'idle',
      statusAuthority: 'desktop-live',
      lastTurnStatus: 'interrupted'
    })
    stop()
    bridge.close()
  })

  it('re-announces follow only for an explicit status request, never a peer follow announcement', async () => {
    const child = new FakeCodexProcess()
    const desktopSocket = new FakeCodexDesktopSocket()
    const { bridge } = loadCodexBridge(child, () => nativeRegistryText(), desktopSocket)
    await bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })
    await new Promise((resolve) => setTimeout(resolve, 0))

    const positiveFollowsBefore = desktopSocket.writes.filter((message) => (
      message.method === 'thread-stream-following-changed'
      && message.params?.conversationId === FIXED_THREAD_IDS[0]
      && message.params?.following === true
    )).length
    expect(positiveFollowsBefore).toBeGreaterThan(0)

    desktopSocket.push({
      type: 'broadcast',
      method: 'thread-stream-following-status-requested',
      sourceClientId: 'codex-desktop-owner',
      targetClientIds: ['eypc-test-client'],
      version: 1,
      params: { hostId: 'local', conversationId: FIXED_THREAD_IDS[0] }
    })
    await new Promise((resolve) => setTimeout(resolve, 0))

    const positiveFollowsAfterRequest = desktopSocket.writes.filter((message) => (
      message.method === 'thread-stream-following-changed'
      && message.params?.conversationId === FIXED_THREAD_IDS[0]
      && message.params?.following === true
    ))
    expect(positiveFollowsAfterRequest).toHaveLength(positiveFollowsBefore + 1)
    expect(positiveFollowsAfterRequest.at(-1)?.targetClientIds).toEqual(['codex-desktop-owner'])

    desktopSocket.push({
      type: 'broadcast',
      method: 'thread-stream-following-changed',
      sourceClientId: 'codex-peer-follower',
      targetClientIds: ['eypc-test-client'],
      version: 1,
      params: { hostId: 'local', conversationId: FIXED_THREAD_IDS[0], following: true }
    })
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(desktopSocket.writes.filter((message) => (
      message.method === 'thread-stream-following-changed'
      && message.params?.conversationId === FIXED_THREAD_IDS[0]
      && message.params?.following === true
    ))).toHaveLength(positiveFollowsBefore + 1)
    bridge.close()
  })

  it('lets a fresh App Server active event outrank an older interrupted Desktop idle event across read-state and inventory replay', async () => {
    const child = new FakeCodexProcess()
    child.interruptedTurnIds.add(FIXED_THREAD_IDS[3])
    const desktopSocket = new FakeCodexDesktopSocket()
    const { bridge } = loadCodexBridge(child, () => nativeRegistryText(), desktopSocket)
    const baseline = await bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })
    await new Promise((resolve) => setTimeout(resolve, 0))

    const task = baseline.value.threads[3]
    expect((await bridge.readActivitySnapshot()).value.entries.find((entry: Record<string, any>) => entry.key === task.key)).toMatchObject({
      status: 'idle',
      statusAuthority: 'desktop-live',
      lastTurnStatus: 'interrupted'
    })

    desktopSocket.push({
      type: 'broadcast',
      method: 'thread-stream-state-changed',
      sourceClientId: 'codex-desktop-owner',
      version: 11,
      params: {
        hostId: 'local',
        conversationId: FIXED_THREAD_IDS[3],
        change: {
          type: 'patches',
          baseRevision: 1,
          revision: 2,
          patches: [{ op: 'replace', path: ['threadRuntimeStatus', 'type'], value: 'idle' }]
        }
      }
    })
    await new Promise((resolve) => setTimeout(resolve, 0))

    child.interruptedTurnIds.delete(FIXED_THREAD_IDS[3])
    child.inProgressTurnIds.add(FIXED_THREAD_IDS[3])
    child.stdout.emit('data', `${JSON.stringify({
      method: 'turn/started',
      params: {
        threadId: FIXED_THREAD_IDS[3],
        turn: { status: 'inProgress', startedAt: 1_900_000_000 }
      }
    })}\n`)
    expect((await bridge.readActivitySnapshot()).value.entries.find((entry: Record<string, any>) => entry.key === task.key)).toMatchObject({
      status: 'active',
      statusAuthority: 'app-server-live',
      activityEvidence: 'activity-event',
      lastTurnStatus: 'inProgress'
    })
    const latestTurnReadsBeforeUnread = child.writes.filter((frame) => frame.method === 'thread/turns/list' && frame.params?.limit === 1).length

    desktopSocket.push({
      type: 'broadcast',
      method: 'thread-stream-state-changed',
      sourceClientId: 'codex-desktop-owner',
      version: 11,
      params: {
        hostId: 'local',
        conversationId: FIXED_THREAD_IDS[3],
        change: {
          type: 'patches',
          baseRevision: 2,
          revision: 3,
          patches: [{ op: 'replace', path: ['hasUnreadTurn'], value: true }]
        }
      }
    })
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect((await bridge.readActivitySnapshot()).value.entries.find((entry: Record<string, any>) => entry.key === task.key)).toMatchObject({
      status: 'active',
      statusAuthority: 'app-server-live',
      lastTurnStatus: 'inProgress'
    })
    expect(child.writes.filter((frame) => frame.method === 'thread/turns/list' && frame.params?.limit === 1)).toHaveLength(latestTurnReadsBeforeUnread)

    desktopSocket.push({
      type: 'broadcast',
      method: 'thread-stream-following-changed',
      sourceClientId: 'codex-desktop-owner',
      version: 1,
      params: { hostId: 'local', conversationId: FIXED_THREAD_IDS[3], following: false }
    })
    await new Promise((resolve) => setTimeout(resolve, 0))
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect((await bridge.readActivitySnapshot()).value.entries.find((entry: Record<string, any>) => entry.key === task.key)).toMatchObject({
      status: 'active',
      statusAuthority: 'app-server-live',
      lastTurnStatus: 'inProgress'
    })
    expect(child.writes.filter((frame) => frame.method === 'thread/turns/list' && frame.params?.limit === 1)).toHaveLength(latestTurnReadsBeforeUnread)

    for (let scan = 0; scan < 2; scan += 1) {
      expect((await bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })).value.threads
        .find((thread: Record<string, any>) => thread.key === task.key)).toMatchObject({
        status: 'active',
        statusAuthority: 'app-server-live',
        lastTurnStatus: 'inProgress'
      })
    }

    desktopSocket.push({
      type: 'broadcast',
      method: 'thread-stream-state-changed',
      sourceClientId: 'codex-desktop-owner',
      version: 11,
      params: {
        hostId: 'local',
        conversationId: FIXED_THREAD_IDS[3],
        change: {
          type: 'patches',
          baseRevision: 1,
          revision: 2,
          patches: [{ op: 'replace', path: ['threadRuntimeStatus', 'type'], value: 'idle' }]
        }
      }
    })
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect((await bridge.readActivitySnapshot()).value.entries.find((entry: Record<string, any>) => entry.key === task.key)).toMatchObject({
      status: 'active',
      statusAuthority: 'app-server-live',
      lastTurnStatus: 'inProgress'
    })
    bridge.close()
  })

  it('reconciles a previously interrupted Turn when a task-switch refollow replays the old active snapshot', async () => {
    const child = new FakeCodexProcess()
    child.interruptedTurnIds.add(FIXED_THREAD_IDS[3])
    const desktopSocket = new FakeCodexDesktopSocket()
    desktopSocket.activeSnapshotThreadIds.add(FIXED_THREAD_IDS[3])
    const { bridge } = loadCodexBridge(child, () => nativeRegistryText(), desktopSocket)
    const baseline = await bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })
    await new Promise((resolve) => setTimeout(resolve, 0))

    const task = baseline.value.threads[3]
    expect((await bridge.readActivitySnapshot()).value.entries.find((entry: Record<string, any>) => entry.key === task.key)).toMatchObject({
      status: 'active',
      statusAuthority: 'desktop-live',
      lastTurnStatus: 'interrupted'
    })

    const turnsBeforeSwitch = child.writes.filter((frame) => frame.method === 'thread/turns/list' && frame.params?.threadId === FIXED_THREAD_IDS[3]).length
    const deltas: Array<Record<string, any>> = []
    const stop = bridge.onActivityChanged((delta) => deltas.push(delta))
    child.interruptedTurnIds.delete(FIXED_THREAD_IDS[3])
    desktopSocket.push({
      type: 'broadcast',
      method: 'thread-stream-following-changed',
      sourceClientId: 'codex-desktop-owner',
      version: 1,
      params: { hostId: 'local', conversationId: FIXED_THREAD_IDS[3], following: false }
    })
    await new Promise((resolve) => setTimeout(resolve, 0))
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(child.writes.filter((frame) => frame.method === 'thread/turns/list' && frame.params?.threadId === FIXED_THREAD_IDS[3]).length).toBeGreaterThan(turnsBeforeSwitch)
    const completedEntries = deltas.flatMap((delta) => delta.entries || [])
      .filter((entry: Record<string, any>) => entry.key === task.key && entry.lastTurnStatus === 'completed')
    expect(completedEntries.at(-1)).toMatchObject({
      status: 'active',
      statusAuthority: 'desktop-live',
      lastTurnStatus: 'completed',
      lastTurnStartedAt: 1_900_000_000_000,
      lastTurnCompletedAt: 2_000_000_071_000,
      lastTurnEvidence: 'targeted-after-exit'
    })
    expect(JSON.stringify(deltas)).not.toContain(FIXED_THREAD_IDS[3])
    stop()
    bridge.close()
  })

  it('ignores private state patches and confirms an active-to-idle task with one targeted latest-Turn read', async () => {
    const child = new FakeCodexProcess()
    child.inProgressTurnIds.add(FIXED_THREAD_IDS[0])
    const desktopSocket = new FakeCodexDesktopSocket()
    const { bridge } = loadCodexBridge(child, () => nativeRegistryText(), desktopSocket)
    const baseline = await bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(baseline.value.threads[0]).toMatchObject({ lastTurnStatus: 'inProgress' })

    const turnsBeforeExit = child.writes.filter((frame) => frame.method === 'thread/turns/list')
    const deltas: Array<Record<string, any>> = []
    const stop = bridge.onActivityChanged((delta) => deltas.push(delta))
    child.inProgressTurnIds.delete(FIXED_THREAD_IDS[0])
    const resubscribeWritesBefore = desktopSocket.writes.filter((frame) => frame.method === 'thread-stream-following-changed').length
    desktopSocket.push({
      type: 'broadcast',
      method: 'thread-stream-state-changed',
      sourceClientId: 'codex-desktop-owner',
      version: 11,
      params: {
        hostId: 'local',
        conversationId: FIXED_THREAD_IDS[0],
        change: {
          type: 'patches',
          baseRevision: 1,
          revision: 2,
          patches: [
            {
              op: 'replace',
              path: ['turnHistory', 'history', 'entitiesByKey', 'private-turn', 'items', '0', 'content', '0', 'text'],
              value: 'private completion body'
            },
            { op: 'replace', path: ['threadRuntimeStatus', 'type'], value: 'idle' },
            { op: 'replace', path: ['requests'], value: [] },
            { op: 'replace', path: ['hasUnreadTurn'], value: false }
          ]
        }
      }
    })
    await new Promise((resolve) => setTimeout(resolve, 0))
    await new Promise((resolve) => setTimeout(resolve, 0))

    const turnsAfterExit = child.writes.filter((frame) => frame.method === 'thread/turns/list')
    expect(turnsAfterExit).toHaveLength(turnsBeforeExit.length + 1)
    expect(turnsAfterExit.at(-1)?.params).toEqual({
      threadId: FIXED_THREAD_IDS[0],
      limit: 1,
      sortDirection: 'desc',
      itemsView: 'notLoaded'
    })
    expect(desktopSocket.writes.filter((frame) => frame.method === 'thread-stream-following-changed')).toHaveLength(resubscribeWritesBefore)
    expect(deltas.at(-1)).toMatchObject({
      inventoryChanged: false,
      entries: [{
        key: baseline.value.threads[0].key,
        status: 'idle',
        lastTurnStatus: 'completed',
        lastTurnStartedAt: 1_900_000_000_000,
        lastTurnCompletedAt: 2_000_000_071_000,
        lastTurnEvidence: 'targeted-after-exit'
      }]
    })
    expect(JSON.stringify(deltas)).not.toContain(FIXED_THREAD_IDS[0])
    expect(JSON.stringify(deltas)).not.toContain('private completion body')
    stop()
    bridge.close()
  })

  it('retries one targeted latest-Turn read after a failure and only then publishes completion', async () => {
    vi.useFakeTimers()
    try {
      const child = new FakeCodexProcess()
      child.inProgressTurnIds.add(FIXED_THREAD_IDS[0])
      const desktopSocket = new FakeCodexDesktopSocket()
      const { bridge } = loadCodexBridge(child, () => nativeRegistryText(), desktopSocket, true)
      const baseline = await readInventoryWithFakeTimers({ bridge })
      await vi.advanceTimersByTimeAsync(0)
      const targeted = () => child.writes.filter((frame) => frame.method === 'thread/turns/list'
        && frame.params?.threadId === FIXED_THREAD_IDS[0] && frame.params?.limit === 1)
      const before = targeted().length
      const deltas: Array<Record<string, any>> = []
      const stop = bridge.onActivityChanged((delta) => deltas.push(delta))
      child.inProgressTurnIds.delete(FIXED_THREAD_IDS[0])
      child.transientTurnsFailures = 1
      desktopSocket.push({
        type: 'broadcast',
        method: 'thread-stream-state-changed',
        sourceClientId: 'codex-desktop-owner',
        version: 11,
        params: {
          hostId: 'local',
          conversationId: FIXED_THREAD_IDS[0],
          change: {
            type: 'patches',
            baseRevision: 1,
            revision: 2,
            patches: [
              { op: 'replace', path: ['threadRuntimeStatus', 'type'], value: 'idle' },
              { op: 'replace', path: ['requests'], value: [] }
            ]
          }
        }
      })
      await vi.advanceTimersByTimeAsync(0)
      expect(targeted()).toHaveLength(before + 1)
      expect(deltas.some((delta) => delta.entries?.some((entry: Record<string, any>) => entry.lastTurnEvidence === 'targeted-after-exit'))).toBe(false)
      await vi.advanceTimersByTimeAsync(300)
      expect(targeted()).toHaveLength(before + 2)
      expect(deltas.at(-1)?.entries?.[0]).toMatchObject({
        key: baseline.value.threads[0].key,
        lastTurnStatus: 'completed',
        lastTurnEvidence: 'targeted-after-exit'
      })
      stop()
      bridge.close()
    } finally {
      vi.useRealTimers()
    }
  })

  it('does not let an in-flight stale-active reader revoke a newer exact positive epoch', async () => {
    const child = new FakeCodexProcess()
    child.interruptedTurnIds.add(FIXED_THREAD_IDS[3])
    const desktopSocket = new FakeCodexDesktopSocket()
    desktopSocket.activeSnapshotThreadIds.add(FIXED_THREAD_IDS[3])
    const { bridge } = loadCodexBridge(child, () => nativeRegistryText(), desktopSocket)
    const baseline = await bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })
    await new Promise((resolve) => setTimeout(resolve, 0))
    await new Promise((resolve) => setTimeout(resolve, 0))
    child.interruptedTurnIds.delete(FIXED_THREAD_IDS[3])
    child.inProgressTurnIds.add(FIXED_THREAD_IDS[3])
    child.holdNextLatestTurnRead = true
    desktopSocket.push({
      type: 'broadcast',
      method: 'thread-stream-state-changed',
      sourceClientId: 'codex-desktop-owner',
      version: 11,
      params: {
        hostId: 'local',
        conversationId: FIXED_THREAD_IDS[3],
        change: {
          type: 'snapshot',
          revision: 2,
          conversationState: {
            threadRuntimeStatus: { type: 'active', activeFlags: [] },
            requests: [],
            hasUnreadTurn: false
          }
        }
      }
    })
    await new Promise((resolve) => setTimeout(resolve, 0))
    await new Promise((resolve) => setTimeout(resolve, 0))
    const task = baseline.value.threads[3]
    expect(child.heldLatestTurnReads).toHaveLength(1)

    child.stdout.emit('data', `${JSON.stringify({
      method: 'turn/started',
      params: {
        threadId: FIXED_THREAD_IDS[3],
        turn: { status: 'inProgress', startedAt: 1_900_000_100 }
      }
    })}\n`)
    await Promise.resolve()
    child.releaseHeldLatestTurnReads()
    await Promise.resolve()
    await Promise.resolve()

    expect((await bridge.readActivitySnapshot()).value.entries.find((entry: Record<string, any>) => entry.key === task.key)).toMatchObject({
      status: 'active',
      statusAuthority: 'app-server-live',
      lastTurnStatus: 'inProgress',
      lastTurnStartedAt: 1_900_000_100_000,
      lastTurnEvidence: 'turn-started'
    })
    bridge.close()
  })

  it('replaces an in-flight stale-active verification with the active-exit terminal read', async () => {
    const child = new FakeCodexProcess()
    child.interruptedTurnIds.add(FIXED_THREAD_IDS[1])
    const desktopSocket = new FakeCodexDesktopSocket()
    desktopSocket.activeSnapshotThreadIds.add(FIXED_THREAD_IDS[1])
    const { bridge } = loadCodexBridge(child, () => nativeRegistryText(), desktopSocket)
    const baseline = await bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })
    await new Promise((resolve) => setTimeout(resolve, 0))
    await new Promise((resolve) => setTimeout(resolve, 0))
    const task = baseline.value.threads[1]

    child.interruptedTurnIds.delete(FIXED_THREAD_IDS[1])
    child.inProgressTurnIds.add(FIXED_THREAD_IDS[1])
    child.holdNextLatestTurnRead = true
    desktopSocket.push({
      type: 'broadcast',
      method: 'thread-stream-state-changed',
      sourceClientId: 'codex-desktop-owner',
      version: 11,
      params: {
        hostId: 'local',
        conversationId: FIXED_THREAD_IDS[1],
        change: {
          type: 'snapshot',
          revision: 2,
          conversationState: {
            threadRuntimeStatus: { type: 'active', activeFlags: [] },
            requests: [],
            hasUnreadTurn: false
          }
        }
      }
    })
    await new Promise((resolve) => setTimeout(resolve, 0))
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(child.heldLatestTurnReads).toHaveLength(1)
    expect(child.heldLatestTurnReads[0]?.params).toMatchObject({ threadId: FIXED_THREAD_IDS[1], limit: 1 })
    const statusReadsWithHeldVerification = child.writes.filter((frame) => frame.method === 'thread/turns/list' && frame.params?.limit === 1).length

    child.inProgressTurnIds.delete(FIXED_THREAD_IDS[1])
    desktopSocket.push({
      type: 'broadcast',
      method: 'thread-stream-state-changed',
      sourceClientId: 'codex-desktop-owner',
      version: 11,
      params: {
        hostId: 'local',
        conversationId: FIXED_THREAD_IDS[1],
        change: {
          type: 'patches',
          baseRevision: 2,
          revision: 3,
          patches: [
            { op: 'replace', path: ['threadRuntimeStatus', 'type'], value: 'idle' },
            { op: 'replace', path: ['requests'], value: [] }
          ]
        }
      }
    })
    await new Promise((resolve) => setTimeout(resolve, 0))
    await new Promise((resolve) => setTimeout(resolve, 0))

    const settledAfterExit = (await bridge.readActivitySnapshot()).value.entries.find((entry: Record<string, any>) => entry.key === task.key)
    expect(settledAfterExit).toMatchObject({
      status: 'idle',
      lastTurnStatus: 'completed',
      lastTurnEvidence: 'targeted-after-exit'
    })
    expect(child.writes.filter((frame) => frame.method === 'thread/turns/list' && frame.params?.limit === 1)).toHaveLength(statusReadsWithHeldVerification + 1)

    child.releaseHeldLatestTurnReads()
    await Promise.resolve()
    await Promise.resolve()
    expect((await bridge.readActivitySnapshot()).value.entries.find((entry: Record<string, any>) => entry.key === task.key)).toMatchObject({
      status: 'idle',
      lastTurnStatus: 'completed',
      lastTurnEvidence: 'targeted-after-exit'
    })
    bridge.close()
  })

  it('keeps a conflicting terminal active snapshot ongoing after bounded Turn rereads and restores a real new Turn', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(2_100_000_000_000)
    try {
      const child = new FakeCodexProcess()
      child.interruptedTurnIds.add(FIXED_THREAD_IDS[3])
      const desktopSocket = new FakeCodexDesktopSocket()
      desktopSocket.activeSnapshotThreadIds.add(FIXED_THREAD_IDS[3])
      child.rolloutTexts.set(FIXED_THREAD_IDS[3], JSON.stringify({
        type: 'event_msg', timestamp: new Date(1_900_000_001_000).toISOString(),
        payload: { type: 'turn_aborted', turn_id: `turn-${FIXED_THREAD_IDS[3]}`, started_at: 1_900_000_000 }
      }))
      const { bridge } = loadCodexBridge(child, () => nativeRegistryText(), desktopSocket, true)
      const baseline = await readInventoryWithFakeTimers({ bridge })
      await Promise.resolve()
      await Promise.resolve()
      const task = baseline.value.threads.find((thread: Record<string, any>) => thread.name === '跨端未知')
      const initial = await bridge.readActivitySnapshot()
      expect(initial.value.entries.find((entry: Record<string, any>) => entry.key === task.key)).toMatchObject({
        status: 'active',
        statusAuthority: 'desktop-live',
        lastTurnStatus: 'interrupted'
      })

      await vi.advanceTimersByTimeAsync(0)
      await vi.advanceTimersByTimeAsync(1_400)

      const settled = await bridge.readActivitySnapshot()
      expect(settled.value.entries.find((entry: Record<string, any>) => entry.key === task.key)).toMatchObject({
        status: 'notLoaded',
        statusAuthority: 'desktop-live',
        lastTurnStatus: 'interrupted'
      })
      expect(settled.value.entries.find((entry: Record<string, any>) => entry.key === task.key)).not.toHaveProperty('desktopActiveSince')
      const statusReadsAfterSettle = child.writes.filter((frame) => frame.method === 'thread/turns/list' && frame.params?.threadId === FIXED_THREAD_IDS[3]).length
      expect(statusReadsAfterSettle).toBeGreaterThanOrEqual(5)

      child.stdout.emit('data', `${JSON.stringify({
        method: 'turn/started',
        params: {
          threadId: FIXED_THREAD_IDS[3],
          turn: { status: 'inProgress', startedAt: 1_900_000_100 }
        }
      })}\n`)
      await Promise.resolve()

      const resumed = await bridge.readActivitySnapshot()
      expect(resumed.value.entries.find((entry: Record<string, any>) => entry.key === task.key)).toMatchObject({
        status: 'active',
        statusAuthority: 'app-server-live',
        lastTurnStatus: 'inProgress',
        lastTurnStartedAt: 1_900_000_100_000
      })
      expect(resumed.value.entries.find((entry: Record<string, any>) => entry.key === task.key)).not.toHaveProperty('desktopActiveSince')
      await vi.advanceTimersByTimeAsync(0)
      expect(child.writes.filter((frame) => frame.method === 'thread/turns/list' && frame.params?.threadId === FIXED_THREAD_IDS[3])).toHaveLength(statusReadsAfterSettle)
      bridge.close()
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps a replayed active snapshot current when a targeted read finds same-revision inProgress after completion', async () => {
    vi.useFakeTimers()
    try {
      const child = new FakeCodexProcess()
      const desktopSocket = new FakeCodexDesktopSocket()
      desktopSocket.activeSnapshotThreadIds.add(FIXED_THREAD_IDS[3])
      const { bridge } = loadCodexBridge(child, () => nativeRegistryText(), desktopSocket, true)
      const baseline = await readInventoryWithFakeTimers({ bridge })
      await Promise.resolve()
      await Promise.resolve()
      const task = baseline.value.threads[3]

      child.inProgressTurnIds.add(FIXED_THREAD_IDS[3])
      // The first query ran inline. The next bounded read is scheduled at 300 ms.
      const reads = () => child.writes.filter(frame => frame.method === 'thread/turns/list' && frame.params?.threadId === FIXED_THREAD_IDS[3]).length
      const initialReads = reads()
      await vi.advanceTimersByTimeAsync(299)
      expect(reads()).toBe(initialReads)
      await vi.advanceTimersByTimeAsync(1)
      expect(reads()).toBe(initialReads + 1)

      expect((await bridge.readActivitySnapshot()).value.entries.find((entry: Record<string, any>) => entry.key === task.key)).toMatchObject({
        status: 'active',
        statusAuthority: 'app-server-live',
        lastTurnStatus: 'inProgress',
        lastTurnStartedAt: 1_900_000_000_000
      })
      bridge.close()
    } finally {
      vi.useRealTimers()
    }
  })

  it('reads the current identity-scoped native unread state without mixing remote buckets', async () => {
    const child = new FakeCodexProcess()
    const identityKey = crypto.createHash('sha256').update(JSON.stringify(['chatgpt', 'synthetic-account', 'synthetic-user'])).digest('hex')
    const registry = JSON.parse(nativeRegistryText())
    registry['electron-thread-read-state-v1'] = {
      version: 1,
      unreadByIdentity: { [identityKey]: { 'synthetic-local-host': [FIXED_THREAD_IDS[2]], 'synthetic-remote-host': [FIXED_THREAD_IDS[3]] } },
      legacyMigration: { identityKey, adoptedHostIds: { local: 'synthetic-local-host' } }
    }
    const { bridge } = loadCodexBridge(child, () => JSON.stringify(registry))
    try {
      const snapshot = await bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })
      expect(snapshot.value.threads[2]).toMatchObject({ hasUnreadTurn: true, unreadAuthority: 'desktop-persisted' })
      expect(snapshot.value.threads[3]).toMatchObject({ hasUnreadTurn: false, unreadAuthority: 'desktop-persisted' })
    } finally { bridge.close() }
  })

  it('projects a completed Desktop-only Side unread v3 result onto its root', async () => {
    const parentThreadId = FIXED_THREAD_IDS[2]
    const sideThreadId = 'a2345678-1234-4234-8234-123456789abc'
    const child = new FakeCodexProcess()
    child.turnOverrides.set(parentThreadId, { id: 'synthetic-parent-newer', status: 'completed', startedAt: 1_950_000_000, completedAt: 2_000_000_071 })
    child.turnOverrides.set(sideThreadId, { id: 'synthetic-side-completed', status: 'completed', startedAt: 1_900_000_000, completedAt: 2_000_000_072 })
    const socket = new FakeCodexDesktopSocket()
    const context = loadCodexBridge(child, () => nativeRegistryTextWithUnread([]), socket)
    try {
      const baseline = await context.bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })
      const parent = baseline.value.threads[2]
      const kernel = seedSingleCodexKernelTask(context, baseline, parent)
      socket.push({ type: 'broadcast', method: 'thread-stream-state-changed', sourceClientId: 'codex-desktop-owner', version: 11,
        params: { hostId: 'local', conversationId: sideThreadId, change: { type: 'snapshot', revision: 100, conversationState: {
          sideConversation: true, forkedFromId: parentThreadId, threadRuntimeStatus: { type: 'idle', activeFlags: [] },
          requests: [], hasUnreadTurn: false, turns: [], turnHistory: { kind: 'canonical', history: {
            islands: [{ entries: [{ value: 'current' }] }], entitiesByKey: { current: {
              turnId: 'synthetic-side-completed', status: 'completed', turnStartedAtMs: 1_900_000_000_000, items: []
            } }
          } }
        } } } })
      await vi.waitFor(() => expect(kernel.getLatest().tasks.find((row: Record<string, any>) => row.key === parent.key)?.topology.memberCount).toBe(2))
      const send = (hasUnreadTurn: boolean, version = 3, hostId = 'local', turnId = 'synthetic-side-completed') => socket.push({ type: 'broadcast',
        method: 'thread-read-state-changed', sourceClientId: 'codex-desktop-owner', version,
        params: { hostId, conversationId: sideThreadId, hasUnreadTurn, turnId,
          context: { identity: { kind: 'chatgpt', accountId: 'synthetic-account', userId: 'synthetic-user' }, executionHostKey: 'synthetic-local-host' } }
      })
      for (const threadId of [parentThreadId, sideThreadId]) child.stdout.emit('data', `${JSON.stringify({ method: 'turn/completed', params: {
        threadId, turn: { id: 'synthetic-side-completed', status: 'completed', startedAt: threadId === parentThreadId ? 1_950_000_000 : 1_900_000_000, completedAt: 2_000_000_072 }
      } })}\n`)
      send(true)
      await vi.waitFor(() => expect(kernel.getLatest().tasks.find((row: Record<string, any>) => row.key === parent.key))
        .toMatchObject({ phase: 'completed', unreadKnown: true, unread: true }))
      expect(child.writes.some(frame => frame.method === 'thread/turns/list' && frame.params?.threadId === sideThreadId)).toBe(true)
      expect(context.native.privateBranchEvidence(parentThreadId)?.branches.find((branch: Record<string, any>) => branch.branchKind === 'main')?.turnStartedAt).toBe(1_950_000_000_000)
      send(false, 3, 'remote')
      await new Promise(resolve => setTimeout(resolve, 0))
      expect(kernel.getLatest().tasks.find((row: Record<string, any>) => row.key === parent.key)?.unread).toBe(true)
      send(false, 3, 'local', 'synthetic-side-older')
      await new Promise(resolve => setTimeout(resolve, 0))
      expect(kernel.getLatest().tasks.find((row: Record<string, any>) => row.key === parent.key)?.unread).toBe(true)
      send(false)
      await vi.waitFor(() => expect(kernel.getLatest().tasks.find((row: Record<string, any>) => row.key === parent.key)?.unread).toBe(false))
      expect(kernel.getLatest().tasks.some((row: Record<string, any>) => row.key.startsWith('codex-child:'))).toBe(false)
    } finally { context.bridge.close() }
  })

  it('keeps a live desktop unread event authoritative without a stream shadow and drops it when its owner stops following', async () => {
    const child = new FakeCodexProcess()
    const desktopSocket = new FakeCodexDesktopSocket()
    desktopSocket.streamOwnerConnected = false
    const { bridge } = loadCodexBridge(child, () => nativeRegistryText(), desktopSocket)
    const baseline = await bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })
    await new Promise((resolve) => setTimeout(resolve, 0))
    const deltas: Array<Record<string, any>> = []
    const stop = bridge.onActivityChanged((delta) => deltas.push(delta))

    desktopSocket.push({
      type: 'broadcast',
      method: 'thread-read-state-changed',
      sourceClientId: 'codex-desktop-owner',
      version: 2,
      params: { hostId: 'local', conversationId: FIXED_THREAD_IDS[3], hasUnreadTurn: true }
    })
    await new Promise((resolve) => setTimeout(resolve, 0))

    const readStateEntry = deltas.at(-1)?.entries.find((entry: Record<string, any>) => entry.key === baseline.value.threads[3].key)
    expect(readStateEntry).toEqual({
      key: baseline.value.threads[3].key,
      readStateOnly: true,
      hasUnreadTurn: true,
      unreadAuthority: 'desktop-live'
    })
    expect(readStateEntry).not.toHaveProperty('status')

    const refreshed = await bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })
    const liveActivity = await bridge.readActivitySnapshot()
    expect(refreshed).toMatchObject({ ok: true, value: { completeness: 'verified' } })
    expect(liveActivity.value.entries.find((entry: Record<string, any>) => entry.key === refreshed.value.threads[3].key)).toMatchObject({
      statusAuthority: 'connector',
      hasUnreadTurn: true,
      unreadAuthority: 'desktop-live'
    })

    desktopSocket.push({
      type: 'broadcast',
      method: 'thread-stream-following-changed',
      sourceClientId: 'codex-desktop-owner',
      version: 1,
      params: { hostId: 'local', conversationId: FIXED_THREAD_IDS[3], following: false }
    })
    await new Promise((resolve) => setTimeout(resolve, 0))

    const fallbackActivity = await bridge.readActivitySnapshot()
    expect(fallbackActivity.value.entries.find((entry: Record<string, any>) => entry.key === baseline.value.threads[3].key)).toMatchObject({
      hasUnreadTurn: false,
      unreadAuthority: 'unavailable'
    })
    stop()
    bridge.close()
  })

  it('turns 1,000 identical Desktop read-state broadcasts into zero Host/IPC semantic publications', async () => {
    const child = new FakeCodexProcess()
    const desktopSocket = new FakeCodexDesktopSocket()
    const context = loadCodexBridge(child, () => nativeRegistryText(), desktopSocket)
    await context.bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })
    await new Promise((resolve) => setTimeout(resolve, 0))
    const before = await context.bridge.readActivitySnapshot()
    const target = before.value.entries.find((entry: Record<string, any>) => entry.hasUnreadTurn === false)
    expect(target).toBeTruthy()
    const deltas: Array<Record<string, any>> = []
    const stop = context.bridge.onActivityChanged((delta) => deltas.push(delta))
    const packageRevision = context.platform.companionKernel.getLatest().packageRevision

    for (let index = 0; index < 1_000; index += 1) {
      desktopSocket.push({
        type: 'broadcast',
        method: 'thread-read-state-changed',
        sourceClientId: 'codex-desktop-owner',
        version: 2,
        params: { hostId: 'local', conversationId: FIXED_THREAD_IDS[2], hasUnreadTurn: false }
      })
    }
    await new Promise((resolve) => setTimeout(resolve, 0))

    const after = await context.bridge.readActivitySnapshot()
    expect(after.value.generation).toBe(before.value.generation)
    expect(deltas).toEqual([])
    expect(context.platform.companionKernel.getLatest().packageRevision).toBe(packageRevision)
    stop()
    context.triggerPluginOut(true)
  })

  it('keeps an unread-only stream patch from re-emitting an active shadow', async () => {
    const child = new FakeCodexProcess()
    const desktopSocket = new FakeCodexDesktopSocket()
    const { bridge } = loadCodexBridge(child, () => nativeRegistryText(), desktopSocket)
    const baseline = await bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })
    await new Promise((resolve) => setTimeout(resolve, 0))
    const deltas: Array<Record<string, any>> = []
    const stop = bridge.onActivityChanged((delta) => deltas.push(delta))

    desktopSocket.push({
      type: 'broadcast',
      method: 'thread-stream-state-changed',
      sourceClientId: 'codex-desktop-owner',
      version: 11,
      params: {
        hostId: 'local',
        conversationId: FIXED_THREAD_IDS[0],
        change: {
          type: 'patches',
          baseRevision: 1,
          revision: 2,
          patches: [{ op: 'replace', path: ['hasUnreadTurn'], value: true }]
        }
      }
    })
    await new Promise((resolve) => setTimeout(resolve, 0))

    const readStateEntry = deltas.at(-1)?.entries.find((entry: Record<string, any>) => entry.key === baseline.value.threads[0].key)
    expect(readStateEntry).toEqual({
      key: baseline.value.threads[0].key,
      readStateOnly: true,
      hasUnreadTurn: true,
      unreadAuthority: 'desktop-live'
    })
    expect(readStateEntry).not.toHaveProperty('status')
    stop()
    bridge.close()
  })

  it('preserves a real activity-event time when an equivalent snapshot replaces its live shadow', async () => {
    const child = new FakeCodexProcess()
    const desktopSocket = new FakeCodexDesktopSocket()
    const { bridge } = loadCodexBridge(child, () => nativeRegistryText(), desktopSocket)
    await bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })
    await new Promise((resolve) => setTimeout(resolve, 0))

    desktopSocket.push({
      type: 'broadcast',
      method: 'thread-stream-state-changed',
      sourceClientId: 'codex-desktop-owner',
      version: 11,
      params: {
        hostId: 'local',
        conversationId: FIXED_THREAD_IDS[0],
        change: {
          type: 'patches',
          baseRevision: 1,
          revision: 2,
          patches: [{ op: 'replace', path: ['threadRuntimeStatus', 'activeFlags'], value: ['waitingOnApproval'] }]
        }
      }
    })
    await new Promise((resolve) => setTimeout(resolve, 0))

    const activity1 = await bridge.readActivitySnapshot()
    const entry1 = activity1.value.entries.find((entry: Record<string, any>) => entry.key && entry.desktopActiveSince)
    expect(entry1).toBeTruthy()
    const originalActiveSince = entry1!.desktopActiveSince

    await new Promise((resolve) => setTimeout(resolve, 50))

    desktopSocket.push({
      type: 'broadcast',
      method: 'thread-stream-state-changed',
      sourceClientId: 'codex-desktop-owner',
      version: 11,
      params: {
        hostId: 'local',
        conversationId: FIXED_THREAD_IDS[0],
        change: {
          type: 'snapshot',
          revision: 99,
          conversationState: {
            threadRuntimeStatus: { type: 'active', activeFlags: ['waitingOnApproval'] },
            requests: [],
            hasUnreadTurn: false
          }
        }
      }
    })
    await new Promise((resolve) => setTimeout(resolve, 0))

    const activity2 = await bridge.readActivitySnapshot()
    const entry2 = activity2.value.entries.find((entry: Record<string, any>) => entry.key === entry1!.key)
    expect(entry2!.desktopActiveSince).toBe(originalActiveSince)
    bridge.close()
  })

  it('uses only allowlisted App Server methods and projects privacy-safe snapshots', async () => {
    const preload = readFileSync(resolve(process.cwd(), 'preload/index.js'), 'utf8')
    const child = new FakeCodexProcess()
    const spawn = vi.fn(() => child)
    const execFile = vi.fn((command: string, _args: string[], _options: Record<string, unknown>, callback: ExecFileCallback) => {
      if (command === '/usr/sbin/scutil') {
        queueMicrotask(() => callback(null, '<dictionary> {\n  ProxyAutoConfigEnable : 1\n  ProxyAutoConfigURLString : http://127.0.0.1:33331/commands/pac\n}\n', ''))
        return
      }
      if (command === '/usr/bin/curl') {
        queueMicrotask(() => callback(null, 'function FindProxyForURL(url, host) {\n  return "PROXY 127.0.0.1:7897; SOCKS5 127.0.0.1:7897; DIRECT;";\n}\n', ''))
        return
      }
      if (command === '/usr/bin/pgrep') {
        queueMicrotask(() => callback(Object.assign(new Error('process not found'), { code: 1 }), '', ''))
        return
      }
      queueMicrotask(() => callback(new Error('unexpected executable'), '', ''))
    })
    const openExternal = vi.fn(async () => undefined)
    const sandbox = {
      utools: { dbStorage: storageForIsolatedPreload() },
      window: {} as Record<string, unknown>,
      globalThis: {} as Record<string, unknown>,
      process: { platform: 'darwin', env: { PATH: '/usr/bin:/bin' }, cwd: () => '/host/eypc' },
      setTimeout,
      clearTimeout,
      setImmediate,
      queueMicrotask,
      require(name: string) {
        if (name === './runtime-identity.cjs') return TEST_RUNTIME_IDENTITY
        if (name === './companion/task-kernel.cjs') return nodeRequire(resolve(process.cwd(), 'preload/companion/task-kernel.cjs'))
        if (name === './companion/persisted-side-state.cjs') return nodeRequire(resolve(process.cwd(), 'preload/companion/persisted-side-state.cjs'))
        if (name === 'node:buffer') return { Buffer }
        if (name === 'node:child_process') return { execFile, spawn }
        if (name === 'node:crypto') return crypto
        if (name === 'node:net') return { connect: vi.fn() }
        if (name === 'node:fs') return {
          existsSync: (candidate: string) => candidate === '/tmp/.nvm/versions/node/v24.14.0/bin/codex' || candidate === '/tmp/.nvm/versions/node/v24.14.0/bin/node',
          readdirSync: (candidate: string) => candidate === '/tmp/.nvm/versions/node' ? [{ name: 'v24.14.0', isDirectory: () => true }] : [],
          readFileSync: (candidate: string) => candidate === '/tmp/.codex/.codex-global-state.json' ? nativeRegistryText() : (() => { throw new Error('not found') })(),
          realpathSync: (candidate: string) => candidate.endsWith('/bin/codex') ? '/tmp/.nvm/versions/node/v24.14.0/lib/node_modules/@openai/codex/bin/codex.js' : candidate,
          statSync: (candidate: string) => ({ isFile: () => candidate === '/tmp/.nvm/versions/node/v24.14.0/bin/codex' || candidate === '/tmp/.nvm/versions/node/v24.14.0/bin/node', size: candidate === '/tmp/.codex/.codex-global-state.json' ? Buffer.byteLength(nativeRegistryText()) : 1 }),
          promises: {}
        }
        if (name === 'node:path') return pathModule
        if (name === 'node:os') return { homedir: () => '/tmp' }
        if (name === 'electron') return { ipcRenderer: { on() {} }, shell: { openExternal } }
        // The entry loads its own module groups by relative path; this shim stands
        // in for the module system, so it resolves those from `preload/` the way
        // the real one does. Naming each module here would mean every future
        // extraction breaks the run before anyone notices.
        if (name.startsWith('.')) return nodeRequire(resolve(process.cwd(), 'preload', name))
        throw new Error(`unexpected require: ${name}`)
      }
    }
    sandbox.globalThis = sandbox
    vm.runInNewContext(`${preload}\nwindow.__codexTestState = { codexThreadActions };`, sandbox, { filename: 'preload.js' })
    const platform = (sandbox.window as { eypcPlatform: Record<string, any> }).eypcPlatform
    handshakeTestRuntime(platform)
    const bridge = platform.codex as {
      readSnapshot(options: Record<string, unknown>): Promise<Record<string, any>>
      openThread(alias: string): Promise<Record<string, unknown>>
      archiveThread(alias: string, request: Record<string, unknown>): Promise<Record<string, unknown>>
      close(): void
    }
    const result = await bridge.readSnapshot({ includeQuota: true, includeConfig: true, includeThreads: true })

    expect(result.ok).toBe(true)
    expect(result.value.quota).toMatchObject({ plan: 'pro', short: { remainingPercent: 80 }, weekly: { remainingPercent: 35 } })
    expect(result.value.config).toEqual({ model: 'gpt-5.6', reasoningEffort: 'high', serviceTier: 'priority' })
    expect(result.value.threads).toHaveLength(5)
    expect(result.value.threads[0]).toMatchObject({ name: '完善 Codex 悬浮球', status: 'active', activeFlags: ['waitingOnUserInput', 'waitingOnApproval'], statusAuthority: 'connector', unreadAuthority: 'unavailable', createdAt: 1_800_000_000_000 })
    expect(result.value.threads[3]).toMatchObject({
      status: 'notLoaded',
      lastTurnStatus: 'completed',
      lastTurnStartedAt: 1_900_000_000_000,
      lastTurnCompletedAt: 2_000_000_071_000
    })
    expect(result.value.taskAuthority).toBe('mixed')
    expect(result.value.threads.map((thread: Record<string, unknown>) => ({ status: thread.status, activeFlags: thread.activeFlags }))).toEqual([
      { status: 'active', activeFlags: ['waitingOnUserInput', 'waitingOnApproval'] },
      { status: 'active', activeFlags: [] },
      { status: 'idle', activeFlags: [] },
      { status: 'notLoaded', activeFlags: [] },
      { status: 'systemError', activeFlags: [] }
    ])
    expect(result.value.threads[0].key).toMatch(/^[a-f0-9]{32}$/)
    expect(result.value.threads[0].actionAlias).toMatch(/^ct_[A-Za-z0-9_-]+$/)

    const serialized = JSON.stringify(result.value)
    expect(serialized).not.toContain('12345678-1234-4234-8234-123456789abc')
    expect(serialized).not.toContain('private prompt')
    expect(serialized).not.toContain('/private/workspace')
    expect(serialized).not.toContain('private response')
    expect(serialized).not.toContain('private turn body')
    expect(serialized).not.toContain('private-account')
    expect(serialized).not.toContain('private-config')
    expect(serialized).not.toContain('127.0.0.1:7897')
    expect(serialized).not.toContain('nextCursor')

    expect(spawn).toHaveBeenCalledWith(
      '/tmp/.nvm/versions/node/v24.14.0/bin/node',
      ['/tmp/.nvm/versions/node/v24.14.0/lib/node_modules/@openai/codex/bin/codex.js', 'app-server', '--listen', 'stdio://'],
      expect.objectContaining({
        stdio: ['pipe', 'pipe', 'pipe'],
        cwd: '/tmp',
        env: expect.objectContaining({
          PATH: '/tmp/.nvm/versions/node/v24.14.0/bin:/usr/bin:/bin',
          HTTP_PROXY: 'http://127.0.0.1:7897',
          HTTPS_PROXY: 'http://127.0.0.1:7897',
          http_proxy: 'http://127.0.0.1:7897',
          https_proxy: 'http://127.0.0.1:7897'
        })
      })
    )
    // 'ps' is the CodexHost lane's rendezvous probe (codexhost-discovery); in
    // this sandbox no Host Runtime exists, so the lane stops after one probe.
    const commands = execFile.mock.calls.map(call => call[0])
    expect(commands.filter(command => command !== '/usr/bin/pgrep')).toEqual(['/usr/sbin/scutil', '/usr/bin/curl', 'ps'])
    const desktop = execFile.mock.calls.filter(call => call[0] === '/usr/bin/pgrep')
    // Normal reads never probe either desktop executable when IPC is paused.
    expect(desktop).toEqual([])
    expect(child.writes.map((frame) => frame.method)).toEqual(expect.arrayContaining([
      'initialize',
      'initialized',
      'account/rateLimits/read',
      'account/read',
      'config/read',
      'thread/list',
      'thread/turns/list'
    ]))
    const turnsCalls = child.writes.filter((frame) => frame.method === 'thread/turns/list')
    expect(turnsCalls).toHaveLength(5)
    expect(turnsCalls.every((frame) => frame.params?.limit === 1 && frame.params?.sortDirection === 'desc' && frame.params?.itemsView === 'notLoaded')).toBe(true)
    const notLoadedCall = turnsCalls.find((frame) => frame.params?.threadId === '42345678-1234-4234-8234-123456789abc')
    expect(notLoadedCall?.params).toMatchObject({
      limit: 1,
      sortDirection: 'desc',
      itemsView: 'notLoaded'
    })

    await new Promise((resolve) => setTimeout(resolve, 0))
    const enriched = await bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })
    expect(enriched.value.threads[0]).toMatchObject({ lastTurnStartedAt: 1_900_000_000_000, projectKey: 'chats' })
    expect(JSON.stringify(enriched.value)).not.toContain('cursor')
    expect(child.writes.filter((frame) => frame.method === 'thread/turns/list' && frame.params?.limit === 50)).toHaveLength(0)

    const alias = result.value.threads[0].actionAlias as string
    await expect(bridge.openThread(alias)).resolves.toMatchObject({ outcome: 'dispatched' })
    expect(openExternal).toHaveBeenCalledWith('codex://threads/12345678-1234-4234-8234-123456789abc')

    const unknownAlias = result.value.threads[4].actionAlias as string
    child.archiveThreadId = '52345678-1234-4234-8234-123456789abc'
    child.archiveThreadStatus = 'systemError'
    child.archiveThreadRecency = 2_000_000_060
    await expect(bridge.archiveThread(unknownAlias, {
      expectedUpdatedAt: result.value.threads[4].updatedAt,
      expectedRevisionAt: result.value.threads[4].updatedAt,
      expectedLastTurnStartedAt: result.value.threads[4].lastTurnStartedAt,
      expectedSourceFingerprint: result.value.sourceFingerprint,
      evidence: 'unknown'
    })).resolves.toMatchObject({ outcome: 'failed', errorCode: 'invalid-request' })
    await expect(bridge.archiveThread(unknownAlias, {
      expectedUpdatedAt: result.value.threads[4].updatedAt,
      expectedRevisionAt: result.value.threads[4].lastTurnStartedAt,
      expectedLastTurnStartedAt: result.value.threads[4].lastTurnStartedAt,
      expectedSourceFingerprint: result.value.sourceFingerprint,
      evidence: 'stopped'
    })).resolves.toMatchObject({ outcome: 'failed', errorCode: 'state-changed' })

    const pendingAlias = result.value.threads[3].actionAlias as string
    const pendingCompletedAt = result.value.threads[3].lastTurnCompletedAt as number
    const pendingUpdatedAt = result.value.threads[3].updatedAt as number
    const pendingRequest = {
      expectedUpdatedAt: pendingUpdatedAt,
      expectedRevisionAt: pendingCompletedAt,
      expectedCompletionAt: pendingCompletedAt,
      expectedLastTurnStartedAt: result.value.threads[3].lastTurnStartedAt,
      expectedSourceFingerprint: result.value.sourceFingerprint,
      evidence: 'completed'
    }
    child.archiveThreadStatus = null
    await expect(bridge.archiveThread(pendingAlias, pendingRequest)).resolves.toMatchObject({ outcome: 'failed', errorCode: 'state-changed' })
    child.archiveThreadStatus = 'notLoaded'
    child.archiveThreadId = '72345678-1234-4234-8234-123456789abc'
    await expect(bridge.archiveThread(pendingAlias, pendingRequest)).resolves.toMatchObject({ outcome: 'failed', errorCode: 'state-changed' })
    child.archiveThreadId = '42345678-1234-4234-8234-123456789abc'
    child.archiveThreadRecency = 0
    await expect(bridge.archiveThread(pendingAlias, pendingRequest)).resolves.toMatchObject({ outcome: 'failed', errorCode: 'state-changed' })
    child.archiveThreadRecency = 2_000_000_070
    child.archiveThreadStatus = 'active'
    await expect(bridge.archiveThread(pendingAlias, pendingRequest)).resolves.toMatchObject({ outcome: 'failed', errorCode: 'active-task' })
    child.archiveThreadStatus = 'notLoaded'
    expect(child.writes.filter((frame) => frame.method === 'thread/archive')).toHaveLength(0)

    const archiveResult = await bridge.archiveThread(pendingAlias, pendingRequest)
    expect(archiveResult).toMatchObject({ outcome: 'archived', desktopSync: 'not-running', nativeAck: 'not-required' })
    expect(JSON.stringify(archiveResult)).not.toContain('private archive')
    const archiveRereads = child.writes.filter((frame) => frame.method === 'thread/read')
    expect(archiveRereads).toHaveLength(6)
    expect(archiveRereads.filter((frame) => frame.params?.threadId === '42345678-1234-4234-8234-123456789abc')).toHaveLength(5)
    expect(archiveRereads.every((frame) => frame.params?.includeTurns === false)).toBe(true)
    expect(child.writes.filter((frame) => frame.method === 'thread/archive')).toEqual([
      expect.objectContaining({ params: { threadId: '42345678-1234-4234-8234-123456789abc' } })
    ])

    child.bulkInventoryCount = 100
    const statusCallCount = () => child.writes.filter((frame) => frame.method === 'thread/turns/list' && frame.params?.limit === 1).length
    const callsBeforeBulk = statusCallCount()
    await expect(bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })).resolves.toMatchObject({ ok: true })
    expect(statusCallCount()).toBe(callsBeforeBulk + 100)
    const advanced = await bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })
    expect(advanced).toMatchObject({ ok: true })
    expect(advanced.value.threads[99]).toMatchObject({ status: 'notLoaded', lastTurnStatus: 'completed' })
    const allTurnsCalls = child.writes.filter((frame) => frame.method === 'thread/turns/list')
    expect(statusCallCount()).toBe(callsBeforeBulk + 200)
    expect(allTurnsCalls.every((frame) => frame.params?.itemsView === 'notLoaded' && frame.params?.limit === 1)).toBe(true)

    child.bulkInventoryCount = 0

    child.unsupportedTurnsList = true
    child.threadRecencyOffset = 1
    const callsBeforeUnsupported = statusCallCount()
    await expect(bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })).resolves.toMatchObject({ ok: false, error: { code: 'protocol-error' } })
    const callsAfterUnsupported = statusCallCount()
    expect(callsAfterUnsupported - callsBeforeUnsupported).toBeGreaterThanOrEqual(1)
    expect(callsAfterUnsupported - callsBeforeUnsupported).toBeLessThanOrEqual(10)

    child.threadRecencyOffset = 2
    await expect(bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })).resolves.toMatchObject({ ok: false, error: { code: 'protocol-error' } })
    expect(statusCallCount()).toBeGreaterThan(callsAfterUnsupported)

    expect(bridge).not.toHaveProperty('recoverPendingThreads')
    expect(child.writes.filter((frame) => frame.method === 'thread/list' && frame.params?.archived === true).length).toBeGreaterThanOrEqual(1)

    bridge.close()
    expect(child.endCalls).toBe(1)
    expect(child.exitCode).toBe(0)
    expect(preload).not.toContain('wham/usage')
    expect(preload).not.toContain('.codex/auth.json')
    // archiveCodexThread/archiveCodexProject's thread/read calls moved into
    // preload/codex/archive-bridge.cjs under RAW-169; scanning the whole
    // module group keeps these assertions accurate as further blocks move out.
    const reachableForRpcAssertions = preload + '\n' + readdirSync(resolve(process.cwd(), 'preload/codex'))
      .filter((name) => name.endsWith('.cjs'))
      .map((name) => readFileSync(resolve(process.cwd(), 'preload/codex', name), 'utf8'))
      .join('\n')
    expect(reachableForRpcAssertions.match(/requestCodexRpc\('thread\/read'/g)?.length || 0).toBeGreaterThanOrEqual(3)
    expect(reachableForRpcAssertions).toContain("requestCodexRpc('thread/read', { threadId: entry.threadId, includeTurns: false })")
    expect(reachableForRpcAssertions).toContain('closeable: false')
  })

  it('parses only the native project registry projection, falls back to .bak, and applies assignment precedence', () => {
    const id = (index: number) => `${index.toString(16).padStart(8, '0')}-1234-4234-8234-123456789abc`
    const registryObject = {
      'local-projects': {
        root: { id: 'root', name: 'Root', rootPaths: ['/tmp/work'] },
        deep: { id: 'deep', name: 'Deep', rootPaths: ['/tmp/work/deep'] }
      },
      'project-order': ['deep', 'root'],
      'pinned-project-ids': ['deep'],
      'pinned-thread-ids': [id(1)],
      'thread-project-assignments': {
        [id(1)]: { projectId: 'root' },
        [id(4)]: { projectId: 'removed-project' }
      },
      'projectless-thread-ids': [id(2), id(4)],
      'private-unrelated-state': { token: 'must-not-affect-fingerprint' }
    }
    const primary = JSON.stringify(registryObject)
    const child = new FakeCodexProcess()
    const { native } = loadCodexBridge(child)
    const registry = native.parseCodexNativeRegistryText(primary)
    const withoutPrivateState = native.parseCodexNativeRegistryText(JSON.stringify({ ...registryObject, 'private-unrelated-state': { token: 'changed' } }))

    expect(registry.fingerprint).toMatch(/^[a-f0-9]{64}$/)
    expect(withoutPrivateState.fingerprint).toBe(registry.fingerprint)
    expect(registry.projects.map((project: Record<string, unknown>) => [project.name, project.nativeOrder, project.nativePinnedOrder])).toEqual([
      ['Root', 1, undefined],
      ['Deep', 0, 0]
    ])
    expect(native.codexThreadNativeProject({ id: id(1), cwd: '/tmp/work/deep/task' }, registry)?.project.name).toBe('Root')
    expect(native.codexThreadNativeProject({ id: id(2), cwd: '/tmp/work/deep/task' }, registry)?.project.kind).toBe('chats')
    expect(native.codexThreadNativeProject({ id: id(3), cwd: '/tmp/work/deep/task' }, registry)?.project.name).toBe('Deep')
    expect(native.codexThreadNativeProject({ id: id(4), cwd: '/tmp/work/deep/task' }, registry)).toBeNull()
    expect(native.codexThreadNativeProject({ id: id(5), cwd: '/tmp/removed/task' }, registry)).toBeNull()

    const fallbackHarness = loadCodexBridge(new FakeCodexProcess(), (candidate) => {
      if (candidate.endsWith('.bak')) return primary
      return '{ invalid primary'
    })
    expect(fallbackHarness.native.readCodexNativeRegistry().fingerprint).toBe(registry.fingerprint)
    expect(fallbackHarness.registryReads).toEqual([
      '/tmp/.codex/.codex-global-state.json',
      '/tmp/.codex/.codex-global-state.json.bak'
    ])
  })

  it('exposes a fail-closed native project removal transaction without an App Server removal RPC', () => {
    const preload = readFileSync(resolve(process.cwd(), 'preload/index.js'), 'utf8')
    const removal = preload.slice(preload.indexOf('async function removeCodexProject'), preload.indexOf('async function openCodexThread'))
    const nativeRegistry = readFileSync(resolve(process.cwd(), 'preload/codex/native-registry.cjs'), 'utf8')
    const transaction = nativeRegistry.slice(nativeRegistry.indexOf('async function removeLegacyProject'))

    expect(preload).toContain('removeProject: (...args) => runtimeIdentityCompatible ? removeCodexProject(...args)')
    // The running-process check ('Codex'/'ChatGPT' executable probing) moved
    // into preload/codex/desktop-process-probe.cjs under RAW-169's route-1
    // extraction; the entry now only holds a delegate stub.
    const desktopProcessProbe = readFileSync(resolve(process.cwd(), 'preload/codex/desktop-process-probe.cjs'), 'utf8')
    expect(desktopProcessProbe).toContain("for (const executable of ['Codex', 'ChatGPT'])")
    expect(desktopProcessProbe).toContain('(?:ChatGPT|Codex)\\.exe')
    expect(removal).toContain("return failed('codex-running'")
    expect(removal).toContain("return failed('stale-source'")
    expect(removal).toContain("return failed('unsupported-schema'")
    expect(removal).toContain("return failed('write-failed'")
    expect(removal).toContain('codexNativeRegistry.removeLegacyProject(primaryState, project')
    expect(transaction).toContain("status: 'verified'")
    expect(transaction).toContain("delete localProjects[project.id]")
    expect(transaction).toContain("source['project-order'] = source['project-order'].filter")
    expect(transaction).toContain("source['pinned-project-ids'] = source['pinned-project-ids'].filter")
    expect(transaction).toContain("source['selected-project'] = null")
    expect(transaction).toContain('codexWriteSyncedTemp(paths.primary')
    expect(transaction).toContain('codexWriteSyncedTemp(paths.backup')
    expect(transaction).toContain('codexRestoreAtomicFile(paths.primary')
    expect(transaction).toContain('codexRestoreAtomicFile(paths.backup')
    expect(removal + transaction).not.toContain("requestCodexRpc('project/")
    expect(removal + transaction).not.toContain("delete source['thread-project-assignments']")
  })

  it('reads all inventory pages, tolerates missing Turn start times and fails closed on cursor loops', async () => {
    const child = new FakeCodexProcess()
    child.bulkInventoryCount = 240
    child.inventoryPageSize = 100
    const { bridge } = loadCodexBridge(child)
    const listCalls = (index = false) => child.writes.filter(frame => frame.method === 'thread/list'
      && frame.params?.archived === false && Boolean(frame.params.useStateDbOnly) === index)

    const complete = await bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })
    expect(complete).toMatchObject({ ok: true, value: { version: 2, completeness: 'verified', rawSourceCount: 240, eligibleSourceCount: 240, nonConversationCount: 0 } })
    expect(complete.value.threads).toHaveLength(240)
    expect(listCalls(true).map(frame => frame.params?.cursor || '')).toEqual(['', 'offset:100', 'offset:200'])
    expect(listCalls()).toHaveLength(3)
    expect(listCalls().map((frame) => frame.params?.cursor || '')).toEqual(['', 'offset:100', 'offset:200'])
    for (const index of [40, 100, 200]) {
      expect(complete.value.threads[index]).toMatchObject({
        name: `批量任务 ${index + 1}`,
        actionAlias: expect.stringMatching(/^ct_/),
        projectKey: 'chats',
        lastTurnStatus: 'completed'
      })
    }

    bridge.close()
    const second = loadCodexBridge(child).bridge
    child.writes.length = 0
    child.bulkInventoryCount = 25
    child.inventoryPageSize = 7

    child.emptyTurnIds.add('00000019-1234-4234-8234-123456789abc')
    const withoutEmptyConversation = await second.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })
    expect(withoutEmptyConversation).toMatchObject({ ok: true, value: { rawSourceCount: 25, eligibleSourceCount: 25, nonConversationCount: 1 } })
    expect(withoutEmptyConversation.value.threads).toHaveLength(24)
    expect(listCalls(true).map(frame => frame.params?.cursor || '')).toEqual(['', 'offset:7', 'offset:14', 'offset:21'])
    expect(listCalls()).toHaveLength(4)
    expect(listCalls().map((frame) => frame.params?.cursor || '')).toEqual(['', 'offset:7', 'offset:14', 'offset:21'])

    child.emptyTurnIds.clear()
    child.missingTurnStartedAtIds.add('00000018-1234-4234-8234-123456789abc')
    const missingStart = await second.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })
    expect(missingStart.ok).toBe(true)
    expect(missingStart.value.threads).toHaveLength(25)
    const affected = missingStart.value.threads.find((row: any) => row.name === '批量任务 24')
    expect(affected).toMatchObject({ lastTurnStatus: 'completed', lastTurnCompletedAt: 2_000_000_071_000 })
    expect(affected.lastTurnStartedAt).toBeUndefined()

    child.missingTurnStartedAtIds.clear()
    second.close()
    const loop = loadCodexBridge(child).bridge
    child.cursorLoop = true
    await expect(loop.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })).resolves.toMatchObject({ ok: false, error: { code: 'protocol-error' } })
    loop.close()
  })

  it('retains a completed Turn with a null start and isolates an invalid Turn row', async () => {
    const child = new FakeCodexProcess()
    child.turnOverrides.set(FIXED_THREAD_IDS[1], { id: 'nullable-start', status: 'completed', startedAt: null, completedAt: 2_000_000_071 })
    const { bridge } = loadCodexBridge(child)
    const snapshot = await bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })
    expect(snapshot.ok).toBe(true)
    expect(snapshot.value.threads).toHaveLength(5)
    const row = snapshot.value.threads.find((entry: any) => entry.name === '运行中')
    expect(row).toMatchObject({ lastTurnStatus: 'completed', lastTurnCompletedAt: 2_000_000_071_000 })
    expect(row.lastTurnStartedAt).toBeUndefined()
    child.turnOverrides.set(FIXED_THREAD_IDS[1], { id: 'invalid', status: 'unknown' as any, startedAt: null })
    const isolated = await bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })
    expect(isolated.ok).toBe(true)
    expect(isolated.value.threads).toHaveLength(5)
    expect(isolated.value.inventoryDegraded).toBe(true)
    const unknown = isolated.value.threads.find((entry: any) => entry.key === row.key)
    expect(unknown).toBeDefined()
    expect(unknown.lastTurnStatus).toBeUndefined()
    expect(unknown.lastTurnCompletedAt).toBeUndefined()
    expect(isolated.value.threads.filter((entry: any) => entry.lastTurnStatus === 'completed')).toHaveLength(4)
    expect(isolated.value.nonConversationCount).toBe(0)
    bridge.close()
  })

  it('merges completion-only timestamps without regressing a newer or directly live Turn', () => {
    const { codexMergedInventoryTurnFields: merge } = nodeRequire('../../preload/codex/inventory-turn-fields.cjs')
      .createCodexInventoryTurnFields({ timestampMs: (value: unknown) => typeof value === 'number' ? value : 0 })
    const completed = { lastTurnStatus: 'completed', lastTurnCompletedAt: 400 }
    expect(merge(completed, null)).toEqual({ ...completed, lastTurnEvidence: 'inventory' })
    expect(merge(completed, { lastTurnStatus: 'completed', lastTurnStartedAt: 500, lastTurnCompletedAt: 600 }))
      .toMatchObject({ lastTurnStartedAt: 500, lastTurnCompletedAt: 600 })
    expect(merge(completed, {
      status: 'active', statusAuthority: 'desktop-live', lastTurnStatus: 'inProgress',
      lastTurnStartedAt: 300, lastTurnEvidence: 'turn-started'
    })).toMatchObject({ lastTurnStatus: 'inProgress', lastTurnStartedAt: 300 })
  })

  it('keeps a native connector-active row when official turns/list is empty', async () => {
    const child = new FakeCodexProcess()
    child.emptyTurnIds.add(FIXED_THREAD_IDS[1])
    const { bridge } = loadCodexBridge(child)
    const snapshot = await bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })
    expect(snapshot).toMatchObject({
      ok: true,
      value: { completeness: 'verified', nonConversationCount: 0 }
    })
    expect(snapshot.value.threads).toHaveLength(5)
    expect((snapshot.value.threads as Array<Record<string, any>>).find((row) => row.name === '运行中')).toMatchObject({
      name: '运行中',
      lastTurnStatus: 'inProgress'
    })
    bridge.close()
  })

  it('keeps a completed main Turn while the native group is active until the connector exits', async () => {
    const child = new FakeCodexProcess()
    const parentId = FIXED_THREAD_IDS[3]
    child.statusOverrides.set(parentId, 'active')
    child.turnOverrides.set(parentId, { id: 'main-terminal', status: 'completed', startedAt: 2_000_000_010 })
    const context = loadCodexBridge(child, () => nativeRegistryText())
    try {
      const snapshot = await context.bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })
      const parent = snapshot.value.threads.find((row: Record<string, any>) => row.name === '跨端未知')
      const kernel = seedSingleCodexKernelTask(context, snapshot, parent)
      const root = () => kernel.getPackage().tasks.find((row: Record<string, any>) => row.key === parent.key)
      context.native.applyCodexActivityToCompanionKernel((await context.bridge.readActivitySnapshot()).value)
      expect(root()).toMatchObject({ phase: 'running',
        codexStatus: { groupActivity: true, main: { turn: 'turn-completed' } } })
      child.statusOverrides.set(parentId, 'idle')
      child.stdout.emit('data', `${JSON.stringify({
        method: 'thread/status/changed', params: { threadId: parentId, status: { type: 'idle' } }
      })}\n`)
      expect(root()).toMatchObject({ phase: 'completed',
        codexStatus: { groupActivity: false, main: { turn: 'turn-completed' } } })
    } finally { context.bridge.close() }
  })

  it('reconciles a completed root with a verified empty Side and admits its first real Turn', async () => {
    const child = new FakeCodexProcess()
    const parentId = FIXED_THREAD_IDS[3]
    const [sideId, machineId] = FIXED_THREAD_IDS.slice(0, 2)
    child.statusOverrides.set(parentId, 'idle')
    child.statusOverrides.set(machineId, 'idle')
    child.statusOverrides.set(sideId, 'notLoaded')
    child.forkedFromIds.set(sideId, parentId)
    child.sessionIds.set(parentId, parentId)
    child.sessionIds.set(sideId, parentId)
    child.threadSources.set(sideId, 'user')
    child.parentThreadIds.set(machineId, parentId)
    child.threadSources.set(machineId, { subAgent: { thread_spawn: { parent_thread_id: parentId, depth: 1 } } })
    child.emptyTurnIds.add(sideId)
    let failSideRead = true
    let partialSideRead = false
    const write = child.stdin.write
    child.stdin.write = (line) => {
      const frame = JSON.parse(line)
      if ((!failSideRead && !partialSideRead) || frame.method !== 'thread/turns/list' || frame.params?.threadId !== sideId) return write(line)
      const reply = failSideRead ? { error: { code: -32000 } } : { result: { data: [], nextCursor: 'remaining' } }
      queueMicrotask(() => child.stdout.emit('data', `${JSON.stringify({ id: frame.id, ...reply })}\n`))
      return true
    }
    const context = loadCodexBridge(child, () => nativeRegistryTextWithUnread([parentId, machineId]))
    const inventory = () => context.bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })
    try {
      const snapshot = await inventory()
      expect(snapshot.ok).toBe(true)
      const parent = snapshot.value.threads.find((row: Record<string, any>) => row.name === '跨端未知')
      const kernel = seedSingleCodexKernelTask(context, snapshot, parent)
      const root = () => kernel.getPackage().tasks.find((row: Record<string, any>) => row.key === parent.key)
      const publish = async () => context.native.applyCodexActivityToCompanionKernel((await context.bridge.readActivitySnapshot()).value)
      await publish()
      expect(root()).toMatchObject({ phase: 'unknown', topology: { memberCount: 3 } })
      failSideRead = false
      partialSideRead = true
      expect((await inventory()).ok).toBe(true)
      await publish()
      expect(root()).toMatchObject({ phase: 'unknown', topology: { memberCount: 3 } })
      partialSideRead = false
      expect((await inventory()).ok).toBe(true)
      await publish()
      expect(root()).toMatchObject({ phase: 'completed', completedUnread: true, topology: { memberCount: 3 },
        codexStatus: { main: { turn: 'turn-completed' }, sides: expect.arrayContaining([
          expect.objectContaining({ turn: 'not-started', verifying: false }),
          expect.objectContaining({ turn: 'turn-completed' })
        ]) } })
      expect(root().capabilities.continueTask).not.toBe(true)
      expect(kernel.getPackage().views.attentionKeys.completedUnread).toContain(parent.key)
      child.stdout.emit('data', `${JSON.stringify({ method: 'turn/started', params: {
        threadId: sideId, turn: { id: 'first-side-turn', status: 'inProgress', startedAt: 2_000_000_200 }
      } })}\n`)
      expect(root()).toMatchObject({ phase: 'running', completedUnread: false,
        codexStatus: { sides: expect.arrayContaining([expect.objectContaining({ turn: 'turn-running' })]) } })
    } finally { context.bridge.close() }
  })

  it.each([
    ['completed', 'turn-completed', 'completed'],
    ['failed', 'turn-failed', 'stopped']
  ] as const)('preserves approval on Side A when Side B runs then settles as %s without a Desktop owner', async (terminal, sideTurn, rootPhase) => {
    const child = new FakeCodexProcess()
    const parentId = FIXED_THREAD_IDS[3]
    const [sideA, sideB] = FIXED_THREAD_IDS.slice(0, 2)
    for (const id of [parentId, sideA, sideB]) {
      child.statusOverrides.set(id, 'idle')
      child.turnOverrides.set(id, { id: `initial-${id}`, status: 'completed', startedAt: 2_000_000_010 })
    }
    child.parentThreadIds.set(sideA, parentId)
    child.parentThreadIds.set(sideB, parentId)
    const context = loadCodexBridge(child, () => nativeRegistryText())
    try {
      const snapshot = await context.bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })
      const parent = snapshot.value.threads.find((row: Record<string, any>) => row.name === '跨端未知')
      const kernel = seedSingleCodexKernelTask(context, snapshot, parent)
      const root = () => kernel.getPackage().tasks.find((row: Record<string, any>) => row.key === parent.key)
      const notify = (method: string, params: Record<string, unknown>) => {
        child.stdout.emit('data', `${JSON.stringify({ method, params })}\n`)
      }
      context.native.applyCodexActivityToCompanionKernel((await context.bridge.readActivitySnapshot()).value)
      notify('thread/status/changed', { threadId: sideA, status: { type: 'active', activeFlags: ['waitingOnApproval'] } })
      expect(root()).toMatchObject({ phase: 'waiting-approval',
        codexStatus: { main: { turn: 'turn-completed' }, sides: [expect.objectContaining({ pending: ['approval'] }), expect.any(Object)] } })
      const startedAt = 2_000_000_200
      notify('turn/started', { threadId: sideB, turn: { id: 'first-running', status: 'inProgress', startedAt } })
      notify('turn/started', { threadId: sideB, turn: { id: 'next-running', status: 'inProgress', startedAt } })
      notify('turn/completed', { threadId: sideB, turn: { id: 'first-running', status: 'completed', startedAt } })
      expect(root()).toMatchObject({ phase: 'waiting-approval', codexStatus: {
        main: { turn: 'turn-completed' }, sides: [expect.objectContaining({ pending: ['approval'] }), expect.objectContaining({ turn: 'turn-running' })]
      } })
      const finalTurn = { id: 'next-running', status: terminal, startedAt, completedAt: startedAt + 10 }
      child.turnOverrides.set(sideB, finalTurn)
      const write = child.stdin.write
      let confirmed = false
      const pairs: RpcFrame[] = []
      child.stdin.write = (line: string) => {
        const frame = JSON.parse(line)
        if (frame.method !== 'thread/turns/list' || frame.params?.threadId !== sideB || frame.params?.limit !== 2) return write(line)
        child.writes.push(frame)
        pairs.push(frame)
        const previous = { id: 'first-running', status: 'completed', startedAt }
        const data = [finalTurn, confirmed ? previous : { ...previous, id: 'unrelated' }]
        queueMicrotask(() => child.stdout.emit('data', JSON.stringify({ id: frame.id, result: { data } }) + '\n'))
        return true
      }
      notify('turn/completed', { threadId: sideB, turn: finalTurn })
      await new Promise<void>((resolve) => setImmediate(resolve))
      expect(pairs[0]?.params).toMatchObject({ sortDirection: 'desc', itemsView: 'notLoaded' })
      expect(root()).toMatchObject({ phase: 'waiting-approval', codexStatus: {
        sides: [expect.objectContaining({ pending: ['approval'] }), expect.objectContaining({ turn: 'turn-running' })]
      } })
      expect(context.native.privateBranchEvidence(parentId)?.branches[2]).toMatchObject({ lastTurnStatus: 'inProgress' })
      confirmed = true
      await vi.waitFor(() => expect(root().codexStatus.sides[1].turn).toBe(sideTurn))
      expect(pairs.length).toBeGreaterThanOrEqual(2)
      expect(root()).toMatchObject({ phase: 'waiting-approval', codexStatus: {
        main: { turn: 'turn-completed' }, sides: [expect.objectContaining({ pending: ['approval'] }), expect.objectContaining({ turn: sideTurn })]
      } })
      expect(root().capabilities.continueTask).not.toBe(true)
      notify('thread/status/changed', { threadId: sideA, status: { type: 'idle' } })
      expect(root()).toMatchObject({ phase: rootPhase, codexStatus: { main: { turn: 'turn-completed' } } })
      expect(root().capabilities.continueTask).not.toBe(true)
    } finally { context.bridge.close() }
  })

  it('replaces the old Desktop-only Side relationship when complete inventory confirms a different parent', async () => {
    const child = new FakeCodexProcess()
    const desktopSocket = new FakeCodexDesktopSocket()
    const sideId = FIXED_THREAD_IDS[0]
    const firstParent = FIXED_THREAD_IDS[3]
    const nextParent = FIXED_THREAD_IDS[4]
    child.omittedIds.add(sideId)
    for (const id of [firstParent, nextParent, sideId]) {
      child.statusOverrides.set(id, 'idle')
      child.turnOverrides.set(id, { id: `completed-${id}`, status: 'completed', startedAt: 2_000_000_010 })
    }
    const sideInventory: Array<{ id: string; parent: string; archived: 0 | 1 }> = []
    const context = loadCodexBridge(child, () => nativeRegistryText(), desktopSocket, false, true, null, false, undefined, null, { sideInventory })
    const readThreads = () => context.bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })
    try {
      await readThreads()
      await new Promise<void>((resolve) => setImmediate(resolve))
      desktopSocket.push({
        type: 'broadcast', method: 'thread-stream-state-changed', sourceClientId: 'codex-desktop-owner', version: 11,
        params: { hostId: 'local', conversationId: sideId, change: {
          type: 'snapshot', revision: 1, conversationState: {
            sideConversation: true, forkedFromId: firstParent,
            threadRuntimeStatus: { type: 'active', activeFlags: ['waitingOnApproval'] }, requests: []
          }
        } }
      })
      await new Promise<void>((resolve) => setImmediate(resolve))
      expect(context.native.privateBranchEvidence(firstParent)?.branches).toHaveLength(2)

      child.omittedIds.delete(sideId)
      child.parentThreadIds.set(sideId, nextParent)
      sideInventory.push({ id: sideId, parent: nextParent, archived: 0 })
      child.threadSources.set(sideId, 'user')
      // A joined list can still omit this member. Its exact read must agree with the index.
      expect(await readThreads()).toMatchObject({ ok: true, value: { completeness: 'partial' } })
      expect(context.native.privateBranchEvidence(firstParent)?.branches).toHaveLength(2)
      expect(context.native.privateBranchEvidence(nextParent)?.branches).toHaveLength(1)
      child.archiveThreadId = sideId
      child.archiveThreadStatus = 'idle'
      expect(await readThreads()).toMatchObject({ ok: true, value: { completeness: 'verified', rawSourceCount: 5 } })
      expect(context.native.privateBranchEvidence(firstParent)?.branches).toHaveLength(1)
      const nextBranches = context.native.privateBranchEvidence(nextParent)?.branches
      expect(nextBranches).toHaveLength(2)
      expect(nextBranches[1]).toMatchObject({ branchKind: 'side', lastTurnStatus: 'completed', activeFlags: [] })
    } finally { context.bridge.close() }
  })

  it('ignores a retired App Server stdout frame after reconnection', async () => {
    const retired = new FakeCodexProcess()
    const current = new FakeCodexProcess()
    const parentId = FIXED_THREAD_IDS[3]
    const sideId = FIXED_THREAD_IDS[0]
    for (const server of [retired, current]) {
      server.parentThreadIds.set(sideId, parentId)
      for (const id of [parentId, sideId]) {
        server.statusOverrides.set(id, 'idle')
        server.turnOverrides.set(id, { id: `completed-${id}`, status: 'completed', startedAt: 2_000_000_010 })
      }
    }
    const context = loadCodexBridge(retired)
    const readThreads = () => context.bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })
    try {
      expect(await readThreads()).toMatchObject({ ok: true })
      retired.emit('exit', 1)
      context.spawn.mockReturnValueOnce(current)
      expect(await readThreads()).toMatchObject({ ok: true })
      const side = () => context.native.privateBranchEvidence(parentId)?.branches.find((branch: Record<string, any>) => branch.branchKind === 'side')
      const started = `${JSON.stringify({ method: 'turn/started', params: {
        threadId: sideId, turn: { id: 'new-turn', status: 'inProgress', startedAt: 2_000_000_020 }
      } })}\n`
      retired.stdout.emit('data', started)
      expect(side()).toMatchObject({ lastTurnStatus: 'completed' })
      current.stdout.emit('data', started)
      expect(side()).toMatchObject({ lastTurnStatus: 'inProgress' })
    } finally { context.bridge.close() }
  })

  it('retries one native project fingerprint change and rejects a second unstable scan', async () => {
    const base = JSON.parse(nativeRegistryText()) as Record<string, any>
    const renamed = JSON.stringify({
      ...base,
      'local-projects': {
        ...base['local-projects'],
        'local-test': { ...base['local-projects']['local-test'], name: 'Renamed Project' }
      }
    })
    const initial = nativeRegistryText()
    const activeScanStarts = (server: FakeCodexProcess) => server.writes.filter((frame) =>
      frame.method === 'thread/list' && frame.params?.archived === false && !frame.params?.cursor
      && !frame.params?.sectionId && frame.params?.useStateDbOnly !== true)
    const child = new FakeCodexProcess()
    const stable = loadCodexBridge(child, () => activeScanStarts(child).length ? renamed : initial)
    const result = await stable.bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })

    expect(result).toMatchObject({
      ok: true,
      value: { sourceFingerprint: stable.native.parseCodexNativeRegistryText(renamed).fingerprint }
    })
    expect(result.value.projects[0].name).toBe('Renamed Project')
    expect(activeScanStarts(child)).toHaveLength(2)
    stable.bridge.close()

    const unstableChild = new FakeCodexProcess()
    const unstable = loadCodexBridge(unstableChild, () => activeScanStarts(unstableChild).length % 2 ? renamed : initial)
    await expect(unstable.bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })).resolves.toMatchObject({ ok: false, error: { code: 'protocol-error' } })
    expect(activeScanStarts(unstableChild)).toHaveLength(2)
    unstable.bridge.close()
  })

  it('archives an exactly revalidated stopped task and rejects the same request after it resumes', async () => {
    const stoppedChild = new FakeCodexProcess()
    stoppedChild.interruptedTurnIds.add(FIXED_THREAD_IDS[3])
    const stopped = loadCodexBridge(stoppedChild, undefined, null, false, true, null, false, undefined, null, {
      desktopRunning: () => false
    })
    const stoppedSnapshot = await stopped.bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })
    const stoppedTask = stoppedSnapshot.value.threads.find((thread: Record<string, any>) => thread.name === '跨端未知')
    const request = {
      expectedUpdatedAt: stoppedTask.updatedAt,
      expectedRevisionAt: stoppedTask.lastTurnStartedAt,
      expectedLastTurnStartedAt: stoppedTask.lastTurnStartedAt,
      expectedSourceFingerprint: stoppedSnapshot.value.sourceFingerprint,
      evidence: 'stopped'
    }

    await expect(stopped.bridge.archiveThread(stoppedTask.actionAlias, request)).resolves.toMatchObject({
      outcome: 'archived',
      desktopSync: 'not-running'
    })
    const exactReadIndex = stoppedChild.writes.findIndex((frame) => frame.method === 'thread/read' && frame.params?.threadId === FIXED_THREAD_IDS[3])
    const latestTurnIndex = stoppedChild.writes.findIndex((frame) => frame.method === 'thread/turns/list' && frame.params?.threadId === FIXED_THREAD_IDS[3] && frame.params?.limit === 1)
    const archiveIndex = stoppedChild.writes.findIndex((frame) => frame.method === 'thread/archive' && frame.params?.threadId === FIXED_THREAD_IDS[3])
    expect(exactReadIndex).toBeGreaterThanOrEqual(0)
    expect(latestTurnIndex).toBeGreaterThanOrEqual(0)
    expect(archiveIndex).toBeGreaterThan(exactReadIndex)
    expect(archiveIndex).toBeGreaterThan(latestTurnIndex)
    stopped.bridge.close()

    const resumedChild = new FakeCodexProcess()
    resumedChild.interruptedTurnIds.add(FIXED_THREAD_IDS[3])
    const resumed = loadCodexBridge(resumedChild)
    const resumedSnapshot = await resumed.bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })
    const resumedTask = resumedSnapshot.value.threads.find((thread: Record<string, any>) => thread.name === '跨端未知')
    resumedChild.interruptedTurnIds.delete(FIXED_THREAD_IDS[3])
    resumedChild.inProgressTurnIds.add(FIXED_THREAD_IDS[3])

    await expect(resumed.bridge.archiveThread(resumedTask.actionAlias, {
      expectedUpdatedAt: resumedTask.updatedAt,
      expectedRevisionAt: resumedTask.lastTurnStartedAt,
      expectedLastTurnStartedAt: resumedTask.lastTurnStartedAt,
      expectedSourceFingerprint: resumedSnapshot.value.sourceFingerprint,
      evidence: 'stopped'
    })).resolves.toMatchObject({ outcome: 'failed', errorCode: 'state-changed' })
    expect(resumedChild.writes.some((frame) => frame.method === 'thread/archive')).toBe(false)
    resumed.bridge.close()
  })

  it('archives only completed project history, skips every non-completed task, and reports verification failures', async () => {
    const child = new FakeCodexProcess()
    child.bulkInventoryCount = 25
    child.projectBatchMode = true
    child.failedTurnIds.add('00000002-1234-4234-8234-123456789abc')
    child.archiveNoopIds.add('00000004-1234-4234-8234-123456789abc')
    const { bridge } = loadCodexBridge(child, undefined, null, false, true, null, false, undefined, null, { desktopRunning: () => false })
    const snapshot = await bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })
    const chats = snapshot.value.projects.find((project: Record<string, unknown>) => project.key === 'chats')

    const before = child.archivedListReadCount
    const result = await bridge.archiveProject(chats.actionAlias, { expectedSourceFingerprint: snapshot.value.sourceFingerprint })

    expect(result).toMatchObject({ outcome: 'partial' })
    expect(result.archivedKeys).toHaveLength(22)
    expect(result.skippedActiveKeys).toHaveLength(2)
    expect(result.failed).toEqual([expect.objectContaining({ errorCode: 'archive-verify-1-failed' })])
    expect(result.desktopSyncedKeys).toHaveLength(22)
    expect(result.desktopSyncFailedKeys).toHaveLength(1)
    expect(child.writes.filter((frame) => frame.method === 'thread/archive')).toHaveLength(23)
    expect(child.archivedListReadCount - before).toBe(45)
    expect(JSON.stringify(result)).not.toContain('00000004-1234-4234-8234-123456789abc')
    bridge.close()
  })

  it('detaches a failed initialize session and retries with a fresh App Server process', async () => {
    const preload = readFileSync(resolve(process.cwd(), 'preload/index.js'), 'utf8')
    const children = [new FakeCodexProcess(true, false), new FakeCodexProcess()]
    const spawn = vi.fn((_command: string, _args: string[], _options: Record<string, unknown>) => children.shift() as FakeCodexProcess)
    const execFile = vi.fn(noSystemProxyExecFile)
    const explicitProxy = 'http://127.0.0.1:8118'
    const sandbox = {
      window: {} as Record<string, unknown>,
      globalThis: {} as Record<string, unknown>,
      process: { platform: 'darwin', arch: 'arm64', env: { HTTP_PROXY: explicitProxy, HTTPS_PROXY: explicitProxy, CODEX_CLI_PATH: '/tmp/codex' }, cwd: () => '/host/eypc' },
      setTimeout,
      clearTimeout,
      setImmediate,
      queueMicrotask,
      require(name: string) {
        if (name === 'node:buffer') return { Buffer }
        if (name === 'node:child_process') return { execFile, spawn }
        if (name === 'node:crypto') return crypto
        if (name === 'node:net') return { connect: vi.fn() }
        if (name === 'node:fs') return {
          existsSync: (candidate: string) => candidate === '/tmp/codex',
          readdirSync: () => [],
          readFileSync: (candidate: string) => candidate === '/tmp/.codex/.codex-global-state.json' ? nativeRegistryText() : (() => { throw new Error('not found') })(),
          realpathSync: (candidate: string) => candidate,
          statSync: (candidate: string) => ({ isFile: () => candidate === '/tmp/codex', size: candidate === '/tmp/.codex/.codex-global-state.json' ? Buffer.byteLength(nativeRegistryText()) : 1 }),
          promises: {}
        }
        if (name === 'node:path') return pathModule
        if (name === 'node:os') return { homedir: () => '/tmp' }
        if (name === 'electron') return { ipcRenderer: { on() {} } }
        // The entry loads its own module groups by relative path; this shim stands
        // in for the module system, so it resolves those from `preload/` the way
        // the real one does. Naming each module here would mean every future
        // extraction breaks the run before anyone notices.
        if (name.startsWith('.')) return nodeRequire(resolve(process.cwd(), 'preload', name))
        throw new Error(`unexpected require: ${name}`)
      }
    }
    sandbox.globalThis = sandbox
    vm.runInNewContext(preload, sandbox, { filename: 'preload.js' })
    const bridge = (sandbox.window as { eypcPlatform: { codex: { readSnapshot(options: Record<string, unknown>): Promise<Record<string, any>>; close(): void } } }).eypcPlatform.codex

    await expect(bridge.readSnapshot({ includeQuota: true, includeConfig: false, includeThreads: false })).resolves.toMatchObject({ ok: false, error: { code: 'protocol-error' } })
    await expect(bridge.readSnapshot({ includeQuota: true, includeConfig: false, includeThreads: false })).resolves.toMatchObject({ ok: true })
    expect(spawn).toHaveBeenCalledTimes(2)
    expect(execFile).not.toHaveBeenCalled()
    expect(spawn.mock.calls[0][2]).toEqual(expect.objectContaining({
      env: expect.objectContaining({ HTTP_PROXY: explicitProxy, HTTPS_PROXY: explicitProxy })
    }))
    bridge.close()
  })

  it('clears raw thread session state and cancels background pagination after an unexpected exit', async () => {
    const preload = readFileSync(resolve(process.cwd(), 'preload/index.js'), 'utf8')
    const first = new FakeCodexProcess(false, false)
    first.holdFirstPromptPages = true
    const second = new FakeCodexProcess()
    const children = [first, second]
    const spawn = vi.fn(() => children.shift() as FakeCodexProcess)
    const execFile = vi.fn(noSystemProxyExecFile)
    const sandbox = {
      utools: { dbStorage: storageForIsolatedPreload() },
      window: {} as Record<string, unknown>,
      globalThis: {} as Record<string, unknown>,
      process: { platform: 'darwin', arch: 'arm64', env: { CODEX_CLI_PATH: '/tmp/codex' }, cwd: () => '/host/eypc' },
      setTimeout,
      clearTimeout,
      setImmediate,
      queueMicrotask,
      require(name: string) {
        if (name === './runtime-identity.cjs') return TEST_RUNTIME_IDENTITY
        if (name === './companion/task-kernel.cjs') return nodeRequire(resolve(process.cwd(), 'preload/companion/task-kernel.cjs'))
        if (name === './companion/persisted-side-state.cjs') return nodeRequire(resolve(process.cwd(), 'preload/companion/persisted-side-state.cjs'))
        if (name === 'node:buffer') return { Buffer }
        if (name === 'node:child_process') return { execFile, spawn }
        if (name === 'node:crypto') return crypto
        if (name === 'node:net') return { connect: vi.fn() }
        if (name === 'node:fs') return {
          existsSync: (candidate: string) => candidate === '/tmp/codex',
          readdirSync: () => [],
          readFileSync: (candidate: string) => candidate === '/tmp/.codex/.codex-global-state.json' ? nativeRegistryText() : (() => { throw new Error('not found') })(),
          realpathSync: (candidate: string) => candidate,
          statSync: (candidate: string) => ({ isFile: () => candidate === '/tmp/codex', size: candidate === '/tmp/.codex/.codex-global-state.json' ? Buffer.byteLength(nativeRegistryText()) : 1 }),
          promises: {}
        }
        if (name === 'node:path') return pathModule
        if (name === 'node:os') return { homedir: () => '/tmp' }
        if (name === 'electron') return { ipcRenderer: { on() {} } }
        // The entry loads its own module groups by relative path; this shim stands
        // in for the module system, so it resolves those from `preload/` the way
        // the real one does. Naming each module here would mean every future
        // extraction breaks the run before anyone notices.
        if (name.startsWith('.')) return nodeRequire(resolve(process.cwd(), 'preload', name))
        throw new Error(`unexpected require: ${name}`)
      }
    }
    sandbox.globalThis = sandbox
    vm.runInNewContext(preload, sandbox, { filename: 'preload.js' })
    const platform = (sandbox.window as { eypcPlatform: Record<string, any> }).eypcPlatform
    handshakeTestRuntime(platform)
    const bridge = platform.codex as { readSnapshot(options: Record<string, unknown>): Promise<Record<string, any>>; openThread(alias: string): Promise<Record<string, unknown>>; close(): void }

    const initial = await bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(first.writes.filter((frame) => frame.method === 'thread/turns/list' && frame.params?.limit === 1)).toHaveLength(5)
    expect(first.writes.some((frame) => frame.method === 'thread/turns/list' && frame.params?.limit === 50)).toBe(false)
    const staleAlias = initial.value.threads[0].actionAlias as string

    first.exitCode = 1
    first.emit('exit', 1)
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(spawn).toHaveBeenCalledTimes(1)
    await expect(bridge.openThread(staleAlias)).resolves.toMatchObject({ outcome: 'failed', errorCode: 'expired-alias' })
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(spawn).toHaveBeenCalledTimes(1)

    await expect(bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })).resolves.toMatchObject({ ok: true })
    expect(spawn).toHaveBeenCalledTimes(2)
    bridge.close()
  })

  it('maps a missing GUI Node runtime to a bounded startup diagnostic', async () => {
    const preload = readFileSync(resolve(process.cwd(), 'preload/index.js'), 'utf8')
    const child = new FakeCodexProcess(false, false, true)
    const spawn = vi.fn(() => child)
    const execFile = vi.fn(noSystemProxyExecFile)
    const sandbox = {
      window: {} as Record<string, unknown>,
      globalThis: {} as Record<string, unknown>,
      process: { platform: 'darwin', env: { PATH: '/usr/bin:/bin' }, cwd: () => '/host/eypc' },
      setTimeout,
      clearTimeout,
      setImmediate,
      queueMicrotask,
      require(name: string) {
        if (name === 'node:buffer') return { Buffer }
        if (name === 'node:child_process') return { execFile, spawn }
        if (name === 'node:crypto') return crypto
        if (name === 'node:net') return { connect: vi.fn() }
        if (name === 'node:fs') return { existsSync: () => false, readdirSync: () => [], realpathSync: (candidate: string) => candidate, statSync: () => ({ isFile: () => false }), promises: {} }
        if (name === 'node:path') return pathModule
        if (name === 'node:os') return { homedir: () => '/tmp' }
        if (name === 'electron') return { ipcRenderer: { on() {} } }
        // The entry loads its own module groups by relative path; this shim stands
        // in for the module system, so it resolves those from `preload/` the way
        // the real one does. Naming each module here would mean every future
        // extraction breaks the run before anyone notices.
        if (name.startsWith('.')) return nodeRequire(resolve(process.cwd(), 'preload', name))
        throw new Error(`unexpected require: ${name}`)
      }
    }
    sandbox.globalThis = sandbox
    vm.runInNewContext(preload, sandbox, { filename: 'preload.js' })
    const bridge = (sandbox.window as { eypcPlatform: { codex: { readSnapshot(options: Record<string, unknown>): Promise<Record<string, any>> } } }).eypcPlatform.codex

    const result = await bridge.readSnapshot({ includeQuota: true, includeConfig: false, includeThreads: false })

    expect(result).toMatchObject({
      ok: false,
      error: { code: 'runtime-unavailable', message: 'Codex CLI 不可用，请检查可执行文件位置或运行日志' }
    })
    expect(JSON.stringify(result)).not.toContain('No such file or directory')
    expect(JSON.stringify(result)).not.toContain('/usr/bin')
  })

  it('does not spawn an App Server after close cancels pending PAC discovery', async () => {
    const preload = readFileSync(resolve(process.cwd(), 'preload/index.js'), 'utf8')
    let scutilCallback: ExecFileCallback | null = null
    const execFile = vi.fn((command: string, _args: string[], _options: Record<string, unknown>, callback: ExecFileCallback) => {
      if (command === '/usr/sbin/scutil') scutilCallback = callback
    })
    const spawn = vi.fn()
    const sandbox = {
      window: {} as Record<string, unknown>,
      globalThis: {} as Record<string, unknown>,
      process: { platform: 'darwin', arch: 'arm64', env: { CODEX_CLI_PATH: '/tmp/codex' }, cwd: () => '/host/eypc' },
      setTimeout,
      clearTimeout,
      setImmediate,
      queueMicrotask,
      require(name: string) {
        if (name === 'node:buffer') return { Buffer }
        if (name === 'node:child_process') return { execFile, spawn }
        if (name === 'node:crypto') return crypto
        if (name === 'node:net') return { connect: vi.fn() }
        if (name === 'node:fs') return { existsSync: (candidate: string) => candidate === '/tmp/codex', readdirSync: () => [], realpathSync: (candidate: string) => candidate, statSync: (candidate: string) => ({ isFile: () => candidate === '/tmp/codex' }), promises: {} }
        if (name === 'node:path') return pathModule
        if (name === 'node:os') return { homedir: () => '/tmp' }
        if (name === 'electron') return { ipcRenderer: { on() {} } }
        // The entry loads its own module groups by relative path; this shim stands
        // in for the module system, so it resolves those from `preload/` the way
        // the real one does. Naming each module here would mean every future
        // extraction breaks the run before anyone notices.
        if (name.startsWith('.')) return nodeRequire(resolve(process.cwd(), 'preload', name))
        throw new Error(`unexpected require: ${name}`)
      }
    }
    sandbox.globalThis = sandbox
    vm.runInNewContext(preload, sandbox, { filename: 'preload.js' })
    const bridge = (sandbox.window as { eypcPlatform: { codex: { readSnapshot(options: Record<string, unknown>): Promise<Record<string, any>>; close(): void } } }).eypcPlatform.codex

    const pending = bridge.readSnapshot({ includeQuota: true, includeConfig: false, includeThreads: false })
    bridge.close()
    const completeProbe = scutilCallback as ExecFileCallback | null
    if (!completeProbe) throw new Error('scutil probe did not start')
    completeProbe(null, '<dictionary> {\n  ProxyAutoConfigEnable : 0\n}\n', '')

    await expect(pending).resolves.toMatchObject({ ok: false, error: { code: 'process-exited' } })
    expect(spawn).not.toHaveBeenCalled()
  })

  it('accepts only a static loopback HTTP PAC shape without evaluating PAC code', () => {
    const preload = readFileSync(resolve(process.cwd(), 'preload/index.js'), 'utf8')
    const sandbox = {
      window: {} as Record<string, unknown>,
      globalThis: {} as Record<string, unknown>,
      process: { platform: 'darwin', env: {}, cwd: () => '/host/eypc' },
      setTimeout,
      clearTimeout,
      setImmediate,
      queueMicrotask,
      require(name: string) {
        if (name === 'node:buffer') return { Buffer }
        if (name === 'node:child_process') return { execFile: noSystemProxyExecFile, spawn() {} }
        if (name === 'node:crypto') return crypto
        if (name === 'node:net') return { connect: vi.fn() }
        if (name === 'node:fs') return { existsSync: () => false, readdirSync: () => [], statSync: () => ({ isFile: () => false }), promises: {} }
        if (name === 'node:path') return pathModule
        if (name === 'node:os') return { homedir: () => '/tmp' }
        if (name === 'electron') return { ipcRenderer: { on() {} } }
        // The entry loads its own module groups by relative path; this shim stands
        // in for the module system, so it resolves those from `preload/` the way
        // the real one does. Naming each module here would mean every future
        // extraction breaks the run before anyone notices.
        if (name.startsWith('.')) return nodeRequire(resolve(process.cwd(), 'preload', name))
        throw new Error(`unexpected require: ${name}`)
      }
    }
    sandbox.globalThis = sandbox
    // The PAC refusals moved into preload/codex/proxy-discovery.cjs under
    // RAW-169. Reaching them through the boundary keeps these assertions
    // pointed at the code that actually decides, not at a name in the entry.
    vm.runInNewContext(`${preload}\nglobalThis.__codexProxyTest = codexProxyDiscovery`, sandbox, { filename: 'preload.js' })
    const proxyTest = (sandbox as unknown as {
      __codexProxyTest: {
        codexLoopbackPacUrl(value: string): string
        codexStaticPacProxy(value: string): string
        codexHasExplicitProxyEnvironment(value: Record<string, string>): boolean
      }
    }).__codexProxyTest

    expect(proxyTest.codexLoopbackPacUrl('http://127.0.0.1:33331/commands/pac')).toBe('http://127.0.0.1:33331/commands/pac')
    expect(proxyTest.codexLoopbackPacUrl('https://proxy.example.test/config.pac')).toBe('')
    expect(proxyTest.codexStaticPacProxy('function FindProxyForURL(url, host) { return "PROXY 127.0.0.1:7897; DIRECT;"; }')).toBe('http://127.0.0.1:7897')
    expect(proxyTest.codexStaticPacProxy('function FindProxyForURL(url, host) { if (host) return "PROXY 127.0.0.1:7897"; return "DIRECT"; }')).toBe('')
    expect(proxyTest.codexStaticPacProxy('function FindProxyForURL(url, host) { return "SOCKS5 127.0.0.1:7897; DIRECT;"; }')).toBe('')
    expect(proxyTest.codexStaticPacProxy('function FindProxyForURL(url, host) { return "PROXY proxy.example.test:7897; DIRECT;"; }')).toBe('')
    expect(proxyTest.codexHasExplicitProxyEnvironment({ https_proxy: 'http://127.0.0.1:8118' })).toBe(true)
    expect(proxyTest.codexHasExplicitProxyEnvironment({ ALL_PROXY: 'socks5://127.0.0.1:8119' })).toBe(true)
    expect(proxyTest.codexHasExplicitProxyEnvironment({ HTTPS_PROXY: '' })).toBe(false)
  })

  it('detects a Windows npm shim and resolves it through a verified Node and Codex entry', async () => {
    const preload = readFileSync(resolve(process.cwd(), 'preload/index.js'), 'utf8')
    const child = new FakeCodexProcess()
    const spawn = vi.fn(() => child)
    const home = 'C:\\Users\\demo'
    const appData = `${home}\\AppData\\Roaming`
    const shim = `${appData}\\npm\\codex.cmd`
    const jsEntry = `${appData}\\npm\\node_modules\\@openai\\codex\\bin\\codex.js`
    const nodeRuntime = 'C:\\Program Files\\nodejs\\node.exe'
    const configFile = `${home}\\.codex\\config.toml`
    const existing = new Set([shim, jsEntry, nodeRuntime, configFile])
    const execFile = vi.fn((command: string, _args: string[], _options: Record<string, unknown>, callback: ExecFileCallback) => {
      expect(command).toBe('C:\\Windows\\System32\\tasklist.exe')
      queueMicrotask(() => callback(null, '"Codex.exe","4242","Console","1","32,000 K"\r\n', ''))
    })
    const sandbox = {
      window: {} as Record<string, unknown>,
      globalThis: {} as Record<string, unknown>,
      process: {
        platform: 'win32',
        arch: 'x64',
        env: { APPDATA: appData, LOCALAPPDATA: `${home}\\AppData\\Local`, SystemRoot: 'C:\\Windows', ProgramFiles: 'C:\\Program Files', Path: 'C:\\Program Files\\nodejs' },
        cwd: () => 'C:\\EyPc'
      },
      setTimeout,
      clearTimeout,
      setImmediate,
      queueMicrotask,
      require(name: string) {
        if (name === 'node:buffer') return { Buffer }
        if (name === 'node:child_process') return { execFile, spawn }
        if (name === 'node:crypto') return crypto
        if (name === 'node:net') return { connect: vi.fn() }
        if (name === 'node:fs') return {
          constants: { R_OK: 4 },
          existsSync: (candidate: string) => existing.has(candidate),
          accessSync: (candidate: string) => { if (!existing.has(candidate)) throw new Error('missing') },
          readdirSync: () => [],
          realpathSync: (candidate: string) => candidate,
          statSync: (candidate: string) => ({ isFile: () => candidate === shim || candidate === jsEntry || candidate === nodeRuntime }),
          promises: {}
        }
        if (name === 'node:path') return pathModule
        if (name === 'node:os') return { homedir: () => home }
        if (name === 'electron') return { ipcRenderer: { on() {} } }
        // The entry loads its own module groups by relative path; this shim stands
        // in for the module system, so it resolves those from `preload/` the way
        // the real one does. Naming each module here would mean every future
        // extraction breaks the run before anyone notices.
        if (name.startsWith('.')) return nodeRequire(resolve(process.cwd(), 'preload', name))
        throw new Error(`unexpected require: ${name}`)
      }
    }
    sandbox.globalThis = sandbox
    vm.runInNewContext(preload, sandbox, { filename: 'preload.js' })
    const bridge = (sandbox.window as { eypcPlatform: { codex: { inspectEnvironment(): Promise<Record<string, unknown>>; readSnapshot(options: Record<string, unknown>): Promise<Record<string, any>>; close(): void } } }).eypcPlatform.codex

    const environment = await bridge.inspectEnvironment()
    expect(environment).toMatchObject({
      platform: 'windows',
      runtimeState: 'detected',
      runtimeSource: 'npm-global',
      processState: 'running',
      configState: 'detected',
      connectionState: 'not-checked'
    })
    expect(JSON.stringify(environment)).not.toContain(home)
    expect(JSON.stringify(environment)).not.toContain('4242')

    await expect(bridge.readSnapshot({ includeQuota: false, includeConfig: true, includeThreads: false })).resolves.toMatchObject({ ok: true })
    expect(spawn).toHaveBeenCalledWith(
      nodeRuntime,
      [jsEntry, 'app-server', '--listen', 'stdio://'],
      expect.objectContaining({ windowsHide: true, cwd: home })
    )
    bridge.close()
  })

  it('detects the default Windows Volta executable without inherited PATH', async () => {
    const preload = readFileSync(resolve(process.cwd(), 'preload/index.js'), 'utf8')
    const home = 'C:\\Users\\demo'
    const localAppData = `${home}\\AppData\\Local`
    const voltaCodex = `${localAppData}\\Volta\\bin\\codex.exe`
    const execFile = vi.fn((_command: string, _args: string[], _options: Record<string, unknown>, callback: ExecFileCallback) => queueMicrotask(() => callback(null, '', '')))
    const sandbox = {
      window: {} as Record<string, unknown>,
      globalThis: {} as Record<string, unknown>,
      process: { platform: 'win32', arch: 'x64', env: { LOCALAPPDATA: localAppData, SystemRoot: 'C:\\Windows', Path: '' }, cwd: () => 'C:\\EyPc' },
      setTimeout,
      clearTimeout,
      setImmediate,
      queueMicrotask,
      require(name: string) {
        if (name === 'node:buffer') return { Buffer }
        if (name === 'node:child_process') return { execFile, spawn: vi.fn() }
        if (name === 'node:crypto') return crypto
        if (name === 'node:net') return { connect: vi.fn() }
        if (name === 'node:fs') return { existsSync: (candidate: string) => candidate === voltaCodex, readdirSync: () => [], realpathSync: (candidate: string) => candidate, statSync: (candidate: string) => ({ isFile: () => candidate === voltaCodex }), promises: {} }
        if (name === 'node:path') return pathModule
        if (name === 'node:os') return { homedir: () => home }
        if (name === 'electron') return { ipcRenderer: { on() {} } }
        // The entry loads its own module groups by relative path; this shim stands
        // in for the module system, so it resolves those from `preload/` the way
        // the real one does. Naming each module here would mean every future
        // extraction breaks the run before anyone notices.
        if (name.startsWith('.')) return nodeRequire(resolve(process.cwd(), 'preload', name))
        throw new Error(`unexpected require: ${name}`)
      }
    }
    sandbox.globalThis = sandbox
    vm.runInNewContext(preload, sandbox, { filename: 'preload.js' })
    const bridge = (sandbox.window as { eypcPlatform: { codex: { inspectEnvironment(): Promise<Record<string, unknown>> } } }).eypcPlatform.codex

    await expect(bridge.inspectEnvironment()).resolves.toMatchObject({
      platform: 'windows',
      runtimeState: 'detected',
      runtimeSource: 'volta',
      processState: 'not-running'
    })
  })

  it('reports an unresolved Windows command shim without spawning a general shell', async () => {
    const preload = readFileSync(resolve(process.cwd(), 'preload/index.js'), 'utf8')
    const spawn = vi.fn()
    const home = 'C:\\Users\\demo'
    const appData = `${home}\\AppData\\Roaming`
    const shim = `${appData}\\npm\\codex.cmd`
    const execFile = vi.fn((_command: string, _args: string[], _options: Record<string, unknown>, callback: ExecFileCallback) => queueMicrotask(() => callback(null, '', '')))
    const sandbox = {
      window: {} as Record<string, unknown>,
      globalThis: {} as Record<string, unknown>,
      process: { platform: 'win32', arch: 'x64', env: { APPDATA: appData, SystemRoot: 'C:\\Windows', Path: '' }, cwd: () => 'C:\\EyPc' },
      setTimeout,
      clearTimeout,
      setImmediate,
      queueMicrotask,
      require(name: string) {
        if (name === 'node:buffer') return { Buffer }
        if (name === 'node:child_process') return { execFile, spawn }
        if (name === 'node:crypto') return crypto
        if (name === 'node:net') return { connect: vi.fn() }
        if (name === 'node:fs') return { existsSync: (candidate: string) => candidate === shim, readdirSync: () => [], realpathSync: (candidate: string) => candidate, statSync: (candidate: string) => ({ isFile: () => candidate === shim }), promises: {} }
        if (name === 'node:path') return pathModule
        if (name === 'node:os') return { homedir: () => home }
        if (name === 'electron') return { ipcRenderer: { on() {} } }
        // The entry loads its own module groups by relative path; this shim stands
        // in for the module system, so it resolves those from `preload/` the way
        // the real one does. Naming each module here would mean every future
        // extraction breaks the run before anyone notices.
        if (name.startsWith('.')) return nodeRequire(resolve(process.cwd(), 'preload', name))
        throw new Error(`unexpected require: ${name}`)
      }
    }
    sandbox.globalThis = sandbox
    vm.runInNewContext(preload, sandbox, { filename: 'preload.js' })
    const bridge = (sandbox.window as { eypcPlatform: { codex: { inspectEnvironment(): Promise<Record<string, unknown>>; readSnapshot(options: Record<string, unknown>): Promise<Record<string, any>> } } }).eypcPlatform.codex

    await expect(bridge.inspectEnvironment()).resolves.toMatchObject({ platform: 'windows', runtimeState: 'unusable', runtimeSource: 'npm-global', processState: 'not-running', errorCode: 'runtime-unavailable' })
    await expect(bridge.readSnapshot({ includeQuota: false, includeConfig: true, includeThreads: false })).resolves.toMatchObject({ ok: false, error: { code: 'runtime-unavailable' } })
    expect(spawn).not.toHaveBeenCalled()
  })
})

async function readInventoryWithFakeTimers(context: Pick<ReturnType<typeof loadCodexBridge>, 'bridge'>) {
  const pending = context.bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })
  // Cold inventory may wait 1 s for the fallback list. The bulk pass
  // then yields one timer turn, even when there are no priority reads.
  let settled = false
  void pending.then(() => { settled = true }, () => { settled = true })
  for (const step of [0, 1, 999, 1, 99]) {
    if (settled) break
    await vi.advanceTimersByTimeAsync(step)
  }
  const result = await pending
  expect(result).toMatchObject({ ok: true })
  return result
}

describe('Desktop main end-event ordering', () => {
  const parentId = FIXED_THREAD_IDS[3]
  const turnId = 'owner-current-turn'
  const startedAt = 2_000_000_100_526

  async function setup(options: { rootOnly?: boolean; missingSideTurnId?: boolean; planArtifact?: boolean } = {}) {
    const child = new FakeCodexProcess()
    const socket = new FakeCodexDesktopSocket()
    if (options.planArtifact) child.rolloutTexts.set(parentId, [
      JSON.stringify({ type: 'event_msg', payload: { type: 'task_started', collaboration_mode_kind: 'plan' } }),
      JSON.stringify({ type: 'event_msg', payload: { type: 'item_completed', item: { type: 'Plan', text: 'private plan artifact' } } })
    ].join('\n'))
    socket.waitingInputSnapshotThreadIds.clear()
    socket.unreadSnapshotThreadIds.clear()
    // The independent App Server can call the still-running owner Turn
    // interrupted. Keep the same id and second-rounded start as the real API.
    child.turnOverrides.set(parentId, { id: turnId, status: 'interrupted', startedAt: Math.floor(startedAt / 1000) })
    for (const id of options.rootOnly ? [] : FIXED_THREAD_IDS.slice(1, 3)) {
      child.parentThreadIds.set(id, parentId)
      child.threadSources.set(id, { subAgent: { thread_spawn: { parent_thread_id: parentId, depth: 1 } } })
      child.statusOverrides.set(id, 'idle')
      child.turnOverrides.set(id, { id: `ordinary-${id}`, status: 'completed', startedAt: 1_900_000_000, completedAt: 1_900_000_010 })
    }
    if (options.missingSideTurnId) child.turnOverrides.set(FIXED_THREAD_IDS[1], { id: '', status: 'interrupted', startedAt: startedAt / 1000 })
    const context = loadCodexBridge(child, () => nativeRegistryTextWithUnread([]), socket, true)
    const baseline = await readInventoryWithFakeTimers(context)
    const parent = baseline.value.threads.find((row: any) => row.key === crypto.createHash('sha256').update(parentId).digest('hex').slice(0, 32))
    const kernel = seedSingleCodexKernelTask(context, baseline, parent)
    let revision = 10
    const snapshot = (state: Record<string, any> = {}, owner = 'codex-desktop-owner') => socket.push({
      type: 'broadcast', method: 'thread-stream-state-changed', sourceClientId: owner, version: 11,
      params: { hostId: 'local', conversationId: parentId, change: { type: 'snapshot', revision, conversationState: {
        threadRuntimeStatus: { type: 'active', activeFlags: [] }, requests: [], turns: [], hasUnreadTurn: false,
        turnHistory: { kind: 'canonical', history: {
          islands: [{ newerBoundary: { status: 'exhausted' }, entries: [{ value: 'current' }] }],
          entitiesByKey: { current: { turnId, status: 'inProgress', turnStartedAtMs: startedAt, items: [] } }
        } }, ...state
      } } }
    })
    const patch = async (patches: Record<string, any>[]) => {
      socket.push({ type: 'broadcast', method: 'thread-stream-state-changed', sourceClientId: 'codex-desktop-owner', version: 11,
        params: { hostId: 'local', conversationId: parentId, change: { type: 'patches', baseRevision: revision, revision: ++revision, patches } } })
      await vi.advanceTimersByTimeAsync(0)
    }
    child.stdout.emit('data', JSON.stringify({ method: 'turn/started', params: { threadId: parentId, turn: { id: turnId, status: 'inProgress', startedAt: startedAt / 1000 } } }) + '\n')
    snapshot()
    await vi.advanceTimersByTimeAsync(0)
    const task = () => kernel.getLatest().tasks.find((row: any) => row.key === parent.key)
    expect(task()).toMatchObject({ phase: 'running', topology: { memberCount: options.rootOnly ? 1 : 3 } })
    const trace: Array<Record<string, any>> = []
    const stop = kernel.subscribe(kernel.getLatest().packageRevision, (pkg: any) => {
      const row = pkg.tasks.find((value: any) => value.key === parent.key)
      if (row) trace.push({ revision: pkg.packageRevision, phase: row.phase, unread: row.unread, memberCount: row.topology.memberCount })
    })
    child.holdNextLatestTurnRead = true
    return { child, socket, context, kernel, parent, patch, snapshot, task, trace,
      evidence: () => context.native.privateBranchEvidence(parentId)?.branches.find((row: any) => row.branchKind === 'main'),
      close: () => { stop(); context.bridge.close() }
    }
  }

  const idle = { op: 'replace', path: ['threadRuntimeStatus'], value: { type: 'idle', activeFlags: [] } }
  const canonical = (status: string) => ({ op: 'replace', path: ['turnHistory', 'history', 'entitiesByKey', 'current', 'status'], value: status })
  const unread = { op: 'replace', path: ['hasUnreadTurn'], value: true }

  it('keeps an ordinary App Server member running when only the main owner becomes idle and completes', async () => {
    vi.useFakeTimers()
    const state = await setup()
    try {
      state.child.stdout.emit('data', JSON.stringify({ method: 'turn/started', params: {
        threadId: FIXED_THREAD_IDS[1], turn: { id: 'side-app-server-only', status: 'inProgress', startedAt: (startedAt + 1000) / 1000 }
      } }) + '\n')
      await vi.advanceTimersByTimeAsync(0)
      expect(state.task().phase).toBe('running')
      await state.patch([idle, canonical('completed'), unread])
      expect(state.task()).toMatchObject({ phase: 'running', topology: { memberCount: 3 } })
      expect(state.context.native.privateBranchEvidence(parentId)?.branches.filter((row: any) => row.branchKind === 'side'))
        .toEqual(expect.arrayContaining([expect.objectContaining({ lastTurnStatus: 'inProgress', statusAuthority: 'app-server-live' })]))
    } finally { state.close(); vi.useRealTimers() }
  })

  it('rejects an inventory reread that labels the idle owner current Turn interrupted at the exact same start', async () => {
    vi.useFakeTimers()
    const state = await setup({ rootOnly: true })
    try {
      await state.patch([idle])
      state.child.turnOverrides.set(parentId, { id: turnId, status: 'interrupted', startedAt: startedAt / 1000 })
      state.context.native.markCodexThreadTurnStatusDirty(parentId)
      const scan = await readInventoryWithFakeTimers({ bridge: state.context.bridge })
      await vi.advanceTimersByTimeAsync(0)
      expect(scan.value.threads.find((row: any) => row.key === state.parent.key)?.lastTurnStatus).not.toBe('interrupted')
      expect(state.evidence()?.lastTurnStatus).not.toBe('interrupted')
      expect(state.trace.map(row => row.phase)).not.toContain('stopped')
      await state.patch([canonical('completed'), unread])
      expect(state.task()).toMatchObject({ phase: 'completed', unread: true })
    } finally { state.close(); vi.useRealTimers() }
  })

  it('does not borrow the main Turn id when a Side inventory terminal has no id', async () => {
    vi.useFakeTimers()
    const state = await setup({ missingSideTurnId: true })
    try {
      state.socket.push({ type: 'broadcast', method: 'thread-stream-state-changed', sourceClientId: 'side-owner', version: 11,
        params: { hostId: 'local', conversationId: FIXED_THREAD_IDS[1], change: { type: 'snapshot', revision: 20, conversationState: {
          sideConversation: true, forkedFromId: parentId, threadRuntimeStatus: { type: 'idle', activeFlags: [] }, requests: [], turns: [],
          turnHistory: { kind: 'canonical', history: {
            islands: [{ newerBoundary: { status: 'exhausted' }, entries: [{ value: 'side-current' }] }],
            entitiesByKey: { 'side-current': { turnId: 'side-unknown-inventory-id', status: 'interrupted', turnStartedAtMs: startedAt, items: [] } }
          } }
        } } } })
      await vi.advanceTimersByTimeAsync(0)
      expect(state.context.native.privateBranchEvidence(parentId)?.branches.filter((row: any) => row.branchKind === 'side'))
        .toEqual(expect.arrayContaining([expect.objectContaining({ lastTurnStatus: 'interrupted', lastTurnEvidence: 'inventory', turnStartedAt: startedAt })]))
    } finally { state.close(); vi.useRealTimers() }
  })

  it.each(['idle-first', 'canonical-first', 'same-batch'] as const)('never publishes stopped while a normal owner completion arrives %s', async (order) => {
    vi.useFakeTimers()
    const state = await setup()
    try {
      if (order === 'idle-first') {
        await state.patch([idle])
        expect(state.trace.map(row => row.phase)).not.toContain('stopped')
        await state.patch([unread])
        expect(state.trace.map(row => row.phase)).not.toContain('stopped')
        await state.patch([canonical('completed')])
      } else if (order === 'canonical-first') {
        await state.patch([canonical('completed')])
        expect(state.task().phase).toBe('running')
        await state.patch([idle, unread])
      } else await state.patch([idle, canonical('completed'), unread])
      // No clock advancement or RPC completion: the full owner terminal is
      // sufficient, and a pending independent reader must not set stopped.
      expect(state.task()).toMatchObject({ phase: 'completed', unread: true, topology: { memberCount: 3 } })
      state.child.releaseHeldLatestTurnReads()
      await vi.advanceTimersByTimeAsync(0)
      expect(state.trace.length).toBeGreaterThan(0)
      expect(state.trace.every(row => row.phase !== 'stopped' && row.memberCount === 3)).toBe(true)
      expect(state.task()).toMatchObject({ phase: 'completed', unread: true })
    } finally { state.close(); vi.useRealTimers() }
  })

  it.each(['interrupted', 'failed'] as const)('still publishes a real owner %s terminal immediately', async (status) => {
    vi.useFakeTimers()
    const state = await setup()
    try {
      await state.patch([idle, canonical(status), unread])
      expect(state.evidence()).toMatchObject({ lastTurnStatus: status, lastTurnEvidence: 'snapshot-corroborated' })
      expect(state.task()).toMatchObject({ phase: 'stopped', unread: true })
    } finally { state.close(); vi.useRealTimers() }
  })

  it('rejects a same-Turn independent interrupted read before canonical completion arrives', async () => {
    vi.useFakeTimers()
    const state = await setup()
    try {
      await state.patch([idle])
      expect(state.child.heldLatestTurnReads).toHaveLength(1)
      state.child.releaseHeldLatestTurnReads()
      await vi.advanceTimersByTimeAsync(0)
      expect(state.trace.map(row => row.phase)).not.toContain('stopped')
      expect(state.evidence()?.lastTurnStatus).not.toBe('interrupted')
      await state.patch([canonical('completed'), unread])
      expect(state.task()).toMatchObject({ phase: 'completed', unread: true })
    } finally { state.close(); vi.useRealTimers() }
  })

  it.each(['userInput', 'approval'] as const)('keeps a real %s request above owner completion until it is resolved', async (type) => {
    vi.useFakeTimers()
    const state = await setup()
    try {
      await state.patch([idle, canonical('completed'), unread,
        { op: 'replace', path: ['requests'], value: [{ id: 'still-open', type, method: type === 'userInput' ? 'requestUserInput' : 'requestApproval' }] }])
      expect(state.task().phase).toBe(type === 'userInput' ? 'waiting-input' : 'waiting-approval')
      expect(state.evidence()?.lastTurnEvidence).not.toBe('snapshot-corroborated')
      await state.patch([{ op: 'replace', path: ['requests'], value: [] }])
      expect(state.task()).toMatchObject({ phase: 'completed', unread: true })
      expect(state.trace.map(row => row.phase)).not.toContain('stopped')
    } finally { state.close(); vi.useRealTimers() }
  })

  it('does not let an old completion or held reader close a newer owner Turn', async () => {
    vi.useFakeTimers()
    const state = await setup()
    try {
      await state.patch([idle])
      const nextStart = startedAt + 10_000
      state.child.stdout.emit('data', JSON.stringify({ method: 'turn/started', params: {
        threadId: parentId, turn: { id: 'next-owner-turn', status: 'inProgress', startedAt: nextStart / 1000 }
      } }) + '\n')
      await state.patch([{ op: 'replace', path: ['threadRuntimeStatus'], value: { type: 'active', activeFlags: [] } },
        { op: 'replace', path: ['turns'], value: [{ turnId: 'next-owner-turn', status: 'inProgress', turnStartedAtMs: nextStart, items: [] }] },
        canonical('completed')])
      state.child.releaseHeldLatestTurnReads()
      await vi.advanceTimersByTimeAsync(0)
      expect(state.task().phase).toBe('running')
      expect(state.trace.map(row => row.phase)).not.toContain('stopped')
      expect(state.evidence()?.lastTurnStatus).toBe('inProgress')
    } finally { state.close(); vi.useRealTimers() }
  })

  it.each(['running', 'waiting-input', 'stopped'] as const)('preserves an ordinary member that is %s when the main owner completes', async (phase) => {
    vi.useFakeTimers()
    const state = await setup()
    try {
      const sideId = FIXED_THREAD_IDS[1]
      const active = phase !== 'stopped'
      state.socket.push({ type: 'broadcast', method: 'thread-stream-state-changed', sourceClientId: 'side-owner', version: 11,
        params: { hostId: 'local', conversationId: sideId, change: { type: 'snapshot', revision: 20, conversationState: {
          ephemeral: true, sideConversation: true, forkedFromId: parentId,
          threadRuntimeStatus: { type: 'idle', activeFlags: [] },
          requests: phase === 'waiting-input' ? [{ id: 'side-question', type: 'userInput', method: 'requestUserInput' }] : [],
          turns: [],
          turnHistory: { kind: 'canonical', history: {
            islands: [{ newerBoundary: { status: 'exhausted' }, entries: [{ value: 'side-current' }] }],
            entitiesByKey: { 'side-current': { turnId: 'side-now', status: active ? 'inProgress' : 'failed', turnStartedAtMs: startedAt + 1000, items: [] } }
          } }
        } } } })
      await vi.advanceTimersByTimeAsync(0)
      if (phase === 'running') {
        state.socket.push({ type: 'broadcast', method: 'thread-stream-state-changed', sourceClientId: 'side-owner', version: 11,
          params: { hostId: 'local', conversationId: sideId, change: { type: 'patches', baseRevision: 20, revision: 21, patches: [
            { op: 'replace', path: ['threadRuntimeStatus'], value: { type: 'active', activeFlags: [] } },
            { op: 'replace', path: ['turns'], value: [{ turnId: 'side-now', status: 'inProgress', turnStartedAtMs: startedAt + 1000, items: [] }] }
          ] } } })
        await vi.advanceTimersByTimeAsync(0)
      }
      await state.patch([idle, canonical('completed'), unread])
      expect(state.task()).toMatchObject({ phase, topology: { memberCount: 3 } })
      expect(state.evidence()).toMatchObject({ lastTurnStatus: 'completed', turnStartedAt: startedAt })
    } finally { state.close(); vi.useRealTimers() }
  })

  it.each([false, true])('uses the owner Goal after a cached no-Goal read with plan artifact=%s', async (planArtifact) => {
    vi.useFakeTimers()
    const state = await setup({ rootOnly: true, planArtifact })
    try {
      expect(state.evidence()).toMatchObject({ goalStatus: 'none', goalFreshness: 'fresh' })
      // A different App Server owns this Goal. Our connector gets no local
      // goal/updated notification, while the Desktop owner carries it live.
      state.child.goalStates.set(parentId, { status: 'active', updatedAt: startedAt / 1000 + 1 })
      state.snapshot({ threadGoal: { status: 'active', updatedAt: startedAt / 1000 + 1 } })
      await vi.advanceTimersByTimeAsync(0)
      await state.patch([idle, canonical('completed')])
      expect(state.task().phase).toBe('running')
      expect(state.evidence()).toMatchObject({ goalStatus: 'active', goalFreshness: 'fresh' })
      expect(state.trace.map(row => row.phase)).not.toContain('stopped')
      expect(state.trace.map(row => row.phase)).not.toContain('completed')
    } finally { state.close(); vi.useRealTimers() }
  })

  it('keeps a current active Goal and refreshes it after the main canonical terminal', async () => {
    vi.useFakeTimers()
    const state = await setup()
    try {
      state.child.goalStates.set(parentId, { status: 'active', updatedAt: startedAt / 1000 + 1 })
      state.child.stdout.emit('data', JSON.stringify({ method: 'thread/goal/updated', params: {
        threadId: parentId, goal: { status: 'active', updatedAt: startedAt / 1000 + 1 }
      } }) + '\n')
      await vi.advanceTimersByTimeAsync(0)
      const before = state.child.writes.filter(frame => frame.method === 'thread/goal/get' && frame.params?.threadId === parentId).length
      await state.patch([idle, canonical('completed'), unread])
      expect(state.child.writes.filter(frame => frame.method === 'thread/goal/get' && frame.params?.threadId === parentId).length).toBeGreaterThan(before)
      expect(state.task().phase).toBe('running')
      expect(state.evidence()).toMatchObject({ lastTurnStatus: 'completed', goalStatus: 'active' })
    } finally { state.close(); vi.useRealTimers() }
  })

  it('does not accept an incomplete owner history as a terminal and accepts it when the boundary arrives', async () => {
    vi.useFakeTimers()
    const state = await setup()
    try {
      await state.patch([idle, canonical('completed'), unread,
        { op: 'replace', path: ['turnHistory', 'history', 'islands', 0, 'newerBoundary', 'status'], value: 'loading' }])
      expect(state.evidence()?.lastTurnEvidence).not.toBe('snapshot-corroborated')
      expect(state.task().phase).not.toBe('completed')
      await state.patch([{ op: 'replace', path: ['turnHistory', 'history', 'islands', 0, 'newerBoundary', 'status'], value: 'exhausted' }])
      expect(state.task()).toMatchObject({ phase: 'completed', unread: true })
    } finally { state.close(); vi.useRealTimers() }
  })
})

describe('Desktop Side terminal sources', () => {
  const sideId = 'a2345678-1234-4234-8234-123456789abc'
  const parentId = FIXED_THREAD_IDS[3]
  const sideStartedAt = 2_000_000_100_000

  async function setup(ephemeral = true, unread = false) {
    const storage = { values: new Map<string, unknown>(), writes: [] as string[] }
    const child = new FakeCodexProcess()
    const socket = new FakeCodexDesktopSocket()
    socket.streamOwnerConnected = false
    child.turnOverrides.set(parentId, { id: 'parent-newer-turn', status: 'completed', startedAt: 2_000_000_500, completedAt: 2_000_000_520 })
    child.turnOverrides.set(sideId, { id: 'side-own-turn', status: 'completed', startedAt: sideStartedAt / 1000, completedAt: sideStartedAt / 1000 + 10 })
    if (ephemeral) {
      const write = child.stdin.write
      child.stdin.write = (line: string) => {
        const frame = JSON.parse(line)
        if (frame.params?.threadId === sideId && ['thread/read', 'thread/turns/list', 'thread/goal/get'].includes(frame.method)) {
          child.writes.push(frame)
          queueMicrotask(() => child.stdout.emit('data', JSON.stringify({ id: frame.id, error: { code: -32600, message: 'ephemeral thread unavailable through this process' } }) + '\n'))
          return true
        }
        return write(line)
      }
    }
    const context = loadCodexBridge(child, () => nativeRegistryTextWithUnread(unread ? [sideId] : []), socket, true, true, null, false, storage)
    const baseline = await readInventoryWithFakeTimers(context)
    const parent = baseline.value.threads.find((thread: any) => thread.key === crypto.createHash('sha256').update(parentId).digest('hex').slice(0, 32))
    const kernel = seedSingleCodexKernelTask(context, baseline, parent)
    const snapshot = (revision: number, overrides: Record<string, any> = {}, owner = 'side-owner') => socket.push({
      type: 'broadcast', method: 'thread-stream-state-changed', sourceClientId: owner, version: 11,
      params: { hostId: 'local', conversationId: sideId, change: { type: 'snapshot', revision, conversationState: {
        ephemeral, sideConversation: true, forkedFromId: parentId, threadRuntimeStatus: { type: 'idle', activeFlags: [] },
        requests: [], turns: [], hasUnreadTurn: unread,
        turnHistory: { kind: 'canonical', history: {
          islands: [{ newerBoundary: { status: 'exhausted' }, entries: [{ value: 'side-entity' }] }],
          entitiesByKey: { 'side-entity': { turnId: 'side-own-turn', status: 'completed', turnStartedAtMs: sideStartedAt, items: [] } }
        } }, ...overrides
      } } }
    })
    const patch = (baseRevision: number, revision: number, patches: Record<string, any>[], owner = 'side-owner') => socket.push({
      type: 'broadcast', method: 'thread-stream-state-changed', sourceClientId: owner, version: 11,
      params: { hostId: 'local', conversationId: sideId, change: { type: 'patches', baseRevision, revision, patches } }
    })
    return { child, context, kernel, parent, socket, snapshot, patch, storage,
      hints: () => (storage.values.get('eypc/codex/desktop-side-relations/v1') as Record<string, any>)?.relations || [],
      task: () => kernel.getLatest().tasks.find((task: any) => task.key === parent.key),
      evidence: () => context.native.privateBranchEvidence(parentId)?.branches.find((branch: any) => branch.branchKind === 'side'),
      reads: (method: string) => child.writes.filter((frame) => frame.method === method && frame.params?.threadId === sideId)
    }
  }

  it.each([
    { label: 'a completed ordinary Side', status: 'notLoaded', goal: false, archived: false, recovered: true },
    { label: 'an ordinary Side with no Turn', status: 'notLoaded', goal: false, archived: false, recovered: false, emptyHistory: true },
    { label: 'an active ordinary Side', status: 'active', goal: false, archived: false, recovered: false },
    { label: 'a Side with an active Goal', status: 'notLoaded', goal: true, archived: false, recovered: false },
    { label: 'an archived Side', status: 'notLoaded', goal: false, archived: true, recovered: false },
    { label: 'a Side with a newer frame', status: 'notLoaded', goal: false, archived: false, recovered: false, newOwner: true }
  ])('uses persisted evidence after the owner times out for $label', async ({ status, goal, archived, recovered, newOwner, emptyHistory }) => {
    vi.useFakeTimers()
    const child = new FakeCodexProcess()
    const socket = new FakeCodexDesktopSocket()
    socket.streamOwnerConnected = false
    child.turnOverrides.set(parentId, { id: 'parent-terminal', status: 'completed', startedAt: 2_000_000_500, completedAt: 2_000_000_520 })
    let persistedSideReady = status !== 'notLoaded' || archived || emptyHistory === true
    const publishPersistedSide = () => {
      child.turnOverrides.set(sideId, { id: 'side-terminal', status: 'completed', startedAt: sideStartedAt / 1000, completedAt: sideStartedAt / 1000 + 10 })
      child.rolloutTexts.set(sideId, emptyHistory
        ? '{"type":"session_meta","payload":{}}\n'
        : '{"type":"event_msg","payload":{"type":"task_complete"}}\n')
      if (emptyHistory) child.emptyTurnIds.add(sideId)
      if (goal) child.goalStates.set(sideId, { status: 'active', updatedAt: sideStartedAt / 1000 })
      persistedSideReady = true
    }
    if (persistedSideReady) publishPersistedSide()
    const write = child.stdin.write
    child.stdin.write = (line: string) => {
      const frame = JSON.parse(line)
      if (!persistedSideReady && frame.method === 'thread/turns/list' && frame.params?.threadId === sideId) {
        child.writes.push(frame)
        queueMicrotask(() => child.stdout.emit('data', JSON.stringify({
          id: frame.id, error: { code: -32_000, message: 'Side turn has not been written yet' }
        }) + '\n'))
        return true
      }
      if (newOwner && frame.method === 'thread/turns/list' && frame.params?.threadId === sideId) {
        socket.push({
          type: 'broadcast', method: 'thread-stream-state-changed', sourceClientId: 'new-owner', version: 11,
          params: { hostId: 'local', conversationId: sideId, change: { type: 'snapshot', revision: 1, conversationState: {
            ephemeral: false, sideConversation: true, forkedFromId: parentId, requests: [], turns: [],
            threadRuntimeStatus: { type: 'active', activeFlags: [] },
            turnHistory: { kind: 'canonical', history: {
              islands: [{ newerBoundary: { status: 'exhausted' }, entries: [{ value: 'new-turn' }] }],
              entitiesByKey: { 'new-turn': { turnId: 'new-owner-turn', status: 'inProgress', turnStartedAtMs: sideStartedAt + 1_000_000, items: [] } }
            } }
          } } }
        })
      }
      if (frame.method !== 'thread/read' || frame.params?.threadId !== sideId) return write(line)
      child.writes.push(frame)
      queueMicrotask(() => child.stdout.emit('data', JSON.stringify({ id: frame.id, result: { thread: {
        id: sideId, threadSource: 'user', forkedFromId: parentId, status: { type: status, activeFlags: [] },
        path: `/tmp/.codex/${archived ? 'archived_sessions' : 'sessions'}/${sideId}.jsonl`
      } } }) + '\n'))
      return true
    }
    const storage = { values: new Map<string, unknown>([['eypc/codex/desktop-side-relations/v1', {
      version: 1, relations: [{ threadId: sideId, parentThreadId: parentId, observedAt: Date.now() }]
    }]]) }
    const context = loadCodexBridge(child, () => nativeRegistryTextWithUnread([]), socket, true, true, null, false, storage)
    try {
      const baseline = await readInventoryWithFakeTimers(context)
      const key = crypto.createHash('sha256').update(parentId).digest('hex').slice(0, 32)
      const parent = baseline.value.threads.find((thread: any) => thread.key === key)
      const kernel = seedSingleCodexKernelTask(context, baseline, parent)
      if (!persistedSideReady) publishPersistedSide()
      await vi.advanceTimersByTimeAsync(5_200)
      expect(socket.writes.some((frame) => frame.method === 'thread-owner-discovery' && frame.params?.conversationId === sideId)).toBe(true)
      const side = context.native.privateBranchEvidence(parentId)?.branches.find((branch: any) => branch.branchKind === 'side')
      if (recovered) {
        expect(side).toMatchObject({ lastTurnStatus: 'completed', lastTurnEvidence: 'targeted-after-exit', idleConfirmed: false })
        expect(kernel.getLatest().tasks.find((task: any) => task.key === key)).toMatchObject({ phase: 'completed', dynamicGroup: 'completed', unread: false })
      } else if (emptyHistory) {
        expect(side).toMatchObject({ emptyTurnHistory: true })
        expect(kernel.getLatest().tasks.find((task: any) => task.key === key)).toMatchObject({
          phase: 'completed', unread: false, topology: { memberCount: 2 },
          codexStatus: { sides: [expect.objectContaining({ turn: 'not-started' })] }
        })
        await readInventoryWithFakeTimers(context)
        expect(context.native.privateBranchEvidence(parentId)?.branches.find((branch: any) => branch.branchKind === 'side'))
          .toMatchObject({ emptyTurnHistory: true })
        context.native.applyCodexActivityToCompanionKernel((await context.bridge.readActivitySnapshot()).value)
        expect(kernel.getLatest().tasks.find((task: any) => task.key === key)).toMatchObject({ phase: 'completed' })
      } else {
        expect(side?.lastTurnEvidence).not.toBe('targeted-after-exit')
        if (newOwner) expect(side).toMatchObject({ status: 'active', lastTurnStatus: 'inProgress' })
      }
    } finally {
      context.bridge.close()
      vi.useRealTimers()
    }
  })

  it('omits a confirmed completed ephemeral hint on reload while retaining its current member and unread', async () => {
    vi.useFakeTimers()
    try {
      const state = await setup(true, true)
      state.snapshot(1)
      await vi.advanceTimersByTimeAsync(80)
      expect(state.task()).toMatchObject({ phase: 'completed', unread: true, topology: { memberCount: 2 } })
      expect(state.hints()).toEqual([])
      state.context.bridge.close()
      const child = new FakeCodexProcess()
      const socket = new FakeCodexDesktopSocket()
      socket.streamOwnerConnected = false
      const reloaded = loadCodexBridge(child, () => nativeRegistryText(), socket, true, true, null, false, state.storage)
      await readInventoryWithFakeTimers(reloaded)
      await vi.advanceTimersByTimeAsync(80)
      expect(reloaded.native.privateBranchEvidence(parentId)?.branches.filter((branch: any) => branch.branchKind === 'side')).toEqual([])
      expect(socket.writes.some((frame) => frame.method === 'thread-stream-following-changed' && frame.params?.conversationId === sideId)).toBe(false)
      reloaded.bridge.close()
    } finally { vi.useRealTimers() }
  })

  it('restores the ephemeral recovery hint on new running and waiting edges and removes it after completion', async () => {
    vi.useFakeTimers()
    try {
      const state = await setup()
      state.snapshot(1)
      await vi.advanceTimersByTimeAsync(80)
      expect(state.hints()).toEqual([])
      state.patch(1, 2, [{ op: 'replace', path: ['requests'], value: [{ id: 'new-question', type: 'userInput', method: 'requestUserInput' }] }])
      await vi.advanceTimersByTimeAsync(80)
      expect(state.task().phase).toBe('waiting-input')
      expect(state.hints()).toEqual([{ threadId: sideId, parentThreadId: parentId, observedAt: expect.any(Number) }])
      state.patch(2, 3, [{ op: 'replace', path: ['requests'], value: [] }])
      await vi.advanceTimersByTimeAsync(80)
      expect(state.task().phase).toBe('completed')
      expect(state.evidence()).toMatchObject({ lastTurnStatus: 'completed', lastTurnEvidence: 'snapshot-corroborated' })
      expect(state.hints()).toHaveLength(1)
      state.snapshot(4)
      await vi.advanceTimersByTimeAsync(80)
      expect(state.hints()).toEqual([])
      state.patch(4, 5, [
        { op: 'replace', path: ['threadRuntimeStatus'], value: { type: 'active', activeFlags: [] } },
        { op: 'replace', path: ['turns'], value: [{ turnId: 'side-new-turn', status: 'inProgress', turnStartedAtMs: sideStartedAt + 1_000_000, items: [] }] }
      ])
      await vi.advanceTimersByTimeAsync(80)
      expect(state.task().phase).toBe('running')
      expect(state.hints()).toHaveLength(1)
      state.context.bridge.close()
      const child = new FakeCodexProcess()
      const socket = new FakeCodexDesktopSocket()
      socket.streamOwnerConnected = false
      const reloaded = loadCodexBridge(child, () => nativeRegistryText(), socket, true, true, null, false, state.storage)
      await readInventoryWithFakeTimers(reloaded)
      await vi.advanceTimersByTimeAsync(80)
      expect(reloaded.diagnosticEvents).toContainEqual(expect.objectContaining({ event: 'side-relation-hints-restored', details: expect.objectContaining({ count: 1 }) }))
      expect(socket.writes.some((frame) => frame.method === 'thread-stream-following-changed' && frame.params?.conversationId === sideId && frame.params?.following === true)).toBe(true)
      reloaded.bridge.close()
    } finally { vi.useRealTimers() }
  })

  it('does not repersist a settled hint after owner disconnect when another Side changes', async () => {
    vi.useFakeTimers()
    try {
      const state = await setup()
      state.snapshot(1)
      await vi.advanceTimersByTimeAsync(80)
      expect(state.hints()).toEqual([])
      state.socket.streamOwnerConnected = false
      state.socket.push({ type: 'broadcast', method: 'ipc-connection-reset', sourceClientId: 'side-owner', version: 1, params: {} })
      const otherSideId = 'b2345678-1234-4234-8234-123456789abc'
      state.socket.push({
        type: 'broadcast', method: 'thread-stream-state-changed', sourceClientId: 'another-owner', version: 11,
        params: { hostId: 'local', conversationId: otherSideId, change: { type: 'snapshot', revision: 1, conversationState: {
          sideConversation: true, forkedFromId: parentId, threadRuntimeStatus: { type: 'active', activeFlags: [] }, requests: []
        } } }
      })
      await vi.advanceTimersByTimeAsync(80)
      expect(state.hints()).toEqual([{ threadId: otherSideId, parentThreadId: parentId, observedAt: expect.any(Number) }])
      state.context.bridge.close()
    } finally { vi.useRealTimers() }
  })

  it('keeps unresolved Goal recovery hints and removes them only after an explicit completed Goal', async () => {
    vi.useFakeTimers()
    try {
      const state = await setup()
      state.snapshot(1, { threadGoal: { status: 'active', updatedAt: sideStartedAt } })
      await vi.advanceTimersByTimeAsync(80)
      expect(state.task().phase).toBe('running')
      expect(state.hints()).toHaveLength(1)
      state.patch(1, 2, [{ op: 'replace', path: ['threadGoal'], value: {} }])
      await vi.advanceTimersByTimeAsync(80)
      expect(state.evidence()).toMatchObject({ goalStatus: 'unknown', goalFreshness: 'verifying' })
      expect(state.hints()).toHaveLength(1)
      expect(state.context.diagnosticEvents).toContainEqual(expect.objectContaining({ event: 'desktop-resubscribe' }))
      state.snapshot(3, { threadGoal: { status: 'complete', updatedAt: sideStartedAt + 1_000 } })
      await vi.advanceTimersByTimeAsync(80)
      expect(state.evidence()).toMatchObject({ goalStatus: 'complete', goalFreshness: 'fresh' })
      expect(state.task().phase).toBe('completed')
      expect(state.hints()).toEqual([])
      state.context.bridge.close()
    } finally { vi.useRealTimers() }
  })

  it('keeps recovery hints for persistent, unknown-capability and incomplete ephemeral members', async () => {
    vi.useFakeTimers()
    try {
      for (const overrides of [
        { ephemeral: false }, { ephemeral: undefined }, { turnHistory: null },
        { requests: [{ id: 'waiting', type: 'userInput', method: 'requestUserInput' }] },
        { threadGoal: { status: 'paused', updatedAt: sideStartedAt } },
        { threadGoal: { status: 'blocked', updatedAt: sideStartedAt } },
        { threadGoal: { status: 'budgetLimited', updatedAt: sideStartedAt } },
        { threadGoal: { status: 'usageLimited', updatedAt: sideStartedAt } }
      ]) {
        const state = await setup()
        state.snapshot(1, overrides)
        await vi.advanceTimersByTimeAsync(80)
        expect(state.hints(), JSON.stringify(overrides)).toHaveLength(1)
        state.context.bridge.close()
      }
    } finally { vi.useRealTimers() }
  })

  it.each([false, true])('accepts exact ephemeral canonical completion and preserves unread=%s without unsupported RPCs', async (unread) => {
    vi.useFakeTimers()
    try {
      const state = await setup(true, unread)
      state.snapshot(10)
      await vi.advanceTimersByTimeAsync(3_100)
      expect(state.evidence()).toMatchObject({ lastTurnStatus: 'completed', goalStatus: 'none', goalFreshness: 'fresh', turnStartedAt: sideStartedAt })
      expect(state.task()).toMatchObject({ phase: 'completed', unread, topology: { memberCount: 2 } })
      expect(state.reads('thread/turns/list')).toHaveLength(0)
      expect(state.reads('thread/goal/get')).toHaveLength(0)
      const sequence = state.evidence()?.terminalEvidenceSequence
      state.snapshot(10)
      await vi.advanceTimersByTimeAsync(0)
      expect(state.evidence()?.terminalEvidenceSequence).toBe(sequence)
      expect(state.task()).toMatchObject({ phase: 'completed', unread })
      state.context.bridge.close()
    } finally { vi.useRealTimers() }
  })

  it('waits for the newest canonical island to be complete before accepting an ephemeral terminal', async () => {
    vi.useFakeTimers()
    try {
      const state = await setup()
      state.snapshot(1, { turnHistory: { kind: 'canonical', history: {
        islands: [{ newerBoundary: { status: 'loading' }, entries: [{ value: 'side-entity' }] }],
        entitiesByKey: { 'side-entity': { turnId: 'side-own-turn', status: 'completed', turnStartedAtMs: sideStartedAt, items: [] } }
      } } })
      await vi.advanceTimersByTimeAsync(3_100)
      expect(state.task().phase).toBe('unknown')
      expect(state.reads('thread/turns/list')).toHaveLength(0)
      state.patch(1, 2, [
        { op: 'replace', path: ['turnHistory', 'history', 'islands', 0, 'newerBoundary', 'status'], value: 'exhausted' },
        { op: 'replace', path: ['hasUnreadTurn'], value: true }
      ])
      await vi.advanceTimersByTimeAsync(0)
      expect(state.task().phase).toBe('completed')
      state.context.bridge.close()
    } finally { vi.useRealTimers() }
  })

  it('keeps unresolved input above ephemeral completion and settles after the current request is removed', async () => {
    vi.useFakeTimers()
    try {
      const state = await setup()
      state.snapshot(1, { requests: [{ id: 'side-question', type: 'userInput', method: 'requestUserInput' }] })
      await vi.advanceTimersByTimeAsync(0)
      expect(state.task().phase).toBe('waiting-input')
      expect(state.evidence()?.lastTurnStatus).not.toBe('completed')
      state.patch(1, 2, [{ op: 'replace', path: ['requests'], value: [] }])
      await vi.advanceTimersByTimeAsync(0)
      expect(state.task().phase).toBe('completed')
      state.context.bridge.close()
    } finally { vi.useRealTimers() }
  })

  it('rejects old owner patches and older snapshots after the ephemeral member starts a newer turn', async () => {
    vi.useFakeTimers()
    try {
      const state = await setup()
      state.snapshot(10)
      await vi.advanceTimersByTimeAsync(0)
      state.patch(10, 11, [
        { op: 'replace', path: ['threadRuntimeStatus'], value: { type: 'active', activeFlags: [] } },
        { op: 'replace', path: ['turns'], value: [{ turnId: 'side-new-turn', status: 'inProgress', turnStartedAtMs: sideStartedAt + 1_000_000, items: [] }] }
      ])
      await vi.advanceTimersByTimeAsync(0)
      expect(state.task().phase).toBe('running')
      state.snapshot(9)
      state.patch(11, 12, [{ op: 'replace', path: ['threadRuntimeStatus'], value: { type: 'idle' } }], 'old-owner')
      await vi.advanceTimersByTimeAsync(0)
      expect(state.task().phase).toBe('running')
      expect(state.task().capabilities.archive).toBe(false)
      state.context.bridge.close()
    } finally { vi.useRealTimers() }
  })

  it.each([
    { goal: { status: 'active', updatedAt: sideStartedAt }, phase: 'running' },
    { goal: { status: 'unrecognized', updatedAt: sideStartedAt }, phase: 'unknown' }
  ])('does not replace an explicit $phase Goal observation with ephemeral capability none', async ({ goal, phase }) => {
    vi.useFakeTimers()
    try {
      const state = await setup()
      state.snapshot(1, { threadGoal: goal })
      await vi.advanceTimersByTimeAsync(0)
      if (phase === 'unknown') {
        // Unknown enums reject the entire frame. An accepted Goal without a timestamp still needs verification.
        expect(state.evidence()).toBeUndefined()
        expect(state.task().topology.memberCount).toBe(1)
        state.snapshot(2, { threadGoal: { status: 'active' } })
        await vi.advanceTimersByTimeAsync(0)
        expect(state.evidence()).toMatchObject({ goalStatus: 'unknown', goalFreshness: 'verifying' })
      }
      expect(state.task().phase).toBe(phase)
      expect(state.reads('thread/goal/get')).toHaveLength(0)
      state.context.bridge.close()
    } finally { vi.useRealTimers() }
  })

  it('recovers an ephemeral completion after IPC reset using the new owner snapshot', async () => {
    vi.useFakeTimers()
    try {
      const state = await setup(true, true)
      state.snapshot(10)
      await vi.advanceTimersByTimeAsync(0)
      expect(state.task()).toMatchObject({ phase: 'completed', unread: true })
      state.socket.push({ type: 'broadcast', method: 'ipc-connection-reset', sourceClientId: 'side-owner', version: 1, params: {} })
      await vi.advanceTimersByTimeAsync(0)
      state.snapshot(1, {}, 'new-side-owner')
      await vi.advanceTimersByTimeAsync(3_100)
      expect(state.task()).toMatchObject({ phase: 'completed', unread: true, topology: { memberCount: 2 } })
      expect(state.evidence()).toMatchObject({ goalStatus: 'none', goalFreshness: 'fresh' })
      state.context.bridge.close()
    } finally { vi.useRealTimers() }
  })

  it('refreshes a persistent Side active Goal when its own exact terminal arrives', async () => {
    vi.useFakeTimers()
    try {
      const state = await setup(false)
      state.child.goalStates.set(sideId, { status: 'active', updatedAt: sideStartedAt / 1000 })
      state.child.holdNextLatestTurnRead = true
      // An exhausted canonical history would settle the Turn before the Goal read.
      state.snapshot(1, { turnHistory: null })
      await vi.advanceTimersByTimeAsync(0)
      expect(state.task().phase).toBe('running')
      expect(state.child.heldLatestTurnReads).toHaveLength(1)
      expect(state.child.heldLatestTurnReads[0].params).toMatchObject({ threadId: sideId, limit: 1, itemsView: 'notLoaded' })
      expect(state.reads('thread/goal/get')).toHaveLength(1)
      expect(state.evidence()).toMatchObject({ goalStatus: 'active', goalFreshness: 'fresh' })
      state.child.goalStates.delete(sideId)
      state.child.releaseHeldLatestTurnReads()
      await vi.advanceTimersByTimeAsync(3_100)
      expect(state.reads('thread/goal/get')).toHaveLength(2)
      expect(state.evidence()).toMatchObject({ lastTurnStatus: 'completed', goalStatus: 'none', goalFreshness: 'fresh' })
      expect(state.task().phase).toBe('completed')
      state.context.bridge.close()
    } finally { vi.useRealTimers() }
  })

  it('retries a failed persistent Side Goal on a later snapshot using the existing reader cooldown', async () => {
    vi.useFakeTimers()
    try {
      const state = await setup(false)
      state.child.transientGoalFailures = 1
      state.snapshot(1)
      await vi.advanceTimersByTimeAsync(3_100)
      expect(state.reads('thread/goal/get')).toHaveLength(1)
      expect(state.task().phase).toBe('unknown')
      state.snapshot(2)
      await vi.advanceTimersByTimeAsync(0)
      expect(state.reads('thread/goal/get')).toHaveLength(1)
      await vi.advanceTimersByTimeAsync(30_100)
      state.snapshot(3)
      await vi.advanceTimersByTimeAsync(0)
      expect(state.reads('thread/goal/get')).toHaveLength(2)
      expect(state.task().phase).toBe('completed')
      state.snapshot(4)
      await vi.advanceTimersByTimeAsync(0)
      expect(state.reads('thread/goal/get')).toHaveLength(2)
      state.context.bridge.close()
    } finally { vi.useRealTimers() }
  })
})


describe('Codex internal review member admission', () => {
  it.each(['interrupted', 'failed'] as const)('keeps ordinary agents but excludes a historical %s guardian from root completion', async (status) => {
    const child = new FakeCodexProcess()
    const parentId = FIXED_THREAD_IDS[3]
    const ordinaryIds = FIXED_THREAD_IDS.slice(0, 2)
    const guardianIds = [FIXED_THREAD_IDS[2], FIXED_THREAD_IDS[4], child.createdThreadId]
    child.includeCreatedThreadInInventory = true
    for (const id of [...ordinaryIds, ...guardianIds]) {
      child.parentThreadIds.set(id, parentId)
      child.threadSources.set(id, ordinaryIds.includes(id) ? { subAgent: { thread_spawn: { parent_thread_id: parentId, depth: 1 } } } : 'guardian_review')
      child.statusOverrides.set(id, 'idle')
      child.turnOverrides.set(id, { id: `historical-${id}`, status: id === child.createdThreadId ? status : 'completed', startedAt: 1_791_897_327, completedAt: 1_791_897_350 })
    }
    child.statusOverrides.set(parentId, 'idle')
    child.turnOverrides.set(parentId, { id: 'root-latest', status: 'completed', startedAt: 1_791_937_853, completedAt: 1_791_938_463 })
    const context = loadCodexBridge(child, () => nativeRegistryTextWithUnread([parentId]))
    const baseline = await context.bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })
    const parent = baseline.value.threads.find((row: Record<string, any>) => row.name === '跨端未知')
    const kernel = seedSingleCodexKernelTask(context, baseline, parent)
    const activity = await context.bridge.readActivitySnapshot()
    context.native.applyCodexActivityToCompanionKernel(activity.value)
    expect(context.native.privateBranchEvidence(parentId)?.branches).toHaveLength(3)
    expect(kernel.getPackage().tasks.find((row: Record<string, any>) => row.key === parent.key)).toMatchObject({ phase: 'completed', unread: true })
    expect(child.writes.filter((frame) => frame.method === 'thread/turns/list' && guardianIds.includes(String(frame.params?.threadId)))).toHaveLength(0)
    context.bridge.close()
  })

  it('does not create minimal membership or a root epoch from known guardian notifications', async () => {
    const child = new FakeCodexProcess()
    const context = loadCodexBridge(child, () => nativeRegistryText())
    const baseline = await context.bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })
    const parent = baseline.value.threads.find((row: Record<string, any>) => row.name === '跨端未知')
    const kernel = seedSingleCodexKernelTask(context, baseline, parent)
    const notifications = [
      { method: 'thread/started', params: { thread: { id: child.createdThreadId, parentThreadId: FIXED_THREAD_IDS[3], threadSource: 'guardian_review', cwd: '/tmp/chats' } } },
      { method: 'turn/started', params: { threadId: child.createdThreadId, turn: { id: 'review-only-turn', status: 'inProgress', startedAt: 2_000_000_200 } } },
      { method: 'thread/status/changed', params: { threadId: child.createdThreadId, status: { type: 'active', activeFlags: [] } } }
    ]
    for (const notification of notifications) child.stdout.emit('data', `${JSON.stringify(notification)}\n`)
    await Promise.resolve()
    expect(kernel.getPackage().tasks).toHaveLength(1)
    expect(kernel.getPackage().tasks[0]).toMatchObject({ key: parent.key, phase: 'completed' })
    const activity = await context.bridge.readActivitySnapshot()
    expect(activity.value.entries).toHaveLength(baseline.value.threads.length)
    context.bridge.close()
  })

  it.each([
    ['subagent', 'inProgress', 'running'], ['subagent', 'interrupted', 'stopped'], ['subagent', 'failed', 'stopped'],
    ['vscode', 'inProgress', 'running'], ['vscode', 'interrupted', 'stopped'], ['vscode', 'failed', 'stopped']
  ] as const)('preserves %s member %s evidence as %s', async (source, status, phase) => {
    const child = new FakeCodexProcess()
    child.includeCreatedThreadInInventory = true
    child.parentThreadIds.set(child.createdThreadId, FIXED_THREAD_IDS[3])
    child.threadSources.set(child.createdThreadId, source)
    child.statusOverrides.set(child.createdThreadId, status === 'inProgress' ? 'active' : 'idle')
    child.turnOverrides.set(child.createdThreadId, { id: 'ordinary-child', status, startedAt: 2_000_000_200, ...(status === 'interrupted' ? { completedAt: 2_000_000_201 } : {}) })
    const context = loadCodexBridge(child, () => nativeRegistryText())
    const baseline = await context.bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })
    const parent = baseline.value.threads.find((row: Record<string, any>) => row.name === '跨端未知')
    const kernel = seedSingleCodexKernelTask(context, baseline, parent)
    context.native.applyCodexActivityToCompanionKernel((await context.bridge.readActivitySnapshot()).value)
    expect(kernel.getLatest().tasks.find((row: Record<string, any>) => row.key === parent.key)).toMatchObject({ phase, topology: { memberCount: 2 } })
    context.bridge.close()
  })

  it('atomically withdraws a late guardian Side and ignores held Turn, Goal and replayed snapshot evidence', async () => {
    vi.useFakeTimers()
    try {
      const child = new FakeCodexProcess()
      const socket = new FakeCodexDesktopSocket()
      const context = loadCodexBridge(child, () => nativeRegistryTextWithUnread([FIXED_THREAD_IDS[3]]), socket, true)
      const baseline = await readInventoryWithFakeTimers({ bridge: context.bridge })
      await vi.advanceTimersByTimeAsync(0)
      const parent = baseline.value.threads.find((row: Record<string, any>) => row.name === '跨端未知')
      const kernel = seedSingleCodexKernelTask(context, baseline, parent)
      const snapshot = (revision: number, source?: unknown) => socket.push({
        type: 'broadcast', method: 'thread-stream-state-changed', sourceClientId: 'review-owner', version: 11,
        params: { hostId: 'local', conversationId: child.createdThreadId, change: { type: 'snapshot', revision, conversationState: {
          sideConversation: true, forkedFromId: FIXED_THREAD_IDS[3], threadSource: source,
          threadRuntimeStatus: { type: 'idle', activeFlags: [] }, requests: [], resumeState: '', hasUnreadTurn: false
        } } }
      })
      child.holdNextLatestTurnRead = true
      child.holdNextGoalRead = true
      snapshot(1)
      await vi.advanceTimersByTimeAsync(0)
      expect(child.heldLatestTurnReads).toHaveLength(1)
      expect(child.heldGoalReads).toHaveLength(1)
      expect(kernel.getLatest().tasks.find((row: Record<string, any>) => row.key === parent.key)?.topology.memberCount).toBe(2)
      const rootKeys = kernel.getLatest().tasks.map((row: Record<string, any>) => row.key).sort()
      const retired: Record<string, any>[] = []
      const stop = kernel.subscribe(kernel.getLatest().packageRevision, (value: Record<string, any>) => retired.push(value))
      socket.push({ type: 'broadcast', method: 'thread-stream-state-changed', sourceClientId: 'review-owner', version: 11,
        params: { hostId: 'local', conversationId: child.createdThreadId, change: { type: 'patches', baseRevision: 1, revision: 2,
          patches: [{ op: 'add', path: ['threadSource'], value: 'guardian_review' }]
        } }
      })
      await vi.advanceTimersByTimeAsync(0)
      expect(retired).toHaveLength(1)
      expect(retired[0].tasks.map((row: Record<string, any>) => row.key).sort()).toEqual(rootKeys)
      expect(retired[0].tasks.find((row: Record<string, any>) => row.key === parent.key)).toMatchObject({ phase: 'completed', unread: true, topology: { memberCount: 1 } })
      child.turnOverrides.set(child.createdThreadId, { id: 'stale-review-terminal', status: 'interrupted', startedAt: 2_000_000_250 })
      child.goalStates.set(child.createdThreadId, { status: 'active', updatedAt: 2_000_000_250 })
      child.releaseHeldLatestTurnReads()
      child.releaseHeldGoalReads()
      snapshot(3)
      await vi.advanceTimersByTimeAsync(3_100)
      expect(context.native.privateBranchEvidence(FIXED_THREAD_IDS[3])?.branches).toHaveLength(1)
      const verifiedKeys = new Set(baseline.value.threads.map((row: Record<string, any>) => row.key))
      expect(kernel.getLatest().tasks.every((row: Record<string, any>) => verifiedKeys.has(row.key))).toBe(true)
      expect(kernel.getLatest().tasks.find((row: Record<string, any>) => row.key === parent.key)).toMatchObject({ phase: 'completed', unread: true, topology: { memberCount: 1 } })
      for (const value of retired) {
        expect(value.tasks.every((row: Record<string, any>) => verifiedKeys.has(row.key))).toBe(true)
        expect(value.tasks.find((row: Record<string, any>) => row.key === parent.key)).toMatchObject({ phase: 'completed', topology: { memberCount: 1 } })
      }
      // An explicit, legal ordinary source is new authority; missing/invalid
      // metadata above could not revive the retired review by itself.
      snapshot(4, 'vscode')
      await vi.advanceTimersByTimeAsync(0)
      expect(context.native.privateBranchEvidence(FIXED_THREAD_IDS[3])?.branches).toHaveLength(2)
      stop()
      context.bridge.close()
    } finally { vi.useRealTimers() }
  })

  it('uses thread/read metadata to remove an earlier unknown minimal member', async () => {
    const child = new FakeCodexProcess()
    const context = loadCodexBridge(child, () => nativeRegistryText())
    const baseline = await context.bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })
    const parent = baseline.value.threads.find((row: Record<string, any>) => row.name === '跨端未知')
    const kernel = seedSingleCodexKernelTask(context, baseline, parent)
    child.stdout.emit('data', `${JSON.stringify({ method: 'thread/started', params: { thread: { id: child.createdThreadId, cwd: '/tmp/chats' } } })}\n`)
    expect(kernel.getLatest().tasks).toHaveLength(2)
    child.threadSources.set(child.createdThreadId, 'guardian_review')
    await context.bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })
    expect(child.writes.some((frame) => frame.method === 'thread/read' && frame.params?.threadId === child.createdThreadId)).toBe(true)
    const reviewKey = crypto.createHash('sha256').update(child.createdThreadId).digest('hex').slice(0, 32)
    expect(kernel.getLatest().tasks.some((row: Record<string, any>) => row.key === reviewKey)).toBe(false)
    expect((await context.bridge.readActivitySnapshot()).value.entries.some((row: Record<string, any>) => row.key === reviewKey)).toBe(false)
    context.bridge.close()
  })

  it('does not resurrect a captured public row when source authority arrives during an inventory Turn read', async () => {
    const child = new FakeCodexProcess()
    const context = loadCodexBridge(child, () => nativeRegistryText())
    child.holdNextLatestTurnRead = true
    const pending = context.bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })
    await waitForColdInventory(() => expect(child.heldLatestTurnReads).toHaveLength(1))
    const reviewId = String(child.heldLatestTurnReads[0].params?.threadId)
    child.stdout.emit('data', `${JSON.stringify({ method: 'thread/started', params: { thread: { id: reviewId, threadSource: 'guardian_review' } } })}\n`)
    child.releaseHeldLatestTurnReads()
    const snapshot = await pending
    const reviewKey = crypto.createHash('sha256').update(reviewId).digest('hex').slice(0, 32)
    expect(snapshot.value.threads.some((row: Record<string, any>) => row.key === reviewKey)).toBe(false)
    expect((await context.bridge.readActivitySnapshot()).value.entries.some((row: Record<string, any>) => row.key === reviewKey)).toBe(false)
    context.bridge.close()
  })

  it.each([['none', 'completed', 1], ['main', 'running', 1], ['other-live', 'running', 2], ['other-wait', 'waiting-input', 2]] as const)('withdraws a previously live guardian while preserving %s evidence', async (remaining, phase, memberCount) => {
    vi.useFakeTimers()
    try {
      const child = new FakeCodexProcess()
      child.turnOverrides.set(child.createdThreadId, { id: 'live-unknown-child', status: 'inProgress', startedAt: 2_000_000_200 })
      const socket = new FakeCodexDesktopSocket()
      const context = loadCodexBridge(child, () => nativeRegistryTextWithUnread([FIXED_THREAD_IDS[3]]), socket, true)
      const baseline = await readInventoryWithFakeTimers({ bridge: context.bridge })
      await vi.advanceTimersByTimeAsync(0)
      const parent = baseline.value.threads.find((row: Record<string, any>) => row.name === '跨端未知')
      const kernel = seedSingleCodexKernelTask(context, baseline, parent)
      const snapshot = (revision: number, source?: string) => socket.push({
        type: 'broadcast', method: 'thread-stream-state-changed', sourceClientId: 'review-owner', version: 11,
        params: { hostId: 'local', conversationId: child.createdThreadId, change: { type: 'snapshot', revision, conversationState: {
          sideConversation: true, forkedFromId: FIXED_THREAD_IDS[3], threadSource: source,
          threadRuntimeStatus: { type: 'active', activeFlags: [] }, requests: [], resumeState: '', hasUnreadTurn: false
        } } }
      })
      snapshot(1)
      await vi.advanceTimersByTimeAsync(0)
      expect(kernel.getLatest().tasks.find((row: Record<string, any>) => row.key === parent.key)).toMatchObject({ phase: 'running', topology: { memberCount: 2 } })
      if (remaining === 'main') child.stdout.emit('data', `${JSON.stringify({ method: 'turn/started', params: { threadId: FIXED_THREAD_IDS[3], turn: { id: 'genuine-main-live', status: 'inProgress', startedAt: 2_000_000_300 } } })}\n`)
      if (remaining.startsWith('other')) {
        const otherId = 'a2345678-1234-4234-8234-123456789abc'
        child.turnOverrides.set(otherId, { id: 'genuine-other-live', status: 'inProgress', startedAt: 2_000_000_300 })
        socket.push({ type: 'broadcast', method: 'thread-stream-state-changed', sourceClientId: 'other-owner', version: 11,
          params: { hostId: 'local', conversationId: otherId, change: { type: 'snapshot', revision: 1, conversationState: {
            sideConversation: true, forkedFromId: FIXED_THREAD_IDS[3], threadSource: 'vscode',
            threadRuntimeStatus: { type: 'active', activeFlags: remaining === 'other-wait' ? ['waitingOnUserInput'] : [] }, requests: [], resumeState: '', hasUnreadTurn: false
          } } }
        })
        await vi.advanceTimersByTimeAsync(0)
      }
      snapshot(2, 'guardian_review')
      await vi.advanceTimersByTimeAsync(0)
      expect(kernel.getLatest().tasks.find((row: Record<string, any>) => row.key === parent.key)).toMatchObject({ phase, topology: { memberCount } })
      const activity = (await context.bridge.readActivitySnapshot()).value.entries.find((row: Record<string, any>) => row.key === parent.key)
      if (remaining === 'none') expect(['idle', 'notLoaded']).toContain(activity.status)
      else expect(activity.status).toBe('active')
      expect(activity.lastTurnStatus).toBe(remaining === 'none' ? 'completed' : 'inProgress')
      context.bridge.close()
    } finally { vi.useRealTimers() }
  })
})

describe('Codex continue backend wiring and Plan write guards', () => {
  async function ready(plan = false, goal?: 'paused' | 'blocked' | 'usageLimited' | 'budgetLimited') {
    const child = new FakeCodexProcess()
    child.supportsDefaultCollaborationMode = plan
    const threadId = FIXED_THREAD_IDS[3]
    if (goal) child.goalStates.set(threadId, { status: goal, updatedAt: 2_000_000_050 })
    else if (!plan) {
      child.interruptedTurnIds.add(threadId)
      child.rolloutTexts.set(threadId, abortedTurn(threadId))
    }
    if (plan) child.rolloutTexts.set(threadId, [
      JSON.stringify({ type: 'event_msg', payload: { type: 'task_started', collaboration_mode_kind: 'plan' } }),
      JSON.stringify({ type: 'event_msg', payload: { type: 'item_completed', item: { type: 'Plan', text: 'private plan body' } } })
    ].join('\n'))
    const context = loadCodexBridge(child)
    const kernel = context.platform.companionKernel
    kernel.attach({ enabled: true, providers: { codex: true, claude: false } })
    await waitForColdInventory(() => expect(kernel.getLatest().complete).toBe(true))
    const row = kernel.getLatest().tasks.find((t: any) => t.displayName === '跨端未知')
    const command = { revision: 'companion-task-command-v1', operationId: 'backend-continue-fixture',
      command: 'continue-task', selector: { key: row.key }, source: 'main', payload: { revisionAt: row.revisionAt } }
    return { child, threadId, context, kernel, row, command }
  }
  it('connects continue-task to the exact native root and publishes running without exposing text', async () => {
    const f = await ready()
    expect(f.row).toMatchObject({ phase: 'stopped', capabilities: { continueTask: true } })
    await expect(f.kernel.dispatchCommand(f.command)).resolves.toMatchObject({ outcome: 'executed' })
    expect(f.child.writes.filter((frame) => frame.method === 'turn/start')).toEqual([
      expect.objectContaining({ params: { threadId: f.threadId,
        input: [{ type: 'text', text: '继续当前任务，从上次中断处接着执行。' }] } })
    ])
    expect(f.kernel.getLatest().tasks.find((t: any) => t.key === f.row.key)).toMatchObject({ phase: 'running' })
    const publicData = JSON.stringify({ snapshot: f.kernel.getLatest(), events: f.context.diagnosticEvents })
    for (const value of [f.threadId, 'private overridden turn body', '继续当前任务，从上次中断处接着执行。']) {
      expect(publicData).not.toContain(value)
    }
    f.context.triggerPluginOut(true)
  })
  it.each(['paused', 'blocked'] as const)('connects native %s Goal activation exactly once', async (status) => {
    const f = await ready(false, status)
    const response = (f.child as any).responseFor.bind(f.child)
    ;(f.child as any).responseFor = (method: string, params: any) => {
      if (method === 'thread/goal/set') {
        f.child.goalStates.set(f.threadId, { status: 'active', updatedAt: 2_100_000_000 })
        return response('thread/goal/get', params)
      }
      return response(method, params)
    }
    expect(f.row.capabilities.continueTask).toBe(true)
    await expect(f.kernel.dispatchCommand(f.command)).resolves.toMatchObject({ outcome: 'executed' })
    expect(f.child.writes.filter((frame) => frame.method === 'thread/goal/set')).toEqual([
      expect.objectContaining({ params: { threadId: f.threadId, status: 'active', origin: 'user' } })
    ])
    expect(f.child.writes.filter((frame) => frame.method === 'turn/start')).toHaveLength(0)
    expect(f.context.native.privateBranchEvidence(f.threadId)?.branches?.[0]).toMatchObject({ goalStatus: 'active' })
    f.context.triggerPluginOut(true)
  })
  it.each(['usageLimited', 'budgetLimited'] as const)('does not advertise or dispatch %s continuation', async (status) => {
    const f = await ready(false, status)
    expect(f.row.capabilities.continueTask).not.toBe(true)
    await expect(f.kernel.dispatchCommand(f.command)).resolves.toMatchObject({ outcome: 'failed' })
    expect(f.child.writes.filter((frame) => ['turn/start', 'thread/goal/set'].includes(frame.method))).toHaveLength(0)
    f.context.triggerPluginOut(true)
  })
  it('maps transport method-not-found to the isolated executor fallback', async () => {
    const f = await ready()
    f.child.unsupportedGoalGet = true
    await expect(f.kernel.dispatchCommand(f.command)).resolves.toMatchObject({ outcome: 'executed' })
    expect(f.child.writes.filter((frame) => frame.method === 'turn/start')).toHaveLength(1)
    f.context.triggerPluginOut(true)
  })
  it.each(['new-turn', 'same-turn-running', 'wrong-thread', 'approval', 'input'])('Plan rejects %s during resume before any start', async (mode) => {
    const f = await ready(true)
    expect(f.row).toMatchObject({
      phase: 'completed', planReady: true, planImplementation: false, unread: false,
      dynamicGroup: 'completed', cycleTier: 'none', capabilities: { executePlan: true }
    })
    const response = (f.child as any).responseFor.bind(f.child)
    ;(f.child as any).responseFor = (method: string, params: any) => {
      const value = response(method, params)
      if (method === 'thread/resume') {
        if (mode === 'new-turn') f.child.turnOverrides.set(f.threadId, { id: 'private-new-turn', status: 'completed', startedAt: 2_100_000_000, completedAt: 2_100_000_001 })
        if (mode === 'same-turn-running') f.child.inProgressTurnIds.add(f.threadId)
        if (mode === 'wrong-thread') value.thread.id = FIXED_THREAD_IDS[1]
        if (mode === 'approval' || mode === 'input') {
          f.child.stdout.emit('data', `${JSON.stringify({ method: 'thread/status/changed', params: {
            threadId: f.threadId, status: { type: 'active', activeFlags: [mode === 'approval' ? 'waitingOnApproval' : 'waitingOnUserInput'] }
          } })}\n`)
        }
      }
      return value
    }
    await expect(f.kernel.dispatch({ action: 'execute-plan', key: f.row.key, planLifecycleRevision: f.row.planLifecycleRevision }))
      .resolves.toMatchObject({ outcome: 'failed', errorCode: 'state-changed' })
    expect(f.child.writes.filter((frame) => frame.method === 'thread/resume')).toHaveLength(1)
    expect(f.child.writes.filter((frame) => frame.method === 'turn/start')).toHaveLength(0)
    f.context.triggerPluginOut(true)
  })
  it.each(['completed', 'failed', 'missing', 'same-id'])('Plan %s start receipt cannot claim success or resend', async (mode) => {
    const f = await ready(true)
    const response = (f.child as any).responseFor.bind(f.child)
    ;(f.child as any).responseFor = (method: string, params: any) => method === 'turn/start'
      ? { turn: { id: mode === 'same-id' ? `turn-${f.threadId}` : 'private-new-turn',
        ...(mode !== 'missing' ? { status: mode === 'same-id' ? 'inProgress' : mode } : {}) } }
      : response(method, params)
    await expect(f.kernel.dispatch({ action: 'execute-plan', key: f.row.key, planLifecycleRevision: f.row.planLifecycleRevision }))
      .resolves.toMatchObject({ outcome: 'indeterminate' })
    expect(f.child.writes.filter((frame) => frame.method === 'turn/start')).toHaveLength(1)
    f.context.triggerPluginOut(true)
  })
  it('Plan malformed start receipt can be confirmed only by a new running turn', async () => {
    const f = await ready(true)
    const response = (f.child as any).responseFor.bind(f.child)
    ;(f.child as any).responseFor = (method: string, params: any) => {
      if (method === 'turn/start') {
        f.child.turnOverrides.set(f.threadId, { id: 'private-confirmed-new-turn', status: 'inProgress', startedAt: 2_100_000_000 })
        return {}
      }
      return response(method, params)
    }
    await expect(f.kernel.dispatch({ action: 'execute-plan', key: f.row.key, planLifecycleRevision: f.row.planLifecycleRevision }))
      .resolves.toMatchObject({ outcome: 'executed' })
    expect(f.child.writes.filter((frame) => frame.method === 'turn/start')).toHaveLength(1)
    f.context.triggerPluginOut(true)
  })
})

describe('Codex continue host capability boundary', () => {
  it('keeps a stopped external Host root non-continuable despite the Codex manifest capability', async () => {
    const child = new FakeCodexProcess()
    const externalId = 'aaaaaaaa-1234-4234-8234-123456789abc'
    const context = loadCodexBridge(child, undefined, null, false, true, null, false, undefined, [{
      threadId: externalId, harnessId: 'grok', status: 'interrupted', cwd: '/tmp/project', title: 'external-continue-fixture'
    }])
    const kernel = context.platform.companionKernel
    kernel.attach({ enabled: true, providers: { codex: true, claude: false } })
    await waitForColdInventory(() => expect(kernel.getLatest().tasks.find((t: any) => t.displayName?.includes('external-continue-fixture')))
      .toMatchObject({ phase: 'stopped' }))
    const row = kernel.getLatest().tasks.find((t: any) => t.displayName?.includes('external-continue-fixture'))
    expect(row.capabilities.continueTask).not.toBe(true)
    await expect(kernel.dispatch({ action: 'continue-task', key: row.key, revisionAt: row.revisionAt }))
      .resolves.toMatchObject({ outcome: 'failed' })
    expect(child.writes.filter((frame) => ['thread/resume', 'turn/start', 'thread/goal/set'].includes(frame.method))).toHaveLength(0)
    context.triggerPluginOut(true)
  })
})

describe('Windows native registry missing pin fields', () => {
  const primaryPath = '/tmp/.codex/.codex-global-state.json'
  const backupPath = `${primaryPath}.bak`
  const pinFields = ['pinned-project-ids', 'pinned-thread-ids']

  function fixture(omitted: string[] = []) {
    const value: Record<string, any> = {
      'local-projects': {
        root: { id: 'root', name: 'Root', rootPaths: ['C:\\Work'] },
        deep: { id: 'deep', name: 'Deep', rootPaths: ['C:\\Work\\Deep'] }
      },
      'project-order': ['deep', 'root'],
      'pinned-project-ids': ['root'],
      'pinned-thread-ids': [FIXED_THREAD_IDS[0]],
      'selected-project': { type: 'local', projectId: 'root' },
      'thread-project-assignments': {
        [FIXED_THREAD_IDS[0]]: { projectId: 'root', futureAssignment: true },
        [FIXED_THREAD_IDS[3]]: { projectId: 'removed' }
      },
      'projectless-thread-ids': [FIXED_THREAD_IDS[1], FIXED_THREAD_IDS[3]],
      futureState: { nested: ['unchanged'], enabled: true }
    }
    for (const field of omitted) delete value[field]
    return value
  }

  function load(readRegistry?: (candidate: string, index: number) => string, fileSystem?: Record<string, unknown>, desktopRunning = () => false) {
    return loadCodexBridge(new FakeCodexProcess(), readRegistry, null, false, true, null, false, undefined, null, {
      platform: 'win32', fileSystem, desktopRunning
    })
  }

  function expectInvalid(operation: () => unknown, field: string) {
    expect(operation).toThrow(expect.objectContaining({
      code: 'protocol-error',
      codexDiagnostic: { stage: 'local-state', field, category: 'invalid-data' }
    }))
  }

  function transaction(value: Record<string, any>, withBackup = true) {
    const originalPrimary = Buffer.from(JSON.stringify(value))
    const originalBackup = Buffer.from(JSON.stringify({ ...fixture(), backupOnly: 'preserve-on-rollback' }))
    const files = new Map<string, Buffer>([[primaryPath, originalPrimary]])
    if (withBackup) files.set(backupPath, originalBackup)
    const modes = new Map([[primaryPath, 0o100600], [backupPath, 0o100640]])
    const descriptors = new Map<number, string>()
    const mutations: Array<{ operation: string; target: string; mode?: number }> = []
    const reads: string[] = []
    let nextDescriptor = 10
    const controls = {
      desktopRunning: false,
      onRead: (_candidate: string) => {},
      onRename: (_source: string, _target: string) => {}
    }
    const fileSystem = {
      existsSync: (candidate: string) => files.has(candidate) || candidate === '/tmp/codex' || candidate === '/tmp/.codex',
      statSync: (candidate: string) => {
        if (candidate === '/tmp/codex') return { isFile: () => true, size: 1 }
        const buffer = files.get(candidate)
        if (!buffer) throw Object.assign(new Error('synthetic missing file'), { code: 'ENOENT' })
        return { isFile: () => true, size: buffer.length, mode: modes.get(candidate) || 0o100600 }
      },
      readFileSync: (candidate: string, encoding?: string) => {
        reads.push(candidate)
        controls.onRead(candidate)
        const buffer = files.get(candidate)
        if (!buffer) throw Object.assign(new Error('synthetic missing file'), { code: 'ENOENT' })
        return encoding ? buffer.toString('utf8') : Buffer.from(buffer)
      },
      openSync: (candidate: string, flags: string, mode?: number) => {
        if (flags === 'wx') {
          if (files.has(candidate)) throw new Error('synthetic file exists')
          files.set(candidate, Buffer.alloc(0))
          modes.set(candidate, mode || 0o100600)
          mutations.push({ operation: 'open', target: candidate, mode })
        } else if (candidate !== '/tmp/.codex' && !files.has(candidate)) {
          throw new Error('synthetic missing descriptor')
        }
        const descriptor = nextDescriptor++
        descriptors.set(descriptor, candidate)
        return descriptor
      },
      writeFileSync: (descriptor: number, data: Buffer) => {
        if (!descriptors.has(descriptor)) throw new Error('synthetic writes require an open descriptor')
        const target = descriptors.get(descriptor)!
        mutations.push({ operation: 'write', target })
        files.set(target, Buffer.from(data))
      },
      fsyncSync: (descriptor: number) => mutations.push({ operation: 'sync', target: descriptors.get(descriptor)! }),
      closeSync: (descriptor: number) => descriptors.delete(descriptor),
      renameSync: (source: string, target: string) => {
        controls.onRename(source, target)
        if (!files.has(source)) throw new Error('synthetic missing temporary file')
        mutations.push({ operation: 'rename', target })
        files.set(target, files.get(source)!)
        files.delete(source)
        modes.set(target, modes.get(source)!)
        modes.delete(source)
      },
      unlinkSync: (target: string) => {
        mutations.push({ operation: 'unlink', target })
        files.delete(target)
      }
    }
    const context = load(undefined, fileSystem, () => controls.desktopRunning)
    const registry = context.native.parseCodexNativeRegistryText(JSON.stringify(value))
    const alias = context.native.codexProjectActionAlias(registry.projectById.get('root'), registry.fingerprint, Date.now())
    return {
      ...context, files, modes, reads, mutations, controls, originalPrimary, originalBackup,
      remove: (fingerprint = registry.fingerprint) => context.native.removeCodexProject(alias, { expectedSourceFingerprint: fingerprint })
    }
  }

  it.each([
    { fields: ['pinned-project-ids'] },
    { fields: ['pinned-thread-ids'] },
    { fields: pinFields }
  ])('defaults only absent pin fields $fields to empty without changing fingerprints', ({ fields }) => {
    const { native } = load()
    const missing = fixture(fields)
    const explicit = { ...missing, ...Object.fromEntries(fields.map((field) => [field, []])) }
    const registry = native.parseCodexNativeRegistryText(JSON.stringify(missing))
    expect(registry.fingerprint).toBe(native.parseCodexNativeRegistryText(JSON.stringify(explicit)).fingerprint)
    expect(registry.projects.map((project: any) => [project.id, project.nativeOrder, project.nativePinnedOrder])).toEqual([
      ['root', 1, fields.includes('pinned-project-ids') ? undefined : 0], ['deep', 0, undefined]
    ])
    expect([...registry.pinnedThreadOrder]).toEqual(fields.includes('pinned-thread-ids') ? [] : [[FIXED_THREAD_IDS[0], 0]])
    expect(Object.keys(missing)).not.toEqual(expect.arrayContaining(fields))
  })

  it.each(pinFields.flatMap((field) => [null, {}, 'private-bad-value', 42, false].map((value) => ({ field, value }))))(
    'rejects present $field = $value with a safe field diagnosis', ({ field, value }) => {
      const { native } = load()
      expectInvalid(() => native.parseCodexNativeRegistryText(JSON.stringify({ ...fixture(), [field]: value })), field)
    }
  )

  it.each(pinFields.flatMap((field) => [
    { field, value: [''] }, { field, value: [null] }, { field, value: Array(100_001).fill('duplicate') }
  ]))('keeps invalid elements and count caps for $field', ({ field, value }) => {
    expectInvalid(() => load().native.parseCodexNativeRegistryText(JSON.stringify({ ...fixture(), [field]: value })), field)
  })

  it.each(['local-projects', 'thread-project-assignments', 'project-order', 'selected-project', 'projectless-thread-ids'])(
    'identifies invalid %s without exposing source data', (field) => {
      expectInvalid(() => load().native.parseCodexNativeRegistryText(JSON.stringify({ ...fixture(), [field]: 123 })), field)
    }
  )

  it('never copies an unrecognized diagnostic field or raw value into an error', () => {
    const { native } = load()
    try {
      native.codexNativeStringList(null, 100, 'private-unknown-field')
      expect.unreachable()
    } catch (error) {
      expect(error).toMatchObject({ code: 'protocol-error' })
      expect((error as any).codexDiagnostic).toEqual({ stage: 'local-state', category: 'invalid-data' })
      expect(JSON.stringify(error)).not.toContain('private-unknown-field')
    }
  })

  it('preserves deduplication order, UUID filtering and Windows assignment precedence', () => {
    const value = fixture()
    value['project-order'] = ['deep', 'deep', 'root']
    value['pinned-project-ids'] = ['deep', 'deep', 'root']
    value['pinned-thread-ids'] = [FIXED_THREAD_IDS[2], 'not-a-uuid', FIXED_THREAD_IDS[2], FIXED_THREAD_IDS[0]]
    const { native } = load()
    const registry = native.parseCodexNativeRegistryText(JSON.stringify(value))
    expect([...registry.pinnedThreadOrder]).toEqual([[FIXED_THREAD_IDS[2], 0], [FIXED_THREAD_IDS[0], 1]])
    expect(registry.projects.map((project: any) => [project.roots, project.nativeOrder, project.nativePinnedOrder])).toEqual([
      [['c:\\work'], 1, 1], [['c:\\work\\deep'], 0, 0]
    ])
    const projectFor = (index: number, cwd = 'C:\\WORK\\Deep\\Task') => native.codexThreadNativeProject({ id: FIXED_THREAD_IDS[index], cwd }, registry)
    expect(projectFor(0)).toMatchObject({ reason: 'assignment', project: { id: 'root' } })
    expect(projectFor(1)).toMatchObject({ reason: 'projectless', project: { kind: 'chats' } })
    expect(projectFor(2)).toMatchObject({ reason: 'cwd', project: { id: 'deep' } })
    expect(projectFor(3)).toBeNull()
    expect(projectFor(4, 'C:\\Work-other')).toBeNull()
  })

  it.each(['local-projects', 'thread-project-assignments', 'project-order', 'projectless-thread-ids'])(
    'continues to reject missing required %s', (field) => {
      expectInvalid(() => load().native.parseCodexNativeRegistryText(JSON.stringify(fixture([field]))), field)
    }
  )

  it.each([['project-id'], ['assignment-id'], ['duplicate-root']])('keeps project and assignment validation for %s', (kind) => {
    const value = fixture(pinFields)
    if (kind === 'project-id') value['local-projects'].root.id = 'different'
    if (kind === 'assignment-id') value['thread-project-assignments']['not-a-uuid'] = { projectId: 'root' }
    if (kind === 'duplicate-root') value['local-projects'].deep.rootPaths = ['c:\\WORK\\']
    expectInvalid(() => load().native.parseCodexNativeRegistryText(JSON.stringify(value)), kind === 'assignment-id' ? 'thread-project-assignments' : 'local-projects')
  })

  it('accepts a missing-pin primary before an older pinned backup and keeps the raw primary unchanged', () => {
    const primary = JSON.stringify(fixture(pinFields))
    const backup = JSON.stringify(fixture())
    const context = load((candidate) => candidate === primaryPath ? primary : backup)
    const registry = context.native.readCodexNativeRegistry()
    expect([...registry.pinnedThreadOrder]).toEqual([])
    expect(registry.projects.every((project: any) => project.nativePinnedOrder === undefined)).toBe(true)
    expect(context.registryReads).toEqual([primaryPath])
    const state = context.native.readCodexNativePrimaryState()
    expect(state.buffer.toString('utf8')).toBe(primary)
    expect(state.value).toEqual(fixture(pinFields))
    expect(state.registry.fingerprint).toBe(registry.fingerprint)
    expect(context.registryReads).toEqual([primaryPath, primaryPath])
  })

  it.each(['malformed', 'invalid-pin', 'unreadable'])('uses backup only after a %s primary fails', (kind) => {
    const backup = JSON.stringify(fixture(pinFields))
    const context = load((candidate) => {
      if (candidate === backupPath) return backup
      if (kind === 'unreadable') throw Object.assign(new Error('synthetic inaccessible'), { code: 'EACCES' })
      return kind === 'malformed' ? '{' : JSON.stringify({ ...fixture(), 'pinned-thread-ids': null })
    })
    expect([...context.native.readCodexNativeRegistry({ includeThreadPins: true }).pinnedThreadOrder]).toEqual([])
    expect(context.registryReads).toEqual([primaryPath, backupPath])
  })

  it('throws when both copies fail and never substitutes an empty registry', () => {
    const context = load((candidate) => JSON.stringify({ ...fixture(), [candidate === primaryPath ? 'pinned-project-ids' : 'pinned-thread-ids']: null }))
    expectInvalid(() => context.native.readCodexNativeRegistry({ includeThreadPins: true }), 'pinned-thread-ids')
    expect(context.registryReads).toEqual([primaryPath, backupPath])
  })

  it('keeps project reads and action identity independent of the thread pin mirror', () => {
    const valid = fixture()
    const changed = { ...valid, 'pinned-thread-ids': [FIXED_THREAD_IDS[1]] }
    const invalid = { ...valid, 'pinned-thread-ids': null }
    const context = load((candidate) => JSON.stringify(candidate === primaryPath ? invalid : valid))
    const read = context.native.readCodexNativeRegistry()
    expect(read.fingerprint).toBe(context.native.parseCodexNativeRegistryText(JSON.stringify(changed)).fingerprint)
    expect([...read.pinnedThreadOrder]).toEqual([])
    expect(context.registryReads).toEqual([primaryPath])
  })

  it('keeps primary-state reads strict and never takes a valid backup', () => {
    const context = load((candidate) => JSON.stringify(candidate === primaryPath ? { ...fixture(), 'pinned-project-ids': null } : fixture()))
    expectInvalid(() => context.native.readCodexNativePrimaryState(), 'pinned-project-ids')
    expect(context.registryReads).toEqual([primaryPath])
  })

  it.each([{ fields: ['pinned-project-ids'] }, { fields: pinFields }])('refuses removal without the project pin field $fields and performs no writes', async ({ fields }) => {
    const context = transaction(fixture(fields))
    await expect(context.remove()).resolves.toMatchObject({ status: 'unsupported-schema' })
    expect(context.files.get(primaryPath)).toEqual(context.originalPrimary)
    expect(context.files.get(backupPath)).toEqual(context.originalBackup)
    expect(context.mutations).toEqual([])
  })

  it.each([true, false])('removes with a missing thread pin field, verifies both copies and preserves unknown fields (backup=%s)', async (withBackup) => {
    const original = fixture(['pinned-thread-ids'])
    const context = transaction(original, withBackup)
    await expect(context.remove()).resolves.toMatchObject({ status: 'verified' })
    const expected = {
      ...original,
      'local-projects': { deep: original['local-projects'].deep },
      'project-order': ['deep'],
      'pinned-project-ids': [],
      'selected-project': null
    }
    expect(JSON.parse(context.files.get(primaryPath)!.toString())).toEqual(expected)
    expect(context.files.get(primaryPath)).toEqual(context.files.get(backupPath))
    expect(expected).not.toHaveProperty('pinned-thread-ids')
    expect(context.mutations.filter((entry) => entry.operation === 'rename').map((entry) => entry.target)).toEqual([backupPath, primaryPath])
    expect(context.mutations.filter((entry) => entry.operation === 'sync')).toHaveLength(3)
    expect(context.modes.get(primaryPath)).toBe(0o100600)
    expect(context.modes.get(backupPath)).toBe(withBackup ? 0o100640 : 0o100600)
    expect(context.reads.slice(-2)).toEqual([primaryPath, backupPath])
    expect([...context.files.keys()].sort()).toEqual([primaryPath, backupPath].sort())
    await expect(context.remove()).resolves.toMatchObject({ status: 'stale-source' })
  })

  it('rejects a changed fingerprint before preparing any writes', async () => {
    const context = transaction(fixture(['pinned-thread-ids']))
    await expect(context.remove('0'.repeat(64))).resolves.toMatchObject({ status: 'stale-source' })
    expect(context.mutations).toEqual([])
  })

  it('detects concurrent raw state changes before creating temporary files', async () => {
    const context = transaction(fixture(['pinned-thread-ids']))
    const concurrent = Buffer.from(JSON.stringify({ ...fixture(['pinned-thread-ids']), futureState: { concurrent: true } }))
    let primaryReads = 0
    context.controls.onRead = (candidate) => {
      if (candidate === primaryPath && ++primaryReads === 2) context.files.set(primaryPath, concurrent)
    }
    await expect(context.remove()).resolves.toMatchObject({ status: 'stale-source' })
    expect(context.files.get(primaryPath)).toEqual(concurrent)
    expect(context.files.get(backupPath)).toEqual(context.originalBackup)
    expect(context.mutations).toEqual([])
  })

  it('cleans temporary files if Codex starts between preparation and commit', async () => {
    const context = transaction(fixture(['pinned-thread-ids']))
    context.controls.onRead = (candidate) => {
      if (candidate === backupPath) context.controls.desktopRunning = true
    }
    await expect(context.remove()).resolves.toMatchObject({ status: 'codex-running' })
    expect(context.files.get(primaryPath)).toEqual(context.originalPrimary)
    expect(context.files.get(backupPath)).toEqual(context.originalBackup)
    expect(context.mutations.filter((entry) => entry.operation === 'rename')).toEqual([])
    expect(context.mutations.filter((entry) => entry.operation === 'unlink')).toHaveLength(2)
    expect(context.files.size).toBe(2)
  })

  it.each([true, false])('rolls back both originals after a primary rename failure (backup=%s)', async (withBackup) => {
    const context = transaction(fixture(['pinned-thread-ids']), withBackup)
    let failed = false
    context.controls.onRename = (_source, target) => {
      if (target === primaryPath && !failed) {
        failed = true
        throw new Error('synthetic primary rename failure')
      }
    }
    await expect(context.remove()).resolves.toMatchObject({ status: 'write-failed' })
    expect(failed).toBe(true)
    expect(context.files.get(primaryPath)).toEqual(context.originalPrimary)
    expect(context.files.get(backupPath)).toEqual(withBackup ? context.originalBackup : undefined)
    expect(context.files.size).toBe(withBackup ? 2 : 1)
  })

  it('rolls back after read-back detects a changed unknown field', async () => {
    const context = transaction(fixture(['pinned-thread-ids']))
    let committed = false
    let corrupted = false
    context.controls.onRename = (_source, target) => { if (target === primaryPath) committed = true }
    context.controls.onRead = (candidate) => {
      if (candidate === primaryPath && committed && !corrupted) {
        corrupted = true
        const value = JSON.parse(context.files.get(primaryPath)!.toString())
        context.files.set(primaryPath, Buffer.from(JSON.stringify({ ...value, futureState: 'changed-after-write' })))
      }
    }
    await expect(context.remove()).resolves.toMatchObject({ status: 'write-failed' })
    expect(corrupted).toBe(true)
    expect(context.files.get(primaryPath)).toEqual(context.originalPrimary)
    expect(context.files.get(backupPath)).toEqual(context.originalBackup)
    expect(context.files.size).toBe(2)
  })
})

describe('native registry diagnostic consumer integration', () => {
  const privateValue = 'private-registry-diagnostic-sentinel'
  const request = { includeQuota: false, includeConfig: false, includeThreads: true }
  const providers = { codex: true, claude: false, cursor: false, orca: false }
  const diagnostic = (field: string) => ({ stage: 'local-state', field, source: 'backup', category: 'invalid-data' })
  const coldEvents = (context: ReturnType<typeof loadCodexBridge>) => context.diagnosticEvents.filter((entry: any) => entry.event === 'cold-preflight-v7')

  function failedRegistry(candidate: string, backupField: string) {
    return JSON.stringify({
      ...JSON.parse(nativeRegistryText()),
      [candidate.endsWith('.bak') ? backupField : 'pinned-project-ids']: { privateValue }
    })
  }

  it.each([
    { fields: ['pinned-project-ids'] },
    { fields: ['pinned-thread-ids'] },
    { fields: ['pinned-project-ids', 'pinned-thread-ids'] }
  ])('keeps the full snapshot inventory when primary pin fields $fields are absent', async ({ fields }) => {
    const value = JSON.parse(nativeRegistryText())
    for (const field of fields) delete value[field]
    const primary = JSON.stringify(value)
    const context = loadCodexBridge(new FakeCodexProcess(), (candidate) => candidate.endsWith('.bak') ? nativeRegistryText() : primary)
    try {
      const result = await context.bridge.readSnapshot(request)
      expect(result).toMatchObject({ ok: true, value: { completeness: 'verified', rawSourceCount: 5, eligibleSourceCount: 5 } })
      expect(result.value.threads).toHaveLength(5)
      expect(result.value.projects.find((project: any) => project.name === 'Test Project')).toMatchObject({
        nativePinned: !fields.includes('pinned-project-ids')
      })
      // The native pin observer reads the primary mirror independently of inventory.
      const pins = context.native.readCodexNativePrimaryState().registry.pinnedThreadOrder
      expect([...pins]).toEqual(fields.includes('pinned-thread-ids') ? [] : [[FIXED_THREAD_IDS[0], 0]])
      for (const thread of result.value.threads) {
        expect(thread).not.toHaveProperty('nativePinLane')
        expect(thread).not.toHaveProperty('nativePinned')
        expect(thread).not.toHaveProperty('nativePinnedOrder')
      }
      expect(result.value.sourceFingerprint).toBe(context.native.parseCodexNativeRegistryText(primary).fingerprint)
    } finally {
      context.triggerPluginOut(true)
    }
  })

  it.each(['pinned-project-ids', 'project-order'])('reports the backup %s failure on the public snapshot error', async (field) => {
    const context = loadCodexBridge(new FakeCodexProcess(), (candidate) => failedRegistry(candidate, field))
    try {
      const result = await context.bridge.readSnapshot(request)
      expect(result).toMatchObject({
        ok: false,
        error: { code: 'protocol-error', message: 'Codex 本地状态读取或解析失败', diagnostic: diagnostic(field) }
      })
      expect(JSON.stringify(result)).not.toContain(privateValue)
      expect(JSON.stringify(context.diagnosticEvents)).not.toContain(privateValue)
    } finally {
      context.triggerPluginOut(true)
    }
  })

  it.each(['pinned-project-ids', 'project-order'])('keeps a failed %s provider unavailable and unprojected at generation zero', async (field) => {
    const context = loadCodexBridge(new FakeCodexProcess(), (candidate) => failedRegistry(candidate, field))
    try {
      const draft = await context.native.preflightTaskPackageV7({ providers })
      expect(draft.providerHealth.codex).toEqual({ status: 'unavailable', generation: 0, errorCode: 'codex-task-preflight-failed' })
      expect(draft.sourceGenerations.codex).toBe(0)
      expect(Object.values(draft.sourceLaneGenerations.codex).every((generation) => generation === 0)).toBe(true)
      expect(draft.evidenceBatches.codex.nodes).toEqual([])
      expect(coldEvents(context)).toHaveLength(1)
      expect(coldEvents(context)[0]).toMatchObject({
        outcome: 'failed', count: 0,
        details: { providerResults: { codex: {
          health: 'unavailable', projection: 'not-run', empty: 'not-evaluated', diagnostic: diagnostic(field)
        } } }
      })
      expect(JSON.stringify(context.diagnosticEvents)).not.toContain(privateValue)
    } finally {
      context.triggerPluginOut(true)
    }
  })

  it('distinguishes a healthy projected empty inventory from an unavailable provider', async () => {
    const child = new FakeCodexProcess()
    for (const threadId of FIXED_THREAD_IDS) child.omittedIds.add(threadId)
    const value = JSON.parse(nativeRegistryText())
    delete value['pinned-project-ids']
    delete value['pinned-thread-ids']
    const context = loadCodexBridge(child, () => JSON.stringify(value))
    try {
      const draft = await context.native.preflightTaskPackageV7({ providers })
      expect(draft.providerHealth.codex).toMatchObject({ status: 'ready', generation: expect.any(Number), errorCode: '' })
      expect(draft.providerHealth.codex.generation).toBeGreaterThan(0)
      expect(draft.sourceGenerations.codex).toBeGreaterThan(0)
      expect(draft.evidenceBatches.codex.nodes).toEqual([])
      expect(coldEvents(context)).toHaveLength(1)
      expect(coldEvents(context)[0]).toMatchObject({
        outcome: 'accepted', count: 0,
        details: { providerResults: { codex: { health: 'ready', projection: 'completed', empty: 'healthy-empty' } } }
      })
    } finally {
      context.triggerPluginOut(true)
    }
  })

  it('logs projection failure and preserves the last accepted Kernel package', async () => {
    const context = loadCodexBridge(new FakeCodexProcess())
    let previous: ((...args: any[]) => any) | undefined
    try {
      const snapshot = await context.bridge.readSnapshot(request)
      expect(snapshot.ok).toBe(true)
      seedSingleCodexKernelTask(context, snapshot, snapshot.value.threads[0])
      const kernel = context.platform.companionKernel
      const cache = { provider: 'codex', epoch: kernel.providerEpoch('codex') }
      const healthy = await context.native.preflightTaskPackageV7({ providers })
      expect(healthy.providerHealth.codex.status).toBe('ready')
      expect(kernel.publishEvidence(healthy, cache)).toBeTruthy()
      expect(kernel.isProviderCached('codex')).toBe(true)
      const before = kernel.getPackage()
      expect(before.tasks.length).toBeGreaterThan(0)
      previous = context.native.replaceCodexEvidence(() => { throw new Error(privateValue) })
      const draft = await context.native.preflightTaskPackageV7({ providers })
      expect(draft.providerHealth.codex).toEqual({ status: 'degraded', generation: 0, errorCode: 'codex-evidence-projection-failed' })
      expect(draft.sourceGenerations.codex).toBe(0)
      expect(Object.values(draft.sourceLaneGenerations.codex).every((n) => n === 0)).toBe(true)
      expect(draft.evidenceBatches.codex.nodes).toEqual([])
      expect(JSON.stringify(draft)).not.toContain(privateValue)
      expect(kernel.getPackage()).toBe(before)
      expect(kernel.getPackage().packageRevision).toBe(before.packageRevision)
      const failed = coldEvents(context).at(-1)
      expect(failed).toMatchObject({
        outcome: 'failed',
        details: {
          diagnostic: { stage: 'task-projection', category: 'projection-failed' },
          providerResults: { codex: { health: 'degraded', projection: 'failed', empty: 'not-evaluated' } }
        }
      })
      expect(JSON.stringify(context.diagnosticEvents)).not.toContain(privateValue)
      expect(kernel.publishEvidence(draft, cache)).toBeTruthy()
      expect(kernel.isProviderCached('codex')).toBe(true)
      expect(kernel.getPackage().tasks.map((t: any) => t.key)).toEqual(before.tasks.map((t: any) => t.key))
    } finally {
      if (previous) context.native.replaceCodexEvidence(previous)
      context.triggerPluginOut(true)
    }
  })

  it('identifies an app-server request failure independently of local-state parsing', async () => {
    const context = loadCodexBridge(new FakeCodexProcess(true))
    try {
      await expect(context.bridge.readSnapshot(request)).resolves.toMatchObject({
        ok: false,
        error: { code: 'protocol-error', diagnostic: { stage: 'app-server', category: 'request-failed' } }
      })
    } finally {
      context.triggerPluginOut(true)
    }
  })

  it('rejects malformed backup thread pins only for explicit mirror reads and retains project inventory', async () => {
    const field = 'pinned-thread-ids'
    const context = loadCodexBridge(new FakeCodexProcess(), (candidate) => failedRegistry(candidate, field))
    try {
      expect(() => context.native.readCodexNativeRegistry({ includeThreadPins: true })).toThrow(expect.objectContaining({
        code: 'protocol-error', codexDiagnostic: { stage: 'local-state', field, category: 'invalid-data' }
      }))
      const primary = '/tmp/.codex/.codex-global-state.json'
      expect(context.registryReads).toEqual([primary, `${primary}.bak`])
      const result = await context.bridge.readSnapshot(request)
      expect(result).toMatchObject({ ok: true, value: { completeness: 'verified', rawSourceCount: 5, eligibleSourceCount: 5 } })
      expect(result.value.threads).toHaveLength(5)
      expect(result.value.sourceFingerprint).toBe(context.native.parseCodexNativeRegistryText(nativeRegistryText()).fingerprint)
      const draft = await context.native.preflightTaskPackageV7({ providers })
      expect(draft.providerHealth.codex).toMatchObject({ status: 'ready', errorCode: '' })
      expect(draft.sourceGenerations.codex).toBeGreaterThan(0)
      expect(draft.evidenceBatches.codex.nodes).toHaveLength(5)
      expect(coldEvents(context).at(-1)).toMatchObject({
        outcome: 'accepted', details: { providerResults: { codex: { health: 'ready', projection: 'completed', empty: 'nonempty' } } }
      })
      for (const value of [result, draft, context.diagnosticEvents]) expect(JSON.stringify(value)).not.toContain(privateValue)
    } finally {
      context.triggerPluginOut(true)
    }
  })
})

describe('Codex fallback live sequence bridge', () => {
  async function fallbackContext() {
    const context = loadCodexBridge(new FakeCodexProcess())
    const snapshot = await context.bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })
    const project = context.native.replaceCodexEvidence(() => { throw new Error('unused test replacement') })
    context.native.replaceCodexEvidence(project)
    const task = {
      ...snapshot.value.threads[0], key: 'ed'.repeat(16), status: 'active',
      activeFlags: ['waitingOnUserInput'], statusAuthority: 'app-server-live', activityEvidence: 'activity-event',
      lastTurnStatus: 'inProgress', lastTurnStartedAt: 1_790_000_000_000, lastTurnCompletedAt: undefined,
      activeEvidenceSequence: context.native.nextLiveEvidenceSequence(),
      waitingSince: 1_790_000_001_000, activityRevision: 1_790_000_002_000
    }
    seedSingleCodexKernelTask(context, snapshot, task)
    let generation = Number(context.platform.companionKernel.getPackage().sourceLaneGenerations.codex.activity) + 1
    const publish = (entries: any[], extra: Record<string, any> = {}) => context.native.applyCodexActivityToCompanionKernel({
      generation: generation++, receivedAt: 1_790_000_003_000, inventoryChanged: false, entries, ...extra
    })
    const current = () => context.platform.companionKernel.getPackage().tasks.find((value: any) => value.key === task.key)
    const openCount = () => context.platform.companionKernel.diagnostics().openInteractionCount
    return { context, task, project, publish, current, openCount }
  }

  it('uses a stable live-counter interaction when poll timestamps advance', async () => {
    const { context, task, project } = await fallbackContext()
    try {
      const first = project(task)
      const repeated = project({ ...task, activityRevision: task.activityRevision + 1_000 })
      expect(first.interactions).toHaveLength(1)
      expect(first.interactions[0].sequence).toBeLessThan(1_000_000)
      expect(first.interactions[0].requestSetRevision).toBe(first.interactions[0].sequence)
      expect(repeated.interactions).toEqual(first.interactions)
      expect(repeated.maxima.interaction).toBe(first.interactions[0].sequence)
    } finally {
      context.triggerPluginOut(true)
    }
  })

  it('reproduces the legacy millisecond wait surviving a low-counter complete native set', async () => {
    const { context, task, publish, current, openCount } = await fallbackContext()
    try {
      const observation = context.native.codexObservationForThread(task)
      const legacy = context.native.syntheticInteractionBundle({
        provider: 'codex', taskKey: task.key, branchRef: 'root', kind: observation.interactionKind,
        sequence: observation.interactionSequence, turnEpoch: observation.turnStartedAt,
        requestSetRevision: observation.interactionSequence, exact: true, complete: false
      })
      expect(legacy.interactions[0].sequence).toBeGreaterThanOrEqual(task.waitingSince)
      publish([], legacy)
      expect(current().phase).toBe('waiting-input')
      const revision = context.native.nextLiveEvidenceSequence()
      publish([], { interactionSets: [{
        revision: 'companion-interaction-evidence-v1', provider: 'codex',
        taskKey: task.key, requestSetRevision: revision, complete: true
      }] })
      expect(revision).toBeLessThan(legacy.interactions[0].sequence)
      expect(current().phase).toBe('waiting-input')
      expect(openCount()).toBe(1)
    } finally {
      context.triggerPluginOut(true)
    }
  })

  it('lets a complete low-counter native empty set close fallback waiting in Kernel', async () => {
    const { context, task, publish, current, openCount } = await fallbackContext()
    try {
      expect(publish([task])).toBe(true)
      expect(current().phase).toBe('waiting-input')
      expect(openCount()).toBe(1)
      const revision = context.native.nextLiveEvidenceSequence()
      expect(revision).toBeLessThan(task.waitingSince)
      expect(publish([], { interactionSets: [{
        revision: 'companion-interaction-evidence-v1', provider: 'codex',
        taskKey: task.key, requestSetRevision: revision, complete: true
      }] })).toBe(true)
      expect(openCount()).toBe(0)
      expect(current().phase).not.toBe('waiting-input')
      publish([task])
      expect(openCount()).toBe(0)
    } finally {
      context.triggerPluginOut(true)
    }
  })

  it('retains unknown waiting until an exact newer running event closes it', async () => {
    const { context, task, publish, current, openCount } = await fallbackContext()
    try {
      publish([task])
      expect(current().phase).toBe('waiting-input')
      expect(openCount()).toBe(1)
      publish([{ ...task, status: 'notLoaded', activeFlags: [], activeEvidenceSequence: 0, activityRevision: 0,
        lastTurnStatus: undefined, activityEvidence: 'initial-snapshot', statusAuthority: 'connector' }])
      expect(current().phase).toBe('waiting-input')
      expect(openCount()).toBe(1)
      publish([{ ...task, activeFlags: [], activeEvidenceSequence: 0, activityRevision: task.activityRevision + 500 }])
      expect(current().phase).toBe('waiting-input')
      expect(openCount()).toBe(1)
      publish([{ ...task, activeFlags: [], activeEvidenceSequence: context.native.nextLiveEvidenceSequence(),
        waitingSince: undefined, activityRevision: task.activityRevision + 1_000 }])
      expect(current().phase).toBe('running')
      expect(openCount()).toBe(0)
    } finally {
      context.triggerPluginOut(true)
    }
  })
})

describe('stopped window host admission and defaults', () => {
  it.each([['interrupted', 'stopped'], ['completed', 'completed']] as const)('admits old %s inventory without bypassing unrelated phase windows', async (status, phase) => {
    const child = new FakeCodexProcess()
    child.statusOverrides.set(FIXED_THREAD_IDS[1], 'idle')
    const id = FIXED_THREAD_IDS[3]
    child.archiveThreadRecency = 1_600_000_100
    child.turnOverrides.set(id, { id: 'old-turn-fixture', status, startedAt: 1_600_000_000, completedAt: 1_600_000_100 })
    if (status === 'interrupted') child.rolloutTexts.set(id, JSON.stringify({
      type: 'event_msg', timestamp: new Date(1_600_000_100_000).toISOString(),
      payload: { type: 'turn_aborted', turn_id: 'old-turn-fixture', started_at: 1_600_000_000 }
    }))
    const response = (child as any).responseFor.bind(child)
    ;(child as any).responseFor = (method: string, params: any) => {
      const value = response(method, params)
      if (method === 'thread/list') value.data = value.data.map((row: any) => row.id === id ? { ...row, recencyAt: 1_600_000_100 } : row)
      return value
    }
    const context = loadCodexBridge(child, () => nativeRegistryTextWithUnread([]))
    const kernel = context.platform.companionKernel
    kernel.attach({ enabled: true, providers: { codex: true, claude: false }, dynamicTaskWindowHours: 72 })
    await waitForColdInventory(() => expect(kernel.getLatest().complete).toBe(true))
    const row = kernel.getLatest().tasks.find((t: any) => t.displayName === '跨端未知')
    expect(row).toMatchObject({ phase, dynamicEligible: false, dynamicGroup: phase === 'stopped' ? 'stopped' : 'none',
      cycleTier: phase === 'stopped' ? 'unread' : 'none' })
    if (phase === 'stopped') expect(kernel.getLatest().views.cycleKeys).toContain(row.key)
    else expect(kernel.getLatest().views.cycleKeys).not.toContain(row.key)
    expect(child.writes.some((frame) => ['thread/resume', 'turn/start', 'thread/goal/set'].includes(frame.method))).toBe(false)
    context.triggerPluginOut(true)
  })
  it.each([[undefined, 168], [72, 72], [1, 1], [1000, 720]])('uses saved hours %s with fallback one week and unchanged cap', (hours, expected) => {
    const context = loadCodexBridge(new FakeCodexProcess(), undefined, null, false, true, null, false, { values: new Map() })
    context.platform.storage.setState({ codex: { settings: { timeWindowDays: 30, dynamicTaskWindowHours: hours } } })
    expect(context.taskConfiguration().dynamicTaskWindowHours).toBe(expected)
    context.triggerPluginOut(true)
  })

  it('keeps inventory partial when the independent relation index is unavailable', async () => {
    const context = loadCodexBridge(new FakeCodexProcess(), undefined, null, false, true, null, false, undefined, null, {
      sideInventory: null
    })
    try {
      const result = await context.bridge.readSnapshot({ includeQuota: false, includeConfig: false, includeThreads: true })
      expect(result).toMatchObject({ ok: true, value: { membershipComplete: false, completeness: 'partial' } })
      expect(result.value.threads).toHaveLength(5)
    } finally {
      context.triggerPluginOut(true)
    }
  })
})

describe('Interaction projection replay', () => {
  const root = FIXED_THREAD_IDS[1]
  const side = 'a2345678-1234-4234-8234-123456789abc'
  const start = 2_000_000_100_000
  const question = { id: 'slot-pair', type: 'agentMessage', questions: [{}, {}] }
  const work = { id: 'next-work', type: 'commandExecution' }
  const approval = { requestId: 'approve', method: 'item/permissions/requestApproval', type: 'permissions' }
  const input = { requestId: 'blocking', method: 'item/tool/requestUserInput', type: 'userInput' }
  const answer = (slot: number) => ({
    id: 'reply-' + slot, type: 'userMessage', content: [{ type: 'text', text:
      '<send_user_message_question_reply>' + JSON.stringify({
        questionItemId: JSON.stringify(['request_user_input_async', question.id, slot]), question: 'q', answer: 'a'
      }) + '</send_user_message_question_reply>' }]
  })

  async function replay(completed = false) {
    vi.useFakeTimers()
    const { projectCompanionTaskSnapshot } = await import('../../src/domain/companionTaskPackage')
    const child = new FakeCodexProcess()
    const socket = new FakeCodexDesktopSocket()
    socket.waitingInputSnapshotThreadIds.clear()
    socket.unreadSnapshotThreadIds.clear()
    child.threadSources.set(root, 'user')
    child.statusOverrides.set(root, completed ? 'idle' : 'active')
    child.turnOverrides.set(root, { id: 'turn-' + root, startedAt: start / 1000,
      status: completed ? 'completed' : 'inProgress', ...(completed ? { completedAt: start / 1000 + 5 } : {}) })
    const context = loadCodexBridge(child, () => nativeRegistryTextWithUnread([]), socket, true)
    const baseline = await readInventoryWithFakeTimers(context)
    const task = baseline.value.threads[1]
    const kernel = context.platform.companionKernel
    kernel.attach({ enabled: true, providers: { codex: true, claude: false, cursor: false } })
    await vi.advanceTimersByTimeAsync(2)
    const key = task.key
    socket.streamOwnerConnected = false
    let revision = 10
    const send = async (items: unknown[], requests: unknown[] = [], member = root,
      status = completed ? 'completed' : 'inProgress', turnId = 'turn-' + member, at = start,
      options: { revision?: number, itemsView?: string, canonical?: Record<string, unknown> } = {}) => {
      const turn = { turnId, turnStartedAtMs: at, status, itemsView: options.itemsView ?? 'full', items }
      socket.push({ type: 'broadcast', method: 'thread-stream-state-changed', sourceClientId: 'codex-desktop-owner', version: 11,
        params: { hostId: 'local', conversationId: member, change: { type: 'snapshot', revision: options.revision ?? ++revision, conversationState: {
          ...(member === side ? { sideConversation: true, forkedFromId: root } : { threadSource: 'user' }),
          threadRuntimeStatus: { type: status === 'inProgress' ? 'active' : 'idle', activeFlags: [] },
          hasUnreadTurn: false, requests, turns: [turn],
          turnHistory: { kind: 'canonical', history: {
            islands: [{ newerBoundary: { status: 'exhausted' }, entries: [{ value: 'current' }] }],
            entitiesByKey: { current: options.canonical ?? turn }
          } }
        } } } })
      await vi.advanceTimersByTimeAsync(1)
    }
    const patchRequests = async (baseRevision: number, revision: number, requests: unknown[]) => {
      socket.push({ type: 'broadcast', method: 'thread-stream-state-changed', sourceClientId: 'codex-desktop-owner', version: 11,
        params: { hostId: 'local', conversationId: root, change: { type: 'patches', baseRevision, revision,
          patches: [{ op: 'replace', path: ['requests'], value: requests }]
        } } })
      await vi.advanceTimersByTimeAsync(1)
    }
    const notify = async (method: string, params: Record<string, unknown>) => {
      child.stdout.emit('data', JSON.stringify({ method, params: { threadId: root, ...params } }) + '\n')
      await vi.advanceTimersByTimeAsync(1)
    }
    const startSecond = async () => {
      const turn = { id: 'second', status: 'inProgress' as const, startedAt: start / 1000 + 20 }
      child.statusOverrides.set(root, 'active')
      child.turnOverrides.set(root, turn)
      await notify('turn/started', { turn })
    }
    const view = () => {
      const pkg = kernel.getPackage()
      const row = pkg.tasks.find((entry: any) => entry.key === key)
      const members = kernel.getCodexDiagnosticMembers(pkg).get(key)
      const projected = projectCompanionTaskSnapshot(pkg)
      const main = projected.conversations.all.find(entry => entry.key === key)
      const floating = projected.dynamic.tasks.find(entry => entry.key === key)
      return { row, members, main, floating, pkg, projected }
    }
    if (!completed) await notify('turn/started', { turn: { id: 'turn-' + root, startedAt: start / 1000, status: 'inProgress' } })
    const flags = async () => (await context.bridge.readActivitySnapshot()).value.entries
      .find((entry: { key: string }) => entry.key === key)?.activeFlags
    const check = (phase: string, open: number, pending = false) => {
      const { row, members, pkg, main, floating, projected } = view()
      const needsReply = pending || phase.startsWith('waiting-')
      expect(row.phase).toBe(phase)
      expect(Boolean(row.pendingReply)).toBe(pending)
      expect(members.reduce((total: number, member: { openRequestRefs: string[] }) =>
        total + member.openRequestRefs.length, 0)).toBe(open)
      expect(pkg.tasks.some((entry: { key: string }) => entry.key.startsWith('codex-child:'))).toBe(false)
      expect(pkg.views.attentionKeys.input.filter((id: string) => id === key)).toHaveLength(Number(needsReply))
      expect(pkg.views.counts).toMatchObject({ input: Number(needsReply), active: Number(phase === 'running') })
      expect(projected.dynamic.compactCounts).toEqual(pkg.views.counts)
      for (const card of [main, floating]) {
        expect(card?.companionPhase).toBe(phase)
        expect(Boolean(card?.pendingReply)).toBe(pending)
      }
    }
    return { send, patchRequests, notify, startSecond, view, check, flags, close: () => context.triggerPluginOut(true) }
  }

  it('keeps both slots during execution and resolves approval, blocking input and each slot independently', async () => {
    const f = await replay()
    try {
      await f.send([question, work])
      f.check('running', 2, true)
      await f.send([question, work], [approval, input])
      expect(await f.flags()).toEqual(expect.arrayContaining(['waitingOnApproval', 'waitingOnUserInput']))
      f.check('waiting-approval', 4)
      await f.notify('serverRequest/resolved', { requestId: approval.requestId })
      f.check('waiting-input', 3)
      await f.notify('serverRequest/resolved', { requestId: input.requestId })
      f.check('running', 2, true)
      await f.notify('turn/completed', { turn: { id: 'turn-' + root, status: 'completed',
        startedAt: start / 1000, completedAt: start / 1000 + 5 } })
      f.check('waiting-input', 2)
      await f.send([question, work, answer(1)], [], root, 'completed')
      f.check('waiting-input', 1)
      await f.send([question, work, answer(1), answer(0)], [], root, 'completed')
      f.check('completed', 0)
      await f.send([question, work], [], root, 'completed')
      f.check('completed', 0)
    } finally { f.close() }
  })

  it('keeps one root for Side questions and approval and prioritizes blocking main input', async () => {
    const f = await replay()
    try {
      await f.send([])
      await f.send([question], [], side)
      f.check('running', 2, true)
      await f.send([question], [approval], side)
      f.check('waiting-approval', 3)
      await f.send([], [input])
      f.check('waiting-input', 4)
      expect(f.view().row.codexStatus.sides[0].phase).toBe('waiting-approval')
      await f.send([])
      f.check('waiting-approval', 3)
      await f.send([question, answer(0)], [], side)
      f.check('running', 1, true)
      await f.send([question, answer(0), answer(1)], [], side)
      f.check('running', 0)
    } finally { f.close() }
  })

  it('restores questions first observed after completion and ignores a late terminal for that Turn', async () => {
    const f = await replay(true)
    try {
      await f.send([question])
      f.check('waiting-input', 2)
      await f.startSecond()
      f.check('running', 0)
      await f.send([question, work], [], root, 'inProgress', 'second', start + 20_000)
      f.check('running', 2, true)
      await f.notify('turn/completed', { turn: { id: 'turn-' + root, status: 'completed',
        startedAt: start / 1000, completedAt: start / 1000 + 5 } })
      f.check('running', 2, true)
    } finally { f.close() }
  })

  it('isolates reused approval ids by member and Turn when a resolution arrives late', async () => {
    const f = await replay(true)
    const scoped = (threadId: string, turnId: string) => ({ ...approval, params: { threadId, turnId } })
    const resolveApproval = (threadId: string, turnId: string) => f.notify('serverRequest/resolved',
      { threadId, turnId, requestId: approval.requestId, requestMethod: approval.method })
    try {
      await f.send([], [scoped(root, 'turn-' + root)])
      f.check('waiting-approval', 1)
      await f.startSecond()
      await f.send([], [scoped(root, 'second')], root, 'inProgress', 'second', start + 20_000)
      await f.send([], [scoped(side, 'turn-' + side)], side, 'inProgress')
      f.check('waiting-approval', 2)
      await resolveApproval(root, 'turn-' + root)
      f.check('waiting-approval', 2)
      await resolveApproval(root, 'second')
      f.check('waiting-approval', 1)
      expect(f.view().row.codexStatus.sides[0].phase).toBe('waiting-approval')
      await resolveApproval(side, 'turn-' + side)
      f.check('running', 0)
    } finally { f.close() }
  })

  it('keeps identical question slots on separate members independent through partial replies', async () => {
    const f = await replay()
    try {
      await f.send([question, work])
      await f.send([question], [], side)
      f.check('running', 4, true)
      await f.send([question, work, answer(1)])
      f.check('running', 3, true)
      await f.send([question, answer(0)], [], side)
      f.check('running', 2, true)
      await f.send([question, work, answer(1), answer(0)])
      f.check('running', 1, true)
      await f.send([question, answer(0), answer(1)], [], side)
      f.check('running', 0)
    } finally { f.close() }
  })

  // Stream revisions advance, but the last complete snapshot describes the older Turn.
  it.each(['question', 'approval', 'empty'])('rejects a late prior-Turn %s snapshot without changing current requests', async kind => {
    const f = await replay(true)
    try {
      await f.send([])
      await f.startSecond()
      const current = () => f.send(kind === 'empty' ? [question] : [], [], root, 'inProgress', 'second', start + 20_000)
      await current()
      const waiting = kind === 'empty'
      f.check(waiting ? 'waiting-input' : 'running', waiting ? 2 : 0)
      const state = () => {
        const { row, members, main, floating, pkg } = f.view()
        return [row.phase, members[0].openRequestRefs.length, main?.companionPhase, floating?.companionPhase, pkg.views.counts.input]
      }
      const before = state()
      await f.send(kind === 'question' ? [question] : [], kind === 'approval'
        ? [{ ...approval, turnId: 'turn-' + root, params: { threadId: root, turnId: 'turn-' + root } }] : [])
      const after = state()
      await current()
      expect({ after, restored: state() }).toEqual({ after: before, restored: before })
    } finally { f.close() }
  })

  it('retains stream order across a rejected Turn and accepts current partial, full and patch updates', async () => {
    const f = await replay(true)
    const current = (revision: number, items: unknown[], itemsView = 'full') =>
      f.send(items, [], root, 'inProgress', 'second', start + 20_000, { revision, itemsView })
    try {
      await f.send([])
      await f.startSecond()
      await current(20, [question])
      f.check('waiting-input', 2)
      const before = f.view().pkg.packageRevision
      await f.send([], [], root, 'completed', 'turn-' + root, start, { revision: 30 })
      await current(25, [question, answer(0)])
      await f.patchRequests(20, 26, [approval])
      await f.patchRequests(25, 27, [input])
      expect(f.view().pkg.packageRevision).toBe(before)
      f.check('waiting-input', 2)

      // Refollow may supply corrected content at the exact observed revision.
      await current(30, [], 'partial')
      expect(f.view().members[0].openRequestRefs).toBeUndefined()
      expect(f.view().row.phase).toBe('waiting-input')
      await current(31, [question, answer(0)])
      f.check('waiting-input', 1)
      await f.patchRequests(31, 32, [approval])
      f.check('waiting-approval', 2)
      await f.patchRequests(32, 33, [])
      f.check('waiting-input', 1)
    } finally { f.close() }
  })

  it('uses the new Turn start before its first Desktop snapshot and accepts a live overlay ahead of history', async () => {
    const f = await replay(true)
    try {
      await f.send([])
      await f.startSecond()
      await f.send([question], [approval])
      f.check('running', 0)
      await f.send([question], [], root, 'inProgress', 'second', start + 20_000, {
        canonical: { turnId: 'turn-' + root, turnStartedAtMs: start, status: 'completed', items: [] }
      })
      f.check('waiting-input', 2)
    } finally { f.close() }
  })

  it('orders Side snapshots by the Side Turn even when the parent started later', async () => {
    const f = await replay()
    try {
      await f.send([])
      await f.send([question], [], side, 'inProgress', 'side-new', start - 10_000)
      f.check('running', 2, true)
      await f.send([], [approval], side, 'completed', 'side-old', start - 20_000)
      f.check('running', 2, true)
      await f.send([question, answer(1)], [], side, 'inProgress', 'side-new', start - 10_000)
      f.check('running', 1, true)
    } finally { f.close() }
  })
})
