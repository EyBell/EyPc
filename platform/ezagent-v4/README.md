# EyPc 在 EzAgentPlatform v4 上的 Mac 试用

Worker 复用 EyPc 的 V7 Kernel，通过 `eypc.companion.snapshot` 向桌面 UI 提供当前 Worker 代次、任务包号、拓扑版本和有界匿名根任务。来源缺失时返回 `unavailable`，快照标为不完整。已验证本机临时签名与正常 Core 调用。Shell 的 Main／Float 和隔离偏好冷启已用签名合成任务验收。真实 Codex 同实例来源、精确打开与旧宿主偏好交接待验。

```sh
node --test platform/ezagent-v4/companion.test.cjs
node platform/ezagent-v4/stage.mjs ABSOLUTE_NEW_PACKAGE_DIRECTORY
```

打包复用本仓 Vite 锁定的 esbuild。目标目录由打包脚本新建，内含 Worker、登记描述符和绑定资产摘要的清单。候选清单的占位签名须替换为经明确授权的实际签名，平台的受信启动者再登记公钥、清单摘要和 Node 解释器摘要。 [L-平台独立试用启动](../../../EzAgentPlatform/.Worktrees/codex/260830-plugin-registry/Docs/Plugins/plugin-registration-v4.md#eypc-local-pilot-launch)

后续以 [L-EyPc 首轮实施计划](../../../EzAgentPlatform/vibe/specs/2611/261127/1913-eypc-host-migration/plan.md#implementation-and-acceptance) 为准。
