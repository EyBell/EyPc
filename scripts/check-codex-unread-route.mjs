import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

// Baseline changes require the change reason and verification in the existing
// codex-unread-linkage task card and architecture owner, reviewed with the diff.
export function checkCodexUnreadRoute(root = resolve(fileURLToPath(new URL('..', import.meta.url)))) {
  const owner = readFileSync(resolve(root, 'preload/codex/desktop-unread-evidence.cjs'))
  const expected = '7c3732b25ebb0cbf725ec43cb0a86f52caf3a2477d20b2a3741d9d18fdc42a10'
  if (createHash('sha256').update(owner).digest('hex') !== expected) {
    throw new Error('Codex 未读通路基线改变：须审查原因、更新架构与验证记录后显式更新基线')
  }
  if (!owner.equals(readFileSync(resolve(root, 'public/codex/desktop-unread-evidence.cjs')))) throw new Error('Codex 未读 owner 镜像不一致')
  for (const name of ['preload/index.js', 'public/preload.js']) {
    const entry = readFileSync(resolve(root, name), 'utf8')
    for (const hook of ['createCodexDesktopUnreadRecovery?.(', 'this.unreadRecovery?.snapshotAllowed(',
      'completedInstance: codexDesktopCompletedInstance',
      'this.unreadRecovery?.snapshotAccepted(', 'this.unreadRecovery?.notificationAccepted(',
      'this.unreadRecovery?.bindingChanged(', 'this.unreadRecovery?.persistenceFailed(', 'this.unreadRecovery?.clear(this)',
      'codexDesktopFalsyReadAction({', 'codexDesktopPersistedReadBinding(parsed, retainedBinding, requireOwner)',
      'unreadStorage.loadIfMissing(unreadPath, codexDesktopUnreadReadGuard(unreadPath))',
      "this.unreadRecovery?.clear(this, process.platform === 'win32')"]) {
      if (!entry.includes(hook)) throw new Error(`${name}: Codex 未读通路缺少 ${hook}`)
    }
  }
  process.stdout.write('Codex 未读通路静态基线检查通过\n')
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) checkCodexUnreadRoute()
