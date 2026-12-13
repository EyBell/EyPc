# Codex 状态改造分批计划与执行进度

<a id="codex-attached-running-261213"></a>

## 2026-12-13 子对话运行漏计与本地换包

1. **现场。** 北京时间 11:32:41，用户指定的 HE 对话原生记录含一条主对话、两条人工子对话和一个机器子任务。主轮于 11:28:41 完成，机器子轮于 10:52:26 失败。两条人工子轮分别在 11:30:03、11:31:47 开始，当时都在运行。EyPc 旧版第 300 包收齐四个成员，但两条子对话仍为上一轮完成，整组显示停止。11:33:09 其中一条再开新轮时再次漏计。两条子对话最新轮次分别于 11:35:46 和 11:40:40 完成，旧版第 316 包已收齐终态。机器子任务的失败有原生依据。
2. **原因。** 在用 Desktop 与独立读取服务的判断不同。两次定向回执对应 11:30:03 和 11:33:09，均已发出并读到新轮次，来源为断线补读，返回无结束时间的 `turn-interrupted`，结果为 `held`。原有落盘活动核验只覆盖机器子任务。人工子对话在主轮结束后仍活动时，已完成的前一轮留在任务包里。
3. **修复。** 对原生登记和本次读取都确认的人工子对话，核对直接父级、根组、会话文件、轮次标识和时间。用同一轮新增的开始或活动记录，或冷启动时同轮近期活动及写入进程，校正缺少中断时间的历史读数。重读只消费当前轮次的有效记录。保留明确中断、真实失败、待输入、来源隔离和过期撤回规则。不改变旧失败在全部成员结束后参与归组的规则。[L-原生关系](../../../../preload/index.js#L10569) · [L-子轮活动](../../../../preload/index.js#L11414) · [L-换轮回读](../../../../preload/index.js#L11819)
4. **候选。** 北京时间 11:35:47.351，`closeout` 构建 V7 `host-1dd4ffcb7ece60788cc3` / `renderer-3a80ef03a29448ca9bc3`，builtAt `2026-12-13T03:35:47.351Z`。108 组预加载镜像一致。保留在用的 1.2.7 清单，其余文件取自本次构建。共核对 320 个文件，其中 18 个原生模块与旧包一致。未另跑自动化行为测试。
5. **本地替换。** 用户随后授权手动替换，并在正常退出无效后单独允许一次 SIGTERM。仅向已核对的 uTools 主进程发送一次。旧包释放后检查通过，11:41:35 完成备份及原子替换并重开 uTools。旧包和新包分别通过 SHA-256 复核，原生模块目录保留原样。Codex 持续运行。[L-本地安装规则](../../../rules/project-runtime.md#loaded-core-version-check)
6. **加载差异。** 11:44 唤起同名插件后，浮窗的文件来源是另一份 1.2.6，包内构建时间为 2026-11-06 16:33:14.441，浮窗曾提示需要重载。11:47:33 复查时本地 1.2.7 文件内容仍与本次候选一致，无打开该文件的进程，统一脚本返回 `host-disconnected`。下载目录中现有 1.2.7 离线包的修改时间为 2026-12-10 10:37。新包握手、运行中的子对话、两窗可见、完整首包和分组时延仍待核。
7. **用户重装与实载。** 用户随后选择用本次 `dist` 重新打包安装。11:49:49 生成新的本地安装文件。11:50:00.283，新宿主握手成功，`--check-version` 为 `match`。实载 1.2.7 的 Host、Renderer 和生成时间均与第 4 项和最近成功构建相同。11:51:45 逐个比对，320 个文件均在，319 个内容相同，含全部 18 个原生模块。仅 `plugin.json` 的版本、描述、作者、平台和主页不同。12 月 10 日原包的备份仍通过 SHA-256 校验。旧路径已被安装器换掉，重装生效的依据是新宿主和新文件共同匹配。
8. **成员与分组。** 第 17 包处在启动核验期，先有主对话与两条人工子对话。11:50:24 第 21 包已收齐四个成员。11:50:33 第 28 包逐项对照 Desktop，主轮和两条人工子轮完成、机器子轮失败，四个开始和结束时间到秒一致。第 35 包仍为四个成员。机器子任务的原生关系仍为 `open`，本轮保留真实失败。无成员在运行时整组为 `stopped`，成员核验标志为 `verifying`。旧版两条人工子轮均在重装之前结束，以上只核实终态。[L-成员优先级](../../../../preload/companion/task-kernel.cjs#L2183) · [L-纳入归组的成员](../../../../preload/companion/task-kernel.cjs#L2248)
9. **增量与可见性。** 11:50:33 原生最近 50 个根的活动数和未读数分别为 2 和 5，EyPc 第 28 包为进行中 2、待输入 0、未读 5。第 30、31 包先后有 1、2 条进入待输入。11:52:33.526 第 35 包已有一条回到进行中，主窗第 1 代在 32 毫秒后收包，浮窗第 3 代在 140 毫秒后应用，回执为折叠。同一任务本轮于 11:53:46.751 完成，11:53:47.186 的第 37 包已经显示完成未读，距包内结束时间 435 毫秒。原生侧的开始秒、完成秒、未读标记相符。当时原生最近 50 条和插件的未读数都为 6。主窗在第 37 包发出后 24 毫秒收包，折叠浮窗在 155 毫秒后应用。没有第 36 包的对照，不判定首次变化时间。未核主窗可见角标和浮窗展开行。这是已有对话的单次完成样本，不能推算新对话首轮时延。
10. **未覆盖项。** 11:52:21.097 全量回读，活动 1571/1571、归档 83/83，关系 1397/1399、轮次 2792/2795。缺的两条关系同属一个根，另三条轮次分属三个根，均与 HE 不同。Codex 降级，Orca 不可用，尚无首个完整包。EyPc 自身的状态桥已连通，Codex 同实例订阅仍缺，已看到的定向回读为断线补读。新建对话首次发包、主轮空闲时人工子轮开闭、两窗同时可见和分组时延待实测。
11. **提推前复核。** 12:06:17.581，另一条已有对话开始新轮。12:06:17.871 的第 77 包已标记该根运行，两个原生失败的机器子任务同时保留失败。该样本距开轮 290 毫秒，未取得前一包，不能推断新建对话或人工子对话的首次显示时间。未复现这两个失败成员遮蔽仍在运行的主轮。
12. **交付范围。** 本次只交付 EyPc 的任务状态同步。包含首轮归属核对、断线时的轮次与读态补证、完成唤醒、人工子对话活动核验及对应随包文件。已在本机安装，尚未对外发布。项目发布时按同一构建配套交付宿主与界面，保留第 10 项的未验条件。
13. **出站复核。** 主题 `SPEC-261114-CODEX-STATE-SYNC`。从 `origin/main` 的 `458866e` 隔离构建，保留远端历史记录。本机构建 `2026-12-13T03:35:47.351Z` 与出站构建 `2026-12-13T04:09:36.644Z` 通过 `--check-version` 核对，结果为 `same-content`。第 4 项所列宿主、界面与核心代际一致。没有再次安装或对外发布。[L-构建记录](../../PROJECT_STATUS.md#codex-attached-running-261213)

<a id="codex-new-thread-lag-261213"></a>

## 2026-12-13 新对话首轮延迟

1. 北京时间，Codex Desktop 26.1209.22210，EyPc V7 实载 2026-12-10 10:31:30.585 构建。10:20:00.717 与 10:20:44.887 开始的新对话在 10:20:58 宿主换代后同入第 5 包，分别等了 59.060 秒和 14.890 秒。旧进程在这段时间的 49 次前台定向补读均缺实发回执。10:44:30.683 的新对话在同一宿主内等了 46.020 秒，10:45:16.193 全量读完，10:45:16.703 首次发出正确状态。另两条已有对话开轮至发包分别为 88 和 279 毫秒。上述计时截至发包，浮窗后台或折叠时未核可见时间。
2. 用户本轮批准修复增量更新，查新版实时连接，构建并核对实载，暂不安装。沿 [RAW-001](raw-requirement.md) 保留 V7 单一裁决、来源和归档隔离、项目归属、父子关系、轮次顺序、未读、交互与命令权限。允许改变新对话发现、定向读取的阻塞条件及匿名原因记录。原自动化预期保持不变。
3. **定位。** [原生项目登记](../../../../preload/codex/native-registry.cjs#L158)把所有对话的归属、项目顺序和选中项都计入摘要。新对话本身就可能改变摘要。旧版发现与缓存不同就结束定向读取，转去等间隔至少 120 秒的全量刷新。现场约 121 秒一轮，延迟与这条路径吻合。旧回执缺少退出原因，无法把 49 次未实发逐一归因，也没有证据把故障直接归因于这次桌面端升级。
4. **增量读取。** [定向补读](../../../../preload/index.js#L12691)在全量刷新排队时继续读取。登记变化时核对目标在读取前后的根对话、项目和既有绑定。归属不明或发生冲突的分支暂缓，不影响有独立证据的其他分支。登记暂不可读或读取中归属变动时，符合条件的目标最多重试一次。未核清的工作树不沿用旧绑定。[归属核对](../../../../preload/codex/inventory-thread-topology.cjs#L24) · [补读回执](../../../rules/project-runtime.md#companion-incremental-sync-acceptance)
5. **实时通道。** 当前 Desktop 的内置服务没有查到可供 EyPc 订阅同一实例的监听入口。旧 IPC 返回 `ECONNREFUSED`，独立服务不能证明收到桌面端事件。同实例实时订阅仍未恢复。断线时首次发现新会话文件的变更即可唤醒定向读取。连接建立超过 2 秒按原退避策略重连。已配置的完成通知遇到临时失败最多再试两次，接收端按会话和轮次去重。未改用户配置。[文件发现](../../../../preload/index.js#L9235) · [连接](../../../../preload/codex/desktop-ipc-connection.cjs#L72) · [完成通知](../../../../preload/codex/completion-notify.cjs#L79)
6. **构建。** 2026-12-13 11:08:36.061，北京时间。当前工作区含原有改动，`closeout` 完成 V7 `host-477940ce1ce652500d46` / `renderer-1a46d72b7e7b81b9488e` 构建，时间 `2026-12-13T03:08:36.061Z`。源码、公共目录与构建目录的 108 组预加载文件逐字一致，构建回执、源码与制品身份一致。未另跑自动化行为测试。[项目状态](../../PROJECT_STATUS.md#codex-new-thread-lag-261213)
7. **实载。** 2026-12-13 11:10:22，uTools 仍在使用 2026-12-10 的 V7 `host-14ab36a4dc5b4e0e2902` / `renderer-b8610381b51801ed1ede`。原生最近 50 条与 EyPc 第 221 包均有进行中 6、待输入 0、未读 0。主窗已收包，浮窗折叠时已应用，未取得完整首包。旧版另有一次待输入解除后 39 毫秒恢复进行中，一次完成后 54 毫秒发包。只记录旧版样本，无法证明新包时延。
8. **后续核验。** 用户起初选择暂不安装，后续授权换包并自行重装。合并了本项修复的 11:35:47 构建已实载，见[重装与成员回执](#codex-attached-running-261213)。继续核新对话、同对话新轮、待输入开闭、完成、项目变更与错绑保护、首个完整包和两窗同包可见时间。连接正常与断线补读分别计时，样本不足时不判定 P95 达标。

<a id="codex-residual-async-question-261209"></a>

## 12 月 9 日残留异步问题收口

1. 用户 12 月 9 日确认按 EyPc 状态识别修复。截图对应轮次的普通最终回复位于早先异步问题之后，同轮有明确完成。
2. 实时和落盘按成员、Turn、问题实例关闭早先问题。最后仍待答、新提问及独立审批仍有效。
3. 用现场记录回放随包代码，任务进入已完成分组，待输入计数由 1 降为 0。分段读取和旧记录重放后仍为 0。局部快照缺少顺序证据时保留待答状态。
4. 2026-12-09 09:31:23.161，北京时间。重载后实载身份与当日 08:58:18.538 的主检出组合构建相符。第 13 包按 Codex 原生轮次的开始秒与完成秒配对，目标归入已完成，主对话和子对话的开放请求均为 0。第 17 包中目标仍为已完成，两个包的待输入计数均为 0。Main 隐藏，Float 折叠且已应用同包。全来源覆盖和窗口可见回执待核。
5. 本批从远端主分支 `10ecffd` 单独集成。2026-12-09 09:52:12.465（北京时间），V7 `host-7ee6d3cd8812e7cae3b2` / `renderer-cd9d492fe73977dcf1b2` 通过构建。以现场记录回放此制品，同轮旧问题已解除。

<a id="same-instance-recurrence-implementation-261203"></a>

## 12 月 3 日防复发批与同实例订阅

1. 用户批准开工。当前主检出基于 `980d105`，已有并行改动。Codex Desktop 通道专项只读核实，主聊负责 Desktop 帧准入及 Host 接入，CLI 执行单元独立维护同包窗口验收。开工时 uTools 实载 V7 `host-4e36750ecd7b4116e4e9`，与统一脚本返回的当时制品身份不匹配。[L-确认范围与验收](architecture-review-261201.md#same-instance-acceptance-261203)
2. 接入回放已验证结构准入和语义覆盖分开。混合快照和补丁保留未知请求、标志的索引，已知问答和审批照常准入。精确索引删除以及同成员、同轮、同请求的终结可解除对应实例。部分快照省略已确认问答时，V7 保留待答，直到覆盖恢复或收到足够的解除证据。格式错误仍按原恢复路径处理，匿名同步记录保留允许的分类和拒收原因。[L-协议入口](../../../../preload/codex/desktop-protocol.cjs) · [L-贯通回归](../../../../tests/platform/codexAppServerBridge.test.ts)
3. Host 定向回归 8 项、异步问答及诊断和未读守卫 173 项，生命周期 841 个检查点、原生未读 67 个检查点和入口预算已核通过。统一脚本在旧实载版读到第 2759 包，进行中 3、待输入 0，首包仍未完整。Main 隐藏，Float 折叠，目标采样为断线补读。[L-现场验收口径](../../../rules/project-runtime.md#companion-incremental-sync-acceptance)
4. **同实例通道核查。** 实际宿主为 ChatGPT Desktop `26.1120.50957`，build `30866`。目标聊天写锁由内置 App Server `0.171.0-alpha.13.2` 持有。其与桌面助手通过匿名 Unix socket 通信，未发现可供 EyPc 接入的命名监听。旧 Desktop IPC 连接被拒。独立管理端点 `0.169.0` 握手成功，`thread/loaded/list` 返回 0。北京时间 12:22:45 至 12:22:57 被动监听该端点，目标开卡和解除均未观察到，尚未建立同实例订阅和样本。启动改接共享实例涉及重启，既有同 build 报告曾复现改接后仍分成两个实例。[L-既有同实例探针](#shared-app-server-desktop-owner-261128) · [L-同版订阅源码](https://github.com/openai/codex/blob/rust-v0.171.0-alpha.13.2/codex-rs/app-server/src/thread_state.rs#L68) · [L-上游同版复现](https://github.com/openai/codex/issues/41014)
5. **诊断回执。** 统一脚本的 `--watch` 可读 `inventory.streamAdmission`，含匿名根、成员、修订、已观察阶段和固定原因。回执桥保留 Float 最近一次折叠或后台应用和后续应用，`receiptSequence` 在独立事件与快照内嵌回执间保持同值。实际回执流回放确认未知内容不会进入诊断，较早的可见行、后续折叠与展开仍能按原顺序配对。当前实载仍为上一批占用中的安装包。[L-诊断出口](../../../../preload/companion/task-state-bridge.cjs) · [L-顺序和去敏回归](../../../../tests/platform/companionTaskKernel.test.ts)
6. **窗口验收。** Main 的明确错数现在保留预期、实测和错态。Float 的折叠、后台、重新展开以同窗回执顺序和目标行验证，首次可见时间另记。旧内嵌回执以可比较的观察时钟判断先后。等时且缺序号的样本保留待核。CLI 39 项通过。V7 内核、诊断及隐私测试另有 261 项通过。[L-验收实现](../../../../scripts/read-eypc-task-state.mjs) · [L-双窗回放](../../../../tests/scripts/readEypcTaskState.test.ts)
7. **候选与实载。** 北京时间 12:39:35.716 构建通过，候选 V7 `host-c26a6103ceef0a4424fa` / `renderer-71af5cf32dda39e46124`。输入摘要与成功回执匹配，源码、`public` 和 `dist` 的 108 组入口及模块逐字一致，产品构建真值已同步。12:40 回读仍实载 `host-4e36750ecd7b4116e4e9`。旧版 #2788 未完整，Main 第 1 代隐藏，Float 第 3 代折叠。原生逐根对账、待输入真实开闭、同包可见、完整首包及两组 P95 均待本批现场取证。[L-项目状态](../../PROJECT_STATUS.md#same-instance-recurrence-status-261203) · [L-现场验收口径](../../../rules/project-runtime.md#companion-incremental-sync-acceptance)
8. **核心巡检。** 本批变更对应的核心选测 36/36 通过，覆盖 V7 共用链路、多来源故障隔离、Host 开闭、双窗验收、镜像及运行身份。候选按主检出当前运行输入构建，涵盖开始时已有的并行改动。发布及整批现场验收保持待办。[L-核心映射](../../../knowledge/core-verification-map.json)

<a id="shared-subscription-protocol-261203"></a>

### 12 月 3 日共享订阅协议实证

1. 用 Desktop 同版本的 `0.171.0-alpha.13.2`、临时 Codex home、回环鉴权 WebSocket 和本地模拟模型验证。两个独立客户端连接同一个 App Server。观察端对已加载活跃成员调用 `thread/resume`，仅传成员 ID 和 `excludeTurns`，原客户端仍持有同一 Turn。Plan 的阻塞请求和 Default 的非阻塞请求均收到匹配的 `item/tool/requestUserInput` 与 `serverRequest/resolved`。只做 `thread/read` 的第三端看见待输入标志，主动附加后才收到当时尚未回答的同号请求。[L-App Server 事件与线程状态](https://learn.chatgpt.com/docs/app-server#events)
2. 另用 `request_user_input_async` 独立造样。观察端收到同成员、同 Turn、同调用的 `item/started` 和 `item/completed`，其中 `agentMessage` 携带 `delivery=async` 和 `questions`。使用结构化答复后，观察端在原 Turn 收到对应 `userMessage` 条目。此路径无 `item/tool/requestUserInput` 或 `serverRequest/resolved`。最终回复中的结构化 Question 卡仍沿既有证据判断，见下节现场样本。[L-同版异步工具源码](https://github.com/openai/codex/blob/rust-v0.171.0-alpha.13.2/codex-rs/core/src/tools/handlers/request_user_input_async.rs) · [#-截图卡实样](#final-question-option-descriptions-261203)
3. Astra 独立用 `0.171.0-alpha.13.2` 和 `0.169.0` 核 Unix socket。每版均以一端直连、另一端经官方 `app-server proxy --sock` 转发，收到同一 Plan 请求的实时开闭及迟加入重放，仍由原客户端答复。`thread/resume` 按成员附加。`thread/loaded/list` 与随后请求之间有卸载竞态，生产自动附加须有稳定归属及不会重开成员的条件。[L-官方代理入口](https://github.com/openai/codex/blob/rust-v0.171.0-alpha.13.2/codex-rs/cli/src/app_server_proxy.rs) · [L-同版待答重放](https://github.com/openai/codex/blob/rust-v0.171.0-alpha.13.2/codex-rs/app-server/src/request_processors/thread_lifecycle.rs#L1330)
4. 当前桌面使用私有 stdio。旧 Desktop IPC 拒连，管理 socket 握手后加载成员数仍为 0，且其监听进程未持目标聊天的写锁。公开协议没有原子附加已加载成员的入口。同构建的自动共享选路被桌面启动覆盖挡住，显式 WebSocket 仍需用隔离桌面配置证明 `codex_app` 能用。正常组仍缺现场样本。[L-本机构建复现](https://github.com/openai/codex/issues/41014) · [L-桌面工具连通缺口](https://github.com/openai/codex/issues/47425)
5. 统一脚本的现场清单可固定 `hostIdentity`。回放用每个同代任务包的实载握手对照核心及 Host、Renderer 标识。一旦混入旧版返回 `host-build-mismatch`，缺握手返回 `host-build-unverified`。旧清单保持兼容。定向回归覆盖双窗回执相符但构建不符的反例，CLI 40 项通过，当前现场旧包也触发预期拒收。[L-脚本使用](../../../rules/project-runtime.md#companion-incremental-sync-acceptance) · [L-验收回归](../../../../tests/scripts/readEypcTaskState.test.ts)
6. 北京时间 13:57:32.773，V7 `host-c26a6103ceef0a4424fa` / `renderer-71af5cf32dda39e46124` 重建通过，资产标识与上一候选相同。成功回执、输入摘要和 108 组源码、`public`、`dist` 文件一致。uTools 仍实载 `host-4e36750ecd7b4116e4e9`。旧版第 2918 包未完整，Main 隐藏，Float 在发布后 119 毫秒应用该包，缺同包可见行。新版实载、原生名单、开闭、双窗同包可见及两组 P95 继续待验。[L-项目状态](../../PROJECT_STATUS.md#same-instance-recurrence-status-261203)

<a id="shared-desktop-tool-acceptance-261203"></a>

### 12 月 3 日新版实载与桌面工具核查

1. 北京时间 14:10:28.748，uTools 握手实载 13:57:32.773 构建的 V7 `host-c26a6103ceef0a4424fa`。统一脚本核对实载、制品和成功回执为 `match`，随后启动同代监听。首个读取的第 25 包仍在核验中，Main 为隐藏，Float 已应用。[L-统一脚本](../../../rules/project-runtime.md#companion-incremental-sync-acceptance)
2. 监听覆盖第 25 至 33 包。两次原生列表取样的进行中根相同，逐条回读最新 Turn 后，以原生开始秒唯一对应 5 个根。第 33 和 47 包的进行中分组及角标名单均为 5/5，包内待输入为 0。第 47 包 Main 收包 25 毫秒后保持隐藏，Float 收包 121 毫秒、应用 122 毫秒后仍折叠。关系和轮次覆盖未齐，统一脚本将完整名单及两窗可见判为待核。同代监听内尚无正常订阅回执或完整首包。[L-名单和展示验收](../../../rules/project-runtime.md#companion-task-count-acceptance)
3. 隔离启动第二个同版 Desktop，经 `CODEX_APP_SERVER_WS_URL` 与观察端连接同一个临时 App Server。外置启动未注册 `codex_app`，在隔离线程执行只读 `list_threads` 返回 `unknown MCP server`。外置连接已核，桌面工具复验失败。当前在用的私有 App Server 无热接入端点。[L-外置 WebSocket 的上游复现](https://github.com/openai/codex/issues/47425)
4. 隔离改走桌面启动入口。临时启动器保留桌面传给原签名 CLI 的配置与环境，双向转发桌面的 stdio 到该 CLI 的用户私有 Unix socket。观察端连入同一端点。用官方安装包的随附市场在隔离 Codex home 的受管路径注册插件后，原生授权仍有效，`codex_app.list_threads` 实际返回内容。当前现场回执以在用实例为准。[L-App Server Unix 传输](https://learn.chatgpt.com/docs/app-server#protocol) · [#-在用实例对账](#running-desktop-parity-261203)

<a id="running-desktop-parity-261203"></a>

### 12 月 3 日在用 Codex 与 EyPc 现场对账

1. 用户纠正了取证对象。本轮只读在用 Codex Desktop 及同时间的 EyPc 实载任务包。已结束此前启动的临时验证进程。在用 Desktop 与其 App Server 继续运行。
2. 北京时间 14:27:06.881 至 14:28:12.548，两次桌面原生名单均包含同一组 4 个进行中根。逐条回读最新 Turn 后，第 78 包的进行中分组和角标名单各匹配 4/4。样本的 4 个活跃根均无 `waitingOnUserInput` 标志，包内待输入为 0。同代监听第 74 至 78 包期间无匹配开闭样本。关系和轮次仍有覆盖缺口，完整名单与首个完整包待核。[L-统一脚本](../../../rules/project-runtime.md#companion-incremental-sync-acceptance)
3. 第 78 包于 14:28:10.183 发布。Main 第 1 代 26 毫秒收包且隐藏。Float 第 3 代 99 毫秒收包、101 毫秒应用且折叠。双窗同包可见待核。当前窗口内没有可信同实例订阅和独立开闭事件可用于时延分组。[L-同包展示验收](../../../rules/project-runtime.md#companion-task-count-acceptance)
4. 北京时间 15:12:34.676，uTools 重载后建立新一代握手，仍实载 13:57 的 `host-c26a6103ceef0a4424fa`。该已安装旧包是主检出组合包。出站候选 `host-86290bb2605a6ad05c27` 生成于 14:42:56.991，统一脚本确认两者不匹配。当前渲染进程打开的是已安装 ASAR，清单为 `1.2.7`，出站候选目录的清单为 `1.2.6`。
5. 以出站候选副本准备了 ASAR，副本仅将插件清单版本对齐为 `1.2.7`。包内运行身份、预加载入口和主页面与候选逐字节一致，18 个原生模块与已安装包哈希一致。uTools 完全退出后完成原址替换并备份。随后重装生成另一份 ASAR，其哈希与 13:57 旧包一致，首次换包的目标文件仍保留候选内容。[L-本地装载与实载检查](../../../rules/project-runtime.md#loaded-core-version-check)

<a id="reinstalled-source-lag-261203"></a>

#### 重装实载与轮次延迟

1. 用户重新构建并安装后，15:35:23.443 的握手实载 15:34:33.673 构建的 V7 `host-c26a6103ceef0a4424fa` / `renderer-71af5cf32dda39e46124`。主检出 15:35:01.723 产物的两项资产标识一致，脚本判定 `same-content`。五个 Codex 请求与诊断模块与出站候选制品字节一致，实载包还含主检出的入口和桥接并行改动。这次用户重装与 15:12 仍在加载的 13:57 旧包都是主检出组合包。
2. 同一聊天的原生上一轮于 15:36:07.158 完成，新轮于 15:36:07.172 开始。第 49、54 包的进行中总数都与当时原生近期名单同为 6，仍保留该聊天的上一轮。15:38:03.476 的第 55 包出现正确新轮，比原生开始记录晚 116.304 秒。最小原生边界回放能通过 rollout 运行裁决。现场证据确认延迟发生在 Host 发出正确包前，来源接收与后续准入各自耗时待补采。
3. 15:38:43.840，该轮的定向回读标记 `disconnected`，回执写入 `turn-interrupted`。桌面原生历史确认该轮继续运行至 15:39:27 并正常完成。该回执证实断线补读的轮次状态曾与原生不同，尚无 116.304 秒延迟全程的逐段证据。
4. 第 55 包 Main 23 毫秒收包后隐藏，Float 67 毫秒收包、90 毫秒应用且折叠。15:41:02.620 至 15:41:08.441，两次桌面原生近期名单保持 5 条，逐条核最新 Turn 后与第 63 包匹配 5/5。样本无待输入，包内待输入为 0。第 63 包仍未标完整，两窗可见、真实待输入开闭及两组 P95 待核。本轮未取得同实例可信订阅回执。[L-现场验收口径](../../../rules/project-runtime.md#companion-incremental-sync-acceptance)

<a id="final-question-option-descriptions-261203"></a>

## 12 月 3 日已完成轮次的 Question 卡漏判

1. 用户提供了另一聊天中的原生 Question 卡。北京时间 11:21:11.461，该轮在最终回复发出 `:::question_for_user` 卡，11:21:15.500 生成完成。随后 Codex 只读接口报告 `idle`，卡片仍可回答。第 2536 包按原生开轮和终态时间配对到同一个根，显示已完成，请求引用为空。[L-同包核对口径](../../../rules/project-runtime.md#companion-task-count-acceptance)
2. 本聊天的对照样本由 `request_user_input_async` 生成。11:23:29.445 开卡，405 毫秒后进入第 2523 包。11:24:27.189 收到同一请求的结构化答复，340 毫秒后在第 2525 包解除。官方协议的异步提问由 `AgentMessage` 携带 `delivery` 和 `questions`。`item/tool/requestUserInput`、审批和 MCP 表单各有独立请求及结算事件。[L-异步问题协议](https://github.com/openai/codex/blob/main/codex-rs/protocol/src/items.rs) · [L-App Server 请求合同](https://learn.chatgpt.com/docs/app-server)
3. 最终回复卡的两个选项各带缩进说明，选项之间有空行。旧解析器把第一项说明后的空行记成题干段落结束，随后拒绝第二项说明。已将题干段落检查限定在第一个选项之前，带说明的编号选项沿既有最终消息及同轮完成证据进入 V7。[L-落盘解析](../../../../preload/codex/rollout-evidence.cjs#L95)
4. 实样在 256 KiB、1 MiB、4 MiB 三种尾部范围均由旧版漏判转为新版命中。匿名回归从结构化消息及同轮完成事件进入 V7，核对待输入角标、原生轮次完成、空请求集保持待答、后继轮解除和迟到旧卡拒收。生命周期 841 个检查点和受影响核心选测 17 项均通过。[L-贯通回归](../../../../scripts/check-companion-lifecycles.mjs)
5. 北京时间 11:29:08.648 的 V7 候选 `host-1c0e8d8218b9504badf3` / `renderer-0987db009a345fd92267` 已通过 `closeout`，新版解析器在源码、`public` 和 `dist` 中一致。uTools 仍实载 `host-4e36750ecd7b4116e4e9`。新版现场待核原任务的待输入角标、两窗同包结果和该卡的解除。[L-项目状态](../../PROJECT_STATUS.md#final-question-option-descriptions-build-261203)

<a id="async-question-continuity-261202"></a>

## 12 月 2 日待输入连续性与 V7 换包续修

1. 用户确认开工。以 `main` 的 `1de6c80` 和本次检出输入为基线，已固定 15 个拟写入文件并保留其中的并行改动。按方案分别推进 CLI、V7 发布、Desktop、落盘解析及 Host 接入。[执行单元与验收](architecture-review-261201.md#execution-breakdown)
2. 开工时统一脚本确认 uTools 实载、当前制品和最近成功构建均为 12 月 2 日 15:17 的 V7。续修候选待构建，后续按相应阶段回执更新本节。[既有实载记录](#codex-async-question-recheck-live-261202)
3. CLI、V7 发布、Desktop 和落盘解析已绑定各自执行单元。Host 接入由主聊天统一写入。CLI 首次准备回执超限，核实原尝试没有启动后重新准备并绑定。[独占写集与合入顺序](architecture-review-261201.md#execution-breakdown)
4. Host 的读尾、缓存及覆盖计算已归入原生状态路径模块。首次未读成功时，同签名仍可重读。读失败、短读和文件变更保留重读机会。关闭证据落在 4 MiB 尾部之外时，常规读取报告覆盖不足，定向读取可恢复闭卡或冷态开卡。迁移后的生命周期 825 个检查点、原生未读 66 个检查点、缓存 7 项均通过。快照与补丁的合验、制品仍在推进。[L-原生状态读取](../../../../preload/codex/native-state-paths.cjs) · [L-读取回归](../../../../scripts/check-companion-lifecycles.mjs)
5. Host 接收回放已核对 Q1 打开、部分历史省略 Q1，以及同轮答复 Q1 并打开 Q2。第二步继续显示待输入，诊断保留覆盖不足。换卡时角标保持原值，包修订推进一次，已捕获旧包仍对应 Q1。CLI 37 项通过，开放窗缺第一个可疑修订时报告待核，独立应用回执只收窄发包时间上界。高跨度跳号直接定位首个缺版。[L-Host 贯通回放](../../../../tests/platform/codexAppServerBridge.test.ts) · [L-CLI 回放](../../../../tests/scripts/readEypcTaskState.test.ts)
6. 合验发现任务资料时间可能挡住同成员的较新覆盖证据。V7 现按请求覆盖自己的接纳序列和当前 Turn 裁定，覆盖变化可单独换包。Desktop 按成员、Turn 和匿名问题槽关联答复。同号复用和冲突成员的回归已通过。落盘解析已核正反中断、明确失败、普通生成完成、粗时钟重叠和溢出后的暖续读。当前生命周期 841 个检查点、原生未读 66 个检查点通过。[L-请求投影](../../../../preload/codex/desktop-request-projection.cjs) · [L-V7 发布与诊断](../../../../preload/companion/task-kernel.cjs) · [L-落盘回归](../../../../scripts/check-companion-lifecycles.mjs)
7. 北京时间 17:55:28.212 的第一份候选成包，首次核心选测为 33/36。随后修复原生阻塞请求解除后残留的 Side 等待。原生 `requests[]` 覆盖可结算该成员的粗粒度等待，整成员覆盖继续按派生历史核定。运行时等待标志的显式解除生成同实例终结。Float 迟到回执夹具按原实例和原 Turn 重放，守卫同步已验证的检查点数量。两个 Host 场景、Float 迟到回执、49 项守卫和三个投影场景定向通过，重新进入构建与选测。[L-Side 与 Host 回放](../../../../tests/platform/codexAppServerBridge.test.ts) · [L-Float 回执回归](../../../../tests/platform/codexFloatWindowBridge.test.ts)
8. 北京时间 18:01:57.940 的 V7 候选通过共享 `closeout`。成功缓存与制品身份匹配，108 组镜像一致，产品构建真值已同步。入口预算为 19,414 行、361 个 Codex 顶层函数和 208 个可变绑定。[L-候选状态](../../PROJECT_STATUS.md#async-question-continuity-status-261202) · [L-产品构建真值](../../PRODUCT_REQUIREMENTS.md)
9. 成包后的统一脚本回读仍实载 15:17 版。18:02:26.442 发布的第 908 包未完整。包内进行中 6、待输入 0、未读 2，Main 收包时隐藏，Float 应用后折叠。新版的原生名单对账、首个完整包、两窗同包可见、开闭和两组时延待现场取证。[L-现场口径](../../../rules/project-runtime.md#companion-incremental-sync-acceptance)
10. 续修候选的核心选测 **36/36**，结果未过期。包括 44 个独立共用场景、841 个生命周期检查点、66 个原生未读检查点、37 项 CLI 回放和 49 项守卫。CLI、V7、Desktop 与落盘四个执行单元已按当前文件指纹登记本地验收。Host 的现场阶段待候选实载和双窗证据。[L-验证映射](../../../knowledge/core-verification-map.json) · [L-实施状态](architecture-review-261201.md#implementation-checkpoint-261202)

<a id="async-question-continuity-commit-261202"></a>

### 提交树与实载分开

1. 20:18 实载、第 50 包 9/9、Main 隐藏和 Float 折叠属于上一候选 `host-4e36750ecd7b4116e4e9`。部分覆盖、`firstComplete` 为空。真实待输入开闭、两窗可见、首个完整包和两组 P95 待核。两条关系、三条轮次证据不足，不记通过。
2. 本提交排除完成通知接收和完成已读回执，包含已核的轨道原生读回锚点。隔离生命周期 829，原生未读 54。2026-12-02 21:08:32 `closeout` 身份为 `V7` / `host-8d5bd1bb60dc2c1707cf` / `renderer-95f7cc63ad234deacc4a`。该包尚未实载。

<a id="async-question-continuity-live-261202"></a>

### 20:18 重载后的现场核对

1. 2026-12-02 20:18:31.012，北京时间。uTools 握手成功。`--check-version` 确认实载、磁盘制品与最近成功回执均为 18:01:57.940 的 V7 `host-4e36750ecd7b4116e4e9`。共享收尾复用同输入制品。[L-实载身份核验](../../../rules/project-runtime.md#loaded-core-version-check)
2. 第 50 包于 20:21:12.541 发布。20:21:21.265 和 20:22:19.134 的两次 Codex 原生名单均有同一组 9 条进行中根。逐条回读最新轮，按源时间精度唯一配对第 50 包的根成员。包内进行中角标及分组均为 9，待输入为 0，取样轮次的原生等待标志均为空。[L-名单核验口径](../../../rules/project-runtime.md#companion-task-count-acceptance)
3. 第 50 包发布后，Main 第 1 代于 26 毫秒收包，83 毫秒收到隐藏回执。Float 第 3 代于 105 毫秒收包，107 毫秒应用，回执为折叠。包仍标为部分覆盖，`firstComplete` 为空，Orca 不可用。此次取样未捕获待输入开闭和两窗可见回执。首个完整包、开放窗和两组 P95 待核。[L-增量验收](../../../rules/project-runtime.md#companion-incremental-sync-acceptance)

<a id="v7-evidence-admission-261202"></a>

## 12 月 2 日统一 V7 证据准入和对账

1. 实时未登记根先定向读取原生线程和当前项目登记，再核实流 owner、代次和 Turn 后发布。登记落在 SQLite 或 WAL 时走同一入口。首读漏过的活动影子保留在有限的补读范围内。已核根可增量发布，机器索引在途或读取失败时，全量名单继续标记为不完整。[批准方案](architecture-review-261201.md#implementation) · [Host 入口](../../../../preload/index.js)
2. 候选请求在 Host 按来源、owner 代次、成员、Turn、种类和原生 ID 类型绑定匿名实例。先到解除有足够绑定时归入终结记录，证据不足时触发目标补读。旧解除无法结算另一 owner 或 Turn 的请求。V7 只读快照给出各 Codex 成员的开放请求引用。[请求投影](../../../../preload/codex/desktop-request-projection.cjs) · [只读出口](../../../../preload/companion/task-state-bridge.cjs)
3. 验收 CLI 核对活动角标对应的根名单、分组和成员。结果区分遗漏、意外出现、重复及错归组。同一 Turn 的两个请求按各自开闭区间核验。Float 分别核可见按钮、包内资格和当前 Turn 的只读派发门。采样或可见回执排在发包前时，时效待核。[清单字段与示例入口](../../../rules/project-runtime.md#companion-incremental-sync-acceptance)
4. 四来源样本另复现了不可用快照带节点时改写已核相位。V7 现接受该快照的来源健康状态，保留已核节点及证据代次。正常来源的增量和恢复继续归并。家族归属相互冲突的子成员由既有拓扑准入拒收，实际归属依独立原生对账验证。[共用场景](../../../../scripts/check-companion-core-invariants.mjs) · [归约入口](../../../../preload/companion/task-kernel.cjs)
5. 冷 SQLite-only 和只更新 WAL 的回放均补齐第三条根。读取期间换代的旧 Turn 被拒收，原目标继续走补读。生命周期 792 个检查点和独立核心 44 个场景通过。普通关系已核而机器索引缺证的回放保留部分覆盖。[生命周期与来源样本](../../../../scripts/check-companion-lifecycles.mjs) · [共用核心检查](../../../../scripts/check-companion-core-invariants.mjs)
6. 北京时间 12:03:23.728 的 V7 候选完成构建，108 组源码、`public` 和 `dist` 镜像一致。构建后首次只读核对时，第 2490 包来自 11 月 30 日 18:38 版。12:03 版随后完成宿主握手，按下方现场记录核验。[构建与实载身份](../../PROJECT_STATUS.md#v7-evidence-admission-build-261202)

<a id="v7-evidence-admission-live-261202"></a>

### 12 月 2 日现场核验

1. 北京时间 14:35:34.894，uTools 已握手，统一脚本确认实载 12:03:23.728 的 V7，Host、Renderer 和构建时间均匹配。监听自 14:36:59.861 开始。[实载核对](../../../rules/project-runtime.md#loaded-core-version-check)
2. 第 61 包于 14:41:24.382 发布。14:41:27.867 至 14:41:35.320 的两次独立原生名单为同一组 9 条进行中根。9 条原生最新轮次均按原始时间精度唯一配到该包的根成员。进行中角标成员与分组各含这 9 条，无遗漏、额外项或重复。原生取样后的下一个发布是第 62 包。[同包名单与角标](../../../rules/project-runtime.md#companion-task-count-acceptance)
3. Main 第 1 代在发布后 37 毫秒收包，回执为隐藏。Float 第 3 代在 78 毫秒收包、154 毫秒应用，回执为折叠。两窗保持原状态。统一脚本因缺可见回执将双窗展示标为待验，因全包仍不完整将名单完整验收标为待验。活动及归档覆盖已完整，关系及轮次仍部分覆盖，Orca 不可用。[统一脚本回放](../../../rules/project-runtime.md#companion-incremental-sync-acceptance)
4. 本聊天原生在 14:37:29.148 记录含异步问题的消息条目，在 14:37:29.512 确认投递。14:39:47.421 的原生答复包含同一请求及编号。期间第 39、40 包的本聊天仍为进行中，请求引用为空，待输入角标均为 0。该请求持续跨越多个发包机会，现场判为漏报。用户观察到输入时卡片消失，落盘只能确认答复时点。当前版缺正确入包，待输入开闭及可见时延无可用配对，正常及断线两组 P95 待验。[待输入验收标准](../../../rules/project-runtime.md#companion-incremental-sync-acceptance)
5. 监听于 14:51:59.876 到达 15 分钟上限并退出。末包为第 147 包，仍无完整首包。活动及归档覆盖分别为 1525/1525 和 75/75，关系为 1360/1362，轮次为 2715/2718。末包 Main 隐藏、Float 折叠。

<a id="codex-async-question-rollout-261202"></a>

### 异步 Question 落盘补证

1. 原生桌面流与落盘读取共用答复解析。落盘收到带 `questions` 的原生消息条目时，按成员、Turn、消息 ID 和问题序号生成匿名实例，桌面流和落盘回读同一实例共用身份。投递确认和生成结束保留待答，匹配答复只解除对应问题。明确的轮次中断和确认的后继轮沿原有交互归约。阻塞式问答保留自己的开闭证据。[落盘读取](../../../../preload/codex/rollout-evidence.cjs) · [交互投影](../../../../preload/codex/desktop-request-projection.cjs)
2. 回放本次原生样本，问题打开后生成待输入，投递确认后保持，匹配答复后解除。同一问题的迟到打开未复活已解除的实例。新增回归核到独立阻塞请求、同轮多个题目、错误轮次、短尾答复和 V7 角标转换。冷启动复用既有有界日志读取，已完成轮可以恢复仍待答的问题。[生命周期回归](../../../../scripts/check-companion-lifecycles.mjs) · [冷态分支回归](../../../../scripts/check-companion-native-unread.mjs)
3. 北京时间 14:58:50.765 的 V7 候选通过 `closeout`。源码镜像、产物身份和构建输入一致。统一脚本复查时 uTools 仍实载 12:03 版。新候选的现场开闭与两窗同包可见时延待加载后验证。[新候选及实载对照](../../PROJECT_STATUS.md#codex-async-question-rollout-build-261202)

<a id="codex-async-question-recheck-261202"></a>

### 异步 Question 复核与优化

1. 同一日志追加时，输入读取保留已确认的同轮请求身份。开卡记录移出有界尾部后，同轮明确的中断记录仍能关闭该请求。较早的中断、换轮、文件截短及文件换代分别有回归覆盖。[日志读取与身份约束](../../../../preload/codex/rollout-evidence.cjs)
2. 冷启动与实时回读共用输入缓存。先读到 Plan 且尚未覆盖当前轮时，输入读取继续查有界尾部。模拟冷态从 256 KiB 扩到 4 MiB 后恢复了已完成轮的待答请求，重复读取直接复用缓存。冷态只查过异步问题时，后续仍可读取同轮的阻塞式请求。[冷态回归](../../../../scripts/check-companion-native-unread.mjs)
3. 库存预读取得的请求变化会保留到正式发布入口。同一个日志样本回放时只解析一次、记录一次请求事件、发布一次任务更新。请求时延回执在发布之前采集。[发布回归](../../../../scripts/check-companion-lifecycles.mjs)
4. 北京时间 15:17:04.557 的 V7 优化版通过 `closeout`，构建输入和 108 组镜像已核。15:17:23 复查仍实载 12:03 版。第 340 包未完整，Main 隐藏，Float 应用后折叠。优化版的真实开闭、同包可见和端到端时延待实载核验。[构建记录](../../PROJECT_STATUS.md#codex-async-question-recheck-build-261202)

<a id="codex-async-question-recheck-live-261202"></a>

### 优化版重载后现场复验

1. 北京时间 15:31:24.746 完成新宿主握手。统一脚本核到实载与 15:17:04.557 的 V7 制品及成功回执完全匹配。15:32:22.433 至 15:32:29.397 的原生名单前后稳定。第 38 包的 8 条进行中按最新轮次逐条配对，角标名单和进行中分组一致。[构建与实载](../../PROJECT_STATUS.md#codex-async-question-recheck-build-261202)
2. 真实异步 Question 于 15:33:22.330 打开，139 毫秒后进入第 41 包。本聊天转为待输入，包内角标由 0 到 1。同一成员、轮次和请求于 15:33:46.245 收到答复，178 毫秒后在第 51 包解除。本聊天恢复进行中，包内角标回到 0。监听至第 61 包，未见该请求再次打开。[开闭对账入口](../../../rules/project-runtime.md#companion-incremental-sync-acceptance)
3. Main 第 1 代在第 41、51 包发布后分别于 32、35 毫秒收包。Float 第 3 代分别于 163、102 毫秒应用同包。脚本回执显示 Main 隐藏、Float 折叠。同包可见回执尚缺。用户现场确认插件展示正常。[同包展示口径](../../../rules/project-runtime.md#companion-task-count-acceptance)
4. 统一回放确认开闭两个事件均按时，断线模式取得 2 条匹配样本，正常模式取得 0 条。两组样本量均未达到 20 条。监听结束时首个完整包仍待核，Codex 活动及归档名单覆盖完整，父子关系及轮次部分覆盖，Orca 不可用。

<a id="native-registry-entry-diagnostics-261201"></a>

## 12 月 1 日项目登记、任务状态与核心回归

1. 项目登记的 SQLite 优先读取、旧版 JSON 回退和原子移除归入现有登记模块。此前预算最后匹配于 `ab439b5`，到 `c422f95` 已漂移。主检出入口由 19,523 行收至 19,386 行。预算按现行入口记录为 19,386 行、364 个 Codex 顶层函数和 210 个可变绑定，保留增长与缩减检查。[登记模块](../../../../preload/codex/native-registry.cjs#L261) · [入口预算](../../../../scripts/validate-preload-entry-budget.mjs#L32)
2. 项目指纹测试在实际库存扫描起点更换登记，验证一次重试及第二次变化时拒收。登记读取、指纹校验、并发写前保护和旧版事务回滚共 12 项通过。CLI 诊断 31 项、Side 恢复 18 项及快捷入口 3 项通过。[登记回归](../../../../tests/platform/codexAppServerBridge.test.ts#L11780)
3. Codex 子任务的来源字段缺失、结构不完整或未知时，保留所属会话已核实的来源身份。内部评审继续按精确 `guardian_review` 排除。手动标记仅参与根卡展示，底层归约保留原生相位。已完成未读角标仍要求当前轮次具有完成和未读证据。[来源裁定](../../../../preload/codex/subagent-discovery.cjs#L65) · [相位投影](../../../../preload/companion/task-kernel.cjs#L907)
4. 导航和来源测试对齐当前宿主协议。过期拓扑删除与同 owner 中断两项守卫确认会拦截各自坏实现。已核验冷态读态共用查询及不同绑定的拒收，更新静态基线。Rollout 决策缓存回归纳入来源修复选测。此前 20/27 的巡检保留为修复前的结果。[未读冷查询](../../261105/codex-unread-linkage/task-card.md#cold-sqlite-unread-read-261201) · [验证映射](../../../knowledge/core-verification-map.json#L572)
5. 15:08 同期只读样本中，Codex 近期名单有 2 条活动聊天，EyPc #138 的进行中计数为 2。uTools 实载仍对应 11 月 30 日 18:38 版。Main 隐藏、Float 折叠，当时任务包未完整，候选实载、双窗同包可见和待输入转出仍待现场核验。[候选及实载状态](../../PROJECT_STATUS.md#native-registry-entry-diagnostics-build-261201)
6. 浮窗回归对照现行握手和四角锚点。贴边条拖动松手后保存原生回读得到的锚点，重开复用同一坐标。Windows 展开准备调用异常时记录请求编号和错误类型。浮窗和任务内核定向测试共 311 项通过。[原生锚点](../../../../preload/codex/float-bridge.cjs#L240) · [展开诊断](../../../../preload/codex/float-bridge.cjs#L1773)
7. 任务恢复检查按实际用例名选取快捷键长按与浮窗收起共 18 项。收起覆盖双帧确认、窗口换代、重开及卸载后的旧回执，18 项均通过。[恢复检查映射](../../../knowledge/core-verification-map.json#L794)
8. 主窗外观测试复用完整任务包夹具。部件提示由实际 Tooltip 渲染，用例核对悬浮、聚焦与离开后的变化。额度提示通过当前可访问文本验证。外观及编辑状态 33 项通过。[外观测试](../../../../tests/ui/codexAppearanceStudio.test.ts#L55)

<a id="codex-native-project-registry-261130"></a>

## 11 月 30 日进行中任务漏计

1. 北京时间 18:32:39，Codex 原生有三个独立运行根。EyPc #73 计入本聊天和「261130-CN_PMR-贵金属雷达全链迁移」，漏计「261130-PMR-WT-贵金属双域融合」。后者所属项目 `precious-metal-radar` 已登记在 `.codex-global-state.sqlite` 的 `settings.local-projects` 中。旧版只读 JSON 登记，发布任务包前将该运行根筛掉。
2. 完整扫描与定向回读优先从原生 SQLite 只读查询登记字段，按数据库及 WAL 文件状态复用结果。旧版登记沿用 JSON，主文件缺失或无效时回退到 `.bak`。归档沿用项目指纹校验，SQLite 管理的项目在 Codex 中移除。[登记读取](../../../../preload/codex/native-registry.cjs#L180) · [扫描接入](../../../../preload/index.js#L12602)
3. 用同组三条运行根回放生产归组逻辑，旧登记入组两条，修复后入组三条，分别归入 EyPc、CodeNote 和 precious-metal-radar。源码与随包生命周期校验通过，108 组预加载镜像一致。北京时间 18:38:09.712 的 V7 候选完成构建。[回归](../../../../scripts/check-companion-lifecycles.mjs#L3143) · [产物身份](../../PROJECT_STATUS.md#codex-native-project-registry-build-261130)
4. 18:39:22 的只读回执仍对应 17:49 版。#88 的 Main 隐藏、Float 折叠，完整首包待核。加载候选后，以同一时点的原生运行根和 Main、Float 实际回执复核数量与分组。[同包验收](../../../rules/project-runtime.md#companion-task-count-acceptance)

<a id="native-option-picker-261130"></a>

## 11 月 30 日原生选项请求识别

1. Codex Desktop `26.1120.50957` 将 `item/tool/requestOptionPicker` 归为用户输入。EyPc 旧映射漏了原生方法名，导致含该请求的 v11 全量快照和增量被拒收。现由既有请求映射发布同一请求的待输入证据，沿用 V7 裁决、请求解除和未知请求恢复。[请求映射](../../../../preload/codex/desktop-request-projection.cjs#L797)
2. 修复前回放复现拒收，修复后两种状态帧均可接收并投影为待输入。源码与随包的原生门禁各通过 60 个检查点，状态模块与镜像一致。北京时间 17:49:45.243 的 V7 构建通过。[回归](../../../../scripts/check-companion-native-unread.mjs#L125) · [构建记录](../../PROJECT_STATUS.md#native-option-picker-build-261130)
3. 首次构建后，uTools 实载回读为 11 月 28 日 17:13:22.688 版。原截图显示「Needs input」，该轮在首次回读前结束，历史回读里缺该请求的类型和解除原因。桌面同实例实时通道仍沿既有验收项取证。[实时通道](#shared-app-server-desktop-owner-261128)

<a id="native-option-picker-live-261130"></a>

### 重启后任务状态核验

1. 北京时间 18:03:16.854，uTools 握手确认实载同日 17:49:45.243 的 V7。核心、Host、Renderer 和构建时间均匹配。主窗和浮窗分别收到、应用 #35，回执为隐藏、折叠，两窗可见待核。
2. #28 的两条进行中样本与原生轮次对应。其一于 18:08:00 完成，#35 的状态为完成未读，原生同轮读执一致。扩充抽样的 14 条完成轮有 13 条按时间配对。12 条同轮已读或未读回执均一致。一个子轮完成、一个子轮中断，均保留当前主轮进行中。110 条停态根中，93 条同时具备继续资格与派发许可。
3. 持续监听仍未取得完整首包。活动名单 1502/1502，归档名单 75/75，父子关系 1288/1290，轮次 2618/2621。另有一个原生进行中根未按轮次配对。当前 Codex 为降级，Orca 原生未运行，Claude 和 Cursor 未启用。无活动原生待输入或审批样本，短请求出现和解除仍待实测。

<a id="disconnected-machine-turn-rollover-261127"></a>

## 11 月 27 日断线后机器子轮换轮

1. **慢样本。** 北京时间 20:13:38.528，旧机器子轮真实中断。后继轮于 20:13:38.634 开始，定向请求于 20:13:38.926 发出，同轮结构化活动于 20:13:38.931 落盘。定向回读认出后继 Turn，返回的 `interrupted` 缺结束时间。文件回调可能在回读前消费新增字节。既有换轮复核只检查回读为 `inProgress` 的子轮，#114 保留旧轮中断，直到 #118 才纳入后继轮运行，开轮至发布约 51.6 秒。
2. **修复。** 文件回调记住确实新增且带精确 Turn ID 的同轮活动。定向回读确认同一成员、父关系和 Turn 后，按原活动时间重判，结果可并入这次增量包。如果监听在活动写入后才建立，热态定向回读也可配对请求发出后落盘的同轮活动。已确认中断、失败、待答和当前原生状态仍有原裁决依据。异轮、换父、文件替换、过期和只有历史活动的样本均有回放。[换轮复核](../../../../preload/index.js#L12022) · [生命周期回放](../../../../scripts/check-companion-lifecycles.mjs#L3534)
3. **实时订阅。** 本机 ChatGPT Desktop `26.1120.50957` 的 App Server 未开放可供 EyPc 接入的本地监听。旧 Desktop IPC socket 在握手前返回 `ECONNREFUSED`。管理型 App Server 的 Unix WebSocket 能连接并初始化，`thread/loaded/list` 为 0，本聊天为 `notLoaded`。官方推送针对同实例的已加载线程。现有管理型实例可用于历史回读，当前缺可代替旧 IPC 的桌面同实例推送。生命周期 Hooks 可作为特定事件的唤醒依据，覆盖范围仍需按事件核对。[官方 App Server 协议](https://learn.chatgpt.com/docs/app-server#track-thread-status-changes) · [官方 Hooks 事件](https://learn.chatgpt.com/docs/hooks)
4. **构建。** 22:08:10.430，`closeout` 通过。源码、随包生命周期各通过 757 个检查点，决策缓存和统一脚本定向用例共 37 项通过。`public`、`dist` 和成功构建缓存一致，107 组预加载镜像逐字节一致。首次构建回执的结构化 Host 字段与磁盘标识不同，身份取磁盘和成功缓存的匹配回读。[候选身份](../../PROJECT_STATUS.md#disconnected-machine-turn-rollover-build-261127)
5. **热态基线。** 统一脚本仍确认实载 19:21:56.621 版。65 秒监听覆盖 #228 至 #231，未新增可配对的正常或断线事件。#231 的 Main 第 1 代收到包后隐藏，Float 第 3 代在发布后 88 毫秒应用同包且仍折叠。统一脚本的两窗可见对照均待证。实载候选后按同一规则采集每组至少 20 条独立事件，核正常 P95 ≤ 2 秒、断线 P95 ≤ 5 秒及同包可见。冷启动延期。[统一脚本验收](../../../rules/project-runtime.md#companion-incremental-sync-acceptance)

<a id="disconnected-machine-turn-rollover-live-261128"></a>

### 11 月 28 日重载复验

1. 北京时间 10:32:27.847，uTools 握手确认实载 11 月 27 日 22:08:10.430 构建的 V7，核心、Host、Renderer 和构建时间均 `match`。旧 Desktop IPC 端点仍在握手前返回 `ECONNREFUSED`。
2. 同一个验收机器子成员受控中断于 10:39:18.257，后继轮于 10:39:18.274 开始，精确同轮活动于 18.583 落盘。定向请求和回包分别在 18.425、18.469，同一后继 Turn 的原生回读仍为缺结束时刻的 `interrupted`。#41 于 18.910 首次发布后继轮进行中，距开轮 636 毫秒。旧轮原生实有中断，17 毫秒后已有后继轮，未取得只呈现该旧轮中断的独立任务包。另以两条原生委派已关闭的机器子轮核对同轮起止，#47 的中断相位均通过静态对照。
3. 统一脚本按精确成员和 Turn 配对，断线组匹配 #29、#32、#36、#41、#42 的五个开轮或结束事件，分别耗时 585、365、535、636、206 毫秒，无中间错包。断线组 5/20，样本 P95 为 636 毫秒，正式验收仍缺样本。正常组 0/20，缺可信实时订阅。冷启动未测。
4. #47 的 Main 第 1 代发布后 34 毫秒收包，仍隐藏。Float 第 3 代在 105 毫秒应用同包，仍折叠。两窗缺同包可见回执。

<a id="desktop-subscription-and-disconnected-p95-261128"></a>

### 11 月 28 日断线热更新与桌面订阅复核

1. **断线组达标。** 统一脚本复读 11 月 27 日 22:08:10.430 的 V7，实载 `match`。先监听同一宿主，再由现有机器子成员进行 11 轮无业务副作用的探针。北京时间 10:55:51.260 至 11:06:55.115 共取得 22 个原生开轮或完成事件。统一回放按成员、Turn、事件时连接模式和首个正确包匹配 21 条，P50 为 499 毫秒，P95 为 676 毫秒，最大 685 毫秒，低于 5 秒目标。有效样本无错包、回滚或超时。冷启动延期。[统一脚本验收](../../../rules/project-runtime.md#companion-incremental-sync-acceptance)
2. **一条事件缺连接模式回执。** #83 在原生完成后 236 毫秒投出同轮完成。对应的两次断线模式回读分别在事件前 53 毫秒和事件后 440 毫秒，首个正确包前缺这次完成的模式回执，统一脚本留为待核。21 条有效样本中有 11 条开轮和 10 条完成，覆盖 #71 至 #111。
3. **已定位当前桌面推送缺口。** 本机桌面版 `26.1120.50957` 自带 App Server 的标准输入、输出和错误输出均由桌面宿主通过私有 socket 对持有，未见可供 EyPc 接入的命名监听。旧 Desktop IPC 在握手前拒连，按当前安装包定位的临时目录候选也不存在。独立管理型 App Server 的 Unix WebSocket 握手成功，已加载会话为 0，主聊与验收子成员均为 `notLoaded`，在探针期间监听 55 秒收到 0 条目标推送。桌面连接器同时间可读取本主聊的 `active`。[官方传输与线程订阅](https://learn.chatgpt.com/docs/app-server#track-thread-status-changes)
4. **候选为桌面与插件共享本地 App Server。** 当前安装包含启动时接入同一管理型控制 socket 的分支，受 `CODEX_APP_SERVER_USE_LOCAL_DAEMON` 等启动条件控制。当前桌面实际使用私有连接。共享实例须核桌面所属进程、目标加载状态以及同成员和 Turn 的实收推送。官方 App Server 可为运行中的线程接入新订阅，`thread/read` 提供当次快照。Hooks 可作为指定生命周期事件的补充唤醒。正常组保持 0/20，P95 待可用订阅。[管理型 App Server](https://github.com/openai/codex/blob/main/codex-rs/app-server-daemon/README.md) · [运行中线程订阅](https://github.com/openai/codex/blob/main/codex-rs/app-server/src/thread_state.rs) · [Hooks 事件](https://learn.chatgpt.com/docs/hooks)
5. **双窗分开回执。** #106 的 Float 第 3 代有 17 行通过同包核对，覆盖相位、分组、图钉与可见继续资格，末行可见回执在发布后 192 毫秒。#115 的 Main 第 1 代通过三角标对照，进行中 1、待输入 0、完成未读 7，当包 Float 第 5 代缺可见行。两端可见包号不同，双窗同包可见待核。用户定为仅用统一脚本，窗口当前状态直接按回执登记。[窗口回执过程](../../../knowledge/computer-use/sessions/2026-11-28-v7-hot-update-visibility.md) · [展示验收](../../../rules/project-runtime.md#companion-task-count-acceptance)

<a id="shared-app-server-desktop-owner-261128"></a>

### 共享 App Server 同实例续查

1. 本机 Desktop `26.1120.50957`（build `30866`）的内置 App Server 通过标准输入、输出和错误输出与桌面宿主通信，主聊和验收子轮的写锁文件均由该进程打开。管理型 App Server `0.169.0` 另持 Unix 控制端点。安装包的共享启动分支要求 `CODEX_APP_SERVER_USE_LOCAL_DAEMON=1` 且启动配置覆盖列表为空，当前桌面子进程带 `codex_app` 覆盖。同构建的上游报告于 11 月 26 日复现了启用该变量并完整重启后仍选择私有实例。[上游同版本复现](https://github.com/openai/codex/issues/41014) · [App Server 传输](https://learn.chatgpt.com/docs/app-server#protocol)
2. 北京时间 11:19:57.885 至 11:20:57.887，同时监听管理型 socket 和统一实时脚本。原生子轮于 11:20:04.652 开始、11:20:20.019 完成。管理端点握手成功，`thread/loaded/list` 为 0，两个目标均为 `notLoaded`，目标推送为 0。统一脚本看见 #131 至 #135，目标成员有 6 条断线证据回执。两个已安装二进制生成的实验协议均无仅读订阅现有线程的 `thread/subscribe`，`thread/read` 仅回读数据。[App Server 订阅语义](https://learn.chatgpt.com/docs/app-server#threads)
3. 正常组 0/20，P95 待同实例推送接入。EyPc 当前独立启动 stdio App Server，统一验收的正常模式还须有可信成员订阅回执。#137 的 Main 第 1 代收包后隐藏，Float 第 5 代应用后折叠，双窗同包可见待核。实载 V7 构建身份 `match`，冷启动延期。[正常模式判据](../../../../preload/index.js#L8971) · [EyPc App Server 入口](../../../../preload/index.js#L10028)

<a id="codex-app-override-and-native-wait-261128"></a>

### `codex_app` 启动覆盖与原生等待复查

1. 11 月 28 日复查，官方 macOS arm64 稳定版更新源的最高版本 `26.1120.50957`（build `30866`）与本机实载一致。该版仍要求配置覆盖列表为空才接入共享 Daemon，实载桌面私有 stdio 实例带 `codex_app` 覆盖并持有两个目标会话的写锁。#41014 仍开放。11 月 24 日合入的 `6aaf2a86` 为已授权的 `codex_app` MCP 请求增加 Unix socket 路由和换 socket 后的连接重建。[官方更新源](https://persistent.oaistatic.com/codex-app-prod/appcast-26.1120.50957.xml) · [同构建复现](https://github.com/openai/codex/issues/41014) · [上游变更](https://github.com/openai/codex/pull/63497)
2. 旧 Desktop IPC 再次拒连。托管 App Server `0.169.0` 的 Unix WebSocket 握手成功，已加载线程为 0，主聊和机器子成员均为 `notLoaded`，18 秒内收到 0 条目标推送。桌面内的 `wait_threads` 回读到验收子成员同轮完成。已安装的 `codex_app` 桥仅声明 MCP 工具能力，通过受信任的桌面管道返回调用结果，未发现 EyPc 可接入的持续订阅。`CODEX_APP_SERVER_WS_URL` 是启动时选路，已有上游报告切换后桌面工具连接失败。现有实例未切换。[App Server 线程接口](https://learn.chatgpt.com/docs/app-server#threads) · [WebSocket 启动路线复现](https://github.com/openai/codex/issues/47425)
3. 北京时间 15:11 的统一脚本监听覆盖 #197 至 #198。#197 已核到验收子成员同轮完成。本段收到 26 条断线模式回执和 0 条正常模式回执，正常组仍为 0/20，P95 待证。15:16 的 `--check-transitions` 复核 #211，Main 第 1 代在发布后 17 毫秒收包且隐藏，Float 第 5 代在 91 毫秒应用且折叠。双窗同包可见待核。实载仍匹配 11 月 27 日 22:08:10.430 构建的 V7，冷启动延期。[统一脚本验收](../../../rules/project-runtime.md#companion-incremental-sync-acceptance)

<a id="desktop-native-notify-probe-261128"></a>

### 11 月 28 日同实例完成通知实测

1. 先开原生事件监听与 EyPc 统一脚本，再复用已有验收机器子成员执行一轮无业务修改的探针。北京时间 17:00:34.991 原生完成，17:00:35.003 观察到持有该会话写锁的桌面 App Server 启动现有 `notify` 回调。`agent-turn-complete` 的 `thread-id` 和 `turn-id` 与原生完成事件精确匹配，观测相差 12 毫秒。预先持有游标的桌面 `wait_threads` 也因同一 Turn 完成返回。[官方完成通知](https://learn.chatgpt.com/docs/config-file/config-advanced#notifications)
2. 已配置的通知链于 17:00:35.117 更新本机 `notify.signal`，文件监听于 35.179 收到变化。该文件只写入时间，可作为完成唤醒。可靠接入需在回调入口保留成员、Turn 与事件类型，并验证同实例来源。`notify` 的官方事件限于完成，开轮、待答、请求关闭和读态仍缺全状态推送覆盖。[官方全状态事件](https://learn.chatgpt.com/docs/app-server#events)
3. 同一 V7 宿主的统一脚本在 #281 发布该轮运行，距开轮 558 毫秒。#282 发布同轮完成，距原生完成 257 毫秒。该样本的 EyPc 连接标记仍为断线，正常组 0/20，P95 待证。#282 的 Main 第 1 代 41 毫秒收包后隐藏，Float 第 5 代 152 毫秒应用后折叠，双窗同包可见待核。未改动 Codex 通知配置，冷启动延期。[统一脚本验收](../../../rules/project-runtime.md#companion-incremental-sync-acceptance)

<a id="codex-completion-wake-261128"></a>

### 11 月 28 日完成通知接入

1. EyPc 从 `agent-turn-complete` 提取原生成员和 Turn ID，通过同一 Codex home 的本机鉴权端点合并重复回调并唤醒该成员的定向回读。V7 继续用原生证据裁决终态和读态。发送给宿主的载荷只含两个 ID 和环境摘要，统一脚本发布匿名引用。[完成转发器](../../../../preload/codex/completion-notify.cjs#L1) · [Host 接线](../../../../preload/index.js#L17089)
2. 用户级 `notify` 已插入 EyPc 转发器。回读确认原 SkyComputerUse 外层和 TokenTracker 参数完整，其余 TOML 值与文件权限一致。隔离回放确认随包接收端收到原成员及 Turn，原回调在转发程序失败时仍收到原参数并返回原退出码。上游 `0.171.0-alpha.13` 源码的用户配置热重载保留原会话的 `notify` 配置。现场先选读取新配置后初始化的桌面会话，核同成员、同 Turn 的唤醒回执。[上游热重载](https://github.com/openai/codex/blob/rust-v0.171.0-alpha.13/codex-rs/core/src/session/mod.rs#L2490) · [统一脚本验收](../../../rules/project-runtime.md#codex-completion-notify-check)
3. 本机桌面内置 CLI `0.171.0-alpha.13.2` 的实验协议包含 `turn/started`、`item/tool/requestUserInput`、`serverRequest/resolved` 和 `thread/readState/changed`。关闭 Question 时按 `requestId` 配对。读态变更可向同实例上已启用实验能力的客户端广播，清读时 `firstUnread` 为空，仍要对照已确认的完成轮与读执版本。当前桌面 App Server 使用私有 stdio，未开放 TCP 或命名 Unix 监听。生成的协议也没有只读 `thread/subscribe`。`UserPromptSubmit` 带会话和 Turn ID，可唤醒补读，开轮仍需原生轮次确认。Question 和读态的外部直推仍待同实例接入。[App Server 事件](https://learn.chatgpt.com/docs/app-server#events) · [Hooks 字段](https://learn.chatgpt.com/docs/hooks#userpromptsubmit) · [读态协议](https://github.com/openai/codex/blob/main/codex-rs/app-server/README.md#thread-read-state-experimental)
4. 北京时间 17:13:22.688 的 V7 候选通过 `closeout`，108 组预加载文件与 `public`、`dist` 逐字节一致。统一脚本仍读到 11 月 27 日 22:08 版。35 秒监听覆盖 #345 至 #346，完成唤醒回执为 0。#346 的 Main 第 1 代收到后隐藏，Float 第 5 代应用后折叠。当前正常组仍为 0/20，P95 与双窗同包可见待核。本轮未测旧 IPC 和冷启动。[候选身份](../../PROJECT_STATUS.md#codex-completion-wake-build-261128)

<a id="codex-completion-wake-reload-261128"></a>

### 11 月 28 日 17:40 重载与接收端修复

1. 北京时间 17:40:45.139，统一脚本确认 uTools 实载 17:13:22.688 版，构建身份 `match`。监听 170 秒覆盖 #18 至 #22，完成唤醒与正常订阅回执均为 0。原生会话索引尚无 17:22 通知配置变更后新建的记录；已加载会话的完成回调仍需按其加载时配置判断。[上游会话重载行为](https://github.com/openai/codex/blob/rust-v0.171.0-alpha.13/codex-rs/core/src/session/mod.rs#L2490)
2. 向新宿主回放已完成的验收子轮，完成请求连接重置。对照探针收到未鉴权 `403`、空请求体 `400`，带 JSON 请求体的调用却在读入前卡住。浏览器式计时器回放复现了直接调用 `unref()` 的异常。收发超时改用 `node:timers`，原生命周期门禁覆盖浏览器式全局计时器。17:48:24.369 版通过构建，108 组镜像一致。等待实载后再验原生回调、同成员同 Turn 的定向回读和首个正确完成包。[接收端](../../../../preload/codex/completion-notify.cjs#L8) · [回归检查](../../../../scripts/check-companion-lifecycles.mjs#L52) · [修复候选](../../PROJECT_STATUS.md#codex-completion-wake-receiver-build-261128)
3. #32 的 Main 第 1 代在发包后 21 毫秒收包，57 毫秒回报隐藏。Float 第 3 代在 75 毫秒应用同包且折叠。双窗可见仍待核。当前桌面 App Server 仍使用私有 stdio，同实例监听缺失。官方 IDE 同步和远程控制资料未提供 EyPc 可加入当前 App Server 的端点。正常组 0/20，P95 待可信订阅接通。[官方 IDE 同步](https://learn.chatgpt.com/docs/developer-settings#ide-extension-sync) · [同实例接入上游问题](https://github.com/openai/codex/issues/40134) · [统一脚本验收](../../../rules/project-runtime.md#companion-incremental-sync-acceptance)

<a id="desktop-read-parity-and-warm-latency-261127"></a>

## 11 月 27 日原生读态与稳定运行时延

1. 以状态准确性和稳定运行时延作为当前验收重点。冷启动耗时单列。18:53 重载后的少量根卡随后恢复，工作树项目漏收及读态翻转各自追到来源。
2. ADE 样本的 App Server 读执将主轮最新完成标成未读，当前账户绑定的本机 Desktop 未读集合无该成员。两路初始证据不同，定向路径先用 App Server，完整投影随后采用 Desktop 已读。定向入组现在先复用可信 Desktop 读态。初始读取共用一次在途查询，热态走已有缓存和监听。Desktop 读态不可用时，可用同成员、同完成 Turn、同来源和同绑定的 App Server 读执。库存替换活动记录时会沿用符合条件的读执。[定向准入](../../../../preload/index.js#L12680) · [读态读取](../../../../preload/codex/desktop-unread-evidence.cjs#L53)
3. `task_complete` 是 Codex 的轮次结束事件。ADE 机器子轮的同轮结束事件含 `error`，原生委派仍开放。主轮完成、该子轮失败和继续按钮禁用各有依据。断线回退保留结束事件明确的失败，以及同轮之前已确认的终态错误。普通完成、重试、无关请求错误和异轮错误各有回放。[轮次回退](../../../../preload/codex/rollout-runtime-state.cjs#L165)
4. 北京时间 19:12:42 至 19:21:42，实载 18:39:32.286 的同一宿主给出 438 次定向补读实发，99 次超过 1 秒，P95 为 1.158 秒，最大 2.021 秒。抽样分段里的唤醒到索引开始 P95 为 1.050 秒，配对超限样本从索引回执到实发 P95 为 26 毫秒。新版包含 80 毫秒 Node 定时合并，仍需实载复验。Desktop IPC 继续拒连，本段取得 7 条断线模式事件回执，端到端独立样本数量与正常组覆盖仍缺。[统一验收标准](../../../rules/project-runtime.md#companion-incremental-sync-acceptance)
5. #124 的 Main 第 1 代收包后隐藏，Float 第 3 代应用后折叠。19:21:56.621 版通过前置 `closeout`，源码、`public` 与 `dist` 的 107 组预加载镜像相同。新版实载、具体样本的正确首包以及两窗同包可见继续使用统一实时脚本核对。[构建身份](../../PROJECT_STATUS.md#desktop-read-parity-build-261127)

<a id="worktree-reload-parity-261127"></a>

## 11 月 27 日重载后的工作树归属与热更新

1. 北京时间 18:53:05.956，uTools 握手实载 18:39:32.286 版。两次库存投影遇到父子关系变化，#18 只有 17 个根。18:55:12.961 的 #24 恢复到 1,322 个根，仍有两条关系、两条轮次待核。活动与归档名单均复用此前读取。此前在库存读取途中跳过的一次补查占用了 120 秒间隔。现在只有实际启动补查才计算间隔。
2. #24 的微信迁移在进行中，文档总览已完成且未读。两者与原生轮次及读执一致。数据库命令行优化仍然漏收，主轮于 18:58:55.967 完成后，#34 依然找不到该轮。原生根和四个子成员都在，根的当前目录是 Codex 工作树，启动时的项目目录仍在该会话的 `session_meta`。缺少当前项目归属时，定向和完整投影核对会话 ID 与根角色，从其活跃 rollout 首行恢复原项目。当前原生项目归属优先。原生样本回放恢复了一个根和四个子成员。[原生工作树归属](../../../../preload/codex/native-state-paths.cjs#L69)
3. 18:55:13 至 19:00:23，稳定宿主的 141 次定向补读有 30 次实发等待超过 1 秒，P95 为 1.114 秒。30 次都来自 WAL 索引唤醒。唤醒到 SQL 开始的 P95 为 1.023 秒，索引返回至实发的 P95 为 27 毫秒。用 Node 定时器执行原 80 毫秒合并窗口，时间从首次唤醒起算。读取中又有变化时追加同代补读。[索引唤醒](../../../../preload/index.js#L8883)
4. Desktop IPC 仍拒连。微信迁移新子轮于 18:57:25.825 开始，#28 于 18:57:26.396 接纳，相差 571 毫秒。有一个配对时延样本。定向实发统计独立于端到端两组 P95。#34 的 Main 收到同包后隐藏，Float 应用同包后折叠。重载后的准确性和稳定运行的时效性优先，冷启动速度延期评估。[统一验收标准](../../../rules/project-runtime.md#companion-incremental-sync-acceptance)
5. 19:02:23.930 的候选通过 `closeout`，107 组预加载镜像一致。生命周期 695 个检查点和原生未读 54 个检查点通过。新版实载、数据库任务的真实入组与终态、双窗可见及热更新 P95 待脚本复验。[构建身份](../../PROJECT_STATUS.md#worktree-reload-parity-build-261127)

<a id="worktree-side-admission-261127"></a>

## 11 月 27 日切换工作目录后的子轮入组

1. 北京时间 18:20:54.014，合同报价样本的机器子轮开轮。宿主已收到文件和 SQLite 索引唤醒，定向补读多次未准入。后台库存重投影于 18:22:40.096 才把该子轮交给 V7，距开轮 106.082 秒。活动与归档名单都复用了在途结果。主轮 18:22:54.799 完成，#82 在 751 毫秒后发布主轮完成、整组进行中。18:24 的 Float 第 3 代可见行与 #86、#87 一致。最后一条子轮于 18:26:03.274 完成，#106 在 165 毫秒后发布整组完成未读。
2. 原生元数据确认主轮开始时切换到登记项目根之外的工作目录，子轮继承该目录。回读仍能拿到正确的机器子轮父 ID。把这组成员元数据交给旧版项目准入时，主轮的新目录无法识别项目，已有根卡的归属未参与裁决，子轮因此进不了该组。以原工作目录回放可通过。
3. 定向补读和库存重投影复用同一来源内已核实的根项目，子轮沿核实后的父链继承。当前原生归属优先，来源切换、未核实的新根、父子关系和归档仍经原有检查。以本次原生元数据回放，新代码能把子轮归入原根。已有门禁补验定向首包、显式归属和来源换代。[项目准入](../../../../preload/index.js#L12198)
4. 待输入的日志回退改为按当前 Turn 核对，缓存随 Turn 换代。迟到的旧提问、答复及终态无法改变当前轮的待输入状态。生命周期 680 个检查点、原生未读 54 个检查点及待输入缓存 6 个用例通过。[待输入回退](../../../../preload/codex/rollout-evidence.cjs)
5. 旧宿主后来于 18:36:26.476 开新主轮，#162 在 415 毫秒后发布进行中，已完成的旧子轮保留终态。#172 的 Main 收到同包后隐藏，Float 应用同包。18:39:32.286 的 V7 候选通过前置构建。新版实载、新子轮首次入组、Question 转态和双端同包可见仍需现场回执。正常及断线热更新仍按每组至少 20 条独立事件核 P95。[构建身份](../../PROJECT_STATUS.md#worktree-side-admission-build-261127) · [实时验收](../../../rules/project-runtime.md#companion-incremental-sync-acceptance)

<a id="targeted-completion-unread-261127"></a>

## 11 月 27 日完成未读与终态延迟

1. 北京时间 15:11:25.154，uTools 握手加载 10:40:56.797 生成的 V7。统一脚本返回 `same-content`，Host 和 Renderer 与 11 月 26 日 20:12:37.439 候选一致。原候选的完整产物摘要经复核可复用。
2. 批量开票样本主轮于 15:09:04.367 完成，15:12 原生侧栏有未读。V7 在 15:11:26.305 发布 #2，主轮完成、读态未核。Float 第 3 代曾在 #16 显示该完成行。15:13:30.807 的 #25 已取得未读但根相位短暂为未知，#26 于 15:13:31.247 首次同时发布完成与未读，比 #2 晚 124.942 秒。#65 的任务包和两份原生持久读态在同一完成轮上一致。
3. 定向读取已拿到主轮终态，旧入口仍把空读态交给首个任务包。本轮在同一批定向请求内并行窄查未归档人工根的原生读执。只采纳归属当前来源与同一完成 Turn 的读执，Desktop 已有可信读态继续优先。
4. 同一任务于 15:25:45.789 收到全局快捷键派发，#83 于 836 毫秒后将原完成轮投影为已读，972 毫秒收到该轮的原生清读确认。新轮于 15:25:55.080 开始，15:33:02.915 完成。57 毫秒后取到终态，裁决仍保留进行中。15:39:21 的 #119 仍显示该轮进行中。日志回退使用库存的秒级起点并沿用了日志的毫秒精度。按原时间回放，旧版拒收同一 Turn 的完成。新版随时间携带来源精度，保留较精确的起点并接纳终态。真实的旧轮仍受轮次和来源代次约束。
5. CT 的原生 20 个成员中，5 条符合已关闭且超过 48 小时的历史过滤。#110 的其余 15 个成员均与原生轮次配对，含人工 Side、两条此前关注的机器终态和已完成主轮。目标模型路由与旧 Plan 的原生完成轮对上，当前主轮完成且 `planReady=false`。Question 的原生后继轮已确认，当前无待输入样本。
6. #112 有 0 条未知根和 114 条待继续。92 条开放按钮且可派发，22 条禁用，两种资格逐条一致。13 条无暂停 Goal 的已完成主轮仍归入待继续，其中一条由三条早于主轮的旧中断 Side 造成。Main 第 1 代收到 #112 后隐藏，Float 第 3 代应用同包后折叠。
7. Desktop IPC 拒连。两段监听未取得可用于 P95 的独立样本，正常和断线热更新仍待取样。第二段记录 140 次定向实发回执，34 次超过 1 秒，实发等待 P95 为 1.124 秒。冷启动按本轮范围延期。
8. 15:39:07.159 版通过 `closeout`，107 组预加载资源与源码一致。生命周期 665 个检查点、原生未读 54 项和定向 SQLite 用例通过。实载仍为 10:40:56 版。[新版身份](../../PROJECT_STATUS.md#targeted-completion-unread-build-261127)

<a id="v7-hot-sync-architecture-261126"></a>

## 11 月 26 日 V7 热更新架构

按确认的[架构方案第 9 版](https://chatgpt.com/space/page_2ef4b15864248191af9b41bdf8ee6dc2)和[回放矩阵](https://chatgpt.com/space/page_7dc0cde10fa08191afb5a9d1239ef96b)实施。先核动态状态。冷启动和全量核清耗时另验。

1. 实施前实载为 15:18:51.898 版。#677 有 4 张「状态未知」，83 条「待继续」，其中 66 条具备继续资格。Main 第 1 代收到同包后隐藏，Float 第 5 代应用同包后折叠。前次原生复核确认 4 张未知卡的主轮均已完成，子轮终态与原生委派边需分别入核。CT 另有一条已中断、委派已关闭的机器子轮把根组拖入停态。
2. 终态按成员和 Turn 身份确认。机器子轮的原生中断可早于委派关边，人工 Side 的完整空页也可结合有身份的原生中断恢复终态。开始和结束保留各自精度。延迟回包按请求代次、成员和关系检查。已确认中断比当前主轮早时保留历史详情。当前运行、待答、提交和 Goal 在各自证据通路参与归组与动作资格。
3. 定向补读先发最新两轮，前台预留派发容量，同优先级的并发成员共用一批读取。原生父子边按准确配对补读，后台覆盖超过 512 对时分批继续。已有目标的日志唤醒优先定向更新，泛索引通知合并并保留读中变化的尾读。原生图钉、清读、Plan 和任务相位沿已有证据分别发布。暂停或失联时仍可核读独立持久证据。
4. 统一脚本记录定向读取的发出和收到时间、匿名成员与轮次、委派边和库存缺口。可信订阅与落盘事件携带连接状态的起点和观察时间，随监听流对照首个正确包。Main 和 Float 各按当前窗代核对。11 月 26 日检查时，配置的 Desktop IPC 文件通过本机权限核对，Codex 进程的 Unix socket 条目里尚未发现该监听。正常组的现场样本需随可信订阅恢复取得。[验收入口](../../../rules/project-runtime.md#companion-incremental-sync-acceptance)
5. 旧宿主 #747 和 #781 仍各缺 2 条关系与 2 条轮次。旧覆盖回执只有计数，四条待定项的成员身份及其是否重叠待核。新版覆盖回执附匿名根、成员、候选父边或候选 Turn 及原因。旧宿主另取 21 秒监听，12 次无变化索引读取共覆盖 46,752 行，耗时 P95 为 362 毫秒，活动普通、归档和活动快索引分页均未增加。新版同样口径待实载后复测。
6. 稳定拓扑的热变更复用未变根的归约、公开任务和诊断。换父、成员变化、可见性到期及动作资格变化重新核算受影响的状态。任务包以实际发布时刻计时，无语义变化沿用包号。相同证据的增量与完整归约对照通过，包括另一来源的根。
7. 20:12:37.439，北京时间。`closeout` 成功生成 V7，当前输入、成功回执和 107 组预加载资源相符。生命周期 658 个检查点、核心 40 项、原生未读 50 项和统一 CLI 31 项通过。扩展 Kernel 套件还有 34 个失败，均在 15:18 旧版镜像以同名用例复现。构建后脚本仍确认实载 15:18:51.898 版。新版的 CT、旧未知卡、Question、Plan、快捷清读、继续资格、两窗同包可见和两组热更新时延待重载后核验。[构建身份](../../PROJECT_STATUS.md#v7-hot-sync-architecture-build-261126)

<a id="incremental-state-sync-261126"></a>

## 11 月 26 日增量同步与实载验收

本批按用户确认的 [EyPc V7 状态同步优化](https://chatgpt.com/space/page_48a9c1c0459c8191ae3ff70d8a0b1f5b) 实施。[技术设计与回放](https://chatgpt.com/space/page_91c35aac86808191bffbc7414f2094e6) 记录目标、证据和失败定位。

1. **基线与改动范围。** 源码基线 `6148632`。名单覆盖与关系、轮次核验各自更新。同范围无变化的文件唤醒复用名单，可信状态增量先发，有歧义的目标优先定向回读。终态按成员、原生 Turn 和时间精度归并。Codex 单任务「继续」按当前根组资格派发。统一脚本区分原生取证、内核发包、窗口回执与可见展示。
2. **保留约定和消费者。** 活动、输入、未读、历史过滤及归档继续资格沿 [V7 状态约定](v7-state-redesign-plan.md#L3)。旧连接与失效父边不得撤回或恢复当前成员。未读只由同一完成实例的原生证据清除。当前请求与 Plan 分开裁决。Main、Float 和导航只消费同一 V7 状态。单任务「继续」保留发送前目标及原生资格复核。
3. **本轮待验。** 既有构建门禁核生命周期、核心状态、原生未读和镜像。定向回放核名单复用、不明关系隔离、首次补读截止、秒毫秒混用、重连迟到结果、包内资格与派发。实机用统一脚本核实载、原生预期、分段耗时和同包可见。目标样本的结束时间丢值层、Desktop 端点和两窗实际可见保留待核。
4. **名单和回读。** 独立记录活动名单、归档名单、父边和轮次的覆盖。状态库唤醒对比 ID、归档、父边、轮次和读态字段，无变化时复用已有名单。定向回读先发最新两轮请求，父链核验随后合并。旧关系失效和新关系确认各有回执。三次只读窄查询各覆盖 3,875 条记录，耗时 20–23 毫秒。这三次只计 SQLite 查询及解码。[验收 CLI](../../../rules/project-runtime.md#companion-incremental-sync-acceptance)
5. **终态和现场缺口。** Host 的分支投影和 V7 适配器已去掉用开轮值填结束时间的路径。有同轮证据时保留原生时间与精度。模型路由的三条历史样本仍缺逐条配对回执。2026-11-26 12:03，现有 Desktop IPC 端点通过本机信任条件，内核 socket 表无监听，拒连发生在协议握手前。另一个有监听的端点属于独立 App Server daemon。断线时的持久事件覆盖仍待实测。
6. **独立原生对照。** 本机 Codex CLI `0.172.0` 的活动快索引和官方全查都取完 15 页、1,481 条记录，双方无独有 ID。耗时分别为 69 毫秒和 28,596 毫秒。归档两路均为 1 页、68 条，耗时分别为 3 毫秒和 44 毫秒。这一组只测名单。重载可复用由正式入口确认过的活动名单摘要。摘要绑定 App Server、项目范围、库身份、会话目录和成员集合，有效期 24 小时。缺证明时仍按官方名单核清。
7. **前置构建。** 2026-11-26 12:36:37.106，北京时间。`closeout` 成功生成 V7，Host `host-a838296dd3001d746858`，Renderer `renderer-bd8afb0183e634640e69`。源码和随包的生命周期门禁通过，107 组预加载镜像逐字节相同。统一脚本及轮次精度定向用例共通过 21 项。独立入口大小门禁的 HEAD 基线已超出登记上限，本批未调整上限。
8. **重载前实载。** 当前仍是 09:26:13.029 版，#306 显示进行中 3、待输入 0、完成未读 2，待继续 74 条且包内 74 条具备资格。Main 第 1 代收到同包后隐藏，Float 第 3 代应用同包。12:36 新版实载、CT 的当前归组、模型路由终态时间和 Plan、Question、同实例清读、继续派发及双端可见均须按新宿主代复核。

<a id="incremental-reload-evidence-261126"></a>

### 13:29 重载实测

1. **实载。** 2026-11-26 13:29:21.131，北京时间，uTools 握手确认 V7。实载及磁盘产物生成于 13:29:00.053，CLI 返回 `match`。两项资产指纹与 12:36:37.106 的成功构建一致，CLI 比对为 `same-content`。
2. **CT 与未读。** #22 收到 CT 主轮及原生挂接的全部 16 条 Side，包括 1 条人工 Side 和 15 条机器子轮。已结束的机器子轮和人工 Side 均可按开轮及终态时间配对。CT 主轮 11:55:00 已完成、已读。另有一条机器子轮 10:44:07 开轮，原生委派仍开放、精确日志文件仍有写句柄，最近一次持久活动为 10:50:44.272。V7 据此将 CT 组计入进行中，当前执行情况待核。#22 的另一条进行中来自本轮验收聊天。包内 3 条完成未读均与原生同一完成轮的读执吻合。
3. **Plan、Question 与清读。** 模型路由同一原生聊天的最新默认轮 12:20:33 完成，`planReady=false`。其 11 条完成 Side 的结束时间均与原生记录在秒级吻合。此前的 Question 样本与 CT 对应同一原生聊天，当前主轮已完成，#22 无待输入。本宿主代未取得新 Question 触发及解除，或快捷键落点与同实例原生清读的回执。
4. **待继续和窗口。** #22 有 79 条待继续，`continueTask` 与 `continueDispatchAllowed` 逐条一致，66 条开放。禁用项中有 5 条主轮已完成、无暂停 Goal，由仍标记开放且结束时间缺失的机器子轮失败进入该组。Main 第 1 代收到 #22 后隐藏，Float 第 3 代应用同包后折叠。`--check-transitions` 对照的 5 个已知字段样本均匹配，窗口可见与 Float 按钮实显待验。
5. **冷启动。** 从握手到首个成功定向回读及 4 根局部包为 482 毫秒。#15 在 49.248 秒补齐至 1,312 根并带入 CT 机器子轮的运行投影。首轮库存用时 45.169 秒，名单阶段 34.814 秒。关系覆盖 1,293/1,295，轮次覆盖 2,605/2,607。仍无 `firstComplete`，Codex 降级，Orca 不可用。
6. **重复读取和热更新。** 启动期两次 `state-file` 触发的原生强制名单检查分别为 34.633 秒和 30.234 秒。#22 后 47 条无变化索引通知的 P95 是 199 毫秒，两段脚本监听内活动及归档全量读取计数无增量。Desktop IPC 握手前拒连，持久日志回退的一个新开轮样本从原生事件到 #7 为 563 毫秒，随后角标一度从 1 回落到 0，#10 在开轮后 1.294 秒恢复为 1。正常与断线热更新仍缺足量样本。

<a id="inventory-and-stale-side-repair-261126"></a>

### 全量名单重读与旧机器子轮续修

1. **名单根因。** `state-file` 兜底把名单、父边和 Turn 的缺口都升级为活动及归档强制分页，绕过冷启动共享读。缺父边或 Turn 时复用在途库存或当前名单补证。真实根成员增删、归档或库换代仍会重核名单，同代调用共享取数。独立原生对照中，活动快索引和普通查询的 1,481 个 ID 完全一致，耗时分别为 65 毫秒和 31.005 秒。普通查询的每页都包含 rollout 扫查。
2. **冷启改法。** 原生索引回填完成后，对照活动与归档文件的成员身份及归档位，核实快索引返回的活动路径，并检查分页前后的库与目录证据。同一原生库在分页时变化，允许一次短预算复核。存在未入库文件、路径冲突或持续变化时，走同代共享的原生完整读取。14:27 随包代码直连本机原生库，以 137 毫秒核对 1,481 条活动名单，活动普通分页为 0。这个样本仅测名单阶段。
3. **CT 根因。** 旧版把同一 Turn 的旧日志活动和仍持有的写句柄投成运行，保持句柄即可长期延续。新规则允许最近两分钟的同轮事件佐证推定运行，续期须有新追加的同轮活动。超时后按来源、成员、Turn 和原序号撤回并定向补读。待核库存、延迟入组和换日志都不能恢复已撤回的推定。保留成员及已确认的历史结果。无 Turn 的机器子轮活动通知触发定向核验，明确的新活动、当前待办与真实终态仍可参与状态归约。
4. **首包完整标记。** Kernel 先更新当次来源缓存，再计算包完整性和继续资格。完整性变化会重算资格，避免来源已核清后还要等待下一包。原有首个来源缓存和跨来源补齐用例均通过。
5. **构建与回放。** 2026-11-26 14:27:49.991，北京时间，前置 `closeout` 成功。源码、随包各通过 621 个生命周期检查点，Kernel 定向用例 14 项通过。整套 Kernel 与 `6148632` 基线对照，均有同名的 34 项失败。构建中途一次因输入变化被拒，最终 `public`、`dist`、成功缓存、当前输入及 107 组预加载镜像已核对。首次回执的结构化 Host / Renderer 字段与最终产物不同，身份以磁盘及成功缓存回读为准。[构建身份](../../PROJECT_STATUS.md#inventory-and-stale-side-build-261126)
6. **旧宿主基线。** 14:27 构建后，实时脚本仍读到 13:29 版。#126 的 CT 主轮为已完成，16 条 Side 仍归组，10:44:07 开始的机器子轮仍为运行，缺终态时间。旧宿主累计发出 257 页活动全量、17 页归档全量和 30 页快索引请求。Main 隐藏，Float 已应用同包。新版握手后按同一 Turn 核撤回，再核首批、四段覆盖、名单读取增量和同包窗口回执。

<a id="dynamic-update-priority-261126"></a>

### 动态更新优先与断线回退

1. **慢样本。** 2026-11-26 北京时间，旧版 Desktop IPC 在握手前拒连。14:56:08.970 原生开轮，88 毫秒后已派发定向读取，387 毫秒后确认该成员和 Turn。连续三次回读均返回无结束时间的 `interrupted`。同一轮已在 14:56:09.393 追加有 Turn ID 的 `item_completed`，首次运行证据在 14:56:42.861 才被接纳，#100 于开轮后 34.031 秒形成。旧版缺逐条文件观察回执。回放确认较晚的回读可使较早写入、较晚被观察的同轮追加失去准入资格。该路径需由新版实测闭环。
2. **动态准入。** 新增结构化同轮追加证据。文件确有新增字节，`item_completed` 能配到当前成员的 Turn，且没有更新的终态、待答或原生接管时，暂报无结束时间的中断仍允许归为运行。真实终态、旧轮、换父和源换代继续受既有门禁保护。超过运行有效期的旧文件和重复写句柄继续保持待核。只有更新的同轮活动能续期。
3. **后台核清。** 可信的局部状态优先发布。状态补核共享同代活动与归档名单，真实来源和成员变化才重核相应覆盖。普通全量兜底延期一秒，分页向前台定向读让步，后台日志取证分片运行。账号通知明确为工作区路由就绪时保持在途读取。统一脚本带出来源代次、读取代次及延期原因。
4. **构建。** 15:18:51.898，`closeout` 通过，源码及随包各通过 634 个生命周期检查点，统一脚本定向用例 18 项通过。首次构建出现测试断言回调的 TypeScript 类型错误，补齐参数类型后按同一入口通过。[构建身份](../../PROJECT_STATUS.md#dynamic-update-priority-build-261126)
5. **旧版同包复核。** #139 仍由 14:27:49.991 版发布。CT 的 17 个成员与原生关系一致，包括主轮、1 人工 Side 和 15 机器 Side。主轮同一完成轮已读。旧机器子轮于 10:44:07.811 启动，原生 `task_complete` 与 V7 的结束时间同为 15:05:13.334，即使委派边仍开放也已正确归为完成。两条同轮状态均通过 `--check-transitions`。#139 角标进行中 3、待输入 0、完成未读 2，Main 第 1 代收到同包后隐藏，Float 第 3 代应用同包后折叠。#143 两条完成未读均有同一完成轮的原生读执。等待新 Question、原生清读转换和双端可见回执。
6. **耗时边界。** 旧版首个定向回读距握手 622 毫秒，首轮库存结果距握手 13.436 秒，仍缺 2 条关系和 2 条轮次，首个全量核清待验。80 秒监听内 28 条无变化通知的 P95 为 264 毫秒，活动、归档和快索引分页增量均为 0。断线状态下，另一个可配对样本是 CT 旧子轮的完成，从原生终态到 #106 为 132 毫秒。正常和断线分别只有 0/20 和 2/20 个匹配样本。新版的实载、同包可见及两组 P95 仍待验。

<a id="dynamic-update-live-1534-261126"></a>

### 15:34 重载实测

1. **版本与启动。** 2026-11-26 15:34:26.977，北京时间，统一脚本确认实载 15:18:51.898 构建的 V7，与磁盘和成功构建回执均为 `match`。#2 在握手后约 0.76 秒发出增量包。扫描因父子关系版本在途中变化，于 8.459 秒重试、11.063 秒弃置。第一份有名单和轮次覆盖的库存结果于 97.703 秒返回，实际扫描用时 4.602 秒。#59 在 104.901 秒发布 1,318 个任务。活动、归档名单分别为 1,483/1,483、75/75，关系和轮次各缺 2 条。Codex 全量核清目标 15 秒未达，全来源 `firstComplete` 为空。
2. **CT 归组。** 主轮 15:35:08.450 原生开轮，#32 在 322 毫秒后发布进行中。机器子轮 15:36:51.353 原生开轮，#89 在 1,169 毫秒后纳入进行中。10:44:07 的旧机器子轮仍为完成，原生结束 15:05:13.334 与 V7 的 `15:05:13` 在源精度内一致。SQLite 下 18 个未归档成员中有 1 条已关闭的历史子轮，重载时距最后更新 48.68 小时，符合现有 48 小时过滤，V7 投影其余 17 个成员。[历史成员口径](../../../../preload/codex/subagent-discovery.cjs#L72)
3. **待输入、未读和窗口。** #89 的 Float 第 5 代收到同包并确认 CT 行实际显示「进行中」、原生置顶、无继续按钮。Main 第 1 代收到同包后仍隐藏。#95 的 `--check-transitions` 匹配 CT 主轮、新机器子轮及历史终态三项。角标为进行中 4、待输入 0、未读 0，待继续 82 条，其中 66 条的两种资格字段一致且可派发。另查三条完成任务已读，均对上同轮原生读执。仍缺新 Question、清读转换和 Main 可见回执。
4. **热更新样本。** Desktop IPC 在握手后 223 毫秒 `ECONNREFUSED`。断线回退配对到三条开轮，耗时分别为 322、675、1,169 毫秒。正常组 0/20，断线组 3/20，两组 P95 仍待样本。120 秒监听期间，55 条经宿主去重核对的无变化通知 P95 为 456 毫秒，活动普通、归档、活动快索引分页增量均为 0。

<a id="attached-side-and-continue-261124"></a>

## 11 月 24 日主子状态与继续资格

1. CT-面板的人工 SideChat 于 18:09:17 完成，原生有未读。默认库存漏了这条挂接关系。同组另一个机器子轮于 18:04:45 中断，委派已关闭，旧 V7 仍将该成员判为未知。通过原生挂接关系定向读人工 SideChat。已发布 Turn 与当前完成 Turn 对上才接纳对应读执。18:28 之后的第二轮解释了两次只读采样的 Turn ID 差异。
2. 「261124-PD-CN-模型路由分享改版」主轮于 18:45:38.398 完成，有当前待实施 Plan。旧宿主 #96 显示主轮完成且 `planReady`，唯一未知成员的 Turn 于 17:10:44.916 中断，原生委派已关闭。根卡因该成员被归为「状态未知」。确认机器成员的最新中断和委派关闭后，保留子轮结果。嵌套机器成员按直接父级核对委派，由根任务接收证据。主轮已完成时历史成员退出相位归约，当前 Plan 进入「待输入」。当前活动、待答、待实施 Plan 和 Goal 仍参与裁决。
3. Codex 定向回读记录请求与回包的毫秒时刻。事件保留原始精度。同一来源内按成员、Turn ID 和原生顺序排序。秒级区间与毫秒点重叠时，回读时钟只用于排除发得过早的请求。不同 Turn 的时序还不明确时，定向读最近两轮。源代次、成员或轮次发生变化时丢弃迟到证据。
4. 现场核得 74 条「待继续」，其中 65 条中断、4 条失败、5 条 Goal 暂停或受阻。71 条旧轮早于 128 小时动态窗。恢复归档后，确实可继续的旧任务仍按原可见性要求入组。暂停 Goal 已确认但主轮待核验时保留分组，只有同一根的最新 Turn 和当前 Goal 均核实后才启用继续。起止时刻缺失时可用精确 Turn 身份核实。[可见性约定](../../requirements/task-recovery-visibility-raw-002.md#L15)
5. 源码和随包各通过 368 项生命周期检查，107 组镜像一致，继续资格与归档恢复的定向 Kernel 用例 10 项通过。18:58:19.148 的 V7 本地构建已回读。重载前宿主 #98 来自 16:23 旧包，Main 隐藏、Float 折叠。[构建记录](../../PROJECT_STATUS.md#attached-side-build-261124)

<a id="attached-side-live-261125"></a>

### 11 月 25 日重载后脚本核验

1. 08:57:45.402 握手确认加载 11 月 24 日 18:58:19.148 的 V7。Main 第 1 代对 #18 确认可见角标为进行中 5、待输入 1、完成未读 0，与包一致。Float 第 3 代对 #17 确认两个目标根卡均在进行中组。#18 的 Float 第 7 代只有后台应用回执，双端同包可见仍待确认。任务、分组和回执均取自[实时脚本](../../../../scripts/read-eypc-task-state.mjs#L1)。
2. #18 的 CT 根卡和 08:55:28 主轮均为进行中。人工 SideChat 11 月 24 日 18:55:06 的已完成、已读状态已入组，原生已发布 Turn 与最新完成轮一致。18:04:45 的旧机器子轮显示中断，委派已关闭。11 月 25 日 08:59:38 开启的新机器子轮是剩余偏差。原生委派开放，09:09 仍活动，插件只取得库存中断值，缺少终态与活动证据，成员为未知。
3. 模型路由的 08:55:50 新执行轮于 09:09 仍有原生活动。#18 为进行中，`planReady=false`。本包的 1 条待输入来自其他任务。
4. #18 有 74 条待继续，65 条主轮中断、4 条失败、5 条主轮完成且 Goal 暂停或受阻。按包内结束时刻，73 条早于 128 小时动态窗。`continueTask` 为真的有 73 条，包含上述 5 条 Goal。唯一禁用项的主轮中断，子成员状态未知，整组仍在核验。Codex 来源同时为 `degraded`。
5. 09:12:25 复读 #21，两个根仍在进行中，CT 新机器子轮仍为未知，模型路由 `planReady=false`。待继续仍为 74 条，其中 73 条可继续。该包的角标为进行中 4、待输入 1、完成未读 1。Main 第 1 代隐藏，Float 第 7 代折叠，仍缺同包可见回执。

<a id="machine-side-live-recovery-261125"></a>

### 11 月 25 日机器子轮运行续修

1. CT 子轮于 08:59:38.916 开始，09:00 的成员监听看见文件变化，但普通原生列表未变，未触发子成员发现。09:05:47 入组时，独立 App Server 给出无结束时间的 `interrupted`，成员监听当时只接收结束。用同一轮的结构化边界回放，09:05 和 09:09 都能读到运行证据，09:16 才读到完成。这个样本的秒级库存起点与毫秒级文件起点属于同一 Turn。
2. 未知会话日志的创建事件会触发已有库存补读。原生身份和父子关系确认后，新机器成员接入现有运行证据监听。相同 Turn 有当前写入进程，或有本次读取后的同轮新增活动，才接纳为运行。旧回包、待答、确认终态及父子关系换代仍按现有门禁拦截。进程退出后定向读该成员的 Turn，继续由 V7 统一归组。[成员发现触发](../../../../preload/index.js#L8577) · [同轮运行与结束接纳](../../../../preload/index.js#L10548)
3. 10:27 脚本读旧宿主 #40，待继续仍为 74 条，73 条可继续。唯一禁用项的人工子对话在原生索引中存在，历史文件缺失，尚无完整空历史回执。模型路由的新执行轮已完成，`planReady=false`。
4. 新 V7 已通过前置 `closeout` 和预加载镜像核验。同一构建回放涵盖未知成员唤醒、秒／毫秒同轮、旧结束、待答、原生接管和进程退出。新版实载与同包双端可见待统一脚本核对。[构建身份](../../PROJECT_STATUS.md#machine-side-live-build-261125)

<a id="native-spawn-and-unread-recovery-261125"></a>

### 11 月 25 日机器成员补收与原生清读

1. 10:36:19 已实载 10:26:53.679 版。#10 至 #11 核到 CT 主轮从运行转为完成，随后原生索引显示 CT 与「网络诊断脚本规则」为同一会话的两个标题。11 月 24 日 14:53:54 已完成的普通机器子轮有精确父关系，委派已关闭且子轮未归档。按旧发现条件重放，该成员在 48 小时范围内排第 33，超出全局 24 个回读候选。#17 的根组已收五条子轮，Kernel 的八条摘要上限仍有余量。
2. 在原有近期文件集合内，用原生 spawn 边找回候选上限外已连接到库存根的普通机器成员，分批校验后按精确父关系进行定向回读。现有无关系探测仍有独立预算。对现场缺失成员的原生回读已确认父关系、机器来源和 `completed`。回放覆盖嵌套父链、归档排除、原生与回读换父冲突及失效作用域。[原生关系回读](../../../../preload/codex/subagent-discovery.cjs#L300) · [回放](../../../../scripts/check-companion-lifecycles.mjs#L602)
3. 两条截图未知分别核到主轮完成和人工 Side 缺终态。首包核验的 Side 有可识别的旧中断。库存完整空页时，现在用同一份稳定日志确认其中断，沿用原有 Goal、活动和待答门禁，并由 V7 保留历史结果。BOT 迁移的 Side 缺 Turn 标识和起点，仍待核验。[历史中断恢复](../../../../preload/index.js#L11596)
4. 10:49:45 和 10:50:20 两次未读快捷跳转均派发成功，Codex 已到前台。断开实时读态通路时，#23 仍按旧 JSON 将两条保留在未读组。两次独立只读采样均确认当前 Desktop SQLite 已清读。库存首读、文件监听和跳转后的目标回读已共用 SQLite 读源，沿用账号、本地执行宿主和完成实例校验。[共享读源](../../../../preload/codex/desktop-unread-evidence.cjs#L53) · [目标读执](../../../../preload/codex/desktop-open-observation.cjs#L217)
5. 11:13:43.279 版的 `closeout`、源码与随包回放通过。当前统一脚本 #29 仍来自 10:26:53.679 版。新包实载、对应成员状态和 Main／Float 同包可见回执待验证。[构建身份](../../PROJECT_STATUS.md#native-spawn-and-unread-build-261125)

<a id="astra-p1-followup-261125"></a>

### 11 月 25 日 Astra P1 续修

1. 机器成员发现覆盖前 24 个候选和已经核实的原生委派成员。SQLite 或成员定向读暂时失败时，保留同父的已核关系。换父须重新配对，归档和确认移除后退出旧根。回放覆盖第 33 条、嵌套、两类读取失败、文件时间未变时换父和原生归档。[成员发现](../../../../preload/codex/subagent-discovery.cjs#L367) · [关系回放](../../../../scripts/check-companion-lifecycles.mjs#L602)
2. 快捷跳转后单独发起 SQLite 回读，按账号、本机执行宿主、连接代次、库文件和完成实例判定回执。旧查询在发布前核对代次和活动证据。读态通知只有携带匹配的原生 Turn 身份时，才可覆盖该人工 Side 的同轮持久读执。回放覆盖派发前查询、换代、同路径换库和换账号。[读取保护](../../../../preload/index.js#L5204) · [SQLite 回放](../../../../scripts/check-companion-lifecycles.mjs#L790)
3. 日志终态、待答和 Plan 执行按所属 Turn 结算。热态定向读取最近两轮。不同 Turn 同秒无法排序时保留待核验。截断日志的同轮中断仍可用当前原生 Turn 补证。回放覆盖旧中断迟到、旧终态遇到新活动、同秒异轮和异轮文件事件。[轮次回放](../../../../scripts/check-companion-lifecycles.mjs#L930)
4. 13:41:25.394 版通过 `closeout`，源码与随包门禁通过。重载后用统一实时脚本确认产物身份和首个完整包，再核 CT 的机器与人工成员、一次实际快捷清读、模型路由 Plan、待继续资格，以及 Main 和 Float 的同包可见回执。[本轮产物](../../PROJECT_STATUS.md#astra-p1-build-261125)
5. 13:45:10 回读的 #80 仍来自 10:26:53.679 版。待继续 74 条，73 条具备继续资格，余下一条主轮中断、子轮待核验。Main 第 1 代已收包、隐藏，Float 第 3 代已应用、折叠。三分钟监听尚未收到候选版握手。[实时脚本](../../../../scripts/read-eypc-task-state.mjs#L1)

6. 13:47:01.010 握手匹配 13:41:25.394 版，#2 为 1,308 个根的首个完整包。#11 的 CT 根卡与主轮已完成、已读。该组收齐 7 个机器成员与 1 个人工 Side，包含 11 月 24 日 14:53:54.550 完成的原漏收机器子轮、18:04:45.028 中断的已关闭子轮，以及 18:55:06.471 完成且同轮读执已清的人工 Side。
7. #11 的模型路由根已完成未读，`planReady=false`。原生 13:39:12.972 开启默认轮，13:47:11.950 完成，未读回执与该轮相符。74 条待继续中 73 条有继续资格，包含 5 条主轮完成且 Goal 暂停或受阻的任务。余下一条主轮中断、子轮待核验。
8. #11 的 Main 第 1 代回执为已收包、隐藏，Float 第 3 代为已应用、折叠。包内角标为进行中 0、待输入 0、完成未读 2。双端可见和新版实触清读仍待回执。

<a id="astra-p1-rollout-tail-261125"></a>

### 11 月 25 日主轮运行证据续修

1. #11 的两个未知根在原生均有同轮运行证据。开轮分别为 13:39:06.847 和 13:47:08.180，13:53 仍有进展且两条文件均有 Codex 的写入句柄。随包的日志尾解析器把前一轮保留为完成，因为尾部有其结束、缺其起点，导致有明确时间的新开轮也被判为不可排序。
2. 日志尾缺旧轮起点时，已识别旧轮的结束精度可给新开轮定序。时间区间须明确分开，同秒重叠或更早的开轮仍待核验，轮次身份、写入证据和终态门禁继续生效。两条现场的结构化事件回放均接纳当前轮为运行，生命周期门禁同时覆盖随后完成。[日志轮次裁决](../../../../preload/codex/rollout-runtime-state.cjs#L68)
3. 13:56:02.662 版通过 `closeout`，运行状态模块的源码、`public` 与 `dist` 一致。待重载确认主轮未知已消除，并补核一次实际快捷清读和 Main／Float 同包可见。CT、Plan 和继续资格用同一包复核。[本轮产物](../../PROJECT_STATUS.md#astra-p1-rollout-tail-build-261125)

<a id="astra-p1-rollout-tail-live-261125"></a>

#### 13:56 版实载核验

1. 14:06:53.985 的握手匹配 13:56:02.662 的 V7，14:07:52.807 取得 1,308 个根的首个完整包 #2。#9 两条目标主轮均为进行中。13:39:06.847 的原轮仍有原生活动，13:47:08.180 的旧轮于 14:00:29.887 完成，同根的 14:06:58.228 新轮仍在运行。另一个未知根是 11 月 23 日主轮已完成的 BOT 迁移，人工 Side 原生索引仍有挂接，缺可核的轮次记录。
2. #9 的 CT 主轮已完成、已读。与原生挂接逐条对照齐 7 个机器成员和 1 个人工 Side，原漏收的 14:53:54.550 完成子轮在组内，18:04:45.028 的关闭子轮保留中断。模型路由当前默认轮已完成，原生同轮仍未读，V7 的 `planReady=false`。
3. #9 有 74 条待继续，73 条具备资格，5 条主轮完成且 Goal 暂停或受阻均可继续。唯一禁用项的主轮中断，子轮待核验。
4. 14:08:54.956，Float 第 3 代回报 #9 的 16 条可见行，相位、分组与图钉均匹配，包含两个目标的进行中行。Main 第 1 代已收 #9，展示回执为隐藏。未读专键的实际派发及同轮清读、Main 和 Float 的同包可见仍待回执。[实时脚本](../../../../scripts/read-eypc-task-state.mjs#L1)

5. 14:10:44.216 发布 #10，两个目标主轮、CT、Plan 状态和 73/74 继续资格均保持一致。Main 第 1 代已收包且隐藏，Float 第 3 代已应用且折叠。监听至 14:12:26.325，未收到新版未读专键派发或 Main 可见回执。

<a id="native-startup-latency-261125"></a>

### 11 月 25 日新会话入包延迟

1. 14:33:09.420 活动会话文件通知唤醒库存，原生于 14:33:09.442 开轮。存档列表在 69 毫秒内返回，活动列表耗时 28.822 秒且缺该会话。14:34:43.804 再次唤醒后，下一次活动列表耗时 28.840 秒并找到目标。14:35:15.401 在 #24 首次发布运行，距开轮 125.959 秒。同期已有库存的四个会话开轮至发包为 305–866 毫秒。该样本主轮完成证据约 262 毫秒入核，随后真实机器子轮结束约 250 毫秒发包。
2. #53 的 Main 收包为 89 毫秒，Float 应用为 157 毫秒。Main 隐藏、Float 折叠，双端同包可见仍待回执。14:24:23 的快捷键样本收到原生清读确认，约 0.98 秒发包并退出未读组。
3. 同一个 0.171.0 App Server 对照活动清单，索引分页 74 毫秒返回 1,483 条，默认分页 30.321 秒返回 1,481 条。目标在采样期间曾改名，后续按原生 ID 复核时，两种入口均可找到该会话。精确元数据读取约 1 毫秒。受限探针上的 0.169.0、0.171.0 与桌面内嵌版均可复现索引分页快于默认扫描。当前桌面版为 26.1120.41243，旧 Desktop IPC 拒绝连接在 26.1117.31558 已出现，且发生在协议握手前。
4. 变更范围是 Codex 活动库存的热态读取与精确文件目标补读。冷启动、显式校验和索引覆盖不足使用原生完整查询。文件通知只提供候选身份，按活动文件、原生来源与归档证据确认成员，再进入现有轮次及 V7 归约。选择既有库存生命周期门禁和统一实时脚本。核对索引不全的回退、首轮漏收、晚回包防护、归档、机器和人工 Side 的成员边界。Plan、读态、继续资格、Main 和 Float 复用同包合同。[原状态同步范围](raw-requirement.md#raw-001--状态流结构兼容与功能保留) · [同包验收](../../../rules/project-runtime.md#companion-task-count-acceptance)
5. 另一条未知根的主轮和两条机器成员均已完成。人工 Side 的定向原生轮次页完整为空，裸路径对应的 `.jsonl.zst` 仍在，帧声明长度与原生历史游标同为 26,889 字节。空 Side 核验增加压缩表示支持，仍要求同父、同 ID、完整空页、文件版本一致，以及无轮次、待答和 Plan 证据。裸文件恢复后唤醒首轮读取。回放检查错误身份、旧回包、分页不全、文件替换及已有开轮。
6. 15:18:19.049 的 V7 通过 `closeout`，源码、镜像、产物身份和构建输入相符。随包门禁通过同代归档冲突回退、索引迟写再唤醒、新父与人工 Side 同轮补读及压缩空历史回放。压缩读取在支持 Zstandard 的 Node 走内置解码，较旧 macOS 宿主可用本机 `zstd`。缺少解码能力时该成员仍待核验。[产物](../../PROJECT_STATUS.md#native-startup-latency-build-261125) · [库存与补读回放](../../../../scripts/check-companion-lifecycles.mjs#L1372) · [压缩空历史回放](../../../../scripts/check-companion-lifecycles.mjs#L1614)
7. 构建后实时脚本仍读到 13:56 版。#99 中 CT 主轮已完成，收齐 7 个机器成员与 1 个人工 Side。模型路由新轮已完成，`planReady=false`。待继续 74 条，73 条可继续。该包 Main 第 1 代收包 104 毫秒、隐藏，Float 第 3 代应用 209 毫秒、折叠。候选版的实载、开轮入包耗时、压缩 Side 恢复及双端同包可见待复验。

<a id="astra-state-convergence-261125"></a>

### 11 月 25 日 Astra 五项实施与验收

1. 首个完整包要求当前来源的活动清单已完整读取并成功投影。索引末页可以提供局部成员。已有完整基线时，后续覆盖不足或读取失败保留已核成员，来源显示降级。复用预检缓存时也启动库存监听。首包暂存事实在完整基线提交时按成员与证据通道重放。[首包裁决](../../../../preload/companion/task-kernel.cjs#L620) · [预检监听](../../../../preload/index.js#L13311)
2. 热态按原生 ID 合并补读，必要时沿直接父级找齐根和子成员。无 ID 的 WAL 唤醒在读取在途或对账冷却时保留后继。读取前后核来源、成员、父链和文件身份。换父同批撤销旧成员边并接纳新边，归档撤指定成员。Main 只用已入 V7 包的局部元数据补全任务，完整库存仍负责缺席判定。[无 ID 对账](../../../../preload/index.js#L8680) · [定向与换父](../../../../preload/index.js#L11904)
3. 原生清读回执必须匹配当前成员的完成轮次或该完成实例的读态版本。缺少匹配信息时触发受当前实例保护的回读。旧版 Goal 查询明确返回 `-32601` 时，已核实的主轮中断或失败可以继续。超时、畸形回包及成员待核验仍阻止执行。[清读接纳](../../../../preload/codex/desktop-unread-evidence.cjs#L808) · [继续资格说明](../../../../src/help/guides/codex.md#L242)
4. 统一脚本的 `--check-transitions` 对照独立预期清单。按匿名成员和 Turn 匹配 `codexMembers`，可以验 Plan、未读和继续资格。传入同一事件的首帧与准入时刻时，分别计算各段 P95。Main 与 Float 各按同宿主、同包及当前窗代核收包、应用和可见。22 条预期只有 20 条按时入包的回放判为失败，即使已观测样本的 P95 达标。缺失证据的阶段保留待核验。[脚本对账入口](../../../../scripts/read-eypc-task-state.mjs#L355) · [项目验收规则](../../../rules/project-runtime.md#companion-task-count-acceptance)
5. 17:04:35.543 V7 通过前置 `closeout`，107 组源码、镜像和随包文件一致。源码与随包的 475 项生命周期检查及 45 项原生未读检查通过。定向回放核过首包覆盖、慢库存旁路、静默 WAL、嵌套父边换代、归档、同秒异轮、旧清读、Plan 和继续资格。原生未读扩展套件有三项突变检查在 `4a380a6` 同样失败。[当前产物](../../PROJECT_STATUS.md#astra-state-convergence-build-261125)
6. 构建后脚本仍读到 13:56:02.662 版。旧版完整包 #213 有 74 条待继续，73 条具备资格。Main 第 1 代收到该包并报隐藏，Float 第 3 代已应用。17:04 版的宿主握手、CT 成员、实际快捷清读、Plan 状态、继续资格、冷启动时延和双端可见回执待重载后核验。
7. Git 交付 `0264b56`。该提交说明误用了旧批次文字。真实范围是本节五项与已构建的配套镜像。现行核验仍以本节 475 项生命周期检查为准。

<a id="partial-inventory-live-member-261125"></a>

### 11 月 25 日 局部库存下的活动和未读

1. 17:43:05.828，uTools 实载 17:04 版。17:47:34 和 17:49:43 的两个根轮在原生历史均已完成，持久读执的待阅轮与已发布轮均指向各自完成的 Turn。Host 同时记录了终态和未读。后续多次脚本回读仍是 #5，`h:b40ff56ff808cdc3` 保留上一轮已读结果，`h:0afd962e99f55fb2` 保留同轮运行。诊断记录显示两条事实进入 V7 暂存。
2. 两次 Codex 冷库存都只有局部覆盖，完整缓存门禁把已准入成员的状态也扣在暂存队列。现在已准入成员按自身证据更新，成功的局部读只重放本次核实成员的事实。读失败保留暂存。待核成员和未确认父边继续等待各自证据，整源完整标记和缺席撤边继续依赖完整覆盖。局部库存可继续响应原生补读唤醒。[实时准入](../../../../preload/index.js#L16648) · [局部重放](../../../../preload/companion/task-kernel.cjs#L3091)
3. Desktop IPC 首次连接被拒，现场未找到该 socket 的监听进程。App Server 活动和持久未读仍有独立接收证据。18:02:39.520 构建通过 `closeout`，回放覆盖同轮完成未读、后到的旧活动、确证清读、下一轮启动及局部覆盖保留。新版实载和两个样本的同包展示待统一脚本复验。[生命周期门禁](../../../../scripts/check-companion-lifecycles.mjs#L2629) · [构建身份](../../PROJECT_STATUS.md#partial-inventory-live-build-261125)

<a id="native-plan-request-parity-261125"></a>

### 11 月 25 日 Codex Plan 状态对齐

1. 本机 Codex Desktop 为 `26.1120.41243`。安装包在完成轮有有效 Plan 内容时生成同轮实施确认条目和请求。11 月 23 日发布的 `26.1120` 更新说明未记录移除。仅有 Plan 产物时，完成轮按原生读态归组，方案及动作资格保留。[当前需求](../../requirements/task-recovery-actions-raw-001.md#codex-native-plan-request-261125)
2. 涉及主轮和 Side 的相位、待输入角标及快捷入口、成员摘要和 Plan 暂停恢复提示。仅有方案的 Side 仍可确认完成。匹配同轮证据的历史中断可退出根卡归并。真实提问、审批、当前运行、继续资格、原生清读及写前复核沿现行规则。
3. Desktop 的 `planImplementation` 条目按成员、Turn 和请求身份接纳。与原生请求共用身份和首次序号。条目明确完成或后继轮顺序确认后关闭原实例。顺序冲突时保留等待，暂缓实施。主子归组、角标和快捷入口消费同一 V7 结果。[原生请求投影](../../../../preload/codex/desktop-request-projection.cjs#L844) · [根卡归并](../../../../preload/companion/task-kernel.cjs#L2086)
4. 18:33:53.488 的 V7 含本次 Plan 与 18:02 局部库存修复。`closeout`、107 组镜像和当前输入身份一致。随包生命周期门禁通过。Plan 与动作定向筛选 43 项通过。Desktop 实施条目 18 项回放通过，包括同刻异轮和迟到旧请求。扩展 Desktop、Bridge 与 V7 观察套件仍有基线可复现的失败，五条 Bridge 写前保护用例停在基线初始断言。[构建身份](../../PROJECT_STATUS.md#native-plan-request-build-261125) · [Desktop 回放](../../../../tests/platform/codexAsyncQuestions.test.ts#L70) · [V7 回放](../../../../scripts/check-companion-lifecycles.mjs#L3204)
5. 构建后统一脚本仍读到 17:04:35.543 的已加载宿主。#6 库存未完整，显示 74 条待继续，包内 74 条有继续资格。Main 第 1 代收到并隐藏，Float 第 3 代应用并折叠，两个回执均为 #6。新版加载、真实 Plan 确认与解除、未读和运行纠偏，以及 Main、Float 同包可见待核。[统一实时脚本](../../../../scripts/read-eypc-task-state.mjs#L1)

<a id="targeted-membership-partial-inventory-261125"></a>

### 11 月 25 日定向补读入包

1. 17:04 版的同一根在原生 18:31:44.665 结束新 Turn，持久读执匹配该 Turn 并标为未读。18:31:45.591 宿主观察到终态，45.604 观察到未读。统一实时脚本仍返回 18:04:35 发布的 #6 和该根 17:43 的运行轮。两次库存在列表阶段耗费 28.498 和 28.913 秒，结果均为局部。该宿主记下 66 次增量暂存。#6 的 Main 收包和 Float 应用分别距发包 13、66 毫秒，表面分别隐藏、折叠。[统一实时脚本](../../../../scripts/read-eypc-task-state.mjs#L1)
2. 18:33 版已放开部分库存下已有成员的活动和读态。新增成员仍有一处入包断点。定向补读已在原生接口核实成员及父链，但其 `forcePrivateEvidence` 只跨过去重。该成员缺少 V7 检查点便进入暂存，补读日志此时仍记为 `admitted`。把定向补读产物送入局部库存的 V7 回放，可复现新根与其未读均未入包。
3. 定向补读现在携带经当前来源、父链和文件护栏核过的成员键及精确父边。新成员与其暂存证据一并结算。无关成员的库存代次推进后，当前基线仍可为已核目标重放其证据，轮次与读态继续按各自的成员证据裁决。换父在同一增量撤销旧键、提交新边。V7 有成员检查点后才记 `admitted` 并消耗该候选。库存诊断分别记录列表完整性和未覆盖的旧边数。[原生定向补读](../../../../preload/index.js#L11905) · [入包边界](../../../../preload/index.js#L16563) · [内核成员重放](../../../../preload/companion/task-kernel.cjs#L2857)
4. 两组定向回放共 32 个检查点通过，覆盖中间父边失效、已核成员完成与清读、定向入包并重放、其他成员更新库存、无效换父和迟到旧回包。定向场景要求包仍处于局部覆盖。18:54:20.841 的 V7 通过 `closeout`，成功回执与当前输入、产物相符。实载后沿统一脚本复核 CT 成员、Plan、快捷清读、继续资格及 Main、Float 同包可见。[定向读取回放](../../../../scripts/check-companion-lifecycles.mjs#L1795) · [局部入包回放](../../../../scripts/check-companion-lifecycles.mjs#L2771) · [构建身份](../../PROJECT_STATUS.md#targeted-membership-build-261125)

<a id="cold-inventory-retry-261125"></a>

### 11 月 25 日 冷库存与归档交错

1. 21:04:08.523，uTools 实载 20:57:50.668 的 V7，与 18:54 版的 Host、Renderer 内容标识相同。#4 已接纳定向补读。冷名单读取耗时约 30 秒，记录一次 `side-relationship-changed` 重试。21:05:16 的库存失败为 `protocol-error`，匿名诊断归在库存投影，现场未定位到第二次失败的具体分支。
2. 21:21:30.735 的 #46 仍只有 19 个 Codex 根，Codex 和 Orca 来源均不可用。CT 组只有进行中的主轮。模型路由候选 Side 的完成时间与原生记录吻合，根卡无 Plan 待办，任务身份仍待精确配对。包内无「待继续」或待输入，且缺首个完整包。Main 第 1 代收到同包并记录隐藏，Float 第 3 代应用同包并记录折叠。[统一实时脚本](../../../../scripts/read-eypc-task-state.mjs#L1)
3. 原库存先锁定父子关系代次，再等待慢名单。期间新增已核父边会触发整次重读。修复将父边采样放到名单返回后。仅父边变化时复用同源名单并重投影一次。来源或归档改变须重新取名单。归档代次同时约束名单缓存与已投影库存，提交护栏通过后才确认归档或释放已恢复成员的标记。[库存读取与提交](../../../../preload/index.js#L12668)
4. 21:18:25.834 的 V7 通过 `closeout` 及随包生命周期门禁。回放覆盖慢名单期间新增父边、投影期间换父、第二次冲突安排补读、来源变化、在途归档、旧名单无法恢复已归档成员，以及提交后才确认恢复的 Side。构建输入、身份及预加载镜像匹配。新版实载及 Codex 库存覆盖待脚本复验，随后继续核对 CT 成员、模型路由 Plan、快捷清读、继续资格与两端同包可见。[生命周期回放](../../../../scripts/check-companion-lifecycles.mjs#L1682) · [构建身份](../../PROJECT_STATUS.md#cold-inventory-retry-build-261125)
5. 21:25:18.851 实载相同内容的 21:24:22.929 版。首次大包进入 1,312 个根。首次完整原生活动名单耗时 37.380 秒，带该名单的库存投影距握手 45.445 秒。该次投影仍缺 3 条旧子关系，Codex 为降级，Orca 不可用。[统一实时脚本](../../../../scripts/read-eypc-task-state.mjs#L1)

<a id="rollout-file-watch-latency-261125"></a>

### 11 月 25 日 热态轮次更新延迟

1. 21:24 版的三个新主轮在 #48、#56、#63 首次入包，距原生开轮分别为 1,048、1,025、1,001 毫秒。#91 发包后 Main 73 毫秒收包，Float 231 毫秒应用。Main 隐藏，Float 折叠。三次开轮没有配对的 App Server 通知。旧日志未区分目录、轮询和写者探针触发。
2. 对当前会话的精确文件做 12 秒只读对照。文件监听捕获 8 次变化，目录监听为 0。与 stat 轮询配对的 4 次变化，文件通知早 160–985 毫秒。macOS 为已归属且近期活动的文件预挂直接监听，确认实际变化后更新监听优先级，最多保留 64 个。保留目录和 1 秒 stat 兜底，仍通过同一成员与轮次裁决入口。文件替换、监听报错和成员退出有回放。[文件监听](../../../../preload/index.js#L11443) · [生命周期回放](../../../../scripts/check-companion-lifecycles.mjs#L1957)
3. 21:39:47.623 的 V7 通过 `closeout`，源码、镜像及产物身份相符。当前实载仍是 21:24 版。热态开轮和终态时延待在新实例的同成员、同轮及同包上复测。旧实例的常规全名单扫查仍耗时约 29 秒，旧边缺证与名单覆盖继续按各自证据核验。[构建身份](../../PROJECT_STATUS.md#rollout-file-watch-build-261125)
4. 22:16 版重载后，已入 #2 的成员于 22:17:10.322 开新轮。宿主在 22:17:11.296 首次记录同轮活动，22:17:11.303 的 #36 发布「进行中」。开轮距活动证据为 974 毫秒，证据距发包为 7 毫秒。当前诊断没有记录本次采集由文件直听、轮询还是其他入口触发。一条实测无法核定 P95。[同版 Question 样本](#native-question-card-261125)

<a id="native-question-card-261125"></a>

### 11 月 25 日 Codex 最终回复的 Question 卡

1. 原生样本在 21:38:56.039 开轮，21:44:30.619 完成。桌面版 `26.1120.41243` 从该轮最终回复的结构化 Question 生成输入卡。原生轮状态仍是 `completed`。21:24 版 V7 #130 把同一成员 `h:dbbca4430c29bd07` 归为已完成，Main 收包后隐藏，Float 应用后折叠。
2. 复用现有有界轮次历史读取，在匹配 `item_completed` 与 `task_complete` 后确认当前成员的 Question。V7 在完成证据之外接收该成员的独立待答实例。原生工具请求集为空时保留当前 Question，确认后继 Turn 后关闭原实例。回放覆盖未完成轮、普通问句、代码示例、同秒异轮、迟到旧卡及旧工具证据。[轮次证据](../../../../preload/codex/rollout-evidence.cjs) · [交互投影](../../../../preload/codex/desktop-request-projection.cjs)
3. 问题正文和选项不进入 V7 或诊断。桌面端点 X 只更新渲染进程内存，当前 App Server 和持久来源无对应回执。回复开启后继轮次时有轮次证据。实载和同包回执待新版加载后复核。[当前需求](../../requirements/task-recovery-actions-raw-001.md#codex-native-question-card-261125)
4. 22:12:11.007 的 V7 通过 `closeout`，生命周期 562 项、原生状态保全 47 项通过，107 组预加载镜像一致。包内解析器从真实样本的有界记录恢复 Question，和原生完成轮的身份一致。构建后统一脚本仍见 21:24 版，#167 同一成员为已完成，Main 隐藏、Float 折叠。[构建身份](../../PROJECT_STATUS.md#native-question-card-build-261125)
5. 22:16:38.788，统一脚本确认 uTools 实载 22:16:18.380 生成的同内容 V7。Host、Renderer、源码输入和 107 组镜像与 22:12 成功构建相符。22:16 产物有独立生成时间，成功回执仍记录 22:12。该宿主的 #2 于 22:16:42.376 将目标成员归为「待输入」，22:17:11.303 的 #36 随原生后继轮切为「进行中」。原生记录表明后继轮由 composer 发起，未核到匹配 Question 的答复标识。[统一实时脚本](../../../../scripts/read-eypc-task-state.mjs#L1)
6. Main 第 1 代与 Float 第 3 代都收到 #2、#36。Main 隐藏，Float 对 #2 报行不可用、对 #36 报折叠。#43 的同包可见行证实目标在「进行中」组，原生图钉相符。同包 Main 仍隐藏。Main 角标和 Question 当时的可见行仍待核验。[回执契约](../../../rules/project-runtime.md#companion-task-count-acceptance)
7. 后继轮于 22:17:10.322 开启。#36 与 #67 是该轮的两次在场：#36 于 22:17:11.303 发布「进行中」；#67 于 22:27:18.042 仍属宿主 `12cab8641680ff5a8ec7addffbff0eca`，有 1,313 个根，尚无首个完整包，Codex 降级，Orca 不可用。角标为进行中 5、待输入 0、完成未读 2，未知 1。待继续 74 条且均具备继续资格。Question 后继轮仍进行中，`planReady=false`。Main 第 1 代收该包并隐藏，Float 第 3 代应用同包并折叠。同包可见、触发渠道、P95、Question 答复标记和点 X 仍待核验。
8. 22:28:07.105 只记首轮 CLI 构建：`closeout` 回执为 `rebuilt`、`build-passed`、退出 0。Host 与 Renderer 仍是 `host-1cba7a032dd778b17e3d` / `renderer-d21ced80ac84d428030c`，builtAt `2026-11-25T14:28:07.105Z`。该轮 CLI 未改变宿主或界面资产内容。磁盘、`public` 和成功缓存的身份与该次构建输入一致。实载仍是 22:16:18.380。一次实载核对耗时 68 毫秒，结果 `same-content`；同轮另测空端点 `unverified`、非法组合分别退出 1、2。用户未再次重载。此条只保留首轮 CLI 实测。[实载核对](../../../rules/project-runtime.md#loaded-core-version-check)
9. 22:33:53.864 为当前产物。`closeout` 回执为 `rebuilt`、`build-passed`、退出 0。身份仍是 `V7` / `host-1cba7a032dd778b17e3d` / `renderer-d21ced80ac84d428030c`，builtAt `2026-11-25T14:33:53.864Z`。更新已审摘要后，静态未读通路通过，提交基线 107 对通过；固定摘要落后于 `0264b56` 的失败已消除。构建面止于该门禁和本次构建。uTools 仍实载 22:16:18.380。同包可见、触发渠道、P95、Question 答复标记、点 X 和快捷同实例清读仍待核验。[原生读态基线](../../261105/codex-unread-linkage/task-card.md#native-read-baseline-261125)
10. 22:35:23.160 的 #85 仍是同宿主局部包。待继续 74 条且均具备继续资格。Main 第 1 代收包并隐藏，Float 第 3 代应用同包并折叠。以 22:17:10.322 开轮配对的 Question 样本现为完成未读，`planReady=false`。对照原生只读 App Server 轮次时间与 V7 `codexMembers`：CT 主轮在包内运行，15 个 Side，SQLite 当前直接挂接数也是 15。模型路由两条同名 Side 分别为完成与运行，其 V7 根为进行中且无待实施 Plan。独立 App Server 对仍运行的两条返回无结束时间的 `interrupted`，不能据此确认终态。

<a id="native-pin-batches-261124"></a>

## 11 月 24 日置顶同步续修

| 序号 | 批次 | 交付与检查 | 进度 |
| --- | --- | --- | --- |
| 1 | B14 · 原生置顶 | 原生分区独立读取、覆盖与版本裁决、写回确认和批量恢复。 | 16:23 构建实载后，原生置顶和移回 `Tep` 至 Float 可见分别在 3.671 秒和 5.783 秒内。真实 App Server 隔离验证覆盖 29 条归档恢复、旧回包、清空、重排和本地置顶叠加，库存延迟提交时于 1.31 秒内发出 V7 更新。 |
| 2 | B15 · 同包可见与快捷 | 匿名快照、Main 实际角标、Float 实际行相位和图钉。沿用 V7 的主子、分组和快捷规则。 | F1 已通过同包脚本对账。#92 的 Main 角标和展开 Float 的进行中行、原生图钉均与任务包一致。#21 的待输入专键已有选中、派发及应用前台回执。74 条待继续均有裁决依据，2 条零时刻样本的跨代身份待核。F1 复测和快捷键实触测试按用户决定收口。末个子轮和四来源活动待验。[F1 凭证](status-read-investigation-261116.md#script-display-f1-261124) |
| 3 | B16 · 构建与交付 | `closeout`、镜像、回退整包、候选实载及手测各取回执。 | 16:23:20.442 的续修构建通过，16:43:05.967 实载已核。11 月 23 日旧整包已备份。源码在工作区，现场部分通过，待发布。 |

本轮变更范围以 `3d27bef` 和用户批准的 B14–B16 为准。置顶取证与更新走独立入口，主子状态与继续资格沿现行 Codex 裁决。RAW-205 的来源权限、RAW-215 的相位分组、RAW-188 与 RAW-222 的专用轮次和通用循环是验收基线。消费者包括 Host 增量与库存入口、Main、Float、角标及快捷派发。

1. 旧链路已收到置顶变化，但发布等待活动／归档预读、Turn、Goal 和库存投影。11 月 24 日两次移入 `Tep` 后的旧图钉分别约 34 秒、43 秒才消失。本次分区观察器独立读取，在 V7 用来源代次、读取序号和成员实例提交。库存继续负责成员与上下文。归档后恢复的根须由新的成员实例重新确认。项目动作指纹排除独立的任务置顶，项目写前仍核对原文件及事务字段。[独立取证设计](v7-state-redesign-plan.md#native-pin-evidence-261124)
2. 回放覆盖分区完整与部分失败、空清单、原生重排、同代保留、成员移除后重入、同目标正反写入、写回后迟到的分区结果、Codex 换代拒收，以及其他来源独立结算。使用临时 Codex Home 的 0.171.0 App Server 核实空 `Pinned` 返回完整结束游标，分区目录能确认固定分区。
3. 现有主子裁决和快捷回放随同一构建运行。手测记录原生变化、V7 发包、Main 可见角标和展开 Float 可见行。20 秒宽限、批量恢复、真实末个子轮结束和四来源更新按各自证据登记。2026-11-24 用户结束 F1 复测及快捷键实触相关测试。实键回绕、失格、精确落点和耗时配对按已有凭证记录，后续按用户反馈处理。[分组与现场](status-read-investigation-261116.md#native-pin-baseline-261124)
4. 前置 `closeout` 完整构建通过。源码和随包各通过 40 个核心状态场景、333 个生命周期检查点与 45 个原生未读检查点。107 组镜像、当前输入和成功回执一致。定向 Vitest 合计 65 条通过。独立读包验证了重叠置顶、Main 三角标、Float 分组和图钉、手动相位及继续资格的匿名输出。单独的 `validate:entry-budget` 在 `3d27bef` 基线已超出登记额度，本轮检查仍报超额。该检查和 `closeout` 各记结果。[版本及加载状态](../../PROJECT_STATUS.md#native-pin-build-261124)
5. 回退副本位于检出内忽略目录 `.codex/build-hook/rollback/host-965a292eb51c05c24c4a_renderer-5633387d2636d50becb4/dist`。备份时与原 `dist` 逐文件一致，包含 Host 和 Renderer。新版握手、原生往返和旧版备份各有记录。[候选包入口](../../../../dist/plugin.json#L1) · [新版现场](status-read-investigation-261116.md#native-pin-live-261124)
6. 续验定位到原生写入会更新 WAL，macOS 目录监听可能漏报既有文件的修改。续修由文件级监听唤醒，目录用于发现数据库和 WAL 的创建及替换。文件变更合并触发原生回读，V7 沿原有成员与版本规则接纳。新宿主已确认文件变更和镜像变化均能驱动原生回读。原有 29 条现场和 Main 可见继续跟踪。[隔离复验](status-read-investigation-261116.md#native-pin-file-watch-261124) · [重载实测](status-read-investigation-261116.md#native-pin-file-watch-live-261124)

<a id="current"></a>

## 当前进度

2026-11-30 的进行中任务漏计修复已通过实样回放与构建，新包实载及同包可见待核。[漏计修复](#codex-native-project-registry-261130)

2026-11-23 续接状态架构重构。范围包括 Codex 原生证据、主子状态裁决、多来源故障隔离，以及消费同包状态的快捷缓存、通用循环和专用轮次。按下列批次记录源码、构建、实载和手测结果。[状态与导航实施约定](v7-state-redesign-plan.md#state-navigation-refactor-261123)

<a id="state-navigation-batches-261123"></a>

| 序号 | 批次 | 实物及依赖 | 进度 |
| --- | --- | --- | --- |
| B10 | 原生证据与来源隔离 | 精确终态接纳共用一处。活动与终态候选各自携带轮次、前后关系和来源范围。过期 Codex 批次局部结算，读取与投影错误保留对应来源可用缓存。 | 2026-11-23 源码与随包门禁通过。已验两个不同精度的同轮、真实后继、旧代拒收及混合来源独立更新。 |
| B11 | 主子状态与动作优先级 | 主待处理、当前子轮活动、历史委派和组活动依据在同一根组归约。任务状态、未读与动作资格随同包更新。 | 2026-11-23 门禁通过。最后一个子轮自然结束和主子交叉待办待实机。 |
| B12 | 快捷缓存与跳转 | 通用步进与锁定目标共用持有环和选中提交。通用最高层和两个专用轮次消费 B11 的同版快照。 | 2026-11-23 实现及整合构建通过。窗口到达和原生清读依真实回执验收。[导航文档](../../261120/eypc-shortcut-optimization/jump-cache-component.md#navigation-refactor-261123) |
| B13 | 构建与四来源手测 | 20:20:52.644 构建通过。原 19:28:54 产物已留独立本地回退副本。 | 2026-11-24 08:05:12.204 确认同版实载。Codex 同轮解除待输入、主轮自然完成和完成未读专用入口已有现场证据。Orca 空库存恢复未通知 Host。双端可见、最后活跃子轮自然完成及其余来源和快捷场景继续验收。[现场回读](status-read-investigation-261116.md#state-navigation-live-261124) |

<a id="state-navigation-release-261123"></a>

本主题 `SPEC-261114-CODEX-STATE-SYNC` 的源码提交为 `9438660225dcb11d50ace8b46d9a9ab0eddffa5d`。2026-11-24 回读确认 `origin/main` 已包含该提交。交付组件为 EyPc uTools Host、Renderer 及随包镜像。20:20:52.644 构建已在本地开发插件实载，B13 部分通过，正式发布待办。快捷按键双端配对按原决定暂停。[产物身份](../../PROJECT_STATUS.md#state-navigation-build-261123) · [现场回读](status-read-investigation-261116.md#state-navigation-live-261124) · [同版手测](#state-navigation-acceptance-261123)

<a id="state-recurrence-review-261123"></a>

### 重复问题与裁决位置

| 序号 | 观察到的偏差 | 故障位置及修复 | 已有验证与待验 |
| --- | --- | --- | --- |
| 1 | 11 月 19 日，真实中断仍显示运行。11 月 20 日至 23 日，另有真实运行轮在重载首包短暂变为中断或未知。 | 独立库存把未结束的历史重建为中断。另一条通路把未确认的活动当作当前轮。B04、B08 和首包续修增加当前 owner、完整轮次和文件写入证据，B10 用同一轮次规则比较活动与终态。 | 已有同轮跨重载运行首包。真实中断与断线后恢复按当前候选重验。[中断现场](status-read-investigation-261116.md#L259) · [长轮首包](#long-turn-reload-repair-261123) |
| 2 | 11 月 20 日，成功完成的根被一个早于主轮的机器中断拖进「待继续」。 | 拓扑关联仍有效，旧委派的终态被纳入当前组。B09 保留成员历史，按完成、委派关系和当前请求覆盖决定旧结果是否参与。B11 在同一次归约中同时结算真实活动与可写动作。 | 有原生结束记录与已应用包。新包需验证旧委派退出时，真实在跑的子轮和当前审批仍能主导组态。[机器中断](#r26) |
| 3 | 11 月 23 日，继续设计 Plan 已开新轮，旧实施请求仍可能占据「待输入」。回复同轮问题后又出现已答仍待输入。 | 两次都涉及当前交互归属。前者按已证实的新 Turn 结束旧实例。后者的回退通路曾用开轮序号 `218` 上报恢复，比待输入 `233` 旧，匹配答复现用新边沿和原实例结算。 | 新 Plan 轮已现场进入运行。原轮精确答复、再提问及并发审批仍核同版。[Plan 旧请求](#continued-plan-request-order-261123) · [同轮答复](#same-turn-input-resume-261123) |
| 4 | 11 月 23 日，原生机器子轮已完成，根和其它子轮也完成，整组仍显示运行。 | 断线时文件监听接纳了机器子轮活动，原路径缺少将其同轮完成提交给 V7 的入口。15:39 版补齐成员完成路径，B10/B11 使成员终态与旧运行及粗粒度组活动在同包归约。 | 16:44 重载后旧组恢复完成，真实新主轮再次进入进行中。运行中子轮自然完成仍待同版验证。[子轮现场与回放](#side-rollout-completion-261123) |
| 5 | 11 月 23 日 19:18，两条主轮已结束，浮窗仍显示运行。 | 独立历史已读到同一 ID 的完成，毫秒开轮与整秒历史被当作新旧轮。局部修复先经 19:28 版回放，B10 把身份匹配后对齐精度的规则扩到主、子、缓存和 V7。 | Float 连续应用包，现场没有逐条拒收日志。故障由同等输入回放定位，实机自然完成待验。[主轮现场与回放](#main-turn-second-completion-261123) |
| 6 | 11 月 23 日，Main 后台时首显证据不足，Float 折叠时仍有应用回执。 | 这是交付观察缺口。12:46 版登记后台和未展示，任务包的收到、应用、真实可见各自记录。 | 后台与折叠回执已现场取得。两端同时可见仍需核对同版包号、角标及任务行。[显示回执](#main-presentation-receipt-261123) |
| 7 | 源码复核发现，过期的 Codex 批次可以拒绝同包的其它来源。 | 该问题在共享提交入口，影响有效切片的分发。B10 在结构通过后逐来源接纳，失败来源保留最后可信缓存。 | 已加入混合来源和预检异常回放。单独记录为可复现的架构缺陷，四来源宿主对照待验。[混合来源门禁](../../../../scripts/check-companion-lifecycles.mjs#L1552) · [预检门禁](../../../../scripts/check-companion-lifecycles.mjs#L1626) |

第 1、3、4、5 项反复出现的共同点是同一成员的轮次或请求需要跨多个入口交接。旧入口把粗状态、采集时间和业务次序混用，后续归组只能消费前面留下的结果。第 2 项是归组层独立的问题，第 6 项是可见回执证据缺口。此次把来源准入、成员事实、整组派生和展示交付的责任落在各自入口。[改造边界](v7-state-redesign-plan.md#state-navigation-refactor-261123)

<a id="state-navigation-acceptance-261123"></a>

### 同版手测

| 序号 | 场景 | 应观察到的结果 |
| --- | --- | --- |
| 1 | 重新接入候选开发包后，观察一组主轮结束、子轮仍在运行，再自然完成。另取真实新主轮及同轮答复。 | Main 计数、展开 Float 入视口行和脚本的当前包号相符。主轮结束后真正在跑的子轮维持进行中，最后一个当前子轮结束后更新根组。匹配答复结束原待输入，新问题或独立审批各自保留。旧终态保持上一轮归属。 |
| 2 | 在 Codex 连接失效或补读时分别观察 Orca、Cursor、Claude Code。 | Orca 的窗格、等待与未读随原生变化。Cursor 当前 Hook 活动压过旧磁盘完成，活动子分支继续维持根运行。Claude Code 会话完成与原生清读独立更新。已有可信切片仍能快捷打开。 |
| 3 | 连按上一／下一，期间让目标退出当前层。分别试待输入、完成未读、无缓存和匹配的原生清读。 | 通用键只走最高非空层，尾目标以派发前资格为准。待输入和完成未读各按原实例结算。无缓存时当次结束。以 `operationId` 核窗口落点和读态回执。配对基准继续按原记录暂停。 |

B01–B03 已在当前工作树实现。11 月 19 日 17:26:01.345 的 V7 已通过架构复核后的完整构建。八条风险各有源码入口、阻断失效条件和实机验收顺序。用户验收仍开放。[本次执行范围](raw-requirement.md#v7-execution) · [复核结果与加载记录](#event-review)

11 月 19 日 20:21:29.637，宿主握手确认加载 19:46:03.890 的 V7。浮窗重建后有 91 个发送至应用回执可配对，中位数 444 毫秒。前序 14:11 构建的冷启动后台 owner 最长排队 789 毫秒，沿用其原样本。R1–R8 的专项场景继续逐项验收。 [前序宿主记录](status-read-investigation-261116.md#L266) · [同版实机验收](status-read-investigation-261116.md#parity-host-acceptance-261119)

独立的已提交镜像检查另有一项既存未读摘要差异。当前 105 组产物逐字节一致，该检查的状态仍为失败。[核对详情](status-read-investigation-261116.md#v7-batches-build)

B04–B06 已落地。11 月 20 日 13:34:00.291 宿主加载与 11 月 19 日 21:49 构建同标识的 V7。R22 在第 5 代浮窗从未知恢复完成。R21 核到跨重载的同一运行 Turn 与库存中断冲突，首发为进行中，真实停态的继续资格待实机。双 Side 交叉审批及主轮中断后从 Codex 清读 Side 已有回放，仍待同组实机。另有已完成 Side 漏查、冷启动补证延迟和机器成员覆盖缺口，见 R23。 [分批进度](#parity-batches) · [R21](#r21) · [R22](#r22) · [R23](#r23) · [同版现场](status-read-investigation-261116.md#v7-live-acceptance-261120)

11 月 20 日 14:58:19.889，B07–B09 的连接降级、置顶与 Side 补证、Plan 热更新和 V7 主停态续修已通过完整构建。14:33 的原包握手和浮窗回执覆盖运行中的置顶、本轮已有 Plan 和新轮退出待输入。R22 在同一旧包仍未知。新包实际加载、旧 IPC 接替及两组受控交互仍待复验。[本轮交付](#event-reopen-parity-build-261120) · [分批进度](#post-update-batches) · [重开现场](status-read-investigation-261116.md#reopen-parity-261120)

2026-11-19 用户授权执行 B04–B06。以原始 S01–S10、11 月 6 日继续与实施规则、已批准的原生一致性方案为依据，调整 Codex 成员活动和终态、V7 整组状态与展示、证据取样及消费者分发。继续仍只针对可核验的原根对话，留存当前请求和 Plan 约束、原生读态资格、共享来源功能及同版分发。验证从 Desktop / App Server 入口经 V7 到根卡、浮窗、快捷键和写前门禁。既有用例中「清读制造待继续」的预期随此决定更新。构建走前置 closeout，现场按宿主握手和同轮次样本回写。[现行继续规则](../../requirements/task-recovery-actions-raw-001.md#L15) · [现有验证映射](../../../knowledge/core-verification-map.json#L87)

<a id="batches"></a>

## 分批计划

三个批次于 2026-11-19 在当前对话实施并完成本地构建。各批次沿用 EyPc 原任务，分别登记源码交付、实机结果与用户接受。[设计分批依据](v7-state-redesign-plan.md#L104)

| 序号 | 批次及产物 | 实施位置与依赖 | 当前进度及下一项 |
| --- | --- | --- | --- |
| <a id="b01"></a>B01 | R1–R4 与已知同轮中断。形成一次成员裁决和同版根任务、动作资格投影。 | Codex Bridge、V7 证据适配、Kernel 及命令入口。以身份、来源版本和完整性保留关闭、取代、新活动的依据。 | 源码与构建已交付。手测同帧换问、跨轮待答、Goal 清除后新建、迟到操作回执及同轮中断。 |
| <a id="b02"></a>B02 | R6 首包接纳与重放、R7 owner 查询恢复、R5 浮窗交付。使每条等待有明确解除证据。 | Host 预检与查询、V7 接纳回执、Float Bridge 与渲染入口。R6 的消费点依赖 B01 的接纳语义。R7 的有界查询、R5 的同窗渲染回执可分别取证。 | 源码与构建已交付。手测冷启动开闭、owner 失败再取证、浮窗收到后拒旧的先后及分段耗时。 |
| <a id="b03"></a>B03 | R8 暂停记录迁移与启动兼容。界定可继续提供状态的任务及必须限制的 Plan 能力。 | 共享启动入口、暂停记录存储、各来源的 Plan 消费方。依赖能可靠界定受影响集合及对现有启动约定的决定。 | 源码与构建已交付。手测已知与未知故障范围、快捷入口可见性、存储恢复和原 Plan 版本。 |

<a id="risk-map"></a>

## 八条风险的验收落点

S 编号来自原需求验收，V 编号来自现场调查。表中给出每项要观察的差异与尚缺的证据。源码推演、构建、宿主应用和用户接受各自记录。[S01–S10](raw-requirement.md#L41) · [V01–V12](status-read-investigation-261116.md#L106)

| 序号 | 批次及原验收项 | 需要观察的事件和结果 | 现有证据与待补项 | 设计与规则 |
| --- | --- | --- | --- | --- |
| <a id="r1"></a>R1 | [B01](#b01) · S05 / V10 | 同一帧撤 Q1、开 Q2 并恢复 active。Q1 关闭，Q2 让该成员继续待输入。 | 同帧以实例区分 Q1、Q2。普通 active 只清粗粒度等待，待验原实例关闭后新问题仍可见。 [恢复运行与实例身份](../../../../preload/codex/desktop-request-projection.cjs#L848) · [V7 交互关闭记录](../../../../preload/companion/task-kernel.cjs#L1152) | [实例替换](v7-state-redesign-plan.md#r1同一帧用新问题替换旧问题) · [交互规则](rule-extraction.md#interaction) |
| <a id="r2"></a>R2 | [B01](#b01) · S02 / V04、V10 | 明确清除 Goal 后送达旧 active 快照，再产生可证实的新 Goal。只有后者恢复约束。 | 明确清除保留旧证据边界。疑似新 Goal 定向重读，读回校验线程与代次，待验旧值被挡和真实新建恢复。 [V7 Goal 选择](../../../../preload/companion/evidence-adapter-v7.cjs#L30) · [清除后的定向查询](../../../../preload/index.js#L3865) | [Goal 生命周期](v7-state-redesign-plan.md#r2明确清除的-goal-被旧快照恢复) · [Goal 与轮次](rule-extraction.md#goal) |
| <a id="r3"></a>R3 | [B01](#b01) · S08 / V10 | 真实新轮已启动并完成、待答或出现新版 Plan 后，原继续／实施回执才到。只结算原操作。 | 回执结算原操作，状态由有身份的原生启动或 Goal 事实推进。缺少启动时间只读同一轮，待验后来完成、待答或新 Plan。 [原生启动事实](../../../../preload/index.js#L11588) · [命令结算](../../../../preload/companion/task-kernel.cjs#L3256) | [命令迟到](v7-state-redesign-plan.md#r3继续或实施计划的回执迟到) · [操作回执](rule-extraction.md#command) |
| <a id="r4"></a>R4 | [B01](#b01) · S04、S05 / V05、V10 | 根已完成，Side 留有旧运行轮和最新已完成生成的未答问题。根、角标和快捷入口呈现待输入。 | 同一次扫描按轮次读取历史 Side 候选及最新轮，各问题保留所属轮次与答复顺序。待验根任务、角标和循环一致。 [Side 轮次和问题](../../../../preload/codex/desktop-shadow.cjs#L251) | [子分支问题](v7-state-redesign-plan.md#r4普通-side-旧轮遮住最新轮的未答问题) · [交互规则](rule-extraction.md#interaction) |
| <a id="r5"></a>R5 | [B02](#b02) · S09 | 当前窗收到 N 但尚未渲染，随即拒收 N−1。N 等实际渲染确认，或被更高已应用版本取代。 | 仅当前窗口实际发送过的版本可以确认应用。收到、拒旧和被已应用新版取代分别记录。待验渲染前收到旧包。 [同窗收包与应用回执](../../../../preload/codex/float-bridge.cjs#L1843) | [浮窗交付](v7-state-redesign-plan.md#r5拒收旧包提前确认浮窗已显示) · [渲染回执](rule-extraction.md#render) |
| <a id="r6"></a>R6 | [B02](#b02) · S01、S05、S06、S07 / V08、V09 | 首包前同一问题打开又关闭。增量被 V7 接纳或被完整基线覆盖后出队，首个可见包符合当前事实。 | 最多暂存 128 个增量。先核来源和成员，按采样代次在完整基线前后归约，只发布最终投影。溢出登记缺口并补读，已丢的历史边缘仍未知。待验冷启动瞬时问答。 [Host 暂存与重放](../../../../preload/index.js#L13143) · [V7 首包事务](../../../../preload/companion/task-kernel.cjs#L2484) | [增量接纳](v7-state-redesign-plan.md#r6首包前到达的变化) · [暂存与询证](rule-extraction.md#recovery) |
| <a id="r7"></a>R7 | [B02](#b02) · S04、S07 / V08、V09 | 同一目标签名在查询失败后仍缺证据。退避结束可有界补查，新证据或目标失效后结束需求。 | 按连接、成员、轮次和需求合并查询。持续缺证时退避 30 秒，同签名最多发两次。匹配可信快照、成员或关系变化结束原需求。待验真实 owner 延迟。 [owner 退避与重试](../../../../preload/codex/desktop-request-projection.cjs#L208) | [owner 查询](v7-state-redesign-plan.md#r7一次-owner-查询失败挡住后续恢复) · [暂存与询证](rule-extraction.md#recovery) |
| <a id="r8"></a>R8 | [B03](#b03) · S08、S09、S10 | 插入旧暂停收据迁移失败的条件。可识别时按任务限制 Plan，不可识别时保留共享启动阻断。写入并回读一致后恢复。 | 已验证旧收据写入失败时，暂缓涉事根组和快捷入口。版本、范围或回读无法确认时阻断共享启动。待验无关根组可用与收据恢复。 [暂停收据读取与回读](../../../../preload/companion/persisted-side-state.cjs#L71) · [根组可见性保护](../../../../preload/companion/task-kernel.cjs#L1865) | [启动兼容](v7-state-redesign-plan.md#r8启动时暂停记录迁移失败) · [暂停存储](rule-extraction.md#startup) |

B01 另保留已知中断对照。当前连接的可信 owner 已空闲、持久中断与当前成员同轮、又无更新活动或待办时，旧运行保护失效。出现真实新轮后，旧中断只归上一轮。原现场反复拒绝并随后开新轮，专项验收须另取仍停在中断的自然样本。[中断现场](status-read-investigation-261116.md#L259) · [V7 仲裁依据](v7-state-redesign-plan.md#L101)

<a id="architecture-review"></a>

## 按事件顺序复核架构和原需求

下列问题由工作树调用链确认。现场时间与构建凭据见[本次核验记录](status-read-investigation-261116.md#v7-architecture-review)。本表中的故障顺序也用作新包的手测顺序。

| 序号 | 事件与原需求 | 修正后的责任与标记失效条件 |
| --- | --- | --- |
| 1 | 启动读取旧暂停收据失败，旧卡片随后请求打开。同一键从列表消失后，临时打开入口仍可重建目标。R8，S08–S10。 | V7 投影受保护的根组和成员，直接打开也遵守该范围。其余任务可展示和导航。存储降级期间收起依赖写收据的暂停和恢复能力。下次 Host 预检成功回读后按当前 Plan 版本恢复。首次读取连范围都无法确认时仍阻断内核，须在存储可用后重新加载。 [根组投影](../../../../preload/companion/task-kernel.cjs#L1877) · [直接打开](../../../../preload/companion/task-kernel.cjs#L3046) |
| 2 | Codex 变化先到，其他已启用来源尚未完成首次读取。随后只有未读的成员到达，下次库存仍缺这个成员。R6，S01、S06、S07。 | 首次预检读取全部已启用来源。Host 按来源会话、Desktop 连接、成员和采样代次安排证据。只有未读时构造符合 V7 合同的局部节点。成员获准后依序归约，关闭实例、收据和根视图在同次提交收尾。缺成员继续暂存，明确退役或来源换代清理旧证据。溢出的成员按实际观察到的通道补读。 [待接纳成员](../../../../preload/index.js#L13143) · [证据归约](../../../../preload/companion/task-kernel.cjs#L2304) |
| 3 | owner 请求失败，可信快照到达，后来同一轮再次失去 owner。R7，S03、S04、S07。 | Host 仍按目标签名限制两次发出并退避 30 秒。可信快照结束本次需求，释放已耗尽的预算。待答查询保留被确证的请求集版本，直到该版本失去可信性或目标改变。查证期限只影响调度。 [结束 owner 需求](../../../../preload/codex/desktop-request-projection.cjs#L390) |
| 4 | Q1 关闭、Q2 打开，之后旧请求集或旧启动帧迟到。普通 Side 的问题可以跨越后续生成。R1、R4，S02–S05。 | Bridge 解析实例、所属成员、所属轮次和完整度。V7 保留成员最近一次完整请求集版本，旧集合无法重新打开较早实例。交互关闭复用已接纳的成员活动。普通 active 仍须提供同实例关闭或可比较的新轮证据。 [成员请求集与关闭](../../../../preload/companion/task-kernel.cjs#L1152) |
| 5 | Goal 明确清除后，原生在同一时钟刻度再次报告 Goal。或者执行 Plan 的回执落后于新轮、新问题或新 Plan。R2、R3，S02、S08。 | 时间相同的后续通知可触发当前目标定向查询。Goal 恢复取决于查询事实。命令回执绑定发起时的来源会话，并检查当前目标、Turn 和 Plan 版本。同一执行轮已进入运行时只结算原 Plan。已清除的 Plan 需要更高版本才能再次出现。 [清除后查询](../../../../preload/index.js#L3865) · [原生启动事实](../../../../preload/index.js#L11588) |
| 6 | 归约期间存在待核验的成员，或界面切换来源时收到清空包。随后更早的任务包才到浮窗。R5、R6，S09、S10。 | 未知状态保留待核验，下一条可信事件推进状态。一次提交只物化一次根视图，主界面按完整来源清单识别启停。浮窗完成清空投影也按实际渲染版本确认，拒旧和超时各自保持独立。 [V7 提交](../../../../preload/companion/task-kernel.cjs#L2484) · [主界面收包](../../../../src/runtime/codexController.ts#L2540) · [浮窗渲染回执](../../../../src/FloatApp.vue#L777) |

S08 的归档确认、置顶、项目归属和新建继续沿原执行器复核原生目标。S06 的读态仍由本机账号绑定和允许的协议版本供证。Claude、Cursor、Orca 共享公开任务包，保留各自的来源实现。当前包的账号切换、各来源组合、真实写操作和 Windows 平台仍待原验收条件。

<a id="handoff"></a>

## 接续与进度更新

下一次宿主核验先确认实际加载的 Host、Renderer、构建时间和 V7 代际，再对照相关批次。按同一成员和轮次／实例记录原生事件、首个有效帧、准入或补读、V7 接纳、发布、收到、实际渲染。各段端点都取得时才计算时延。缺同版渲染回执则保留最后可证阶段。产物构建、目标宿主加载、逐项手测和用户接受分别推进。[分段取证方法](host-evidence-recovery-plan.md#L50) · [设计验收边界](v7-state-redesign-plan.md#L112)

批次发生变化时，在本页更新状态、实际日期、交付或阻断、下一动作以及现场锚点。新的宿主样本先记入现场调查，再回填风险行。如果出现新的状态误判，先登记原生事件顺序、涉及的判断入口和阻断标记的解除证据，再关联既有风险或新增一行。同目标工作沿本主题继续编号。规则依据变动回到提取页核对适用条件。[实机证据主本](status-read-investigation-261116.md#L244) · [规则处置](rule-extraction.md#disposition)

## 已登记的专题事件

本表由 EyPc 原任务维护。E01、E02 登记于 2026-11-19T15:02:07+08:00，E03 登记于 2026-11-19T15:03:52+08:00。发生时间只取得日期的保留到日。构建与实机事件以各自原记录为准。

| 序号 | 发生时间 | 对象与结果 | 接续 |
| --- | --- | --- | --- |
| <a id="event-design"></a>E01 | 2026-11-19，日粒度 | 已交付 V7 整体设计，八条风险能回到源码判断和现场证据边界。[原方案](v7-state-redesign-plan.md#L45) | 按 B01–B03 保存专项待办。 |
| <a id="event-docs"></a>E02 | 2026-11-19，日粒度 | 用户要求统筹文档。本轮在原任务根登记分批计划、风险验收、规则提取和索引入口。[本轮范围](raw-requirement.md#v7-document-scope) | 后续执行以本页为进度依据。 |
| <a id="event-index"></a>E03 | 2026-11-19，未单独采集核验结束时刻 | 文档索引已生成并回读。按架构方案反查得到 R1–R8 各一行，逐项可抵达批次、原设计及规则。 | 文档阶段已交付，批次进度见本页。 |
| <a id="event-implementation"></a>E04 | 2026-11-19，日粒度 | 用户授权实施 B01–B03。本次源码已接通 R1–R8，原状态记录按对应构建保留。[执行范围](raw-requirement.md#v7-execution) | 各风险的实机取证见本表。 |
| <a id="event-build"></a>E05 | 2026-11-19 16:38:03.606，产物生成时间 | 前置 closeout 完整构建通过。V7 / `host-30e5fad3b0197c435fa1` / `renderer-d62dca844568c23d8c4d`，builtAt `2026-11-19T08:38:03.606Z`。[构建与现场边界](status-read-investigation-261116.md#v7-batches-build) | 等匹配握手后核主界面、浮窗与动作。 |
| <a id="event-review"></a>E06 | 2026-11-19 17:26:01.345，产物生成时间 | 全链复核修正后完整构建通过。V7 / `host-32d3135875e45ff28b54` / `renderer-4ee3b08ea90bb1f64b26`，builtAt `2026-11-19T09:26:01.345Z`。[六段核验](#architecture-review) | 等匹配加载，按原风险与 S01–S10 取证。 |
| <a id="event-parity-review"></a>E07 | 2026-11-19，日粒度 | 完成原生状态覆盖、待继续和主子并发的追加复核。登记 R9–R15 及 B04–B06。[原生状态复核](native-status-parity-plan.md) | 方案待实施，17:26 版实机验收开放。 |
| <a id="event-parity-implementation"></a>E08 | 2026-11-19，日粒度 | 执行 B04–B06，按原风险完成状态和分发改造。[实现与验证](#b04-b06-review) | 维持新旧批次的现场验收。 |
| <a id="event-parity-build"></a>E09 | 2026-11-19 19:16:14.323，产物生成 | V7 / `host-cf2f63617041cd743706` / `renderer-fb1c7842de93ecc803f0`，前置完整构建通过。 | 核对同版宿主握手。 |
| <a id="event-parity-verification"></a>E10 | 2026-11-19，日粒度 | 五成员现场样本回放、两 Side 交叉顺序和随包护栏通过。 | 实机仍见旧安装包，新版接入与渲染回执待取。[本轮验收](status-read-investigation-261116.md#b04-b06-verification) |
| <a id="event-parity-closeout"></a>E11 | 2026-11-19 19:23:13.333，产物生成 | 扩展对照补齐旧活动字段、Side 新轮等待清除及 Goal 核验保护。V7 / `host-3c269c2b404e905a00b3` / `renderer-f6e2e3b2bac16abd4a84`，最终构建和 98 项定向检查通过。 | 当前新版实机接入开放。[最终证据](status-read-investigation-261116.md#b04-b06-verification) |
| <a id="event-parity-regression"></a>E12 | 2026-11-19 19:46:03.890，产物生成 | B04–B06 兼容复核的 R16–R20 已修，前置完整构建通过。V7 / `host-8139f1428135e2c4b7f2` / `renderer-35a1dc0b3fe5be0f717e`。 | 等同版加载后验原生主子状态、快捷读态、继续和渲染。[本轮证据](status-read-investigation-261116.md#parity-regression-verification) |
| <a id="event-parity-host"></a>E13 | 2026-11-19 20:21:29.637，新版宿主握手 | E12 的 V7 实机加载通过。核到同轮冷启动状态切换、历史 Side 终态、原生完成未读与清读、同窗浮窗时延。 | 补 R21 的原生画面对照、两 Side 交叉审批及停态组的清读前后。 [现场记录](status-read-investigation-261116.md#parity-host-acceptance-261119) |
| <a id="event-parity-controlled-followup"></a>E14 | 2026-11-19 20:42:01.852，原生持久读态回读 | 同一完成组的新一轮再次取得未读、原生清读和浮窗应用，主子均保持完成。核到 R21 的重载前运行对照。 | 等受控交叉审批、停态组清读和 R21 重载后首包。 [续验记录](status-read-investigation-261116.md#parity-controlled-followup-261119) |
| <a id="event-r21-build"></a>E15 | 2026-11-19 21:02:44.683，修复产物生成 | 原生同轮运行与独立库存中断的冲突已复现。V7 收紧主轮首包中断准入。Host `host-9dd3a077e58ca61ea0ff` 与 Renderer `renderer-114ae01e0d97fc6add60` 在构建回执、`public` 和 `dist` 一致。 | 等修复包握手。实测须同时覆盖持续运行的首包，以及真正中断且原生空闲时的待继续。 [R21](#r21) |
| <a id="event-parity-retest"></a>E16 | 2026-11-19 21:07:49.903，脱敏诊断续读 | 原生确认本聊天 20:40:32 发起的同一 Turn 至 21:05 仍活动。现场最近一次握手仍对应 19:46 包。42 次请求投影均无可见请求，97 条 Codex 成员归组记录均未出现主中断且 Side 完成未读。 | 两组实机样本及修复包首包、浮窗时延仍开放。 [采样与续验入口](status-read-investigation-261116.md#r21-retest-261119) |
| <a id="event-r21-rebuild"></a>E17 | 2026-11-19 21:15:24.132，复验产物生成 | 桥接用例改走 Host 的正常首包入口，7 项定向回放通过。重建的 Host、Renderer 与 E15 相同，构建时间更新。 | 继续补两组受控顺序的桥接覆盖。 [回放与实机进度](status-read-investigation-261116.md#r21-retest-261119) |
| <a id="event-r21-final-build"></a>E18 | 2026-11-19 21:18:51.005，补齐定向验证后的产物 | 9 项桥接回放通过。新增 B 成功完成时的交叉审批，以及停态组原生清读前后对照。构建身份与 E15 相同。 | 当时的 `dist` 对应此构建，后由 [E19](#event-r22-build) 接替。修复包握手及两组真实事件仍待取得。 [续验记录](status-read-investigation-261116.md#r21-retest-261119) |

<a id="parity-batches"></a>

## 原生一致性后续批次

| 序号 | 批次与依赖 | 改造及验收重点 | 当前进度 |
| --- | --- | --- | --- |
| <a id="b04"></a>B04 | 来源事实与成员并发。R11、R12、R15。 | 同一来源入口把运行、审批、成功、失败和中断对回目标成员及 Turn。验证 A 待审批、B 运行后结束，A 仍保持待办。验证原生空 Turn、可信整组活动、同轮重建误报和失联补读。 | 已实现，并发、同秒换轮、迟到终态回放通过。同版实机已核当前运行、人工 Side 空历史和旧终态。交叉审批待实机。机器成员发现窗口另见 [R23](#r23)。 |
| <a id="b05"></a>B05 | V7 成员归约与根展示。R9、R10、R13、R14。基于 B04 的成员证据。 | 让当前 Turn、Goal、等待、Plan 与读态各自保留，统一给出主对话和组的状态、原因、动作资格。原生清读时对照根停态和未读入口。继续操作只指向原生准确根目标。 | 已实现。五成员清读样本回放通过。实机已核旧 Side 中断归组和完成组原生清读，冷启动先停后跑登记 R21。停态且有完成未读的清读前后及继续资格待实机。 |
| <a id="b06"></a>B06 | 消费端及重复路径收敛。依赖 B04 与 B05 的语义对照。 | 先统一同版消费和一次证据取样，再精简库存判重、发布尾段及经核无用的旧入口。检查主界面、浮窗、角标、快捷及共享来源。按同一事件重测延迟。 | 已实现。同标识包有首发运行及 Side 补证的浮窗应用回执。原生清读动作至 Host、审批时延、卡片文案、主界面及快捷对照仍开放。 [同版分段时延](status-read-investigation-261116.md#float-latency-261120) |

B04/B05 的首次宿主对照沿用两个用例组。先查「主完成、普通 Side 中断、原生清读」及「两个 Side 交叉运行与审批」，再查 Goal 跨轮、失败恢复和 Plan。完整排列及失效条件见[场景表](native-status-parity-plan.md#acceptance)。

<a id="b04-b06-review"></a>

## B04–B06 范围复核

1. 需求依据是原 S01–S10、原生一致性方案以及 11 月 6 日「继续」与「实施」规则。本轮授权的结果差异是根组状态与已读分开、按成员保留并发、归并原生状态和同版投影。准确根目标、精确请求关闭、账号读态资格、Plan 版本与写前 readback 仍是动作约束。兼顾 Claude、Cursor、Orca 共用包及旧入口。覆盖 Host 预处理、V7、主界面任务卡投影、浮窗、角标、快捷和原生写前复核。[原要求](raw-requirement.md#L41) · [原继续规则](../../requirements/task-recovery-actions-raw-001.md#L15)
2. B04 限定当前成员的活动、关系和轮次。真实新 Turn 可越过旧的同秒记录。旧终态按 Turn 身份拒收。精确原生终态、owner 接替、关系撤回及来源换代结束原活动保护。普通 Side 的独立进程结果仍由当前 owner、关系和持久依据约束。原生组活动从 connector 的当前活动和最新 Turn 覆盖供证，明确离开活动后解除。[终态入口](../../../../preload/index.js#L4993) · [私有分支](../../../../preload/index.js#L9133)
3. B05 的 V7 归约分别消费 Goal 与真实 Turn。请求可以和 Turn 结果并存，旧 Goal 完成无法补写新轮成功。状态原因、主轮、子成员摘要及动作资格随根包提供。摘要按活跃和待处理优先，最多八个子成员。当前交互与 Plan 分支可见，快捷和继续以已核准的根目标执行。独立 Side 跳转及仍无来源证据的队列、机器委派细分保留为现场边界。[成员投影](../../../../preload/companion/task-kernel.cjs#L1286) · [根组投影](../../../../preload/companion/task-kernel.cjs#L1815)
4. B06 把实时成员取样交给同一同步事件复用。来源去重、首包接纳水位和公开包语义去重各有对象和版本。无变化可前进证据水位，已发布的界面版号保持。旧活动接口保留整组运行字段，V7 的私有证据保留实际成员 Turn。局部偏好、渲染回执及隐私限制沿原入口。[一次实时取样](../../../../preload/index.js#L8254) · [发布入口](../../../../preload/companion/task-kernel.cjs#L2064)
5. 已更新 R9 的旧断言，清读后的停态与未读入口分别核。68 项状态链回归及 30 项合同、展示与隐私检查通过。扩展检查中，已对照 B01–B03 镜像复现旧夹具失败。整个项目的全量测试与新版真实宿主验收仍未收口。[验证边界](status-read-investigation-261116.md#b04-b06-verification)

<a id="parity-regression-review"></a>

## B04–B06 兼容复核与阻断失效

| 序号 | 批次及事件顺序 | 修复及解除条件 |
| --- | --- | --- |
| <a id="r16"></a>R16 | B05。根新轮已中断，旧轮完成带整组活动、待发送和状态标记迟到。 | V7 拒绝旧轮附带的标记。相同身份和同一裁决的当前状态可以更新，匹配原生提交完成后解除阻断。无身份的兼容记录在首条结果相符的 Host Turn 到达后获得轮次身份。Goal 保留独立版本，可在同一线程的新证据到达时推进。 [V7 接纳](../../../../preload/companion/task-kernel.cjs#L2353) |
| <a id="r17"></a>R17 | B05、B06。根卡待继续，成员有完成未读，经专用快捷入口打开。 | 未读角标、入口和确认回执共用完成未读谓词。该次目标获得原生读确认后移出未读入口，仍按待继续入通用循环。仅派发时继续等原生读态。新轮次、成员变化或新读态使旧回执失效。 [快捷读态](../../../../preload/companion/shortcut-read.cjs#L6) |
| <a id="r18"></a>R18 | B04。Desktop-only Side 原属 A，后续完整库存确认归属 B。 | 旧关系、目标询证、挂起交互和旧根读回执退出。新根从自身成员证据重新归约。仅缺行时沿用现有 Desktop-only Side 的定向询证与退役条件。 [完整库存接纳](../../../../preload/index.js#L9064) |
| <a id="r19"></a>R19 | B04。旧 App Server 退出，新连接已有库存，旧 stdout 尾帧迟到。 | 入口按当前子进程管道接纳字节，旧管道尾帧无法进入帧缓冲或通知入口。Desktop 独立连接继续按原有 owner 合同供证。 [App Server 入口](../../../../preload/index.js#L8731) |
| <a id="r20"></a>R20 | B05。Plan 生成后，新轮中断，旧 Plan 或其重复证据迟到。 | V7 保留原 Plan、版本及暂停收据。只有适用于当前轮的 Plan 进入待实施和动作入口。新轮已明确中断时，当前根继续资格由 V7 裁决。匹配的执行开始、取消或移除仍分别推进 Plan 生命周期。 [当前 Plan 判断](../../../../preload/companion/task-kernel.cjs#L1284) |

继续原需求的精确根目标、原生写前复核、同一 Goal 单次写入、成员独立请求和补充轮保留 Plan。两条 Goal 用例原先仍按旧回调签名断言。本轮补验原目标和写前捕获的作用域，保留单次 `thread/goal/set`、零 `turn/start` 的断言。入口与共享投影复核覆盖旧 Activity Delta、Claude、Cursor、Orca、语义不变发布及浮窗版本回执。RAW-221 的旧登记仍写仅派发即可本地清未读，与 11 月已验收的 Codex 原生确认行为存在文档差异。当前按后者验 Codex，其他来源的产品登记待单独对齐。 [原继续规则](../../requirements/task-recovery-actions-raw-001.md) · [补充轮规则](../../requirements/shared-raw-189.md) · [11 月现场行为](../../261106/task-state-recovery/task-card.md#2026-11-06-受控实机核验)

<a id="r21"></a>

## R21 · 冷启动同一 Turn 的中断与活动冲突

1. 旧包冷启动先将本聊天的主轮归为待继续，488 毫秒后接纳同一 Turn 的活动并改为进行中。原生历史核对到该 Turn 于 20:39:42 完成。随后用本聊天的新一轮复测，原生为 `active / inProgress`，独立 App Server 对同一 Turn 的历史读取返回 `interrupted`，终止时间和时长均为空。旧包把这一库存结果当成已确认中断。 [原现场](status-read-investigation-261116.md#parity-host-acceptance-261119) · [复测](status-read-investigation-261116.md#r21-retest-261119)
2. Host 沿用现有取证入口，确认依据包括原生明确终态、与该 Turn 匹配的 `turn_aborted` 或已加载且空闲的线程状态。V7 统一归约主轮库存候选。仅有未经确认的中断时显示待核验，继续资格关闭。同轮当前活动可归为进行中，可信中断到达后按主轮及组内当前阻断判断继续资格。 [Host 证据](../../../../preload/index.js#L9631) · [V7 归约](../../../../preload/companion/task-kernel.cjs#L389) · [根继续门禁](../../../../preload/companion/task-kernel.cjs#L1867)
3. 21:18:51.005 修复包通过完整构建，随包生命周期门禁 169 个检查点通过。三项桥接用例先移除预置完成态，换用 Host 正常首包入口，再补两组指定顺序的覆盖，定向回放共 9 项通过。 [最终构建](#event-r21-final-build) · [首包回放](../../../../scripts/check-companion-lifecycles.mjs#L630) · [桥接首包用例](../../../../tests/platform/codexAppServerBridge.test.ts#L3116)
4. 11 月 20 日同版实机已核跨宿主的同一匿名 Turn。Desktop 重载前后处于运行，从修订 22214 到 22215。库存中断候选先到，V7 首个公开包 #27 为进行中且已应用，期间无待继续投影。仅有弱中断候选的首包由现有回放供证，可信中断且空闲后的真实继续资格仍待验。现有证据支持保留首包规则。 [同版现场](status-read-investigation-261116.md#v7-live-acceptance-261120)

5. Codex 更新后，本聊天当前轮再次出现实时运行与独立历史弱中断的冲突，#1846 已按进行中应用。现有首包规则继续适用。R23 的上一轮是真实中断，整组状态问题另见 R25。[更新后实机](status-read-investigation-261116.md#post-codex-update-261120) · [R25](#r25)

<a id="r21-cold-ownerless-261122"></a>

### 重启前已开始的主轮

1. 十一月二十二日续查 R21 冷启动。按原 S01–S03 与 R21 验收顺序，插件启动前已在运行且可核实同一轮的主任务应在首包显示进行中。旧实现先合成库存包，之后才异步探测已有运行文件，冷启动夹具也只核稍后的活动快照。Desktop IPC 失效时，这条补证未参与首包裁决。[原验收](native-status-parity-plan.md#controlled-parity-followup) · [重启样本](status-read-investigation-261116.md#plugin-restart-state-261122)
2. Host 在 macOS 的冷库存发布前，按库存顺序对最多 16 个存在轮次歧义的已准入主任务做一次只读探测，等待上限 750 毫秒。同一 Turn、其他 Codex 进程持有可写句柄、文件仍处于运行相位且来源代次有效时，沿既有活动入口交 V7。可信终态、真实空闲中断和已取到的原生请求继续按对应证据裁决。超时、轮次冲突或缺证据时由既有后台恢复接手。[候选探测](../../../../preload/index.js#L10245) · [首包活动接入](../../../../preload/index.js#L10430)
3. 10:00:44 完整 `closeout` 通过，输入、回执和 106 组预加载镜像已对账。源码和产品的 203 个生命周期检查点包含同一运行轮首发、真实空闲中断、只读句柄、异轮、文件变化、新活动覆盖和当前 Desktop owner。实机还需对齐重启前后的同一运行轮、新包握手、首个可见包及浮窗应用回执。[可控首包对照](../../../../scripts/check-companion-lifecycles.mjs#L600) · [构建入口](../../PROJECT_STATUS.md#r21-cold-build-261122)
4. 10:09:58.601 已核对上一包的实际加载。浮窗应用了两个空包，Main 首绘缺回执。复核到 7 个重载前启动且仍处于同轮活动的样本。只读复现显示，一条已挂接的子任务因自身目录同时匹配两个项目而让整个库存失败。[实机复验](status-read-investigation-261116.md#r21-reload-1010-261122)
5. 库存改为先决定根任务项目，再按精确关系给成员继承。父任务归属无法确定时沿用成员自己的独立归属解析。10:18:53 构建和 206 个生命周期检查点通过。真实来源只读对照准入 165 个成员，包含 22 个挂接关系。源代次重新读取仍照原保护执行。11:07 已核该包实载，首屏稳定性还有缺口。[归属回归](../../../../scripts/check-companion-lifecycles.mjs#L777) · [修复包](../../PROJECT_STATUS.md#r21-reload-build-261122)
6. 11:07 的运行轮在读态初始化后回退。库存同时取得的原生读态用于建立初始基线，已取得同一目标 Turn 时不紧接着重读。后续真正的读态变化仍可定向补读。没有结束时刻的历史 `interrupted` 需同轮运行文件终止或可信空闲证据才可作为停态。[读态基线](../../../../preload/index.js#L7620) · [定向回查](../../../../preload/index.js#L6240) · [实机证据](status-read-investigation-261116.md#r21-reload-1107-261122)
7. 同一来源代次的 Main 读取和 Host 预检共用在途库存。独立的成员发现以及 Turn、分区、Goal 读取并行。监视器按原生库存身份辨认成员变化。Codex 主界面配置页挂载且可见时记录渲染后的 V7 包号，供计数和 Float 任务行对账。源码及随包各通过 213 个生命周期检查点。新包实载、首轮无回退和分段耗时待复验。[库存合并](../../../../preload/index.js#L11365) · [Main 回执](../../../../src/pages/CodexPage.vue#L59) · [定向断言](../../../../scripts/check-companion-lifecycles.mjs#L671)

<a id="unified-causality-261122"></a>

### 11 月 22 日统一审核后的因果修正

1. 冷启动与后台补探共用同一活动准入。文件尾未追加时，只有当前来源中同一 Turn 的可写句柄和匹配的运行尾部才能补证。已经确认的中断由同轮终态保留。出现新证据时核追加的实际事件，单独追加元数据或旧推理行不能重启已确认中断；追加的明确启动事件可证明恢复。异步结果回来时核连接代次、父关系、Turn 变动记录和文件身份。[活动准入](../../../../preload/codex/rollout-runtime-state.cjs#L140) · [冷、热回放](../../../../scripts/check-companion-lifecycles.mjs#L600)
2. Host 按成员交付完整请求集版本，空集也能推进对应成员的水位。V7 接纳水位后拒绝较早请求；当新水位不改变任务事实时复用原包的任务和视图。主界面、浮窗和快捷键仍按同一公开包对账。首包及后续阶段按原生 Turn、来源代次、包号和双端回执核验。[成员交接](../../../../preload/index.js#L8477) · [V7 发布](../../../../preload/companion/task-kernel.cjs#L2838) · [构建与实载](../../PROJECT_STATUS.md#unified-status-shortcut-build-261122)

<a id="verified-first-package-261122"></a>

### 完整首包与库存复用

1. 11 月 22 日确认保留完整首包。同一个原生 Turn 在 EyPc 重载前已经运行，重载后仍有可信同轮活动证据时，首个有效任务包显示进行中。证据不足保留待核验，确已中断且空闲保留待继续和原继续资格。Main 核可见设置页的包号和计数，Float 核同包内具体任务首次显示，快捷键候选与两端对同一包。
2. 实机以 `82b22dd` 对应构建为基准，分别核 IPC 可用与断线。以握手、库存取证、V7 发布和双端首次应用分段比较，首个完整包的中位耗时应下降，最慢样本不回退。20:03 的本机诊断仍只见 11:07 的 10:18 版握手，16:36:59 基准包的实际加载与分段对照待验。[构建记录](../../PROJECT_STATUS.md#unified-status-shortcut-build-261122) · [11:07 样本](status-read-investigation-261116.md#r21-reload-1107-261122)
3. 监视器、预检和 Main 共用来源代次下同一版本的列表读取，在库、归档和置顶查询各自合并。迟到的列表及成员回读在进入共享缓存前核对取样代次、父子关系和变动证据。历史 Turn 的复用要求同一文件身份且内容变动证据一致。Turn 结果就绪即启动项目准入和冷启动活动探测，与置顶、Goal 读取并行。已在清单里的 Side 回帧只补成员证据，避免使冷启动清单提前失效。[库存和并行取证](../../../../preload/index.js#L11255) · [Turn 写入门禁](../../../../preload/index.js#L11014)
4. 单根回读失败时仅补该成员。首轮仍缺证的任务保留在清单中并显示待核验。同源已有可信包时，保留原任务并将来源标记降级。Main 在 V7 发布后用 `reuse-verified` 补元数据，沿用原采样时间。任务、额度和 Magpie 分别结算，清单健康状态变化复用原任务行。[缺证回放](../../../../tests/platform/codexAppServerBridge.test.ts#L3235) · [Main 刷新](../../../../src/runtime/codexController.ts#L2092)
5. 本机完成 33 项 Codex 桥接回放、59 项 Main 用例、30 项导航用例和 16 项生命周期门禁用例。回放验证同轮首包、真实终态、归档二次核对、同库存版本共享以及热键零新增全量盘点。浮窗扩展套件的 28 项失败在 `82b22dd` 同样复现。扩展样本中的两项继续桥接和四项 Kernel 原生请求交接失败也在基线复现。基线原产物已保存在本机 `.codex/build-hook/baseline-82b22dd/`，用于同机重载对照。[稳定候选回放](../../../../scripts/check-companion-lifecycles.mjs#L1163)
6. 20:53:26.563 的候选版通过 `closeout`，源码和随包各通过 243 个生命周期检查点与 43 个原生读态检查点。回执、输入摘要及 106 组源码与随包镜像均已对账。独立的 `validate:mirrors` 仍受既有未读 owner 摘要拦截，门禁和 owner 均与 `82b22dd` 相同。20:54:05 的诊断最近握手仍对应 10:18:53 版，基线与候选版的实载分别待取证。[候选构建记录](../../PROJECT_STATUS.md#verified-first-package-build-261122) · [未读门禁](../../../../scripts/check-codex-unread-route.mjs#L8)

<a id="first-package-followup-261123"></a>

### 11 月 23 日实载与换代修正

1. 09:07:08.834 已核实 20:53 候选实载。断线回退取得三条握手前已经启动的运行证据，#3 中至少两条同轮任务及其归组为进行中。首次完整包发布、Main 有效包首显以及 Float #2 的具体根相位缺证。可对账的非空发送为 8.423 秒，历史 10:18 样本为 11.252 秒。正式 `82b22dd` 基线的实载及十对开窗验收待继续。[现场分段](status-read-investigation-261116.md#r21-reload-0907-261123)
2. 来源换代后，Host 立即接续当前代次的库存。Main 的原读取加入新代次的在途采样或复用已验证结果，最多接续一次。关闭服务时结束旧读，真正的分页格式错误仍按原协议错误报告。回放在旧列表悬而未决时先发布新清单，迟到旧列表只结算原读，同一新代次仅发出一次列表请求。[库存接续](../../../../preload/index.js#L11644) · [换代回放](../../../../tests/platform/codexAppServerBridge.test.ts#L3235)
3. 诊断队列满时优先保留握手、取证、包发布及双端回执。发布记录携带包号和完整标记，任务诊断沿用同一进程内的匿名引用。静态核验和定向回放已通过，需要实载重取同轮首屏和库存四段耗时。[队列回放](../../../../tests/platform/runtimeDiagnostics.test.ts#L171) · [当前修复包](../../PROJECT_STATUS.md#first-package-followup-build-261123)

<a id="first-package-presentation-261123"></a>

### 11 月 23 日首包呈现与异步取证续修

1. Goal 批次在发送前逐个核来源，响应写入前核当前请求、成员、父子关系和证据序号。同一成员的新库存可取代失效在途读取。真实终态即使遇到原 Goal 已在核验，也推进查询水位，由终态后的取证结算。重复终态复用在途读取。首次包继续使用可信活动证据，缺证成员保持待核验，已确认中断且空闲的主轮保留继续资格。[Goal 读取](../../../../preload/index.js#L3962)
2. Host 给每次已核实库存附采样版本，`reuse-verified` 保留版本和原时刻。Main 按实得元数据覆盖结算。结构读取在途时收到缺项，结算后按最新包重算一次。当次仍缺项按现有调度退避，保留 Host 的库存健康判断。显式刷新、任务写前复核和额度更新依各自入口。
3. Main `main-task-presented` 绑定实际可见的外观进行中计数与同包 V7 计数。Float `float-task-presented` 绑定已发送快照、当前窗口代、同版资源及可见行。按匿名任务引用、轮次起始时刻、相位版本对账。Float 的传输回执另记展开、折叠、后台或空包。仅回执到达的样本继续按应用阶段登记。[Main 展示](../../../../src/pages/CodexPage.vue#L81) · [Float 展示](../../../../src/FloatApp.vue#L3448)
4. `codex-inventory-read` 分列列表、发现、Turn、Goal、冷运行文件和投影耗时，并记录 Goal 实际发出、复用数与库存窗口内的同步诊断写入耗时。Turn、Goal 和其他独立取证并行，使用包发布时刻判断关键路径。同步日志批写以同版测量显示它影响关键路径为采用条件。
5. 同机在 IPC 可用与断线两种工况下各配对五次 `82b22dd` 与候选版。预置 Main 外观计数可见、Float 展开且测试行在视口内。核同一原生 Turn 在每次宿主握手前后持续运行。比较共同可见的握手至完整非空包阶段，记录双端首次展示的包号和当前状态。首包中位数应下降，最慢样本不回退。[先前现场](status-read-investigation-261116.md#r21-reload-0907-261123) · [十对配对](../../261120/eypc-shortcut-optimization/jump-cache-component.md#armed-window-pairs-261123)
6. 10:12:57 候选通过 `closeout` 及源码和随包生命周期门禁。`82b22dd` 与候选上的扩展回归均复现 Float 几何桥 18 项、Kernel 19 项同名失败。新增回放覆盖 Goal 换代、终态前旧查询、Main 补读接续、浮窗同包重展、队尾顺序和配对帧归属。当前 uTools 可访问窗口属于其他插件，未取得 EyPc 开发项目重载入口。Codex 主内容区也不可从桌面工具访问。首包时延两种工况、双端首次展示与十对精确会话可见待实机。现行深链继续生效，CI 退出本轮。[构建收据](../../PROJECT_STATUS.md#first-presentation-shortcut-build-261123)

<a id="long-turn-reload-repair-261123"></a>

### 10:23 实载后的长轮次与归组修复

1. 使用已验库存 Turn 与现有可写句柄校验，接纳 4 MiB 尾部内带明确 Turn ID 的原生活动。文件尾缺开轮行时，已核实的同轮库存给出开始时刻。具名事件自身同时提供身份和时间。已有硬终态、异轮、过旧及只读样本继续按原证据裁决。[运行记录解析](../../../../preload/codex/rollout-runtime-state.cjs#L123)
2. 将已关闭机器中断的过滤放到当前根 Plan 的分组判断之前。真实主轮中断、普通 Side 中断和机器成员的现行待办继续参与原有判断。[根组归约](../../../../preload/companion/task-kernel.cjs#L1966)
3. 同一首包内，短运行轮次正确，开轮行超出尾窗的长轮次在 Float 首次可见时状态未知。已用同段文件尾复现并核验解析修复。新包实载、Main 外观页可见的同包计数和 Float 首次任务行仍待重载回执。[现场时间线](status-read-investigation-261116.md#r21-reload-1023-261123)
4. 冷探尚未找到的写入句柄可在首次全量后台探测后再定向取证一次。首包按已有证据发布，补探沿用原文件和代次校验。10:39:34 构建覆盖冷首发、旧事件时间、晚到句柄、只读以及真实中断。状态词、配置入口和键位沿用现行帮助。[补探](../../../../preload/index.js#L10510) · [门禁](../../../../scripts/check-companion-lifecycles.mjs#L600) · [构建身份](../../PROJECT_STATUS.md#long-turn-reload-build-261123)

<a id="scoped-turn-and-presentation-261123"></a>

### 11 月 23 日成员取证、轮次顺序与双端首显

1. 保留完整首包。批量核已准入的本机文件写句柄，再按同一 Turn 核活动。坏页、带游标空页及查不到顺序的异轮结果保留成员并进入定向待核验。完整空页按成员关系及原文件证据验真。用量事件和迟到工作项保持原轮终态。断线现场沿既有历史通路取证，实时恢复仍须端点、初始化和同一成员的通道基线。[现场复核](status-read-investigation-261116.md#r21-source-and-presentation-261123)
2. 库存和 V7 以明确轮次身份和可验证的顺序接纳异轮。相同开始时刻的轮次使用最新历史页中的前后关系。用户可见的主 Plan 和整组继续、实施、归档资格分别裁决。显式完成未读资格贯通任务卡、角标和快捷入口。账号、成员、关系及完成实例变化时，旧异步结果只在原有范围内结算。
3. Main 以已发布包对实际可见的外观计数验真。Float 按窗代、包号和卡片展示版本比对入视口行的实际相位。空包、折叠、不可见和值不符都有独立回执。Main 计数是该外观范围内的合计，单条 Codex 任务首显使用 Float 行核定。[首包和动作回放](../../../../scripts/check-companion-lifecycles.mjs#L600)
4. 首包和开窗实测沿用既定配对口径。`82b22dd` 与候选在在线及断线各取五组同轮样本。快捷键两条路线从相同窗口起点出发，按操作号核精确目标首次可见。[实机顺序](native-status-parity-plan.md#post-update-acceptance) · [快捷键配对](../../261120/eypc-shortcut-optimization/jump-cache-component.md#armed-window-pairs-261123)
5. 热态补读曾把带游标的空页计作完整空历史，可能误移除只在 Desktop 可见的 Side。冷库存、Side 恢复和热态补读共用完整空页判定。热态补读沿用轮次顺序比较，只在异轮顺序缺证时查最新两轮，来源、关系或成员证据变化时撤销旧结果的写入资格。主任务重投影复用同版本的 Side 核验。成员证据变化后可开启下一轮有界核验。[热态补读](../../../../preload/index.js#L6137) · [回放](../../../../scripts/check-companion-lifecycles.mjs#L1110)
6. 12:00:31.832 候选通过本地 `closeout`，成功收据与 `public`、`dist` 身份一致。源码和随包各通过 283 个生命周期检查点和 44 个原生未读检查点，106 组镜像一致。19 项定向用例通过。扩展复核中的 4 项未读突变检查、1 项 Desktop Side 归组断言、2 项 Claude 因果夹具在 `82b22dd` 上均复现同样失败。[构建身份](../../PROJECT_STATUS.md#scoped-turn-presentation-build-261123)
7. 11:56:23 新宿主会话握手仍对应 10:12:57 版，首个非空包在握手后 9.278 秒发送，Float 在 9.349 秒折叠态应用。当前候选的同轮双端首显和两种 IPC 工况的首包耗时待验。快捷键已有 16 条目标可见诊断为待确认，可用精确配对为 0/10。[现场记录](status-read-investigation-261116.md#r21-source-and-presentation-261123)
8. 12:34:19 确认实载 12:00:31 版，四条跨重载主轮均在完整首包 #2 为「进行中」。同包双端可见和快捷键精确落点仍缺现场回执。[同轮及耗时实测](status-read-investigation-261116.md#r21-reload-1234-261123)

<a id="main-presentation-receipt-261123"></a>

Main 直接记录「后台」和「未展示」两种回执。可见计数仍在绘制后按包号读取实际角标。暂停绘制帧的聚焦回放复现旧实现漏记，并验证修复后的两种回执、有效零计数和可见不符回执。[Main 观测](../../../../src/pages/CodexPage.vue#L70) · [修复构建](../../PROJECT_STATUS.md#main-presentation-receipt-build-261123)

13:25:03 确认实载 12:46:14 版。首包六条跨重载主轮均为「进行中」，Main 成功记录后台回执，Float 在折叠态应用。首包耗时和快捷键证据见[新版实机时间线](status-read-investigation-261116.md#r21-reload-1325-261123)。

<a id="continued-plan-request-order-261123"></a>

### 继续设计 Plan 的新轮与旧请求

1. 继续讨论 Plan 后，可信运行的新轮显示「进行中」。回放覆盖同一成员的旧 Plan 请求随新活动重放，以及新轮后只到旧请求的情况。V7 用已接纳的活动与请求时序关闭可确认属于较早轮次的 Plan 请求。同秒或时序不明的请求仍由原生请求事实裁决。Plan 产物可保留，当前轮新提问和审批仍能进入待处理。[请求裁决](../../../../preload/companion/task-kernel.cjs#L1181) · [用户说明](../../../../src/help/guides/codex.md#L126)
2. 定向回放通过 8 项，含旧请求重放、保留 Plan 产物和当前请求继续待输入。扩展复核中的 4 项 fallback 交接断言与 1 项 Desktop 桥接轮次断言，在 12:46:14 随包源码上复现相同结果。本轮实机日志未取得可对账的旧 Plan 请求与新轮冲突样本。[修复构建](../../PROJECT_STATUS.md#continued-plan-turn-build-261123) · [现场记录](status-read-investigation-261116.md#r21-reload-1325-261123)

<a id="same-turn-input-resume-261123"></a>

### 同轮答复后恢复进行中

1. 按原 S05，在原生请求收到对应答复且同一轮继续运行时，根任务应退出该次待输入。14:26:34 实载版的文件回退路径沿用开轮序号，V7 保留了后来生成的已答请求。同一轮的真实未答请求、后续新提问和原生审批继续按各自证据结算。[原 S05](raw-requirement.md#L49) · [现场核验](status-read-investigation-261116.md#same-turn-input-resume-observation-261123)
2. Host 对匹配的答复发布新的活动序号，V7 据此关闭同轮旧输入。提问使用文件事件时刻，后续同轮提问可生成独立待输入。当前 Desktop 所有者的新请求仍按原生证据裁决。生命周期门禁回放了不匹配输出、匹配答复、同轮再次提问及独立审批，纳入 15:01:38 本地构建。新包的同轮真实答复与双端展示待用宿主握手和状态脚本对账。[文件解析](../../../../preload/codex/rollout-evidence.cjs#L59) · [Host 写回](../../../../preload/index.js#L10438) · [构建回放](../../../../scripts/check-companion-lifecycles.mjs#L1347)

<a id="live-task-state-script-261123"></a>

### 脚本读取实时任务包

任务数与 Main、Float 的展示一致性按[项目 F1 验收规则](../../../rules/project-runtime.md#companion-task-count-acceptance)检查。11 月 24 日的既有结果和复测处置见 [F1 验收记录](status-read-investigation-261116.md#script-display-f1-261124)。

1. `node scripts/read-eypc-task-state.mjs` 读取当前宿主已发布的 V7 包。`--watch` 先返回当前包，再接收发布变化与展示回执。用 `hostGeneration` 和 `packageRevision` 对账。`host` 给出实际 build 标识和握手，`firstComplete` 记首个完整包的接纳时刻。包内含任务相位、轮次开始时刻、未读、来源健康、计数、分组与快捷键候选。[脚本入口](../../../../scripts/read-eypc-task-state.mjs#L1)
2. Host 按原包号复用匿名投影。持续读取不发起库存、轮次或额度请求。接口使用本机回环地址和当前用户目录下的凭据，磁盘描述文件只保存连接信息。有活动监听时 Host 维持心跳，最后一个监听离开时停止心跳。连接空闲时，脚本核同一宿主的快照序号。宿主可达且序号一致时，原订阅继续接收更新。订阅落后或连接中断时重接，按宿主代次与序号去重，无法恢复时报告 `unavailable`。可用包通过 `complete` 和 `freshness` 区分准备中、核验中和有效空包。[宿主只读出口](../../../../preload/companion/task-state-bridge.cjs#L1) · [脚本空闲核查](../../../../scripts/read-eypc-task-state.mjs#L42)
3. `consumerReceipts` 与后续 `receipt` 事件沿用 Main、Float 的已校验回执。按宿主代次、窗代和包号核对。Main 记录当次可见计数，Float 记录当次入视口行的相位。记录反映回执采样时的展示情况。匿名任务引用只在同一宿主代次内用于对账。跨重载续核同一原生 Turn 以及 Codex 目标会话的首次可见分别沿用现场验收。
4. 本机受控回放核到启动中、连续发布、来源降级、换代、有效空包及断线。待输入的 Plan 进入新轮后，同包导出 `running` 并保留 `planReady`。两端回执与候选用包号对账。七项现有定向检查通过。未武装与配对首臂沿正常环选，第二臂继续锁同一目标并核资格。新版实载、持续原生状态和十组精确落点待复验。[构建身份](../../PROJECT_STATUS.md#live-task-state-script-build-261123)
5. 14:00:10 确认实载 13:50:58 版。首包五条重载前已开轮的任务为「进行中」，Main 后台、Float 折叠。实时脚本的保活和续接两项回归、继续讨论 Plan 等四项状态回放通过。新宿主心跳、指定同轮双端首显、Plan 实机转态和十组精确落点待验。[本次实机证据](status-read-investigation-261116.md#r21-reload-1400-261123)
6. 14:31:11 确认实载 14:26:34 版。同一原生 Turn 在首包为「进行中」，Plan 从「待输入」切入新轮「进行中」耗时 669 毫秒。Main 和 Float 的现场可见状态继续沿原回执验收。修订客户端在同宿主实测一条订阅保持约 58 秒，零次不可用。[同轮、展示与耗时](status-read-investigation-261116.md#r21-reload-1431-261123)

<a id="r22"></a>

## R22 · 成功读到空 Turn 的人工 Side

1. 「261119-CP-归并发布记录规则」的主轮和一条机器成员已完成。人工 Side 有精确父子关系，原生元数据为 `notLoaded`，最新 Turn 完整页为空，Goal 为 `none`。旧包库存只记录空结果，定向补读只接收终态。两条通路均未向 V7 提供确证无 Turn 的事实，根卡持续未知。 [现场证据](status-read-investigation-261116.md#empty-side-investigation-261119)
2. 库存和定向补读共用空历史验真及 Turn 缓存。来源要求匹配人工 Side 和父关系，查询结果完整，无前后游标，已有持久记录须无冲突。V7 按当前成员的 Turn、请求、Goal、Plan、提交和未读事实判断能否显示「尚未开始」。该成员仍在根组。主轮已完成时，精确挂在该根的无 Turn Side 退出相位归约，由其余成员决定根卡。已完成未读从已完成成员取得，根继续资格仍由当前主轮和 V7 动作门禁给出。 [Host 共同入口](../../../../preload/index.js#L10505) · [成员显示判断](../../../../preload/companion/task-kernel.cjs#L1312) · [V7 整组裁决](../../../../preload/companion/task-kernel.cjs#L1830)
3. 仅靠 Desktop 发现的 Side，在原关系和来源仍有效时跨库存扫描保留定向证据。首个 Turn、当前活动或待办、持久记录变化、移除关系、换父或对应来源换代会使旧证据退出。只有关系、查询失败、空页有后续游标或证据冲突时继续核验。真实停态和清读门禁按 R9–R21 验收。 [证据投影](../../../../preload/index.js#L9369) · [定向回放](../../../../tests/platform/codexAppServerBridge.test.ts#L11281)
4. 11 月 20 日同标识宿主与浮窗应用已核。#43 接收未知，#65 应用完成，人工 Side 的投影为「尚未开始」。该组未读为否，继续资格按已完成主轮关闭。旧回放有三个成员，实机有两个。实际卡面、入口与机器成员发现缺口继续核对。 [同版现场](status-read-investigation-261116.md#v7-live-acceptance-261120) · [R23](#r23)

5. 14:03 的桌面连接换代使已接纳的空历史失效，定向补读仍要求桌面已连接。相同原生历史在 #1829 再次变为根未知。复验须覆盖断线、历史补证及实时恢复全过程。[R24](#r24) · [同窗回执](status-read-investigation-261116.md#post-codex-update-261120)

<a id="event-r22-build"></a>

2026-11-19 21:49:20.277 的 V7 通过完整构建。运行身份为 `host-384f67caea0f00df3087` 和 `renderer-ef6e6ea439e2aed98c72`。随包生命周期 178 个检查点通过，14 项定向桥接回放通过，含 Desktop-only Side 经重扫保留证据。原样本用回放得到根完成及三成员，已完成未读入口不含该组，根继续资格关闭。扩展 Kernel 原有 19 项失败在隔离对照中原样复现，待按其各自契约清理。 [验证详情](status-read-investigation-261116.md#empty-side-investigation-261119)

<a id="event-v7-live-261120"></a>

2026-11-20 13:34:00.291，E20 确认同标识宿主握手。取得 R22 从未知到完成的同窗回执和 R21 跨重载的同轮冲突首发。另核实一条原生已完成的人工 Side 在 V7 仍待核验。两组受控场景仍缺实机起点。 [事件与分段时延](status-read-investigation-261116.md#v7-live-acceptance-261120)

<a id="r23"></a>

## R23 · 冷启动补证延迟与成员覆盖

1. 40 张被观测的 Codex 根卡中，5 张在冷启动短暂未知。最长一例因 Side 的 owner 目标改变后重试，28.994 秒才恢复为完成。从实际补读请求到发布用 21 毫秒。「跨项目经验规则统筹」的人工 Side 已在原生完成且已读，由于主轮进行中，常规调度未发起该成员补读。若仍见未知根卡，按原生对话、成员和浮窗包号定位。 [其他未知的事件顺序](status-read-investigation-261116.md#unknown-followup-261120)
2. 优先在 Host 对已准入根下的精确人工 Side 复用现有有界定向补读。触发依据取自成员自身的关系、轮次缺口和活动状态。查询可与 owner 排队并行，共用目标、关系版本、连接代次和在途请求。V7 接纳可信空历史或已证实的终态，并分开计算根相位、完成未读和继续资格。匹配的当前活动或待办、真正开轮、来源换代及换父撤销旧候选。查询超时或仅取得部分空页时，维持待核验及相应动作门禁。界面消费同一份 V7 结果。 [既有定向读取](../../../../preload/index.js#L5751) · [成员与行动归约](../../../../preload/companion/task-kernel.cjs#L1830)
3. 机器成员单独核对发现窗口。原生 spawn 关系仍有一条 11 月 19 日完成的机器成员，其记录 11 月 17 日创建，最近修改仍在 48 小时内。冷启动只枚举 11 月 18–20 日的目录，单靠该路径无法发现它。先验证以已准入根为范围的精确原生关系补证，再决定历史成员保留范围。验证时区分用户 Side、机器成员与内部审查，并核根状态、完成未读和继续资格。 [当前发现窗口](../../../../preload/codex/subagent-discovery.cjs#L272)
4. 两条单成员终态短暂未知的样本先回读同轮 Goal 新鲜度和版本。复现确认后，评估在 V7 保留已证实 Turn 的展示，同时对仍待核实的 Goal 显示核验原因并保留动作门禁。补读变更前后沿同一顺序核空 Side、旧中断、旧完成、真实活跃或审批、重扫、换父和换代。核对未知持续时间、成员数、未读入口、继续资格及同窗应用。 [Goal 归约与阻断证据](status-read-investigation-261116.md#unknown-followup-261120)

5. 更新后 #1834 已确认主轮实时运行，人工 Side 仍未补到原生完成事实。#1826 新增同组反例。可信主轮中断已入 V7，Side 缺证使组态变未知。成员补读由 B08 处理，主轮、整组和动作的投影由 B09 处理。[后续批次](#post-update-batches) · [同组时间线](status-read-investigation-261116.md#post-codex-update-261120)

<a id="r24"></a>

## R24 · 桌面进程运行时实时接口不可达

1. Codex 更新后，原生继续提供当前任务状态。EyPc 的旧 IPC 路径持续拒绝连接，Host 报 `not-running`。当前已运行的管理型守护进程能读持久历史，对本聊天和 R23 的当前轮均缺实时状态。[现场证据](status-read-investigation-261116.md#post-codex-update-261120)
2. B07 核实可连接同一原生运行实例的入口，明确进程、连接及各项来源能力。断线立即撤销旧代的实时权限，保留可重新核验的持久证据。B08 解开历史补读对 Desktop 在线的依赖。[方案与失效条件](native-status-parity-plan.md#post-codex-update-plan)

<a id="r25"></a>

## R25 · 缺证 Side 遮蔽已确认的主轮中断

1. R23 的上一轮有原生终止时间，V7 接纳该主成员为停态。`aggregateMemberPhase` 要求相关成员均有终态，只有关系的 Side 使整组归为 `unknown`，#1826 已应用。现有继续守卫也依赖整组停态。[整组归约](../../../../preload/companion/task-kernel.cjs#L1808) · [继续门禁](../../../../preload/companion/task-kernel.cjs#L1877) · [实机对照](status-read-investigation-261116.md#post-codex-update-261120)
2. B09 让 V7 在同包保留确认的主轮结果、成员缺证原因和准确动作资格。「主轮已中断」可见时，是否可继续仍取决于当前阻断证据与原生预检。按同一根和成员验收真实中断、Side 完成未读及清读后的完整顺序。[续验矩阵](native-status-parity-plan.md#post-update-acceptance)

<a id="r26"></a>

## R26 · 旧机器中断仍参与新一轮的归组

1. 14:23 的 #1867 已应用。原生主轮成功完成，组内一条机器成员在该主轮开始前已中断。两条 spawn 边仍为 `open`，V7 当前数据未确认委派关闭。机器中断保留在根相位归约，组进入待继续，根继续资格关闭。插件组未读为真，原生同轮读态待确认。[同组实机](status-read-investigation-261116.md#post-update-machine-stop-261120)
2. B08 补齐精确机器关系、对应运行终态及当前活动范围。B09 评判旧运行结果是否参与当前根组，并保留成员历史。验收同时覆盖旧轮已结束、关系仍挂接以及新机器轮或请求重新活动，避免回避真实组内待办。[机器委派的组态验收](native-status-parity-plan.md#post-update-acceptance)
3. 重开后的原生只读确认主轮和机器旧轮的结束时间，委派仍为 `open`。独立实例无实时请求覆盖。R22 另发现原生直接关系能列出四条已完成机器成员，下一批先证实这一读取在 EyPc 同版连接的覆盖与分页，再复用现有拓扑和 V7 归约。[实机补读](status-read-investigation-261116.md#reopen-parity-261120)

<a id="side-rollout-completion-261123"></a>

### 子任务完成后整组退出进行中

1. 按 S02、S04 和 S07 核实。15:01:38 实载版在 Desktop IPC 断线时，首包接纳机器成员的运行证据，运行文件监听随后缺少向该成员写入完成的路径。原生已结束的子轮仍被算作运行，V7 整组继续显示「进行中」。[原要求](raw-requirement.md#L45) · [实机记录](status-read-investigation-261116.md#side-rollout-completion-observation-261123)
2. 复用现有文件监听和子任务完成入口。稳定样本的原生完成事件须匹配当前来源、父关系和精确 Turn，连接上的当前活动或待办证据继续参与校验。冷库存并入同一完整包，热态只更新原组。已确认完成的同一轮可抵御迟到的运行库存，新轮按现有活动证据重新归组。[文件完成入口](../../../../preload/index.js#L10329) · [库存保护](../../../../preload/index.js#L9549)
3. 门禁覆盖主轮完成而子任务真在运行、子任务同轮完成、旧库存重放、新轮重开、当前所有者冲突和来源变化。15:39:49 修复包通过构建。[回放](../../../../scripts/check-companion-lifecycles.mjs#L1426) · [构建结果](../../PROJECT_STATUS.md#side-rollout-completion-build-261123)
4. 16:44:52 实载后，#2 中原误报组和十条已准入的子任务全部完成。主任务随后开启新轮，#12 恢复进行中，旧子轮保留完成。Main 收包和 Float 折叠态应用已对账。双端可见展示和运行中子轮自然完成的实机转态待验。[实载与轮次对账](status-read-investigation-261116.md#side-rollout-completion-reload-261123)

<a id="main-turn-second-completion-261123"></a>

### 主轮整秒完成证据被旧开轮挡住

1. 本次核对沿用 S02、S04。15:39:49 实载版在 19:18:46 的浮窗 #170 仍把两条已结束的主轮算作进行中。Host 记录的开轮分别是 17:39:28.860 和 18:04:45.439，原生结束分别为 18:03:56 和 18:13:50。当时已准入的子成员均完成。包 #173 已应用，宿主到 Float 的转发持续。第二条任务在 19:21:17 开启新主轮。[现场回读](status-read-investigation-261116.md#main-turn-second-completion-observation-261123)
2. 独立 0.171.0 的 `thread/turns/list` 与对应 rollout 均确认原主轮已结束。App Server 历史对同一 ID 返回整秒开轮。回放中，rollout 完成导入从缓存取整秒起点，终态采纳把该时间当作更旧。原生未读触发的定向补读也复现了这个缺口。完整库存继续保护直接观测的运行状态，精确终态由完成通路结算。
3. 同一已知主轮、同秒且缺小数的成功完成证据，在直接完成、rollout 和定向补读中复用现有毫秒起点。不同轮、较早秒、较早精确时间、主子状态和审批裁决保留原结果；同秒完成的终点不早于开轮。[起点对齐](../../../../preload/codex/inventory-turn-fields.cjs#L70) · [完成通知](../../../../preload/index.js#L4920) · [定向补读](../../../../preload/index.js#L6139)
4. 反例回归和原精确中断保护进入既有生命周期门禁，总数 299。现场粒度回放中，旧版拒绝，新版直达完成；不同轮、较早秒和较早精确起点三项被拒。完整 `node scripts/codex-build-stop.mjs --closeout` 返回 rebuilt / build-passed。新包待重载后核主轮自然完成、真实新轮及 Float/Main。[门禁](../../../../scripts/check-companion-lifecycles.mjs#L782) · [构建结果](../../PROJECT_STATUS.md#main-turn-second-completion-build-261123)

<a id="shortcut-read-reconciliation-261120"></a>

## 11 月 20 日快捷键和读态接续

1. 本轮依 11 月 20 日确认方案及 B09、RAW-222 实施。V7 保留根任务、真实主停态和各成员历史。机器委派仍挂接时，已证实的中断时间须早于当前已完成主轮的开始，且当前连接的请求、活动、Plan 和 Goal 证据均允许，旧中断才退出根相位归约。热态上一／下一、待输入、已完成未读和快速查看消费已发布的可信来源切片。完全冷态的触发当次结束。Codex 映射缺失时后台核同一目标的库存索引。待输入和完成未读的回执按选中实例结算。[状态验收](native-status-parity-plan.md#post-update-acceptance) · [缓存设计](../../261120/eypc-shortcut-optimization/jump-cache-component.md#组件职责)
2. 断线期间，所选根任务已有明确的完成未读时，复用同一账号、本机和同一完成实例的原生持久集合补读。路径、绑定、连接代次和完成实例在异步读取后复核。实时读通知在写入前也核对原打开的完成实例。当前版本的实时通知只带会话读态和账号上下文。观测期内同会话先后打开或再次完成时，无法确定归属的旧回执保留新轮未读。连接换代或观测期结束后，原生独立读态按当前入口处理。同组成员的读态变化发布至同一个 V7 包。[启动与回执](../../../../preload/codex/desktop-open-observation.cjs#L167) · [原生未读检查](../../../../scripts/check-companion-native-unread.mjs#L54)
3. 18:46–18:47 旧宿主的十次样本，选目标用时 0–1 毫秒，派发用时 73–88 毫秒。18:33 的宿主握手与 18:41 的本地产物标识不同。macOS 当前能读取同一应用的前台状态，Codex 目标线程可见还需独立取证。18:57 对照时当前对话仍在原生未读集合。19:37 的持久状态将当前 owner 记为 `signed-out`，同时留有两个账号桶。这时账户绑定无法核实，等当前 owner 可证后再取确已读却标未读的目标。Magpie 请求样本在故障窗口缺少新换号、429 或明确额度错误。
4. 配对时先核对同一套 uTools 加载标识，并将运行诊断设为 `debug`。测试进程显式启用 `EYPC_CODEX_OPEN_BENCHMARK=paired` 后，前 20 次合格 Codex 全局跳转按五对 AB、五对 BA 分配，每次只派发一次。A 走原深链，B 显式指定相同的运行应用。派发前目标失格不会占用试次。每对核对应用进程、目标线程和 Codex 前台状态。实测还要恢复相同的起始前台和当前会话。诊断用 `operationId` 关联 `shortcut-enter`、`target-selected`、`open-readiness`、`codex-open-application`、`codex-open-dispatch`、`codex-open-foreground` 和 `codex-open-native-read`。从独立可识别的会话主内容区记录目标首次可见、错窗或超时，再比较按键到派发和派发到目标可见两段耗时。[试次分配](../../../../preload/codex/desktop-open-observation.cjs#L213)
5. 19:51:31.622 的 V7 产物已核对构建收据及镜像，源码和产物通过 190 项生命周期检查与 31 项原生读态检查。另有 37 项定向 Vitest 通过。原生读态的扩展测试中有 4 项反例检查在 `981418b` 已复现失败。新版实际加载、同账号已读样本及窗口到达均待现场核验。[交付入口](../../../../dist/plugin.json#L1)
6. 合并后复核仍只找到 18:33 的旧包握手。只读探查了运行中 Codex 的单个窗口，取得无障碍窗口及 Web 区域，未取得精确线程标识。实际到达对照为 0/10，正式路线待同版主内容区取证。
7. 本次复核补齐同一秒内的精确机器中断，以及当前轮请求覆盖补齐或丢失后的归约。缺少实际终止时刻或时间可能重叠的机器成员仍参与判定。实时读态先查原打开范围再写入，应用就绪诊断可用同一操作编号检索。结果和未验项见[合并后需求复核](../../261120/eypc-shortcut-optimization/spec.md#post-merge-requirement-review)。

<a id="post-update-batches"></a>

## Codex 更新后的后续批次

| 序号 | 批次与依赖 | 改造及验收重点 | 当前进度 |
| --- | --- | --- | --- |
| <a id="b07"></a>B07 | R24，连接与来源 | 已建立连接退出才清退实时代次，连接失败按真实进程检查区分。 | 源码与构建通过。需新包实际握手，核重复失败期间的库存是否成功。旧 IPC 到同一运行实例的接替入口待证。 |
| <a id="b08"></a>B08 | R7、R22、R23、R26、R27，成员与置顶证据 | 复用库存的精确成员补读、已接纳空历史和置顶分区。置顶事件走当前刷新队列。 | 源码与构建通过。R22、R23 Side、置顶双向及原生重排待新包验收。机器旧轮的当前待办覆盖待证。 |
| <a id="b09"></a>B09 | R21、R25、R26、R28，V7 根组和动作资格 | 一次归约 Plan、当前交互、主轮、整组、读态和继续资格。 | Plan 热更新、已核主停态展示、空 Side 退出相位归约已构建。R21 原弱中断保护继续适用。两组实机交互与 R26 机器旧轮的退出条件仍开放。 |

<a id="event-codex-update-261120"></a>

E21 · 2026-11-20 14:03:22.886，Codex 更新后的旧桌面实时连接失败。同标识 EyPc 宿主继续应用包。R22 再现根未知，R23 上一轮的主停态被 Side 缺证遮蔽，本聊天当前轮首发为进行中。14:16:36 的守护进程回读进一步限定了历史与实时的来源范围。[更新后实机与时延](status-read-investigation-261116.md#post-codex-update-261120)

<a id="event-machine-stop-261120"></a>

E22 · 2026-11-20 14:23:07.486，EyPc 发布 #1867。主轮已完成，旧机器中断仍进入整组归约，浮窗应用待继续组。R26 加入后续的成员补证与 V7 归组验收。[同组三成员回读](status-read-investigation-261116.md#post-update-machine-stop-261120)

<a id="r27"></a>

### R27 · 原生置顶变化被未读解析和库存预读拖住

1. 原包重开后，本聊天的原生置顶和 V7 图钉一致。后续原生手动位置从第 3 变为第 6。旧代码需未读解析成功才感知镜像，静默回读也会走过刚到达的置顶增量。既有刷新先读活动与归档清单，再走短期库存缓存，排序仅取 JSON 镜像。实机量到一次预读 4.716 秒。[重开与重排](status-read-investigation-261116.md#reopen-parity-261120)
2. B08 已解开未读解析，镜像变化或有效分区通知直接请求当前 Codex 刷新，读取原生分区及顺序。留存旧版镜像兼容，图钉与相位分开。新包需验证置顶、取消、移分区、本地叠加、重排及各段时延。[续修设计](native-status-parity-plan.md#reopen-parity-plan-261120)
3. 11 月 24 日再次测到 34 秒及 43 秒。B08 的触发路径已生效，库存仍是分区更新的公共等待点。B14 将原生分区回读与已验证的单任务写回接到 V7 的独立提交口。[B14–B16](#native-pin-batches-261124)

<a id="r28"></a>

### R28 · Plan 完成后的待输入只在冷读恢复

1. 原包重开后，原生已完成轮的 Plan 使 #24 显示待输入，精确原生请求数为零。源码中 Plan 解析器输出 `planReady`，热路径却把永为假的 Plan `pending` 当成等待条件。新 Plan 到达时热路径缺少就绪事实，上次冷读有 Plan 时仍可正常展示。[实机与时延](status-read-investigation-261116.md#reopen-parity-261120)
2. B09 已将当前轮 Plan 产物接回现有修订归约。原生请求和 Plan 产物各有独立生命周期，旧轮或旧修订的 Plan 不接管。待验新 Plan 生成、实施、取消和 Side 当前审批并存。[生命周期入口](../../../../preload/index.js#L9899) · [V7 归组](../../../../preload/companion/task-kernel.cjs#L1830)

<a id="event-reopen-parity-261120"></a>

E23 · 2026-11-20 14:33:40.102，重开后同标识旧包重新握手。确认运行中置顶、已有 Plan 待输入和 R22 仍未知。后续回读到手动重排及相同 Plan 聊天开启下一轮。登记 R27、R28。[同版时序与回执](status-read-investigation-261116.md#reopen-parity-261120)

<a id="event-reopen-parity-build-261120"></a>

E24 · 2026-11-20 14:58:19.889，前置 closeout 返回 `rebuilt / build-passed / exit 0`。V7 / `host-76820ccd4e3888194fd9` / `renderer-9a264f891dc65f33aae9`，源码输入摘要、成功回执、`public` 与 `dist` 身份一致，105 组镜像逐字节相同。构建链的合同、类型检查和 uTools 校验已通过。已有实机样本仍绑定 14:33 旧包。尚缺本版握手、当前原生审批和清读端到端验收。本轮调整了既有连接与归档样本的进程夹具，额外独立测试未运行。[候选包入口](../../../../dist/plugin.json#L1) · [最新现场](status-read-investigation-261116.md#reopen-parity-261120)

<a id="two-month-topic-self-check-261119"></a>

## 双月自查 · 分批文档、风险反查与读态纠偏

写回于 2026-11-19 21:59（上海时间）。自查窗为 2026-09-19 至 2026-11-19，本次取证截至 11 月 19 日 21:53。范围是 `SPEC-261114-CODEX-STATE-SYNC` 及直接相关的前序决定。按当前本机 Codex 索引筛出候选，再查可读用户消息、相关公开答复、专题正文及已有回执。

| 序号 | 主题与原决定 | 已有证据、当前结论及建议 |
| --- | --- | --- |
| 1 | 分批与写回。11 月 19 日 14:53:44 要求先交全链方案，14:54:06 决定本聊直接负责，15:00:33 要求整合分批计划、执行进度、统筹和可抽取规则。15:57:29 才授权首批实施，18:51:25 另授权 B04–B06 并要求真验后更新原文。 [11 月 19 日原对话](codex://threads/01a1f26b-a20e-7782-b3cb-c5df0edb22ab) | 15:04:44 的回执交付文档和索引，首批当时待执行。B01–B06 的构建、同版加载及逐项验收由后继回执推进。沿用原任务根和同一进度台账，按用户决定、构建、加载和验收各自的时点更新。适用 EP-M01、EP-M03、EP-M05。 [首轮文档回执](#event-docs) · [实施范围](raw-requirement.md#v7-execution) · [各批进度](#parity-batches) |
| 2 | 风险与关系反查。11 月 19 日 14:53:44 要求八条风险回到真实事件顺序，并说明判断归属和阻断失效。15:00:33 允许借助 SQLite 及索引链接资料。 [原方案要求](codex://threads/01a1f26b-a20e-7782-b3cb-c5df0edb22ab) | 本次用专题 SQLite 反查，R1–R8 各一条且锚点有效。R22 可回原交付和现场，E19 可追到接替的 E18。写回前的索引基线为 9 份资料、209 条关系、21 条事件。正文持事实，JSON 声明关系，SQLite 作查询投影。沿用专题现有做法，跨项目采用范围留总体审阅。 [索引入口](README.md#lookup) · [初次反查回执](#event-index) · [E19](#event-r22-build) |
| 3 | 读态和继续资格。10 月 13 日确定主待输入优先并核活动 Side。10 月 30 日明确当前 Plan 待输入优先展示，并保留真实的原生未读。11 月 5 日要求从 Codex 点开后确认清读并固定实现通路。11 月 6 日受控回执记录派发、随后原生实际清读及无关成员读态。11 月 19 日 15:44:49 要求区分已完成主轮被历史 Side 误拖入停态与真实当前中断。20:40:33 具体要求核根卡、未读入口、继续资格及 R21 同轮首包。 [10 月 13 日原话](codex://threads/01a133ed-d417-74d0-8d8d-6deb2ae8e9aa) · [10 月 30 日原话](codex://threads/01a18b5f-eea8-7f41-8155-cdf2b83b1e16) · [11 月 5 日原话](codex://threads/01a1a941-6342-7963-9247-9c22eea96980) · [11 月 6 日受控回执](../../261106/task-state-recovery/task-card.md#2026-11-06-受控实机核验) · [11 月 19 日历史 Side 纠偏](codex://threads/01a1edde-e361-7b80-9728-ef4147e4dfd8) · [两组验收指令](codex://threads/01a1f26b-a20e-7782-b3cb-c5df0edb22ab) | V7 按当前 Turn 和成员待办判断相位，原生读态控制未读入口，继续资格绑定准确根和写前复核。E13–E14 的同版现场覆盖完成组清读，停态组清读、双 Side 交叉审批和 R21 修复版首包已有回放。E18、E19 都有前置 `closeout` 构建回执。E19 接替 E18 的本地产物，既有宿主握手绑定 E12。专项差异按同版原生事件顺序补验。适用 EP-M02、EP-M03、EP-M04。 [原继续规则](../../requirements/task-recovery-actions-raw-001.md#L15) · [现场与反例](status-read-investigation-261116.md#r21-retest-261119) |

### 实际读段

已读当前本机索引所定位的 16 个候选对话。下表时间为相应可读用户消息或所在轮次的首尾，末次公开答复在必要时另查。折叠与循环等相邻话题用于核定状态纠偏的范围。

| 序号 | 原对话及读段 | 可复核材料 |
| --- | --- | --- |
| 1 | 10 月 10 日 09:37 至 12 日 10:25。待输入缺失、取消后残留、进行中误归待继续及分批留痕。 | [修复待输入状态识别](codex://threads/01a12374-d2b5-7b41-b778-d6335560dcf2) · [当时验收](../../261010/0937-gpt-input-compat/verify.md) |
| 2 | 10 月 13 日 14:23–18:54、19:40–20:55。主子跟随、Side 待答、子完成未读及实机证据边界。后段最后一轮要求继续追子终态，未见末次公开答复。 | [主任务跟随规则](codex://threads/01a133ed-d417-74d0-8d8d-6deb2ae8e9aa) · [完成状态续查](codex://threads/01a13510-b243-7380-93ec-856f74b1d5e3) · [现场记录](../../261013/1425-codex-side-phase/lifecycle-verify.md) |
| 3 | 10 月 18 日 12:07 至 19 日 10:17、10 月 25 日 15:51–20:16、10 月 30 日 13:54–14:21。未知根、重载核验、短暂待继续和 Plan 待输入优先。 | [状态异常修复](codex://threads/01a14d31-ae0d-7671-a811-c19e90549918) · [状态日志核验](codex://threads/01a1720a-f462-76a3-a99f-aceb6a2d3cd4) · [待输入优先级](codex://threads/01a18b5f-eea8-7f41-8155-cdf2b83b1e16) |
| 4 | 11 月 5 日 09:09–15:28、6 日 12:17 及 16:24–16:27、10 日 12:22–16:28。清读通路、完成未读反馈、折叠及读失败边界。6 日 12:17 原话仅报异常，未见同聊完成回执。 | [未读联动](codex://threads/01a1a941-6342-7963-9247-9c22eea96980) · [完成未读反馈](codex://threads/01a1af13-8a63-7c91-82d5-3af924ccad48) · [折叠](codex://threads/01a1aff5-a99b-7450-8cf2-e554bb4acaa5) · [任务状态排查](codex://threads/01a1c3b1-8d16-78d3-aa2a-c1f8be143b7d) |
| 5 | 11 月 13 日 08:42–16:25、11:50–14:54。实施与继续的真实通路、人工安装边界、用户质询自然重建、未读与待输入循环。 | [任务执行通路](codex://threads/01a1d25b-6069-79a2-9453-d8f699337f54) · [未读及循环](codex://threads/01a1d307-8d7e-7ee0-866f-021c65e19caf) |
| 6 | 11 月 14 日 20:42 至 16 日 09:50、16 日 10:11–13:15。原状态流范围、冷启动未读选择、后继共享内核限定实施及 Hook 反馈。 | [协议及未读冷启动](codex://threads/01a1da14-2fa1-7ab3-aa58-a24ebed05ffa) · [状态误判修复方案](codex://threads/01a1e21f-555c-72a3-926c-47c894add9cf) · [分轮规格及回执](raw-requirement.md) |
| 7 | 11 月 18 日 16:56 至 19 日 15:44、19 日 14:08–21:26，公开回执分别读至 16:16、21:51。完成恢复、owner 等待、历史 Side 纠偏、V7 分批、实机范围及 R22。 | [分支完成状态](codex://threads/01a1edde-e361-7b80-9728-ef4147e4dfd8) · [专题原对话](codex://threads/01a1f26b-a20e-7782-b3cb-c5df0edb22ab) · [现场记录](status-read-investigation-261116.md) |

### 缺证与待判断

1. 9 月 19 日至 10 月 9 日未定位到本专题的可读原对话。RAW-221 的 9 月 15 日原始登记作窗前对照。11 月 6 日的继续和 Plan 决定已有需求登记及受控验收记录，精确原对话待定位。其他宿主、未登记检出与附件原图未计入本次覆盖。 [RAW-221](../../requirements/shared-raw-221.md#L16) · [11 月 6 日现场记录](../../261106/task-state-recovery/task-card.md#2026-11-06-受控实机核验)
2. RAW-221 文案仍写成功派发后本地清未读。现有 Codex 样本采用原生确认后清读，并保持相位及根动作资格。建议原需求维护者核对这项局部替代是否应明确标注为 Codex 专用，其他 Provider 的口径按各自原决定和实测另查。 [当前冲突记录](#parity-regression-review)
3. 新包握手、R21 的同轮运行首包、停态组清读、双 Side 交叉审批及 R22 原卡渲染仍待原项目验收。总体若选作复用样例，可采用已核实的分批台账、风险反查和证据边界。正式规则采用与其他项目的共性判断沿总体原入口审阅。 [原实机顺序](native-status-parity-plan.md#controlled-parity-followup)
