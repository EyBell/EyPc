import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { UTOOLS_PRELOAD_ASSETS, UTOOLS_PRELOAD_MODULE_ASSETS } from './utools-preload-assets.mjs'
import { verifyUtoolsBuildManifest } from './utools-runtime-identity.mjs'

const identityFields = ['coreVersion', 'hostAssetId', 'rendererAssetId', 'builtAt']
const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const generated = new Set([
  'public/runtime-identity.cjs', 'public/package.json',
  ...UTOOLS_PRELOAD_ASSETS.map((asset) => asset.public),
  ...UTOOLS_PRELOAD_MODULE_ASSETS.map((asset) => asset.public)
])

function digest(root, names, { exclusions = new Set(), skipDependencies = false } = {}) {
  const hash = crypto.createHash('sha256')
  function visit(name) {
    if (exclusions.has(name) || (skipDependencies && name.split('/').includes('node_modules'))) return
    const absolute = path.join(root, name)
    let entry
    try { entry = fs.lstatSync(absolute) } catch (error) {
      if (error.code !== 'ENOENT') throw error
      hash.update(`${name}\0missing\0`)
      return
    }
    hash.update(`${name}\0${entry.mode}\0`)
    if (entry.isDirectory()) {
      for (const child of fs.readdirSync(absolute).sort()) visit(`${name}/${child}`)
    } else if (entry.isSymbolicLink()) {
      if (!fs.statSync(absolute).isFile()) throw new Error('build-input-directory-symlink')
      hash.update(fs.readlinkSync(absolute))
      hash.update(fs.readFileSync(absolute))
    } else if (entry.isFile()) {
      hash.update(fs.readFileSync(absolute))
    } else throw new Error('build-input-not-regular')
    hash.update('\0')
  }
  for (const name of names) visit(name)
  return hash.digest('hex')
}

export function inputDigest(root) {
  return digest(root, [
    'src', 'preload', 'contracts', 'public', 'scripts', 'tests',
    'package.json', 'pnpm-lock.yaml', 'package-lock.json', 'tsconfig.json',
    'vite.config.ts', 'index.html', 'float.html', 'action.html'
  ], { exclusions: generated, skipDependencies: true })
}

function artifactDigest(root) {
  if (!fs.existsSync(path.join(root, 'build/runtime-identity.cjs'))) return null
  // `build/` is the user-facing uTools directory. Include the staging output
  // and ignored root runtime entries so closeout cannot reuse a result while
  // the directory selected for manual packaging is stale or missing.
  // Unlike developer dependencies, files shipped under node_modules are part of the artifact.
  return digest(root, ['dist', 'build', 'plugin.json', 'runtime-identity.cjs', 'public/runtime-identity.cjs'])
}

function readBuilderIdentity(root) {
  const source = fs.readFileSync(path.join(root, 'build/runtime-identity.cjs'), 'utf8')
  return Object.fromEntries(identityFields.map((field) => {
    const match = source.match(new RegExp(`"${field}"\\s*:\\s*"([^"\\n]+)"`))
    return [field, match?.[1] || 'unavailable']
  }))
}

function readState(file) {
  try {
    const value = JSON.parse(fs.readFileSync(file, 'utf8'))
    return value.version === 1 && Array.isArray(value.failures) ? value : { version: 1, failures: [] }
  } catch { return { version: 1, failures: [] } }
}

function writeState(file, value) {
  const temporary = `${file}.${process.pid}.tmp`
  fs.writeFileSync(temporary, `${JSON.stringify(value)}\n`, { mode: 0o600 })
  fs.renameSync(temporary, file)
}

function startReceipt(cache, event, source) {
  const directory = path.join(cache, 'receipts')
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 })
  const receipt = {
    version: 1, id: crypto.randomUUID(), startedAt: new Date().toISOString(),
    source, sessionHash: crypto.createHash('sha256').update(String(event.session_id || 'unknown')).digest('hex'),
    status: 'running', buildAttempted: false
  }
  const filename = `${receipt.startedAt.replaceAll(':', '-')}-${receipt.id}.json`
  const file = path.join(directory, filename)
  writeState(file, receipt)
  const files = fs.readdirSync(directory).filter((name) => name.endsWith('.json')).sort()
  for (const expired of files.slice(0, Math.max(0, files.length - 100))) {
    if (expired === filename) continue
    try { fs.unlinkSync(path.join(directory, expired)) } catch (error) {
      if (error.code !== 'ENOENT') throw error
    }
  }
  return (fields) => writeState(file, { ...receipt, ...fields })
}

function failureResult(event, reason, followups) {
  return followups < 2 && event.stop_hook_active !== true
    ? { decision: 'block', reason }
    : { systemMessage: `${reason} 自动续接已停止；构建仍未通过，不能报告交付已核验。` }
}

export function runBuild(root, timeoutMs = 600_000) {
  return new Promise((resolve) => {
    let output = ''
    let timedOut = false
    let forceTimer
    const child = spawn('npm', ['run', 'build'], {
      cwd: root, stdio: ['ignore', 'pipe', 'pipe'], detached: process.platform !== 'win32'
    })
    const capture = (chunk) => { output = (output + chunk.toString()).slice(-5000) }
    child.stdout.on('data', capture)
    child.stderr.on('data', capture)
    const terminate = (signal) => {
      try {
        if (process.platform !== 'win32') process.kill(-child.pid, signal)
        else child.kill(signal)
      } catch {}
    }
    const timeout = setTimeout(() => {
      timedOut = true
      terminate('SIGTERM')
      forceTimer = setTimeout(() => terminate('SIGKILL'), 5000)
    }, timeoutMs)
    child.on('error', () => {
      clearTimeout(timeout)
      clearTimeout(forceTimer)
      resolve({ code: null, reason: 'npm-unavailable', output: '' })
    })
    child.on('close', (code, signal) => {
      clearTimeout(timeout)
      clearTimeout(forceTimer)
      resolve({ code, reason: timedOut ? 'build-timeout' : signal ? 'build-interrupted' : 'build-exit', output })
    })
  })
}

export async function handleStop(event, options = {}) {
  if (event.hook_event_name !== 'Stop') return {}
  return checkBuild(event, { ...options, source: options.source === 'hook' ? 'hook' : 'manual' })
}

export async function handleCloseout(options = {}) {
  return checkBuild({
    cwd: options.cwd || options.root || process.cwd(),
    session_id: options.sessionId || process.env.CODEX_THREAD_ID
  }, { ...options, source: 'closeout' })
}

async function checkBuild(event, options) {
  const root = fs.realpathSync(options.root || projectRoot)
  const cwd = typeof event.cwd === 'string' ? fs.realpathSync(event.cwd) : null
  const closeout = options.source === 'closeout'
  if (!cwd || path.relative(root, cwd).split(path.sep).includes('..') || path.isAbsolute(path.relative(root, cwd))) {
    return closeout ? { status: 'failed', source: 'closeout', reason: 'outside-project', buildAttempted: false, exitCode: null } : {}
  }
  const cache = path.join(root, '.codex/build-hook')
  fs.mkdirSync(cache, { recursive: true, mode: 0o700 })
  const record = startReceipt(cache, event, options.source)
  let buildAttempted = false
  let exitCode = null
  const finish = (status, response, reason, identity) => {
    record({ status, reason, identity, buildAttempted, exitCode, finishedAt: new Date().toISOString() })
    if (closeout) return {
      status, source: 'closeout', reason, identity, buildAttempted, exitCode,
      message: response.reason || response.systemMessage
    }
    return response
  }
  // A custom Stop builder may only supply a receipt (no npm project).
  // Explicit closeout and the production hook always verify the local files.
  const verifyRelease = closeout || !options.build || fs.existsSync(path.join(root, 'package.json'))
  const lock = path.join(cache, 'lock')
  const stateFile = path.join(cache, 'state.json')
  try { fs.mkdirSync(lock) } catch (error) {
    if (error.code !== 'EEXIST') {
      finish('failed', {}, 'hook-error')
      throw error
    }
    return finish('locked', failureResult(event, 'EyPc 构建锁被占用；不要并行构建或宣称成功。确认原构建结束后再核验。', 0), 'lock-busy')
  }
  try {
    const state = readState(stateFile)
    const session = crypto.createHash('sha256').update(String(event.session_id || 'unknown')).digest('hex')
    const failure = state.failures.find((entry) => entry.session === session)
    const before = inputDigest(root)
    const review = () => {
      const { identity, summary } = verifyUtoolsBuildManifest(root)
      return { identity: Object.fromEntries(identityFields.map(key => [key, identity[key]])), summary }
    }
    if (state.success?.input === before && state.success.node === process.version
      && state.success.artifact && state.success.artifact === artifactDigest(root)) {
      if (!verifyRelease) return finish('reused', {}, 'successful-cache', state.success.identity)
      let checked
      try {
        checked = review()
        if (identityFields.some(key => state.success.identity?.[key] !== checked.identity[key])) {
          throw new Error('cached build identity does not match build/runtime-identity.cjs')
        }
      } catch (error) {
        // A corrupt receipt is not a failed build. Drop it so the next check can rebuild.
        delete state.success
        writeState(stateFile, state)
        const message = `EyPc 清单核验失败，不能复用 build/。\n${error.message}`
        return finish('failed', closeout ? { systemMessage: message } : failureResult(event, message, 0), 'manifest-invalid')
      }
      return finish('reused', closeout ? { systemMessage: checked.summary } : {}, 'successful-cache', checked.identity)
    }
    if (failure?.input === before) {
      return finish('failed', { systemMessage: 'EyPc 相同输入的构建已失败，未重复运行；修复原因后通过前置构建入口重新核验，Stop 保留兜底，不得报告构建通过。' }, 'unchanged-failed-input')
    }
    buildAttempted = true
    record({ status: 'running', buildAttempted })
    const result = await (options.build || runBuild)(root)
    exitCode = typeof result.code === 'number' ? result.code : null
    const after = inputDigest(root)
    const artifact = artifactDigest(root)
    const complete = result.code === 0 && before === after && artifact !== null
    let manifestError
    let checked
    if (complete && verifyRelease) {
      try { checked = review() } catch (error) { manifestError = error }
    }
    if (complete && !manifestError) {
      const identity = checked?.identity ?? readBuilderIdentity(root)
      state.success = { input: after, artifact, node: process.version, identity }
      state.failures = state.failures.filter((entry) => entry.session !== session)
      writeState(stateFile, state)
      return finish('rebuilt', { systemMessage: `EyPc npm run build 已通过：${Object.values(identity).join(' / ')}。安装加载和真实宿主验收未由 Hook 执行。${checked ? '\n' + checked.summary : ''}` }, 'build-passed', identity)
    }
    const reason = manifestError ? `清单核验失败，不能使用 build/。\n${manifestError.message}` : result.code === 0
      ? before !== after ? '构建期间输入发生变化，产物结果已失效' : '构建未生成完整产物'
      : `npm run build 失败（${result.reason}，exit=${result.code}）`
    const followups = failure?.followups || 0
    const message = `EyPc ${reason}。处理失败原因后通过前置构建入口重新核验，Stop 保留兜底；不要跳过 build 门禁或另开并行 build。${result.output ? `\n构建末尾输出（仅本次回传）：\n${result.output}` : ''}`
    const response = closeout ? { systemMessage: message } : failureResult(event, message, followups)
    state.failures = [...state.failures.filter((entry) => entry.session !== session),
      { session, input: before, followups: followups + (response.decision === 'block' ? 1 : 0) }].slice(-16)
    delete state.success
    writeState(stateFile, state)
    return finish('failed', response, manifestError ? 'manifest-invalid' : result.code === 0
      ? before !== after ? 'inputs-changed' : 'artifact-missing'
      : 'build-failed')
  } catch (error) {
    finish('failed', {}, 'hook-error')
    throw error
  } finally {
    fs.rmdirSync(lock)
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  let event
  const closeout = process.argv[2] === '--closeout'
  try {
    if (process.argv.length > (closeout ? 3 : 2)) throw new Error('unsupported-build-check-arguments')
    let response
    if (closeout) {
      response = await handleCloseout()
      if (!['rebuilt', 'reused'].includes(response.status)) process.exitCode = 1
    } else {
      let input = ''
      for await (const chunk of process.stdin) {
        input += chunk
        if (input.length > 1_000_000) throw new Error('hook-input-too-large')
      }
      event = JSON.parse(input)
      response = await handleStop(event, { source: 'hook' })
    }
    process.stdout.write(`${JSON.stringify(response)}\n`)
  } catch {
    const reason = 'EyPc 构建检查未完成，不能视为构建通过；请报告接入缺口，通过前置构建入口修复核验，Stop 保留兜底，不把显式调用伪装成 Stop。'
    const response = closeout
      ? { status: 'failed', source: 'closeout', reason: 'check-error', message: reason }
      : event?.hook_event_name === 'Stop' ? failureResult(event, reason, 0) : { systemMessage: reason }
    if (closeout) process.exitCode = 1
    process.stdout.write(`${JSON.stringify(response)}\n`)
  }
}
