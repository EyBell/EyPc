# 工作树合入索引

2026-12-23，本机 EyPc 仅保留主目录和本地分支 `main`。附加工作树和 stash 均为 0。直连与离线同步已合入 `main`，原工作树及本地分支按授权移除。

## 主目录待验

用户从主目录 [L-发布清单](build/plugin.json) 所在的完整 `build/` 打包。加载后先核对 [L-主目录构建身份](vibe/specs/PROJECT_STATUS.md#desktop-recovery-261223)，再按 [L-直连与离线同步](docs/worktree-control/261223-eypc-sync.md#主目录实机验收)、[L-浮窗](docs/worktree-control/261120-eypc-float-card-compact.md#主目录实机验收) 和 [L-快捷键](docs/worktree-control/261120-eypc-shortcut-optimization.md#主目录实机验收) 验收。三项均可从主目录接续。

## 历史盘点

最后一项 [L-直连工作树归档](docs/worktree-control/261223-eypc-sync.md#工作树归档) 保留原提交和恢复入口。此前 [L-首批清理](docs/worktree-control/261223-cleanup.md) 核销了 13 条附加登记，后续又核销 11 个历史分支和两条 stash。下方记录反映各次盘点当时的状态。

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
