# 快捷打开立即已读：实现与验证

1. 快捷查看按来源确认本轮已读。Orca 执行 [#-目标前台确认](#orca-foreground-261214)，旧的派发口径仅作历史记录。用户需求见 [RAW-221](raw-requirement.md#L11)，冲突决定见 [设计](spec.md#L1)。
2. 实现：新增 `preload/companion/shortcut-read.cjs`，Kernel navigation 的 openTarget 统一捕获/核对/提交；仅 public root 投影清 unread，Provider 节点保留。覆盖全局、局部、未读入口、上一下一和快速跳转；不扩大到普通卡片/自动恢复。
3. 保护：失败不清、进行中不转完成；旧同轮数据和 metadata-only 刷新不闪回；新轮次、原生布尔变化、子成员变化、任务删除重建、初始化代际或关闭使旧记录失效。快捷来源不会再经过旧的 Claude native-read fallback，避免迟到确认误清新轮次。
4. 原内核投影只驻内存。Orca 新增单次有界的前台核验，旧接口沿用本地查看记录。既有打开应用/派发过程本身仍可能耗时，不能称为零耗时。原有临时冻结追踪保留，并增加 `shortcut-local-read` 接受事件。
5. VerificationImpactTrace：Shortcut → navigation → actions receipt → Kernel public-root projection → counts/selectors/UI；异步结果与新轮次、任务实例、成员/原生布尔变化竞争。由新增模块/Kernel 输入变化升级到类型检查、构建和产物校验。
6. 聚焦回归：shortcutReadReceipts、companionTaskKernel、companionNavigationBridge、codexCompanion 共 4 套件 211/211。覆盖四 Provider、不额外触发 preflight、旧快照、新轮次、失败、迟到原生成功、成员变化、移除/重建、重置、自动恢复排除及各快捷入口。最初运行时并行导航测试在更新中出现失败；同目录最终集成回归已全部通过，未覆盖或撤回并行导航/Orca 实现。
7. 构建：合同、vue-tsc、生产构建、uTools 产物、需求/来源锚点校验通过；92 对已跟踪镜像校验，新增 freeze-trace 与 shortcut-read 的 source/public/dist 逐字节一致。入口预算保持已有失败：14,761 对 14,679，超 82 行；本轮未增加 preload/index.js 行数，也未放宽门禁。未跑全仓测试。
8. 工作区产物：EyPc V7，`host-0f2f731bf53e95875d86 / renderer-e8d47a2a95408bba843c`；builtAt `2026-09-15T07:35:50.098Z`（北京时间 `2026/09/15 15:35:50`）。生成包包含当时工作区并行 Claude/Orca/导航改动，不将它们归为本次实现。
9. 状态：`focused-automated-verified / artifact-ready / host-not-retested`。未启动/启用/重载插件，未替换安装包，未提交/推送。之前的主线程卡顿尚未实机归因，不能凭本次快路径回归宣告「不会再卡死」。后续按 [卡顿归因判据](../../260914/plugin-startup-freeze/yesterday-audit.md#L43) 实测。

<a id="orca-foreground-261214"></a>

## 2026 年 12 月 14 日　确认具体任务位于前台后再清本地未读

1. 按 [L-确认条件](spec.md#orca-foreground-261214) 将选中、导航、来源记录和内核提交绑定到同一完成实例。来自上一轮的原生未读布尔值不能直接沿用到下一次完成。字段缺失时，先更新本地运行与完成记录，再发布首个完成包。
2. macOS 跳转后读取 Orca 当前工作树、活动页签、窗格、终端代次和本轮完成时刻。系统前台进程、焦点窗口和焦点控件的所属窗口须一致。焦点控件或祖先须提供与目标完整窗格键精确相等的标识。核查限定在本次操作的两秒内，禁用标题推断和延迟补清。
3. 现场只读检查取得了活动布局，未取得可用的原生窗口与窗格对应标识。新代码无法确认时允许跳转并保留提醒。原本已在前台、多窗口、下一轮、关闭重建、重复回执及取消均待候选实载。12 月 13 日旧版的本地已读回执不能验收新条件。
4. [L-前台核验](../../../../preload/orca/open.cjs#L214) · [L-来源实例](../../../../preload/orca/index.cjs#L223) · [L-九批交付](../../261114/codex-state-sync/delivery.md#codex-review-implementation-261214)

<a id="orca-shortcut-view-261213"></a>

## 2026-12-13 Orca 快捷查看后仍显示完成未读

1. 用户反馈快捷键已经打开对应页面和任务，完成未读仍保留。实载中三次全局快捷调用只有派发记录。Orca 的打开接口一直保持 `confirmsRead=false`，旧逻辑因此没有接受本地查看。
2. Orca 确认目标窗格已跳转后，检查终端句柄、任务身份、完成时间、成员状态及当前请求。只有原快捷目标仍处于同一轮完成未读时，才在 EyPc 清除该轮标记。缺少逐窗格未读字段的版本沿用已有本地查看记录，按本轮完成时间登记。原生字段存在时仅更新 EyPc 的本轮显示。普通派发、目标已变、失败及新一轮不清。Codex 原生任务仍须原生确认。
3. [L-窗格跳转](../../../../preload/orca/open.cjs#L193) · [L-完成实例](../../../../preload/orca/index.cjs#L223) · [L-快捷回执](../../../../preload/companion/task-kernel.cjs#L1274) · [L-构建与实测边界](../../261114/codex-state-sync/delivery.md#codex-wake-orca-view-261213)
4. 19:03:27，18:45 版实载。用户用全局快捷键打开目标后，EyPc 第 79 包清除该完成实例的未读，浮窗于返回后 190 毫秒应用。第 93 包仍已读。Orca 原生已读未获确认，下一轮提醒待核。[L-现场时间线](../../261114/codex-state-sync/delivery.md#codex-history-subscription-261213)
