'use strict'


const assert = require('node:assert/strict')
const { spawn } = require('node:child_process')
const { randomUUID } = require('node:crypto')
const { once } = require('node:events')
const { createServer } = require('node:net')
const { join } = require('node:path')
const test = require('node:test')
const { pluginId } = require('./registration.json')

const protocol = 'ez.plugin-worker.v2'
const snapshotAction = 'eypc.companion.snapshot'
const pageAction = 'eypc.companion.snapshot.page'
const openAction = 'eypc.companion.open'
const statusAction = 'eypc.companion.open-status'
const sourceOff = { error: { code: 'plugin_host_call_unavailable', retryable: false } }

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
      const waiting = waiters.shift()
      if (waiting) waiting(value)
      else frames.push(value)
    }
  })
  return () => frames.length ? Promise.resolve(frames.shift()) : new Promise(resolve => waiters.push(resolve))
}

async function startWorker(context, source = () => sourceOff) {
  const windows = process.platform === 'win32'
  const pipeName = windows ? String.raw`\\.\pipe\ezagent-plugin-${randomUUID()}` : null
  let connection
  if (windows) {
    const listener = createServer()
    connection = once(listener, 'connection')
    listener.listen(pipeName)
    context.after(() => { listener.close() })
    await once(listener, 'listening')
  }
  const child = spawn(process.execPath, [join(__dirname, 'worker.cjs')], {
    stdio: windows ? 'ignore' : ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'],
    ...(windows ? { env: { EZAGENT_PLUGIN_WORKER_PIPE: pipeName } } : {})
  })
  const exit = once(child, 'close')
  const hostCalls = []
  context.after(async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill()
    await exit
  })
  const earlyExit = exit.then(([code]) => { throw new Error(`Worker exited before replying (${code})`) })
  const input = windows ? (await Promise.race([connection, earlyExit]))[0] : child.stdio[3]
  if (windows) context.after(() => { input.destroy() })
  const nextFrame = readFrames(windows ? input : child.stdio[4])

  function send(kind, requestId, payload) {
    input.write(frame({ schema: protocol, kind, requestId, payload }))
  }

  async function expectFrame() {
    return Promise.race([nextFrame(), earlyExit])
  }

  send('hello', 'hello-1', { pluginId, protocol, manifestDigest: 'a'.repeat(64) })
  assert.equal((await expectFrame()).kind, 'ready')
  return {
    hostCalls,
    async invoke(actionId, input, caller = 'ui') {
      const invocationId = randomUUID()
      send('invoke', invocationId, { actionId, input, context: { caller } })
      let reply = await expectFrame()
      if (reply.kind === 'host_call') {
        assert.equal(reply.payload.invocationId, invocationId)
        hostCalls.push(reply.payload)
        send('host_result', reply.requestId, await source(reply.payload))
        reply = await expectFrame()
      }
      assert.equal(reply.requestId, invocationId)
      return reply.payload
    },
    async stop() {
      send('shutdown', 'stop-1', { reason: 'platform_shutdown' })
      input.end()
      assert.deepEqual(await exit, [0, null])
    },
    async interruptSource(mode, expectedExit) {
      const invocationId = randomUUID()
      send('invoke', invocationId, { actionId: snapshotAction, input: {}, context: { caller: 'ui' } })
      assert.equal((await expectFrame()).kind, 'host_call')
      if (mode === 'eof') input.end()
      else if (mode === 'shutdown') send('shutdown', undefined, { reason: 'platform_shutdown' })
      else if (mode === 'cancel') send('cancel', invocationId, {})
      else send('host_result', 'wrong-request', { result: {} })
      assert.deepEqual(await exit, [expectedExit, null])
    }
  }
}

function sourcePage(workerGeneration, sourceGeneration) {
  return {
    workerGeneration,
    sourceGeneration,
    packageRevision: 6,
    topologyRevision: 3,
    sourceStatus: 'ready',
    complete: true,
    tasks: [{
      taskRef: `h:${'8'.repeat(32)}`,
      phase: 'waiting-input',
      unread: null,
      semanticRevision: 9,
      canOpen: true
    }]
  }
}

function openTarget(snapshot) {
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

test('worker preserves source-free snapshots and rejects navigation without a source', { timeout: 4000 }, async context => {
  const worker = await startWorker(context)
  const { result: legacy } = await worker.invoke(snapshotAction, {})
  const { result: page } = await worker.invoke(pageAction, {})
  for (const snapshot of [legacy, page]) {
    assert.equal(snapshot.sourceStatus, 'unavailable')
    assert.equal(snapshot.complete, false)
    assert.deepEqual(snapshot.tasks, [])
  }
  assert.equal((await worker.invoke(pageAction, { offset: 256 })).code, 'invalid_input')
  assert.equal((await worker.invoke(snapshotAction, { offset: 0 })).code, 'invalid_input')
  assert.equal((await worker.invoke(pageAction, {}, 'cli')).code, 'action_not_available')
  assert.equal(worker.hostCalls.length, 2)
  const candidate = openTarget(sourcePage(page.workerGeneration, randomUUID()))
  assert.deepEqual((await worker.invoke(openAction, candidate)).result, { ...candidate, outcome: 'rejected' })
  assert.deepEqual((await worker.invoke(statusAction, candidate)).result, { ...candidate, outcome: 'unknown' })
  await worker.stop()
})

test('worker relays an exact target and only confirms visibility through status', { timeout: 4000 }, async context => {
  const sourceGeneration = randomUUID()
  const worker = await startWorker(context, ({ method, params }) => {
    switch (method) {
      case 'eypc.source.snapshot':
        return { result: sourcePage(params.workerGeneration, sourceGeneration) }
      case 'eypc.source.open':
        return { result: { ...params, outcome: 'dispatched' } }
      case 'eypc.source.open.status':
        return { result: { ...params, outcome: 'visible' } }
      default:
        assert.fail('unexpected source method')
    }
  })
  const { result: snapshot } = await worker.invoke(pageAction, {})
  assert.equal(snapshot.complete, true)
  assert.equal(snapshot.sourceGeneration, sourceGeneration)
  assert.equal(snapshot.tasks[0].canOpen, true)
  const target = openTarget(snapshot)
  assert.deepEqual((await worker.invoke(openAction, target)).result, { ...target, outcome: 'dispatched' })
  assert.deepEqual((await worker.invoke(statusAction, target)).result, { ...target, outcome: 'visible' })
  assert.deepEqual(worker.hostCalls.map(call => call.method), ['eypc.source.snapshot', 'eypc.source.open', 'eypc.source.open.status'])
  assert.deepEqual(worker.hostCalls[1].params, target)
  assert.deepEqual(worker.hostCalls[2].params, target)
  await worker.stop()
})

test('worker fails closed on a private field, stale generation or wrong receipt', { timeout: 4000 }, async context => {
  const sourceGeneration = randomUUID()
  let snapshotHasExtra = true
  const worker = await startWorker(context, ({ method, params }) => {
    if (method === 'eypc.source.snapshot') {
      const result = sourcePage(params.workerGeneration, sourceGeneration)
      if (snapshotHasExtra) result.tasks[0].title = 'synthetic private field'
      return { result }
    }
    if (method === 'eypc.source.open') return { result: { ...params, outcome: 'visible' } }
    return { result: { ...params, sourceGeneration: randomUUID(), outcome: 'visible' } }
  })
  assert.equal((await worker.invoke(pageAction, {})).code, 'source_snapshot_unavailable')
  snapshotHasExtra = false
  const { result: snapshot } = await worker.invoke(pageAction, {})
  const target = openTarget(snapshot)
  assert.deepEqual((await worker.invoke(openAction, target)).result, { ...target, outcome: 'unknown' })
  assert.deepEqual((await worker.invoke(statusAction, target)).result, { ...target, outcome: 'unknown' })
  const stale = { ...target, workerGeneration: randomUUID() }
  const priorCalls = worker.hostCalls.length
  assert.deepEqual((await worker.invoke(openAction, stale)).result, { ...stale, outcome: 'rejected' })
  assert.equal(worker.hostCalls.length, priorCalls)
  await worker.stop()
})

for (const [mode, exit] of [['cancel', 0], ['shutdown', 0], ['eof', 0], ['invalid-reply', 70]]) {
  test(`worker releases the process on ${mode} while awaiting a host reply`, { timeout: 4000 }, async context => {
    const worker = await startWorker(context)
    await worker.interruptSource(mode, exit)
  })
}
