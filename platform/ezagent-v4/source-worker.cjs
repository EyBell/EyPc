'use strict'

const crypto = require('node:crypto')
const fs = require('node:fs')
const http = require('node:http')
const os = require('node:os')
const path = require('node:path')
const { Socket, createConnection } = require('node:net')
const { writeSync } = require('node:fs')
const { actions, pluginId } = require('./source-registration.json')

const protocol = 'ez.plugin-worker.v2'
const maxFrameBytes = 65536
const maxBridgeBytes = 2 * 1024 * 1024
const stopWhileWaiting = Symbol('stopWhileWaiting')
const requestIdPattern = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/
const pipePrefix = String.raw`\\.\pipe\ezagent-plugin-`
const pipeIdPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const sourceRefPattern = /^h:[0-9a-f]{32}$/
const bridgeRefPattern = /^h:[0-9a-f]{16}$/
const sourceSnapshotPath = '/v1/task-source/snapshot'
const sourceOpenPath = '/v1/task-source/open'
const sourceStatusPath = '/v1/task-source/open-status'
const sourceOutcomes = new Set(['dispatched', 'rejected', 'unknown', 'visible'])

let sourceGeneration = crypto.randomUUID()
const referenceKey = crypto.randomBytes(32)
const sourceRefs = new Map()
const bridgeRefs = new Map()
const operations = new Map()
let bridgeGeneration = ''
let snapshotWorker = ''
let snapshotRevision = -1
let snapshotTopology = -1
const maxOperations = 4096

function encodeFrame(kind, requestId, payload) {
  const body = Buffer.from(JSON.stringify({ schema: protocol, kind, requestId, payload }))
  if (body.length > maxFrameBytes) throw new Error('worker_output_too_large')
  const frame = Buffer.allocUnsafe(body.length + 4)
  frame.writeUInt32BE(body.length, 0)
  body.copy(frame, 4)
  return frame
}

function writeToDescriptor(frame) {
  let offset = 0
  while (offset < frame.length) {
    const written = writeSync(4, frame, offset, frame.length - offset)
    if (written === 0) throw new Error('worker_output_closed')
    offset += written
  }
}

function openTransport() {
  if (process.platform !== 'win32') {
    return {
      input: new Socket({ fd: 3, readable: true, writable: false, highWaterMark: maxFrameBytes }),
      write: writeToDescriptor
    }
  }
  const pipeName = process.env.EZAGENT_PLUGIN_WORKER_PIPE
  if (!pipeName?.startsWith(pipePrefix) || !pipeIdPattern.test(pipeName.slice(pipePrefix.length))) {
    throw new Error('worker_transport_unavailable')
  }
  const input = createConnection({ path: pipeName, highWaterMark: maxFrameBytes })
  return {
    input,
    write: frame => new Promise((resolve, reject) => {
      input.write(frame, error => error ? reject(error) : resolve())
    })
  }
}

async function* readFrames(input) {
  let pending = Buffer.alloc(0)
  for await (const chunk of input) {
    pending = Buffer.concat([pending, chunk])
    while (pending.length >= 4) {
      const length = pending.readUInt32BE(0)
      if (length < 2 || length > maxFrameBytes) throw new Error('worker_frame_invalid')
      if (pending.length < length + 4) break
      const frame = JSON.parse(pending.subarray(4, length + 4).toString('utf8'))
      pending = pending.subarray(length + 4)
      if (frame.schema !== protocol) throw new Error('worker_protocol_invalid')
      yield frame
    }
  }
  if (pending.length) throw new Error('worker_frame_truncated')
}

function endpointPath() {
  return path.join(os.homedir(), '.eypc', 'task-state', 'host.json')
}

function readEndpoint() {
  const value = JSON.parse(fs.readFileSync(endpointPath(), 'utf8'))
  if (value.schema !== 'eypc-task-state-v1' || !/^[a-f0-9]{32}$/.test(value.hostGeneration)
    || !/^[a-f0-9]{64}$/.test(value.token) || !Number.isInteger(value.port)
    || value.port < 1 || value.port > 65535) throw new Error('source_bridge_invalid')
  return value
}

function resetBridge(nextGeneration) {
  if (!nextGeneration || bridgeGeneration === nextGeneration) return
  if (bridgeGeneration) sourceGeneration = crypto.randomUUID()
  bridgeGeneration = nextGeneration
  sourceRefs.clear()
  bridgeRefs.clear()
  operations.clear()
}

function sourceRefFor(bridgeRef) {
  if (!bridgeRefPattern.test(bridgeRef)) throw new Error('source_reference_invalid')
  const existing = bridgeRefs.get(bridgeRef)
  if (existing) return existing
  const value = `h:${crypto.createHmac('sha256', referenceKey).update(bridgeRef).digest('hex').slice(0, 32)}`
  const previous = sourceRefs.get(value)
  if (previous && previous !== bridgeRef) throw new Error('source_reference_collision')
  bridgeRefs.set(bridgeRef, value)
  sourceRefs.set(value, bridgeRef)
  return value
}

function validSnapshot(value, workerGeneration) {
  return value && typeof value === 'object' && !Array.isArray(value)
    && uuidPattern.test(value.workerGeneration) && value.workerGeneration === workerGeneration
    && /^[a-f0-9]{32}$/.test(value.bridgeGeneration || '')
    && Number.isSafeInteger(value.packageRevision) && value.packageRevision >= 0
    && Number.isSafeInteger(value.topologyRevision) && value.topologyRevision >= 0
    && ['ready', 'degraded', 'unavailable'].includes(value.sourceStatus)
    && typeof value.complete === 'boolean' && Array.isArray(value.tasks)
}

function validRow(value) {
  return value && typeof value === 'object' && !Array.isArray(value)
    && bridgeRefPattern.test(value.taskRef) && ['running', 'waiting-input', 'waiting-approval', 'completed', 'stopped', 'unknown'].includes(value.phase)
    && (value.unread === null || typeof value.unread === 'boolean')
    && Number.isSafeInteger(value.semanticRevision) && value.semanticRevision >= 0
    && typeof value.canOpen === 'boolean'
}

function validTarget(value) {
  return value && typeof value === 'object' && !Array.isArray(value)
    && Object.keys(value).length === 7
    && uuidPattern.test(value.operationId) && uuidPattern.test(value.workerGeneration)
    && uuidPattern.test(value.sourceGeneration)
    && Number.isSafeInteger(value.packageRevision) && value.packageRevision >= 0
    && Number.isSafeInteger(value.topologyRevision) && value.topologyRevision >= 0
    && sourceRefPattern.test(value.taskRef)
    && Number.isSafeInteger(value.semanticRevision) && value.semanticRevision >= 0
}

function bridgeRequest(endpoint, requestPath, body) {
  const payload = body === undefined ? null : Buffer.from(JSON.stringify(body))
  return new Promise((resolve, reject) => {
    const request = http.request({
      hostname: '127.0.0.1', port: endpoint.port, method: 'POST', path: requestPath,
      headers: {
        Authorization: `Bearer ${endpoint.token}`,
        ...(payload ? { 'Content-Type': 'application/json', 'Content-Length': payload.length } : {})
      }, timeout: 3_000
    }, response => {
      const chunks = []
      let size = 0
      response.once('error', reject)
      response.on('data', chunk => {
        size += chunk.length
        if (size > maxBridgeBytes) {
          response.destroy(new Error('source_bridge_response_too_large'))
          return
        }
        chunks.push(chunk)
      })
      response.on('end', () => {
        if (response.statusCode !== 200) return reject(new Error(`source_bridge_status_${response.statusCode}`))
        try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))) } catch { reject(new Error('source_bridge_reply_invalid')) }
      })
    })
    request.once('timeout', () => request.destroy(new Error('source_bridge_timeout')))
    request.once('error', reject)
    if (payload) request.write(payload)
    request.end()
  })
}

function unavailableSnapshot(workerGeneration) {
  return {
    workerGeneration, sourceGeneration, packageRevision: 0, topologyRevision: 0,
    sourceStatus: 'unavailable', complete: false, tasks: []
  }
}

async function readSnapshot(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)
    || !uuidPattern.test(input.workerGeneration) || !input.request || typeof input.request !== 'object') {
    throw Object.assign(new Error('invalid_input'), { code: 'invalid_input' })
  }
  let reply
  try {
    const endpoint = readEndpoint()
    reply = await bridgeRequest(endpoint, sourceSnapshotPath, input)
    if (reply?.bridgeGeneration !== endpoint.hostGeneration) return unavailableSnapshot(input.workerGeneration)
  } catch { return unavailableSnapshot(input.workerGeneration) }
  if (!validSnapshot(reply, input.workerGeneration) || reply.tasks.length > 256
    || reply.complete && reply.sourceStatus !== 'ready'
    || !reply.complete && reply.tasks.some(row => row?.canOpen)
    || reply.tasks.some(row => !validRow(row))) return unavailableSnapshot(input.workerGeneration)
  resetBridge(reply.bridgeGeneration)
  if (snapshotWorker !== input.workerGeneration) {
    snapshotWorker = input.workerGeneration
    sourceRefs.clear()
    bridgeRefs.clear()
    operations.clear()
  }
  // Keep references for one frozen snapshot. Pending receipts retain their own target.
  if (snapshotRevision !== reply.packageRevision || snapshotTopology !== reply.topologyRevision) {
    sourceRefs.clear()
    bridgeRefs.clear()
    snapshotRevision = reply.packageRevision
    snapshotTopology = reply.topologyRevision
  }
  const tasks = reply.sourceStatus === 'unavailable' ? [] : reply.tasks.map(row => ({
    taskRef: sourceRefFor(row.taskRef), phase: row.phase, unread: row.unread,
    semanticRevision: row.semanticRevision, canOpen: row.canOpen
  }))
  return {
    workerGeneration: reply.workerGeneration,
    sourceGeneration,
    packageRevision: reply.packageRevision,
    topologyRevision: reply.topologyRevision,
    sourceStatus: reply.sourceStatus,
    complete: reply.complete,
    tasks
  }
}

function targetInput(input) {
  if (!validTarget(input)) throw Object.assign(new Error('invalid_input'), { code: 'invalid_input' })
  if (input.workerGeneration !== snapshotWorker || input.sourceGeneration !== sourceGeneration) return null
  const prior = operations.get(input.operationId)
  const bridgeRef = prior?.target.taskRef === input.taskRef ? prior.bridgeRef : sourceRefs.get(input.taskRef)
  if (!bridgeRef) return null
  return { ...input, bridgeRef }
}

async function invokeSource(action, input) {
  if (action === 'eypc.source.snapshot') return { result: await readSnapshot(input) }
  if (action !== 'eypc.source.open' && action !== 'eypc.source.open.status') {
    throw Object.assign(new Error('action_not_available'), { code: 'action_not_available' })
  }
  const target = targetInput(input)
  if (!target) return { result: { ...input, outcome: 'rejected' } }
  // Use the same authenticated endpoint for the generation check and the request.
  let endpoint
  try { endpoint = readEndpoint() } catch { return { result: { ...input, outcome: 'unknown' } } }
  if (endpoint.hostGeneration !== bridgeGeneration) return { result: { ...input, outcome: 'rejected' } }
  const previous = operations.get(target.operationId)
  if (previous && Object.keys(previous.target).some(key => previous.target[key] !== input[key])) {
    return { result: { ...input, outcome: 'rejected' } }
  }
  if (action === 'eypc.source.open' && previous) {
    return { result: { ...input, outcome: previous.outcome === 'visible' ? 'dispatched' : previous.outcome } }
  }
  if (action === 'eypc.source.open.status' && !previous) return { result: { ...input, outcome: 'unknown' } }
  if (action === 'eypc.source.open.status' && previous?.outcome === 'rejected') {
    return { result: { ...input, outcome: 'rejected' } }
  }
  if (action === 'eypc.source.open') {
    if (target.packageRevision !== snapshotRevision || target.topologyRevision !== snapshotTopology) {
      return { result: { ...input, outcome: 'rejected' } }
    }
    if (operations.size >= maxOperations) {
      for (const [id, item] of operations) {
        if (item.target.packageRevision !== snapshotRevision) operations.delete(id)
      }
      if (operations.size >= maxOperations) return { result: { ...input, outcome: 'rejected' } }
    }
    operations.set(target.operationId, { target: input, bridgeRef: target.bridgeRef, outcome: 'unknown' })
  }
  const body = {
    operationId: target.operationId,
    taskRef: target.bridgeRef,
    packageRevision: target.packageRevision,
    topologyRevision: target.topologyRevision,
    semanticRevision: target.semanticRevision
  }
  let reply
  try {
    reply = await bridgeRequest(endpoint, action === 'eypc.source.open' ? sourceOpenPath : sourceStatusPath, body)
  } catch {
    return { result: { ...input, outcome: 'unknown' } }
  }
  const outcome = action === 'eypc.source.open' && reply?.outcome === 'visible'
    ? 'dispatched' : sourceOutcomes.has(reply?.outcome) ? reply.outcome : 'unknown'
  if (action === 'eypc.source.open') operations.get(target.operationId).outcome = outcome
  else if (previous && outcome === 'visible') previous.outcome = 'visible'
  return { result: { ...input, outcome } }
}

async function run() {
  const { input, write } = openTransport()
  const frames = readFrames(input)
  const send = (kind, requestId, payload) => write(encodeFrame(kind, requestId, payload))
  let ready = false
  try {
    while (true) {
      const { done, value: frame } = await frames.next()
      if (done) return
      if (ready && frame.kind === 'shutdown') return
      if (!requestIdPattern.test(frame.requestId ?? '')) throw new Error('worker_request_invalid')
      if (!ready) {
        if (frame.kind !== 'hello' || frame.payload?.pluginId !== pluginId
          || frame.payload.protocol !== protocol || !/^[0-9a-f]{64}$/.test(frame.payload.manifestDigest ?? '')) {
          throw new Error('worker_handshake_invalid')
        }
        ready = true
        await send('ready', frame.requestId, { pluginId, protocol, maxConcurrency: 1 })
      } else if (frame.kind === 'invoke') {
        const { actionId, input: args, context } = frame.payload
        if (!actions.some(action => action.id === actionId) || context?.caller !== 'plugin') {
          await send('error', frame.requestId, { code: 'action_not_available', retryable: false })
          continue
        }
        try {
          await send('result', frame.requestId, await invokeSource(actionId, args))
        } catch (error) {
          if (error === stopWhileWaiting) return
          const code = ['invalid_input', 'action_not_available'].includes(error?.code) ? error.code : 'source_bridge_unavailable'
          await send('error', frame.requestId, { code, retryable: false })
        }
      } else if (frame.kind !== 'cancel') {
        throw new Error('worker_frame_invalid')
      }
    }
  } finally {
    input.destroy()
  }
}

run().catch(() => { process.exitCode = 70 })
