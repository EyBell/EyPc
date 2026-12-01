'use strict'

const assert = require('node:assert/strict')
const test = require('node:test')
const { createPlatformCompanion } = require('./companion.cjs')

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
