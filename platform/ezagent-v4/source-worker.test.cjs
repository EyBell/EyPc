'use strict'

const assert = require('node:assert/strict')
const { spawn } = require('node:child_process')
const { createServer } = require('node:http')
const { mkdtempSync, mkdirSync, writeFileSync, rmSync } = require('node:fs')
const { randomUUID } = require('node:crypto')
const { once } = require('node:events')
const { join } = require('node:path')
const os = require('node:os')
const test = require('node:test')
const { pluginId } = require('./source-registration.json')

const protocol = 'ez.plugin-worker.v2'
const snapshotAction = 'eypc.source.snapshot'
const openAction = 'eypc.source.open'
const statusAction = 'eypc.source.open.status'

function frame(value) {
  const body = Buffer.from(JSON.stringify(value))
  const bytes = Buffer.allocUnsafe(body.length + 4)
  bytes.writeUInt32BE(body.length, 0)
  body.copy(bytes, 4)
  return bytes
}

function readFrames(stream) {
  let pending = Buffer.alloc(0)
  const frames = []
  const waiters = []
  stream.on('data', chunk => {
    pending = Buffer.concat([pending, chunk])
    while (pending.length >= 4) {
      const length = pending.readUInt32BE(0)
      if (pending.length < length + 4) break
      const value = JSON.parse(pending.subarray(4, length + 4).toString('utf8'))
      pending = pending.subarray(length + 4)
      const waiter = waiters.shift()
      if (waiter) waiter(value)
      else frames.push(value)
    }
  })
  return () => frames.length ? Promise.resolve(frames.shift()) : new Promise(resolve => waiters.push(resolve))
}

async function startWorker(context, home) {
  const child = spawn(process.execPath, [join(__dirname, 'source-worker.cjs')], {
    stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'],
    env: { ...process.env, HOME: home }
  })
  const exit = once(child, 'close')
  context.after(async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill()
    await exit
  })
  const earlyExit = exit.then(([code]) => { throw new Error(`source worker exited before replying (${code})`) })
  const input = child.stdio[3]
  const nextFrame = readFrames(child.stdio[4])
  const expectFrame = () => Promise.race([nextFrame(), earlyExit])
  const send = (kind, requestId, payload) => input.write(frame({ schema: protocol, kind, requestId, payload }))
  send('hello', 'hello-1', { pluginId, protocol, manifestDigest: 'a'.repeat(64) })
  assert.equal((await expectFrame()).kind, 'ready')
  return {
    async invoke(actionId, args) {
      const requestId = randomUUID()
      send('invoke', requestId, { actionId, input: args, context: { caller: 'plugin' } })
      const reply = await expectFrame()
      assert.equal(reply.requestId, requestId)
      return reply.payload
    },
    async stop() {
      send('shutdown', 'stop-1', { reason: 'platform_shutdown' })
      input.end()
      assert.deepEqual(await exit, [0, null])
    }
  }
}

function target(snapshot) {
  return {
    operationId: randomUUID(),
    workerGeneration: snapshot.workerGeneration,
    sourceGeneration: snapshot.sourceGeneration,
    packageRevision: snapshot.packageRevision,
    topologyRevision: snapshot.topologyRevision,
    taskRef: snapshot.tasks[0].taskRef,
    semanticRevision: snapshot.tasks[0].semanticRevision
  }
}

test('source worker bridges an anonymous local source and keeps open idempotent', { timeout: 5000 }, async context => {
  const home = mkdtempSync(join(os.tmpdir(), 'eypc-source-worker-'))
  const stateDirectory = join(home, '.eypc', 'task-state')
  mkdirSync(stateDirectory, { recursive: true, mode: 0o700 })
  let bridgeGeneration = 'a'.repeat(32)
  let openCalls = 0
  const server = createServer((request, response) => {
    let body = ''
    request.setEncoding('utf8')
    request.on('data', chunk => { body += chunk })
    request.on('end', () => {
      const input = body ? JSON.parse(body) : null
      response.setHeader('Content-Type', 'application/json')
      if (request.url === '/v1/task-source/snapshot') {
        response.end(JSON.stringify({
          workerGeneration: input.workerGeneration,
          bridgeGeneration,
          packageRevision: 12,
          topologyRevision: 7,
          sourceStatus: 'ready',
          complete: true,
          tasks: [{ taskRef: 'h:1111111111111111', phase: 'running', unread: false, semanticRevision: 4, canOpen: true }]
        }))
        return
      }
      if (request.url === '/v1/task-source/open') {
        openCalls += 1
        response.end(JSON.stringify({ outcome: 'dispatched' }))
        return
      }
      if (request.url === '/v1/task-source/open-status') {
        response.end(JSON.stringify({ outcome: 'visible' }))
        return
      }
      response.statusCode = 404
      response.end('{}')
    })
  }).listen(0, '127.0.0.1')
  context.after(() => {
    server.close()
    rmSync(home, { recursive: true, force: true })
  })
  await once(server, 'listening')
  const address = server.address()
  assert.ok(address && typeof address !== 'string')
  writeFileSync(join(stateDirectory, 'host.json'), JSON.stringify({
    schema: 'eypc-task-state-v1', hostGeneration: bridgeGeneration, port: address.port, token: 'c'.repeat(64)
  }), { mode: 0o600 })

  const worker = await startWorker(context, home)
  const workerGeneration = randomUUID()
  const snapshot = (await worker.invoke(snapshotAction, { workerGeneration, request: {} })).result
  assert.equal(snapshot.sourceStatus, 'ready')
  assert.equal(snapshot.complete, true)
  assert.match(snapshot.tasks[0].taskRef, /^h:[0-9a-f]{32}$/)
  assert.notEqual(snapshot.tasks[0].taskRef, 'h:1111111111111111')

  const operation = target(snapshot)
  assert.equal((await worker.invoke(openAction, operation)).result.outcome, 'dispatched')
  assert.equal((await worker.invoke(openAction, operation)).result.outcome, 'dispatched')
  assert.equal(openCalls, 1)
  assert.equal((await worker.invoke(statusAction, operation)).result.outcome, 'visible')

  // A restarted host can reuse public revisions. No old open may reach it.
  const oldTarget = target(snapshot)
  writeFileSync(join(stateDirectory, 'host.json'), JSON.stringify({
    schema: 'eypc-task-state-v1', hostGeneration: 'd'.repeat(32), port: address.port, token: 'c'.repeat(64)
  }), { mode: 0o600 })
  assert.equal((await worker.invoke(openAction, oldTarget)).result.outcome, 'rejected')
  assert.equal(openCalls, 1)
  const mismatched = (await worker.invoke(snapshotAction, { workerGeneration, request: {} })).result
  assert.equal(mismatched.sourceStatus, 'unavailable')
  assert.deepEqual(mismatched.tasks, [])
  bridgeGeneration = 'd'.repeat(32)
  const renewed = (await worker.invoke(snapshotAction, { workerGeneration, request: {} })).result
  assert.notEqual(renewed.sourceGeneration, snapshot.sourceGeneration)
  assert.equal((await worker.invoke(statusAction, operation)).result.outcome, 'rejected')
  await worker.stop()
}, 5000)

async function localSource(context, count, dispatch) {
  const { startCompanionTaskStateBridge } = require('../../preload/companion/task-state-bridge.cjs')
  const home = mkdtempSync(join(os.tmpdir(), 'eypc-source-integration-'))
  const directory = join(home, '.eypc', 'task-state')
  const current = {
    packageRevision: 12, topologyRevision: 7, complete: true, providerHealth: { codex: { status: 'ready' } },
    tasks: Array.from({ length: count }, (_, i) => ({
      key: String(i + 1).padStart(32, '0'), provider: 'codex', role: 'root', phase: 'running',
      capabilities: { open: true }, semanticRevision: 4, unreadKnown: true, unread: false
    }))
  }
  const taskRef = (_provider, key) => 'h:' + key.slice(-16)
  let bridge
  await new Promise((resolve, reject) => {
    bridge = startCompanionTaskStateBridge({
      directory, kernel: { getLatest: () => current, onPackage: () => () => {} }, taskRef,
      openCodexTarget: (task, request) => dispatch(task, request, (event, outcome, key = task.key) =>
        bridge.recordReceipt({ provider: 'codex', event, outcome, operationId: request.operationId }, taskRef('codex', key))),
      report: (state, error) => state === 'listening' ? resolve() : reject(new Error(error))
    })
    context.after(() => {
      bridge.close()
      rmSync(home, { recursive: true, force: true })
    })
  })
  const worker = await startWorker(context, home)
  const workerGeneration = randomUUID()
  const read = async (request = {}) => (await worker.invoke(snapshotAction, { workerGeneration, request })).result
  return { current, read, worker, workerGeneration }
}

test('the real bridge freezes complete pages and rejects stale opens without moving unread state', { timeout: 6000 }, async context => {
  let calls = 0
  const { current, worker, read, workerGeneration } = await localSource(context, 257, () => {
    calls++
    return { outcome: 'dispatched' }
  })
  const first = await read()
  assert.equal(first.tasks.length, 256)
  assert.equal(first.complete, true)
  assert.ok(first.tasks.every(row => row.canOpen))
  assert.ok(!JSON.stringify(first).includes(current.tasks[0].key))
  current.packageRevision++
  current.tasks[256].unread = true
  const cursor = { workerGeneration, packageRevision: first.packageRevision, topologyRevision: first.topologyRevision, offset: 256 }
  const last = await read(cursor)
  assert.equal(last.complete, true)
  assert.equal(last.tasks.length, 1)
  assert.equal(last.tasks[0].unread, false)
  assert.equal(last.sourceGeneration, first.sourceGeneration)
  assert.equal((await worker.invoke(openAction, target(first))).result.outcome, 'rejected')
  assert.equal(calls, 0)
  current.tasks.pop()
  const exact = await read()
  assert.equal(exact.tasks.length, 256)
  assert.deepEqual((await read({ ...cursor, packageRevision: current.packageRevision })).tasks, [])
  current.providerHealth.codex.status = 'degraded'
  const degraded = await read()
  assert.equal(degraded.complete, false)
  assert.ok(degraded.tasks.every(row => !row.canOpen))
  assert.equal((await worker.invoke(openAction, target(exact))).result.outcome, 'rejected')
  assert.equal(calls, 0)
  await worker.stop()
})

test('a native read cannot prove visibility and exact visual evidence survives dispatch completion', { timeout: 6000 }, async context => {
  let calls = 0
  let observe
  const { current, worker, read } = await localSource(context, 2, (task, request, record) => {
    calls++
    observe = record
    assert.equal(request.isCurrent(), true)
    if (calls === 2) record('codex-open-target-visible', 'observed')
    return { outcome: 'dispatched' }
  })
  const first = await read()
  const op = target(first)
  const send = async (action, input = op) => (await worker.invoke(action, input)).result.outcome
  assert.equal(await send(openAction, { ...op, workerGeneration: randomUUID() }), 'rejected')
  assert.equal(calls, 0)
  assert.equal(await send(openAction), 'dispatched')
  observe('codex-open-native-read', 'confirmed')
  observe('codex-open-target-visible', 'observed', current.tasks[1].key)
  assert.equal(await send(statusAction), 'dispatched')
  observe('codex-open-target-visible', 'observed')
  assert.equal(await send(statusAction, Object.fromEntries(Object.entries(op).reverse())), 'visible')
  assert.equal(await send(openAction), 'dispatched')
  assert.equal(calls, 1)
  const second = target(first)
  assert.equal(await send(openAction, second), 'dispatched')
  assert.equal(await send(statusAction, second), 'visible')
  assert.equal(calls, 2)
  assert.equal(current.tasks[0].unread, false)
  current.packageRevision++
  current.tasks.shift()
  const next = await read()
  assert.equal(next.tasks.length, 1)
  assert.equal(await send(openAction, target(first)), 'rejected')
  assert.equal(await send(statusAction, second), 'visible')
  assert.equal(calls, 2)
  await worker.stop()
})

test('an over-limit snapshot cannot silently truncate and claim completeness', { timeout: 6000 }, async context => {
  const { read, worker } = await localSource(context, 10_001, () => assert.fail('unexpected dispatch'))
  const snapshot = await read()
  assert.equal(snapshot.complete, false)
  assert.equal(snapshot.sourceStatus, 'unavailable')
  assert.deepEqual(snapshot.tasks, [])
  await worker.stop()
})
