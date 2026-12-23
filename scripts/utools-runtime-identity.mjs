import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { existsSync, lstatSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { createRequire } from 'node:module'
import { relative, resolve } from 'node:path'
import { UTOOLS_PRELOAD_ASSETS, UTOOLS_PRELOAD_MODULE_ASSETS } from './utools-preload-assets.mjs'
import { EYPC_CORE_VERSION, EYPC_CORE_VERSION_LABEL } from './eypc-core-version.mjs'

const require = createRequire(import.meta.url)
const providerManifest = require('../preload/companion/provider-manifest.json')

export const RUNTIME_IDENTITY_REVISION = 'runtime-identity-v2'
export const COMPANION_TASK_KERNEL_REVISION = providerManifest.kernelRevision
export const COMPANION_PROVIDER_REGISTRY_REVISION = providerManifest.revision
export const COMPANION_TASK_TOPOLOGY_REVISION = providerManifest.topologyRevision
export const COMPANION_TASK_PACKAGE_REVISION = providerManifest.snapshotRevision
export const COMPANION_TASK_COMMAND_REVISION = providerManifest.commandRevision
export const COMPANION_TASK_SUBSCRIBE_REVISION = providerManifest.subscribeRevision
export const COMPANION_TASK_ACK_REVISION = providerManifest.ackRevision

function filesBelow(directory) {
  if (!existsSync(directory)) return []
  const result = []
  for (const name of readdirSync(directory).sort()) {
    // Finder/Explorer metadata is local machine state, never renderer source.
    if (['.DS_Store', 'Thumbs.db', 'desktop.ini'].includes(name) || name.startsWith('._')) continue
    const file = resolve(directory, name)
    const stats = statSync(file)
    if (stats.isDirectory()) result.push(...filesBelow(file))
    else if (stats.isFile()) result.push(file)
  }
  return result
}

function contentIdentity(root, prefix, files, seed = '') {
  const hash = crypto.createHash('sha256')
  if (seed) {
    hash.update('seed')
    hash.update('\0')
    hash.update(seed)
    hash.update('\0')
  }
  for (const file of [...new Set(files)].sort()) {
    const label = relative(root, file).replaceAll('\\', '/')
    hash.update(label)
    hash.update('\0')
    hash.update(readFileSync(file))
    hash.update('\0')
  }
  return `${prefix}-${hash.digest('hex').slice(0, 20)}`
}

export function formatEyPcBuildStamp(date = new Date()) {
  return new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false
  }).format(date)
}

export function readUtoolsPackageVersion(root) {
  let manifest
  try {
    manifest = JSON.parse(readFileSync(resolve(root, 'public/plugin.json'), 'utf8'))
  } catch (error) {
    throw new Error(`cannot read uTools manifest version: ${error.message}`)
  }
  if (typeof manifest.version !== 'string' || manifest.version.trim() === '') {
    throw new Error('public/plugin.json version must be a non-empty string')
  }
  return manifest.version
}

export function withArtifactMetadata(identity, options = {}) {
  const builtAt = options.builtAt ?? new Date()
  const packageVersion = options.packageVersion ?? ''
  return Object.freeze({
    ...identity,
    builtAt: builtAt.toISOString(),
    builtAtLocal: formatEyPcBuildStamp(builtAt),
    packageVersion
  })
}

export function printEyPcBuildSummary(identity, options = {}) {
  const label = options.label ?? 'EyPc build'
  const mode = options.mode ?? 'production'
  const builtAtLocal = identity.builtAtLocal
    || (identity.builtAt ? formatEyPcBuildStamp(new Date(identity.builtAt)) : '-')
  const builtAtIso = identity.builtAt || '-'
  const revisionLine = [
    identity.kernelRevision,
    identity.registryRevision,
    identity.topologyRevision,
    identity.taskPackageRevision,
    identity.commandRevision,
    identity.subscribeRevision,
    identity.ackRevision
  ].join(' / ')
  console.log([
    '',
    `${label} (${mode})`,
    `  core: ${identity.coreVersionLabel || EYPC_CORE_VERSION_LABEL} (${identity.coreVersion || EYPC_CORE_VERSION})`,
    `  package: ${identity.packageVersion || '-'}`,
    `  builtAt: ${builtAtLocal} (${builtAtIso})`,
    `  artifact: ${identity.artifactState}`,
    `  host: ${identity.hostAssetId}`,
    `  renderer: ${identity.rendererAssetId}`,
    `  revisions: ${revisionLine}`,
    ''
  ].join('\n'))
}

export function buildUtoolsRuntimeIdentity(root) {
  const hostFiles = [
    resolve(root, 'public/plugin.json'),
    ...UTOOLS_PRELOAD_ASSETS.map((asset) => resolve(root, asset.canonical)),
    ...UTOOLS_PRELOAD_MODULE_ASSETS.map((asset) => resolve(root, asset.canonical))
  ]
  const rendererFiles = [
    ...filesBelow(resolve(root, 'src')),
    resolve(root, 'index.html'),
    resolve(root, 'float.html'),
    resolve(root, 'action.html'),
    resolve(root, 'vite.config.ts'),
    resolve(root, 'package.json')
  ]
  const hostAssetId = contentIdentity(root, 'host', hostFiles)
  return Object.freeze({
    revision: RUNTIME_IDENTITY_REVISION,
    coreVersion: EYPC_CORE_VERSION,
    coreVersionLabel: EYPC_CORE_VERSION_LABEL,
    hostAssetId,
    // Main/Float embed the expected Host id. Seeding their identity with it
    // makes rendererAssetId identify the actual compiled UI contract, not only
    // the unchanged Renderer source tree around a changed Preload build.
    rendererAssetId: contentIdentity(root, 'renderer', rendererFiles, hostAssetId),
    kernelRevision: COMPANION_TASK_KERNEL_REVISION,
    registryRevision: COMPANION_PROVIDER_REGISTRY_REVISION,
    topologyRevision: COMPANION_TASK_TOPOLOGY_REVISION,
    taskPackageRevision: COMPANION_TASK_PACKAGE_REVISION,
    commandRevision: COMPANION_TASK_COMMAND_REVISION,
    subscribeRevision: COMPANION_TASK_SUBSCRIBE_REVISION,
    ackRevision: COMPANION_TASK_ACK_REVISION,
    artifactState: 'artifact-ready'
  })
}

export function runtimeIdentityCommonJs(identity) {
  return `'use strict'\n\nmodule.exports = Object.freeze(${JSON.stringify(identity, null, 2)})\n`
}

// Only the local source and its generated copies are evidence here. Developer
// Tools supplies separate project metadata when the user packages this folder.
const developerFields = ['author', 'description', 'platform', 'homepage']
const semver = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/

function localFile(root, name) {
  const parts = name.split('/')
  assert(!/[\\:\0?#]/.test(name) && !parts.some(part => !part || part === '.' || part === '..'),
    `plugin.json requires a safe relative file path: ${name}`)
  let file = root
  for (const [i, part] of parts.entries()) {
    file = resolve(file, part)
    const stat = lstatSync(file, { throwIfNoEntry: false })
    assert(i === parts.length - 1 ? stat?.isFile() : stat?.isDirectory(),
      `Missing file or unexpected path (no symlinks): ${name}`)
  }
  return file
}

function fieldValue(manifest, key) {
  return Object.hasOwn(manifest, key) ? JSON.stringify(manifest[key]) : '<缺失>'
}

function parseManifest(bytes, name) {
  let manifest
  try {
    manifest = JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes))
  } catch {
    throw new Error(`${name} must be valid UTF-8 JSON`)
  }
  assert(manifest && typeof manifest === 'object' && !Array.isArray(manifest), `${name} must be an object`)
  return manifest
}

function readCopies(root, filename) {
  const source = readFileSync(localFile(root, `public/${filename}`))
  for (const prefix of ['', 'dist/', 'build/']) {
    const name = prefix + filename
    const copy = readFileSync(localFile(root, name))
    if (copy.equals(source)) continue
    const mismatch = `${name} must match public/${filename} byte for byte`
    if (filename !== 'plugin.json') throw new Error(mismatch)
    const expected = parseManifest(source, 'public/plugin.json')
    const actual = parseManifest(copy, name)
    const keys = new Set([...Object.keys(expected), ...Object.keys(actual)])
    const differences = [...keys].filter(key => fieldValue(expected, key) !== fieldValue(actual, key))
      .map(key => developerFields.includes(key) ? `${key} ${fieldValue(expected, key)} → ${fieldValue(actual, key)}` : key)
    throw new Error(`${mismatch} (${differences.join(', ') || 'JSON formatting or key order'})`)
  }
  return source
}

export function verifyUtoolsBuildManifest(root) {
  const bytes = readCopies(root, 'plugin.json')
  const manifest = parseManifest(bytes, 'public/plugin.json')
  for (const field of ['name', 'pluginName', 'version', 'author', 'description', 'main', 'preload', 'logo']) {
    const value = manifest[field]
    assert(typeof value === 'string' && value.trim(),
      `public/plugin.json ${field} must be a non-empty string (${fieldValue(manifest, field)})`)
  }
  if (Object.hasOwn(manifest, 'platform')) {
    const values = manifest.platform
    assert(Array.isArray(values) && values.length > 0 && values.every(value => typeof value === 'string' && value.trim()),
      `public/plugin.json platform must be a non-empty string array (${fieldValue(manifest, 'platform')})`)
  }
  if (manifest.homepage != null) assert(typeof manifest.homepage === 'string', 'public/plugin.json homepage must be a string or null')
  const version = semver.exec(manifest.version)
  assert(version && !version[1]?.split('.').some(part => /^0\d+$/.test(part)),
    'public/plugin.json version must be a semantic version (MAJOR.MINOR.PATCH)')
  assert(manifest.pluginSetting?.single === true, 'public/plugin.json pluginSetting.single must be true')
  assert(Array.isArray(manifest.features) && manifest.features.length, 'public/plugin.json features must be non-empty')
  for (const field of ['main', 'preload', 'logo']) {
    for (const dir of ['dist', 'build']) localFile(root, `${dir}/${manifest[field]}`)
  }

  // Read the timestamp as data. Never execute a cached CommonJS artifact.
  // Regenerating the exact module checks packageVersion, both source-derived
  // asset IDs, all protocol revisions and the local/ISO timestamp pair.
  const source = readCopies(root, 'runtime-identity.cjs')
  const builtAt = new Date(/"builtAt": "([^"]+)"/.exec(source.toString())?.[1])
  assert(Number.isFinite(builtAt.getTime()), 'runtime-identity.cjs builtAt is missing or invalid')
  const identity = withArtifactMetadata(buildUtoolsRuntimeIdentity(root), { builtAt, packageVersion: manifest.version })
  assert(source.equals(Buffer.from(runtimeIdentityCommonJs(identity))),
    'runtime-identity.cjs is stale or invalid for this source and plugin.json packageVersion')

  const fields = developerFields.map(key => `${key}=${fieldValue(manifest, key)}`)
  const summary = [
    `EyPc 本地清单一致 · ${manifest.pluginName} (${manifest.name}) v${manifest.version} · SHA-256 ${crypto.createHash('sha256').update(bytes).digest('hex')}`,
    `发布只选本次 build/，清单为 ${resolve(root, 'build/plugin.json')}。核对开发者工具记住的路径，勿选根目录、public、dist 或同版本旧目录。`,
    `本地 public/plugin.json · ${fields.join(' · ')}`,
    '开发者工具的项目资料可能覆盖这四项。请逐项比对，并核对项目 ID、名称和构建版本。外部资料及最终安装包均未核验。'
  ].join('\n')
  return { identity, summary }
}
