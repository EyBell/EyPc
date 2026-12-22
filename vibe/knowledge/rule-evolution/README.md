# EyPc 对话规则演进档案

从[事项索引](index.md)选一项，先看当时用户要求，再看助手如何回应、后继实际采用了哪部分。页面上的 Codex 链接定位聊天，旁列的原卷行号按解压后的 JSONL 从 1 起算。同一聊天有多卷时，按卷的开卷时间区分。

取证窗口为北京时间 2026-09-22 00:00 至 2026-11-22 18:41:45。9 月 15 日的决定作为解释窗内局部替代的前文。11 月 24 日是本档登记日。

238 个归档主聊均已恢复并通过 Codex 原生读取。Root 在 Codex 打开恢复样本并读取关键用户项，在 Orca 打开索引和 Runner 主题页，再由工作区检索命中同一用户项。两端单击 URI 精确落到该项仍待验证。见[回读结果](2026/11/261124-归档恢复与双宿主回读.md)和[逐 ID 对应表](2026/11/261124-归档逐项清单.md)。

全局加载途径为 [EyPc AGENTS](../../../AGENTS.md) → [VibeAi 条件入口](/Users/gdkmjd/work/czz/CzzProj/CodeNote/AiRef/VibePractice/Vibe_Rules/VibeAi.md#6-cold-owners-and-codex-evolution) → [对话规则演进索引主本](/Users/gdkmjd/work/czz/CzzProj/CodeNote/AiRef/VibePractice/Vibe_Rules/process/rules.md#dialogue-rule-change-index)。本目录登记项目事项，产品现行条款仍由[需求登记](../../specs/requirements/README.md)维护。

11-24 B1 接续可从[同轮采用与覆盖](2026/11/261124-归档恢复与双宿主回读.md#L35)进入；按 `b1-eypc-dispatch` 查询用户原轮，按 `b1-eypc-followup` 查询执行轮。

## 目录导航

在 EyPc 仓库根目录执行。主题、参与人和事项状态查 `documents`，关键轮发生时间查 `updates`。同一页可以有多个参与角色；`人:Astra` 表示有该独审参与，不代表用户采纳了审查意见。概览表中的「状态」表示文档生命周期，事项进展看 `状态:` 标签。日期区间左闭右开，周审按 `recorded_at` 消费新登记。

```bash
cd /Users/gdkmjd/work/czzWork/EyBell/EyPc
query=(python3 -B /Users/gdkmjd/work/czz/CzzProj/CodeNote/AiRef/VibePractice/Vibe_Rules/scripts/query_structured_assets.py
  --asset task-documents --root "$PWD" --task-root vibe/knowledge/rule-evolution)
"${query[@]}" --collection documents --text Runner --limit 5
"${query[@]}" --collection updates --time-field occurred_at --since 2026-11-16T00:00:00+08:00 --until 2026-11-17T00:00:00+08:00 --limit 10
"${query[@]}" --collection documents --tag 状态:待裁断 --limit 5
"${query[@]}" --collection documents --tag 人:Astra --limit 5
"${query[@]}" --collection updates --id restore-01a1e21f-555c-72a3-926c-47c894add9cf --limit 1
```

写入同一事项时，把净义、原聊及确切消息位置写在主题页，在 [documents.json](documents.json#L1) 登记文档和新事件。先渲染导航，再重建该目录的 Git 私有 SQLite，最后查摘要。`missing_index`、`stale_index` 或 `index_mismatch` 须先处理，不能作零命中。

```bash
"${query[@]}" --render-navigation
"${query[@]}" --build-index
"${query[@]}" --summary
```

<!-- task-document-catalog:start -->

| ID | 标题 | 职责 | 类别 | 状态 | 说明 | 标签 |
| --- | --- | --- | --- | --- | --- | --- |
| restore-review | [归档恢复与双宿主回读](2026/11/261124-%E5%BD%92%E6%A1%A3%E6%81%A2%E5%A4%8D%E4%B8%8E%E5%8F%8C%E5%AE%BF%E4%B8%BB%E5%9B%9E%E8%AF%BB.md) | 验证 | 归档恢复 | 现行 | 核 238 个主聊和 120 个子卷的范围，区分 Codex 打开与读取、Orca 打开文件与检索命中。 | 人:Root、状态:原生回读已核、状态:URI落点待验 |
| restore-list | [原项目行、恢复结果及父子对应](2026/11/261124-%E5%BD%92%E6%A1%A3%E9%80%90%E9%A1%B9%E6%B8%85%E5%8D%95.md) | 证据 | 归档恢复 | 现行 | 主聊按原清单行定位，子卷按直接父 ID 追溯。 | 人:Root、状态:原生回读已核 |
| cursor | [Cursor 命令与待批准](2026/10/261027-Cursor%E5%91%BD%E4%BB%A4%E4%B8%8E%E5%BE%85%E6%89%B9%E5%87%86.md) | 证据 | 宿主状态 | 现行 | 按执行前预告、实际阻塞及本轮停止分别判断状态。 | 人:用户、人:Grok、状态:待宿主实测 |
| guide | [阅读与查询](README.md) | 导航 | 入口 | 现行 | 加载途径、同轮维护和目录操作。 | 导航 |
| index | [事项与原轮定位](index.md) | 导航 | 入口 | 现行 | 按日期进入事项，核对双宿主回查样本。 | 试点、人:Root、状态:待宿主实测 |
| read | [四来源清读](2026/09/260915-%E5%9B%9B%E6%9D%A5%E6%BA%90%E6%B8%85%E8%AF%BB.md) | 证据 | 读态 | 现行 | RAW-221 到 RAW-004 的局部替代及各来源的现场限度。 | 人:用户、人:助手、人:开发主控、状态:局部取代、状态:待宿主实测 |
| drag | [拖停与配置入口](2026/09/260930-%E6%8B%96%E5%81%9C%E4%B8%8E%E9%85%8D%E7%BD%AE%E5%85%A5%E5%8F%A3.md) | 证据 | 浮窗 | 现行 | 撤回拖动松手吸附，保留配置页主动停靠。 | 人:用户、人:Grok、状态:局部取代、状态:待宿主实测 |
| archive | [归档长卷](2026/10/261012-%E5%BD%92%E6%A1%A3%E9%95%BF%E5%8D%B7.md) | 证据 | 长卷 | 现行 | 压缩恢复、测试断言、真实样本、触发与时间窗、页面拆除、构建和并行写入。 | 人:用户、人:助手、人:开发主控、状态:部分实证、归档 |
| preferences | [偏好查询范围](2026/10/261030-%E5%81%8F%E5%A5%BD%E6%9F%A5%E8%AF%A2%E8%8C%83%E5%9B%B4.md) | 证据 | 项目范围 | 现行 | 项目外缺路径与多个检出的旧记录兼容。 | 人:用户、人:助手、状态:待裁断 |
| delivery | [普通传包与尺寸纠偏](2026/11/261112-%E6%99%AE%E9%80%9A%E4%BA%A4%E4%BB%98%E4%B8%8E%E5%B0%BA%E5%AF%B8%E7%BA%A0%E5%81%8F.md) | 证据 | 浮窗 | 现行 | 传包摘要的验收范围，以及后来自动上限误伤手动高度的反馈。 | 人:用户、人:助手、状态:普通交付、状态:待宿主实测 |
| s9 | [S9 在途补丁](2026/11/261113-S9%E5%9C%A8%E9%80%94%E8%A1%A5%E4%B8%81.md) | 证据 | 协作 | 现行 | 对齐写入、停止及主控收到结果的三个时间。 | 人:用户、人:Grok、人:开发主控、状态:已提交 |
| c06 | [C06 与前置构建](2026/11/261114-C06%E4%B8%8E%E5%89%8D%E7%BD%AE%E6%9E%84%E5%BB%BA.md) | 证据 | 构建 | 现行 | 当前身份绑定、迟报纠正与后来明确选定的开发收尾。 | 人:用户、人:助手、人:Grok、状态:已采用 |
| side | [只答疑 Side](2026/11/261116-%E5%8F%AA%E7%AD%94%E7%96%91Side.md) | 证据 | 构建 | 现行 | 自然 Stop 失败进入问答会话，接收者仍待决定。 | 人:用户、人:助手、状态:待裁断 |
| active | [活跃长卷](2026/11/261119-%E6%B4%BB%E8%B7%83%E9%95%BF%E5%8D%B7.md) | 证据 | 长卷 | 现行 | 原聊接续、首显、Astra 统一审查与项目到全局规则的处置。 | 人:用户、人:开发主控、人:Astra、状态:部分实证、活跃 |
| runner | [Runner 页脚](2026/11/261120-Runner%E9%A1%B5%E8%84%9A.md) | 证据 | 快捷键 | 现行 | 独审送达与父卷受领范围，页脚固定提示尚在。 | 人:用户、人:开发主控、人:Astra、状态:采纳待证 |

<!-- task-document-catalog:end -->
