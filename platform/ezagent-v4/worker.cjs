'use strict'

const { createReadStream, writeSync } = require('node:fs')
const { createPlatformCompanion } = require('./companion.cjs')
const { pluginId, actions } = require('./registration.json')

const protocol = 'ez.plugin-worker.v2'
const maxFrameBytes = 65536
const requestIdPattern = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/

function send(kind, requestId, payload) {
  const body = Buffer.from(JSON.stringify({ schema: protocol, kind, requestId, payload }))
  if (body.length > maxFrameBytes) throw new Error('worker_output_too_large')
  const frame = Buffer.allocUnsafe(body.length + 4)
  frame.writeUInt32BE(body.length, 0)
  body.copy(frame, 4)
  let offset = 0
  while (offset < frame.length) {
    const written = writeSync(4, frame, offset, frame.length - offset)
    if (written === 0) throw new Error('worker_output_closed')
    offset += written
  }
}

async function run() {
  const companion = createPlatformCompanion()
  const input = createReadStream(null, { fd: 3, autoClose: false, highWaterMark: maxFrameBytes })
  let pending = Buffer.alloc(0)
  let ready = false
  try {
    for await (const chunk of input) {
      pending = Buffer.concat([pending, chunk])
      while (pending.length >= 4) {
        const length = pending.readUInt32BE(0)
        if (length < 2 || length > maxFrameBytes) throw new Error('worker_frame_invalid')
        if (pending.length < length + 4) break
        const frame = JSON.parse(pending.subarray(4, length + 4).toString('utf8'))
        pending = pending.subarray(length + 4)
        if (frame.schema !== protocol) throw new Error('worker_protocol_invalid')
        if (ready && frame.kind === 'shutdown') return
        if (!requestIdPattern.test(frame.requestId ?? '')) throw new Error('worker_request_invalid')

        if (!ready) {
          if (frame.kind !== 'hello' || frame.payload?.pluginId !== pluginId
            || frame.payload.protocol !== protocol || !/^[0-9a-f]{64}$/.test(frame.payload.manifestDigest ?? '')) {
            throw new Error('worker_handshake_invalid')
          }
          ready = true
          send('ready', frame.requestId, { pluginId, protocol, maxConcurrency: 1 })
        } else if (frame.kind === 'invoke') {
          const { actionId, input: args, context } = frame.payload
          if (actionId !== actions[0].id || context?.caller !== 'ui') {
            send('error', frame.requestId, { code: 'action_not_available', retryable: false })
          } else if (!args || typeof args !== 'object' || Array.isArray(args) || Object.keys(args).length) {
            send('error', frame.requestId, { code: 'invalid_input', retryable: false })
          } else {
            send('result', frame.requestId, { result: companion.readSnapshot() })
          }
        } else if (frame.kind !== 'cancel') {
          throw new Error('worker_frame_invalid')
        }
      }
    }
    if (pending.length) throw new Error('worker_frame_truncated')
  } finally {
    companion.close()
    input.destroy()
  }
}

run().catch(() => { process.exitCode = 70 })
