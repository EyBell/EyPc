# EyPc 在 EzAgentPlatform v4 上的适配

Worker 复用 EyPc 的 V7 Kernel，通过 `eypc.companion.snapshot` 向桌面 UI 提供当前 Worker 代次、任务包号、拓扑版本和有界匿名根任务。来源缺失时返回 `unavailable`，快照标为不完整。分页快照和精确打开见下文。已验证本机临时签名与正常 Core 调用。Shell 的 Main／Float 和隔离偏好冷启已用签名合成任务验收。真实 Codex 同实例来源、精确打开与旧宿主偏好交接待验。

```sh
node --test platform/ezagent-v4/*.test.cjs
node platform/ezagent-v4/stage.mjs ABSOLUTE_NEW_PACKAGE_DIRECTORY [--platform macos|windows|linux-wayland]
```

打包复用本仓 Vite 锁定的 esbuild，并以 EyPc 仓库根目录为构建基准。`--platform` 选择清单中的目标平台，省略时沿用 `macos`。同一源码和依赖锁生成相同的 Worker 与动作登记字节。Unix 适配使用文件描述符 3/4，Windows 适配连接平台为本进程分配的本机命名管道。两者共用帧编码、动作和回执。

目标目录由打包脚本新建，内含 Worker、登记描述符和绑定资产摘要的清单。Worker 以 Node 22 为打包目标。受信启动者为目标解释器和登记签名，交付时记录软件包和 Node 摘要。签名扩展接纳 `22.23.5` 起的 Node 22 或 Node 24，文件名随平台为 `node` 或 `node.exe`。 [L-扩展装载](../../../EzAgentPlatform/.Worktrees/codex/260830-plugin-registry/Docs/Plugins/plugin-registration-v4.md#eypc-signed-extension-launch)

后续以 [L-EyPc 首轮实施计划](../../../EzAgentPlatform/vibe/specs/2611/261127/1913-eypc-host-migration/plan.md#implementation-and-acceptance) 为准。


## 浮窗偏好只读导出

命令只读调用者给出的一个常规文件，不读取本机 uTools 状态或真实用户资料，也不启动旧应用。符号链接、目录和其他非常规文件会拒绝。文件超过 4096 字节同样拒绝。

```sh
node platform/ezagent-v4/float-presentation.cjs TWO_FIELD_JSON
```

输入对象只能包含 `displayStyle` 与 `position`。缺省样式和未保存位置输出 `null`，不会写成 `water` 或默认贴边。显式 `water`、`card`、`edge` 会原样保留。`position.version` 存在且不是 2 时返回 `version_rejected`，不按旧坐标解释。坐标残缺、屏幕不足以还原，或数值绝对值超过 100000 时返回 `position_unrecoverable`，不把该位置丢成 `null`。多出的字段、无法读取的文件返回 `input_rejected`。


## 分页快照

`eypc.companion.snapshot` 仍只接受 `{}`，最多返回 256 条，超过则 `complete` 为 false。新增 UI-only 低风险动作 `eypc.companion.snapshot.page`，输出仍是 `ez.eypc.snapshot-output.v4`。输入 `ez.eypc.snapshot-page-input.v4` 只能是 `{}` 或精确的 `{workerGeneration,packageRevision,topologyRevision,offset}`。Shell 按 256 递增 offset；短页结束，恰好整页再取一次空尾页。各页的代次、包号、拓扑、来源状态和 `complete` 与首页一致。这里的 `complete` 只表示源已证实完整，不表示本页收齐。Worker 只冻结一份已匿名快照，最多 10000 条根；冻结区间按单调时钟计 5 秒，不混入新包。身份不符、过期或偏移错误会拒绝。超过 10000 条直接失败，不截断后假装完整。来源不可用时 `sourceStatus` 为 `unavailable`，`canOpen` 仍为 false。

## 独立任务源

`source-registration.json` 与 `source-worker.cjs` 供平台插件内部使用，单独维护，不放入 uTools 的 `build/`。通过已认证的本地任务桥提供 `eypc.source.snapshot`、`eypc.source.open` 与 `eypc.source.open.status`。宿主切换后重新读取快照。分页保留整份来源的完整性，仅同一代次和修订的目标能打开。查询沿用原操作号，只有同目标的可见回执可以确认打开。边界与隔离测试见 [L-主线核验](../../docs/worktree-control/261223-main-delivery.md)。

## 来源交接与关闭

Worker 沿单次调用向平台请求匿名快照、选中任务的打开派发及原操作查询。派发允许返回 `dispatched`，真实可见只接受同目标的后续查询回执。等待时收到本次取消、关停或输入端关闭即退出。错误目标回执回报待核，错误协议帧拒绝并结束进程。缺失的来源继续返回不可用状态。 [L-交接与装载回执](../../../EzAgentPlatform/.Worktrees/codex/260830-plugin-registry/vibe/specs/260830/1857-plugin-registry/spec.md#floating-launcher-routing-receipt)
