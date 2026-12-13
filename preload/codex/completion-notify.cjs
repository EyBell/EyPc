'use strict'

const crypto = require('node:crypto')
const http = require('node:http')
const os = require('node:os')
const path = require('node:path')
const { spawn } = require('node:child_process')
const { setTimeout, clearTimeout } = require('node:timers')

const CODEX_COMPLETION_NOTIFY_PATH = '/v1/codex/completion-notify'
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const TURN_ID = /^[A-Za-z0-9._:-]{1,256}$/
const MAX_MESSAGE_BYTES = 512
const TIMEOUT_MS = 750
const RETRY_DELAYS_MS = [100, 350]
const RECENT_LIMIT = 256

function scopeKey(directory) {
  return directory ? crypto.createHash('sha256').update(path.resolve(directory)).digest('hex') : ''
}

function turnIdentity(threadId, turnId) {
  return typeof threadId === 'string' && UUID.test(threadId) && typeof turnId === 'string' && TURN_ID.test(turnId)
    ? { threadId, turnId } : null
}

function createCodexCompletionReceiver({ codexHome, onCompletion }) {
  const recent = new Set()
  return async function receive(request, response) {
    const length = Number(request.headers['content-length'])
    if (!Number.isSafeInteger(length) || length < 1 || length > MAX_MESSAGE_BYTES) {
      response.writeHead(400, { Connection: 'close' }).end()
      return
    }
    const deadline = setTimeout(() => request.destroy(), TIMEOUT_MS).unref()
    let status = 400
    try {
      const bytes = Buffer.alloc(length)
      let offset = 0
      for await (const chunk of request) {
        if (offset + chunk.length > length) throw new Error('invalid length')
        chunk.copy(bytes, offset)
        offset += chunk.length
      }
      if (offset !== length) throw new Error('incomplete request')
      const value = JSON.parse(bytes.toString('utf8'))
      const scope = scopeKey(codexHome())
      const completion = turnIdentity(value?.threadId, value?.turnId)
      if (value && Object.keys(value).length === 3 && scope && value.scope === scope && completion) {
        const key = `${scope}:${completion.threadId}:${completion.turnId}`
        status = 409
        if (recent.has(key) || onCompletion(completion, Date.now()) === true) {
          recent.add(key)
          if (recent.size > RECENT_LIMIT) recent.delete(recent.values().next().value)
          status = 204
        }
      }
    } catch {
      status = 400
    } finally {
      clearTimeout(deadline)
    }
    if (!response.destroyed) response.writeHead(status, { Connection: 'close' }).end()
  }
}

function sendCodexCompletion(payload, directory) {
  let value
  try { value = JSON.parse(payload) } catch { return }
  if (value?.type !== 'agent-turn-complete') return
  const completion = turnIdentity(value['thread-id'], value['turn-id'])
  if (!completion) return
  const scope = scopeKey(process.env.CODEX_HOME?.trim() || path.join(os.homedir(), '.codex'))
  return deliverCompletion(JSON.stringify({ ...completion, scope }), directory, 0)
}

// Only the validated wake identity survives a retry. Re-read the endpoint
// after a host rollover. The receiver coalesces a lost acknowledgement.
function deliverCompletion(body, directory, attempt) {
  let settled = false
  function finish(retry) {
    if (settled) return
    settled = true
    if (retry && attempt < RETRY_DELAYS_MS.length) {
      setTimeout(() => deliverCompletion(body, directory, attempt + 1), RETRY_DELAYS_MS[attempt])
    }
  }
  try {
    const { HOST, readTaskStateEndpoint } = require('../companion/task-state-bridge.cjs')
    const endpoint = readTaskStateEndpoint(directory)
    if (!endpoint) return finish(true)
    const request = http.request({
      hostname: HOST, port: endpoint.port, path: CODEX_COMPLETION_NOTIFY_PATH, method: 'POST', agent: false,
      headers: { Authorization: `Bearer ${endpoint.token}`, 'Content-Length': Buffer.byteLength(body) }
    }, response => {
      response.resume()
      finish(response.statusCode === 409 || response.statusCode === 503)
    })
    const deadline = setTimeout(() => request.destroy(), TIMEOUT_MS).unref()
    request.once('close', () => { clearTimeout(deadline); finish(true) })
    request.once('error', () => finish(true))
    request.end(body)
    return request
  } catch {
    finish(true)
  }
}

module.exports = { CODEX_COMPLETION_NOTIFY_PATH, createCodexCompletionReceiver, sendCodexCompletion }

if (require.main === module) {
  const args = process.argv.slice(2)
  const payload = args.pop()
  try { sendCodexCompletion(payload) } catch {}
  if (args[0]) {
    const original = spawn(args[0], [...args.slice(1), payload], { stdio: 'inherit', windowsHide: true })
    original.on('error', () => { process.exitCode = 1 })
    original.on('exit', (code) => { process.exitCode = code ?? 1 })
  }
}
