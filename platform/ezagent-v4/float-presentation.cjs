'use strict'

const fs = require('node:fs')
const { edgeOffset, restoreAnchor } = require('../../preload/codex/float-placement.cjs')

const SCHEMA = 'ez.eypc.float-presentation-export.v1'
const STYLES = ['water', 'card', 'edge']
const EDGES = ['top', 'right', 'bottom', 'left']
const FIELDS = ['displayStyle', 'position']
const MAX_EXPORT_BYTES = 4096
const MAX_ABS = 100000
const MAX_NAME_CHARS = 120
const DEFAULT_STYLE = 'water'

const finite = (value) => typeof value === 'number' && Number.isFinite(value)
const within = (value) => finite(value) && Math.abs(value) <= MAX_ABS
const horizontal = (edge) => edge === 'top' || edge === 'bottom'
const codePoints = (value) => Array.from(value)

function fail(code) {
  return { ok: false, error: { schema: SCHEMA, code } }
}

function usableName(label) {
  if (typeof label !== 'string') return null
  const chars = codePoints(label)
  if (label.trim() === '' || chars.length > MAX_NAME_CHARS || chars.some((char) => /\p{Cc}/u.test(char))) return null
  return label
}

function savedBounds(position) {
  const hint = position.displayHint
  if (!hint || typeof hint !== 'object' || Array.isArray(hint)) return { display: null }
  const bounds = hint.bounds
  if (!bounds || typeof bounds !== 'object' || Array.isArray(bounds)) return { display: null }
  const values = ['x', 'y', 'width', 'height'].map((key) => bounds[key])
  if (values.some((value) => finite(value) && !within(value))) return { error: true }
  if (!values.every(finite)) return { display: null }
  if (bounds.width <= 0 || bounds.height <= 0) return { error: true }
  return {
    display: {
      name: usableName(hint.label),
      x: bounds.x,
      y: bounds.y,
      width: bounds.width,
      height: bounds.height
    }
  }
}

function edgePosition(edge, fraction, display) {
  return { mode: 'edge', edge, fraction, display }
}

function accept(displayStyle, position) {
  const value = { schema: SCHEMA, displayStyle, position }
  const numbers = []
  if (position?.mode === 'free') numbers.push(position.x, position.y)
  if (position?.mode === 'edge') numbers.push(position.fraction)
  if (position?.display) numbers.push(position.display.x, position.display.y, position.display.width, position.display.height)
  if (numbers.some((value) => !within(value)) || (position?.mode === 'edge' && !(position.fraction >= 0 && position.fraction <= 1))) {
    return fail('position_unrecoverable')
  }
  if (Buffer.byteLength(JSON.stringify(value)) > MAX_EXPORT_BYTES) return fail('input_rejected')
  return { ok: true, value }
}

function reconstructFraction(position, style) {
  const saved = savedBounds(position)
  if (saved.error || !saved.display) return null
  const display = { bounds: saved.display }
  const restored = restoreAnchor(position, display, style)
  const anchor = restored.anchor
  const length = horizontal(restored.edge) ? saved.display.width - anchor.width : saved.display.height - anchor.height
  if (!(length > 0) || !EDGES.includes(restored.edge)) return null
  return { edge: restored.edge, fraction: edgeOffset(anchor, display, restored.edge), display: saved.display }
}

function exportFloatPresentation(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return fail('input_rejected')
  if (Object.keys(input).some((key) => !FIELDS.includes(key))) return fail('input_rejected')
  const stylePresent = Object.hasOwn(input, 'displayStyle') && input.displayStyle !== null
  if (stylePresent && !STYLES.includes(input.displayStyle)) return fail('style_rejected')
  const displayStyle = stylePresent ? input.displayStyle : null
  if (!Object.hasOwn(input, 'position') || input.position === null) return accept(displayStyle, null)
  const position = input.position
  if (!position || typeof position !== 'object' || Array.isArray(position)) return fail('input_rejected')
  if (Object.hasOwn(position, 'version') && position.version !== 2) return fail('version_rejected')

  const saved = savedBounds(position)
  if (saved.error) return fail('position_unrecoverable')
  if (position.placed === 'free') {
    if (position.version !== 2 || !within(position.x) || !within(position.y)) return fail('position_unrecoverable')
    return accept(displayStyle, { mode: 'free', x: position.x, y: position.y, display: saved.display })
  }
  if (finite(position.edgeOffset)) {
    const edge = EDGES.includes(position.edge) ? position.edge : 'right'
    return accept(displayStyle, edgePosition(edge, Math.min(1, Math.max(0, position.edgeOffset)), saved.display))
  }
  if (finite(position.x) || finite(position.y)) {
    if (!within(position.x) || !within(position.y)) return fail('position_unrecoverable')
    const restored = reconstructFraction(position, displayStyle ?? DEFAULT_STYLE)
    if (!restored) return fail('position_unrecoverable')
    return accept(displayStyle, edgePosition(restored.edge, restored.fraction, restored.display))
  }
  return accept(displayStyle, null)
}

function exportFloatPresentationFile(file) {
  let stat
  try {
    stat = fs.lstatSync(file)
  } catch {
    return fail('input_rejected')
  }
  if (!stat.isFile() || stat.size > MAX_EXPORT_BYTES) return fail('input_rejected')
  let fd
  try {
    fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW)
  } catch {
    return fail('input_rejected')
  }
  try {
    const buffer = Buffer.alloc(MAX_EXPORT_BYTES + 1)
    const size = fs.readSync(fd, buffer, 0, buffer.length, 0)
    if (size > MAX_EXPORT_BYTES) return fail('input_rejected')
    try {
      return exportFloatPresentation(JSON.parse(buffer.subarray(0, size).toString('utf8')))
    } catch {
      return fail('input_rejected')
    }
  } finally {
    fs.closeSync(fd)
  }
}

function main(argv = process.argv.slice(2)) {
  if (argv.length !== 1 || !argv[0]) {
    process.stderr.write('Usage: node platform/ezagent-v4/float-presentation.cjs TWO_FIELD_JSON\n')
    return 2
  }
  const result = exportFloatPresentationFile(argv[0])
  process.stdout.write(`${JSON.stringify(result.ok ? result.value : result.error)}\n`)
  return result.ok ? 0 : 1
}

module.exports = { SCHEMA, MAX_EXPORT_BYTES, exportFloatPresentation, exportFloatPresentationFile, main }

if (require.main === module) process.exit(main())
