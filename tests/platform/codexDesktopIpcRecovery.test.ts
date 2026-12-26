import crypto from 'node:crypto'
import { EventEmitter, once } from 'node:events'
import fs from 'node:fs'
import net from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import vm from 'node:vm'
import { afterEach, describe, expect, it, vi } from 'vitest'

const { createCodexDesktopIpcEndpoint, createCodexDesktopFrameReader } = require('../../preload/codex/desktop-ipc-endpoint.cjs')
const entry = fs.readFileSync(path.resolve('preload/index.js'), 'utf8')
const source = entry.slice(entry.indexOf('class CodexDesktopCompanionBridge {'), entry.indexOf('function codexEnsureDesktopBridge()'))
const cleanups: (() => void)[] = []
afterEach(() => {
  while (cleanups.length) cleanups.pop()!()
  vi.useRealTimers()
})

function frame(message: object) {
  const body = Buffer.from(JSON.stringify(message))
  const header = Buffer.alloc(4)
  header.writeUInt32LE(body.length)
  return Buffer.concat([header, body])
}
function reply(requestId: string, clientId = 'local-test') {
  return frame({ type: 'response', method: 'initialize', requestId, resultType: 'success', result: { clientId } })
}

// Run the actual entry's handshake, framing, state transitions and teardown
// without loading a plugin, reading native inventory or probing real processes.
function fixture(home: string, options: Record<string, unknown>, running = async () => true) {
  const host = { platform: 'darwin', getuid: process.getuid, ...options.process as object }
  const endpoint = createCodexDesktopIpcEndpoint({
    // The transport suite opts into the legacy protocol; production never does.
    enableTransport: true, nativeStatePaths: () => ({ codexHome: home }), ...options, process: host
  })
  const Bridge = vm.runInNewContext('(' + source + ')', {
    process: host, Buffer, crypto, setTimeout, clearTimeout,
    codexDesktopIpcEndpointModule: endpoint, CODEX_DESKTOP_IPC_FRAME_MAX_BYTES: 1024,
    codexDesktopProcessProbe: { codexDesktopIsRunning: running },
    codexDesktopShadow: null, codexDesktopRequestProjection: null, resourceUsage: null, codexDesktopTaskTurn: null,
    codexActivityInventory: new Map(), codexActivityPublicEntry() {}, codexRecord: (value: unknown) => value,
    emitCodexActivityDelta() {}, requestCodexPinReconciliation() {}, codexInventoryMembershipEnabled: () => false
  })
  const bridge = new Bridge()
  for (const key of ['clearLatestTurnRefreshes', 'clearWaitingEdgeRefreshes', 'closeUnreadStateWatcher',
    'resetLiveAuthority', 'refreshPersistedUnread', 'followAll']) bridge[key] = vi.fn()
  cleanups.push(() => { if (!bridge.closed) bridge.dispose() })
  return bridge
}

class Peer extends EventEmitter {
  writable = true
  destroyed = false
  requests: Record<string, any>[] = []
  write(bytes: Buffer) { this.requests.push(JSON.parse(bytes.subarray(4).toString())) }
  destroy() {
    if (this.destroyed) return
    this.destroyed = true
    this.writable = false
    this.emit('close')
  }
  refuse() {
    this.emit('error', Object.assign(Error('refused'), { code: 'ECONNREFUSED' }))
    this.destroy()
  }
}

function simulated(running?: () => Promise<boolean>) {
  vi.useFakeTimers()
  const directory = { isDirectory: () => true, uid: 7, mode: 0o700 }
  const socket = { isSocket: () => true, uid: 7, mode: 0o600, dev: 1, ino: 10, ctimeMs: 1 }
  const peers: Peer[] = []
  const watchers: Array<EventEmitter & { close: ReturnType<typeof vi.fn> }> = []
  const watch = vi.fn((_dir: string, _options: unknown, notify: () => void) => {
    const watcher = Object.assign(new EventEmitter(), { close: vi.fn() })
    watcher.on('change', notify)
    watchers.push(watcher)
    return watcher
  })
  const bridge = fixture('/fixture', {
    process: { getuid: () => 7 }, timers: { setTimeout, clearTimeout },
    fs: { existsSync: () => true, lstatSync: (name: string) => name.endsWith('.sock') ? socket : directory, watch },
    net: { connect: () => { const peer = new Peer(); peers.push(peer); return peer } }
  }, running)
  return { bridge, directory, socket, peers, watchers, watch }
}

describe('Desktop IPC recovery', () => {
  it('keeps the default host local even with a valid endpoint, repeated ensures and a recovery request', async () => {
    const nativeStatePaths = vi.fn(() => ({ codexHome: '/unused' }))
    const connect = vi.fn()
    const watch = vi.fn()
    const running = vi.fn(async () => true)
    const timers = { setTimeout: vi.fn(), clearTimeout: vi.fn() }
    const ipc = createCodexDesktopIpcEndpoint({ nativeStatePaths, net: { connect }, fs: { watch } })
    expect(ipc.paused).toBe(true)
    expect(ipc.codexDesktopIpcEndpoint()).toBe('')
    expect(ipc.ensureConnection).toBeUndefined()
    expect(nativeStatePaths).not.toHaveBeenCalled()
    const bridge = fixture('/unused', { enableTransport: false, fs: { watch }, net: { connect }, timers }, running)
    expect(bridge.state).toBe('paused')
    expect(bridge.connectionStateSince).toBeGreaterThan(0)
    for (let attempt = 0; attempt < 12; attempt++) {
      bridge.ensure()
      bridge.scheduleReconnect()
      await bridge.reconnectAfterUnavailable(true)
      expect(bridge.scheduleWaitingEdgeRefresh('42345678-1234-4234-8234-123456789abc')).toBe(false)
    }
    expect(bridge.state).toBe('paused')
    expect(bridge.waitingEdgeRefreshes.size).toBe(0)
    expect(bridge.socket).toBeNull()
    for (const probe of [connect, watch, running, timers.setTimeout]) expect(probe).not.toHaveBeenCalled()
  })

  it.skipIf(process.platform === 'win32')('wakes from an actual refused Unix socket on secure replacement and requires initialize', async () => {
    const home = fs.mkdtempSync(path.join(tmpdir(), 'e'))
    const directory = path.join(home, 'ipc')
    const target = path.join(directory, 'ipc.sock')
    const staging = path.join(directory, 'new')
    const listening = net.createServer()
    const stale = net.createServer()
    const peers = new Set<net.Socket>()
    listening.on('connection', (peer) => peers.add(peer))
    const connect = vi.fn((name: string) => net.connect(name))
    const bridge = fixture(home, { fs, net: { connect } })
    try {
      fs.mkdirSync(directory, { mode: 0o700 })
      stale.listen(staging)
      await once(stale, 'listening')
      fs.chmodSync(staging, 0o600)
      fs.renameSync(staging, target)
      await new Promise<void>((resolve) => stale.close(() => resolve()))
      expect(fs.lstatSync(target).isSocket()).toBe(true)
      bridge.reconnectAttempt = 6
      bridge.ensure()
      await vi.waitFor(() => expect(bridge.lastSocketError).toBe('ECONNREFUSED'))
      expect(bridge.state).toBe('failed')
      expect(bridge.endpointWatcher).toBeTruthy()
      expect(connect).toHaveBeenCalledTimes(1)
      const requests: any[] = []
      listening.on('connection', (peer) => {
        const reader = createCodexDesktopFrameReader(1024)
        peer.on('data', bytes => reader.push(bytes, (body: Buffer) => requests.push(JSON.parse(body.toString()))))
      })
      listening.listen(staging)
      await once(listening, 'listening')
      fs.chmodSync(staging, 0o600)
      fs.renameSync(staging, target)
      await vi.waitFor(() => expect(requests).toHaveLength(1), { timeout: 2_000 })
      expect(requests[0]).toMatchObject({ method: 'initialize', type: 'request', version: 0,
        sourceClientId: 'initializing-client', params: { clientType: 'eypc-desktop-companion' } })
      expect(bridge.state).not.toBe('connected')
      expect(bridge.reconnectAttempt).toBeGreaterThan(0)
      for (const peer of peers) peer.write(reply(requests[0].requestId))
      await vi.waitFor(() => expect(bridge.state).toBe('connected'))
      expect(bridge.reconnectAttempt).toBe(0)
      expect(bridge.followAll).toHaveBeenCalledWith(true)
      expect(connect.mock.calls).toEqual([[target], [target]])
      expect(bridge.endpointWatcher).toBeNull()
      expect(bridge.reconnectTimer).toBeNull()
    } finally {
      bridge.dispose()
      for (const peer of peers) peer.destroy()
      if (stale.listening) stale.close()
      if (listening.listening) listening.close()
      fs.rmSync(home, { recursive: true, force: true })
    }
  })

  it('backs off repeated refusals, ignores duplicate and unrelated wakes, and bounds silent recovery', async () => {
    const { bridge, peers, watchers } = simulated()
    bridge.ensure()
    for (const delay of [1_000, 2_000, 4_000, 8_000, 16_000, 30_000, 30_000]) {
      const count = peers.length
      peers.at(-1)!.refuse()
      const watcher = watchers.at(-1)!
      watcher.emit('change')
      bridge.ensure()
      await vi.advanceTimersByTimeAsync(delay - 1)
      expect(peers).toHaveLength(count)
      await vi.advanceTimersByTimeAsync(1)
      expect(peers).toHaveLength(count + 1)
      expect(watcher.close).toHaveBeenCalledTimes(1)
    }
  })

  it('revalidates ownership, mode and type at wake and again before sending', async () => {
    const { bridge, socket, peers, watchers } = simulated()
    bridge.ensure()
    peers[0]!.refuse()
    const wake = () => watchers[0]!.emit('change')
    socket.ino++
    socket.mode = 0o660
    wake()
    socket.mode = 0o600
    socket.uid++
    wake()
    socket.uid--
    socket.isSocket = () => false
    wake()
    socket.isSocket = () => true
    await vi.advanceTimersByTimeAsync(50)
    expect(peers).toHaveLength(1)
    wake()
    wake()
    await vi.advanceTimersByTimeAsync(49)
    expect(peers).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(peers).toHaveLength(2)
    socket.uid++
    peers[1]!.emit('connect')
    expect(peers[1]!.destroyed).toBe(true)
    expect(peers[1]!.requests).toHaveLength(0)
  })

  it('discards stale probes, retired data, duplicate responses and old watcher callbacks', async () => {
    let finish!: (value: boolean) => void
    const { bridge, socket, peers, watchers } = simulated(() => new Promise(resolve => { finish = resolve }))
    bridge.ensure()
    const first = peers[0]!
    first.refuse()
    socket.ino++
    watchers[0]!.emit('change')
    await vi.advanceTimersByTimeAsync(50)
    const current = peers[1]!
    current.emit('connect')
    const id = current.requests[0]!.requestId
    first.emit('data', reply(id, 'retired'))
    first.emit('close')
    expect(bridge.state).not.toBe('connected')
    current.emit('data', Buffer.concat([reply(id), reply(id, 'duplicate')]))
    finish(false)
    await vi.advanceTimersByTimeAsync(3_000)
    expect(bridge.clientId).toBe('local-test')
    expect(bridge.state).toBe('connected')
    expect(bridge.followAll).toHaveBeenCalledTimes(1)
    current.destroy()
    socket.ino++
    watchers[0]!.emit('change')
    expect(peers).toHaveLength(2)
    bridge.dispose()
    watchers[1]!.emit('change')
    await vi.advanceTimersByTimeAsync(31_000)
    expect(peers).toHaveLength(2)
    expect(watchers[1]!.close).toHaveBeenCalledTimes(1)
  })

  it('times out transport and handshake separately and refuses a mismatched handshake', async () => {
    const { bridge, peers } = simulated()
    bridge.ensure()
    await vi.advanceTimersByTimeAsync(2_000)
    expect(peers[0]!.destroyed).toBe(true)
    expect(bridge.lastSocketError).toBe('ETIMEDOUT')
    await vi.advanceTimersByTimeAsync(250)
    peers[1]!.emit('connect')
    peers[1]!.emit('data', reply('unknown'))
    await vi.advanceTimersByTimeAsync(2_000)
    expect(peers[1]!.destroyed).toBe(true)
    await vi.advanceTimersByTimeAsync(500)
    const peer = peers[2]!
    peer.emit('connect')
    const requestId = peer.requests[0]!.requestId
    peer.emit('data', Buffer.concat([frame({ type: 'response', requestId, resultType: 'failure' }), reply(requestId)]))
    await vi.advanceTimersByTimeAsync(31_000)
    expect(bridge.state).toBe('incompatible')
    expect(bridge.followAll).not.toHaveBeenCalled()
    expect(peers).toHaveLength(3)
  })

  it('drops an untrusted directory and rejects late callbacks from the old watcher', async () => {
    const { bridge, watchers, peers, socket, directory } = simulated()
    bridge.reconnectAttempt = 8
    bridge.ensure()
    peers[0]!.refuse()
    directory.mode = 0o755
    socket.ino++
    watchers[0]!.emit('change')
    expect(watchers[0]!.close).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(5_000)
    expect(peers).toHaveLength(1)
    expect(bridge.endpointReason).toBe('endpoint-untrusted')
    directory.mode = 0o700
    watchers[0]!.emit('change')
    await vi.advanceTimersByTimeAsync(4_999)
    expect(peers).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(peers).toHaveLength(2)
  })

  it('rechecks permissions even when the target changes during the wake delay', async () => {
    const { bridge, watchers, peers, socket } = simulated()
    bridge.ensure()
    peers[0]!.refuse()
    socket.ino++
    watchers[0]!.emit('change')
    socket.mode = 0o666
    await vi.advanceTimersByTimeAsync(50)
    expect(peers).toHaveLength(1)
    expect(bridge.endpointReason).toBe('endpoint-untrusted')
    socket.mode = 0o600
    watchers[1]!.emit('change')
    await vi.advanceTimersByTimeAsync(50)
    expect(peers).toHaveLength(2)
  })

  it('keeps Windows security checks mandatory and ignores late approval after disposal', async () => {
    vi.useFakeTimers()
    let approve!: (value: boolean) => void
    const windowsTrustChecker = vi.fn()
      .mockResolvedValueOnce({ secure: false, reason: 'owner-mismatch' })
      .mockImplementationOnce(() => new Promise(resolve => { approve = resolve }))
    const connect = vi.fn()
    const watch = vi.fn()
    const bridge = fixture('/fixture', { process: { platform: 'win32' }, windowsTrustChecker,
      net: { connect }, fs: { watch }, timers: { setTimeout, clearTimeout } })
    bridge.ensure()
    await vi.advanceTimersByTimeAsync(0)
    expect(bridge.endpointReason).toBe('owner-mismatch')
    expect(connect).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(250)
    expect(windowsTrustChecker).toHaveBeenCalledTimes(2)
    bridge.dispose()
    approve(true)
    await vi.advanceTimersByTimeAsync(5_000)
    expect(connect).not.toHaveBeenCalled()
    expect(watch).not.toHaveBeenCalled()
  })

  it('detects replacement between dialing and registering a watcher without a change event', async () => {
    const { bridge, peers, socket, watchers } = simulated()
    bridge.reconnectAttempt = 8
    bridge.ensure()
    socket.ino++
    peers[0]!.refuse()
    await vi.advanceTimersByTimeAsync(50)
    expect(peers).toHaveLength(2)
    expect(watchers[0]!.close).toHaveBeenCalledTimes(1)
    peers[1]!.emit('connect')
    peers[1]!.emit('data', reply(peers[1]!.requests[0]!.requestId))
    peers[1]!.destroy()
    expect(bridge.resetLiveAuthority).toHaveBeenCalledTimes(1)
    expect(bridge.state).toBe('failed')
    await vi.advanceTimersByTimeAsync(249)
    expect(peers).toHaveLength(2)
    await vi.advanceTimersByTimeAsync(1)
    expect(peers).toHaveLength(3)
  })

  it('detects creation after a missing endpoint without trusting a running process', async () => {
    vi.useFakeTimers()
    let present = false
    const watcher = Object.assign(new EventEmitter(), { close: vi.fn() })
    const connect = vi.fn(() => new Peer())
    const bridge = fixture('/fixture', {
      process: { getuid: () => 7 }, timers: { setTimeout, clearTimeout }, net: { connect },
      fs: {
        existsSync: () => present,
        watch(_dir: string, _opts: object, onChange: () => void) { return watcher.on('change', onChange) },
        lstatSync(name: string) {
          if (!name.endsWith('.sock')) return { uid: 7, mode: 0o700, isDirectory: () => true }
          if (!present) throw Error('missing')
          return { uid: 7, mode: 0o600, isSocket: () => true, ino: 12 }
        }
      }
    })
    bridge.ensure()
    await vi.advanceTimersByTimeAsync(0)
    expect(bridge.state).toBe('failed')
    expect(connect).not.toHaveBeenCalled()
    present = true
    watcher.emit('change')
    await vi.advanceTimersByTimeAsync(50)
    expect(connect).toHaveBeenCalledTimes(1)
    expect(bridge.state).not.toBe('connected')
  })

  it('keeps a bounded fallback after a watcher failure', async () => {
    const { bridge, watchers, peers } = simulated()
    bridge.reconnectAttempt = 8
    bridge.ensure()
    peers[0]!.refuse()
    watchers[0]!.emit('error', Error('watch unavailable'))
    await vi.advanceTimersByTimeAsync(5_000)
    expect(peers).toHaveLength(2)
    expect(watchers[0]!.close).toHaveBeenCalledTimes(1)
  })
})
