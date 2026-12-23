import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { isAbsolute, join } from 'node:path'

const args = process.argv.slice(2)
const [destination, flag, platform = 'macos'] = args
const supportedPlatforms = ['macos', 'windows', 'linux-wayland']
if (!destination || !isAbsolute(destination) || args.length !== 1 && !(args.length === 3 && flag === '--platform')
  || !supportedPlatforms.includes(platform)) {
  throw new Error(`Usage: node platform/ezagent-v4/stage-source.mjs ABSOLUTE_NEW_PACKAGE_DIRECTORY [--platform ${supportedPlatforms.join('|')}]`)
}

const require = createRequire(import.meta.url)
const viteRequire = createRequire(require.resolve('vite/package.json'))
const { build } = viteRequire('esbuild')
const local = import.meta.dirname
const registrationBytes = await readFile(join(local, 'source-registration.json'))
const registration = JSON.parse(registrationBytes)
const result = await build({
  absWorkingDir: join(local, '..', '..'),
  entryPoints: [join(local, 'source-worker.cjs')],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node22',
  legalComments: 'none',
  write: false
})
const files = new Map([
  ['worker.cjs', result.outputFiles[0].contents],
  ['registration.json', registrationBytes]
])
const manifest = {
  schema: 'ez.plugin.v4',
  id: registration.pluginId,
  name: 'EyPc authenticated local source',
  version: require('../../package.json').version,
  apiVersion: 'ez.platform.v4',
  workerProtocol: 'ez.plugin-worker.v2',
  runtime: 'node',
  entry: 'worker.cjs',
  registration: 'registration.json',
  platforms: [platform],
  actions: registration.actions.map(action => action.id),
  capabilities: registration.capabilities.map(capability => capability.id),
  permissions: [],
  resourceBudget: {
    memoryMb: 64,
    maxConcurrency: 1,
    maxFrameBytes: 65536,
    idleTimeoutMs: 60000,
    requestTimeoutMs: 5000,
    maxRestartsPerMinute: 3
  },
  integrity: [...files].map(([filePath, bytes]) => ({
    path: filePath,
    sha256: createHash('sha256').update(bytes).digest('hex')
  })),
  signature: {
    algorithm: 'ed25519',
    keyId: 'production-signing-required',
    value: Buffer.alloc(64).toString('base64')
  }
}

await mkdir(destination, { mode: 0o700 })
for (const [filePath, bytes] of files) await writeFile(join(destination, filePath), bytes, { mode: 0o600 })
await writeFile(join(destination, 'plugin.json'), `${JSON.stringify(manifest, null, 2)}\n`, { mode: 0o600 })
