import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const root = resolve(import.meta.dirname, '..')
const environmentPath = resolve(root, '.codex/environments/environment.toml')
const packagePath = resolve(root, 'package.json')

function fail(message) {
  throw new Error(`Codex Environment validation failed: ${message}`)
}

function actionCommand(environmentSource, actionName) {
  const blocks = environmentSource.split(/\n\[\[actions\]\]\s*/).slice(1)
  const block = blocks.find((candidate) => new RegExp(`^name = "${actionName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"$`, 'm').test(candidate))
  return block?.match(/^command = "([^"]+)"$/m)?.[1] || ''
}

if (!existsSync(environmentPath)) fail(`missing ${environmentPath}`)
if (!existsSync(resolve(root, 'scripts/install-project-dependencies.mjs'))) fail('missing dependency installer')

const environmentSource = readFileSync(environmentPath, 'utf8')
const packageJson = JSON.parse(readFileSync(packagePath, 'utf8'))
const setupScript = environmentSource.match(/^script = "([^"]+)"$/m)?.[1] || ''

if (setupScript !== 'npm run install:dependencies') {
  fail(`setup must use npm run install:dependencies, received ${setupScript || '<missing>'}`)
}
if (actionCommand(environmentSource, 'Build') !== 'npm run build') {
  fail(`Build action must use npm run build, received ${actionCommand(environmentSource, 'Build') || '<missing>'}`)
}
if (actionCommand(environmentSource, 'Serve') !== 'npm run serve') {
  fail(`Serve action must use npm run serve, received ${actionCommand(environmentSource, 'Serve') || '<missing>'}`)
}
if (typeof packageJson.scripts?.['install:dependencies'] !== 'string') {
  fail('package.json is missing scripts.install:dependencies')
}
if (typeof packageJson.scripts?.build !== 'string' || /\bpnpm\s+run\s+(?:build|serve)\b/.test(packageJson.scripts.build)) {
  fail('package.json build must not depend on a PATH-provided pnpm executable')
}
if (!/^pnpm@/.test(packageJson.packageManager || '')) fail('package.json must keep a pinned pnpm packageManager for lockfile installation')
if (!existsSync(resolve(root, 'pnpm-lock.yaml'))) fail('pnpm-lock.yaml is missing')

process.stdout.write('Codex Environment validation passed\n')
