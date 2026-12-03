'use strict'

const { writeSync } = require('node:fs')
const { Socket, createConnection } = require('node:net')
const { randomUUID } = require('node:crypto')
const { createPlatformCompanion } = require('./companion.cjs')
const { invokeCompanion } = require('./source-handoff.cjs')
const { pluginId, actions } = require('./registration.json')

const protocol = 'ez.plugin-worker.v2'
const maxFrameBytes = 65536
const stopWhileWaiting = Symbol('stopWhileWaiting')
const requestIdPattern = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/
const pipePrefix = String.raw`\\.\pipe\ezagent-plugin-`
const pipeIdPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/
const rejectedInputs = new Set([
  'invalid_input', 'snapshot_expired', 'snapshot_identity_mismatch', 'snapshot_offset_invalid',
  'snapshot_limit_exceeded', 'source_snapshot_unavailable', 'action_not_available'
])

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
      input.write(frame, error => {
        if (error) reject(error)
        else resolve()
      })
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

async function run() {
  const { input, write } = openTransport()
  const companion = createPlatformCompanion()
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
        const known = actions.some(action => action.id === actionId)
        if (!known || context?.caller !== 'ui') {
          await send('error', frame.requestId, { code: 'action_not_available', retryable: false })
          continue
        }
        try {
          const result = await invokeCompanion(companion, actionId, args, async (method, params) => {
            const hostRequestId = `source:${randomUUID()}`
            await send('host_call', hostRequestId, { invocationId: frame.requestId, method, params })
            const pending = await frames.next()
            const reply = pending.value
            if (pending.done || reply.kind === 'shutdown'
              || (reply.kind === 'cancel' && reply.requestId === frame.requestId)) {
              throw stopWhileWaiting
            }
            if (reply.kind !== 'host_result' || reply.requestId !== hostRequestId
              || !reply.payload || typeof reply.payload !== 'object' || Array.isArray(reply.payload)) {
              throw new Error('worker_source_reply_invalid')
            }
            return reply.payload
          })
          await send('result', frame.requestId, { result })
        } catch (error) {
          if (error === stopWhileWaiting) return
          if (!rejectedInputs.has(error.code)) throw error
          await send('error', frame.requestId, { code: error.code, retryable: false })
        }
      } else if (frame.kind !== 'cancel') {
        throw new Error('worker_frame_invalid')
      }
    }
  } finally {
    companion.close()
    input.destroy()
  }
}

run().catch(() => { process.exitCode = 70 })
