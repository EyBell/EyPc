# 工作树合入索引

2026-12-23，主目录 `main` 已合入本次直连优化，保留一棵已合入的隔离工作树。原 13 条附加登记已全部处理，已核分支和两条 stash 均保留。完整依据见 [L-逐树归并和清理结果](docs/worktree-control/261223-cleanup.md)。

当前打包入口在主目录 [L-发布清单](build/plugin.json) 所在的完整 `build/`。实际加载与同版验收待办，分别从 [L-浮窗](docs/worktree-control/261120-eypc-float-card-compact.md#主目录实机验收) 和 [L-快捷键](docs/worktree-control/261120-eypc-shortcut-optimization.md#主目录实机验收) 接续。

## 历史盘点

2026-12-23 清理前的 [L-逐树差异与恢复](docs/worktree-control/261223-release-review.md) 和 [L-前次主线交付](docs/worktree-control/261223-main-delivery.md) 保留当时的状态。日后发布前按 [L-发布前自动归并](vibe/rules/documentation.md#release-integration) 复查。


2026-09-17 复核时，Git 清单只有主检出 `main`。此前的附加 Git worktree 已在 08-30 / 09-07 清完。

| 任务 | 源分支 / HEAD | 当前状态 | 后续 |
|---|---|---|---|
| [已完成未读钉选](docs/worktree-control/260829-completed-unread-pin-sequence.md) | `codex/260829-completed-unread-pin-sequence` / `129b5f68` | 检出早已移除；分支保留；兄弟目录只留 identity 备份 | 不要把备份目录当 worktree 恢复 |

## 具名工作树

本批 [L-直连与离线同步](docs/worktree-control/261223-eypc-sync.md) 已快进合入主目录。下表以归并时的提交为准，后续构建时间和文档回写见 [L-主目录构建](vibe/specs/PROJECT_STATUS.md#desktop-recovery-261223)。

<!-- worktree-control-observations:start -->
| 任务与主目录记录 | 进度 / 保留 | 核心规划 | 下一步 / 恢复条件 | 标记 |
| --- | --- | --- | --- | --- |
| [261223-eypc-sync](docs/worktree-control/261223-eypc-sync.md) | 已合入主线并重新构建 / retained | 端点恢复、低开销回读、离线保留任务和未读 | 用户用主目录 build 打包；安装后核对实载身份、同步与 CPU | `4d3b3c362bad20fd` |

[Git、规划摘要与缓存引用记录](docs/worktree-control/index.json#L1)
<!-- worktree-control-observations:end -->

<!-- worktree-task-index:261223-eypc-sync:start -->
| Task ID | Repository | Child Branch | Detail | Source Head | Target Head | Worktree | Milestone | Merge | Push | Marker | State At | Next Action |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `261223-eypc-sync` | `eypc` | `codex/261223-eypc-sync` | [task owner](docs/worktree-control/261223-eypc-sync.md#L1) | `78e95c38cf4b` | `main@78e95c38cf4b` | clean | complete | integrated 2/2 | not-authorized | `2c58fcb8c7b5` | `2026-12-23T04:11:00Z` | retain worktrees until exact cleanup authorization names the child path and branch |
<!-- worktree-task-index:261223-eypc-sync:end -->
