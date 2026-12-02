'use strict'

const assert = require('node:assert/strict')
const { execFileSync } = require('node:child_process')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const test = require('node:test')
const { edgeOffset, restoreAnchor } = require('../../preload/codex/float-placement.cjs')
const { exportFloatPresentation, exportFloatPresentationFile } = require('./float-presentation.cjs')

const bounds = { x: 0, y: 0, width: 1440, height: 900 }
const script = path.join(__dirname, 'float-presentation.cjs')

test('normal whitelist keeps explicit water and a whole screen name', () => {
  const name = '办公室A'
  const result = exportFloatPresentation({
    displayStyle: 'water',
    position: {
      version: 2,
      displayId: 'must-not-export',
      x: 12,
      y: 34,
      edge: 'bottom',
      edgeOffset: 0.25,
      displayHint: { bounds, label: name, internal: true }
    }
  })
  assert.deepEqual(result.value, {
    schema: 'ez.eypc.float-presentation-export.v1',
    displayStyle: 'water',
    position: {
      mode: 'edge',
      edge: 'bottom',
      fraction: 0.25,
      display: { name, ...bounds }
    }
  })
  assert.equal(JSON.stringify(result.value).includes('must-not-export'), false)
  const unnamed = exportFloatPresentation({
    displayStyle: 'water',
    position: {
      version: 2,
      edge: 'bottom',
      edgeOffset: 0.25,
      displayHint: { bounds, label: '办公室\u0001' }
    }
  })
  assert.equal(unnamed.value.position.display.name, null)
})

test('unsaved preference stays null instead of assuming water or an edge', () => {
  assert.deepEqual(exportFloatPresentation({
    position: { displayId: 'screen-1', x: null, y: null, edge: 'right' }
  }), {
    ok: true,
    value: { schema: 'ez.eypc.float-presentation-export.v1', displayStyle: null, position: null }
  })
})

test('rejected input keeps task records and unknown versions out', () => {
  assert.equal(exportFloatPresentation({ displayStyle: 'card', position: null, tasks: [] }).error.code, 'input_rejected')
  assert.equal(exportFloatPresentation({
    position: { version: 1, x: 20, y: 180, edge: 'left', displayHint: { bounds } }
  }).error.code, 'version_rejected')
  assert.equal(exportFloatPresentation({
    position: { x: 20, edge: 'left', displayHint: { bounds } }
  }).error.code, 'position_unrecoverable')
})

test('legacy position uses stored bounds, 5 DIP, and the old water and right defaults', () => {
  const explicit = { displayId: 'old-screen', x: 20, y: 180, edge: 'left', displayHint: { bounds, label: null } }
  const display = { bounds }
  const restored = restoreAnchor(explicit, display, 'card')
  const result = exportFloatPresentation({ displayStyle: 'card', position: explicit })
  assert.equal(result.value.position.fraction, edgeOffset(restored.anchor, display, restored.edge))
  assert.equal(result.value.position.edge, 'left')
  assert.equal(JSON.stringify(result.value).includes('old-screen'), false)

  const implicit = { x: 40, y: 80, displayHint: { bounds, label: '  ' } }
  const water = restoreAnchor(implicit, display, 'water')
  const exported = exportFloatPresentation({ position: implicit })
  assert.equal(exported.value.displayStyle, null)
  assert.equal(exported.value.position.edge, 'right')
  assert.equal(exported.value.position.fraction, edgeOffset(water.anchor, display, water.edge))
  assert.equal(exported.value.position.display.name, null)
  assert.equal(exportFloatPresentation({
    displayStyle: 'card',
    position: { x: 20, y: 180, edge: 'left' }
  }).error.code, 'position_unrecoverable')
})

test('cli reads only a bounded regular file supplied by the caller', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'eypc-float-export-'))
  const file = path.join(directory, 'preference.json')
  const link = path.join(directory, 'linked.json')
  const huge = path.join(directory, 'huge.json')
  fs.writeFileSync(file, JSON.stringify({
    displayStyle: 'edge',
    position: { version: 2, placed: 'free', displayId: 'hidden-display', x: 320, y: 48, edge: 'right', displayHint: { bounds } }
  }))
  fs.symlinkSync(file, link)
  fs.writeFileSync(huge, `{${' '.repeat(4096)}}`)
  assert.deepEqual(JSON.parse(execFileSync(process.execPath, [script, file], { encoding: 'utf8' })), {
    schema: 'ez.eypc.float-presentation-export.v1',
    displayStyle: 'edge',
    position: { mode: 'free', x: 320, y: 48, display: { name: null, ...bounds } }
  })
  assert.equal(exportFloatPresentationFile(link).error.code, 'input_rejected')
  assert.equal(exportFloatPresentationFile(huge).error.code, 'input_rejected')
  fs.rmSync(directory, { recursive: true })
})
