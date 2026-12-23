# 工作树合入索引

2026-12-23，主目录 `main` 为唯一检出。原 13 条附加登记已全部处理，已核分支和两条 stash 均保留。完整依据见 [L-逐树归并和清理结果](docs/worktree-control/261223-cleanup.md)。

当前打包入口在主目录 [L-发布清单](build/plugin.json) 所在的完整 `build/`。实际加载与同版验收待办，分别从 [L-浮窗](docs/worktree-control/261120-eypc-float-card-compact.md#主目录实机验收) 和 [L-快捷键](docs/worktree-control/261120-eypc-shortcut-optimization.md#主目录实机验收) 接续。

## 历史盘点

2026-12-23 清理前的 [L-逐树差异与恢复](docs/worktree-control/261223-release-review.md) 和 [L-前次主线交付](docs/worktree-control/261223-main-delivery.md) 保留当时的状态。日后发布前按 [L-发布前自动归并](vibe/rules/documentation.md#release-integration) 复查。


2026-09-17 复核时，Git 清单只有主检出 `main`。此前的附加 Git worktree 已在 08-30 / 09-07 清完。

| 任务 | 源分支 / HEAD | 当前状态 | 后续 |
|---|---|---|---|
| [已完成未读钉选](docs/worktree-control/260829-completed-unread-pin-sequence.md) | `codex/260829-completed-unread-pin-sequence` / `129b5f68` | 检出早已移除；分支保留；兄弟目录只留 identity 备份 | 不要把备份目录当 worktree 恢复 |

## 具名工作树

当前无附加检出。

<!-- worktree-control-observations:start -->
| 任务与主目录记录 | 进度 / 保留 | 核心规划 | 下一步 / 恢复条件 | 标记 |
| --- | --- | --- | --- | --- |

[Git、规划摘要与缓存引用记录](docs/worktree-control/index.json#L1)
<!-- worktree-control-observations:end -->
