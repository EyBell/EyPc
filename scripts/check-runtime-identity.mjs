import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { buildUtoolsRuntimeIdentity, readUtoolsPackageVersion } from './utools-runtime-identity.mjs'

const root = resolve(import.meta.dirname, '..')
const actual = createRequire(import.meta.url)(resolve(root, 'public/runtime-identity.cjs'))
const expected = buildUtoolsRuntimeIdentity(root)
for (const [key, value] of Object.entries(expected)) {
  assert.equal(actual[key], value, `runtime identity ${key} is stale; rebuild the affected artifact before accepting this change`)
}
assert.equal(actual.packageVersion, readUtoolsPackageVersion(root), 'runtime identity packageVersion must match public/plugin.json version')
console.log(`Runtime identity passed: ${Object.keys(expected).length} fields`)
