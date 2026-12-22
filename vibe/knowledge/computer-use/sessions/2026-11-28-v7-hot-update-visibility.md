---
schema: computer-use-session/v1
session_id: eypc-v7-hot-update-visibility-20261128
status: interrupted
recording_fidelity: live-complete
project: eypc
task_ref: ../../../specs/261114/codex-state-sync/delivery.md
route_id: eypc-float-native-pin-visibility
host: codex-desktop-macos
application: org.yuanli.utools
surface: EyPc Main 与 Float
started_at: 2026-11-28T11:02:18+08:00
ended_at: 2026-11-28T11:09:14+08:00
privacy: sanitized
---

# V7 热更新双窗可见核验

## Preflight

1. 统一实时脚本已确认 11 月 27 日 22:08:10.430 构建的 V7 实载。#94 的 Main 隐藏，Float 折叠。既有只读入口无法改变窗口可见性。
2. 沿用 [EyPc 双窗入口](2026-11-25-v7-reload-visibility.md)，在当前 uTools 实例尝试显示 Main 外观预览和展开 Float。取数与验收以统一实时脚本的同宿主、同包号和当前窗代回执为准。
3. 操作范围为当前开发插件窗口的导航。需要外部请求确认时保留给用户。保留脱敏操作摘要与回执，操作结束核对宿主代次。

## Events

| 序号 | 时间 | 方法 | 输入 | 操作前状态 | 结果 | 操作后状态 | 校验 | 决定 | 影响 | 证据 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | 11:02 后 | `getApp` | `org.yuanli.utools` | Main 隐藏，Float 折叠 | 找到当前 EyPc Float 与 uTools 菜单 | 折叠球面可操作 | 定位 Float 展开入口 | 展开 Float | 观察 | — |
| 2 | 11:02:49.838 | `click` | Float 球面按钮，临时索引 3 | Float 折叠 | 按下球面按钮 | 待回读 | 展开请求已发 | 查询浮窗 | 导航 | — |
| 3 | 11:02:49 后 | `getAXState` | `org.yuanli.utools` | 球面已点击 | 无树变化 | 仍为折叠态 | 索引点击未展开 | 查看球面热区 | 观察 | — |
| 4 | 11:03:06.054 | `getAXStateAndScreenshot` | `org.yuanli.utools` Float 球面 | 折叠态 | 取得球面位置 | 上区可定位 | 球面热区对照通过 | 点击展开热区 | 观察 | — |
| 5 | 11:03:23.050 | `click` | Float 球面上区，临时坐标 352、21 | 折叠态 | 已点击展开热区 | 待读取 | 展开请求已发 | 回读浮窗 | 导航 | — |
| 6 | 11:03:24.171 | `getAXState` | `org.yuanli.utools` Float 动态页 | 已申请展开 | 动态页可见 | Float 已展开 | Float 可进入同包回执核对 | 保持窗口供脚本取数 | 观察 | — |
| 7 | 11:04:59.784 | `getAXState` | `org.yuanli.utools` 窗口菜单 | Float 展开，Main 隐藏 | 定位窗口菜单 | 菜单可操作 | 查找 Main 导航 | 打开窗口菜单 | 观察 | — |
| 8 | 11:04:59.795 | `click` | 窗口菜单，临时索引 1761 | 菜单已定位 | 已点击 | 待回读 | 主窗入口请求已发 | 读取菜单 | 导航 | — |
| 9 | 11:05:00.549 | `getAXState` | `org.yuanli.utools` 窗口菜单 | 窗口菜单已点击 | 找到禁用的前置全部窗口项 | 无 Main 入口 | 窗口菜单无法前置 Main | 收起菜单 | 观察 | — |
| 10 | 11:06:58.656 | `performSecondaryAction` | 窗口菜单 `Cancel` | 窗口菜单已打开 | 取消菜单 | 待读取 | 已退出菜单 | 回读 Float | 导航 | — |
| 11 | 11:06:59.512 | `getAXState` | `org.yuanli.utools` | 已取消菜单 | 还原 Float | Float 仍展开 | 浮窗可继续取回执 | 查找主窗命令入口 | 观察 | — |
| 12 | 11:07:34.288 | supporting-event | uTools 官方 URI，EyPc「Codex额度」 | Main 隐藏 | 系统派发成功 | 待回读 | 首次请求打开 Main | 核实际窗口 | 导航 | — |
| 13 | 11:07:45.478 | `getAXState` | `org.yuanli.utools` 搜索窗 | 已派发外部请求 | 定位「外部请求打开插件应用」提示 | 等待确认 | 找到普通搜索入口的窗口 | 取消外部请求 | 观察 | — |
| 14 | 11:07:57.982 | `pressKey` | `Escape` | 外部请求提示打开 | 已取消外部请求 | 待回读 | 保留用户确认边界 | 读取最近使用 | 导航 | — |
| 15 | 11:07:58.451 | `getAXState` | uTools 搜索窗 | 已发取消 | 显示普通最近使用条目 | 有「Codex额度」条目 | 当前可走本地菜单 | 打开 Codex额度 | 观察 | — |
| 16 | 11:08:13.747 | `click` | 最近使用「Codex额度」，临时索引 47 | 本地条目可用 | 已点击条目 | 待回读 | 打开 Main 请求已发 | 查看配置页 | 导航 | — |
| 17 | 11:08:14.615 | `getAXState` | EyPc Main | 已点本地条目 | 显示快捷方式与外观 | Main 已打开 | 外观页入口可用 | 切换外观页 | 观察 | — |
| 18 | 11:08:27.847 | `click` | EyPc 外观页签，临时索引 30 | Main 在快捷方式页 | 已点击页签 | 待回读 | 显示预览请求已发 | 查询 Main | 导航 | — |
| 19 | 11:08:28.464 | `getAXState` | EyPc Main | 已点击外观页签 | 外观页已选中 | 预览可以发送回执 | Main 可进入同包核对 | 检查统一实时脚本 | 观察 | — |
| 20 | 11:08:59.431 | supporting-event | uTools 官方 URI，EyPc「Codex额度」 | Main #115 可见后自动隐藏，Float 换至第 5 代并折叠 | 系统派发成功 | 待回读 | 重新定位 Main 的单次分离菜单 | 查看窗口 | 导航 | — |
| 21 | 11:09:14.656 | `getAXState` | `org.yuanli.utools` | 已请求重开 Main | 实际窗口为 Float | Float 第 5 代折叠 | 主窗分离入口仍未取得 | 复核同包回执 | 观察 | — |

## Closeout

用户重申统一脚本核验，结束窗口操作。同一 uTools 宿主代次保留。脚本确认 #106 的 Float 可见行和 #115 的 Main 可见角标均与各自包一致，双窗同包可见待核。只保留脱敏摘要和包号。

`project_route` 采用现行 [F1 脚本验收](../../../rules/project-runtime.md#companion-task-count-acceptance)。`project_error` 无新增。`global_extraction` 无新增。
