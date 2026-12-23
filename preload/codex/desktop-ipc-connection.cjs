'use strict'

const CONNECT_TIMEOUT_MS = 2_000
const RETRY_MAX_MS = 5_000
const WATCHED_RETRY_MAX_MS = 30_000
const ENDPOINT_SETTLE_MS = 50

function createCodexDesktopIpcConnection(dependencies = {}) {
  const timers = dependencies.timers || require('node:timers')
  const host = dependencies.process || process
  const fs = dependencies.fs || require('node:fs')
  const net = dependencies.net || require('node:net')
  const endpoint = dependencies.endpoint
  const path = dependencies.path || require('node:path')
  const { trustedDirectory, socketIdentity } = dependencies
  const verify = dependencies.verify
  const record = dependencies.record

  function noteState(bridge, state) {
    const code = ['ENOENT', 'ECONNREFUSED', 'EACCES', 'EPERM', 'EBUSY', 'ETIMEDOUT'].includes(bridge.lastSocketError)
      ? bridge.lastSocketError : bridge.lastSocketError ? 'other' : ''
    const line = `${state}:${bridge.endpointReason}:${code}`
    if (line === bridge.bridgeStateLine) return
    bridge.bridgeStateLine = line
    if (typeof record !== 'function') return
    try {
      record({ level: state === 'failed' || state === 'incompatible' ? 'error' : 'info',
        scope: 'task-evidence', event: 'desktop-bridge-state', outcome: state, provider: 'codex',
        details: { platform: host.platform, reason: bridge.endpointReason || '', socketCode: code,
          bindingKnown: Boolean(bridge.readStateBinding) } })
    } catch {}
  }

  function cancelReconnect(bridge) {
    timers.clearTimeout(bridge.reconnectTimer)
    bridge.reconnectTimer = null
    const watcher = bridge.endpointWatcher
    bridge.endpointWatcher = null
    try { watcher?.close() } catch {}
  }

  function scheduleReconnect(bridge) {
    if (bridge.closed || bridge.socket || bridge.reconnectTimer || bridge.state === 'incompatible') return false
    const target = endpoint()
    const previous = bridge.endpointIdentity
    const arm = (delay) => {
      const timer = bridge.reconnectTimer = timers.setTimeout(() => {
        if (bridge.reconnectTimer !== timer || bridge.closed) return
        cancelReconnect(bridge)
        bridge.endpointCheck = null
        bridge.ensure()
      }, delay)
      timer.unref?.()
    }
    // A pathname surviving the server is not evidence of a listener. Watch
    // only its private IPC directory. Notifications never grant trust.
    let watcher
    const reschedule = (delay) => {
      if (!watcher || bridge.endpointWatcher !== watcher || bridge.closed) return
      cancelReconnect(bridge)
      arm(delay)
    }
    const changed = () => {
      if (!watcher || bridge.endpointWatcher !== watcher || bridge.closed) return
      const current = socketIdentity(endpoint())
      // Coalesce bind/rename/chmod. The next ensure checks trust afresh.
      if (current && current !== previous) reschedule(ENDPOINT_SETTLE_MS)
      else if (!current && !trustedDirectory(target)) reschedule(RETRY_MAX_MS)
    }
    if (host.platform === 'darwin' && trustedDirectory(target)) {
      try {
        watcher = bridge.endpointWatcher = fs.watch(path.dirname(target), { persistent: false }, changed)
        watcher.on('error', () => reschedule(RETRY_MAX_MS))
        watcher.on('close', () => reschedule(RETRY_MAX_MS))
      } catch { cancelReconnect(bridge) }
    }
    const watched = Boolean(bridge.endpointWatcher)
    const cold = watched && (bridge.lastSocketError === 'ECONNREFUSED' || !previous)
    const delay = (cold ? 1_000 : 250) * (2 ** Math.min(bridge.reconnectAttempt, 7))
    bridge.reconnectAttempt += 1
    arm(Math.min(watched ? WATCHED_RETRY_MAX_MS : RETRY_MAX_MS, delay))
    // Close the race between the failed attempt and watcher registration.
    if (watched) changed()
    return true
  }

  async function ensure(bridge) {
    if (bridge.closed || bridge.socket || bridge.endpointCheck || bridge.reconnectTimer || bridge.state === 'incompatible') return
    if (host.platform !== 'darwin' && host.platform !== 'win32') {
      bridge.endpointReason = 'unsupported-platform'
      bridge.setState('failed')
      return
    }
    const target = endpoint()
    let secure = false
    if (host.platform === 'win32') {
      const check = bridge.endpointCheck = {}
      bridge.endpointReason = 'checking-security'
      if (bridge.state === 'not-checked') bridge.setState('connecting')
      let result
      try { result = await verify(target) } catch {}
      if (bridge.closed || bridge.endpointCheck !== check) return
      bridge.endpointCheck = null
      if (target !== endpoint()) { bridge.scheduleReconnect(); return }
      secure = result?.secure === true
      bridge.endpointReason = result?.reason || 'security-unavailable'
    } else {
      bridge.endpointIdentity = socketIdentity(target)
      secure = Boolean(bridge.endpointIdentity)
      bridge.endpointReason = secure ? '' : target && !fs.existsSync(target) ? 'not-running' : 'endpoint-untrusted'
    }
    if (!secure) {
      bridge.lastSocketError = ''
      await bridge.reconnectAfterUnavailable(bridge.endpointReason === 'not-running')
      return
    }
    bridge.endpointReason = ''
    bridge.lastSocketError = ''
    if (bridge.state === 'not-checked') bridge.setState('connecting')
    let socket
    try { socket = net.connect(target) } catch (error) {
      bridge.lastSocketError = String(error?.code || 'other')
      await bridge.reconnectAfterUnavailable(['ENOENT', 'ECONNREFUSED'].includes(bridge.lastSocketError))
      return
    }
    bridge.socket = socket
    // initialize() owns the handshake deadline, but cannot run while the
    // transport is stuck connecting. Let close drive the existing backoff.
    let connecting = true, ready = false, ended = false
    const current = () => !ended && !bridge.closed && bridge.socket === socket
    const deadline = timers.setTimeout(() => {
      if (!connecting || !current()) return
      connecting = false
      bridge.lastSocketError = 'ETIMEDOUT'
      socket.destroy()
    }, CONNECT_TIMEOUT_MS)
    deadline.unref?.()
    socket.on('connect', () => {
      if (!connecting || !current() || socket.destroyed) return
      connecting = false
      timers.clearTimeout(deadline)
      if (target !== endpoint() || (host.platform === 'darwin' && socketIdentity(target) !== bridge.endpointIdentity)) {
        socket.destroy()
        return
      }
      ready = true
      bridge.initialize()
    })
    socket.on('data', (chunk) => {
      if (current() && ready && !socket.destroyed && bridge.state !== 'incompatible') bridge.handleData(chunk)
    })
    socket.on('error', (error) => {
      if (!current()) return
      connecting = ready = false
      bridge.lastSocketError = String(error?.code || '')
      if (!socket.destroyed) socket.destroy()
    })
    socket.on('close', () => {
      if (ended) return
      ended = true
      timers.clearTimeout(deadline)
      if (!bridge.closed && bridge.socket === socket) bridge.handleClose(socket)
    })
  }

  return { ensure, noteState, scheduleReconnect, cancelReconnect }
}

module.exports = { createCodexDesktopIpcConnection }
