# 工作树合入索引

2026-12-23 本地主线按文件纳入已核的任务内核优化、任务源修复及构建目录调整。保留两棵实验树及原有历史现场。打包取主目录 `build/`。[L-本次主线交付](docs/worktree-control/261223-main-delivery.md)

前次盘点已复核 14 条登记。统一提交的业务内容已进主线。当时两棵实验树有待评估差异，另有一个旧合并现场，主目录构建含未提交源码。[L-逐树差异与恢复](docs/worktree-control/261223-release-review.md) · [L-发布前自动归并](vibe/rules/documentation.md#release-integration)

## 历史盘点

2026-09-17 复核时，Git 清单只有主检出 `main`。此前的附加 Git worktree 已在 08-30 / 09-07 清完。

| 任务 | 源分支 / HEAD | 当前状态 | 后续 |
|---|---|---|---|
| [已完成未读钉选](docs/worktree-control/260829-completed-unread-pin-sequence.md) | `codex/260829-completed-unread-pin-sequence` / `129b5f68` | 检出早已移除；分支保留；兄弟目录只留 identity 备份 | 不要把备份目录当 worktree 恢复 |

## 具名工作树

<!-- worktree-control-observations:start -->
| 任务与主目录记录 | 进度 / 保留 | 核心规划 | 下一步 / 恢复条件 | 标记 |
| --- | --- | --- | --- | --- |
| [261120-eypc-float-card-compact](docs/worktree-control/261120-eypc-float-card-compact.md) | local-main-ready / active | 页签顶格，额度与首组标题同排，最后 30 分钟读分钟 | 从主检出产物接入 uTools 并手测外观及交互；手测反馈后在功能工作树继续 | `6dadb481470cd014` |
| [261120-eypc-shortcut-optimization](docs/worktree-control/261120-eypc-shortcut-optimization.md) | local-main-ready / active | 分来源发布跳转缓存，复核轮次与派发，收敛主窗、浮窗和 Runner 键位 | 从主检出产物接入 uTools；核对同版加载、连续按键、实际窗口到达和原生清读 | `ebda2f2fd5f1f098` |
| [261209-eypc-input-delivery](docs/worktree-control/261223-release-review.md) | main-contained / retained | 清除已结束轮次的待输入残留 | 保留既有交付证据；同类复发时核对轮次和待输入证据 | `f640ede6d6f78f65` |
| [261217-eypc-cpu-passive](docs/worktree-control/261223-release-review.md) | experiment-review / retained | 任务同步、按键透传、CPU 与展示优化 | 隔离对比任务投影和 CPU；同一输入的正确性和成本通过后再判是否采用 | `5b92b113d9452bc9` |
| [261222-eypc-main-unified](docs/worktree-control/261223-release-review.md) | content-in-main / retained | 核对已进入主线的任务同步和资源更新 | 不带入本机安装审批配置；发现新的非生成差异再逐项核对 | `f3a643a38e6ed669` |

[Git、规划摘要与缓存引用记录](docs/worktree-control/index.json#L1)
<!-- worktree-control-observations:end -->
