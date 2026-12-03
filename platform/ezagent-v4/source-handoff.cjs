'use strict'

const { pageInput, reject, PAGE_SIZE } = require('./companion.cjs')

const SNAPSHOT = 'eypc.companion.snapshot'
const PAGE = 'eypc.companion.snapshot.page'
const OPEN = 'eypc.companion.open'
const STATUS = 'eypc.companion.open-status'
const SOURCE_OFF = 'plugin_host_call_unavailable'
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const taskRefPattern = /^h:[0-9a-f]{32}$/
const phases = new Set(['running', 'waiting-input', 'waiting-approval', 'completed', 'stopped', 'unknown'])
const sourceStates = new Set(['ready', 'degraded', 'unavailable'])
const dispatchOutcomes = new Set(['dispatched', 'rejected', 'unknown'])
const statusOutcomes = new Set([...dispatchOutcomes, 'visible'])
const snapshotFields = ['workerGeneration', 'sourceGeneration', 'packageRevision', 'topologyRevision', 'sourceStatus', 'complete', 'tasks']
const rowFields = ['taskRef', 'phase', 'unread', 'semanticRevision', 'canOpen']
const openFields = ['operationId', 'workerGeneration', 'sourceGeneration', 'packageRevision', 'topologyRevision', 'taskRef', 'semanticRevision']
const receiptFields = [...openFields, 'outcome']

function matchesFields(value, fields) {
  return value && typeof value === 'object' && !Array.isArray(value)
    && Object.keys(value).length === fields.length && fields.every(field => Object.hasOwn(value, field))
}

function matchesText(pattern, value) {
  return typeof value === 'string' && pattern.test(value)
}

function isRevision(value) {
  return Number.isSafeInteger(value) && value >= 0
}

function isSourcePage(value, generation, page) {
  if (!matchesFields(value, snapshotFields)
    || value.workerGeneration !== generation
    || !matchesText(uuidPattern, value.sourceGeneration)
    || !isRevision(value.packageRevision) || !isRevision(value.topologyRevision)
    || !sourceStates.has(value.sourceStatus) || typeof value.complete !== 'boolean'
    || !Array.isArray(value.tasks) || value.tasks.length > PAGE_SIZE
    || (value.complete && value.sourceStatus !== 'ready')
    || (value.sourceStatus === 'unavailable' && value.tasks.length !== 0)
    || (!page.start && (
      value.packageRevision !== page.packageRevision || value.topologyRevision !== page.topologyRevision
    ))) return false

  const refs = new Set()
  for (const row of value.tasks) {
    if (!matchesFields(row, rowFields)
      || !matchesText(taskRefPattern, row.taskRef) || refs.has(row.taskRef)
      || !phases.has(row.phase) || !isRevision(row.semanticRevision)
      || (row.unread !== null && typeof row.unread !== 'boolean')
      || typeof row.canOpen !== 'boolean' || (row.canOpen && !value.complete)) return false
    refs.add(row.taskRef)
  }
  return true
}

function isOpenTarget(value) {
  return matchesFields(value, openFields)
    && ['operationId', 'workerGeneration', 'sourceGeneration'].every(field => matchesText(uuidPattern, value[field]))
    && ['packageRevision', 'topologyRevision', 'semanticRevision'].every(field => isRevision(value[field]))
    && matchesText(taskRefPattern, value.taskRef)
}

async function invokeCompanion(companion, action, input, callHost) {
  if (action === SNAPSHOT || action === PAGE) {
    const page = pageInput(input)
    if (action === SNAPSHOT && !page.start) reject('invalid_input')
    if (!page.start && page.workerGeneration !== companion.workerGeneration) reject('snapshot_identity_mismatch')
    const reply = await callHost('eypc.source.snapshot', { workerGeneration: companion.workerGeneration, request: input })
    if (reply.error?.code === SOURCE_OFF) {
      return action === SNAPSHOT ? companion.readSnapshot() : companion.readSnapshotPage(input)
    }
    if (!isSourcePage(reply.result, companion.workerGeneration, page)) reject('source_snapshot_unavailable')
    return reply.result
  }

  if (action !== OPEN && action !== STATUS) reject('action_not_available')
  if (!isOpenTarget(input)) reject('invalid_input')
  if (input.workerGeneration !== companion.workerGeneration) return { ...input, outcome: 'rejected' }
  const dispatch = action === OPEN
  const reply = await callHost(dispatch ? 'eypc.source.open' : 'eypc.source.open.status', input)
  const receipt = reply.result
  const allowedOutcomes = dispatch ? dispatchOutcomes : statusOutcomes
  if (matchesFields(receipt, receiptFields) && allowedOutcomes.has(receipt.outcome)
    && openFields.every(field => receipt[field] === input[field])) return receipt
  return { ...input, outcome: dispatch && reply.error?.code === SOURCE_OFF ? 'rejected' : 'unknown' }
}

module.exports = { invokeCompanion }
