import { copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { syncUtoolsPreloads } from './utools-preload-assets.mjs'
import {
  buildUtoolsRuntimeIdentity,
  printEyPcBuildSummary,
  readUtoolsPackageVersion,
  runtimeIdentityCommonJs,
  withArtifactMetadata
} from './utools-runtime-identity.mjs'

const root = resolve(import.meta.dirname, '..')
const pluginSource = resolve(root, 'public/plugin.json')
// Keep the ignored root runtime entries consistent for local development.
// The release handoff uses only build/plugin.json.
const rootPlugin = resolve(root, 'plugin.json')
const rootRuntimeIdentity = resolve(root, 'runtime-identity.cjs')
const publicPackageJson = resolve(root, 'public/package.json')
const distDir = resolve(root, 'dist')
const buildDir = resolve(root, 'build')
const distPlugin = resolve(distDir, 'plugin.json')
const distPackageJson = resolve(distDir, 'package.json')
const commonJsPackageScope = `${JSON.stringify({ type: 'commonjs' }, null, 2)}\n`
const developmentMode = process.argv.includes('--development')
// The shipped uTools package version is owned by plugin.json. The repository
// package.json version describes the build workspace and may differ.
const packageVersion = readUtoolsPackageVersion(root)
const developmentFloatEntry = `<!doctype html>
<html lang="zh-CN">
  <head><meta charset="UTF-8" /><title>EyPc Codex Float Development</title></head>
  <body><script>location.replace('http://127.0.0.1:8092/float.html')</script></body>
</html>
`
const developmentActionEntry = `<!doctype html>
<html lang="zh-CN">
  <head><meta charset="UTF-8" /><title>EyPc Action Runner Development</title></head>
  <body><script>location.replace('http://127.0.0.1:8092/action.html')</script></body>
</html>
`

const runtimeRequire = createRequire(import.meta.url)
const obsoleteRuntimeDependencies = [
  'leveldown',
  'abstract-leveldown',
  'level-concat-iterator',
  'napi-macros',
  'node-gyp-build'
]

/**
 * Copies one production dependency and its complete runtime closure into the
 * standalone uTools plugin directory. pnpm keeps dependencies as siblings in
 * its virtual store, so copying only a package's own directory is insufficient
 * for modules such as `leveldown`.
 */
function copyRuntimeDependencyInto(pluginDir, packageName) {
  const copied = new Set()
  const visit = (name, lookupPaths) => {
    if (copied.has(name)) return
    const manifestPath = runtimeRequire.resolve(`${name}/package.json`, { paths: lookupPaths })
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
    const source = resolve(manifestPath, '..')
    const target = resolve(pluginDir, 'node_modules', ...name.split('/'))
    mkdirSync(resolve(target, '..'), { recursive: true })
    rmSync(target, { recursive: true, force: true })
    cpSync(source, target, { recursive: true, dereference: true })
    copied.add(name)
    for (const dependency of Object.keys(manifest.dependencies || {})) {
      visit(dependency, [source])
    }
  }
  visit(packageName, [root])
}

function copyRuntimeDependencies(pluginDir) {
  // A rejected prototype bundled `leveldown`, but macOS Hardened Runtime will
  // not load that differently signed addon inside uTools. Production uses the
  // host-signed copy and removes every generated prototype artifact by exact
  // package name before packaging.
  for (const packageName of obsoleteRuntimeDependencies) {
    rmSync(resolve(pluginDir, 'node_modules', ...packageName.split('/')), { recursive: true, force: true })
  }
  for (const packageName of ['koffi']) {
    copyRuntimeDependencyInto(pluginDir, packageName)
  }
}

writeFileSync(publicPackageJson, commonJsPackageScope)
syncUtoolsPreloads(root, 'public')
// The Host fingerprint uses public/plugin.json and canonical preload sources.
// Keep the mirrors used for execution in sync with those same sources.
const runtimeIdentity = buildUtoolsRuntimeIdentity(root)
const artifactIdentity = withArtifactMetadata(runtimeIdentity, { packageVersion })
const runtimeIdentitySource = runtimeIdentityCommonJs(artifactIdentity)
writeFileSync(resolve(root, 'public/runtime-identity.cjs'), runtimeIdentitySource)
copyFileSync(pluginSource, rootPlugin)
writeFileSync(rootRuntimeIdentity, runtimeIdentitySource)
copyRuntimeDependencies(resolve(root, 'public'))

if (existsSync(distDir)) {
  mkdirSync(distDir, { recursive: true })
  copyFileSync(pluginSource, distPlugin)
  writeFileSync(distPackageJson, commonJsPackageScope)
  syncUtoolsPreloads(root, 'dist')
  writeFileSync(resolve(distDir, 'runtime-identity.cjs'), runtimeIdentitySource)
  // Vite copies ignored public/node_modules too. Start the generated staging
  // tree from the declared runtime dependencies, leaving local packages alone.
  if (!developmentMode) rmSync(resolve(distDir, 'node_modules'), { recursive: true, force: true })
  copyRuntimeDependencies(distDir)
  if (developmentMode) {
    writeFileSync(resolve(distDir, 'float.html'), developmentFloatEntry)
    writeFileSync(resolve(distDir, 'action.html'), developmentActionEntry)
  } else {
    // Serve mutates dist for local redirects. Only production may replace build.
    rmSync(buildDir, { recursive: true, force: true })
    cpSync(distDir, buildDir, { recursive: true, dereference: true })
  }
}

printEyPcBuildSummary(artifactIdentity, {
  label: 'EyPc uTools artifact',
  mode: developmentMode ? 'development' : 'production'
})
