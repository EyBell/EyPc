# 快捷键管理 · 跳转缓存

关键词：快捷键、来源缓存、任务轮次、宿主验收

EyPc 主题 `261120-eypc-shortcut-optimization` 在独立工作树实施。源分支 `codex/261120-eypc-shortcut-optimization` 建于 `81bf91b`，本批基线为 `981418b`，包含 `95f7c0c` 的 Codex 原生状态与新任务登记修正。

主题、组件和归档已进入主检出。打开[专题规格](../../vibe/specs/261120/eypc-shortcut-optimization/spec.md)查生效入口，[跳转缓存组件](../../vibe/specs/261120/eypc-shortcut-optimization/jump-cache-component.md)查轮次、统一缓存及核验场景，[迁移索引](../../vibe/specs/261120/eypc-shortcut-optimization/shortcut-requirement-migration-index.md)保留旧条款和取代依据。

两批已在源工作树落地。任务跳转使用已发布的来源缓存，补齐承接有效位置。排队与原生应用就绪后复核原任务，回执按原状态实例入账。主窗、浮窗与 Runner 的键位作用域及有效绑定已接线。需求登记、来源锚点及专题代码链接已核。

源工作树 20:04:03 的构建保留为专题验收记录。主检出已通过 `2424237` 合入专题，并保留 Side 定向补读、原生读态核对和开窗观测。主检出 20:20:45 的合并构建及定向核验通过。当时的 `dist/plugin.json` 仅作历史记录。

2026-11-20 主检出按用户确认的范围接入热态快捷入口、精确打开和原生读态补核。实际开窗验收继续使用同一应用的两种派发方式。[主检出实施与验收](../../vibe/specs/261114/codex-state-sync/delivery.md#shortcut-read-reconciliation-261120)。

## 主目录实机验收

从主目录 [L-发布清单](../../build/plugin.json) 所在的完整 `build/` 目录接续，由用户打包。先记录主线提交和当次构建的版本、Host、Renderer、构建时间，并与实际加载版本核对。历史对照提交为 `bf12bb0`，主线合入点为 `2424237`。

待验。用同一版连续跳转，分别核实派发、实际开窗、目标轮次与原生已读。仅旁听 Shift、Option、Command 的按下和松开，单独记录 ⌥A、⌥Space 的应用响应及组合键是否透传。按上方主检出实施与验收入口记录结果，未命中的组合不能被抢占。
