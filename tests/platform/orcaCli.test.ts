import { describe, expect, it } from 'vitest'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'

const require_ = createRequire(import.meta.url)
const cli = require_(resolve(process.cwd(), 'preload/orca/cli.cjs')) as {
  resolveOrcaExecutable: (dependencies?: Record<string, unknown>) => string
  LINUX_SCREEN_READER: string
}

describe('Orca CLI resolution', () => {
  it.each([
    [{ code: 'ENOENT' }, '', 'missing-cli'],
    [{ killed: true }, '', 'timeout'],
    [{ code: 'ETIMEDOUT' }, '{"ok":true}', 'timeout']
  ] as const)('preserves process failure %j before parsing stdout', async (error, stdout, code) => {
    const { createOrcaCli } = require_(resolve('preload/orca/cli.cjs'))
    const runner = createOrcaCli({
      env: { ORCA_CLI_COMMAND: 'synthetic-orca' },
      execFile: (_file: string, _args: string[], _options: unknown, done: (failure: unknown, data: string) => void) => done(error, stdout)
    })
    await expect(runner.json(['status'])).resolves.toMatchObject({ ok: false, error: { code } })
  })

  it('prefers ORCA_CLI_COMMAND', () => {
    expect(cli.resolveOrcaExecutable({
      env: { ORCA_CLI_COMMAND: '/opt/orca/bin/orca' },
      platform: 'linux'
    })).toBe('/opt/orca/bin/orca')
  })

  it('never falls through to the Linux screen reader', () => {
    expect(cli.resolveOrcaExecutable({
      platform: 'linux',
      which: () => cli.LINUX_SCREEN_READER,
      fs: { existsSync: () => false }
    })).toBe('')
  })
})
