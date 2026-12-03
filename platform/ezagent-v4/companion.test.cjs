'use strict'

const assert = require('node:assert/strict')
const test = require('node:test')
const { createPlatformCompanion, PAGE_SIZE } = require('./companion.cjs')

test('a source-free V7 Worker reports unavailable and incomplete', () => {
  const companion = createPlatformCompanion()
  try {
    const snapshot = companion.readSnapshot()
    assert.equal(snapshot.sourceStatus, 'unavailable')
    assert.equal(snapshot.complete, false)
    assert.deepEqual(snapshot.tasks, [])
  } finally {
    companion.close()
  }
})

test('projection keeps only anonymous visible root state and rotates references on restart', () => {
  const snapshot = {
    packageRevision: 5,
    topologyRevision: 2,
    providerHealth: { codex: { status: 'ready' } },
    complete: true,
    tasks: [
      {
        key: 'fixture-private-thread-id', provider: 'codex', originalTitle: 'fixture-private-title',
        projectName: 'fixture-private-directory', actionAlias: 'fixture-private-alias',
        phase: 'waiting-input', unreadKnown: false, semanticRevision: 3
      },
      { key: 'fixture-hidden', provider: 'codex', hidden: true },
      { key: 'fixture-other-provider', provider: 'claude' }
    ]
  }
  const kernel = { getLatest: () => snapshot, close() {} }
  const first = createPlatformCompanion(kernel)
  const second = createPlatformCompanion(kernel)
  const projected = first.readSnapshot()
  const changed = second.readSnapshot()
  assert.equal(projected.complete, true)
  assert.equal(projected.packageRevision, 5)
  assert.equal(projected.topologyRevision, 2)
  assert.equal(projected.tasks.length, 1)
  assert.deepEqual(projected.tasks[0], {
    taskRef: projected.tasks[0].taskRef,
    phase: 'waiting-input',
    unread: null,
    semanticRevision: 3,
    canOpen: false
  })
  assert.match(projected.tasks[0].taskRef, /^h:[a-f0-9]{32}$/)
  assert.deepEqual(first.readSnapshot(), projected)
  assert.notEqual(changed.workerGeneration, projected.workerGeneration)
  assert.notEqual(changed.tasks[0].taskRef, projected.tasks[0].taskRef)
  assert.doesNotMatch(JSON.stringify(projected), /fixture-private/)
  first.close()
  second.close()
})


function syntheticRoots(count, patch = {}) {
  const tasks = Array.from({ length: count }, (_, index) => ({
    key: `synthetic-root-${index}`,
    provider: 'codex',
    originalTitle: 'synthetic-private-title',
    phase: 'running',
    unreadKnown: true,
    unread: false,
    semanticRevision: index
  }))
  tasks.push({ key: 'synthetic-hidden', provider: 'codex', hidden: true, originalTitle: 'synthetic-private-title' })
  tasks.push({ key: 'synthetic-other', provider: 'claude', originalTitle: 'synthetic-private-title' })
  return {
    packageRevision: 7,
    topologyRevision: 4,
    providerHealth: { codex: { status: 'ready' } },
    complete: true,
    tasks,
    ...patch
  }
}

function pagingCompanion(snapshot, now = () => 0) {
  let reads = 0
  const kernel = {
    getLatest() { reads += 1; return snapshot },
    close() {}
  }
  return { companion: createPlatformCompanion(kernel, { now }), reads: () => reads }
}

test('1349 synthetic roots page without mixing a newer package', () => {
  const snapshot = syntheticRoots(1349)
  let clock = 1000
  const { companion, reads } = pagingCompanion(snapshot, () => clock)
  const first = companion.readSnapshotPage({})
  const identity = {
    workerGeneration: first.workerGeneration,
    packageRevision: first.packageRevision,
    topologyRevision: first.topologyRevision
  }
  const pages = [first]
  let offset = PAGE_SIZE
  while (pages.at(-1).tasks.length === PAGE_SIZE) {
    pages.push(companion.readSnapshotPage({ ...identity, offset }))
    offset += PAGE_SIZE
  }
  assert.deepEqual(pages.map(page => page.tasks.length), [256, 256, 256, 256, 256, 69])
  assert.equal(pages.reduce((sum, page) => sum + page.tasks.length, 0), 1349)
  for (const page of pages) {
    assert.equal(page.workerGeneration, first.workerGeneration)
    assert.equal(page.packageRevision, 7)
    assert.equal(page.topologyRevision, 4)
    assert.equal(page.sourceStatus, 'ready')
    assert.equal(page.complete, true)
    assert.ok(page.tasks.every(task => task.canOpen === false))
  }
  assert.equal(reads(), 1)
  snapshot.packageRevision = 8
  snapshot.tasks.push({ key: 'synthetic-added', provider: 'codex', phase: 'running', unreadKnown: false, semanticRevision: 1 })
  assert.equal(companion.readSnapshotPage({}).packageRevision, 7)
  assert.equal(reads(), 1)
  const legacy = companion.readSnapshot()
  assert.equal(legacy.tasks.length, 256)
  assert.equal(legacy.complete, false)
  assert.equal(legacy.packageRevision, 8)
  assert.equal(legacy.tasks[0].taskRef, first.tasks[0].taskRef)
  assert.doesNotMatch(JSON.stringify(pages), /synthetic-private/)
  const frame = Buffer.from(JSON.stringify({ schema: 'ez.plugin-worker.v2', kind: 'result', requestId: 'page-1', payload: { result: first } }))
  assert.ok(frame.length + 4 <= 65536)
  assert.throws(() => companion.readSnapshotPage({ ...identity, offset: 1536 }), error => error.code === 'snapshot_offset_invalid')
  assert.throws(() => companion.readSnapshotPage({ ...identity, offset: 128 }), error => error.code === 'snapshot_offset_invalid')
  assert.throws(() => companion.readSnapshotPage({ ...identity, workerGeneration: '00000000-0000-4000-8000-000000000000', offset: 0 }), error => error.code === 'snapshot_identity_mismatch')
  clock = 6000
  assert.throws(() => companion.readSnapshotPage({ ...identity, offset: 256 }), error => error.code === 'snapshot_expired')
  const renewed = companion.readSnapshotPage({})
  assert.equal(renewed.packageRevision, 8)
  assert.equal(renewed.tasks.length, 256)
  assert.equal(reads(), 3)
  companion.close()
})

test('an exact page waits for an empty tail and unavailable stays closed', () => {
  const exact = syntheticRoots(512)
  const paging = pagingCompanion(exact)
  const first = paging.companion.readSnapshotPage({})
  const tail = paging.companion.readSnapshotPage({
    workerGeneration: first.workerGeneration,
    packageRevision: first.packageRevision,
    topologyRevision: first.topologyRevision,
    offset: 512
  })
  assert.equal(tail.tasks.length, 0)
  assert.equal(tail.complete, true)
  assert.equal(tail.packageRevision, first.packageRevision)
  assert.throws(() => paging.companion.readSnapshotPage({
    workerGeneration: first.workerGeneration,
    packageRevision: first.packageRevision,
    topologyRevision: first.topologyRevision,
    offset: 768
  }), error => error.code === 'snapshot_offset_invalid')
  paging.companion.close()

  const closed = syntheticRoots(3, { providerHealth: { codex: { status: 'missing' } } })
  const unavailable = pagingCompanion(closed).companion
  const page = unavailable.readSnapshotPage({})
  assert.equal(page.sourceStatus, 'unavailable')
  assert.equal(page.complete, false)
  assert.deepEqual(page.tasks, [])
  unavailable.close()
})

test('more than 10000 roots fails instead of truncating a complete page', () => {
  const snapshot = syntheticRoots(10001)
  const { companion } = pagingCompanion(snapshot)
  assert.throws(() => companion.readSnapshotPage({}), error => error.code === 'snapshot_limit_exceeded')
  const legacy = companion.readSnapshot()
  assert.equal(legacy.tasks.length, 256)
  assert.equal(legacy.complete, false)
  assert.throws(() => companion.readSnapshotPage({ offset: 0 }), error => error.code === 'invalid_input')
  companion.close()
})
