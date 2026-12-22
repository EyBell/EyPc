---
id: eypc-req-shared-raw-207
qualified_source: SPEC-260903-SAME-TURN-WAITING-INPUT::RAW-207
status: active
domain: companion-shared
authority: user-stated
source_annotations: "implementation-landed / focused-automated-verified / artifact-ready / host-verified-codex-questions / same-turn-running-interaction-waiting"
scoped_relations:
  - kind: superseded-by
    target: eypc-req-codex-side-phase-raw-001
    scope: "仅 Codex 精确子成员的根卡相位：主任务待输入保留，其他继续按全部成员聚合并保留主任务运行与 Goal；成员当前 interaction 与其他 Provider 合同不变"
  - kind: refines
    target: eypc-req-shared-raw-189
    scope: "精确当前 interaction 的公开待输入/待确认从仅 terminal 扩展到同一 Turn 仍 running"
  - kind: refines
    target: eypc-req-shared-raw-206
    scope: "Cursor hasBlockingPendingActions 的 user-input 观察必须进入 Kernel interaction 车道"
  - kind: refines
    target: eypc-req-shared-raw-165
    scope: "成员聚合 live 优先级与 attention 合同对齐为 waiting-approval > waiting-input > running"
---

# RAW-207 · companion-shared

> 正文由来源任务保存，此处只登记身份、状态与关系：[原始记录](../260903/same-turn-waiting-input/raw-requirement.md#L1)。

同一轮的阻塞式输入、审批和 Plan 请求优先显示待输入或待确认。Cursor 阻塞待决必须把 interaction kind 送进 Kernel。

2026-12-15 用户确认 [Codex 异步提问的适用范围](../261114/codex-state-sync/delivery.md#codex-async-compaction-261215)。仅有精确异步提问，且提问后同轮有明确执行进展或组内另有成员正在执行时，根卡留在进行中并标记待回复。运行和待输入角标各按根计一次。其他场景沿用原优先级。

2026-12-15 用户单项确认 [独立主对话的提问补读](../261114/codex-state-sync/delivery.md#codex-independent-question-261215)。原来只给已识别为用户来源的对话补读提问。由代理创建的对话，核实未归档、无父级、属于当前任务清单且可以打开后，也按同一对话、同一轮、同一问题识别异步请求。保留进行中、待回复和待输入快捷跳转规则。机器子任务、内部评审、来源身份和未读规则保持不变。
