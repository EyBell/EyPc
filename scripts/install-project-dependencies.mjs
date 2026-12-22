import { existsSync, readFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { dirname, join, resolve } from 'node:path'

const root = resolve(import.meta.dirname, '..')
const packageJson = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
const packageManager = packageJson.packageManager
const packageManagerMatch = /^pnpm@(.+)$/.exec(packageManager || '')

if (!packageManagerMatch) {
  throw new Error(`package.json packageManager must pin pnpm, received: ${packageManager || '<missing>'}`)
}

const expectedVersion = packageManagerMatch[1]
const requestedArgs = process.argv.slice(2)
const packageManagerArgs = requestedArgs.length > 0 ? requestedArgs : ['install', '--frozen-lockfile']

function runVersion(command, args) {
  const result = spawnSync(command, args, {
    cwd: root,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe']
  })
  if (result.error || result.status !== 0) return ''
  return `${result.stdout || ''}${result.stderr || ''}`.trim()
}

function versionMatches(output) {
  return output.split(/\r?\n/).map((line) => line.trim()).findLast(Boolean) === expectedVersion
}

function finish(command, args) {
  const result = spawnSync(command, args, {
    cwd: root,
    stdio: 'inherit'
  })
  if (result.error) throw result.error
  process.exit(result.status ?? 1)
}

const directPnpm = runVersion('pnpm', ['--version'])
if (versionMatches(directPnpm)) {
  finish('pnpm', packageManagerArgs)
}

const corepackCommands = [
  ['corepack', ['pnpm']],
  [process.execPath, [join(dirname(process.execPath), '..', 'lib', 'node_modules', 'corepack', 'dist', 'pnpm.js')]],
  [process.execPath, [join(dirname(process.execPath), 'node_modules', 'corepack', 'dist', 'pnpm.js')]]
]

const npmRootResult = spawnSync('npm', ['root', '-g'], {
  cwd: root,
  encoding: 'utf8',
  stdio: ['ignore', 'pipe', 'pipe']
})
if (!npmRootResult.error && npmRootResult.status === 0) {
  const npmRoot = String(npmRootResult.stdout || '').trim()
  if (npmRoot) {
    corepackCommands.push([
      process.execPath,
      [join(npmRoot, 'corepack', 'dist', 'pnpm.js')]
    ])
  }
}

for (const [command, prefixArgs] of corepackCommands) {
  const entry = prefixArgs.at(-1)
  if (command === process.execPath && !existsSync(entry)) continue
  const versionArgs = command === 'corepack' ? [...prefixArgs, '--version'] : [...prefixArgs, '--version']
  if (versionMatches(runVersion(command, versionArgs))) {
    finish(command, [...prefixArgs, ...packageManagerArgs])
  }
}

const npmExec = spawnSync('npm', [
  'exec',
  '--yes',
  '--package',
  packageManager,
  '--',
  'pnpm',
  ...packageManagerArgs
], {
  cwd: root,
  stdio: 'inherit'
})
if (npmExec.error) throw npmExec.error
process.exit(npmExec.status ?? 1)
