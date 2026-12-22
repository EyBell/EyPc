import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'

const root = resolve(import.meta.dirname, '..')
const distDir = resolve(root, 'dist')
const publicDir = resolve(root, 'public')
const asarPackage = '@electron/asar@4.3.1'

function fail(message) {
  throw new Error(`uTools ASAR packaging failed: ${message}`)
}

function digest(bytes) {
  return createHash('sha256').update(bytes).digest('hex')
}

function readRequired(path, label) {
  if (!existsSync(path)) fail(`${label} is missing: ${path}`)
  const stats = lstatSync(path)
  if (!stats.isFile() || stats.isSymbolicLink()) fail(`${label} must be a regular file: ${path}`)
  return readFileSync(path)
}

function readJson(path, label) {
  try {
    return JSON.parse(readRequired(path, label))
  } catch (error) {
    fail(`${label} is not valid JSON: ${error.message}`)
  }
}

function walkFiles(directory, prefix = '') {
  const result = []
  for (const entry of readdirSync(directory, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    if (['.DS_Store', 'Thumbs.db', 'desktop.ini'].includes(entry.name) || entry.name.startsWith('._')) continue
    const absolute = join(directory, entry.name)
    const name = prefix ? `${prefix}/${entry.name}` : entry.name
    if (entry.isDirectory()) result.push(...walkFiles(absolute, name))
    else if (entry.isFile()) result.push(name)
    else fail(`unsupported dist entry: ${name}`)
  }
  return result
}

function readAsar(file) {
  const bytes = readRequired(file, 'ASAR')
  if (bytes.length < 16 || bytes.readUInt32LE(0) !== 4) fail('invalid ASAR header')
  const headerSize = bytes.readUInt32LE(4)
  const jsonSize = bytes.readUInt32LE(12)
  if (jsonSize < 2 || 16 + jsonSize > bytes.length || headerSize < jsonSize) fail('invalid ASAR header lengths')
  let header
  try {
    header = JSON.parse(bytes.subarray(16, 16 + jsonSize).toString('utf8'))
  } catch (error) {
    fail(`invalid ASAR header JSON: ${error.message}`)
  }
  const entries = new Map()
  const visit = (node, prefix = '') => {
    for (const [name, entry] of Object.entries(node?.files || {})) {
      const path = prefix ? `${prefix}/${name}` : name
      if (entry.files) visit(entry, path)
      else entries.set(path, entry)
    }
  }
  visit(header)
  return { bytes, entries, dataStart: 8 + headerSize }
}

function readAsarEntry(archive, archivePath, name) {
  const entry = archive.entries.get(name)
  if (!entry || !Number.isInteger(entry.size) || !/^\d+$/.test(String(entry.offset || '0'))) {
    fail(`ASAR is missing or has an invalid entry: ${name}`)
  }
  if (entry.unpacked) {
    return readRequired(`${archivePath}.unpacked/${name}`, `ASAR unpacked entry ${name}`)
  }
  const start = archive.dataStart + Number(entry.offset)
  const end = start + entry.size
  if (start < archive.dataStart || end > archive.bytes.length) fail(`ASAR entry is out of range: ${name}`)
  return archive.bytes.subarray(start, end)
}

function runtimeIdentity(path) {
  const requireFromPath = createRequire(path)
  try {
    return requireFromPath(path)
  } catch (error) {
    fail(`cannot load runtime identity ${path}: ${error.message}`)
  }
}

function validateDist() {
  const publicManifest = readRequired(join(publicDir, 'plugin.json'), 'public/plugin.json')
  const distManifest = readRequired(join(distDir, 'plugin.json'), 'dist/plugin.json')
  const publicIdentity = readRequired(join(publicDir, 'runtime-identity.cjs'), 'public/runtime-identity.cjs')
  const distIdentity = readRequired(join(distDir, 'runtime-identity.cjs'), 'dist/runtime-identity.cjs')
  if (!publicManifest.equals(distManifest)) fail('dist/plugin.json differs from public/plugin.json')
  if (!publicIdentity.equals(distIdentity)) fail('dist/runtime-identity.cjs differs from public/runtime-identity.cjs')
  const manifest = readJson(join(distDir, 'plugin.json'), 'dist/plugin.json')
  const identity = runtimeIdentity(join(distDir, 'runtime-identity.cjs'))
  if (manifest.pluginName !== 'EyPc' || manifest.name !== 'zsccxdt8') fail('dist/plugin.json is not the EyPc manifest')
  if (typeof manifest.version !== 'string' || manifest.version.length === 0) fail('dist/plugin.json version must be a non-empty string')
  if (identity.packageVersion !== manifest.version) fail(`Runtime Identity packageVersion ${identity.packageVersion || '-'} differs from manifest version ${manifest.version}`)
  if (identity.artifactState !== 'artifact-ready') fail('dist runtime identity is not artifact-ready')
  return { manifest, identity, files: walkFiles(distDir) }
}

function verifyAsar(archivePath, expected = validateDist()) {
  const archive = readAsar(archivePath)
  const expectedFiles = new Set(expected.files)
  const actualFiles = new Set(archive.entries.keys())
  if (actualFiles.size !== expectedFiles.size || [...expectedFiles].some(name => !actualFiles.has(name))) {
    const missing = [...expectedFiles].filter(name => !actualFiles.has(name))
    const extra = [...actualFiles].filter(name => !expectedFiles.has(name))
    fail(`ASAR file inventory differs from dist, missing=${missing.join(',') || '-'} extra=${extra.join(',') || '-'}`)
  }
  for (const name of expected.files) {
    const expectedBytes = readRequired(join(distDir, name), `dist/${name}`)
    const actualBytes = readAsarEntry(archive, archivePath, name)
    if (!actualBytes.equals(expectedBytes)) fail(`ASAR entry differs from dist/${name}`)
  }
  const asarManifestBytes = readAsarEntry(archive, archivePath, 'plugin.json')
  const asarIdentityBytes = readAsarEntry(archive, archivePath, 'runtime-identity.cjs')
  if (!asarManifestBytes.equals(readRequired(join(distDir, 'plugin.json'), 'dist/plugin.json'))) fail('ASAR manifest differs from dist/plugin.json')
  if (!asarIdentityBytes.equals(readRequired(join(distDir, 'runtime-identity.cjs'), 'dist/runtime-identity.cjs')))
    fail('ASAR runtime identity differs from dist/runtime-identity.cjs')
  const stats = statSync(archivePath)
  return {
    artifact: archivePath,
    sha256: digest(readRequired(archivePath, 'ASAR')),
    bytes: stats.size,
    fileCount: expected.files.length,
    pluginVersion: expected.manifest.version,
    runtimeIdentity: {
      coreVersion: expected.identity.coreVersion,
      hostAssetId: expected.identity.hostAssetId,
      rendererAssetId: expected.identity.rendererAssetId,
      builtAt: expected.identity.builtAt,
      builtAtLocal: expected.identity.builtAtLocal,
      packageVersion: expected.identity.packageVersion
    }
  }
}

function pack(input, output) {
  if (resolve(input) !== distDir) fail(`packaging input must be the canonical dist directory: ${distDir}`)
  if (existsSync(output)) fail(`refusing to overwrite an existing ASAR: ${output}`)
  mkdirSync(resolve(output, '..'), { recursive: true })
  const result = spawnSync('npm', [
    'exec', '--yes', '--package', asarPackage, '--', 'asar', 'pack', distDir, output, '--unpack', '*.node'
  ], { cwd: root, stdio: 'inherit' })
  if (result.error) fail(`ASAR pack command failed to start: ${result.error.message}`)
  if (result.status !== 0) fail(`ASAR pack command exited with ${result.status}`)
}

const args = process.argv.slice(2)
const verifyPath = args[0] === '--verify' ? args[1] : null
const outputIndex = args.indexOf('--output')
const outputPath = outputIndex >= 0 ? args[outputIndex + 1] : null
if ((verifyPath && outputPath) || (!verifyPath && !outputPath) || args.some((arg, index) => arg === '--verify' && index !== 0)) {
  fail('usage: node scripts/package-utools-asar.mjs --output /absolute/path/EyPc.asar | --verify /absolute/path/EyPc.asar')
}
if (outputIndex >= 0 && (!outputPath || outputIndex !== 0 || args.length !== 2)) fail('usage: node scripts/package-utools-asar.mjs --output /absolute/path/EyPc.asar')
if (verifyPath && args.length !== 2) fail('usage: node scripts/package-utools-asar.mjs --verify /absolute/path/EyPc.asar')

const expected = validateDist()
if (verifyPath) {
  console.log(JSON.stringify(verifyAsar(resolve(verifyPath), expected), null, 2))
} else {
  const output = resolve(outputPath)
  pack(distDir, output)
  const result = verifyAsar(output, expected)
  const sidecar = `${output}.manifest.json`
  writeFileSync(sidecar, `${JSON.stringify({ ...result, source: 'canonical-dist', install: 'not performed' }, null, 2)}\n`)
  console.log(JSON.stringify({ ...result, manifest: sidecar }, null, 2))
}
