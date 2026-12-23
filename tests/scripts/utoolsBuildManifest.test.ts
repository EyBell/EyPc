import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { handleCloseout } from '../../scripts/codex-build-stop.mjs'
import { UTOOLS_PRELOAD_ASSETS, UTOOLS_PRELOAD_MODULE_ASSETS } from '../../scripts/utools-preload-assets.mjs'
import {
  buildUtoolsRuntimeIdentity, runtimeIdentityCommonJs, verifyUtoolsBuildManifest, withArtifactMetadata
} from '../../scripts/utools-runtime-identity.mjs'

const roots: string[] = []
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }) })

const prefixes = ['public/', '', 'dist/', 'build/']
const plugin = {
  name: 'fixture1', pluginName: 'Fixture', version: '1.2.7', author: 'Local', description: 'Local description',
  main: 'index.html', logo: 'logo.png', preload: 'preload.js', pluginSetting: { single: true, height: 600 },
  features: [{ code: 'sample', cmds: ['example'] }]
}

function fixture(extra: Record<string, unknown> = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'eypc-manifest-')))
  roots.push(root)
  const file = (name: string) => join(root, name)
  const put = (name: string, value: string) => {
    mkdirSync(dirname(file(name)), { recursive: true })
    writeFileSync(file(name), value)
  }
  const copies = (name: string, value: string) => prefixes.forEach(prefix => put(prefix + name, value))
  for (const asset of [...UTOOLS_PRELOAD_ASSETS, ...UTOOLS_PRELOAD_MODULE_ASSETS]) put(asset.canonical, asset.canonical)
  for (const name of ['src/main.ts', 'index.html', 'float.html', 'action.html', 'vite.config.ts']) put(name, name)
  put('package.json', '{"version":"0.1.0"}')
  for (const prefix of ['dist/', 'build/']) {
    for (const name of [plugin.main, plugin.preload, plugin.logo]) put(prefix + name, name)
  }
  const manifest = { ...plugin, ...extra }
  const bytes = JSON.stringify(manifest)
  copies('plugin.json', bytes)
  const identity = withArtifactMetadata(buildUtoolsRuntimeIdentity(root), {
    packageVersion: manifest.version, builtAt: new Date('2026-01-02T03:04:05.000Z')
  })
  copies('runtime-identity.cjs', runtimeIdentityCommonJs(identity))
  return { root, file, put, copies, bytes, identity, check: () => verifyUtoolsBuildManifest(root) }
}

describe('uTools local build manifest', () => {
  it('keeps Build and the environment Action on the existing validate:utools path', () => {
    const read = (name: string) => readFileSync(name, 'utf8')
    const { scripts } = JSON.parse(read('package.json'))
    expect(read('.codex/environments/environment.toml')).toMatch(/name = "Build"\s+icon = "run"\s+command = "npm run build"/)
    expect(scripts.build).toMatch(/node scripts\/prepare-utools-runtime\.mjs && npm run validate:utools$/)
    expect(scripts['validate:utools']).toBe('node scripts/validate-utools-runtime.mjs')
    expect(read('scripts/validate-utools-runtime.mjs')).toContain('verifyUtoolsBuildManifest(root)')
  })

  it('shows only local evidence, distinguishes absent keys and null and selects the current build directory', () => {
    const { check, root, identity, file, bytes } = fixture({ homepage: null, version: '1.2.7-rc.1+build.05' })
    const report = check()
    expect(report.identity).toEqual(identity)
    for (const expected of [join(root, 'build/plugin.json'), '1.2.7-rc.1+build.05', 'fixture1',
      'author="Local"', 'description="Local description"', 'platform=<缺失>', 'homepage=null', '开发者工具', '未核验']) {
      expect(report.summary).toContain(expected)
    }
    expect(report.summary).toMatch(/SHA-256 [a-f0-9]{64}/)
    for (const prefix of prefixes) expect(readFileSync(file(prefix + 'plugin.json'), 'utf8')).toBe(bytes)
    const explicit = fixture({ platform: ['darwin'] }).check()
    expect(explicit.summary).toContain('platform=["darwin"]')
    expect(explicit.summary).toContain('homepage=<缺失>')
  })

  it('requires every manifest and identity, rejecting even whitespace-only drift', () => {
    const { check, file, put } = fixture()
    for (const prefix of prefixes) {
      for (const name of ['plugin.json', 'runtime-identity.cjs']) {
        const path = prefix + name
        const original = readFileSync(file(path), 'utf8')
        rmSync(file(path))
        expect(check, path).toThrow(path)
        put(path, original + '\n')
        expect(check, path).toThrow('byte for byte')
        put(path, original)
      }
    }
    expect(check).not.toThrow()
  })

  it('rejects missing required keys, invalid JSON and invalid versions even in identical copies', () => {
    const { copies, check } = fixture()
    for (const key of Object.keys(plugin)) {
      copies('plugin.json', JSON.stringify({ ...plugin, [key]: undefined }))
      expect(check, key).toThrow(key)
    }
    for (const value of ['{', 'null', '[]']) {
      copies('plugin.json', value)
      expect(check).toThrow('public/plugin.json')
    }
    for (const version of [null, 1, '', ' ', '1.2', 'v1.2.3', '01.2.3', '1.2.3.4', '1.2.3-a.01', '1.2.3+', '1.2.3 ']) {
      copies('plugin.json', JSON.stringify({ ...plugin, version }))
      expect(check, String(version)).toThrow('version')
    }
  })

  it('identifies changed developer fields in old build output without rewriting any of them', () => {
    const { check, file, put, copies, bytes } = fixture()
    const stale = JSON.stringify({ ...plugin, author: undefined, description: 'Other', platform: ['linux'], homepage: null })
    put('build/plugin.json', stale)
    expect(check).toThrow(/build\/plugin\.json.*author "Local" → <缺失>.*description.*platform.*homepage <缺失> → null/)
    expect(readFileSync(file('build/plugin.json'), 'utf8')).toBe(stale)
    expect(readFileSync(file('public/plugin.json'), 'utf8')).toBe(bytes)
    for (const invalid of [{ platform: null }, { platform: [] }, { platform: 'darwin' }, { homepage: {} }, { author: null }]) {
      copies('plugin.json', JSON.stringify({ ...plugin, ...invalid }))
      expect(check).toThrow(Object.keys(invalid)[0])
    }
  })

  it('rejects wrong paths, missing entry files and symlinked copies even with matching bytes', () => {
    const { copies, check, file, put, bytes } = fixture()
    for (const main of ['../index.html', '/index.html', 'C:\\index.html', 'https://example.invalid', './index.html', 'index.html/']) {
      copies('plugin.json', JSON.stringify({ ...plugin, main }))
      expect(check, main).toThrow('path')
    }
    copies('plugin.json', bytes)
    rmSync(file('build/logo.png'))
    expect(check).toThrow('build/logo.png')
    put('build/logo.png', 'logo')
    rmSync(file('build/plugin.json'))
    symlinkSync(file('dist/plugin.json'), file('build/plugin.json'))
    expect(check).toThrow('build/plugin.json')
  })

  it('rejects a stale identity from a different source at the same version, and never executes a generated file', () => {
    const { check, copies, identity, put, file } = fixture()
    for (const change of [{ packageVersion: '0.1.0' }, { hostAssetId: 'old' }, { rendererAssetId: 'old' }, { builtAt: 'invalid' }]) {
      copies('runtime-identity.cjs', runtimeIdentityCommonJs({ ...identity, ...change }))
      expect(check).toThrow('runtime-identity.cjs')
    }
    copies('runtime-identity.cjs', runtimeIdentityCommonJs(identity) + '\nthrow new Error("must not run")')
    expect(check).toThrow('runtime-identity.cjs')
    copies('runtime-identity.cjs', runtimeIdentityCommonJs(identity))
    put('src/main.ts', 'another source')
    expect(check).toThrow('stale')
    expect(readFileSync(file('build/runtime-identity.cjs'), 'utf8')).toBe(runtimeIdentityCommonJs(identity))
  })

  it('checks the current handoff on rebuild and cache hit, rejects an inconsistent receipt and stores no project fields', async () => {
    const { root, file, put, identity } = fixture()
    const build = vi.fn(async () => ({ code: 0 }))
    const close = () => handleCloseout({ root, build, sessionId: 'unit' })
    const first = await close()
    const second = await close()
    expect(first).toMatchObject({ status: 'rebuilt', buildAttempted: true })
    expect(second).toMatchObject({ status: 'reused', buildAttempted: false, identity: { hostAssetId: identity.hostAssetId } })
    for (const result of [first, second]) {
      expect(result.message).toContain(file('build'))
      expect(result.message).toContain('homepage=<缺失>')
    }
    const path = '.codex/build-hook/state.json'
    const state = readFileSync(file(path), 'utf8')
    expect(state).not.toContain('Local description')
    const cache = JSON.parse(state)
    cache.success.identity.hostAssetId = 'another-source'
    put(path, JSON.stringify(cache))
    expect(await close()).toMatchObject({ status: 'failed', reason: 'manifest-invalid', buildAttempted: false })
    expect(build).toHaveBeenCalledTimes(1)
    expect(JSON.parse(readFileSync(file(path), 'utf8')).success).toBeUndefined()
  })

  it('derives the release path from the current checkout even for identical copies with the same cached version', async () => {
    const first = fixture()
    const second = fixture()
    const build = vi.fn(async () => ({ code: 0 }))
    const state = '.codex/build-hook/state.json'
    expect((await handleCloseout({ root: first.root, build, sessionId: 'unit' })).status).toBe('rebuilt')
    second.put(state, readFileSync(first.file(state), 'utf8'))
    const hit = await handleCloseout({ root: second.root, build, sessionId: 'unit' })
    expect(hit.status).toBe('reused')
    expect(hit.message).toContain(second.file('build/plugin.json'))
    expect(hit.message).not.toContain(first.root)
    expect(build).toHaveBeenCalledTimes(1)
  })

  it('does not reuse a stale build or accept a zero exit after a manifest disappears', async () => {
    const { root, file, put } = fixture()
    const build = vi.fn(async () => ({ code: 0 }))
    const close = () => handleCloseout({ root, build, sessionId: 'unit' })
    expect((await close()).status).toBe('rebuilt')
    put('build/plugin.json', JSON.stringify({ ...plugin, homepage: null }))
    expect(await close()).toMatchObject({ status: 'failed', reason: 'manifest-invalid', buildAttempted: true })
    expect(await close()).toMatchObject({ status: 'failed', reason: 'unchanged-failed-input', buildAttempted: false })
    rmSync(file('plugin.json'))
    const missing = await handleCloseout({ root, build, sessionId: 'separate' })
    expect(missing).toMatchObject({ status: 'failed', reason: 'manifest-invalid' })
    expect(missing.message).toContain('plugin.json')
  })
})
