# EyPc 本地运行适配器

- adapter_version：1；project_id：eypc；repository_roots：从本文件所属检出根目录解析。
- command_owner：开发收尾的 `npm run build` 与自动 Hook 由 [Build And Core Version Sync](documentation.md#build-and-core-version-sync-required) 维护；需要独立工作目录时才使用 [隔离构建脚本](../../scripts/build-isolated-utools.sh#L1)。
- state_namespace：自动 Hook 的摘要和检出级构建锁位于 Git 忽略的 `.codex/build-hook/`，不保存构建原始输出；隔离构建使用 `eypc-utools-build.*` 临时目录并输出 `build/`。均不创建端口或自启动服务。
- secret_boundary：只复制构建所需目录；不读取或输出账户凭据。
- release_provider：unsupported；此适配器不发布远端。

| 操作 | 能力 | 入口与证据 |
| --- | --- | --- |
| status | 只读 CLI | 检出根运行 `node scripts/read-eypc-task-state.mjs --check-version`，可选 `--dir=<端点目录>`。[实载核对](#loaded-core-version-check) |
| build | 支持 | 开发收尾走上方构建主本的前置 `closeout` 与同步 Stop，按同一检查器回执核对构建及产物身份。 |
| 隔离构建 | 支持，按明确需要选择 | `sh scripts/build-isolated-utools.sh` 使用临时目录，不改写检出的 `public/`、`dist/` 或 `build/`；输出可直接交给 uTools Developer Tools 的 `BUILD` 目录。不作为自动 Hook 默认入口。 |
| 本地替换 | 支持，须单次授权 | [替换入口](../../scripts/apply-local-utools.mjs#L1)要求明确提供候选包、已安装包及两者 SHA-256；身份和原生模块一致、旧包无人占用后才备份并原子替换。`--check` 只读，`--apply` 写入；不关闭宿主。 |
| start | 仅 macOS 宿主 | 用户明确要求加载本地插件时，可用 `open -a /Applications/uTools.app` 启动已安装的 uTools；无项目端口。进程与实际插件加载需另行核对，启动命令成功不等于插件可用。 |
| stop / restart / debug | 不支持 | 不终止现有进程或管理端口。 |
| release | 不支持 | 本地产物不构成发布。 |

<a id="loaded-core-version-check"></a>

实载核对复用同一次本地只读快照和握手，不触发构建或任务刷新。`sourceCoreVersion` 是当前源码代际。`host` 含握手和实载 identity。`artifact` 读本检出 `build/runtime-identity.cjs`。`lastSuccessfulBuild` 读构建状态缓存。`artifactVsLastSuccessfulBuild` 比较后两者。退出码只看 `status`。`match` 是代际、Host、Renderer 和生成时间一致。`same-content` 是前三项一致而生成时间不同。二者均退出 0。`mismatch` 是源码代际或资产不符。`unverified` 是端点、握手或身份缺失。二者均退出 1。参数误用退出 2。CLI 只比较标识。源码输入和完整产物仍走[构建主本](documentation.md#build-and-core-version-sync-required)。[核对实现](../../scripts/read-eypc-task-state.mjs#L204)

构建包含当前检出中相关源文件的未提交改动。加载前须区分开发插件目录和已安装包；不覆盖正在运行的 asar，也不把构建成功当作宿主验收。回退需退出宿主后人工核对并恢复输出的备份。

<a id="float-upper-edge-drag-acceptance"></a>

## macOS 水球与卡片上沿拖动验收

这项验收适用于改动紧凑浮窗的预留窗口、坐标、拖动、落点保存或展开方式时。现场先核对当前 uTools 的实载版本。[L-实载核对](#loaded-core-version-check)

1. 从屏幕右侧下半区拖动水球或紧凑卡片到右上角，经过预留透明窗口先到菜单栏下沿的阶段。水球或卡片应继续跟随指针，直到可见内容到达工作区上沿。原生窗口一开始就在上沿时也检查一次。
2. 松手后核对实际落点。重载插件后应恢复到该位置。悬停展开和收起时，水球或卡片应留在同一位置。
3. 自动回归应启用预留窗口，模拟原生窗口对上沿的钳制，并分别断言可见内容坐标及实际保存坐标。现场逐项记录拖动、保存、重载和展开收起。构建和模拟回执分别登记。[L-上沿拖动回归](../../tests/platform/codexFloatWindowBridge.test.ts#L1223) · [L-故障复盘](../specs/260915/float-edge-rail/windows-diagnostics-review.md#macos-float-upper-drag-261210)

<a id="companion-task-count-acceptance"></a>

## Companion 任务数与展示验收

2026-11-24 用户选定的 F1。核对 EyPc 当前任务数、角标、分组或图钉时，直接读现有任务包及其展示回执。

Codex 现场对账读取用户正在使用的 Desktop 实例。以该实例的原生任务和当前 EyPc 实载包逐条核对进行中、待输入及同包回执。[在用实例验收记录](../specs/261114/codex-state-sync/delivery.md#running-desktop-parity-261203)

1. 在当前 EyPc 检出根目录运行 `node scripts/read-eypc-task-state.mjs`。脚本支持 `--summary` 时可用它直接读取 `rootCount`、`badgeCounts` 和 `groupCounts`。逐条核对用完整输出，跟踪发包和后续回执用 `--watch` 只读监听已运行的宿主。[脚本入口](../../scripts/read-eypc-task-state.mjs#L1)
2. 按 `hostGeneration`、`packageRevision` 和 Main、Float 各自当前的 `windowGeneration` 配对包与回执。从 `consumerReceipts` 或监听的 `receipt` 事件取实际值。匿名 `taskRef` 只在同一宿主代次内配对。[回执出口](../../preload/companion/task-state-bridge.cjs#L1)
3. Main 用可见 `presentation` 回执的实际 `counts` 核对同包 `views.counts` 的 `active`、`input`、`unread`。展开 Float 用可见 `row` 回执按 `taskRef` 核对 `views.groups`、任务相位和图钉来源。有置顶计数字段时分别报原生置顶、本地置顶和置顶组，可从摘要的 `pinCounts.native`、`pinCounts.local` 和 `pinCounts.group` 读取。同一任务可以同时计入原生置顶和本地置顶。
4. 仅收包或应用、隐藏、折叠、视口外、回执缺失或字段不全时，记录实际阶段，展示标为待核验。首包未完整或相关数据仍在核验中时，保留该状态。真实零值须有完整包和相应字段支持。宿主或窗口换代后重新配对。匹配的可见回执与包内值不一致时，记录包号、窗代和对应字段或匿名任务引用。
5. 任务数和展示验收只采用脚本及同包回执。核验时保持窗口当前状态，缺少可见回执按第 4 项登记待核。若发现差异，沿原专题处理。[同包实测凭证](../specs/261114/codex-state-sync/status-read-investigation-261116.md#script-display-f1-261124)

Codex、Orca、Cursor 和 Claude Code 的原生状态按[项目状态对账入口](local-context.md#project-skills)逐来源核验。2026-11-16 的开发收尾 F1 走[构建主本](documentation.md#build-and-core-version-sync-required)。

<a id="companion-incremental-sync-acceptance"></a>

## Codex 增量同步验收

```bash
node scripts/read-eypc-task-state.mjs --check-version
node scripts/read-eypc-task-state.mjs --summary
node scripts/read-eypc-task-state.mjs --watch
node scripts/read-eypc-task-state.mjs --check-transitions --expect=manifest.json --replay=events.ndjson
```

1. 用 `--check-version` 固定实载身份。现场清单从同一份版本回执取 `host.hostGeneration` 和匹配的制品 `artifact`，分别填为 `hostGeneration` 和 `hostIdentity`。回放内有旧版任务包则报 `host-build-mismatch`，缺正向握手或构建身份则报 `host-build-unverified`。从 `--summary` 和 `--watch` 分别读活动名单、归档名单、父子关系和轮次覆盖，再看全来源 `firstComplete`。覆盖回执核对 `sourceGeneration` 和 `readGeneration`，`deferred` 记为后台待补。`firstReadbackAt` 记录首个成功定向回读。首批可用的时间以样本首次全部出现在正确包内为准。活动名单回执的 `verified-index` 表示原生库与落盘文件已对齐，`verified-cache` 表示复用已核实覆盖。重读次数以 `listReads` 的分段增量为准。
2. 先从独立原生记录取得匿名根与成员、Turn、时间精度和预期状态，写入 `manifest.json`。用 `--check-transitions` 核对当前一帧，热更新验收加 `--replay` 对照事前开始的 `--watch` 记录。秒级观察保留原秒。超出诊断成员上限时看 `codexMemberTotal`。只有诊断覆盖已证明包含该范围，才判定目标漏收。
3. 正常和有持久证据的断线热更新分别验 P95 ≤ 2 秒和 ≤ 5 秒。每组至少 20 条匹配的独立原生事件才可判通过。冷启从宿主握手计时，首批有缓存 ≤ 3 秒、无缓存 ≤ 5 秒，Codex 全量核清 ≤ 15 秒，全启用来源可取证时 ≤ 20 秒。冷启超时期间，动态更新继续按自身证据发布。重复通知目标 P95 ≤ 1 秒，活动普通分页、归档分页和活动快索引分页的增量均为 0。歧义补读按每条实发回执核 1 秒截止。
4. Main 角标与 Float 的相位、分组、图钉和按钮沿[同包回执](#companion-task-count-acceptance)配对。继续资格还需核对应根组的只读派发门。实载、统计样本、来源失联和窗口可见各记自己的核验结果。[实施与回执](../specs/261114/codex-state-sync/delivery.md#incremental-state-sync-261126)
5. 热更新回放在清单加入 `"hotUpdate": true`。每项带 `memberRef`、`turnRef` 和 `connectionMode`。`normal` 对应事件发生时该成员已有可信订阅，`disconnected` 对应桥失联且有独立持久证据。先启动 `--watch`，订阅和落盘事件的模式回执随流输出为 `inventory.hotUpdateEvidence`。可提供匿名 `nativeEventRef` 区分同轮的多次事件。脚本按前帧和首个正确包的 `publishedAt` 打分，分别报两组样本不足、漏收、错包和超时。歧义补读用 `queuedAt` 从原成员的 `targeted-dispatch` 回执核实际发出。长时监听可用 `--watch --task-refs=<匿名根引用,匿名根引用>` 只保留目标任务行和全包统计，宿主换代后需更新引用。冷启动另轮核验时可单独运行首批和分段覆盖检查。[架构交付](../specs/261114/codex-state-sync/delivery.md#v7-hot-sync-architecture-261126)
6. 同包名单对账在清单加入 `roster`，由 `packageRevision`、`providers`、`groups` 和独立原生 `roots` 指定范围。每条根填写 `taskRef`、`provider` 及在该范围内的 `groups`，需要逐成员对账时填写 `memberRefs`。对账进行中角标可填写 `activeBadgeRefs`，沿动态窗、图钉和可打开资格计算。回放使用未筛选的完整包，报告缺项、多项、重复项和错组。范围或成员证据不齐时登记待核。
7. 待输入热更新同时填写 `requestRef`、`memberRef` 和 `turnRef`。`requestEdge` 缺省为 `opened`，解除可填 `resolved`、`cancelled` 或 `execution-started`。已独立证实的开放时间用 `expectAt`，结束时间用 `requestClosedAt`。R6 允许已关的极短请求保留开闭和未入包记录，可发布期间仍开放却遗漏则单列漏收。Float 的继续按钮用同根 `turnRef` 和只读 `continueDispatchAllowed` 联合验收。采样或窗口回执早于发包时，时间结论待核。[本批交付](../specs/261114/codex-state-sync/delivery.md#v7-evidence-admission-261202)
8. 开放窗内逐版核同一请求。完整包的漏收记录首个错版，缺开放字段或缺版则待核。`missingRevision` 给出第一处可能落入开放窗的缺版，`receiptBoundAt` 给出该版应用回执能确认的最早发包上界。原生解除后仍存在的请求记迟关，见到第一处正确关闭包时记录 `closePackageRevision` 和 `closeLatencyMs`。确认关闭后再次出现记复开。[L-开放窗回放](../specs/261114/codex-state-sync/delivery.md#async-question-continuity-261202)
9. 新版定向回读及 `rollout-observation` 按匿名成员、Turn 和明确的结果配对。时延只采用 `admission=admitted` 且 `packageRevision` 等于首个正确包的观察。`held`、`expired`、`duplicate` 各保留自己的裁决。落盘观察提供 `nativeEventAt`、`callbackAt`、`parsedAt` 和 `decisionAt`，用同包时间和两窗回执继续核对。[L-换轮与补读回执](../specs/261114/codex-state-sync/reinstall-live-parity-261207.md#implementation-261207)
10. 新对话延迟时，查看同一成员的 `targeted-dispatch`。有 `requestedAt` 才算已发出。`dispatchReason=registry-drift` 表示项目登记已变化，定向读取仍已发出。缺实发时间时可按 `dispatchReason` 区分超时、登记暂不可读、会话文件未就绪或轮次已变。已发出后仍未更新时，另查 `codex-task-sync` 的 `inventory-targeted-read`，其中 `held` 和 `project-unverified` 表示归属待核。旧包缺原因时不能据此推定超时。[L-新对话延迟记录](../specs/261114/codex-state-sync/delivery.md#codex-new-thread-lag-261213)
11. 冷启动按同一宿主握手计时，分开记录首次 Codex 核清和首次全来源完整包。对照 `codex-inventory-guard` 与 `codex-inventory-read` 的 `firstRegistrations`、`confirmedAdditions`、`emptyAdditions`、`rejectedAdditions`、`registrationGaps` 和 `registrationIssues`。逐条通过数仅说明边和轮次核验结果，整批是否合并看 `registrationsMerged`。还要核实 `attachmentRetried`、`attachmentVerified`、`spawnCheck`、索引首尾、项目和归档变化。关系分段出现 `unverified-project` 时检查主任务归属、`unresolvedProjectCount` 与 `heldEdgeCount`。保留旧关系不增加打开权限。
12. 索引失败从 `codex-inventory-index` 核对驱动、限时、`firstOutputMs`、`lastOutputMs`、`receivedBytes`、`timerLagMs` 和 `deadlineFired`。显式限时取消按 `timeout` 记录。单独的 `query-killed` 不能确定谁终止了读取。收到部分输出不能视作成功，也不能只凭计时延迟判断数据库锁定。普通索引与名单前后两次独立核实分开看。
13. `warmRoots` 记录与子任务发现重叠的主任务预读。对照候选数、轮次返回数、正式读取采用页数、目标请求数、失败数和结束预读后等待在途请求的毫秒数。后续 `turnMs`、`goalMs` 是主读取阶段并行耗时。目标缓存命中可能来自本轮预读，不与预读数相加。全量缺口、公开包缺项、角标采样和屏幕显示分开记录。[L-冷启动首次回读](../specs/261114/codex-state-sync/delivery.md#codex-inventory-retry-261215)

14. 异步提问与执行并行时，按当前成员、同一轮和请求逐项核对。根任务应只在 `groups.active` 出现一次，`pendingReply` 为真，`badgeMembers.active` 和 `badgeMembers.input` 各含可打开的根一次。检查主窗、浮窗计数、展开行的「待回复」和待输入快捷入口。逐一回复后，最后一个请求消失才撤提醒。阻塞输入、审批、Plan 确认、真实结束分别核对。
15. 核对 `codex-task-sync` 的 `context-compaction` 记录。只有收到当前成员同一轮的实时开始才保护已有运行，最长 120 秒。完成、过期后检查定向回读。只有历史完成项或未收到开始时，记录覆盖不足。沉默时长不能代替压缩时长。[L-异步提问与压缩](../specs/261114/codex-state-sync/delivery.md#codex-async-compaction-261215)
16. [L-独立主对话](../specs/261114/codex-state-sync/delivery.md#codex-independent-question-261215) 在断线时补读。核实由代理创建、未归档、无父级、在册且可打开，按第 14 项对照同一成员、轮次和问题。运行角标已有该根时，出现问题只新增待输入计数。用待输入快捷键验证打开同一根。逐一回复应只移除匹配请求，仍有问题时保留提醒。核对换轮、转为子对话、归档和来源冲突时不会借旧资格引入新提醒。机器子任务、内部评审、未读与原有阻塞规则保持不变。只留匿名回执。

<a id="codex-visible-experience"></a>

### 新建、续跑与浮窗一秒体验

1. 先按 [#-实载核对](#loaded-core-version-check) 记录宿主代次和身份。在原生执行前启动 `node scripts/read-eypc-task-state.mjs --watch --experience-capture`，只在本地保留本次对账所需的匿名 NDJSON。首份完整快照会加监听起点。此模式不能与 `--summary` 或 `--task-refs` 合用。按上节的 `--check-transitions --expect=manifest.json --replay=events.ndjson` 核对。
2. 每项沿用 `taskRef`、`memberRef`、`turnRef`、`phase` 以及必要的成员状态。把独立确认的本轮原生开始毫秒填入 `expectAt`，`expectAtPrecisionMs` 取 1 或 1000。秒级起点使用整秒乘 1000。不能用收到通知或发现文件的时刻替代。时间区间跨过 1000 毫秒、时钟倒序、首包前未监听或缺版时，相关项待核。
3. 在该项增加 `experience`。其中 `kind` 取 `new`、`resume`、`tool`，分别对应人工新建、续跑和工具新建。填写目标浮窗的 `windowGeneration`、预期分组 `group` 和场景 `surface`。展开用 `expanded`，折叠用 `folded`。折叠另填 `badgeMembers`，以独立核对的匿名根引用数组分别给出 `active`、`input`、`unread`，包括空数组。勿从待核的角标直接抄录预期。
4. `experience.items[].stages` 分开展示定向读取、首个匹配包、首个正确包、应用和可见时间。`targeted-response` 按成员及请求和响应时钟与 `targeted-inventory` 的轮次配对，`queuedAt` 为唤醒起点，`enqueuedAt` 为进入队列的时刻。先收到的空页若无对应轮次，单列原始阶段，不充当本轮成功。收起时按同包应用和可见角标的较晚时刻算，切换形态不重置原生起点。隐藏、透明、数量截断为 `99+`、窗口代次变化或缺少同包回执均须保留缺证原因。
5. 每次展开用独立的 `expansionId`，分别核对 `frame.firstFrame` 和随后任务行。较晚展开或已进入另一轮时，在 `experience.expansions[]` 按次填写 `expansionId`、`memberRef`、`turnRef`、`phase`、`group` 及必要的成员状态。延后正确不会覆盖首帧错误。快照只保留同窗最近 12 个展开首帧，完整序列依赖事前监听。DOM 可见采样仍需结合真实屏幕手测。
6. 先分开读目标、DOM、屏幕、连续性、全量覆盖与订阅结论。浮窗 `evidence=dom` 是页面采样，首个样本即使正确也不能说明屏幕首帧正确。动态页填写 `tab=dynamic` 和真实分组。已完成、隐藏、项目页对应 `completed`、`hidden`、`projects`，此时分组可以为空。跨形态仍沿用同一原生开始时间。迟到的旧轮包会单列回退，不覆盖已经测得的首次正确时间。
7. 屏幕证据写入该项的 `experience.screenEvidence[]`。每条填独立的匿名 `evidenceRef`、`source`（`manual` 或 `recording`）、`kind`（`visible` 或 `first-frame`）、`surface`、`observedAt`、`precisionMs`（1 或 1000）、`windowGeneration`、`packageRevision`、`taskRef`、`memberRef`、`turnRef`、`phase` 和 `outcome`（`correct`、`mismatch`、`missing` 或 `unconfirmed`）。核对交互时带上 `requestRef`、`requestEdge`。展开需给 `expansionId` 和 `tab`，动态页另给 `group`。只有可见名单完整才可用 `completeRoster=true` 证明漏显。折叠需给 `counts` 三类实见数字和原生独立核过的 `experience.badgeMembers`。只在连续观察早于开始且能锁定首次正确时填 `firstCorrect=true` 及 `observationStartedAt`。晚于一秒才看到一次正确，不能据此断定首次正确超时。
8. 独立核对原生变化范围时，在清单顶层用 `nativeHistory[]` 声明同宿主观察。每条带唯一匿名 `evidenceRef`（与 `taskRef` 同格式）、`source`（`native-event`、`recording` 或 `manual`）、`taskRef`、`memberRef`、`turnRef`、`phase`、`expectAt` 和 `expectAtPrecisionMs`。连续观察到状态仍成立时才给含末端的 `throughAt` 及本例涉及的成员、轮次、请求、未读和动作状态。无末端只用于给其他轮次划界。另一个成员的独立活动、同轮的第二问都要分别对照。历史只参与核验，不能增加计数。正常订阅和断线补读分别按原生事件去重，来源回执缺失、歧义或单改标签不计作新事件。手测清单需来自独立观察，脚本不能替代对屏幕和原生来源真实性的复核。

<a id="codex-experience-parts-261214"></a>

#### 长时间观察与回放

在仓库根运行以下命令。选择私有目录中从未用过的子目录。按 Ctrl+C 结束本次监听，确认目录的索引已封口。将命令中的清单路径换为本次实际核对文件。

```bash
capture_dir="$(mktemp -d)/experience"
node scripts/read-eypc-task-state.mjs --watch --experience-capture --capture-parts="$capture_dir"
node scripts/read-eypc-task-state.mjs --check-transitions --expect=manifest.json --replay="$capture_dir"
```

1. 目录和文件分别限定为当前用户可访问。每段最多 24 MiB 或 2000 条，最多 128 段。记录起点、宿主代次、段号、首末事件序号、条数、大小和摘要。保留原始匿名信息，勿把录制或本地路径提交到仓库。旧版一次 17 秒录制有 88 条事件、4 份快照，单份最大 1,670,558 字节，现场流量会随任务数量变化。
2. 按索引逐段复核序号和摘要，取出当前任务、回执行及指定名单核验包。重段和同一事件不能增加样本。旧的单文件回放仍可用。单次回放保留的数据上限为 64 MiB、5000 条。超限时可增加 `--parts=2-4` 等连续范围，保留第一份监听起点，并纳入目标出现前的基线、未闭合请求、第一次正确的包、展开首帧以及后续观察。不能把各段样本数直接相加。
3. 切片仍会校验完整目录。漏段、断流、超限、代次变化、截断尾部或起点未覆盖均须保留缺证状态。跨段证据不全时扩大范围，整轮仍超限时分目标核实并单列覆盖限制。不得以分段通过代替全量验收。[L-复审实施](../specs/261114/codex-state-sync/delivery.md#codex-review-implementation-261214)

<a id="orca-shortcut-foreground-check"></a>

#### Orca 快捷查看

在监听流中按 `inventory.shortcutRead` 的匿名 `taskRef`、`operationRef`、`completionRef` 和包号对照选中、派发、切换请求与返回、提窗返回、前台核查、提交和浮窗显示。只有同一次操作的 `foreground=confirmed` 且 `outcome=applied` 才能说明新版 EyPc 已清本轮本地未读。旧版单独的 `applied` 不能核实前台。后台、目标变更、缺少窗口或完成身份、导航失败、取消和迟到回执都要核实提醒仍可再次选中。下一完成轮另核。Orca 原生读态和 Codex 的一秒目标分别处理。[L-前台确认条件](../specs/260915/shortcut-immediate-read/spec.md#orca-foreground-261214)

<a id="codex-completion-notify-check"></a>

### Codex 完成通知核验

在 Codex 用户级 `notify` 串联 EyPc 转发器时，保留既有回调的参数。确认 `--check-version` 与候选相符，在已归组成员的原生轮次完成前启动 `--watch`。对照 `inventory.hotUpdateEvidence` 中 `reason` 为 `notify-wake` 的同成员、同 Turn 匿名引用、定向回读及完成包。轮次完成和读态由原生回读证据确认。`notify-wake` 只计为完成补读唤醒回执，正常组仍按该成员在事件发生时的可信订阅取样。[转发器](../../preload/codex/completion-notify.cjs#L1) · [接入与现场](../specs/261114/codex-state-sync/delivery.md#codex-completion-wake-261128)
