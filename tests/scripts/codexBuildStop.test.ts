import { execFileSync } from 'node:child_process'
import { cpSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { handleStop, inputDigest } from '../../scripts/codex-build-stop.mjs'

const roots: string[] = []
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }) })

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'eypc-build-hook-'))
  roots.push(root)
  mkdirSync(join(root, 'src'))
  writeFileSync(join(root, 'src/main.ts'), 'export const value = 1')
  return root
}

function event(root: string, extra = {}) {
  return { hook_event_name: 'Stop', cwd: root, session_id: 'fixture-session', stop_hook_active: false, ...extra }
}

function artifact(root: string) {
  mkdirSync(join(root, 'dist'), { recursive: true })
  mkdirSync(join(root, 'build'), { recursive: true })
  const identity = `module.exports = ${JSON.stringify({
    coreVersion: 'V7', hostAssetId: 'fixture-host', rendererAssetId: 'fixture-renderer', builtAt: 'fixture-time'
  })}`
  writeFileSync(join(root, 'dist/runtime-identity.cjs'), identity)
  writeFileSync(join(root, 'build/runtime-identity.cjs'), identity)
}

function receipts(root: string) {
  const directory = join(root, '.codex/build-hook/receipts')
  return readdirSync(directory).filter((name) => name.endsWith('.json'))
    .map((name) => JSON.parse(readFileSync(join(directory, name), 'utf8')))
}

describe('uTools publish directory', () => {
  it('keeps development redirects and build metadata out of the last release', () => {
    const root = fixture()
    for (const file of [
      'preload', 'public/plugin.json', 'index.html', 'float.html', 'action.html', 'package.json', 'vite.config.ts',
      'scripts/prepare-utools-runtime.mjs', 'scripts/utools-runtime-identity.mjs',
      'scripts/eypc-core-version.mjs', 'scripts/utools-preload-assets.mjs'
    ]) cpSync(file, join(root, file), { recursive: true })
    mkdirSync(join(root, 'node_modules/koffi'), { recursive: true })
    writeFileSync(join(root, 'node_modules/koffi/package.json'), '{"name":"koffi"}')
    // Vite also copies ignored public/node_modules from a developer checkout.
    mkdirSync(join(root, 'dist/node_modules/stale'), { recursive: true })
    writeFileSync(join(root, 'dist/node_modules/stale/package.json'), '{}')
    for (const page of ['float.html', 'action.html']) writeFileSync(join(root, 'dist', page), 'production')
    const prepare = (...args: string[]) => execFileSync(process.execPath, ['scripts/prepare-utools-runtime.mjs', ...args], { cwd: root })
    prepare()
    const release = (name: string) => readFileSync(join(root, 'build', name), 'utf8')
    expect(readdirSync(join(root, 'build/node_modules'))).toEqual(['koffi'])
    expect(JSON.parse(release('node_modules/koffi/package.json')).name).toBe('koffi')
    const identity = release('runtime-identity.cjs')
    writeFileSync(join(root, 'src/main.ts'), 'new development input')
    prepare('--development')
    for (const page of ['float.html', 'action.html']) {
      expect(readFileSync(join(root, 'dist', page), 'utf8')).toContain('127.0.0.1:8092')
      expect(release(page)).toBe('production')
    }
    expect(release('runtime-identity.cjs')).toBe(identity)
    expect(readFileSync(join(root, 'dist/runtime-identity.cjs'), 'utf8')).not.toBe(identity)
  })
})

describe('Codex build Stop hook', () => {
  it('records each rebuild and reuse with anonymous session, source, timing and artifact identity', async () => {
    const root = fixture()
    const build = async () => { artifact(root); return { code: 0 } }
    await handleStop(event(root), { root, build })
    await handleStop(event(root), { root, build, source: 'hook' })
    const records = receipts(root)
    expect(records).toHaveLength(2)
    expect(records).toEqual(expect.arrayContaining([
      expect.objectContaining({ status: 'rebuilt', source: 'manual', buildAttempted: true, exitCode: 0 }),
      expect.objectContaining({ status: 'reused', source: 'hook', buildAttempted: false, exitCode: null })
    ]))
    for (const record of records) {
      expect(record.sessionHash).toMatch(/^[a-f0-9]{64}$/)
      expect(Date.parse(record.finishedAt)).toBeGreaterThanOrEqual(Date.parse(record.startedAt))
      expect(record.identity.hostAssetId).toBe('fixture-host')
    }
    expect(new Set(records.map((record) => record.id)).size).toBe(2)
    expect(JSON.stringify(records)).not.toContain('fixture-session')
  })

  it('records failures and suppressed retries without persisting build output or arbitrary event fields', async () => {
    const root = fixture()
    const build = async () => ({ code: 1, reason: 'build-exit', output: 'fixture-private-output' })
    await handleStop(event(root, { prompt: 'fixture-private-prompt' }), { root, build })
    await handleStop(event(root), { root, build })
    const records = receipts(root)
    expect(records).toEqual(expect.arrayContaining([
      expect.objectContaining({ status: 'failed', reason: 'build-failed', buildAttempted: true, exitCode: 1 }),
      expect.objectContaining({ status: 'failed', reason: 'unchanged-failed-input', buildAttempted: false })
    ]))
    expect(JSON.stringify(records)).not.toContain('fixture-private')
  })

  it('retains at most 100 receipts and records thrown errors without their raw messages', async () => {
    const root = fixture()
    const build = async () => { throw new Error('fixture-private-error') }
    for (let count = 0; count < 102; count += 1) {
      await expect(handleStop(event(root), { root, build })).rejects.toThrow('fixture-private-error')
    }
    const records = receipts(root)
    expect(records).toHaveLength(100)
    expect(records.every((record) => record.status === 'failed' && record.reason === 'hook-error')).toBe(true)
    expect(JSON.stringify(records)).not.toContain('fixture-private-error')
  })

  it('tracks shared script file symlink contents', () => {
    const root = fixture()
    const shared = fixture()
    mkdirSync(join(root, 'scripts'))
    symlinkSync(join(shared, 'src/main.ts'), join(root, 'scripts/shared.mjs'))
    const before = inputDigest(root)
    writeFileSync(join(shared, 'src/main.ts'), 'updated shared script')
    expect(inputDigest(root)).not.toBe(before)
  })

  it('reuses a successful unchanged artifact, skips docs-only edits and rebuilds changed source or artifact', async () => {
    const root = fixture()
    let calls = 0
    const build = async () => { calls += 1; artifact(root); return { code: 0 } }
    expect((await handleStop(event(root), { root, build })).systemMessage).toContain('已通过')
    writeFileSync(join(root, 'README.md'), 'docs only')
    expect(await handleStop(event(root), { root, build })).toEqual({})
    expect(calls).toBe(1)
    writeFileSync(join(root, 'src/main.ts'), 'export const value = 2')
    await handleStop(event(root), { root, build })
    expect(calls).toBe(2)
    writeFileSync(join(root, 'dist/runtime-identity.cjs'), 'damaged')
    await handleStop(event(root), { root, build })
    expect(calls).toBe(3)
    writeFileSync(join(root, 'plugin.json'), 'stale root manifest')
    await handleStop(event(root), { root, build })
    expect(calls).toBe(4)
  })

  it('rebuilds when the shipped dependencies or the public identity drift independently', async () => {
    const root = fixture()
    let calls = 0
    const paths = ['build/node_modules/koffi/index.js', 'dist/node_modules/koffi/index.js', 'public/runtime-identity.cjs']
    for (const dir of ['build/node_modules/koffi', 'dist/node_modules/koffi', 'public']) {
      mkdirSync(join(root, dir), { recursive: true })
    }
    const build = async () => {
      calls++
      artifact(root)
      for (const name of paths) writeFileSync(join(root, name), 'canonical')
      return { code: 0 }
    }
    await handleStop(event(root), { root, build })
    for (const name of paths) {
      const before = calls
      writeFileSync(join(root, name), 'modified')
      await handleStop(event(root), { root, build })
      expect(calls, name).toBe(before + 1)
      expect(readFileSync(join(root, name), 'utf8')).toBe('canonical')
      expect(await handleStop(event(root), { root, build })).toEqual({})
      expect(calls).toBe(before + 1)
    }
  })

  it('ignores generated mirrors in the input digest', async () => {
    const root = fixture()
    const build = async () => {
      mkdirSync(join(root, 'public'), { recursive: true })
      writeFileSync(join(root, 'public/runtime-identity.cjs'), 'generated')
      writeFileSync(join(root, 'public/preload.js'), 'generated')
      artifact(root)
      return { code: 0 }
    }
    mkdirSync(join(root, 'public'))
    expect((await handleStop(event(root), { root, build })).systemMessage).toContain('已通过')
  })

  it('continues on failure once and never persists output or retries identical failed inputs', async () => {
    const root = fixture()
    let calls = 0
    const build = async () => { calls += 1; return { code: 1, reason: 'build-exit', output: 'fixture-output' } }
    const failed = await handleStop(event(root), { root, build })
    expect(failed.decision).toBe('block')
    expect(failed.reason).toContain('fixture-output')
    expect(readFileSync(join(root, '.codex/build-hook/state.json'), 'utf8')).not.toContain('fixture-output')
    expect((await handleStop(event(root, { stop_hook_active: true }), { root, build })).decision).toBeUndefined()
    expect(calls).toBe(1)
    writeFileSync(join(root, 'src/main.ts'), 'changed')
    expect((await handleStop(event(root, { stop_hook_active: true }), { root, build })).decision).toBeUndefined()
    expect(calls).toBe(2)
  })

  it('rejects a successful command when inputs changed during the build or the artifact is missing', async () => {
    const root = fixture()
    const build = async () => {
      writeFileSync(join(root, 'src/main.ts'), 'changed during build')
      artifact(root)
      return { code: 0 }
    }
    expect((await handleStop(event(root), { root, build })).reason).toContain('输入发生变化')
    const emptyRoot = fixture()
    expect((await handleStop(event(emptyRoot), { root: emptyRoot, build: async () => ({ code: 0 }) })).reason)
      .toContain('未生成完整产物')
  })

  it('serializes builds in the same checkout and ignores other projects and events', async () => {
    const root = fixture()
    let finish!: () => void
    const first = handleStop(event(root), { root, build: () => new Promise<{ code: number }>((resolve) => {
      finish = () => { artifact(root); resolve({ code: 0 }) }
    }) })
    expect((await handleStop(event(root), { root })).reason).toContain('构建锁')
    expect(receipts(root)).toEqual(expect.arrayContaining([
      expect.objectContaining({ status: 'running', buildAttempted: true }),
      expect.objectContaining({ status: 'locked', reason: 'lock-busy', buildAttempted: false })
    ]))
    finish()
    await first
    expect(await handleStop(event(fixture()), { root })).toEqual({})
    expect(await handleStop(event(root, { hook_event_name: 'SubagentStop' }), { root })).toEqual({})
  })
})
