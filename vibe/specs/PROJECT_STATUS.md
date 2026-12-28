# EyPc Project Status Hub

<a id="interactions-main-261228"></a>

## Codex 待输入与审批生命周期 · 主目录待发布

- **构建**　北京时间 2026/12/28 09:17:43，EyPc V7，插件版本 `1.2.7`。Host `host-8bd2e0961a806848b97b`，Renderer `renderer-bf78618f7db5a4b7bf52`，构建时间 `2026-12-28T01:17:43.722Z`。
- **请求归属**　文件里的普通函数与 exec 包装提问、独立 App Server 的交互请求，以及兼容协议的快照都要核对成员、轮次和实例。调用记录已写完，仍可能在等用户回答。按实际答复逐项关闭，多项提问和审批可以并存。旧轮次快照、重复通知、无明确归属的回执不能清掉当前请求。
- **轮次结束**　阻塞请求随明确终态结束。异步问题允许在完成后接收匹配答复。普通运行标记不会盖掉已确认的请求。保留现有增量同步，旧桌面直连继续暂停。
- **隔离核验**　基点 `0aa18b004dba`，18 个源码、镜像、测试与检查映射文件逐一比对。40 项交互回放、191 项协议和解析相关测试以及 44 项项目检查通过。模拟 240 次开闭和 6,000 次重复通知，重复通知未增加分页或索引读取。主目录四处清单与身份一致，dist 与 build 均为 283 个文件，逐项匹配。隔离构建与主目录仅身份文件中的构建时间不同。
- **发布与验收**　由用户从 [L-主目录发布清单](../../build/plugin.json) 所在完整目录打包。核对开发者项目的作者、描述、主页和平台。实机需在同一宿主核对任务主窗和浮窗的提问、审批、逐项解除及未读。本次构建没有更新现用插件。

<a id="incremental-main-261226"></a>

## Codex 增量同步和前台优先 · 前次构建

- **主目录构建**　北京时间 2026/12/26 10:29:56，EyPc V7，插件版本 `1.2.7`。Host `host-d6f441782b6e4906eb44`，Renderer `renderer-933055f6c59eb5d1a904`，构建时间 `2026-12-26T02:29:56.190Z`。
- **范围**　主线基点 `f1e80ee835ed`。独立候选的 42 个源码、镜像、测试和检查映射文件均已核对。包含前期文件尾读取、索引与调度优化。根、public、dist、build 的清单和身份一致。dist 与 build 的 283 个文件内容相同，主目录产物与隔离候选只有身份文件的两项构建时间不同。
- **同步**　暂停旧桌面 IPC 和重试。文件变化与只读索引定位任务，独立 App Server 定向回读。V7 继续核对同代成员、轮次、提问、解除与未读。受阻后等待排空，优先派发有效前台请求，延续原始期限。没有桌面确认或独立有效证明时，相关归档会在写入前拦截。
- **已核边界**　隔离全量测试 3,390 项、核心检查 44 项通过。相对第十一轮，28,949 条同请求回放无新增时延回退。可写时 12 次全量核清 14.355–14.974 秒，持续慢写有前台请求时 27.316 秒，密集慢查 16 项仍超期。两批启动 CPU 中位数合计较第十一轮高 2.21%，整体降载和实机双窗时效仍待验。
- **交付**　使用 [L-主目录发布清单](../../build/plugin.json) 所在的完整 build 目录，由用户打包发布。请核对开发者项目的作者、描述、主页和平台。当前构建不代表实装，发布后仍需核对同一宿主身份与主窗、浮窗呈现。

<a id="tail-read-release-261223"></a>

## 两轮备用同步与文件尾读取 · 前次构建

- **主目录构建**　北京时间 2026/12/23 19:32:07，EyPc V7，插件版本 `1.2.7`。Host `host-9b26d5531cccac54db66`，Renderer `renderer-295f4b2272f2775e5a97`，构建时间 `2026-12-23T11:32:07.197Z`。
- **来源**　基线 `d5a5fe6`。第三轮减少 SQL 和无变化内核计算，并修复定向读取过期漏读。第四轮校验 ctime，复用完整行和文件尾，最多按需增加一条独立 SQLite 只读连接。27 个合并文件逐字节一致。
- **保留**　独立探测、溢出回退、强制全读和失效重查仍保留。隔离 324/324，32 项门禁通过。SQLite 1536 次各批相同，内核 1201 步和 9 次成员变化对照通过。提交后全套与实载尚未核。
- **清单**　`build/` 与 `dist/` 各 283 个文件且内容一致。根、`public/`、`dist/`、`build/` 的清单和运行身份一致。与隔离候选相比仅 `builtAt` 和 `builtAtLocal` 不同。
- **历史**　该次构建的交付记录保留在此。当前入口见 [#-增量同步和前台优先](#incremental-main-261226)。

<a id="events-release-261223"></a>

## 备用同步和构建清单 · 已发布旧主线

- **主目录构建**　北京时间 2026/12/23 16:38:35，EyPc V7，插件版本 `1.2.7`。Host `host-a8efb388a9076bc1c267`，Renderer `renderer-6823f867d088b02dc50f`，构建时间 `2026-12-23T08:38:35.782Z`。以本次构建身份区分同版本的旧包。
- **来源和范围**　以 `b30a68d` 为基线。第一轮复用只读 SQLite 进程和同一采样内的工具输出，减少无变化任务的计算。第二轮优化独立索引分组、全读比较及大段输出解析。两轮依次应用与直接应用合并补丁的 38 个文件逐字节一致。
- **同步边界**　改名和项目通知合并触发名单回读，读状态变化唤醒索引检查。同目录的会话索引文件可触发回读。保留断线恢复、独立挂接核验、轮换重读和旧代次隔离。回读只采用已核来源，真实桌面同实例订阅仍待可用端点。
- **构建核验**　核对 `public/`、根、`dist/` 与 `build/` 的清单和运行身份，缓存复用也复核。主目录 `build/` 和 `dist/` 均有 283 个文件且内容一致。与隔离候选相比仅运行身份的两个构建时间字段变化。
- **发布与验收**　用户从 [L-主目录发布清单](../../build/plugin.json) 所在的完整目录自行打包。核对开发者工具的项目路径、作者、描述、平台和主页。装入后再核对实载身份、同任务主窗口及浮窗显示、已读变化、Orca 恢复和 CPU。隔离性能数据不代表实机负载。

<a id="sync-worktree-closed-261223"></a>

- 2026/12/23，直连同步提交 `78e95c3` 已包含在 `main@48cc450`。最后一棵附加工作树和对应本地分支已清理，本机仅保留主目录及 `main`。见 [L-工作树归档](../../docs/worktree-control/261223-eypc-sync.md#工作树归档) 和 [L-当前登记与待验](../../WORKTREE_TASKS.md#主目录待验)。主目录构建不变，实机同步与 CPU 仍待加载后验收。

<a id="desktop-recovery-261223"></a>

- 2026/12/23 12:10:34，北京时间。已将 `78e95c3` 快进合入本地 `main` 并重新构建。EyPc V7，插件版本 `1.2.7`，Host `host-92aa4130cd0579b9bf0e`，Renderer `renderer-e898d14103f4a3e80623`，构建时间 `2026-12-23T04:10:34.965Z`。主目录 [L-发布清单](../../build/plugin.json) 所在的完整目录与同次 `dist/` 的 283 个文件一致。全套 3,246 项通过。由用户自行打包安装，实机直连、Orca 恢复和进程 CPU 见 [L-直连与离线同步验收](../../docs/worktree-control/261223-eypc-sync.md#主目录实机验收)。

<a id="sync-preview-261223"></a>

- 2026/12/23 11:59:53，北京时间。隔离核验 [L-桌面直连与离线同步](../../docs/worktree-control/261223-eypc-sync.md)。EyPc V7，插件版本 `1.2.7`，Host `host-92aa4130cd0579b9bf0e`，Renderer `renderer-e898d14103f4a3e80623`，构建时间 `2026-12-23T03:59:53.599Z`。拒连时启用退避，回读保持原时机。Orca 离线保留任务和未读。隔离目录的 283 个文件已逐一核对，未打包或加载。

<a id="worktree-inventory-261223"></a>

- 2026/12/23 11:16:21，北京时间。EyPc V7，插件版本 `1.2.7`，Host `host-0649c18d374bc93ffc6f`，Renderer `renderer-6b2d119a68b3db5456c2`，构建时间 `2026-12-23T03:16:21.367Z`。本次从 12 月 17 日实验中采纳未变行延迟分配的思路，保留现行清单完整性检查。主目录 [L-发布清单](../../build/plugin.json) 所在的完整 `build/` 与同次 `dist/` 共 283 个文件逐一一致。由用户打包发布，实机验证从下方两项验收入口接续。

<a id="worktree-handoff-261223"></a>

- 2026/12/23 11:08:23，北京时间。EyPc V7，插件版本 `1.2.7`，Host `host-52b21d6c5b66b6966040`，Renderer `renderer-b8da367fc85ea5557eb0`，构建时间 `2026-12-23T03:08:23.990Z`。本地归并补入首轮调度回归和性能对照脚本修正。主目录 `build/` 与 `dist/` 的 283 个文件相同。相较 09:55 构建，只有运行身份文件的两个时间字段变化。未打包或加载。实机核验从主目录接续，见 [L-浮窗](../../docs/worktree-control/261120-eypc-float-card-compact.md#主目录实机验收) 与 [L-快捷键](../../docs/worktree-control/261120-eypc-shortcut-optimization.md#主目录实机验收)。

<a id="main-delivery-261223"></a>

- 2026/12/23 09:55:27，北京时间。EyPc V7，插件版本 `1.2.7`，Host `host-52b21d6c5b66b6966040`，Renderer `renderer-b8da367fc85ea5557eb0`，构建时间 `2026-12-23T01:55:27.385Z`。发布目录共 283 个文件，与同次暂存区逐字节一致。 本批只纳入经对照确认的内核优化及任务源修复。打包入口为主目录 `build/plugin.json`，由用户打包。实机同步、按键体验与发布另验。[L-本次主线取舍与验证](../../docs/worktree-control/261223-main-delivery.md)

<a id="release-scope-261223"></a>

- 2026/12/23 09:18:56，北京时间。主目录工作区重建与独立临时构建均为 283 个文件，逐文件对照只差生成时间。本机身份为 `EyPc V7` / `1.2.7` / `host-322d9cf0c68dab1cfbf7` / `renderer-28d380813c349ef4fae6` / `2026-12-23T01:18:56.420Z`。Serve 不再改写 `build/`。正式构建排除本机残留依赖。该次构建时的工作区改动尚未提交，旧目录仅供核验，未在 uTools 打包或安装。

- 2026-12-23 工作树核对。主线 `e3a5a15` 已通过 `ef993fe` 纳入统一变更的业务内容。下列 00:19 的构建来自含未提交修改的本地目录，无法只凭远端提交复现。两份 CPU 实验保留独立评估。已用临时仓库核过 [L-发布前自动归并](../rules/documentation.md#release-integration)，本次未对实际分支执行合入。[L-各树差异与恢复](../../docs/worktree-control/261223-release-review.md)

<a id="action-build-directory-261223"></a>

- 2026-12-23 00:19:36，北京时间。Action Build 已修正为先同步 canonical 预加载镜像，再执行 Vite 构建，并在收尾阶段将完整 uTools 文件集写入工作目录 `build/`。当时目录含 326 个文件，已由上方记录取代，`dist/` 与 `build/` 逐文件一致，Runtime Identity 为 `EyPc V7` / `1.2.7` / `host-322d9cf0c68dab1cfbf7` / `renderer-28d380813c349ef4fae6` / `2026-12-22T16:19:36.673Z`。连续构建保持 Host、Renderer 不变。Action Build 不生成 ASAR，用户从 `build/` 交给 uTools Developer Tools 手动打包。未安装、替换或重载 EyPc。[L-构建入口](../../package.json#L12) · [L-运行时准备](../../scripts/prepare-utools-runtime.mjs#L1) · [L-产物校验](../../scripts/validate-utools-runtime.mjs#L1)

- 2026-12-17 15:00:11.017，北京时间。常驻资源优化候选已构建，`V7` / `host-2373eb316d6ec920fd54` / `renderer-c7e626ca0a6524b1e47a` / `2026-12-17T07:00:11.017Z`。已核隔离查询、解析和日志成本。实载仍为 12 月 15 日版，常驻资源与功能待同机复测。[L-实施与验收范围](261114/codex-state-sync/delivery.md#eypc-resource-implementation-261217)

<a id="codex-independent-question-261215"></a>

- 2026-12-15 19:46:29.400，北京时间。独立主对话的提问补读修复已构建，`V7` / `host-43c0ff8ea109b5a32efc` / `renderer-cbcde4c81e284ab50522` / `2026-12-15T11:46:29.400Z`。旧实载主任务和 4 个子任务均在，实际仍在执行时漏掉了待回复及待输入快捷入口。按用户确认，仅纳入已核实无父级且可打开的代理创建主对话。换包与实载验收待核。人工新建测速暂停。[L-现场及验证范围](261114/codex-state-sync/delivery.md#codex-independent-question-261215)

<a id="codex-async-compaction-261215"></a>

- 2026-12-15 14:53:53.092，北京时间。执行中的异步提问和压缩保护已完成构建，`V7` / `host-aaeedb64a76a11a9030d` / `renderer-6b946fc516a1fe8aa5e0` / `2026-12-15T06:53:53.092Z`。旧版实载在提问后把仍有成员执行的根转为待输入。新版按实际执行活动归组，运行与待输入角标各按根计一次。压缩仅在同轮实时开始已有证据时提供限时保护。待换包核对主子任务、角标和冷启动。人工新建测速继续暂停。[L-现场与本批交付](261114/codex-state-sync/delivery.md#codex-async-compaction-261215)

<a id="codex-inventory-retry-261215"></a>

- 2026 年 12 月 15 日 12:03:38.833，北京时间。冷启动首次回读优化版已构建，`V7` / `host-cc1ba476c7047ea949f3` / `renderer-b768a011368a096e6c2c` / `2026-12-15T04:03:38.833Z`。11:33:37 版实载首次核清和首完整包分别用时 22.972 秒、23.724 秒，4 次关系覆盖均为 1542/1542。本版支持严格核实的空子对话合并，缩减索引传输，区分查询限时，主任务预读与子任务发现并行。待换包核对冷启动、关系、进行中及角标。人工新建测速继续暂停。[L-回读与验收](261114/codex-state-sync/delivery.md#codex-inventory-retry-261215)

<a id="codex-inventory-cold-261215"></a>

- 2026 年 12 月 15 日 11:33:37.919，北京时间。冷启动与父子关系回读修复版构建通过，`V7` / `host-cc6e148fa49f219ff0e5` / `renderer-7bb80ccc86a1688a4aa6` / `2026-12-15T03:33:37.919Z`。同一轮采用一致的原生索引，核实同父首次登记，按主任务补查共享目录歧义，新增失败类型和重读分段计时。109 组文件一致。构建后实载仍为 11:02:28 版，冷启动 15 秒、首完整包 20 秒及后续关系覆盖待验。新建测速按用户选择暂停。[L-修复与验收](261114/codex-state-sync/delivery.md#codex-inventory-cold-261215)

<a id="codex-first-turn-261215"></a>

- 2026 年 12 月 15 日 11:02:28，北京时间。上一版人工新建从执行开始到后台应用 1012 毫秒，折叠角标 1024 毫秒，同轮连续六包未漏计。两次续跑角标 302 和 260 毫秒。新版本为首轮读取让出全量刷新时间，并行核查写入进程，保留归属和终态校验。完整构建通过，`V7` / `host-352616bd47cc2e360ed5` / `renderer-f1de140e45ca078d23c6` / `2026-12-15T03:02:28.287Z`。109 组镜像一致。11:04:19.837 握手匹配，连续 30 个完整包的三类角标计数一致。首次全量核清超时，后续关系覆盖一度缺少 24 条，已恢复。用户选择稍后再测新建。[L-实载与停点](261114/codex-state-sync/delivery.md#codex-first-turn-live-261215)

<a id="codex-running-roster-261214"></a>

- 2026 年 12 月 14 日 11:22:40.272，北京时间。10:44 版实载新建 1232 毫秒，续跑 274 毫秒，均为折叠角标页面采样。新建同轮曾缺失 7900 毫秒，恢复后另有 6 包未计入角标。五条历史问题已核清。补查名单外根、保护新增、恢复打开目标和缩短首读等待的修复版已构建，`V7` / `host-3affaf75c8892364d12f` / `renderer-0333ed7b708d4919e149` / `2026-12-14T03:22:40.272Z`。108 组镜像一致。新包一秒与连续性待实载，Orca 等待新未读。[L-核查与修复](261114/codex-state-sync/delivery.md#codex-running-roster-261214)

<a id="codex-review-implementation-261214"></a>

- 2026 年 12 月 14 日 10:44:29.212，北京时间。新版九批复审候选 `V7` / `host-7ea2222c41995cd5b3bf` / `renderer-ba7b21a2eedcd68c6f8d` / `2026-12-14T02:44:29.212Z` 已完成本地构建，108 组镜像一致。按根拆分读取，核对当前父级及人工子轮提问，补充跨形态可见计时、真实事件去重、分段回放和 Orca 前台核验。实载仍为 12 月 13 日旧版。人工新建与续跑一秒、五条历史、具体窗格前台及同实例订阅待核。未安装或发布。[L-九批实施与核验](261114/codex-state-sync/delivery.md#codex-review-implementation-261214)

<a id="codex-sync-batches-261214"></a>

- 2026 年 12 月 14 日 09:55:38.436，北京时间。九批增补进入实施，`V7` / `host-a0d5987472da921052b8` / `renderer-2bbfd79017a6ae2e5139` / `2026-12-14T01:55:38.436Z` 已构建。增加新建与续跑计时、折叠角标成员和展开首帧核验、首次空读让位与 Orca 快捷查看分段记录。旧实载第一组成员 14/14。新版实载、一秒体验和历史五条待核。当前桌面实例无可用订阅端点。[L-分批交付](261114/codex-state-sync/delivery.md#codex-sync-batches-261214)

<a id="codex-history-subscription-261213"></a>

- 2026-12-13 20:09:02.650，北京时间。18:45 版实载已核，HE 两组成员和 Orca 快捷本地已读对齐。一个独立新建首轮至浮窗应用为 1219 毫秒。两条历史父子关系、三条压缩历史中断和首次读取排队已修复并构建，等待新包实载。原生同实例广播已查到源码，当前桌面无可接入端点。候选 V7 `host-e35b0e1d4419f0f6dbf5` / `renderer-592f4d948bacb9fd0757`，builtAt `2026-12-13T12:09:02.650Z`。[L-实测与修复](261114/codex-state-sync/delivery.md#codex-history-subscription-261213)

<a id="codex-wake-orca-view-261213"></a>

- 2026-12-13 18:45:03.621，北京时间。旧版新建首轮至浮窗应用耗时 2838 毫秒。复查改为最早到期优先并增加一次受限补读，包含子任务补读和 Orca 快捷查看修复。构建通过，待实载。当前构建 V7 `host-487302abf9aada6c2d3b` / `renderer-8ffa0ccba7c1cba69368`，builtAt `2026-12-13T10:45:03.621Z`。[L-现场与构建](261114/codex-state-sync/delivery.md#codex-wake-orca-view-261213)
- 2026-12-13 18:42:19.032，北京时间。中间构建。上一版已恢复 HE 主任务和全量读取。新包改进新建与续跑发现、子任务补读和 Orca 快捷清未读。该版已由 18:45:03 版接替。中间产物 V7 `host-da832a1043974a505f28` / `renderer-c147f7238e2a3a392b85`，builtAt `2026-12-13T10:42:19.032Z`。[L-现场与构建](261114/codex-state-sync/delivery.md#codex-wake-orca-view-261213)

<a id="codex-shared-root-261213"></a>

- 2026-12-13 15:37:39.834，北京时间。共用目录的主对话归属已修复，未决组单独暂缓。HE 主任务与机器子任务通过原生元数据核对，修复包待实载。 当前构建 V7 `host-30e9376bb72b4c36dcdb` / `renderer-9177dbf0a66e4b171454`，builtAt `2026-12-13T07:37:39.834Z`。[L-交付与核对](261114/codex-state-sync/delivery.md#codex-shared-root-261213)

<a id="codex-attached-running-261213"></a>

- 2026-12-13 12:13:46，北京时间。主子任务同步修复已推到 `origin/main` 的 `12eeb7c`，本机已加载同内容版本，未对外发布。人工子对话运行时延和新建对话首轮仍待实测。[L-交付与验收](261114/codex-state-sync/delivery.md#codex-attached-running-261213)

- 2026-12-13 11:35:47.351，北京时间。已核实人工子对话运行漏计。新包沿用本轮新对话修复，并为已核实的人工子对话补上同轮活动核验。当前构建 V7 `host-1dd4ffcb7ece60788cc3` / `renderer-3a80ef03a29448ca9bc3`，builtAt `2026-12-13T03:35:47.351Z`。11:41:35 本地 1.2.7 完成备份和换包，uTools 重开后另载旧版 1.2.6。用户用本次构建重装后，11:50:00.283 新宿主实载 1.2.7 匹配。HE 四个成员的终态与原生一致，人工子轮运行和新对话时延仍待实测。另四组有 2 条关系、3 条轮次缺口。[L-现场与换包回执](261114/codex-state-sync/delivery.md#codex-attached-running-261213)

<a id="codex-new-thread-lag-261213"></a>

- 2026-12-13 11:08:36.061，北京时间。新对话可在项目登记变化时独立核对归属并补读。当前工作区经 `closeout` 构建 V7 `host-477940ce1ce652500d46` / `renderer-1a46d72b7e7b81b9488e`，builtAt `2026-12-13T03:08:36.061Z`，108 组预加载镜像一致。本次最初仅构建，11:35:47 的后续构建合并了这项修复并已实载。同实例实时订阅、时延与双窗可见性见[重装记录](#codex-attached-running-261213)。[L-原因、实载与验收](261114/codex-state-sync/delivery.md#codex-new-thread-lag-261213) · [L-插件清单源文件](../../public/plugin.json#L1)

<a id="small-batch-delivery-verification-261210"></a>

- 2026-12-10 11:10:53.452，北京时间。限定范围的提推采用最终出站树核验，先查运行身份，已通过的同输入回执直接核对。103 项定向回归、出站 CLI 回执复用和派发保护回放通过。构建为 V7 `host-14ab36a4dc5b4e0e2902` / `renderer-b8610381b51801ed1ede`，108 组镜像一致。水球验收已登记上沿跟手、松手保存、重载恢复及原位展开收起。[L-出站选测](../knowledge/verification-map.md#变更触发与执行入口) · [L-浮窗验收](../rules/project-runtime.md#float-upper-edge-drag-acceptance)

<a id="small-batch-delivery-timing-261210"></a>

- 2026-12-10 实际提推，CodeNote `origin/master` 回读到 `cf3c24b`，EyPc `origin/main` 回读到 `c5c2caa`。两仓并行，从 11:16:16.835 开始核对到 11:28:32.605 取得两仓回执，共 **12 分 16 秒**。共同准备 64.24 秒。
- CodeNote 派发确认 0.34 秒，派发至提交 2 分 44 秒。检出创建 2.11 秒，补丁与暂存 0.44 秒，提交命令 0.17 秒。出站 Hook 通过 22 项，计入推送的 26.73 秒。远端回读 6.94 秒。首次推送前基线对账中止耗时 6.64 秒。
- EyPc 派发确认 0.66 秒，派发至提交 7 分 35 秒，其中约 5 分钟停在准备阶段，主控生成九路径补丁交原执行者继续。补丁检查和应用各 0.01 秒，隔离构建 11.26 秒，暂存与提交分别为 0.02 和 0.10 秒。最终出站检查一轮通过 36 组，耗时 85.74 秒。主控核对原回执用时 0.30 秒。普通推送 8.07 秒，远端回读 6.31 秒。
- 两仓各启动一位执行者。两条同时提交的首次 30 秒等待分别在 30.05 秒和 60.08 秒返回，超时后按 Git 实物核进展。EyPc 后续在原执行者内接续两次，第二次时出站检查已有成功回执。整组选测复用原回执，无重跑。

<a id="small-batch-ready-replay-261210"></a>

- 2026-12-10 小批流程复测。上轮 EyPc 首个执行回合耗时 303.97 秒，17 条终端命令合计 0.49 秒，回合结束时尚无补丁应用、暂存或提交。两条同时发起的单目标等待分别在 30.05 秒和 60.08 秒返回。现行入口在派发前生成并预检限定补丁，执行者按摘要核验后直接应用。多个目标合用一次原生等待和 30 秒墙钟预算。
- 回放上一轮 EyPc 已确认提推的同一批 11 路径。临时检出和本地裸仓库准备 4.66 秒，补丁准备及预检 0.17 秒。派发至首次应用 26.21 秒，至提交 37.48 秒，上轮相应提交节点为 7 分 35 秒。构建 10.93 秒，36 组选测一次通过，耗时 85.08 秒，回执复用 0.25 秒。
- 本地普通推送 0.09 秒，精确回读 0.02 秒，提交和测试远端同为 `feffd3b`。派发至回读共 2 分 03 秒。网络推送时间沿用上轮实测做参考。实际宿主的一次合并等待包含两个目标，30.003 秒交回主控，30.031 秒收束。

<a id="small-batch-real-remote-261210"></a>

- 2026-12-10 真实远端复测于北京时间 11:42:10.146 起表。EyPc `origin/main` 于 11:43:59.436 回读 `cb70d0c`，用时 109.29 秒。派发至应用约 17.87 秒。补丁应用 0.11 秒，暂存 0.02 秒，提交 0.09 秒，出站选测 0.39 秒，普通推送 7.08 秒，精确回读 6.59 秒。出站结果为零组受影响检查，原回执复用核对耗时 0.27 秒。
- 两仓各初派一位执行者。一次原生等待收集两个目标，30.002 秒交回主控，30.039 秒收束。CodeNote 后续由原执行者接续。补齐运行时后的一次接续超过两分半仍无进度回执或推送进程，确认原写者停止且远端基线相同后，主控于 12:05:05.266 接管推送。
- CodeNote 首次推送 9.06 秒后被新增脚本缺登记拦截。补登记提交 `ff250347` 的第一次推送被 100.00 秒外层超时截断。按 Hook 时限复试 359.58 秒，因隔离检出未取得 Claude SDK 与 PowerShell 两项运行时而失败。以命令局部参数接入锁定的 SDK 0.3.251 与 PowerShell 7.6.6 后，139 个模块通过 2,390 个 Python 用例及 8 套固定测试。推送进程于 392.40 秒以 SIGPIPE 退出，6.70 秒回读仍为 `cf3c24b`。随后在同一提交的普通推送中加入 SSH 保活。
- 登记门禁在 `1db8059d` 引入。11 月 27 日的 `9d17c59e` 将新增 `validation_entry` 引用纳入改绑传播。本次新增能力引用共享的 `check_rules.sh`，把 78 项能力及 2,398 个用例绑定全部选中。按字段区分入口链接和真实依赖的静态回放为 3 项能力、41 个绑定和 4 个模块。实际当前门禁仍按 139 个模块执行。

- CodeNote 加保活后于 12:19:20.919 精确回读 `origin/master` 为 `ff250347`。最后一轮核心校验 377.49 秒，原 Hook 共约 384.75 秒，含 Hook 的普通推送 392.83 秒，远端回读 6.61 秒。两仓从首次核对到远端全部确认共 37 分 10.77 秒。传输重试再次执行了已通过的 139 个模块。

<a id="macos-float-upper-drag-status-261210"></a>

- 2026-12-10 10:31:30.585，北京时间。macOS 水球和卡片在预留窗口到达屏幕上沿后可继续向上拖动，松手保存自由落点。V7 `host-14ab36a4dc5b4e0e2902` / `renderer-b8610381b51801ed1ede` 完成构建，93 项定向回归及 108 组镜像核对通过。10:37:54.359 握手确认 uTools 实载该构建，用户确认水球可正常拖动。松手保存、重载恢复及原位展开收起由自动回归验证。[L-水球上移修复](260915/float-edge-rail/windows-diagnostics-review.md#macos-float-upper-drag-261210)

<a id="codex-residual-async-question-status-261209"></a>

- 2026-12-09 08:58:18.538，北京时间。V7 `host-5896dadcccb944fd7d7e` / `renderer-4ae39a7337e8a46ccdc3` 完成构建，四个模块的源码、`public`、`dist` 一致。09:31:23.161 重载后实载身份与该构建匹配。第 13、17 包的目标均为已完成，待输入计数均为 0。窗口可见回执待核。[L-残留异步问题收口](261114/codex-state-sync/delivery.md#codex-residual-async-question-261209)

<a id="reinstall-live-parity-status-261207"></a>

- 2026-12-07 18:58:55.273，北京时间。换轮、断线补读和发包对账修复通过 `closeout`。候选 V7 `host-df76dd0e758762b85eef` / `renderer-81d5a500bf1ce29f894c`，源码与随包生命周期各 866 个检查点，108 组镜像一致，已同步产物真值。19:00 回读仍实载旧包，第 331 包与最近 100 条原生记录中两条进行中轮次对齐。候选实载、同实例订阅、完整首包、真实待输入开闭、同包可见及 P95 待验。[L-构建与现场](261114/codex-state-sync/reinstall-live-parity-261207.md#implementation-261207)

<a id="same-instance-recurrence-status-261203"></a>

- 2026-12-03 12:39:35.716，北京时间。防复发候选 V7 `host-c26a6103ceef0a4424fa` / `renderer-71af5cf32dda39e46124` 本地构建通过，108 组源码、镜像和制品一致，核心选测 36/36。已修混合帧中已知问答被连带拒收、Main 错数被降为待核及 Float 折叠后沿用旧行。[L-实现与验证](261114/codex-state-sync/delivery.md#same-instance-recurrence-implementation-261203)
- 12:40 统一脚本仍报旧版实载。桌面内置实例暂缺 EyPc 可接入的同实例通道，独立管理端点加载成员为 0。新版实载、首个完整包、同实例开闭、两窗可见及两组时延仍待现场验收。[L-本批结项条件](261114/codex-state-sync/architecture-review-261201.md#same-instance-acceptance-261203)
- 12 月 3 日 13:57:32.773，北京时间。V7 `host-c26a6103ceef0a4424fa` 以相同资产标识重建，输入摘要与 108 组源码、镜像和制品一致。隔离已确认 Plan、Default 问答及异步 Question 的开闭证据可到第二客户端。现场清单新增实载身份约束，CLI 40/40，已现场拒收旧包。当前桌面缺与目标同进程的接入端点，uTools 仍实载旧包。新版逐根名单、开闭、双窗同包可见及两组 P95 仍待取证。[L-协议试验与接入门槛](261114/codex-state-sync/delivery.md#shared-subscription-protocol-261203)
- 12 月 3 日 14:10:28.748，uTools 握手实载 13:57 候选，统一脚本核对为 `match`。14:28 按用户纠正只核在用 Codex 和 EyPc。第 78 包进行中分组及角标名单各 4/4，样本中待输入为 0。Main 隐藏，Float 同包应用且折叠。完整名单、真实开闭、双窗可见及 P95 待核。[L-在用实例对账](261114/codex-state-sync/delivery.md#running-desktop-parity-261203)
- 15:12:34.676，uTools 重载后仍实载 13:57 的已安装包。14:42 出站候选的本地 ASAR 校验通过，退出后完成原址替换并备份。后来重装生成的 ASAR 与原旧包哈希一致。[L-重载核对与换包](261114/codex-state-sync/delivery.md#running-desktop-parity-261203)
- 15:35 实载用户重新构建的主检出包，脚本判定 `same-content`。现场发现一条聊天的新轮次晚 116.304 秒发包，断线补读曾把仍在运行的轮次记为中断。第 63 包与原生近期进行中名单匹配 5/5。首个完整包、同实例订阅、真实待输入开闭、两窗可见和两组 P95 待核。[L-新包实载与轮次延迟](261114/codex-state-sync/delivery.md#reinstalled-source-lag-261203)

<a id="final-question-option-descriptions-build-261203"></a>

- 2026-12-03 11:29:08.648，北京时间。结构化 Question 卡的选项说明漏判已修复。V7 `host-1c0e8d8218b9504badf3` / `renderer-0987db009a345fd92267` 通过共享 `closeout`。原生日志实样三种尾部范围均恢复识别，受影响核心选测 17/17。构建真值与镜像一致。uTools 仍实载旧版，原问题卡的双窗同包及实际解除待复验。[L-漏判实样及修复](261114/codex-state-sync/delivery.md#final-question-option-descriptions-261203)
- 12 月 3 日 11:43 只读复核仍为旧版实载。之后的混合帧和两窗验收修正已进入防复发候选。[#-防复发候选](#same-instance-recurrence-status-261203)

<a id="ezagent-worker-stage-receipt-261202"></a>

- 2026-12-02 17:48:56.602，北京时间。共享 `closeout` 重建通过。从 `public`、`dist` 和本地缓存回读的 uTools 构建为 `V7` / `host-2351d3198634085e0430` / `renderer-355444346071a8c36c5d`，已同步产物真值，收尾调用返回重建。EzAgentPlatform Worker 另用隔离适配树打包及临时签名，通过正常 Core 的后台装载。前台实际加载各沿原验收入口。 [L-平台装载回执](../../../EzAgentPlatform/Docs/worktree-control/260830-plugin-registry.md#eypc-surface-integration-receipt)

<a id="async-question-continuity-status-261202"></a>

- 2026-12-02 18:01:57.940，北京时间。待输入连续性续修候选 `V7` / `host-4e36750ecd7b4116e4e9` / `renderer-fd2ce275bb4420b25ea8` 通过共享 `closeout`。制品与最近成功构建一致，108 组镜像核对通过，构建真值已同步。[L-续修交付](261114/codex-state-sync/delivery.md#async-question-continuity-261202)
- 核心选测 36/36。Host 贯通回放、Side 原生请求结算、CLI 37 项、落盘生命周期及四来源共用场景已通过。[L-核验记录](261114/codex-state-sync/delivery.md#async-question-continuity-261202)
- uTools 于 20:18:31.012 实载续修候选。第 50 包与独立原生名单逐根配对 **9/9**。同包 Main 隐藏、Float 折叠，完整首包、真实待输入开闭、可见及 P95 仍待取证。[L-重载核对](261114/codex-state-sync/delivery.md#async-question-continuity-live-261202)
- 本提交树排除完成通知接收和完成已读回执，包含已核的轨道原生读回锚点。生命周期守卫 829，原生未读守卫 54。2026-12-02 21:08:32 的 `closeout` 为 `V7` / `host-8d5bd1bb60dc2c1707cf` / `renderer-95f7cc63ad234deacc4a`。20:18 实载身份不写入本提交。

<a id="codex-async-question-recheck-build-261202"></a>

- 2026-12-02 15:17:04.557，北京时间。V7 优化版 `host-089e417a007c3432f3b1` / `renderer-bcf2d667bed143f73587` 通过 `closeout`。回归核对异步 Question 的长日志取消、冷态读取和预读后发布。构建输入及 108 组镜像一致。15:17:23 复查仍实载 12:03 版，优化版现场待验。[本轮复核](261114/codex-state-sync/delivery.md#codex-async-question-recheck-261202)
- 同日 15:31:24.746，uTools 握手确认实载 15:17 版。第 38 包的 8 条进行中逐根对账一致。真实异步 Question 的打开和解除分别在 139、178 毫秒入包，用户确认插件展示正常。双窗同包可见回执、完整首包和两组 P95 仍待验。[重载复验](261114/codex-state-sync/delivery.md#codex-async-question-recheck-live-261202)

<a id="codex-async-question-rollout-build-261202"></a>

- 2026-12-02 14:58:50.765，北京时间。异步 Question 落盘补证的 V7 候选为 `host-06c79040a0b55cc6e713` / `renderer-bdf77cc14d6403667e25`。`closeout` 已通过，构建输入、成功回执与源码镜像一致。本次原生样本的打开和答复均通过回放。uTools 实载仍为 12:03 版，新候选的现场开闭、双窗可见和时延待复验。[修复与回放](261114/codex-state-sync/delivery.md#codex-async-question-rollout-261202)

<a id="v7-evidence-admission-build-261202"></a>

- 2026-12-02 12:03:23.728，北京时间。统一 V7 证据准入和对账的本地候选为 `host-232dc3775c4ec3bc8365` / `renderer-63ea98b9f7668fb4aa01`。`closeout` 已通过，构建回执与 108 组源码及制品镜像一致。[实现与回放](261114/codex-state-sync/delivery.md#v7-evidence-admission-261202)
- 同日 14:35:34.894，uTools 握手确认实载 12:03 版。第 61 包的 9 条进行中与原生逐根一致。Main 隐藏，Float 应用且折叠。现场另复现同一异步问题在原生打开后漏入包，窗口可见、完整首包和待输入时延仍待验。[现场核验](261114/codex-state-sync/delivery.md#v7-evidence-admission-live-261202)

<a id="native-registry-entry-diagnostics-build-261201"></a>

- 2026-12-01 15:31:03.606，北京时间。项目登记、任务状态和浮窗续修的 V7 候选为 `host-607d04d1eec7b2dc484a` / `renderer-263c6d8ff9e42040df3d`。`closeout` 已通过，当前输入、成功回执及 108 组源码和打包镜像一致。uTools 仍实载 11 月 30 日 18:38 版，候选握手和 Main、Float 可见回执待核。[修复、回归与现场](261114/codex-state-sync/delivery.md#native-registry-entry-diagnostics-261201)

<a id="codex-native-project-registry-build-261130"></a>

- 2026-11-30 18:38:09.712，北京时间。EyPc 优先读取 Codex SQLite 项目登记，补齐 18:32 实样中遗漏的进行中任务。V7 为 `host-466015c89166113adaa4` / `renderer-007c7b14b36ac643242c`，`closeout`、当前输入和 108 组镜像已核。18:39 仍实载 17:49 版，新包握手和任务展示待复核。[漏计修复与回放](261114/codex-state-sync/delivery.md#codex-native-project-registry-261130)

<a id="native-option-picker-build-261130"></a>

- 2026-11-30 17:49:45.243，北京时间。EyPc 接收 Codex 原生选项请求并识别为待输入。V7 候选为 `host-b59364fedaea4d4d167d` / `renderer-1ba7fd796a958f0fb698`，完整 `closeout` 和源码、随包回归已核。[状态修复与回放](261114/codex-state-sync/delivery.md#native-option-picker-261130)
- 2026-11-30 18:03:16.854，北京时间。重启后实载与上条构建完全匹配。进行中、完成未读以及部分子轮状态已与原生对上。完整首包、两窗可见和原生待输入转换待核。[重启后核验](261114/codex-state-sync/delivery.md#native-option-picker-live-261130)

<a id="codex-completion-wake-receiver-build-261128"></a>

- 2026-11-28 17:48:24.369，北京时间。完成通知接收端改用 Node 计时器，修复 uTools 预加载环境中读入请求前的异常。V7 候选为 `host-1607ffe7534ead05d36a` / `renderer-a2d9457a0cbbcdf72ea2`，`closeout` 和 108 组预加载镜像已核。17:13:22.688 版实载已确认，新版的原生完成回调、首包以及双窗同包可见待复验。[实载与故障回放](261114/codex-state-sync/delivery.md#codex-completion-wake-reload-261128)

<a id="codex-completion-wake-build-261128"></a>

- 2026-11-28 17:13:22.688，北京时间。Codex 完成通知按成员和 Turn 唤醒定向回读，V7 候选为 `host-0e953d59f733f17ed010` / `renderer-02403b1744e4810305a3`。前置 `closeout` 和 108 组预加载镜像已核。用户级通知已接入，统一脚本仍读到 11 月 27 日 22:08 版。新版实载、当前桌面会话的唤醒回执和双窗同包可见待复验。[接线与实机口径](261114/codex-state-sync/delivery.md#codex-completion-wake-261128)

<a id="disconnected-machine-turn-rollover-build-261127"></a>

- 2026-11-27 22:08:10.430，北京时间。修复断线后机器子轮在定向回读确认后继 Turn 时漏用同轮活动的问题。V7 候选为 `host-40f043b019a14e09f6a6` / `renderer-16b67839957404f43272`。`closeout` 通过，107 组预加载镜像一致。统一脚本仍确认实载 19:21:56.621 版，候选实载、热更新 P95 与两窗同包可见待验。[修复、回放与现场](261114/codex-state-sync/delivery.md#disconnected-machine-turn-rollover-261127)
- 2026-11-28 10:32:27.847，北京时间。uTools 握手确认实载 22:08:10.430 版。受控中断后继轮在 636 毫秒入包，两条历史机器子轮中断与原生一致。断线组取得 5/20，正常组 0/20。同包送达已核，两窗可见待验。[重载复验](261114/codex-state-sync/delivery.md#disconnected-machine-turn-rollover-live-261128)

<a id="desktop-read-parity-build-261127"></a>

- 2026-11-27 19:21:56.621，北京时间。统一 Codex 定向入组和完整库存的读态优先级，断线回退保留原生轮次失败。V7 候选为 `host-f7ccd7cd84aa4ae0ec8c` / `renderer-78e674236010bdc54c29`。前置 `closeout`、输入摘要和 107 组预加载镜像已核。新版实载、稳定运行时延及两窗可见待验。[现场和回放](261114/codex-state-sync/delivery.md#desktop-read-parity-and-warm-latency-261127)

<a id="worktree-reload-parity-build-261127"></a>

- 2026-11-27 19:02:23.930，北京时间。补齐重载后的 Codex 工作树归属，修正后台补查间隔和热态索引唤醒。V7 候选为 `host-4d3e0b0c9ac01e5c1b7f` / `renderer-5e62e60df878bed38caf`。前置 `closeout`、输入摘要和 107 组预加载镜像已核。旧版完成重载现场的名单与定向耗时取证，新版待实载。[现场和回放](261114/codex-state-sync/delivery.md#worktree-reload-parity-261127)

<a id="worktree-side-admission-build-261127"></a>

- 2026-11-27 18:39:32.286，北京时间。待输入按当前轮核对，切换工作目录后的新子轮复用已核实的根项目。V7 候选为 `host-9ad8ff0ee390398d918b` / `renderer-178a41eca7aba2d951c5`。`closeout` 通过，当前输入摘要和产物身份已核。统一脚本仍确认 uTools 实载 15:39:07.159 版。[现场与回放](261114/codex-state-sync/delivery.md#worktree-side-admission-261127)

<a id="targeted-completion-unread-build-261127"></a>

- 2026-11-27 15:39:07.159，北京时间。Codex 定向读回补入当前完成轮的原生读执，日志回退同步携带时间和来源精度。V7 候选为 `host-6ab54f2311499327ac13` / `renderer-18cf4942b3daf4556c80`，`closeout` 通过，107 组预加载资源一致。统一脚本仍看到与 20:12:37 候选同内容的 10:40:56 版。新版实载、未读与同轮终态待复验。[现场样本与回放](261114/codex-state-sync/delivery.md#targeted-completion-unread-261127)

<a id="v7-hot-sync-architecture-build-261126"></a>

- 2026-11-26 20:12:37.439，北京时间。Codex 定向补证、V7 按根增量归约和配套验收脚本通过 `closeout`。产物为 `V7` / `host-bad0020f30bd39d9900f` / `renderer-e3ce089d0e5d04078982`，builtAt `2026-11-26T12:12:37.439Z`。107 组预加载资源与当前输入一致。统一脚本仍确认实载 15:18 版。新版状态、两窗同包可见和两组 P95 待重载复验。[实施与验收](261114/codex-state-sync/delivery.md#v7-hot-sync-architecture-261126)

<a id="dynamic-update-priority-build-261126"></a>

- 2026-11-26 15:18:51.898，北京时间。Codex 动态更新优先、同轮追加回退和库存延期通过 `closeout`。产物为 `V7` / `host-4d49d77a1a11140c22a9` / `renderer-bacf6639d014538b8b38`，builtAt `2026-11-26T07:18:51.898Z`。构建后首次回读为 14:27:49.991 版。[实施与现场基线](261114/codex-state-sync/delivery.md#dynamic-update-priority-261126)
- 15:34:26.977，uTools 握手确认实载 15:18 版。CT 主子轮与 Float 同包可见已对账，Main 隐藏。断线取得 3 个配对样本，冷启全量核清超时，热更新 P95 待验。[实载与分段耗时](261114/codex-state-sync/delivery.md#dynamic-update-live-1534-261126)

<a id="inventory-and-stale-side-build-261126"></a>

- 2026-11-26 14:27:49.991，冷启活动快索引核清、同代名单复用、首个完整包及机器子轮旧运行证据撤回通过 `closeout`。候选为 `V7` / `host-8c0a2d150e02cfe66eb1` / `renderer-2ca938b55369ead2dfc0`，源码及随包各通过 621 个生命周期检查点。构建后统一脚本仍读到 13:29 版，新版首轮核清和 CT 归组待重载复验。[根因与回放](261114/codex-state-sync/delivery.md#inventory-and-stale-side-repair-261126)

<a id="incremental-state-sync-build-261126"></a>

- 2026-11-26 12:36:37.106，Codex 增量同步、同轮终态和根组继续资格通过前置 `closeout`。本地候选为 `V7` / `host-a838296dd3001d746858` / `renderer-bd8afb0183e634640e69`。107 组预加载资源一致。统一脚本仍确认 uTools 实载 09:26 版。[变更、测量与待验](261114/codex-state-sync/delivery.md#incremental-state-sync-261126)

<a id="core-version-check-build-261125"></a>

- 2026-11-25 22:33:53.864，实载核心版本核对与未读静态基线对齐通过 `closeout`。当前产物为 `V7` / `host-1cba7a032dd778b17e3d` / `renderer-d21ced80ac84d428030c`，builtAt `2026-11-25T14:33:53.864Z`。静态未读通路和提交基线 107 对通过。uTools 仍实载 22:16:18.380。[现场、门禁与宿主限度](261114/codex-state-sync/delivery.md#native-question-card-261125)

<a id="native-question-card-build-261125"></a>

- 2026-11-25 22:12:11.007，Codex 最终回复的 Question 卡适配通过 `closeout`。产物为 `V7` / `host-1cba7a032dd778b17e3d` / `renderer-d21ced80ac84d428030c`，builtAt `2026-11-25T14:12:11.007Z`。构建输入、成功回执和 107 组预加载镜像一致。该构建由 22:33:53.864 版接替。[现场与回放](261114/codex-state-sync/delivery.md#native-question-card-261125)
- 22:16:38.788，uTools 实载相同内容的 22:16:18.380 版。#2 已发布样本待输入，原生开新轮后 #36 转为进行中，距开轮 981 毫秒。#43 的 Float 可见行相符，Main 隐藏。[实载与同包回执](261114/codex-state-sync/delivery.md#native-question-card-261125)

<a id="rollout-file-watch-build-261125"></a>

- 2026-11-25 21:39:47.623，macOS 热态轮次文件监听通过 `closeout` 及随包生命周期门禁。候选为 `V7` / `host-9bbb8bccdc1b00e76bd8` / `renderer-576bc5ce0df0e0c41747`，builtAt `2026-11-25T13:39:47.623Z`。已核对当前输入、预加载镜像与产物身份。实载与同轮发包时延待统一脚本复验。[现场与回放](261114/codex-state-sync/delivery.md#rollout-file-watch-latency-261125)

<a id="cold-inventory-retry-build-261125"></a>

- 2026-11-25 21:18:25.834，Codex 冷库存重投影与归档防护通过 `closeout` 及随包生命周期门禁。产物为 `V7` / `host-8ebc4c3cb365eefb3e9f` / `renderer-54ea2854cc7c5b66f59a`，builtAt `2026-11-25T13:18:25.834Z`。相同内容的 21:24:22.929 版于 21:25:18.851 实载，大包恢复至 1,312 个根，Codex 来源仍降级。[现场与回放](261114/codex-state-sync/delivery.md#cold-inventory-retry-261125)

<a id="targeted-membership-build-261125"></a>

- 2026-11-25 18:54:20.841，局部库存下定向成员入包和暂存重放通过 `closeout`。候选为 `V7` / `host-05d74714df224cfdf02f` / `renderer-c7b3f0cb2788b54078de`，builtAt `2026-11-25T10:54:20.841Z`。包含 18:33 版的原生 Plan 续修。相同内容的 20:57:50.668 版于 21:04:08.523 实载，现场确认定向入包，冷库存仍未完成。[实载回执](261114/codex-state-sync/delivery.md#cold-inventory-retry-261125)

<a id="native-plan-request-build-261125"></a>

- 2026-11-25 18:33:53.488，Codex Plan 原生待办对齐通过 `closeout`。产物为 `V7` / `host-397a28d0fcd23b28cacf` / `renderer-65398227eac8144db528`，builtAt `2026-11-25T10:33:53.488Z`。同时包含局部库存下已准入成员的活动和未读续修。该候选由 18:54 版接替。[交付与回放](261114/codex-state-sync/delivery.md#native-plan-request-parity-261125)

<a id="partial-inventory-live-build-261125"></a>

- 2026-11-25 18:02:39.520，Codex 局部库存下的活动及未读同步通过 `closeout`。产物为 `V7` / `host-97844c41ef5f8ccdc345` / `renderer-cd0579f9c059af36430c`，builtAt `2026-11-25T10:02:39.520Z`。已核成员状态可独立更新，完整库存继续按原条件确认。该候选由 18:33 版接替。[样本、根因和回放](261114/codex-state-sync/delivery.md#partial-inventory-live-member-261125)

<a id="astra-state-convergence-build-261125"></a>

- 2026-11-25 17:04:35.543，Astra 状态同步五项实施通过 `closeout`。产物为 `V7` / `host-e06adec5e3e825edfb09` / `renderer-107230e5cadb7aaaa831`，builtAt `2026-11-25T09:04:35.543Z`。构建输入、成功回执和 107 组预加载镜像一致。uTools 于 17:43:05.828 实载。该候选由 18:02 版接替。[交付与实机核验](261114/codex-state-sync/delivery.md#astra-state-convergence-261125)

<a id="native-startup-latency-build-261125"></a>

- 2026-11-25 15:18:19.049，新会话库存提速、定向补读与压缩 Side 历史兼容通过 `closeout`。该候选为 `V7` / `host-ad45aeb46ffbb5f11bf9` / `renderer-4663d84460bac406f110`，builtAt `2026-11-25T07:18:19.049Z`。输入、成功回执和随包镜像相符，由 17:04 版接替。[延迟与验收](261114/codex-state-sync/delivery.md#native-startup-latency-261125)

<a id="astra-p1-rollout-tail-build-261125"></a>

- 2026-11-25 13:56:02.662，主轮日志截断后的活动识别续修已通过 `closeout`。当前候选为 `V7` / `host-d436ddd37ed339b0c143` / `renderer-96fa3d22f82d710cdcae`，builtAt `2026-11-25T05:56:02.662Z`。源码、预加载镜像和随包模块一致。uTools 实载与现场回执待统一脚本验证。[主轮证据与续验](261114/codex-state-sync/delivery.md#astra-p1-rollout-tail-261125)

- 14:06:53.985 已确认实载 13:56:02.662 版。统一实时脚本 #9 确认两个目标主轮恢复进行中，CT 归组、模型路由 Plan 和待继续资格一致。Float 可见回执通过，Main 可见及实际快捷清读待验。[实载核验](261114/codex-state-sync/delivery.md#astra-p1-rollout-tail-live-261125)

<a id="astra-p1-build-261125"></a>

- 2026-11-25 13:41:25.394，Astra 评审的 P1 修复通过 `closeout` 及源码与随包校验。当前候选为 `V7` / `host-f2d0285b04319163330d` / `renderer-a3ca6197d5f65af1eb04`，builtAt `2026-11-25T05:41:25.394Z`。统一脚本开始监听时仍读到 10:26 版。新版 uTools 实载和双端同包展示待验。[修复、回放与验收](261114/codex-state-sync/delivery.md#astra-p1-followup-261125)

- 13:47:01.010 实载已核对。#11 确认 CT 主子归组、模型路由 Plan 和 73/74 继续资格，实际快捷清读及双端同包可见仍待实测。[重载回执](261114/codex-state-sync/delivery.md#astra-p1-followup-261125)

<a id="native-spawn-and-unread-build-261125"></a>

- 2026-11-25 11:13:43.279，Codex 机器成员补收、人工 Side 历史中断恢复、Desktop SQLite 未读同步通过 `closeout`。该候选为 `V7` / `host-3abb36759263923607ac` / `renderer-8dae0df3d835172ce48a`，builtAt `2026-11-25T03:13:43.279Z`。本轮四组改动的源码、`public` 和 `dist` 镜像相同。此版由 13:41 版替代。[现场证据与回放](261114/codex-state-sync/delivery.md#native-spawn-and-unread-recovery-261125)

<a id="machine-side-live-build-261125"></a>

- 2026-11-25 10:26:53.679，Codex 新机器子轮发现与运行恢复通过 `closeout`。当前产物 `V7` / `host-1081d5709ed0667c5f40` / `renderer-9ad17aebefd620c18779`，builtAt `2026-11-25T02:26:53.679Z`。107 组预加载镜像与随包一致。10:27 实时脚本确认宿主仍实载 11 月 24 日 18:58 版，新版实载与双端同包可见待验。[开发插件入口](../../dist/plugin.json#L1) · [CT 续修与核验](261114/codex-state-sync/delivery.md#machine-side-live-recovery-261125)

<a id="attached-side-build-261124"></a>

- 2026-11-24 18:58:19.148，Codex 原生人工 SideChat、已关闭机器子轮和「待继续」核验修复通过 `closeout`。产物 `V7` / `host-b96346c8beacbfb581a3` / `renderer-abb1931c4f571b4718db`，builtAt `2026-11-24T10:58:19.148Z`。源码与随包各通过 368 项生命周期检查，107 组镜像一致。11 月 25 日 08:57:45.402 实载。双端同包可见待验。[现场根因和修复](261114/codex-state-sync/delivery.md#attached-side-and-continue-261124) · [重载回执](261114/codex-state-sync/delivery.md#attached-side-live-261125)

<a id="native-pin-file-watch-build-261124"></a>

- 2026-11-24 16:23:20.442，B14 数据库文件监听续修通过 `closeout`。产物 `V7` / `host-65d580844322a9027046` / `renderer-41950f6422b090ebc752`。源码、`public` 镜像和随包置顶 Bridge 一致。隔离 App Server 通过 WAL 独立唤醒与 29 条批量恢复对照。[隔离复验](261114/codex-state-sync/status-read-investigation-261116.md#native-pin-file-watch-261124)
- 2026-11-24 16:43:05.967，uTools 实载同一产物。原生置顶及移回 `Tep` 至展开 Float 行可见分别在 3.671 秒和 5.783 秒内，符合 20 秒宽限。Main 展示回执为隐藏。源码在工作区，实键、双端可见和四来源活动验收继续，正式发布待办。[重载实测](261114/codex-state-sync/status-read-investigation-261116.md#native-pin-file-watch-live-261124)
- 2026-11-24 17:39:58.279，F1 同包对账通过。脚本读出的 #92 角标与 Main 实际回执一致，展开 Float 同包的 3 条进行中行和 2 条原生图钉已逐条核对。F1 复测和快捷键实触测试按用户决定收口。[验收规则](../rules/project-runtime.md#companion-task-count-acceptance) · [F1 凭证](261114/codex-state-sync/status-read-investigation-261116.md#script-display-f1-261124)

<a id="native-pin-build-261124"></a>

- 2026-11-24 15:49:34.562，B14–B16 的 Codex 原生置顶独立同步与双端对账通过前置 `closeout`。当前候选 `V7` / `host-027c7b326c5bf93f7173` / `renderer-2b426bfcc137a622ad22`，builtAt `2026-11-24T07:49:34.562Z`。107 组源码与随包镜像一致。源码在工作区，发布待办。[开发插件入口](../../dist/plugin.json#L1) · [分批和回退](261114/codex-state-sync/delivery.md#native-pin-batches-261124)
- 2026-11-24 15:54:08.231，uTools 握手确认新版实载。原生置顶与移回 `Tep` 到 Float 行可见均在 4.81 秒内，符合 20 秒宽限。Main 回执为隐藏。慢库存并发、批量恢复、双端可见、实键及四来源活动仍待现场结算。旧整包已备份，Orca 空库存健康恢复单独登记。[现场对账](261114/codex-state-sync/status-read-investigation-261116.md#native-pin-live-261124)

<a id="state-navigation-build-261123"></a>

- 2026-11-23 20:20:52.644，Codex 轮次、主子归组、来源隔离和快捷导航重构通过本地 `closeout`。产物 `V7` / `host-965a292eb51c05c24c4a` / `renderer-5633387d2636d50becb4`，builtAt `2026-11-23T12:20:52.644Z`。源码与随包各通过 40 个主子状态场景、314 个生命周期和 45 个原生未读检查点。[开发插件入口](../../dist/plugin.json#L1) · [分批记录与手测](261114/codex-state-sync/delivery.md#state-navigation-batches-261123)
- 2026-11-24 08:05:12.204，确认实载 20:20:52.644 候选包。B13 核到 Codex 同轮恢复和主轮自然完成。Orca 空库存恢复后 EyPc 未更新来源健康，双端可见、主子交叉场景和其余来源继续验收。[现场回读](261114/codex-state-sync/status-read-investigation-261116.md#state-navigation-live-261124)

<a id="theme-release-index"></a>

## 发布主题索引

| 主题 | 实现 | 发布 | 验收 |
| --- | --- | --- | --- |
| [L-12 月 23 日任务同步与性能优化](../../docs/worktree-control/261223-main-delivery.md) | 已纳入本地主线，含本批任务源修复、快捷键透传回归和目录校验 | 待用户从主目录 `build/` 打包发布，独立平台 Worker 不随插件发布 | 隔离同步与按键用例通过。同版实机运行与用户验收尚待核对 |
| [Codex 状态与快捷导航重构](261114/codex-state-sync/delivery.md#native-pin-batches-261124) | B14–B16 源码在工作区，16:23 构建已核 | 待发布。`origin/main` 已回读包含上一批源码 `9438660` | 16:43 实载及 Float 置顶往返通过。WAL 慢库存和批量恢复隔离验证通过。F1 双端同包对账通过。F1 复测和快捷键实触按用户决定收口，后续按反馈处理。四来源实测待验 |

<a id="shortcut-pair-pause-261123"></a>

- 2026-11-23，快捷键配对测试按用户指示暂停，恢复只按后续说明。历史有效配对保持 0/10，已记录实机结果保留。双端首次可见仍待验。[现行验收](261120/eypc-shortcut-optimization/jump-cache-component.md#armed-window-pairs-261123)

<a id="main-turn-second-completion-build-261123"></a>

- 2026-11-23 19:28:54.124，Codex 主轮整秒完成结算修复通过本地 `closeout`。产物为 `V7` / `host-a5ae064ba1a21bda40b4` / `renderer-4c8960b0a30ae4d1faad`，builtAt `2026-11-23T11:28:54.124Z`。源码和随包各通过 299 个生命周期检查点。当前实载仍是 15:39:49 版，新版待重载后核主轮自然完成、真实新轮及 Float/Main。[开发插件入口](../../dist/plugin.json#L1) · [修复与回放](261114/codex-state-sync/delivery.md#main-turn-second-completion-261123)

<a id="side-rollout-completion-build-261123"></a>

- 2026-11-23 15:39:49.879，Codex 子任务完成同步修复通过本地 `closeout`。产物为 `V7` / `host-102329f9ef4348512943` / `renderer-22d1456e9c237f554b98`，builtAt `2026-11-23T07:39:49.879Z`。源码和随包各通过 294 个生命周期检查点，107 组镜像与成功收据一致。[开发插件入口](../../dist/plugin.json#L1) · [修复与回放](261114/codex-state-sync/delivery.md#side-rollout-completion-261123)
- 2026-11-23 16:44:52.186，握手确认实载该包。首个完整包 #2 在 7.685 秒后接纳，原误报组已完成。16:45:05.015 主任务开启新轮，#12 发布为进行中。Main 收包时外观页不可见，Float 折叠态应用，双端实际展示待验。[实载与轮次对账](261114/codex-state-sync/status-read-investigation-261116.md#side-rollout-completion-reload-261123)

<a id="same-turn-input-resume-build-261123"></a>

- 2026-11-23 15:01:38.767，同一 Codex 轮答复后恢复「进行中」的修复通过本地 `closeout`。产物为 `V7` / `host-f562ead076a12d9e1ab9` / `renderer-d8cdfcb18129b41d39b0`，builtAt `2026-11-23T07:01:38.767Z`。源码和随包各通过 289 个生命周期检查点，107 组镜像与当前输入、成功收据一致。15:13:52.665 确认实载。脚本核到 Plan 新轮从「待输入」切至「进行中」，真实提问同轮答复和双端可见转态待验。[开发插件入口](../../dist/plugin.json#L1) · [实载回读](261114/codex-state-sync/status-read-investigation-261116.md#same-turn-input-resume-reload-261123)

<a id="live-task-state-idle-probe-261123"></a>

- 2026-11-23 14:39:34.347，实时脚本空闲核查通过本地 `closeout`。产物为 `V7` / `host-dece0e1c31dbe7342127` / `renderer-27a973536c537911b21e`，builtAt `2026-11-23T06:39:34.347Z`。修订脚本已在实载的 14:26:34 版上完成 58 秒监听取证。双端首次可见待验。快捷键配对按[暂停登记](#shortcut-pair-pause-261123)保留历史 0/10。[开发插件入口](../../dist/plugin.json#L1) · [实机证据](261114/codex-state-sync/status-read-investigation-261116.md#r21-reload-1431-261123)

<a id="live-task-state-watch-recovery-261123"></a>

- 2026-11-23 14:26:34.795，V7 任务状态监听保活和静默重接通过本地 `closeout`。产物为 `V7` / `host-dece0e1c31dbe7342127` / `renderer-27a973536c537911b21e`，builtAt `2026-11-23T06:26:34.795Z`。14:31:11.178 确认实载。同一原生 Turn 在 #2 为「进行中」，Plan 实机转态通过，首包在 8.234 秒发出。[实机核验](261114/codex-state-sync/status-read-investigation-261116.md#r21-reload-1431-261123)

<a id="live-task-state-script-build-261123"></a>

- 2026-11-23 13:50:58.981，V7 实时任务脚本和全局快捷键配对首臂修复通过本地 `closeout`。产物为 `V7` / `host-a6021cc8f152f708af66` / `renderer-c0e6e715707df624d58f`。14:00:10.742 确认实载，实时脚本读到首个完整包用时 9.825 秒，Main 后台、Float 折叠。[脚本与实机核验](261114/codex-state-sync/status-read-investigation-261116.md#r21-reload-1400-261123)

<a id="continued-plan-turn-build-261123"></a>

- 2026-11-23 13:34:25.589，继续讨论 Plan 后的旧请求归约修复通过 8 项定向回放与本地 `closeout`。产物为 `V7` / `host-77e3e48e0ec9e098b007` / `renderer-539d235888c529e006da`，builtAt `2026-11-23T05:34:25.589Z`。`public`、`dist` 与成功收据一致。修复版实载及旧 Plan 继续设计的实机回放待验。[开发插件入口](../../dist/plugin.json#L1) · [裁决与验证](261114/codex-state-sync/delivery.md#continued-plan-request-order-261123)

<a id="main-presentation-receipt-build-261123"></a>

- 2026-11-23 12:46:14.123，Main 后台及未展示回执修复通过本地 `closeout` 和 UI 聚焦回放。产物为 `V7` / `host-5231f2e7902005a58f03` / `renderer-6fad1b855e48610dc9b3`，builtAt `2026-11-23T04:46:14.123Z`。13:25:03.099 确认实载，完整首包在 10.120 秒发出。Main 确认后台，Float 折叠态应用。双端首显和精确落点配对待验。[实机时间线](261114/codex-state-sync/status-read-investigation-261116.md#r21-reload-1325-261123)

<a id="scoped-turn-presentation-build-261123"></a>

- 2026-11-23 12:00:31.832，Codex 首包取证、热态补读隔离、全组动作门禁和双端显示回执通过本地 `closeout`。产物为 `V7` / `host-5231f2e7902005a58f03` / `renderer-37d067f406cd29e2648a`，builtAt `2026-11-23T04:00:31.832Z`。源码和随包各通过 283 个生命周期检查点和 44 个原生未读检查点，106 组镜像一致。12:34:19.482 确认实载，完整首包在 8.398 秒发出。Main 和 Float 同轮首显、同机耗时基线和精确落点配对待验。[实机时间线](261114/codex-state-sync/status-read-investigation-261116.md#r21-reload-1234-261123)

<a id="long-turn-reload-build-261123"></a>

- 2026-11-23 10:39:34.647，Codex 长轮次首包与已关闭机器分支归组修复通过本地 `closeout`。产物为 `V7` / `host-7dc42774feddd106c5d2` / `renderer-a096d3a92de9195b2e64`，builtAt `2026-11-23T02:39:34.647Z`。253 个生命周期检查点及 106 组镜像通过，当前输入与成功收据一致。10:12:57 版已实载并对账，10:39:34 版的实载、双端首显与十对可见仍待复验。[开发插件入口](../../dist/plugin.json#L1) · [修复与验收](261114/codex-state-sync/delivery.md#long-turn-reload-repair-261123)

<a id="first-presentation-shortcut-build-261123"></a>

- 2026-11-23 10:12:57.222，Codex Goal 取证、Main 补读、双端展示回执和快捷键配对入口通过本地 `closeout`。产物为 `V7` / `host-a05a1e374f65c6b95303` / `renderer-2b7e8f60729e0c020d53`，builtAt `2026-11-23T02:12:57.222Z`。输入和产物摘要、成功收据及 106 组镜像已对账。10:23:27.988 已确认实载。首个非空包 7.915 秒发送，Float 首次可见时一条跨重载长轮被误报为待核验。Main 有效包首绘及十对精确目标可见待验。[实载与首包](261114/codex-state-sync/status-read-investigation-261116.md#r21-reload-1023-261123) · [修复与验收](261114/codex-state-sync/delivery.md#long-turn-reload-repair-261123)

<a id="first-package-followup-build-261123"></a>

- 2026-11-23 09:21:07.271，Codex 冷库存换代接续和首包回执修复通过本地 `closeout`。产物为 `V7` / `host-3f3790049f54bd195e53` / `renderer-4963806fe7af75d0af0b`，builtAt `2026-11-23T01:21:07.271Z`。5 项定向用例通过，构建回执与当前输入一致，106 组源码、public 和 dist 镜像一致。最近实载仍是 09:07:08.834 加载的 20:53 版。修复包的双端首显、同机首包耗时和十对目标可见待验。[开发插件入口](../../dist/plugin.json#L1) · [修复与现场核验](261114/codex-state-sync/delivery.md#first-package-followup-261123)

- 2026-11-23 09:11:39，Codex 悬浮卡额度提示把剩余时间放在行尾，按等宽字体对齐。当前检出完整 `closeout` 构建通过，产物为 `V7` / `host-6cac75d95f15408b3cd2` / `renderer-87a15f73fc9c0b4b7102`，builtAt `2026-11-23T01:11:39.020Z`。uTools 加载和悬停视觉待手测。[开发插件入口](../../dist/plugin.json#L1)

<a id="verified-first-package-build-261122"></a>

- 2026-11-22 20:53:26.563，Codex 完整首包、库存复用与快捷键优化通过本地 `closeout`。产物为 `V7` / `host-6cac75d95f15408b3cd2` / `renderer-4983c5157ac510935285`，builtAt `2026-11-22T12:53:26.563Z`。输入摘要和回执一致，106 组源码、public 与 dist 镜像一致。2026-11-23 09:07:08.834 已核实实载。Float 确认应用的 #3 可对账两条跨重载的进行中轮次，首次完整包和 Main 有效包首显缺证。`82b22dd` 基线实载及十对精确会话可见待验。[现场分段](261114/codex-state-sync/status-read-investigation-261116.md#r21-reload-0907-261123) · [实施与验收](261114/codex-state-sync/delivery.md#verified-first-package-261122)

<a id="unified-status-shortcut-build-261122"></a>

- 2026-11-22 16:36:59，Codex 状态、库存与快捷键统一修复通过完整 `closeout`。产物为 `V7` / `host-7ddb644fdb6faa08d36c` / `renderer-df9a47127fd151767ff5`，builtAt `2026-11-22T08:36:59.474Z`。源码和随包各通过 242 个生命周期检查点，106 组预加载镜像一致。16:37 的日志仍只有 11:07 的 10:18 版握手。新版双端首包、分段时延和十对实际目标可见待验。[插件入口](../../dist/plugin.json#L1) · [状态修复](261114/codex-state-sync/delivery.md#unified-causality-261122) · [缓存与快捷键](261120/eypc-shortcut-optimization/jump-cache-component.md#unified-cache-audit-261122)

<a id="r21-read-latency-build-261122"></a>

- 2026-11-22 11:19:25，冷启动读态回退和库存去重修复通过完整 `closeout`。产物为 `V7` / `host-5a8520b083257f87cb8e` / `renderer-e64957d336fdfc69d5d4`，builtAt `2026-11-22T03:19:25.633Z`。源码和随包各通过 213 个生命周期检查点。新版尚待宿主加载，主界面和浮窗同包、状态加载时延及快捷键实际落点待实机复验。[插件入口](../../dist/plugin.json#L1) · [实机证据](261114/codex-state-sync/status-read-investigation-261116.md#r21-reload-1107-261122) · [缓存规格](261120/eypc-shortcut-optimization/jump-cache-component.md#cache-refresh-review-261122)

<a id="r21-reload-build-261122"></a>

- 2026-11-22 10:18:53，Codex 冷库存项目归属修复通过完整 `closeout`。产物为 `V7` / `host-c74d74458aa2ae616c6c` / `renderer-320c3bcc53627d6462b0`，builtAt `2026-11-22T02:18:53.495Z`。源码与随包各通过 206 个生命周期检查点，106 组预加载镜像一致。11:07 实载已核，出现同轮状态回退。[现场核验](261114/codex-state-sync/status-read-investigation-261116.md#r21-reload-1107-261122)

<a id="r21-cold-build-261122"></a>

- 2026-11-22 10:00:44，Codex 主轮冷启动识别修复通过完整 `closeout`。当前产物为 `V7` / `host-d1979dad6b83a16d9588` / `renderer-f95ce0220eb3e085897f`，builtAt `2026-11-22T02:00:44.618Z`。输入摘要、成功回执、产物身份及 106 组预加载镜像已核对。源码与随包各通过 203 个生命周期检查点。新版 uTools 握手与重启前后同一运行轮尚待实机核验。[插件入口](../../dist/plugin.json#L1) · [R21 交付与验收](261114/codex-state-sync/delivery.md#r21-cold-ownerless-261122)

- 2026-11-22 09:43:50，同一源码输入重新完成 closeout 构建。产物为 `V7` / `host-c8e1ff444b371844b634` / `renderer-ff3e097be3dffa3fa44d`，builtAt `2026-11-22T01:43:50.690Z`。

<a id="shortcut-review-build-261120"></a>

- 2026-11-20 21:33:26，主检出的需求复核续修通过完整构建。产物为 `V7` / `host-c8e1ff444b371844b634` / `renderer-ff3e097be3dffa3fa44d`，builtAt `2026-11-20T13:33:26.506Z`。当前输入、构建收据、产物身份及 106 组预加载镜像已核对。源码和随包分别通过 196 个生命周期检查点与 40 个原生读态检查点。需求登记和产品真值已同步。最新可核 uTools 握手仍为 18:33，实际目标到达对照为 0/10 组。[当前插件入口](../../dist/plugin.json#L1) · [需求复核结果](261120/eypc-shortcut-optimization/spec.md#post-merge-requirement-review)

<a id="shortcut-f-build-261120"></a>

- 2026-11-20 21:07:36，主检出 F 项修复通过完整构建。产物为 `V7` / `host-8ce94fbe94524811928b` / `renderer-dbd828fae0e28b90e28b`，builtAt `2026-11-20T13:07:36.410Z`。构建输入、收据、产物身份一致，106 组预加载镜像逐字节相同。最近可核的 uTools 握手仍为 18:33 的旧包，本版键位、同任务读态和十组窗口落点待验。[F 项复验](261120/eypc-shortcut-optimization/spec.md#合并后-f-项复验)

- 2026-11-20 20:20:45，主检出的会话状态与快捷键合并版完成完整构建。产物为 `V7` / `host-9ae616bb36a8140759b4` / `renderer-1e6d771023b2e9b5aff7`，builtAt `2026-11-20T12:20:45.469Z`。冷态无补跳、逐来源缓存、Codex 绑定读态与迟到回执的定向回归通过。同版 uTools 加载与实际窗口到达待验。[快捷键验收](261120/eypc-shortcut-optimization/spec.md#实施交付与验收状态)

<a id="shortcut-worktree-build-261120"></a>

- 2026-11-20 20:04:03，快捷键管理工作树的前置完整构建通过。工作树产物为 `V7` / `host-a3230dfd4394e3fae4ae` / `renderer-53b55ff805c289fdffa1`，builtAt `2026-11-20T12:04:03.006Z`。构建时同版 uTools 加载和实机验收待完成。[快捷键管理验收](261120/eypc-shortcut-optimization/spec.md#实施交付与验收状态)

- 2026-11-20 19:51:31.622，旧机器中断归组、同完成实例的原生读态补核及热态快捷键已通过完整构建。当前产物为 `V7` / `host-d8352f0ac722a56c809a` / `renderer-9f307277830535f194ee`，builtAt `2026-11-20T11:51:31.622Z`。最近宿主握手仍为 18:33 的旧包。新版的 Main、Float、快捷入口和十组窗口到达对照待验。[主检出插件入口](../../dist/plugin.json#L1) · [同版验收](261114/codex-state-sync/delivery.md#shortcut-read-reconciliation-261120)。

- 2026-11-20 18:41:11.853，普通 Side 定向订阅后未收到新帧，按原期限唤醒补读。已有可信帧或连接换代时，旧补读失效。首次查询、重试查询以及两种失效条件已纳入源码和产物的构建校验。当前产物为 `V7` / `host-17f7a83078584838956d` / `renderer-58fd227e70b293410f23`，builtAt `2026-11-20T10:41:11.853Z`。uTools 新包待验。[主检出插件入口](../../dist/plugin.json#L1) · [定向验证](../../scripts/check-companion-lifecycles.mjs#L387)。

- 2026-11-20 15:54:20，提交前按同一源码重新完成 `closeout` 构建。当前产物为 `V7` / `host-76820ccd4e3888194fd9` / `renderer-badaca6d487bfad43880`，builtAt `2026-11-20T07:54:20.445Z`。回执和产物身份一致。uTools 实机待验。[主检出插件入口](../../dist/plugin.json#L1)。

- 2026-11-20 15:35:34，本地 `main` 快进至 `150f1c3`，合入悬浮卡片紧凑化并保留本地 Codex 状态同步改动。合入后的 `closeout` 完整构建通过，`V7` / `host-76820ccd4e3888194fd9` / `renderer-badaca6d487bfad43880`，builtAt `2026-11-20T07:35:34.442Z`。产物身份与回执一致。从[主检出插件入口](../../dist/plugin.json#L1)接入 uTools 后，核验[悬浮卡片](261120/eypc-float-card-compact/task-card.md#影响与验收)和[原生状态同步](261114/codex-state-sync/delivery.md#handoff)。

- 2026-11-20 悬浮卡片紧凑化在独立检出完成构建，`closeout` 回执和当前产物一致。`V7` / `host-23b4139e435cd9886f47` / `renderer-a65f9bb41f739bf30516`，builtAt `2026-11-20T06:52:29.476Z`。该产物的 uTools 视觉和交互待手测。[任务卡](261120/eypc-float-card-compact/task-card.md#构建与待验)。

- 2026-11-20 14:58:19.889，Codex B07–B09 续修完整构建通过。V7 / `host-76820ccd4e3888194fd9` / `renderer-9a264f891dc65f33aae9`。已接通连接降级、置顶分区、Side 补证、Plan 热更新与已确认主停态展示。最近实机握手仍为 14:33 的旧包。新包与原生同组验收、实时接替及机器成员覆盖仍开放。[统筹入口](261114/codex-state-sync/README.md) · [分批和构建](261114/codex-state-sync/delivery.md#event-reopen-parity-build-261120)

- 2026-11-19 21:49:20.277，Codex 空 Side 的未知状态修复完整构建通过。V7 / `host-384f67caea0f00df3087` / `renderer-ef6e6ea439e2aed98c72`，builtAt `2026-11-19T13:49:20.277Z`。原任务证据回放归完成，人工 Side 显示「尚未开始」。新包握手、原卡现场核验和浮窗时延待验。 [R22 与现场进度](261114/codex-state-sync/delivery.md#r22)

- 2026-11-19 21:18:51.005，R21 修复包完整构建及两组受控顺序的桥接回放通过。19:46 包为最近一次实机握手，修复包首包及两组交叉实测待验。 [R21 与同版验收台账](261114/codex-state-sync/delivery.md#r21)

- 2026-11-19 20:21:29.637，uTools 确认加载 19:46:03.890 的 V7。历史 Side 中断的归组、完成组清读和浮窗同版时延已核。新登记同一 Turn 冷启动先停后跑（R21）。交叉审批与停态组清读待验。 [当前交付台账](261114/codex-state-sync/delivery.md#current)

- 2026-11-19 19:46:03.890，Codex 状态链 B04–B06 兼容复核补齐 R16–R20，完整构建通过。V7 / `host-8139f1428135e2c4b7f2` / `renderer-35a1dc0b3fe5be0f717e`。最近实机握手仍为 14:57:54.948 的旧包。新版加载、原生对照和渲染时延待验。[当前进度](261114/codex-state-sync/delivery.md#current)

- 2026-11-19 19:23:13.333，Codex B04–B06 已实现并通过完整构建。V7 / `host-3c269c2b404e905a00b3` / `renderer-f6e2e3b2bac16abd4a84`。现场五成员样本回放通过，最终状态链及合同、展示和隐私共 98 项定向检查通过。当前 uTools 仍缺新版握手，逐项原生对照及应用时延待核。[进度与范围](261114/codex-state-sync/delivery.md#b04-b06-review) · [验收证据](261114/codex-state-sync/status-read-investigation-261116.md#b04-b06-verification)

- 2026-11-19 17:26:01.345，Codex 状态链架构复核完成本地交付。V7 / `host-32d3135875e45ff28b54` / `renderer-4ee3b08ea90bb1f64b26`，builtAt `2026-11-19T09:26:01.345Z`。105 组产物一致。uTools 新包加载与八项实机验收待核。[全链核验与阻断条件](261114/codex-state-sync/delivery.md#architecture-review) · [构建与现场依据](261114/codex-state-sync/status-read-investigation-261116.md#v7-architecture-review)

- 2026-11-19 16:38:03.606，Codex 状态链 B01–B03 已完成本地源码与完整构建交付。V7 / `host-30e5fad3b0197c435fa1` / `renderer-d62dca844568c23d8c4d`，builtAt `2026-11-19T08:38:03.606Z`。R1–R8 的新版宿主握手、分段时延和用户手测待验。[分批计划与执行进度](261114/codex-state-sync/delivery.md#current)

- 2026-11-19 16:12:15.155，V7 普通 Side 历史中断归组续修构建通过，Host `host-11cdb9502f572422ef02`，Renderer `renderer-10a9f59fe11946ec8525`。旧 Side 的明确中断早于已完成主轮时，任务按完成与原生读态归组。当前主轮明确中断时保留待继续。等待新版宿主握手和浮窗回执。[归组修复与核验](261114/codex-state-sync/status-read-investigation-261116.md#2026-11-19-普通-side-的历史中断归组续修)

- 2026-11-19 14:57:54.948，uTools 确认加载 14:11:01.228 的 V7。冷启动后台 owner 发出前最长排队 789 毫秒，旧包的 122.065 秒积压在本次未复现。更新时中断的四条样本均已开新轮，仍未续跑的同类实机样本待验。另确认一组已读完成主轮受旧普通 Side 影响进入待继续。[重载实机回读](261114/codex-state-sync/status-read-investigation-261116.md#2026-11-19-1457-v7-重载实机回读) · [Codex 状态改造统筹入口](261114/codex-state-sync/README.md#catalog)

- 2026-11-19 11:03:26.047 宿主加载 10:31:20.044 的 V7。Host `host-2005c6b8259ef4a1b9f5`，Renderer `renderer-7f567d6a5922c44955dc`。「服务器免密运维」恢复为完成未读，与 Codex 的浮窗计数已对齐。冷启动优先 owner 查询均即时发出，后台查询最长仍排队 122.065 秒。[实机回读](261114/codex-state-sync/status-read-investigation-261116.md#2026-11-19-1103-v7-重载验收)

- 2026-11-19 10:11:53.746 Codex 同轮终态确认和实时置顶续修构建通过。V7 / `host-078b38e9bf2b6e875e03` / `renderer-442c1840598a5dee1577`。10:00 截图现场复现「服务器免密运维」完成未读漏项和 EyPc 已读任务置顶跳组，最新包待宿主重载核验。[截图回读与续修](261114/codex-state-sync/status-read-investigation-261116.md#2026-11-19-1000-截图回读与续修)

- 2026-11-18 19:38:25.151 普通 Side 离线恢复续修已构建 V7，`host-ecc2bbb04b9eb53d3f94`，`renderer-20f51a687caa3aacf0dc`。19:18 包已在 19:23 完成实际握手，两条海报机器子任务正确闭合，普通 Side 的 owner 超时后仍未知。续修接入定向持久轮次读取，五条回归通过。待 19:38 包加载后核验海报已完成，BOT 未读及推送、XL 的同目标新样本仍待取得。[重载对照与续修](261114/codex-state-sync/status-read-investigation-261116.md#2026-11-18-1923-重载回读)。

- 2026-11-18 19:18:04.878，Codex 状态恢复与分段计时续修已生成 V7。新增宿主兼容闭合读取，普通 Side 重载询证，关系占位识别和同轮启动、完成分别计时。源码和随包各 81 个生命周期检查点、9 个诊断隐私检查点通过，两个定向门禁文件 19 项通过。19:18 回读 uTools 仍在用 17:57 包，待新包握手与现场样本核验。[实施与验收](261114/codex-state-sync/host-evidence-recovery-plan.md#6-现场回读与下一轮验证)。

- 2026-11-18 Codex 待继续与未读归组续修已构建，`closeout/rebuilt/build-passed/exit0`，V7 / `host-6056027ecd74f7944bdd` / `renderer-3c74bc21c91e0e5c5a72` / `2026-11-18T09:57:15.037Z`（上海时间 17:57:15）。已关闭机器子任务和已确认完成未读按新规则聚合。本机已验 17:08 版的普通 Side Chat 完成接纳，新归组的宿主加载待验。[现场核验与归组修复](261114/codex-state-sync/status-read-investigation-261116.md#更新后的待继续与未读归组)。

- 2026-11-16 F1 已落实：最终回复前通过 `--closeout` 运行同一构建检查器，Stop 保持兜底，来源分开记录、锁与成功缓存共用。本轮 `closeout/rebuilt/build-passed/exit0`，V7 / `host-87ced8e99b3df0963edb` / `renderer-5ecbdd9c38811304ef55` / `builtAt=2026-11-16T05:51:16.341Z`（上海时间13:51:16）；需求真值已同步。未安装、重载或实机验收。[构建流程](../rules/documentation.md#build-and-core-version-sync-required)。

- 2026-11-16 快捷跳转误清其他未读：已修正原生集合变化时的过宽清理，只处理本次确实移出的任务，并排除 CodexHost 外部会话。源码与镜像同步，已包含在上述前置构建产物；多任务宿主手测待验，未安装或重载。[原因、范围与待测](261105/codex-unread-linkage/task-card.md#2026-11-16-快捷跳转误清其他未读)。

- 2026-11-16 13:00 Codex两类状态误判修复已实现，自然Hook最新回执为hook/rebuilt/build-passed/exit0：稳定Turn身份、受限旧节点恢复及机器来源登记已接通，身份补查仅更新未读；当前inputDigest匹配成功状态，七个源码与public/dist镜像一致。当前生成包晚于回执且未获对应回执核验，未安装、加载及V01–V12未验，S02/S04/S06不关闭。用户已授权Root提交推送，Git结果另报；[实现、历史失败与最新构建证据](261114/codex-state-sync/status-read-investigation-261116.md#7-本轮实现与验收边界)。

- 2026-11-16 Codex 未读冷启动续修已获用户反馈通过：自然 Stop Hook 回执为 hook/rebuilt/exit 0，V7、`host-94a52604d80652934760`、`renderer-b8e50f43a7ff42bc9146`、builtAt `2026-11-16T01:41:25.205Z`。当前 public 产物 Host/Renderer 相同，但 builtAt 为 `2026-11-16T01:48:56.412Z`。两次真实只读核验选中 128 条原生 ID，含机器线程；先前四条漏项在集合内。用户反馈不替代全部场景、Windows 或实际加载验收；[证据及待验](261114/codex-state-sync/raw-requirement.md#2026-11-16-未读冷启动续修)。

- 2026-11-15 Codex 状态同步源码已实现：v13状态流改按实际结构识别，保留v6路径；新增无状态协议模块和候选原子提交，目标失配走现有恢复并限制相关写入；连接/owner/目标过期结果不回写。自然 Stop Hook 回执已通过，但当前产物 builtAt 晚于回执，插件实际加载与 S01–S09 场景仍待验；独立入口预算存在既有漂移且本次未通过。未跑自动化测试、未安装重载；[唯一规格、证据与S01–S10待验清单](261114/codex-state-sync/raw-requirement.md#L1)。

- 2026-11-14 Hook 规则裁决：收尾构建只由同步 Stop Hook 执行。未回结果、未获信任、锁占用或未知只报缺口；模型不手动 build，不伪装调用处理器。真实失败后才定向修复并交自然 Stop 重验。本条不产生新产物身份。

- 2026-11-14 显示标签增量：账号显示邮箱名前四位加完整域名，仅去掉末尾 .com；重名序号仍放在时间末尾。SHA-256 去重不变，完整邮箱不落盘。20:52 自然 Hook 回执已覆盖此前源码与本轮 Hook 文案：V7 / host-46e2d9b53fc524f3409c / renderer-84aa25e1092762ee1804 / builtAt 2026-11-14T12:52:06.897Z；这不是真实插件验收，也不覆盖此后新增的 Hook 文案。

- 2026-11-14 提示格式补充：悬停绝对时间改为上海时区 MMDD-HHMM，按账号左对齐分行。区分序号放在时间末尾，如 c222 1120-2224 ·1；无序号不占位。Cursor 仍为月与 Bot 两行，常态月规则和 D/H/M 不变。该轮构建身份保留为历史，不代表本次标签增量。

- 2026-11-14 显示收敛：常态只显示最大时间单位，如 5D、3H、25M；悬停只显示上海时间 YYMMDD-HHMMSS。Codex 每账号一行，Cursor 常态只用账号月周期，悬停分月与 Bot。上次数据和部分数据保留，13 类宿主手测未验。 Root 手动调用既有 Stop 处理器完成最终完整构建，manual/rebuilt/exit 0：coreVersion V7 / hostAssetId host-792c101e812567f159e2 / rendererAssetId renderer-148862647309f609b6d7 / builtAt 2026-11-14T10:22:25.110Z。实际 Magpie 快照投影为 Cursor 常态 2D，月 261117-135221，Bot 261116-135353；未载本机额度。不是自动 Hook 或实机成功，未跑自动化测试、未安装重载、未提交推送，宿主及 13 类矩阵待验。

- 2026-11-14 账号去重与重置展示已完成最终完整构建：统一计算同账号周、其余账号池、环和四类重置；展开卡取消左侧原生额度与右侧重复额度。14:31 生产投影为当前 c222 周 99%，排除两个重复 Codex 窗口，其余 Codex 61%，Cursor Models 45.4%，Cursor Grok Bot 留在 Cursor。V7 / host-792c101e812567f159e2 / renderer-a231c1aa0813d0e7c024 / builtAt 2026-11-14T06:45:24.329Z，manual/rebuilt/exit 0。13 类宿主手测未验，未安装重载或提交。

- 2026-11-13 Magpie 悬浮提示精简方案已落地：悬浮前只留 Codex、Grok、Cursor 三家重置时间，展开后只补额度，重置不重复。取数、水球、外环和预览不变。本轮仅文档，代码未改，构建与宿主未验。[细化方案](261113/magpie-reset-hint/spec.md#requirements)。

- 2026-11-13 用户确认 Magpie 多账号额度改造「可以了」，接受交付：本地、远端各自汇总有效 Codex 普通周窗口，再按新鲜度／周读数／正余额仲裁；水球、补环、实际展开卡和两处预览共用结果。Claude 周零值保留，无普通周时隐藏环；零值格收缩，右侧显示来源、读数、重置与可见过期标记。本机实时生产投影为两账号 0%＋84% → 42%，不是固定使用设计算例的 42.5%。17:12:03 经 Stop 处理器手动调用完整 build 通过，回执 manual／rebuilt／exit 0，已纳入最终帮助；EyPc V7 / `host-7ae69a4b6595322276fd` / `renderer-887ee334f08a5dd471cd` / builtAt `2026-11-13T09:12:03.162Z`。[完整插件入口](../../dist/plugin.json#L1)及[验收决定与证据边界](261112/magpie-codex-weekly/task-card.md#本次验证结论)。包含检出既有并行改动；此前实现阶段未运行自动化测试套件，未操作安装重载，也未提交推送。用户确认不代表完整矩阵逐项实测或原聊天打开故障已解决；Git 提交推送已获授权，由 Grok 唯一执行，尚不记作已完成。

- 2026-11-13 15:44:00 构建 Stop Hook 补齐逐次轻量回执：记录入口来源、匿名会话、时间及重建／复用／失败／锁占用，最多100份，不保存原始事件与输出。9项定向检查、完整 build、需求真值同步通过；手动调用的真实回执分别为 rebuilt 与 reused，宿主自动 Stop 仍未验。当前根 dist 为 EyPc V7 / `host-7ae69a4b6595322276fd` / `renderer-36f549c83cdd401d1829`，包含检出既有改动；[实现与证据](261113/task-action-path/task-card.md#stop-逐次回执补齐)。未安装重载、重启或发送业务任务。

- 2026-11-13 15:34:00 Magpie 本地多账户额度续修候选：纯本地与远端模式的本地回退统一复用账户选择，修正首项 0% 和 Token 余额遮住当前账户 86% 周额度。实时生产模块投影的网格、周额度与展开卡均为 86%，重置线一致；15:32:28 完整 build 的合同、类型、Vite、uTools 与保全校验通过，最终读回源码／public／dist 身份一致。EyPc V7 / `host-7ae69a4b6595322276fd` / `renderer-36f549c83cdd401d1829` / builtAt `2026-11-13T07:34:00.925Z`；[完整插件入口](../../dist/plugin.json#L1)及[续修与人工验收](261112/magpie-codex-weekly/task-card.md#2026-11-13-本地多账户选择续修)。无本会话原生 Hook 调用证据，主控按回退规则直接构建；未跑测试套件，真实宿主未验。包含检出既有改动，需重新接入 uTools 开发插件，未安装重载、提交或推送。

- 2026-11-13 15:34:00 项目构建收尾改为同步 Stop Hook 执行 `npm run build`，取消 Grok 构建 Agent 要求。六项定向检查、处理器实跑完整 build、相同输入复用、需求真值与文档检查通过；Codex 已发现并信任新定义，真实 Stop 自动事件来源仍未独立核验。最终读取成功缓存与当前输入一致，根 dist 为 EyPc V7 / `host-7ae69a4b6595322276fd` / `renderer-36f549c83cdd401d1829`，包含检出既有并行改动；[实现与证据](261113/task-action-path/task-card.md#开发收尾自动构建)。本轮补齐新增 Hook 测试的 MJS 类型声明后，完整 build 的类型检查已通过；这不改变其它独立门禁或历史候选的结果。未安装加载、重启或发送业务任务。

- 2026-11-13 15:28:07 Windows 原位展开／手动缩放候选：Windows 水球和卡片接入预留视口与透明命中，移除超过 460 DIP 即丢弃手动高度的逻辑，补原生缩放读回、失捕获接续及有界失败恢复。语法、生产源码与整仓语义类型、Vite／uTools 产物、镜像、身份、需求真值和链接通过，独立静态复核无确定 P1 阻断；构建中并行新增测试缺声明（TS7016）曾阻断，声明补齐后整仓类型复核通过，最终产物按分段构建完成。主入口预算 14930／279／160 仍超限，未掩盖或放宽。未新增／运行自动化测试套件，Windows／Mac 宿主未验。EyPc V7 / `host-7ae69a4b6595322276fd` / `renderer-05d5887822d62ee53581`；[固定候选入口](../../output/eypc-windows-float-20261113-152807/dist/plugin.json#L1)与[实现、检查边界及人工验收](260915/float-edge-rail/windows-diagnostics-review.md#2026-11-13-windows-原位展开与手动缩放)。包含当前检出既有改动，未生成新 upxs，未安装重载、发送、提交或推送。

- 2026-11-13 12:41:01 待输入共用循环候选：角标点击与专用快捷键共用进度，新增真实待输入重启整轮，旧回执隔离，普通刷新及无关成员更新保持进度。Grok提供主体补丁与文案，主控复核并细化边界。语法、局部类型、Vite编译、合同一致、102组镜像与源码/包内/UI身份、需求真值同步通过；未新增或执行测试。既有主preload入口预算14889行/279函数超过14782/278，本轮未修改主入口或放宽预算。EyPc V7，Host/Renderer见[候选生成身份](../../output/eypc-input-cycle-20261113-124101/dist/runtime-identity.cjs#L1)；[独立候选入口](../../output/eypc-input-cycle-20261113-124101/dist/plugin.json#L1)及[实现与手动验收](261106/task-state-recovery/task-card.md#2026-11-13待输入点击与快捷键共用循环)。含检出既有改动，根目录旧dist未替换，实机未验，未安装重载。用户已说“这部分可以了”，接受本轮改动并授权本地提交；这不是自动门禁或实机验收。用户已接受本轮改动，进入本地提交；未推送。前轮混合候选身份不随本次提交更新；提交真值沿用既有构建记录，不是新源码精确构建。

- 2026-11-12 19:43:23 紧凑角标点击修复候选：移除 macOS 停驻水球／卡片紧凑容器的固定层级，解除透明下半区拖动面对数字角标的遮挡；导航、已读、拖动几何与透明区穿透逻辑不变。源码／产物层级、合同、类型、生产构建、插件产物、102 组镜像、入口预算、来源锚点与需求真值同步通过；未新增或运行 Vitest 等测试套件，实机未验。EyPc V7 / host-a66e26394ffdc0435e96 / renderer-63c6e1f3867daa3cf2d6；[完整插件入口](../../dist/plugin.json#L1)及[修复与待验](260915/float-edge-rail/windows-diagnostics-review.md#2026-11-12-紧凑角标点击遮挡修复)。未安装重载、提交或推送。

- 2026-11-12 15:38:09 Magpie Codex 周额度显示修复：水球左上补周百分比，展开额度行追加 M·周，余额回退显示 M·Token；原账户轮换和原生额度保留，codex-2 金额暂不处理。实时接口投影两处均为100%，合同、类型、构建、插件与文档检查通过；未跑 Vitest，核心映射缺 Magpie 路径及旧测试断言待维护，实机未验。EyPc V7 / host-a66e26394ffdc0435e96 / renderer-c53128355a63b011e817；[候选入口](../../dist/plugin.json#L1)及[实现与待验](261112/magpie-codex-weekly/task-card.md#L1)。包含已有窗口修复，未安装重载、提交推送。

- 2026-11-12 Windows 展开高度限制：只在 Windows 水球和卡片展开时，丢弃超过 460 的旧保存高度，保留其宽度和未超限的手动尺寸，并用内容高度受工作区限制。原生位置未四项写准就不再展开。Mac 预驻窗口未改。语法检查和预加载镜像已同步。13:17 安装包已传到 Windows 桌面，未安装，实机未验。

- 2026-11-12 10:52:26 水球收缩与启动残影续修候选：紧凑画面和拖动区使用实际锚点偏移，macOS 分开稳定预留视口与内容面板，取消最近角二次定位及缩放进入动画；首次显示等待当前窗口／呈现序号的页面首帧回执，收起裁空预加载卡片并请求重绘，重建重置穿透。语法、类型、合同、生产构建、源包保全、102组镜像、入口预算和需求真值检查通过，未跑测试套件或启动宿主。2026-11-12 用户确认卡片收缩残影没问题；重启第一帧、收缩时水球左侧闪现、内容刷新、透明区、手动缩放及 Windows／贴边条仍未验。EyPc V7 / host-e10bb9c657ee5f82bcb5 / renderer-cf132ca8b5081c731135。[完整插件入口](../../dist/plugin.json#L1) · [修复与人工验收](260915/float-edge-rail/windows-diagnostics-review.md#2026-11-12-收缩闪现与重启残影续修)。包含原工作区既有改动，未安装重载。

- 2026-11-11 22:52:33 macOS 水球按角落展开候选：展开和收起不再移动窗口；水球钉在当前窗口里离锚点更近的角，面板从同一角铺开。类型、合同、生产构建和包校验通过；实机未验。EyPc V7 / host-9138a8fdc85abd54b9ad / renderer-f320c51205b562958815。[插件入口](../../dist/plugin.json#L1)。

- 2026-11-10 22:31:15 macOS 水球原位展开候选：取消准备阶段强制切回水球，偏移取锚点减实际窗口原点；先透明准备，再提交窗口尺寸，目标视口匹配后显示目标界面，收起同序。语法、类型、合同、构建、uTools 包校验及既有 source/packaged 保全检查、入口预算和文档链接通过；未跑 Vitest 或启动宿主，macOS 像素与 Windows 共享路径回归未验。EyPc V7 / host-dafdd6c013ad329bfa29 / renderer-5d40833ee0d63b9664a7；[完整插件入口](../../dist/plugin.json#L1)及[方案与待验项](260915/float-edge-rail/windows-diagnostics-review.md#2026-11-10-macos-原位展开续修)。包含已有检出改动，未安装重载、未提交推送。

- 2026-11-10 17:23:11 Windows 滚动条与安全查询修复候选：展开任务/项目列表隐藏双轴原生条形、禁横向溢出，保留纵向滚动；管道改用内核对象类型 6，ACE 标志位显式整数运算，失败原因细分。SSH kmserver01 已核为 Windows，完整脚本及真实 Node/execFile 工厂分别返回 secure / 1130ms、secure=true / 414ms。语法、合同、编译、镜像、运行身份和入口预算通过；未写或运行自动化测试。EyPc V7 / host-276406b71202a45e4674 / renderer-813f05d5c341803fcad0；[完整候选及现场记录](260915/float-edge-rail/windows-diagnostics-review.md#实现现场结果与当前候选)。新包加载、拖拽视觉、未读同步及完成回落未验；17:17:27 中间候选因枚举错误不作交付，旧故障证据保留。

- 2026-11-10 16:46:58 Windows 未读通道续修候选：根据原生程序代码补 Windows 命名管道、异步所有者/写权限检查、连接单飞与断连绑定撤回；合法本地 v3 context 继续精确选桶并重放，不猜测两个身份桶。语法、类型/合同、生产编译、102 组 source/public/dist 资源、13 字段身份和需求静态校验通过；入口收紧为14782／278／160。静态未读 owner 基线随断连撤回变更更新，并增加 Windows 重置接线必备项。EyPc V7 / host-fac102c28780051c814f / renderer-a28e5b966d5d77d75547；[完整 dist](../../dist/plugin.json#L1)及[Windows 候选 ZIP](../../output/EyPc-Windows-unread-20261110-164641.zip)已生成，旧产物已保留。ZIP 文件名时间为打包标签，以包内上述构建时间为准。未写或运行自动化测试，Windows 权限 API、实时 context、未读→已读及结束回落待用户手测。上版16:10:35已获Windows任务识别/运行传播/Float applied回传，视觉与未读不随之通过。[实现、证据与手测步骤](261105/codex-unread-linkage/task-card.md#2026-11-10-windows-未读通道续修)。

- 2026-11-10 16:46:58 Magpie 远端 key 限额增补候选：仅 Codex＋Magpie、免费 Codex 无自身明确额度、无具体 agent 读数时，以唯一有限远端 key 中剩余比例最低的窗口同步显示外环与中间；保留无限、真实零额度、账户轮换及液面规则。三个入口共用投影，并补悬停、读屏与使用说明。领域 290 项及新增 UI 三项通过；最近一次两 UI 全文件 118 通过／17 失败，17 项全部在隔离旧源码基线复现。最终隔离 build、类型、source／packaged 保全、102 组镜像字节与 13 字段身份通过；入口收紧为 14782／278／160，由并行工作修改，本项未动预算。`validate:mirrors` 仍被未读 owner 的静态基线变更拦住，未更改基线。EyPc V7 / host-fac102c28780051c814f / renderer-a28e5b966d5d77d75547；[固定完整候选入口](../../output/eypc-magpie-261110-164658/dist/plugin.json#L1)与检出 dist 同步，manifest 1.2.6，无新 ASAR。包含快照内既有并行改动；远端额度及前两项新包实机验收仍未测。[实现、失败边界及手动接入](261013/1946-side-terminal-reconcile/task-card.md#2026-11-10-远端-magpie-限额展示增补)。

- 2026-11-10 16:10:35 Codex 联合修复当前候选（实测前读回时间；较早 15:34:43 构建的代码身份相同）：缺失两个置顶字段可正常读取，非法类型仍拒绝；临时等待统一进程序号，完整原生请求集按成员接管，Side 代次不串入主集合。补本地状态／App Server／任务投影诊断及健康空结果区分。专项 Bridge 63 通过；另六文件 411 通过／1 既有失败；扩展 Bridge 10 项旧失败与 guardian 循环均在匹配旧身份包复现，未改原断言，不宣称扩展全过。完整 build、source／packaged 保全、100 组镜像、13 字段身份、需求登记通过；入口维持 14797／279／160。EyPc V7 / host-88fb54a5fd335b49a370 / renderer-9307bea5cd0bd0fddb58；[完整 dist 入口](../../dist/plugin.json#L1)已生成，无新 ASAR，未安装重启、提交或推送。manifest 1.2.6 与用户 Windows 报告 1.2.7 的差异保留。聚焦复核未发现两项修复尚遗漏的确定源码改动，可开始定向实测；历史回归缺口与新包 Windows／macOS 实机未测仍保留。[改动、失败对照及手动接入](261013/1946-side-terminal-reconcile/task-card.md#2026-11-10-windows-注册表与旧待输入联合修复)。

- 2026-11-10 12:46:31 macOS Codex 状态续修候选：修正 Side started 写入主轮次、完成发布重拼动态起点、rollout 同 Turn 事件时间污染三条来源路径；普通 Side 新增有限拒收诊断。语法、入口预算、100 组镜像、13 个运行身份字段、需求真值登记静态校验及 Vite 编译与预加载准备通过，入口仍为 14797 行／279 函数／160 可变绑定；遵守用户约定，未写或运行自动化测试。EyPc V7 / host-c937dd796220736db8c8 / renderer-84b8584034a1a2be78bf；[候选包](../../output/EyPc-codex-state-20261110-124312.asar)包含检出中既有相关改动，未安装重载。订阅根仍有一名匿名 Side 的终态缺口，整组完成及稳定性未验，不宣称现场已修复。[本轮修复与待验项](261013/1946-side-terminal-reconcile/task-card.md#2026-11-10-macos-状态异常续查)。

- 2026-11-10 11:39:55 Windows 启动与采证续修候选：补官方原生 CLI 目录及旧候选未命中时的当前用户桌面包查询，原生启动不探测外部 Node；记录实际启动／初始化和模块降级。补快速切换丢样、贴边线漏采和采证跳过原因，不改锚点算法。140 项不同定向检查及类型／合同／生产构建／源包保全通过，入口预算不变；扩展门禁仍有 3 项在未修改 HEAD 同样失败，未修改原断言。EyPc V7 / host-0b29dfca94df48bfc771 / renderer-74730ca05e5eaa33ac94；完整 dist 已生成，未安装重载，Windows 现场因果和用户验收待回传。[原因、边界与验证](260915/float-edge-rail/windows-diagnostics-review.md#L7)。

- 2026-11-09 20:03:25 Windows 内置采证候选：根据本机回传确认 CLI／Node 可运行但外部日志／窗口读取受限，补关键模块加载状态、按来源的候选未命中计数及当次失败计划快照；Windows 水球收起改为只请求重绘，不切换原生透明度、不在重绘回调写位置。调试日志限前12次几何变化，对屏幕窗口区域、页面、再次屏幕区域采集像素摘要，不保存截图；权限／能力缺失和超时单独记录。118项不同定向检查、类型／合同／生产构建和源／包校验通过，入口14797行／279函数／160绑定并收紧预算，镜像98组已跟踪及2组新增通过。EyPc V7 / host-a042aee90a2444e80c74 / renderer-097465087482145ac72b；取代16:50候选，未安装或重载，Windows现场因果与验收仍待新日志。[续修、依据与验证](260915/float-edge-rail/windows-diagnostics-review.md#L1)。

- 2026-11-09 16:50:16 Windows 诊断复核候选：补齐悬停／展开意图、重复与被忽略请求、请求和窗口关联、面板视口／透明度与原生呈现状态；Codex 诊断拆入模块，入口降为14808行并收紧预算，补有限错误名及日志落盘验证。87项相关检查、类型／合同／生产构建和源／包校验通过，99组源码／public／dist一致。EyPc V7 / host-bfbcd1b6df99ec196a64 / renderer-8abf1a07c6692593a16d；取代16:37候选供下一次Windows复现，根因与实机验收仍待回传日志。[复核与验证](260915/float-edge-rail/windows-diagnostics-review.md#L1)。

- 2026-11-09 16:37:56 Windows 排障候选：用户日志确认加载 host-3a5c454625e601751199，但二次悬浮坐标与渲染状态缺记录；Codex 清单读取两次失败，原日志缺失败分类。已补窗口几何和渲染观察、Codex 错误阶段与有限分类；悬浮桥接48项、定向4项及构建通过。新产物 EyPc V7 / host-364d6e99c6ab3d9da6e1 / renderer-9670d6f3dbb48d93d23e，待 Windows 加载并回传复现日志，两个问题根因和验收仍未闭合。[定位与诊断边界](../knowledge/ARCHITECTURE.md#float-placement-boundary)。

- 2026-11-06 15:59:04候选：修复动态页搜索提示误用总体30天/总库存数量，补动态配置到Float快照；待继续豁免动态窗、循环一致。默认一周但保留当前72小时，总体30天独立配置。整合17项定向、类型/合同/隔离build与核心门禁通过。host-b6175cbd81243ace4b9e / renderer-cd33fd9d59935efe0aa6，EyPc V7 / 0.1.0；dist已准备，未实机验收；提交与远端以本次 Git 回读为准。[任务及验证](261106/task-state-recovery/task-card.md#L1) · [明确需求](requirements/task-recovery-visibility-raw-002.md#L1)。

- 2026-11-06 15:39:58已确认实际加载15:24:45候选。AG两条内部stopped但活动锚点10月29日，超过实测72小时窗口；未隐藏/暂停、未置顶，最终dynamicGroup=none，缺席原因已闭合。未更改窗口规则或恢复业务任务；按钮实点运行仍待验收。[重启核验](261106/task-state-recovery/stopped-evidence-audit.md#L1)。

- 2026-11-06 15:24:45：继续任务/单击实施计划与AG匿名可见性诊断已完成隔离构建；host-7672017359787d10498c / renderer-36fd4d65ecf12307291e，EyPc V7 / 0.1.0。整合49项定向、类型、合同、源/包核心门禁通过，工作区dist准备；尚未实机加载，未恢复业务任务、未提交推送。AG两条内部stopped，双核心completed，动态缺席仍待新日志闭合。[任务与验证](261106/task-state-recovery/task-card.md#L1) · [状态审计](261106/task-state-recovery/stopped-evidence-audit.md#L1)。

- 2026-11-06 14:39:56续修：用户已加载13:46版；改按内部日志核验，三词Plan实际已消费并完成，剪贴板现已原生归档，不能以消失替代Plan实机验收。按本轮明确决定实现最新未实施Plan待输入；Kernel171项及新增匿名成员诊断1项通过，隔离build/validate通过。新候选dist准备但尚未加载；CN根完成而聚合stopped的具体成员因现有日志缺字段仍待新诊断，未清真实中断、未改原生读态。[完整审计与候选](261106/task-state-recovery/stopped-evidence-audit.md)。

- 2026-11-06 13:46:19续修：已确认用户加载13:17版。八项待继续中两条实际有原生Plan实施触发，已修漏读并完成真实结构回放/11项定向测试及隔离build/validate；候选dist准备但未安装。四条真实中断保留、一条核验期间原生归档并获插件确认、一条CN子任务聚合仍待查。[逐项证据与交付](261106/task-state-recovery/stopped-evidence-audit.md)。

- 2026-11-06 13:17:16续修候选：Float画布固定normal色彩方案及透明外壳，明确Plan执行同时间清除修复；定向回归、build/validate与镜像通过。候选dist已准备、旧dist备份；原生UI输入目标失效，尚未安装，不能宣称矩形已消失；两项Plan消费关联仍待查。[交付与限制](261106/task-state-recovery/task-card.md#本轮验证与交付状态)。

- 2026-11-06 12:26:19任务状态续修：已修复终态中断成员压过真实完成未读的问题；新包已安装，实机确认“261105-CN-主控迁移自动交接”从待继续回到已完成未读，原生未读未消耗。Kernel158、Topology6、源/包生命周期各60及build/validate通过；生命周期单测2项旧失败已基线复核。Plan消费关联与物理聚焦仍待验收；未提交推送。[任务、归因与实机验证](261106/task-state-recovery/task-card.md)。

- 2026-11-05 第二版现场复核：运行进程持有的安装包与第二版 97 项代码一致，Host/Renderer 指纹均为下条候选，用户重打包时间 15:13:00。同 revision 已读恢复两次真实接纳并获 Float applied。原截图“261028-SRM-分润总体统筹”经 Codex 原生打开后，15:16:24.976 出现明确 read，revision 77 于 15:16:24.998 获 applied，证据到 ACK 22ms；开始时原生已经已读、插件为 unknown，完整未读→已读起点尚未实证。[现场结果与限度](261105/codex-unread-linkage/task-card.md#第二版现场核查2026-11-05)。

- 2026-11-05 Codex 已读联动第二版：用户已替换第一版但仍无效，已加载身份与恢复事件均确认。原生保存已读关闭 stream patches，重复 follow 可返回同 revision 的新 read 值；已修正矛盾同版本误拒，并补精确 read 缓存、单飞及合并尾随重查。静态、类型、合同、独立构建和 97 项包内资源核对通过；候选 EyPc V7 / host-c36e730c7d356298f6e4 / renderer-d5d0bb8df1cb5430e783 / 2026-11-05 15:06:35。实机加载、点击与 Main/Float 应用尚未验收，未跑自动化行为测试。[现行状态与续修记录](261105/codex-unread-linkage/task-card.md#L1) · [第二版插件入口](../../output/codex-unread-261105-150635/dist/plugin.json#L1)。

- 2026-11-05 Codex 已读联动第一版（已被用户替换验证仍无效）：按用户指定通过 `group/grok` 子 agent 分派，加入有效 v3 绑定恢复重放、缺绑定时的文件变化定向快照、迟到快照版本保护和匿名通知诊断；静态、类型、合同、97 项资源一致性及独立构建通过。旧候选 EyPc V7 / host-e814aa45c3101f1183bd / renderer-1cf6682d9a26531497cb / 09:42:17；错误的同 revision 门禁与未通过实机的结果由上条第二版续修接管。[任务、实现与验证](261105/codex-unread-linkage/task-card.md#L1)。

- 2026-10-30 Codex 外观编辑：紧凑间距、套框精简、选择栏宽度与部件悬浮提示已形成候选；隔离预览及构建通过，产物 EyPc V7 / host-bb5c3e6592029901e20d / renderer-0a02df218514f520de85 / 16:03:32。检出运行身份落后；用户暂不进行 uTools 实机验收，后续需明确同名包的目标和加载身份。[需求、实现与验证](261030/codex-appearance-editor/spec.md#L1)。

- 2026-10-30 Codex Plan 待输入续修：计划请求与未读并存时优先显示待输入；消费者原 30 项失败已核查，夹具补全后修复 Claude／Cursor 重复读取库存，并对齐已精简运行页。控制器及 UI 全文件 129 项通过，相关状态、浮窗、Plan 桥接、诊断与帮助共 452 项通过。最新隔离候选 EyPc V7 / host-bb5c3e6592029901e20d / renderer-df7c331f52f070d6703e / 14:39:36，包含构建时其他未提交源码；候选身份、合同及 uTools 校验通过。检出同期 14:34:17 构建保留，Renderer 指纹落后于最后源码；实机验收按用户要求暂缓。[任务、验证与待办](261030/codex-plan-input-priority/task-card.md#L1)。

- 2026-10-26 固定上一／下一触发链修复：Gateway 外层排队阻断合并、热态入口重复强刷均已修；双向跨来源 50 次回放从 50 次打开降为首个＋末次 2 次，打开并发一及普通命令串行保留，热冷／普通入口 7 个聚焦用例通过；构建完成。新包 EyPc V7 / host-75da8ededb2235654830 / renderer-3c79a9de1e6ee9d72820 / 19:09:04。整个 uTools 无响应是否消除仍待宿主复验；最终核心结果及前轮采证边界见[任务与验证](261026/task-cycle-freeze/task-card.md#L1)。

- 2026-10-25 任务状态续修：独立连接器notLoaded/interrupted、外部Goal旧none缓存和251MB快照逐片拼接三条缺口已修；最新生产回归先红后绿，核心26项检查/463测试通过，真连接四项约290MB在4769ms收齐。产物19:47:51：host-df1d950f6de45e0c2b99 / renderer-d5a67b79e87844756e5d；20:01:51精确加载；真实待输入出现→接受回答解除，原四项齐备；收尾新增活动E后原生/UI均5进行中/0待输入，20:08自动轮次边界无stopped跳变；旧版热态失败保留；Git交付以本轮提交与origin/main版本回读为准。[任务与设计](261010/0937-gpt-input-compat/task-card.md#L3) · [状态与核验](261010/0937-gpt-input-compat/verify.md#L3)。

- 2026-10-22 Orca 状态文件唤醒与按需 CLI：相位投影与 CLI 共用 `sessionState`，消除来回跳；离开进行中或未知窗格补读一次，兜底 5 秒（未被状态文件覆盖的进行中窗格 1 秒），来源关闭不调 CLI；帮助改为“正文读入即丢弃”。`orcaWake` 6/6、全量 2199/2199，构建 `host-83c5266318a1c7739b2a / renderer-9ddc96217321ca4ff4c4`（2026/10/22 16:18:43）；宿主重载复验待做。[任务与实现](260913/orca-companion/spec.md#L33)。

- 2026-10-18 任务状态及 Desktop-only 恢复提示续修：已确认完成的 ephemeral Side 保留本进程成员/终态，停止写入未来恢复提示；新运行/等待重新保存，未知证据与未完成 Goal 仍保留。排除前序脏改的提交候选快照26项检查/365测试、55项生命周期通过；生产 Bridge 定向17项及既有工作区完整构建证据独立保留。最新包 EyPc V7 / host-abd34702f885b19bbd12 / renderer-941f0a10e4b7c1c3269d / 13:47:59，用户安装后13:59:57.738精确握手 `host-loaded`。原目标目前已归档，获准清理的旧提示也已缺席，精确预检因此未写入；可见另一未知根身份不同，未扩展清理授权。原目标整组终态为 `live-terminal-inconclusive-target-archived`，不将归档缺席当作完成展示通过。首轮 Cursor、机器拓扑、Orca 等待和未命名归根的现场证据保留。已授权提交推送，精确提交与远端结果以 Git 回执为准；其余未知根后续核查。[任务](261018/task-state-repair/task-card.md#L1) · [续修与收据](261018/task-state-repair/terminal-recovery.md#L1) · [真实核验](261018/task-state-repair/live-verification.md#L1)。

- 2026-10-14 核心回归与上游演进：统一verify按Git差异映射8组核心；剥离旧1425后独立快照24个检查/308项测试通过，源码核心40/生命周期55/未读23；MQTT保持显式排除。静态artifact/schema/baseline探测及Orca结构失配防护已落地；修复系统元文件污染产物身份，重建通过。当前新包 EyPc V7 / host-d10e931a3ebc96931fd7 / renderer-b444fcf98569a9f24e93 / 2026/10/14 13:39:34；已有 2026-10-16 Host/Renderer 精确握手，已确认该包加载，旧“尚未加载”状态已更正。三批已推送origin/main；GitHub Core regression在acd0674上24项检查/308项测试通过，远端结果见交付记录；静态metadata不证明真实能力，前序1425补测保留未提交。[统一设计、实测与交付记录](261014/core-regression-capability/spec.md#提交范围与远端-ci-验证)。

- 2026-10-14 Side 状态修复与固定结束窗口已收口：成员自身终态/Goal/原子清退、精确 guardian_review 排除及535 ms来源仲裁已交付。当前包 host-310f2ab85e7cbb9723c2 / renderer-7b0d8a6011b186a733f3 于11:23精确加载，11:30:30 running直接completed，未读包57获applied ACK；20次样本在90.929秒内保持completed/idle/unread、主+两成员不变，无stopped过渡或完成后反弹。结论限该固定轮次的原生/日志/ACK；匿名相位为时间/发布链关联，未取得结束后截图，不代表长期保证。探针11:32退出、一次自动化11:33停用。自动回归历史为477/480（原3失败）；提交范围剥离前序1425补测，独立快照源码/镜像两侧生命周期55/55与原生未读23/23、脚本26/26及筛选Bridge51/51通过，入口预算通过。[当前结果、修复链与历史交付](261013/1946-side-terminal-reconcile/task-card.md#2026-10-14-1133-新包固定结束窗口验收结果) · [诊断因果](261013/1946-side-terminal-reconcile/diagnosis.md)。

- 2026-10-13 19:05 Side 完成续核：现有日志只确认主任务自身完成未读/已读/新轮运行，缺独立 Side 完成因果和 Side 正未读样本，不宣称通过。新增两个 Bridge→Kernel 组合核对剩余 Side 运行/待输入及完成未读，7 项定向与四 gate 文件 19/19 通过；生命周期独立检测增为 20 点。夹具映射前注入完成的误诊已记录，试改撤回；运行源码/18:45:08 产物未改。测试和记录未提交推送。[续核](261013/1425-codex-side-phase/lifecycle-verify.md#L105)。

- 2026-10-13 未读/Side 生命周期续核：已补原生 identity/host unread 格式与 v3、Desktop-only 精确关系、成员提问与 Side 终态证据归属；旧 generation/floor/匿名缺口一并记录。462/465（3 项既有 Bridge 失败）、async 19/19、source/packaged 各 10+17+17 门禁通过。18:24:53 修复版实际握手与 active=6/applied 对应用户截图；预算等价抽取后 18:29:36 精确握手通过；18:32 再发现 Side 后续 aborted 生成误清待答问题，两个回归先红后绿，较窄回退现场未通过，补齐较晚 completed 后 215/218（同样 3 旧失败）与 async 22/22；18:45:08 精确握手通过；目标 Side 待输入真实维持约 58.3 秒，用户回答后 resolved→running，现场保持/解除已核验。用户限现有日志，未出现的归档/嵌套/完整清退待证；Git 交付以提交和远端回读为准。[核验与问题台账](261013/1425-codex-side-phase/lifecycle-verify.md#L1)。

- 2026-10-13 Codex side chat 与门禁优化：历史子终态覆盖主运行回归已修复；原业务 254 项、新 gate/缓存/异步 26 项通过，标准构建自动验证 source/dist 各 10 核心场景。用户已加载身份与当前身份一致，部分状态计数现场吻合，完整未读/side 生命周期仍未整体验收。[需求与实现](261013/1425-codex-side-phase/spec.md#L1) · [核验](261013/1425-codex-side-phase/verify.md#L1) · [规则失守与问题台账](261013/1425-codex-side-phase/audit.md#L1)。

- 2026-10-12 重复计算修复：源码与构建已完成，真实 CPU/响应待用户重新安装后验收；[任务与产物](261012/duplicate-computation/task-card.md)。

- 2026-10-12 待输入残留续修：真实 SRM 快照确认同轮问题之后已接受普通插入、Turn completed/runtime idle。已补顺序结束边界，19/19 匿名回归与 3/3 Kernel 定向回归通过；10:05:38 新产物已构建，宿主显示待验收；Git 交付以提交记录及远端回读为准。[核验](261010/0937-gpt-input-compat/verify.md#L5)。

- 2026-10-11 待输入续修：已从 15:24:18 宿主日志确认 SSH 任务 waiting-input 保持 2.057 秒即被完成事件误清，回答晚于清除约 114 秒。已修复 completed 未答问题投影与活动帧携带 opened 交互，定向 21/21，扩展 319/322（3 项既有失败）；16:17:11 新产物已构建，现场验收待完成。[任务](261010/0937-gpt-input-compat/task-card.md#L3) · [核验](261010/0937-gpt-input-compat/verify.md#L5)。

- 2026-10-10 ChatGPT Projects 只读索引已实现并分批提交：近期 catalog 绑定必须有真实 Turn，Workspace 优先，项目删除边界保留；5/5，真实宿主与项目卡片验收待完成。[核验](261010/chatgpt-project-index/verify.md#L1)。

- 2026-10-10 GPT 状态兼容续修：用户截图确认 15:09:53 产物已加载但仍漏识别。已复现重复同轮启动通知误清未答问题并修复；撤回 completed 保留等待尝试。扩展 318/321，3 项既有失败不变；现场等待态验收仍打开。[任务](261010/0937-gpt-input-compat/task-card.md#L1) · [核验](261010/0937-gpt-input-compat/verify.md#L1)。


- 2026-09-30 悬浮窗拖动不再贴边，也不再自动变成贴边线。配置页选中贴边线时变成竖条，并贴到离当前位置最近的屏幕拐角。几何、悬浮窗桥接、设置归一与位置保存动作 104/104 通过。2026-10-10 完整构建通过，当前浮窗回归 56/56；未重载或独立验收宿主。[当前要求](requirements/codex-raw-223.md#L1)。

- 2026-09-21 快捷说明压缩：每个 uTools 功能只留独立 `explain` 加最多两个触发词；Codex「快捷方式」去设置共用「去绑定」+ 功能名，立即触发只留按钮名和组合键。设置页命令悬停最多两行。覆盖测试与生产/uTools 校验通过。产物 `host-e8856c1b98f7b3ad3d0d` / `renderer-2eb1ba483dadf86e2d17`，北京时间 `2026/09/21 11:19:47`。`artifact-ready / host-reload-pending`。

- 2026-09-17 Orca Claude Agents `done` 后残留 OSC `✳` 不得钉进行中：现场 Agents 已是 `done`，窗格 OSC 仍以 `✳` 开头，库存抬回 working，已完成未读进不来。Grok `⠋ Waiting for response` 仍可在 Agents `done` 时标进行中。`orcaInventory` 33/33、`orcaUnreadBridge` 14/14，类型检查、生产构建和 uTools 校验通过。产物 `host-2f5fe28e747c664d8f1b` / `renderer-81460a26a4391da4e01a`，北京时间 `2026/09/17 20:49:52`。`artifact-ready / host-reload-pending`。未提交、未推送、未重载宿主。[Spec](260913/orca-companion/spec.md#L32) · [错忆](../knowledge/error-memory/orca-claude-done-asterisk-must-not-stay-working.md#L1)。

- 2026-09-16 Orca Claude 活状态不得因 monitoring 折成已完成已读：现场已加载 17:05 包仍振荡 completed↔running（工具间隙无 toolName 就收成 done，快捷打开变已读）。Agents 仍 `working/waiting/blocked` 时 `monitoring` / `turnCompletedAt` 一律不 lead-complete；已完成未读只在 Agents `done` 时记账。`orcaInventory` 31/31、`orcaUnreadBridge` 13/13，类型检查、生产构建和 uTools 校验通过。产物 `host-71b779413369b732aa21` / `renderer-80c5fe6e0442179b5c1e`，北京时间 `2026/09/16 19:52:12`。已本地提交，未推送；宿主已加载该产物。[错忆](../knowledge/error-memory/orca-claude-monitoring-is-lead-complete.md#L1) · [Orca Spec](260913/orca-companion/spec.md#L32)。

- 2026-09-16 Orca Claude 在途 Bash 不得因 monitoring 离开进行中：侧栏仍显示 `toolName=Bash`、OSC 工作帧时保持进行中；无在途工具的 `monitoring` / `turnCompletedAt` 仍收成已完成。`orcaInventory` 31/31、`orcaUnreadBridge` 13/13，类型检查、生产构建和 uTools 校验通过。产物 `host-3511f71c23bb5ea98b6d` / `renderer-2f73b31728ab61469455`，北京时间 `2026/09/16 17:05:30`。该条已被上一条取代。已本地提交，未推送。[错忆](../knowledge/error-memory/orca-claude-monitoring-is-lead-complete.md#L1) · [Orca Spec](260913/orca-companion/spec.md#L32)。

- 2026-09-16 Orca 任务识别：标签标题优先于窗格 spinner/`◑`；进行中时未读铃不得折成已完成；项目仍按工作树。`orcaInventory` 30/30、`orcaUnreadBridge` 13/13，类型检查、生产构建和 uTools 校验通过。产物 `host-e49c14c39605f2aeb018` / `renderer-f992ca5455cf2a09de2c`，北京时间 `2026/09/16 15:34:27`。已本地提交，未推送。[错忆](../knowledge/error-memory/orca-spinner-osc-title-is-not-card-topic.md#L1)。

- 2026-09-16 Codex++ / Cloud 主子组仍 active：父 Turn 或 Goal complete 不得把根卡送进已完成；原生 connector 仍 `active` 时保持进行中。`providerEvidenceAdapterV7` 13/13、`companionTaskKernel` 126/126，类型检查、生产构建和 uTools 校验通过。产物 `host-a49ba79527d06e988c5c` / `renderer-bcac0307ab5279288cc1`，北京时间 `2026/09/16 14:59:39`。已本地提交，未推送；请重载插件看该条是否回到进行中。[错忆](../knowledge/error-memory/codex-native-group-active-survives-parent-turn.md#L1)。

- 2026-09-16 Orca Claude 主轮次结束仍 `working`：`workingMode=monitoring` / `turnCompletedAt` / 窗格 `unread=true` 收成已完成，OSC `✳` 不再钉进行中；未读中转认 working→monitoring，工作区汇总不得落到旁边已完成的 Cursor。`orcaInventory` 28/28、`orcaUnreadBridge` 13/13。用户确认插件已离开进行中。未推送。[Orca Spec](260913/orca-companion/spec.md#L1) · [错忆](../knowledge/error-memory/orca-claude-monitoring-is-lead-complete.md#L1)。

- 2026-09-16 C 微型读数与水球裁剪：采用用户选中的一体窄底板、双周额度读数与彩色状态点数量；水球窗口裁掉顶部 5 DIP，104×99，原生锚点顶部偏移同步归零，球体保持比例。126/126 定向回归、类型检查、生产构建和 uTools 校验通过。EyPc V7 · `host-9f3764599b2deb15f7e7` · `renderer-32c7e3a4730aa7b46f79` · 北京时间 `2026/09/16 10:02:40`，`artifact-ready / real-host-pending`；尚无像素对照验收，已本地提交，未推送。[本次实现与边界](260915/float-edge-rail/spec.md#L94)。

- 2026-09-16 双色贴边线视觉收紧：每条 4 DIP、总厚 8 DIP，角标改为朝线内侧对齐，恒定 1 DIP 间隔；原生槽位仍为 40 DIP。124/124 定向回归、类型检查、生产构建和 uTools 校验通过。EyPc V7 · `host-5410250eeacee2b9fe55` · `renderer-6cad8ddfbd2863e8b0e0` · 北京时间 `2026/09/16 09:57:22`，`artifact-ready / host-retest-pending`。未实机视觉验收，已本地提交，未推送；拖出恢复水球的交互缺口仍未处理。[实现与验证](260915/float-edge-rail/spec.md#L85)。

- 2026-09-15 自动双色条停靠与顶部触发：此前只吸附、不切换样式的源码缺口已补齐；有效拖动后 style/position 原子保存，样式与布局同消息输出，旧快照不回退。顶角结合向外位移和 macOS 可达顶部识别，最终采用原生读回；不承诺覆盖菜单栏。125/125 定向回归、类型检查与生产构建通过。EyPc V7 · `host-ea0fbde477e437692187` · `renderer-ee95a82fc6d1f135a9aa` · 北京时间 `2026/09/15 22:19:54`，`artifact-ready / host-retest-pending`。前一产物现场已有 3 次保存成功，仍有 2 次原生参数错误；新自动停靠未实机验收。已本地提交，未推送。[本轮实现与边界](260915/float-edge-rail/spec.md#L72)。

- 2026-09-15 拖动日志核验与整数坐标修正：当前加载 21:28 产物的现场记录显示 4 次拖动进入宿主、136 次原生位移阶段失败。发现新平移路径漏掉旧 clamp 的整数处理；严格原生 Rectangle 替身下三种形态小数位移 3/3 先失败，取整后通过；相关 45/45、类型检查和生产构建通过。细分 write/read/readback 错误且同手势去重。EyPc V7 · `host-56c177f012ea5ab27ab1` · `renderer-73c464d8593f40d12280` · 北京时间 `2026/09/15 21:45:41`，`artifact-ready / host-retest-pending`。现场唯一原因与修复后移动待新产物回验。[日志与修正](260915/float-edge-rail/spec.md#L61)。

- 2026-09-15 底部全宽拖动区：确认用户已加载上一修正产物仍反馈不可拖；水球、卡片和贴边线新增覆盖整个下半区的矩形命中层及 grab/grabbing 光标，数字按钮保持上层；新增匿名拖动链路诊断。106/106 定向回归、类型检查、生产/uTools 构建通过。EyPc V7 · `host-1849b57a9d594698dd00` · `renderer-1a9344e9204272dcbd92` · 北京时间 `2026/09/15 21:28:20`，`artifact-ready / host-retest-pending`；原有入口预算超限 82 行未改。[本次修正](260915/float-edge-rail/spec.md#L50)。

- 2026-09-15 双色线拖动不可用反馈修正：按下仅隐藏预览，原生视口到松手才调整；捕获异常不再跳过 dragStart，捕获转移不再直接取消，window 事件接续移动/松手。桥接与实际 FloatApp 102/102，类型检查和生产构建通过；真实 uTools 拖动恢复未验收。产物 EyPc V7 · `host-d84faab0802b1c220a0b` · `renderer-c35acd30d036d82a4754` · 北京时间 `2026/09/15 21:20:12`，`artifact-ready / host-retest-pending`。原有入口预算超限 82 行仍未改。[修正记录](260915/float-edge-rail/spec.md#L43)。

- 2026-09-15 双色贴边线：新增 2+2 DIP、长 120 DIP 的四边形态，保持原任务预览与角标动作；独立 paint 锚点、200ms 悬停/220ms 收起、5px 拖动、图钉恢复、取消与失败不落盘、缺屏借用/接回恢复。161 项定向回归、类型检查、生产构建、镜像与需求校验通过；原有入口行数超预算 82 行仍存在，本轮未改入口。产物 EyPc V7 · `host-3bc47ebd19fc25b9ca1c` · `renderer-e817a8f1044c77883962` · 北京时间 `2026/09/15 21:12:37`；`artifact-ready / host-not-tested`，顶部覆盖与真实拖动待 uTools 重载验收，已本地提交，未推送。[任务与验证](260915/float-edge-rail/spec.md#L1)。

- 2026-09-15 RAW-222 上一／下一四级互斥：进行中 → 待输入 → 已完成未读＋待继续 → 已完成已读置顶，只取最高非空层；隐藏/暂停即时排除，取消未派发的失格目标。7 套件 330/330、类型检查、生产构建与文档检查通过。产物 `host-27cfc29ab25a704d1ec6 / renderer-bc38fb20131e59778cc4`，北京时间 `2026/09/15 17:18:40`；`artifact-ready / host-not-tested`。已本地提交，未推送；既有启动卡顿验收与入口预算问题未结案。[需求与验证](260915/companion-cycle-priority/spec.md#L1)。

- 2026-09-15 本地分批交付：Claude 关窗 `b2d74ee`、独立追踪 `ee70097`、Float 启动 `24571a2`、Orca 状态 `a6a4811`、状态候选循环 `359dfbf`、快捷即时已读 `7deac2b` 已提交。当前组合定向回归 406/406；源码与 15:35:50 产物身份一致；需求、来源与错误索引检查通过。未推送、未重载或实机验收；入口预算超限与卡顿验收仍未解决。此条及下列日期项保留当时验证快照；后续增量状态见更新日期项，提交状态以 Git 为准。

- 2026-09-15 RAW-221 快捷打开立即已读：四 Provider 共用 Kernel 本轮内存投影，成功派发后立即清实际选中项未读，不增加存储/扫描/等待；旧快照、新轮次、迟到确认、成员变化与重建均隔离，原生交接不伪造。4 套件 211/211，生产构建与镜像通过。产物 `host-0f2f731bf53e95875d86 / renderer-e8d47a2a95408bba843c`，北京时间 `2026/09/15 15:35:50`。入口预算仍超 82 行；插件保持屏蔽，卡顿未实机验收。[需求](260915/shortcut-immediate-read/raw-requirement.md#L11) · [冲突设计](260915/shortcut-immediate-read/spec.md#L1) · [实现/验证](260915/shortcut-immediate-read/task-card.md#L1)。

- 2026-09-15 上一／下一被已完成分组接管：现场导航使用 22 项已完成环，连续跳往 Orca。恢复 Kernel 状态候选权威，环外打开保留高亮、不会接管循环。导航红绿回归与 Kernel 混合来源双向回归 140/140，类型检查、生产构建及产物校验通过。产物 EyPc V7 `host-0f2f731bf53e95875d86 / renderer-e8d47a2a95408bba843c`，北京时间 `2026/09/15 15:35:21`；`artifact-ready / host-not-retested`。未重载宿主、未提交／推送。[任务与验证](260915/companion-cycle-authority/task-card.md#L1)。

- 2026-09-15 Orca 状态同步 F1/F2：既有 RAW-219/220 与 Orca R4 文档收敛；原生未读优先、跳转不提前清原生未读、原生 false 压过旧文件 true、标签钉同目标读回完成。EyPc 48 项 / Orca 77 项定向测试，受影响类型检查与双方本地构建通过。EyPc 产物 `host-c0c1c1a37eb7640fe99e / renderer-3cfd6e065ca3409f634a`，北京时间 `2026/09/15 15:04:11`；`artifact-ready / installed-host-pending`。正式 Orca 1.4.202 未替换，插件保持屏蔽，未现场验收、未提交/推送。[任务与验证](260913/orca-companion/spec.md#L1)。


- 2026-09-15 昨日 10 提交完整复核与临时独立文件追踪：确认 Orca 无条件启动 watcher 的历史调用差异；关联回归 643/645，2 项历史失败在隔离 HEAD 重现；新追踪/Orca/窗口/日志 101/101，Float 精确 SDK 追踪 34/34。构建、92 对镜像及新增模块逐字节比对通过，入口行数门禁仍超 82 行。产物 `host-b657e94d7d43b7ccbc56 / renderer-c712a58d9da0cd70f9fa`，北京时间 `2026/09/15 14:37:00`；`diagnostic-artifact-ready / host-not-retested`。插件保持屏蔽，尚未确认现场唯一根因。[审计](260914/plugin-startup-freeze/yesterday-audit.md#L1) · [日志与归因](260914/plugin-startup-freeze/trace-guide.md#L1)。

- 2026-09-15 Orca 未读存储阻塞链：同步 SDK 存储改为异步文档读写、每轮合并、未变化跳过、串行单写者；49 项 Orca 回归、构建、92 对镜像通过。产物 `host-2b5607cca0aed647e385 / renderer-92ebffb17fd1fd6e3764`，北京时间 `2026/09/15 14:23:45`。入口预算仍失败（原有超限 42 行，本次注入 +1 行）；插件保持屏蔽，`artifact-ready / host-not-retested`，真实卡顿未宣告修复。[实现与边界](260914/plugin-startup-freeze/task-card.md#L57)。

- 2026-09-15 插件启动卡顿真实复验失败：确认已加载 09-14 21:41:54 修复产物，仍捕获原生等待，启动日志 1.296 秒后停止。主要卡顿未解决，状态更新为 `host-reproduced-failure`。[现场复验证据](260914/plugin-startup-freeze/task-card.md#L37)。

- 2026-09-14 插件启动卡死排查：修复 Float 首快照未到即判版本不匹配的误重建，以及旧窗口异步回调操作新窗口的竞态。90 项相关回归、类型检查和生产构建通过；真实卡死消除未验收。产物 EyPc V7 `host-bbd433e1d90d4b1cc58b / renderer-5c78ebd1efc8929bada4`，北京时间 `2026/09/14 21:41:54`；`artifact-ready / host-reload-pending`。[诊断、实现与验证](260914/plugin-startup-freeze/task-card.md#L1)。

Tool: codex
Date: 2026-09-02

## Purpose

- 2026-09-10 Claude 完成事件跨来源轮次关联：App 与唯一 Hook 均停止时保留已证实的 Hook Turn 起点，防止 App 较早起点被 Kernel 当作旧 Turn 拒绝。无子任务/两个子任务回放先红后绿，304 项相关测试与生产构建通过。产物 `host-f61f16dec0c48c947364 / renderer-6f025f7528c18e6b14af`，北京时间 `2026/09/10 21:43:29`；`automated-verified / artifact-ready`，真实新包未验收。[任务/验证](260910/claude-terminal-turn-identity/task-card.md#L1)。
- 2026-09-10 Claude App 精确终态后未证实 Hook 提问：`selectProjectedStateSource` 在 App `exact-terminal` 之后，仅 `prompt-submit` / `session-start` / `notification` 且空窗超过 60s 的 Hook 新 Turn 回 App，不再锁在进行中；随后的 tool/permission/subagent 仍立即 Hook。聚焦 Claude 三套件 `128/128`；生产构建与真值已同步。产物 `host-949c7234c0c5e1323833 / renderer-d44854f40fbe509259c1`，北京时间 `2026/09/10 20:34:59`。状态 `implementation-landed / focused-automated-verified / artifact-ready / host-reload-pending`。同轮 F-2 只读 Cursor：目标标题指纹已不在冷库存，未采到活 Kernel 包，未改 Cursor 队列裁尾、未重载插件。[任务/实现](260910/claude-uncorroborated-hook-turn/task-card.md#L1) · [验证](260910/claude-uncorroborated-hook-turn/task-card.md#L30)。

- 2026-09-10 Claude 完成状态收敛修复：积压事件不再按 2,000 条裁尾、未读队列不得轮转、完成次数增量证据跨热读保留、精确空拓扑推进状态代际。296 项聚焦回归与增强的隐藏 Host→Float 积压回归通过；生产构建与真实来源预检通过。用户已安装并确认验证通过，`user-verified / closed`。对应产物：`host-7ea2d457c39eb57bde4f / renderer-ae98a0145628aa56faf9`，北京时间 `2026/09/10 09:42:32`；修复代码 `22936bb` 已提交。[任务/实现](260910/claude-terminal-reconciliation/task-card.md#L1) · [验证与用户验收](260910/claude-terminal-reconciliation/task-card.md#L38)。

- 2026-09-09 Codex 可空开始时间修复：聚焦 218 项、生产构建、83 对镜像和真实 Provider 预检通过；新产物 `host-ebeee3b6262b75611535 / renderer-f4e2c63ebc6edd4fbff7`，北京时间 `2026/09/09 12:40:39`。12:43:26 宿主身份匹配；Codex 库存读取恢复为 23 条，用户反馈恢复。[任务与验证](260909/codex-null-turn-start/task-card.md#L1) · [错误预防](../knowledge/error-memory/codex-null-turn-start-aborts-inventory.md#L1)。

This hub routes current implementation, verification gates and durable authorities. The unique global current product truth is [PRODUCT_REQUIREMENTS.md](PRODUCT_REQUIREMENTS.md#L1); architecture and implementation facts belong in [ARCHITECTURE.md](../knowledge/ARCHITECTURE.md#L1) and [technical-details.md](../knowledge/technical-details.md#L1).

## Process Governance Baseline

- Template propagation baseline: project adapters route to the CodeNote process owners and keep only EyPc-specific facts; `v3-route-accepted`.
- Hook Primary Response: `w24-primary-objective-continuity-accepted`; non-blocking evolution advisories cannot replace the task result.
- Documentation Impact: `w28-documentation-impact-accepted`; affected current authorities, verification, memory and user help are synchronized before Root acceptance.
- Standard requirement: `w30-standard-requirement-owner-accepted`; `raw-requirement.md + spec.md` uses the Spec owner, while Controlled work retains its five-file ledger.

## Current Snapshot

- 2026-09-21 快捷说明压缩：uTools 功能 `explain` 独立、触发词最多两个；Codex「快捷方式」去设置不再复读绑定长句。产物 `host-e8856c1b98f7b3ad3d0d` / `renderer-2eb1ba483dadf86e2d17`，builtAt `2026-09-21T03:19:47.212Z`（北京时间 `2026/09/21 11:19:47`）。`artifact-ready / host-reload-pending`。
- 2026-09-14 Claude 关对话窗立刻收进行中：解析 `LocalSessions.stopShellPty`，不再等退出或 15 分钟空闲。不把 PTY 回收行当成关窗。聚焦 `claudeAppStateBridge` + `claudeBridge` 110/110。产物 `host-b034f59bce4dea101132 / renderer-1f63be5b616dfc5bc9f5`，builtAt `2026-09-14T13:13:19.318Z`（北京时间 `2026/09/14 21:13:19`）。`artifact-ready / host-reload-pending`。
- 2026-09-14 打开即选定（历史回归，按显示组循环已由 [09-15 修复](260915/companion-cycle-authority/task-card.md#L1) 撤销；高亮行为保留）：快捷键/卡片/角标打开后记住当前任务，「上一个/下一个」从所在动态组继续，浮窗高亮跟到这一条。聚焦 `companionNavigationBridge` 21/21 + Kernel 107/107。产物 `host-fdd4db7152835a3481be / renderer-ffe5b25be773f9456de9`，builtAt `2026-09-14T11:51:55.939Z`（北京时间 `2026/09/14 19:51:55`）。`artifact-ready / host-reload-pending`。
- 2026-09-14 Orca 标签栏已完成未读：正式 CLI 不导出 `unreadAgentCompletionPanes`。需求 RAW-220 登记到 EyPc。临时中转：曾观测到进行中的会话变成 `done` 后进已完成未读，插件跳转/点击后才已读。用户已核验插件内可用。聚焦 `orcaUnreadBridge` 6/6。Current authority: [spec](260913/orca-companion/spec.md#L1)。
- 2026-09-14 Orca 窗口关掉的对话不再留在 EyPc：`terminal list` 没有该窗格时丢掉 `worktree ps` 残留 agent；列表失败不当成全部关闭。聚焦 `orcaInventory`。Current authority: [spec](260913/orca-companion/spec.md#L1)；错忆 [closed pane](../knowledge/error-memory/orca-closed-pane-must-leave-inventory.md#L1)。
- 2026-09-14 历史方案（superseded，后续已撤销最右侧归因；以 [当前 Spec](260913/orca-companion/spec.md#L1) 为准）：Orca「已完成未读」Workspace 偏移：同一窗口多标签时，工作区未读要标在标签条最右侧已完成项。先前用 `lastActivityAt`/`paneKey` 会标到左侧邻居，点卡片就打开邻居并清未读。CLI `terminal switch` 在 handle 正确时不偏格。聚焦 `orcaInventory` 17/17。Current authority: [spec](260913/orca-companion/spec.md#L1)；错忆 [worktree unread](../knowledge/error-memory/orca-worktree-unread-must-not-fan-out.md#L1)。
- 2026-09-14 Orca 未读标错卡：工作区 unread 被标到标签条最右「清工」，真正未读的是左侧 KM-8765。多条已完成不再猜最右。标签钉从 `orca-data.json` 直读 tab 布尔。聚焦 `orcaInventory` 23/23 + `orcaNativeState` 2/2。产物 `host-6485133dff328f4f2554 / renderer-b4a2b81940d8be07a1b5`，builtAt `2026-09-14T10:12:58.557Z`（北京时间 `2026/09/14 18:12:58`）。`artifact-ready / host-reload-pending`。Current authority: [spec](260913/orca-companion/spec.md#L1)；错忆 [worktree unread](../knowledge/error-memory/orca-worktree-unread-must-not-fan-out.md#L1)。
- 2026-09-14 Orca 标签置顶初始核验（现由 [09-15 续接](260913/orca-companion/spec.md#L1) 更新）：当时正式 CLI 无原生字段与命令；入站现已有原生文件 tab 布尔回退，不能继续概括为“重启后只能本地钉”。原生写回仍需要新宿主能力。Current authority: [spec](260913/orca-companion/spec.md#L1)；错忆 [workspace pin](../knowledge/error-memory/orca-workspace-pin-is-not-conversation-pin.md#L1)。
- 当前最新 Claude 产物：`host-f61f16dec0c48c947364 / renderer-6f025f7528c18e6b14af`，北京时间 `2026/09/10 21:43:29`。跨来源 Turn 关联修复已通过 304 项相关测试；新包真实浮窗未验收。[当前任务与验证](260910/claude-terminal-turn-identity/task-card.md#L1)。
- 2026-09-10 Claude App 精确终态后未证实 Hook 提问 is `implementation-landed / focused-automated-verified / artifact-ready / host-reload-pending`。App `exact-terminal` 之后，仅提问类 Hook 新 Turn 超过 60s 空窗回 App；宽限期或 live progress 仍 Hook。聚焦 `claudeBridge` + `claudeAppStateBridge` + `claudeBridgeSafety` `128/128`。产物 `host-949c7234c0c5e1323833 / renderer-d44854f40fbe509259c1`，builtAt `2026-09-10T12:34:59.660Z`（北京时间 `2026/09/10 20:34:59`）。Current authority: [task-card](260910/claude-uncorroborated-hook-turn/task-card.md#L1)；错忆 [uncorroborated prompt-submit](../knowledge/error-memory/claude-exact-terminal-uncorroborated-prompt-submit.md#L1)。
- 2026-09-08 自动区分 Codex Host 与原生 Codex（RAW-218）is `implementation-landed / focused-automated-verified / artifact-ready / host-reload-pending`。Host 额外进程行标 `XH` /「归属 Codex Host」，仍属 Codex 来源、不新增 Provider。原生（含 Codex++）官方 `active` 且 `turns/list` 为空时合成 `inProgress`，idle 空页仍丢弃。不修 Host 会合点。聚焦 `companionPresentation` + `codexAppServerBridge` `255/255`。产物 `host-1506c34de538d54e1a2b / renderer-5f69c5d47a0476037656`，builtAt `2026-09-08T05:54:42.644Z`（北京时间 `2026/09/08 13:54:42`）。Current authority: [spec](260908/codex-native-host-origin/spec.md#L1)；错忆 [empty turns](../knowledge/error-memory/codex-native-active-empty-turns-not-nonconversation.md#L1)。
- 2026-09-07 悬浮卡片任务行第二行压缩（RAW-217）is `implementation-landed / focused-automated-verified / artifact-ready / host-verified-task-project-name`。可见来源改为 `CC` / `CX` / `CS`（无 `∈`）。Claude cwd 叶子与 Cursor `workspace.json` 文件夹名写入 Kernel 项目名；默认 chats / 哈希省略。`sub+N` 与 `RECENT`/`Nm`/`Nh`/`Nd`。聚焦 6 文件 `185/185` + Kernel 来源切片。产物 `host-55f3e13d1fb314503c36 / renderer-6d78b9c30ceb736f1b32`，builtAt `2026-09-07T04:20:38.618Z`（北京时间 `2026/09/07 12:20:38`）。2026-09-07 用户重载后确认任务项目名可见。Current authority: [spec](260907/float-task-meta-compact/spec.md#L1)；错忆 [foreign project fields](../knowledge/error-memory/companion-foreign-project-fields-not-published.md#L1)。
- 2026-09-07 状态分组压过置顶泊位（RAW-215）与 Claude 精确拓扑撤回缺席子代理（RAW-216）is `implementation-landed / focused-automated-verified / artifact-ready / host-reload-pending`。F-1-a：精确 `topologyComplete` 全家快照撤回缺席 live 子节点，根卡不再被残留 `liveCount` 钉在进行中。F-2-a：进行中/待输入/待继续/已完成未读显示在状态分组，图钉只留行标记；已完成已读与 `unknown` 仍停置顶分组。聚焦 `companionTaskKernel` + `codexAppServerBridge` `272/272`。产物 `host-fff64301c0ae39637d4e / renderer-1317ec24373888637985`，builtAt `2026-09-07T01:34:46.996Z`（北京时间 `2026/09/07 09:34:46`）。Current authority: [spec](260907/status-over-pin-and-stale-claude-child/spec.md#L1)；错忆 [exact topology](../knowledge/error-memory/claude-exact-topology-must-retract-absent-children.md#L1) / [pin parking](../knowledge/error-memory/pin-group-is-parking-lot-not-live-status.md#L1)。
- 2026-09-06 Cursor 钩子终态压过会话残留 `unfinishedRunAt`（RAW-214）is `implementation-landed / focused-automated-verified / artifact-ready / host-reload-pending`。适配器与域函数对齐：钩子 `completed`/`stopped` 后忽略会话残留冷标记，活分叉与 aborted 开 Turn 仍进行中。聚焦 `providerEvidenceAdapterV7` + `cursorAgent` 19/19。产物 `host-e230dd883afe73123af7 / renderer-f4b739116802c1f110f5`，builtAt `2026-09-06T05:48:05.681Z`（北京时间 `2026/09/06 13:48:05`）。Current authority: [spec](260906/cursor-hook-terminal-unfinished/spec.md#L1)；错忆 [hook terminal](../knowledge/error-memory/cursor-hook-terminal-beats-stale-unfinished-run.md#L1)。
- 2026-09-05 窗口跳转 Tab 重启后自动加载（RAW-213）is `implementation-landed / focused-automated-verified / artifact-ready / host-reload-pending`。用户纠正「插窗口」= 窗口跳转 Tab：进页、插件重启/重新接入时若本进程还没有会话清单则自动 `windows.list()` 并跑 RAW-208 唯一换绑；同会话再进不重复全扫。聚焦 `action` + `featureModule` + `windowsDiagnostics` `219/219`。产物 `host-2c8c2fd1b6b80a32e59b / renderer-fb0a45dc036eb2d3c5fb`，builtAt `2026-09-05T12:13:31.103Z`（北京时间 `2026/09/05 20:13:31`）。Current authority: [spec](260905/window-tab-auto-refresh/spec.md#L1)。
- 2026-09-05 插窗口失效与重启后自动刷新（RAW-212）is `implementation-landed / focused-automated-verified / artifact-ready / host-reload-pending`。uTools 重载会丢掉 `codexFloatWindow` 引用，旧 `EyPc Codex` 窗仍留在桌面；本轮 Preload 重跑时按标题关掉残留窗再 `sync` 新建。产物 `host-2c8c2fd1b6b80a32e59b / renderer-48f77c913ee48c4fea20`，builtAt `2026-09-05T12:05:42.059Z`（北京时间 `2026/09/05 20:05:42`）。Current authority: [spec](260905/float-lifecycle-auto-refresh/spec.md#L1)；错忆 [persistent float](../knowledge/error-memory/persistent-float-window-outlives-plugin-reload.md#L1)。
- 2026-09-05 取消 Claude App 版本白名单准入（RAW-211）is `implementation-landed / focused-automated-verified / artifact-ready / host-reload-pending`。用户要求不要把版本当白名单限制，并把仍在限制车道的版本名单取消。app-log 热未读不再因未列入的 App 版本整段熄火；行式匹配才决定事件。聚焦 4 文件 `203/203`，mirrors 83 对，production/uTools build 通过。本轮产物 `host-354813902e712f1e440e / renderer-5503058d8ff8cfc102f1`，builtAt `2026-09-05T11:18:51.590Z`（北京时间 `2026/09/05 19:18:51`）。真机 focused 快清待插件重载。Current authority: [spec](260905/claude-no-version-whitelist/spec.md#L1)；错忆 [version gate](../knowledge/error-memory/claude-unread-decay-blocked-by-version-gate-and-minute-flush.md#L1)。
- 2026-09-05 bindPage 事件 dispatch-only is `implementation-landed / focused-automated-verified`。第 1–4 刀已接线：六包页面只 `emit('dispatch')`，`pageBind.on` 只留 `dispatch`；`FeaturePageHostV7` 不再 `& Record<string, unknown>`。未入 catalog 的打字/焦点/草稿仍转发现有 Runtime 方法。AppState 仍整份。四刀已拆成本地 commit：ports 已在 origin/main，mqtt / 收藏 / 窗口设置与 ABI 在本地未推送。前驱 [动作迁出](260904/feature-action-extract/task-card.md#L62) 已收口。Current authority: [task-card](260905/feature-bindpage-dispatch/task-card.md#L1)。
- 2026-09-05 额外进程归档双向实时（RAW-209）is `implementation-landed / focused-automated-verified / artifact-ready / host-verified-codex-archive-bidirectional / host-loaded`。F-1-a：用户确认插件与 Codex APP 对该归档通路双方都可执行通。别名钉 `codexhostExternal`；官方 `protocol-error` 改道 Host；Host verify-1 后 companion `thread-archived`；Host 车道不等 ACK；Host 托管 Desktop 时原生 ACK 超时 `not-required`。Claude D′ 仍不扇出 Host。本轮产物 `host-13eeb115891c9342c49a / renderer-723677a2b5a038e83771`，builtAt `2026-09-05T10:02:52.351Z`（北京时间 `2026/09/05 18:02:52`）。用户重载后匿名 `runtime-identity-handshake` 于 `2026-09-05T10:13:49.317Z`（北京时间 `2026/09/05 18:13:49`）报告 `host-loaded`，实际/期望 Host 与 Renderer 与该包一致，同会话 `plugin-enter` `eypc-main` 紧随其后。Current authority: [spec](260905/companion-status-archive-sync/spec.md#L1)；错忆 [official surfaces](../knowledge/error-memory/codexhost-external-threads-invisible-to-official-surfaces.md#L1)。
- 2026-09-05 Cloud Code 唯一 live Hook（RAW-210）is `implementation-landed / focused-automated-verified / artifact-ready / host-loaded / host-verified-claude-code-phase`。唯一关联 live Hook 对齐 App live-append，未递增的 `completedTurns` / `lastActivityAt` 不得退休当前 Turn。重载后用户观测 Claude Code 任务状态已与侧栏同步。聚焦 `claudeBridge`。产物同上。Current authority: [spec](260905/companion-status-archive-sync/spec.md#L1)；错忆 [metadata activity](../knowledge/error-memory/claude-metadata-activity-is-not-completion-evidence.md#L1)。
- 2026-09-05 Cursor 置顶 WAL 入站与磁盘完成后陈旧 `hook.turnOpen` is `implementation-landed / focused-automated-verified / artifact-ready / host-verified-cursor-wal-inbound`。F-1-a：workspace `pinnedComposers` 缓存与 watcher 签名含 `-wal`；2026-09-05 用户确认 Cursor APP 置顶/取消置顶在插件内正常展示。F-1-c：`diskStatus=completed` 且无冷路径活标记时，陈旧 `turnOpen` 不再锁在进行中；`aborted`/空磁盘仍允许开 Turn（聚焦自动化已核验，真机相位未另报）。聚焦 `cursorInventory` + `providerEvidenceAdapterV7` + `cursorAgent` `28/28`；production/uTools build 通过，产物 `host-06da4f23842a2aa7c090 / renderer-bdf0ae75fee514109ea2`，builtAt `2026-09-05T04:30:48.225Z`（北京时间 `2026/09/05 12:30:48`）。Current authority: [pin spec](260903/companion-pin-provider-sync/spec.md#L129)；错忆 [WAL cache](../knowledge/error-memory/cursor-workspace-pin-cache-ignores-wal.md#L1) / [stale turnOpen](../knowledge/error-memory/cursor-disk-completed-stale-hook-turnopen.md#L1)。
- 2026-09-04 六工具动作迁出 is `implementation-landed / focused-automated-verified / artifact-ready / host-loaded-slice-3`。`FeatureActionHostV7`、`onTabEnter`、`focusSearch`、ports/windows 壳 DOM 对焦与 CommandHints 文案已按包贡献；AppState 仍整份。全局 search 框 DOM 映射仍在 App.vue。第 3 刀产物 `host-13eeb115891c9342c49a` / `renderer-d6c95840edb106984087`，builtAt `2026-09-05T09:36:55.537Z`（北京时间 `2026/09/05 17:36:55`）；用户重载后匿名 `runtime-identity-handshake` 于 `2026-09-05T09:48:53.829Z`（北京时间 `2026/09/05 17:48:53`）报告 `host-loaded`，实际/期望 Host 与 Renderer 与该包一致，同会话 `plugin-enter` `eypc-main` 紧随其后。第 4 刀源码不在该包内。Current authority: [task-card](260904/feature-action-extract/task-card.md#L1)。
- 2026-09-04 Claude / Cursor 行上时钟（RAW-208）is `implementation-landed / focused-automated-verified / artifact-ready / host-pending`。置顶已读完成行不再因 Turn 关闭显示「时间缺失」：回退完成或最近活动时间，Kernel 入站 0 保留旧时钟。Cursor Cloud Agent 仍排除。聚焦四套件 `132/132`，production/uTools build 通过；当前产物 `host-39a0bdcc59f580df9ac8 / renderer-4873f208472862aad711`，builtAt `2026-09-04T08:35:13.934Z`（北京时间 `2026/09/04 16:35:13`）。真机待用户重载。Current authority: [spec](260904/companion-display-clock/spec.md#L1)。
- 2026-09-04 六工具贡献型壳层 is `implementation-landed / focused-automated-verified / artifact-ready / host-loaded`。每个 Tab 贡献 definition / commands / routes / bindPage / shouldSubscribe，Shell 只组装；动作仍在 AppRuntime。聚焦 5 文件 50 例、`vue-tsc`、production/uTools build 通过。当前产物 `host-0af8cb17e6e8c67150cd / renderer-20d054406898fc61c7d7`，builtAt `2026-09-04T06:15:26.863Z`（北京时间 `2026/09/04 14:15:26`）。用户重载后匿名 `runtime-identity-handshake` 于 `2026-09-04T06:18:58.434Z`（北京时间 `2026/09/04 14:18:58`）报告 `host-loaded`，实际/期望 Host 与 Renderer 与当轮产物一致；同会话 `plugin-enter` `eypc-main` 紧随其后。Current authority: [task-card](260904/feature-contrib-shell/task-card.md#L1)。
- RAW-207 同一 Turn 仍进行中的精确提问公开为待输入（2026-09-03，cursor 会话）is `implementation-landed / focused-automated-verified / artifact-ready / host-verified-codex-questions`。根因：Kernel `applyInteractionProjection` 在 `activityPhase=running` 时丢掉打开的 interaction；成员聚合还把 `running` 排在 waiting 之上。对照：Claude AskUserQuestion 已在 reducer 写 `waiting-input`；CodexHost `attention=input` 已打 waiting 旗标；Cursor AskQuestion 适配器有 `user-input` 却未传入合成 bundle。聚焦 `companionTaskKernel` `99/99`、mirrors、typecheck、production/uTools build、requirements、error-memory、入口预算 `14360 / 278 / 157` 通过；产物 `host-54f70c4e38b814975ea9 / renderer-b8d619d611e9d6704b97`。真机（用户重载 uTools）：Codex Questions 卡进待输入。Current authority: [spec](260903/same-turn-waiting-input/spec.md#L1)。
- RAW-205 置顶与各 Agent 应用双向同步（2026-09-03，cursor 会话）is `implementation-landed / focused-automated-verified / artifact-ready / host-verified-inbound / desktop-repaint-on-focus / host-verified-native-and-host-pin / claude-cursor-pin-inbound-only / host-verified-codex-bidirectional-pin / host-verified-cursor-wal-inbound`。感知四路（Codex `thread/list` `section`、CodexHost `thread list` `pinned`、Claude `local_*.json` `isStarred`、Cursor workspace `cursor/pinnedComposers`）均进入 Kernel `providerPin`。写出站只保留 Codex 原生 `thread/section/move` + `thread/read`、CodexHost `thread pin|unpin`。2026-09-04 用户收口：Cloud Code / Cursor 的 sqlite 写通但侧栏不刷新，插件改回自己维护置顶，这两路应用内置顶仍入站。会话归档仍走既有 Claude `isArchived` / Cursor `composerHeaders`；相位与未读不回写。2026-09-04 接口化收口（RAW-205#5）：manifest `pin` 策略单点、Registry 拒绝入站-only Provider 的 `setPin`、`providerPinFields` / `normalizeActionResult` / pin-bridge 双 lane 去冗余、Claude/Cursor 写出站死代码删除、应用内已置顶行可叠加本地置顶；Codex 全局状态镜像与 CodexHost mapping-store watcher 让入站实时。2026-09-05 用户确认：Codex Desktop 置顶双向已满足（App 置顶/取消实时进插件，插件置顶/取消同步到 App）；JSON 镜像与 sqlite Pinned 计数分叉只作诊断，不另做 sqlite 分区 watcher。同日用户确认 Cursor APP 置顶/取消置顶在插件内正常展示（WAL 入站）。当前产物 `host-06da4f23842a2aa7c090` / `renderer-bdf0ae75fee514109ea2`，builtAt `2026-09-05T04:30:48.225Z`（北京时间 `2026/09/05 12:30:48`）；Claude 入站此前已确认。Current authority: [spec](260903/companion-pin-provider-sync/spec.md#L1)。
- RAW-206 Cursor Plan 模式会话纳入库存与阻塞待决展示为待输入（2026-09-03，claude 会话，worktree `260903-cursor-plan-mode`）is `implementation-landed / focused-automated-verified / host-pending`。根因：进行中的 Cursor 会话是 Plan 模式（`unifiedMode = plan`），[库存白名单](../../preload/cursor/inventory.cjs#L107) 按 260818 裁决只收 `agent`，钩子事件一直到达却无任务可挂；Plan 运行时 Cursor 不写 `unfinishedRunAt`，进行中只能靠钩子 `turnOpen`。改为 `agent | plan`，`hasBlockingPendingActions` 从 `unknown` 改为精确 `user-input` 交互（待输入、可一键跳转、不发明待确认）。聚焦 vitest 7 文件 142 例、typecheck 通过；主检出另有并行会话未提交的 Cursor 置顶工作，本任务隔离在 worktree，合并时 `inventory.cjs` 需人工合一次。Current authority: [spec](260903/cursor-plan-mode-sessions/spec.md#L1)。
- RAW-203 / RAW-204 额外进程已读记忆与 Claude App 额度组织仲裁（2026-09-03，claude 会话）is `implementation-landed / focused-automated-verified / artifact-ready / host-pending`。根因一：额外进程没有真实 Turn 时间，`statusChangedAt` 只活在进程内 roster，会合点丢失 / 会话重置 / 重载后整行重新落座为「现在」，跳转已读确认被当成旧 Turn 清掉，Host 仍报 unread 的行弹回「已完成未读 · 刚刚」；[discovery](../../preload/codex/codexhost-discovery.cjs#L48) 新增持久线程记忆（`eypc/codex/codexhost-thread-memory/v1`）延续时间戳并记住跳转已读。根因二：Claude App `oauth:tokenCacheV2` 的 `acct:<account>|<profile>:<org>` 键把第 1 段当组织，同账号两个 profile 被判成两个组织 → fail-closed，59 条 `claude-quota-read` 全部 `credential-unavailable`，球心失去 Fable 并列读数；[quota.cjs](../../preload/claude/quota.cjs#L82) 改取第 2 段并以 App 计量组织裁决平局。手动刷新新增可见回执（覆盖同一行 8 秒）与凭据状态「!」标记；真机复核发现 10 秒刷新旋钮把 usage API 打到 429，加 60 秒调用下限；审计 31 处重复判定五轮全部处置（收敛 19 处：单一「已读覆盖 Turn」规则、机器子跑/已读裁决只在观察层、Desktop 读证据共享模块、Kernel 唯一未读合并、Codex 已读归 Provider 声明、额度词汇表单一来源、claude.ts 合并路径共用 helper；4 处判为有意差异），台账在 [spec](260903/codexhost-read-memory-and-claude-quota-org/spec.md#L1)。聚焦 vitest 43 文件 979 例、typecheck、build、mirrors、entry-budget（14288 / 278 / 155）通过；真机待用户验收。
- RAW-202 跳转前确保目标应用已打开与 CodexHost 启动通路（2026-09-03，claude 会话）is `implementation-landed / focused-automated-verified / artifact-ready / host-pending`。根因：CodexHost 只在 `codexhost launch` 启动时以环境变量接管 Desktop，未运行时 `codex://threads/<id>` 冷启动的是不经 Host 的普通 Desktop，之后 `codexhost launch` 被拒。新增 provider 无关的就绪层 [open-readiness.cjs](../../preload/companion/open-readiness.cjs#L1) 在 Host Registry 处包装三个 `open`（探测 → 启动 → ≤25 秒轮询 → ≤8 秒软等待 → 原 opener），Codex 通路 [desktop-launch.cjs](../../preload/codex/desktop-launch.cjs#L1)（CLI / Host 描述符 / 运行中 Desktop 环境自动检测、`codexhost launch`、codexhost 路径手动 > 观察 > 常见目录 > PATH），Claude 以 `pgrep -x Claude` 为在运行权威。「运行」页新增统一开关（默认开）、CodexHost 三态（默认自动检测）与 codexhost 位置表单。聚焦 vitest：新增 24 例 + 桥/Claude/discovery/domain 全绿（`codexAppServerBridge` 165），typecheck、build、entry budget 14295/278/155 通过。本机 headless 真机核验通过（quit → `codexhost launch` ready 7.1 s → 进程/描述符/IPC 就绪 → 深链派发 → 检测 `managed`）；插件点击 14:56 用户实测经 CodexHost 启动（`launched` 6.1 s，CLI 来自会合点观察路径）；余三项可选。Current authority: [spec](260903/companion-open-launch-first/spec.md#L1)。
- 2026-09-02 CodexHost 已归档额外进程残留行修复 is `implementation-landed / focused-automated-verified / artifact-ready / host-pending`。Codex Desktop 归档 Grok 会话后 EyPc 行以「待继续 · 刚刚」复活并停留到下一次完整 membership 发布：`thread-archived` 已发 tombstone，但归档前缓存的 Host roster 被在途扫描以更新的 membership revision 再发布击穿 tombstone，而增量扫描从不为额外进程 id 发删除。现在归档时同步遗忘 roster 项并给 30 秒抑制窗（只有不再列出它的完整 Host 列表才释放，窗后再现视为 unarchive），完整列表少掉的 id 由下一次扫描 drain 成 `archivedKeys` 删除，发布前再过滤 roster 已不含的行。discovery / Host 归档 / App Server 桥 / level 契约 `4` 文件 `188/188`，入口棚轮 +5 行已登记，production/uTools build 通过，artifact `host-816cac3f4031ea1cca94 / renderer-74b28714faa02d22750f`。真机复验待宿主重载；见 [error-memory](../knowledge/error-memory/codexhost-archived-row-resurrected-by-stale-roster.md#L1)。
- RAW-201 额度读数点击即刷新与 Claude 额度车道诊断 is `implementation-landed / focused-automated-verified / artifact-ready / host-pending`。用户报 Claude 额度刷新「形式与频率都把握不到」：读数由 statusline 缓存（桌面 App 会话永不写入，本机停在 08-17）、App 每 15 分钟一份 plan 样本、开关开启时按「额度刷新（秒）」节奏的 usage API 三条车道合并，此前零诊断。现在每次 Claude 额度读取写一条有界 `quota / claude-quota-read`（trigger `cold/timer/reset/force/manual/lifecycle-*`、三车道读数年龄、usageApi `disabled/accepted/skipped/failed` 与 `blockedBy`、Retry/reset 距离、窗口计数、主读数来源，不含百分比或 reset 时刻）；展开卡额度行任一读数块点击（Claude 块含 Enter/Space，button 角色）派发 `codex.quota.refresh`，Claude usage API 以 `force` 绕过 interval/backoff 但保留 429 Retry-After 与 401/403 凭据锁，提示末尾追加「点击立即刷新」。聚焦 `4` 文件 `190/190`、contracts、typecheck、production/uTools build、requirements 与 source-anchors 均通过，artifact `host-37142fb92108f4649367 / renderer-208ce8973347950289ac`；顺手修掉 `runtimeDiagnosticsLevelContract` 对入口两处 `record(entry)` 透传（09-01 引入）报缺 level：[preload/index.js](../../preload/index.js#L1204) 两个发现车道改走带显式 level 的 `recordCompanionDiagnosticEvent`，契约测试转绿、入口棚轮行数不变。真机点击验收与 manual 事件回读待宿主重载。见 [spec](260902/quota-chip-refresh-and-lane-diagnostics/spec.md#L1)。
- RAW-201 side 子对话计入主任务（2026-09-02，claude 会话）：Host `thread list` 把运行中 / 挂起的 side 子对话汇总到主行，Codex 与 CLI 归档级联到子对话；EyPc 无代码变更，等 Host 重启后实机验收。见 [spec](260901/codexhost-external-completion/spec.md#L95)。
- RAW-199 额外进程归档走 Host 通道（2026-09-02，claude 会话；2026-09-05 RAW-209 细化）：EyPc 归档桥对 `codexhostExternal` 行走 Host CLI；2026-09-05 用户确认插件与 Codex APP 双向可执行通。见 [spec](260905/companion-status-archive-sync/spec.md#L1)。
- 2026-09-02 Claude App 版本门扩至 `1.40609.1`（跳转已读延迟核验）is `implementation-landed / focused-automated-verified / artifact-ready / host-reload-pending`。用户报快捷键跳转后「已完成已读」仍延迟；真机诊断两次样本均为 Claude Code 会话而非 CodexHost 额外进程，分别 56.2s / 42.9s 才翻转，都落在 Claude App 每分钟 hh:mm:30 的 LevelDB 刷盘栅格上。根因是 App 08-30 自更新到 `1.40609.1` 后 [app-state.cjs](../../preload/claude/app-state.cjs#L26-L35) 白名单第三次滞后，app-log 热未读车道（focused 即清）fail closed，只剩分钟刷盘兜底；EyPc watcher 本身在每次刷盘后 <1s 发布。新版 `setFocusedSession 214 / Query completed 22 / Sending message 27 / permission 3+3 / Stopping 4` 行式与 v2 语法逐字一致，已加入 canonical+镜像版本门并钉测试；`3` 文件 `95/95`、contracts、typecheck、production/uTools build 与 requirements 均通过，artifact `host-12d0666f1b06419aecb0 / renderer-1bd741805912f6467de8`。CodexHost 额外进程「跳转即已读」（`0768ca4`）已在运行中 asar 内，本窗口无该类样本；运行中的 Host 仍是旧版本门，focused ≤1–2s 快清待插件重载后真机验收。见 [error-memory](../knowledge/error-memory/claude-unread-decay-blocked-by-version-gate-and-minute-flush.md#L1)。
- RAW-167/168/170/171/172 工程不变量 is `user-confirmed / active`（2026-09-01）。五条同源于 [RAW-167 draft](260810/1155-install-runtime-diagnostics/raw-requirement-next.draft.md#L1)，此前因「用户从未确认转述忠实」滞留 `proposed`，`validate:requirements` 每次都为此告警。本轮用户确认转述忠实并转 `active`；草案 §5 的三项待确认项（单一判断点是否为核心理念、Codex 侧拆分范围、零行为 diff 验收口径）同批结清。`authority` 保留 `agent-transcribed`——确认的是忠实度，不是作者身份。登记 `proposed` 由 5 降到 2，剩余两条是本轮新补的 RAW-197/198。
- RAW-197/198 Claude 会话中断相位与 Host 线程权威 is `implementation-landed / focused-automated-verified / pending-user-confirmation`。**事后补登记**：两条行为已随 `8bb0e3e` / `96cf75a` 落地，此前唯一书面依据是入口预算棘轮注释 (q)。RAW-197 用转录尾巴的 `[Request interrupted by user]` 把 Esc 中断的 CLI 轮次折成「待继续」（Esc 不触发任何 Hook）；RAW-198 让绑定 `CODEXHOST_THREAD_ID` 的会话在 Host roster 持有期间退掉原生 claude 行。两条 `authority: agent-transcribed / status: proposed`——非用户当轮请求，**用户确认前不得当作已接纳语义引用**。RAW-198 会改变用户可见行数。聚焦 `claudeInterruptProbe` + `claudeBridge` 通过。Current authority: [spec](260901/claude-host-thread-authority/spec.md#L1)。
- RAW-196 Codex 配置页信息密度收紧 is `implementation-landed / focused-automated-verified / artifact-ready / host-visual-pending`。运行区 ready/checking 改为单行标题 + 小图标 + 事实芯片，健康噪声行与说明性详情默认不常显；warning/error 仍内联详情并展示全部分项。静默刷新与不透明 i 仍属 RAW-180。聚焦 `codexEnvironmentPresentation` + `codexCompanion` + `designSystemV7` `91/91`。当前产物 `host-4f0c0fa37a7a7e0d4822 / renderer-95c8612052694f015d41`，builtAt `2026-09-01T07:14:40.662Z`；真实 uTools 重载仍待用户执行。Current authority: [spec](260901/codex-config-density/spec.md#L1)。
- RAW-190–195 CodexHost 额外进程 is `implementation-landed / focused-automated-verified / artifact-ready / host-pending`。库存能发现已有额外进程，但官方 follow 会种下 `notLoaded` 影子并把 Host running/completed 打成 unknown；本轮不再 follow 这些 id，Desktop notLoaded/idle 回落到 Host connector。2026-09-02 重载复验：影子清除后 `group-counts` 仍逐位相同，第二根因是额外进程 id 无 Goal 缓存时默认 `unknown/verifying`，`goal-verifying` 候选在 Kernel 归约中压过 Host 的 terminal/inventory 证据；现固定回 `none/fresh` 并短路 goal 刷新（[externalGoalEvidence](../../preload/codex/codexhost-discovery.cjs#L513-L525)）。聚焦五套件 `326/326`（含 bridge 回归、discovery 单测），typecheck 绿，入口棘轮 `14158 / 276 / 153`。当前产物 `host-bf4111f68776b3eca478 / renderer-c88a84c43fefbb104b52`，builtAt `2026-09-02T00:19:46.497Z`；2026-09-02 13:03 真实 uTools 重载验收通过：Host 11 行全部进组（completed 14→24），unread 与 Host 逐位一致（0→1）。随后发现快捷键打开已完成未读后约 5s 又回未读（Host 未见 Desktop `thread/read` 时不翻转，而快照层只读 Host 值）：快照层现改为 EyPc 跳转即已读并绑定打开时刻，产物 `host-77e99c6b3bdc24397bf4 / renderer-d0af6b7d4758cc371d06`（builtAt `2026-09-02T05:25:30.857Z`）13:34 真实重载复验通过：快捷键打开后 live 与冷快照均已读，Host 仍报未读时 3 分钟不再翻回。Current authority: [raw-requirement](260901/codexhost-external-completion/raw-requirement.md#L1)。
- RAW-189 状态因果、置顶折叠与当前宿主构建身份 is `implementation-landed / focused-automated-verified / artifact-ready / main-integrated / host-pending`。五批源提交已快进合入主目录 `main`，源 HEAD 为 `129b5f68bb64`；四个聚焦文件 `316/316`，主目录生产构建及 typecheck 通过。最终主目录产物 `host-48db44ec89d5ec2cb1ad / renderer-e0e87654e3915fd64b38`，builtAt `2026-08-30T10:57:06.496Z`（北京时间 `2026/08/30 18:57:06`）；未推送、安装或重载。详细集成回执及验收边界：[spec](260829/companion-pinned-collapse-plan-input/spec.md#L1)。
- RAW-188 未读/置顶互斥与 attention 稳定轮次 is `implementation-landed / focused-automated-verified / main-integrated / host-pending`。与 RAW-189 同批合入主目录并复用 Kernel、构建与集成核验，真实快捷键验收保持独立；状态与恢复入口：[spec](260829/companion-unread-pin-fallback/spec.md#L1)。
- RAW-187 状态未知任务可手动指定状态 is `implementation-landed / focused-automated-verified / host-pending`。`unknown` 行的状态图标 `Cmd/Ctrl+点击`打开状态菜单（选项同时并入既有右键抽屉，不新造浮层）；普通点击与其余行的多选手势逐字不变。跨平台不按系统分支——[commandModifier.ts](../../src/ui/commandModifier.ts#L1) 双键接受，外接键盘/远程会话/平台探测出错三种情况下分支实现都会静默失效。覆盖落在 [finalizeTask](../../preload/companion/task-kernel.cjs#L674)：分组由 Kernel 的 `views.groups` 决定，只改渲染投影会重演「图标变了但仍留在原分组」。退休用 episode 判据 `statusEnteredAt <= manualPhaseSetAt`，热路径无写入也无需清理。**过程中自己制造并修掉一个真缺陷**：最初把覆盖直接写进 `task.phase`，导致 [#L1713](../../preload/companion/task-kernel.cjs#L1713) 的 unknown 宽限窗拿 `previous.phase` 判「之前是否未知」时，被一个用户偏好回答——由新增 `canonicalPhase` 保存证据原值修复，一切关于证据的判断改读它。该缺陷是新增的第 3 条 kernel 用例逼出来的，不是复审发现的。聚焦 `tests/platform/companionTaskKernel.test.ts` `83/83`（新增 4 条）、`tests/domain/codex.test.ts` `45/45`（新增 2 条）。**同轮按棘轮要求抽取治本，并修好一处既有破损**：`preload/index.js` 在 HEAD 就已 14036 行 > 预算 13935（+101），门禁在 `main` 上本就是红的。把 uTools `dbStorage` 侧状态（Plan 暂停回执、交互身份盐、交互墓碑）连同其 5 个存储键整簇迁入新模块 [persisted-side-state.cjs](../../preload/companion/persisted-side-state.cjs#L1)，入口降到 `13916` 行 / `149` 绑定，预算随之下调（收紧而非放宽）。迁移中撞上并修掉**跨 VM realm** 陷阱：模块经沙箱 `require` 在真实 realm 执行，原先的 `globalThis.utools?.dbStorage` 会读到宿主全局而非沙箱，写入全部落空；改为由入口注入 `storage()`。打包清单、构建产物校验器 require 垫片与三处测试桩同轮登记新模块。全量 `1567/1567`，`pnpm run verify` 端到端通过（含 74 对镜像与入口预算）。`pnpm run build` 通过，产物 `host-8e2cddaf6c3eeeda19bf / renderer-3bf001e3b37780a93bcf`，builtAt `2026-08-28T12:03:17.456Z`。需求登记新叶 [shared-raw-187](requirements/shared-raw-187.md#L1)；**PRD L267 可持久化本地配置由四项扩为五项**，属用户明确裁决的条款修订。Current authority: [raw-requirement](260828/companion-manual-phase/raw-requirement.md#L1)。
- RAW-186 水球球心并列 Fable/普通周限额 is `implementation-landed / focused-automated-verified / host-visual-pending`。紧接同日 RAW-184：球心不再只显示一个百分比，Claude 拥有球心且账号同时上报 scoped 周窗口时并列读作 `{scoped}/{plain}`（scoped 优先 Fable，在前）且不带 `%`。新增 [claudeScopedWeeklyQuotaWindow](../../src/domain/claude.ts#L358) 在全部 scoped 周窗口里择一，[resolveCompanionWaterBallPresentation](../../src/domain/companionPresentation.ts#L79) 增出 `scopedPercent / scopedLabel` 并只在 `quota.weekly` 存在时配对——否则会把 scoped 周与 5 小时回退塞进同一个斜杠。组件侧新增 `.codex-water-ball__pair` 分支：**选择器必须写成 `.codex-water-ball__value strong.codex-water-ball__pair`**，先前写作单类时整条字号上限静默输给既有 `.codex-water-ball__value strong`，实测 `--water-percent-size:32px` 下 `100/100` 渲染 119.7px 直接穿出 94px 球体；改后实测 15.51px / 61.2px，两侧各余 16.4px。字号取 `percentSize * .7` 与 `--water-size * .165` 的 `min`，12px 设置仍降到 8.4px。读数同轮改用 `tabular-nums lining-nums`，避免就地刷新时中心左右跳动。聚焦 `tests/domain` + `tests/ui` `49` 文件 `556/556`（新增 3 条 scoped 选取 + 5 条并列/兼容 + 1 条组件渲染与层叠断言），`tests/runtime` + `tests/integration` `18` 文件 `323/323`；`pnpm run build`（含 validate:contracts、vue-tsc、validate:utools）通过，产物 `host-955fcad76c1e47f47039 / renderer-ba50c54f744e6e379bbb`，builtAt `2026-08-28T09:04:19.445Z`。**交付后核验补记**：用户报「没有效果」，逐层实测排除了产物与数据——解包运行中的 asar 确认 `codex-water-ball__pair / scopedPercent` 已在 `assets/companionPresentation-CBq5fMRD.js` 里，`pnpm run probe:claude-quota` 读到真实 `seven_day_fable`（剩 78%）与 `seven_day`（剩 76%），持久化设置 `claudeAppQuotaAccess: true`，真实 payload 走一遍域函数得到 `scopedPercent:78 / percentOverride:76`。真因是**持久化悬浮窗不随插件重载换 bundle**：[handleHostVisibility](../../preload/codex/float-bridge.cjs#L1014) 在 `isKill === false` 且 `codexFloatPersistent === true` 时不 `closeCodexFloat()`，诊断日志 `plugin-out {"isKill":false,"floatPersistent":true}` 正是该分支，于是 `createBrowserWindow('float.html')` 创建的窗口一直跑创建时那份 renderer。同轮另修一处阻断：仓库根 [index.html](../../index.html#L9) 被产物 HTML 覆盖（指向 `./assets/main-BmQt-f76.js` 而非 `/src/main.ts`），`vite build` 因此报 `Failed to resolve`，已从 HEAD 还原并重建通过。需求登记新叶 [claude-raw-186](requirements/claude-raw-186.md#L1)（`refines` RAW-184 与 RAW-007），PRD 球心口径与用户帮助同轮同步；真机水球目视（并列是否真的在 uTools 里居中不溢出、Fable 窗口是否确实存在于该账号）待用户重新接入后确认。Current authority: [raw-requirement](260828/claude-ball-centre-dual-weekly/raw-requirement.md#L1)。
- RAW-185 置顶豁免活动时间窗与单一显示分组 is `implementation-landed / focused-automated-verified / artifact-ready / host-pending`。用户原话要求「如果它属于置顶，也归到置顶里面」；现由 Kernel 把任何相位的本地置顶根任务只显示在顶部置顶分组，不再同时出现在状态分组，取消置顶后才恢复按真实状态分组与活动时间窗。显示位置不改状态入口：待输入、进行中、待继续和已完成未读仍按真实相位计数并可快捷到达；已完成已读与 `unknown` 走置顶兜底。Controller 的 pin 命令改用 Kernel fallback，并在失败时记录和重新挂接，避免静默丢入口。五个影响测试文件合计 `198/198`，77 对 preload 镜像、需求与生产构建均通过；当前产物 `host-c91b3abde05f01acc5fc / renderer-653e13e4127ae403ecaf`，builtAt `2026-09-01T05:54:13.298Z`。真实 uTools 中的分组、快捷键与 pin 命令仍待用户重载后验收。Current authority: [raw-requirement](260828/companion-pin-window-exemption/raw-requirement.md#L1)。
- RAW-184 水球球心改读 Claude 普通周限额 is `implementation-landed / focused-automated-verified / host-visual-pending`。球心那个百分比的唯一来源 [claudePrimaryQuotaWindow](../../src/domain/claude.ts#L354) 由 `short → weekly → windows[0]` 改为 `weekly → short → windows[0]`：取无 scope 的普通周限额（`weekly_all`），5 小时窗口与 `windows[0]` 只作为「账号没有普通周窗口」时不让球心留空的回退。scoped 周限额仍由既有 `plainWindow` 判据挡在球心之外，归属映射、来源标注、`percentOverride` 兼容路径与展开卡逐窗口额度区全部未动。聚焦 `tests/domain/claude.test.ts` + `tests/domain/companionPresentation.test.ts` + companion 域 `136/136`，`tests/runtime` `309/309`；`pnpm run build`（含 validate:contracts、vue-tsc、validate:utools）通过，产物（当轮）`host-a6d9051811ebbbacaf4e / renderer-e15052ba496853e59fc9`，builtAt `2026-08-28T08:17:16.479Z`。需求登记新叶 [claude-raw-184](requirements/claude-raw-184.md#L1)，PRD 球心口径与用户帮助同轮同步；真机水球目视待用户重新接入 uTools 后确认。Current authority: [raw-requirement](260828/claude-ball-centre-weekly/raw-requirement.md#L1)。
- 2026-08-26 Claude V7 state/read correction is `implementation-landed / focused-automated-verified / current-log-replay-verified / artifact-ready / host-reload-pending`。当前 App `1.37937.0` 的隐私安全语法核验恢复 app-log phase/hot-unread 快车道；Claude inventory mutation 只先发布 indexed metadata，不再读取或推进 activity/interaction/unread/topology，独立 state microtask 随后归约新成员，因而真实 state generation 不会被高频 metadata callback 判旧。快捷键与卡片点击保留不同 selector/source，但在同一 Navigation→Action→Provider open/read authority 汇合；两者的 `dispatched` 都是 `confirmsRead=false`，只有精确原生 focus 才清 unread，诊断现记录 `confirmsRead/handoffStage/nativeVisible`。用户指定的「0826 EyPc V8 插件重构设计文档」真机日志另有一个更晚的固定 `CycleHealth api_error` 额度耗尽行；解析后为 `stopped/exact-terminal`，焦点行不再续写 phase revision。影响选择的 `8` 文件 `356/356` 测试、contracts、typecheck、`74` 对 preload 镜像、requirements/error-memory validation 和 production/uTools build 均通过；当前 artifact 为 `host-328ae8b2f2ff25baf18f / renderer-34ee7434ee28243c10e7`。当前日志只读重放已得到 stopped；运行中的 uTools 是否加载该 identity 仍待重载/回读，不由构建结果代替。
- RAW-181 孤儿 SubagentStop 保守收敛未决 active 子代理 is `implementation-landed / focused-automated-verified / real-queue-replay-verified`。真机队列证实错位类载荷双重签名（agent_id 未知且 agent_type 缺失，7/7 在父 `Stop` 后 2–7 秒到达）；[events.cjs](../../preload/claude/events.cjs#L1) 归约器新增完全源结构化的一对一收敛（无 TTL）：类型缺失孤儿 stop 在父 Turn 关闭后关闭最早未决 active 子代理并标 `reconciledAt`，同 id 直接证据复活、SessionEnd 终态化；带类型孤儿/开 Turn/重复 stop/无候选保持占位。修复对既有队列重放即时生效：真机重放仅 53836e7e 幽灵 live 成员收敛，其余 10 会话逐条无差异。聚焦 `tests/platform/claudeBridge.test.ts` `80/80`（新增 5 用例）+ 下游 topology/preload-core `13/13`，`sync:preloads` 后 `73` 对镜像验证通过，需求登记与真值快照已同步。用户报告的「已完成已读却永久进行中 + 归档被 liveCount 抑制」由证据侧收敛解除，Kernel 聚合未动。上游载荷缺陷已报告：anthropics/claude-code#89555。 2026-08-26 已从芯片 worktree 合入 main（合并提交 deb36a0 / 5144386，随行主线三批：接入来源遥测回读 cc0d491、Claude 版本门扩版 5383841、诊断错忆与权威同步 89eb779）；合并树 `pnpm run verify` 全绿（108 文件 1530 用例、typecheck、production build、uTools validator、74 对 preload 镜像、需求/锚点/错忆校验），designSystemV7 弹层断言对齐 RAW-180 不透明契约（b5cd77b 遗留未同步），产物身份回写 `host-c8d259978cc3975e902f / renderer-7c5f2cefc86156e0f41f`。Current authority: [spec](260825/2242-claude-orphan-subagent-reconcile/spec.md#L1).
- RAW-181 Codex Side 子线程重载恢复 is `implementation-landed / focused-automated-verified / host-reload-pending`。裁决采用方向 A：Desktop Side→parent 关系以有界提示持久化（仅 ID+observedAt，上限 200、TTL 48h，新模块 [side-relation-hints.cjs](../../preload/codex/side-relation-hints.cjs#L1)），重载后恢复并复用既有 follow + 定向 latest-Turn 校验；提示不产生状态，法定人数清退原样适用且清退同步删持久化条目。方向 B（Desktop 运行中会话枚举）因协议面无枚举请求证据被否决。C2 一并补齐：库存 Side 行 idle/notLoaded + fresh inProgress turn 判活（缓存 inProgress 强制新鲜重读），诊断记 `recoveredLiveCount`。入口预算棘轮按可见决定回写为 `13,935 / 274 / 151`。聚焦 `tests/platform/codexAppServerBridge.test.ts` `154/154`（含 4 个新用例：持久化往返+重载恢复、提示不虚构、TTL 过期丢弃、idle 行判活+缓存不作数），platform 全量 `36` 文件 `627/627`，preload 镜像 `74` 对、需求登记与真值快照已同步。真实宿主重载验收待用户。 2026-08-26 已从芯片 worktree 合入 main（合并提交 deb36a0 / 5144386，见上一行合流记录）；合并树 `pnpm run verify` 全绿（108 文件 1530 用例、typecheck、production build、uTools validator、74 对 preload 镜像、需求/锚点/错忆校验），designSystemV7 弹层断言对齐 RAW-180 不透明契约（b5cd77b 遗留未同步），产物身份回写 `host-c8d259978cc3975e902f / renderer-7c5f2cefc86156e0f41f`。Current authority: [spec](260825/codex-side-reload-recovery/spec.md#L1).
- RAW-180 Codex 配置页静默刷新与运行区整合 is `implementation-landed / focused-automated-verified / host-visual-pending`. 已有成功快照后，例行额度/环境重读不再把顶部药丸和运行诊断改写成「正在读取 / 正在核查」；运行区改为叠层换行并常显主诊断详情；主窗 Tooltip 改为不透明。聚焦 `tests/domain/codexEnvironmentPresentation.test.ts` + `tests/ui/codexCompanion.test.ts` + `tests/ui/operationTooltip.test.ts` 为 `93/93`，需求登记与来源目录已同步。五 Tab 与快捷键不回读仍属 RAW-087。真实运行页目视仍待宿主。Current authority: [spec](260825/codex-config-silent-integration/spec.md#L1).
- Product: keyboard-first uTools plugin for local PC capability calls.
- Active lines: port management, file favorites, cross-platform window jump, MQTT workbench, Quick Jump, Codex Companion and settings feature help.
- RAW-179 EyPc V7 global state、interaction、Tab and UI refactor is `implementation-landed / automated-verified / artifact-ready / real-host-excluded-by-user`。The current identity chain is `task-state-v12 / registry-v1 / topology-v2 / kernel-v7 / snapshot-v7 / command-v1 / subscribe-v1 / ack-v2`，generated from one V7 schema。Provider adapters submit raw membership、activity、interaction、unread、plan-artifact、metadata and topology evidence；the Host Kernel alone performs canonical reduction。Current unresolved interaction and executable Plan artifact are distinct：reply/cancel/execute atomically advances the Shadow tombstone；artifact-only is `stopped/待继续`；stale initial/refollow/read-state replay cannot restore a cleared instance。Main、Float、Action、badges and cycles consume one presentation revision and the same key-only Command。FeatureModule/RuntimeSlice owns Tab lifecycle；CommandCatalog/ActionMenu/LayerStack/KeybindingIndex owns interaction；FeatureTarget/NavigationIntent/QuickJumpRegistry owns exact navigation；shared semantic tokens own Main/Float/Action theme、density、focus and forced-colors behavior。Independent architecture re-review closed all five material blockers；Provider/Kernel/Bridge focused tests are `228/228`，Kernel lifecycle tests are `72/72`，repository tests are `1494/1494`，and contracts、mirrors、typecheck、production build、uTools runtime、requirements/source anchors and error-memory validation all pass。Current artifact identity is `host-cb0294e803978c67b881 / renderer-6817c1e4fe6fd2808739`。Real uTools、300ms/30s no-rebound、system dark-mode visual and publish/install remain unrun。2026-08-25 该任务线已从 worktree 落地并合入主线：账本、契约修正与 145 文件实现里程碑三笔提交经 `codex/260824-eypc-v7-global-refactor` 合并到 `codex/port-management-redesign`，合并树重跑 `pnpm run verify` 全绿（`106/106` 文件、`1494/1494` 测试、typecheck、production build、uTools validator、`64` 对 preload 镜像）。合入使 `package.json` 进入 Renderer 内容指纹，产物身份的 Renderer 段随之由 `renderer-bf96c22c752c95dd2d6b` 变为 `renderer-6817c1e4fe6fd2808739`，Host 段不变；当前真值快照已按新身份确定性回写。真实宿主门禁不因合入而降低。Current authority: [spec](260824/eypc-v7-global-refactor/spec.md#L1) / [verify](260824/eypc-v7-global-refactor/verify.md#L1).
- RAW-177 Codex Tab boundary optimization is retained as an `integrated-historical-foundation / superseded-current-runtime-by-RAW-179` line。Its deterministic metadata/hash-only Source Anchor catalog now feeds the V7 registry，which records 315 leaves、30 raw documents、207 ordered anchors、105 RAW-parent clauses、288 active、22 superseded、5 proposed and zero semantic conflicts。Every Deep Link still stops at `dispatched/pending` without matching native-visible/read receipt；RAW-179 changes neither that native-read boundary nor the Source Anchor identity model。Its V6 tests/build identities remain retrieval evidence only；current runtime and gates are owned by RAW-179。Evidence: [historical verify](260823/codex-tab-boundary-optimization/verify.md#L1).
- RAW-178 global current truth is `integrated / single-owner / deterministic-freshness-gated`。[PRODUCT_REQUIREMENTS.md](PRODUCT_REQUIREMENTS.md#L1) now exclusively projects current product semantics after original requirements、later additions、changes、optimizations and architecture adjustments are resolved；requirement/source/PRD-body/architecture/runtime digests make any unsynchronized drift fail validation。Historical RAW、task ledgers、architecture and registry remain evidence/lifecycle owners，not parallel current PRDs。
- RAW-169 Codex 入口抽取 remains `proposed / agent-transcribed / re-verified / 三项决策未裁决 / P2 未开工`。2026-08-23 按条款字面逐条实测四项判据：「职责边界而非行数」达成（22 个模块按低耦合簇抽出）；「不与行为修改混提交」达成（16 个 `refactor(codex):` 提交无一触及 `src/`）；「与 Claude 侧同量级规模」未达成（`preload/codex/` 22 模块 2,901 行、均值 132，`preload/claude/` 13 模块 4,664 行、均值 359，差约 2.7 倍）；「Codex 侧离开入口」为净额倒退。入口行数轨迹现为 15,046（提出基线）→ 14,304（十六块最低点）→ 15,186（`765f77c`，再核验落笔）→ 15,388（`6e1d6e3`）→ **15,733**（RAW-179 V7 合入后），相对基线净 **+687**；模块级可变绑定 166 个，仍高于 129 的草案基线。根因是抽取为纯人工推进而并发增量无门禁约束，`765f77c` 一笔即在入口新增 646 行与三个 codex 顶层函数。2026-08-25 三项阻塞决策中的两项已结案，需求叶子亦已更正：**D2 登记为 route 3**——route 1 委托桩抽取于第十七块耗尽后正式转闭包化改写，共交付 float、archive、environment、window-size 四个域；「按簇抽取」与「闭包化改写」是先后阶段而非竞争方案。**D3 结案为不扩**——`preload/cursor/` 经实测在再核验落笔时即已有 7 个模块，§2.4「该目录不存在」当时即不成立，该条前提不存在。**D1 亦已裁决，RAW-169 转 `active`**：2026-08-25 用户确认本条转述忠实于原话（`authority` 转 `user-stated`），并裁定判据 2「与 Claude 侧同量级」为参考描述而非硬验收门槛——条款正文已改写，该半句由并列判据降为引注，规模是职责边界划分的结果而非需要单独对齐的目标，两者冲突时以职责边界为准，31 个模块不需重新归并。同源草案的 RAW-167/168/170/171/172 已于 2026-09-01 由用户确认转述忠实并转 `active`（`authority` 保留 `agent-transcribed`：确认的是忠实度，不是作者身份），草案 §5 三项待确认项同批结清。判据 2 现状：codex 31 模块均值 192 / 中位 117，claude 13 模块均值 360 / 中位 294——均值差距由 2.7 倍收窄到 1.9 倍，中位仍差 2.5 倍，但两侧区间已充分重叠（codex 最大 1,074 已超过 claude 的 883，claude 最小 27 低于 codex 的 41）。判据 1、3、4 均达成，判据 2 自此不参与达成判定。P1 入口预算门禁仍未实施，是唯一不依赖裁决的待办。[再核验计划](260823/2049-codex-entry-extraction-reverify/plan.md#L6) 已标注被 [需求叶子 08-25 复核节](requirements/invariants-raw-169.md#L18) 取代。入口预算门禁已落地：[validate-preload-entry-budget.mjs](../../scripts/validate-preload-entry-budget.mjs#L1) 把入口总行数、顶层 codex 函数数与模块级可变绑定数钉为只降不升的棘轮，基线 `13,811 / 271 / 147`，挂在 `pnpm run verify` 末段并另有 6 项自测覆盖两个方向的越界路径与「前缀过滤会漏计」这一既有错误记忆的形态。**门禁双向失败**：长高需编辑基线，使入口再度增长成为一次可见决定而非无人察觉的漂移；**降到基线之下同样失败**——天花板悬在地板之上等于棘轮失去张力，下一轮增长可以免费涨到那个陈旧数字为止。两个方向的报错都直接给出应写回的确切数值，因此修复都只是一次编辑，且基线恒等于当前实测值——这正是 RAW-169 十六块抽取被并发增量抵消、以及 V7 合入再推高 345 行时缺失的那道防线。承载本轮融合的 `claude/epic-hugle-7e725c` 工作树**标记为已融合、合并阶段完成**：其 route 1/route 3 的十个候选模块与相关测试改动均已进入主线，该工作树自此不再主动扫描或回填状态；若其中新增任务再作变更即可。2026-08-25 首批融合已落地：`claude/epic-hugle-7e725c` 工作树里 route 3 的 `environment-bridge`（705 行 / 24 函数）与 route 1 的 `action-runtime-projection`（99 行）经三方合并**零冲突**移植到 V7 入口，`preload/codex/` 由 22 增至 24 个模块，入口 15,733 → **15,214**（-519），相对 15,046 基线由净 +687 收窄到净 **+168**。移植前逐函数体比对确认这两个域的全部基线函数在 V7 下未被改动，可原样套用；聚焦 `5` 文件 `255/255`、全量 `107/107` 文件 `1510/1510` 测试、contracts、typecheck、production build、uTools validator 与 `64` 对镜像全过，产物身份 `host-7d012e6b577dfe312c55 / renderer-320a5132736d185aacc8`。同日第二批 route 1 委托桩 `desktop-activity-resolution`（183 行）、`desktop-process-probe`（72 行）、`native-state-paths`（81 行）亦已移植，三处冲突全部落在模块装载区、按两侧 loader 并集解开，入口 15,214 → **15,180**，`preload/codex/` 增至 27 个模块；全量 `107/107` 文件 `1510/1510` 测试与 `66` 对镜像通过，产物 `host-87cb3352c1db0564c478 / renderer-762ce50de7a677ef4d42`。`archive-bridge`（588 行）同日完成，六个模块全部落地。逐段归属后确认那处 507 行冲突并非取舍题：其中仅 36 行是 V7 新增的 `readCompanionCodexPreflightSnapshotV7`，其余 471 行分属 13 个已合法迁入模块的归档函数，保留前者、删除后者即可，两侧语义均无损失。真正需要裁决的是 V7 已把 kernel 内联 `adapters` 迁入 `companionHostRegistry`，epic 的注入点不复存在——归档适配器改在 Registry 侧接 `codexArchiveBridge`，箭头函数按调用求值，Registry→Kernel→Bridge 的构造顺序仍成立。实施中另修正一处 off-by-one：装载块曾被插进 `if (companionTaskKernel?.onPackage) {` 块内形成块级作用域，`node --check` 与全量构建均无法发现，仅 vm 沙箱以 `ReferenceError` 暴露；移出该块后八个模块句柄的作用域可见性已逐一探测通过。入口 15,180 → **14,781**，`preload/codex/` 增至 28 个模块，相对 15,046 基线由净 +687 转为净 **-265**——RAW-169 判据 4 的净额倒退至此消除。全量 `107/107` 文件 `1510/1510` 测试、`69` 对镜像通过，产物 `host-c391c69d93688de86535 / renderer-4c2d7cb16c738a29bd02`；2026-08-25 剩余三个模块亦已完成，RAW-169 的十个候选模块全部结案。`float-bridge`（1,068 行）与 `float-window-size`（95 行）因前者直接 `require` 后者而同批移植；被 V7 改写的 7 个函数实测仅 49 行差异，按性质分三类回灌进模块：`taskSnapshot` 字段改名（4 函数 8 行，机械）、V7 的两处行为修正（`armCodexFloatTaskAck` 取消 ACK 缺失时的强制重建——该行为曾把慢渲染变成假崩溃；`installCodexFloatIpc` 的 ACK V2 修订号闸门与内核回执）、以及 `codexFloatExpandedHeight` 改按 `taskSnapshot.views.groups` 五组求和加 `pausedKeys` 计数。`activity-public-projection`（113 行）的 `codexActivityPublicEntry` 由 V7 新增的 `planLifecycleState` / `planClearReason` 派生一并回灌。三个几何函数（`floatDisplayForPoint` / `floatDisplayForPosition` / `validCodexResizeCorner`）按设计留在入口并注入，避免与 Action Runner 域分家；`scripts/validate-utools-runtime.mjs` 的 `task-package-ack` / `stage === 'applied'` / `requestCodexFloatRecreate` 三条断言随之改指 `codex/float-bridge.cjs`。**`plan-wait-promotion` 结案为作废**——V7 已删除其唯一函数 `codexPromoteCompletedPlanWait`，与 V7「artifact-only 归为 stopped」的重新定义一致，无移植目标。入口最终 **13,811** 行、`preload/codex/` **31** 个模块，相对 15,046 基线净 **-1,235**；每一批均以全量 `107/107` 文件 `1510/1510` 测试、typecheck、production build、uTools validator 与 preload 镜像通过为准，最终产物 `host-a882f08c486a075f4f3d / renderer-a200596242f0a9317473`。该工作树的叶子另记有用户在 route 2 与 route 3 之间**选定 route 3**，与本行 D2「未裁决」存在冲突，待用户确认何者为当前真值。Evidence: [re-verification plan](260823/2049-codex-entry-extraction-reverify/plan.md#L1).
- Codex Environment Action Runner: [spec](260729/1435-codex-environment-actions/spec.md#L1) / [verify](260729/1435-codex-environment-actions/verify.md#L1). 2026-08-03 接纳复核现为 `automated-verified / host-pending`：exact structured argv、strict TOML version、Action Host revision、worktree-sensitive target identity、tasks-only cold preflight、Host-persisted Environment 槽位、Runner-first message、一次性 stale-alias retry、`onPluginOut(isKill)` 双生命周期与 Windows 绝对 `taskkill /T` 非强制树停止已闭环。聚焦 7 文件 `95/95`；最终 `pnpm run verify` 为 57 文件 `733/733`，随后 typecheck、production build、runtime prepare 与 uTools validation 全部通过。真实 child/hotkey/plugin-out/Windows/长期 Serve/真实 Action 继续由宿主验收。
- RAW-143 performance increment: ordinary non-kill hide now keeps App Server/project aliases hot; Runner/slots reuse verified inventory and rebuild only on first use or Host stale-alias. Related four files are `149/149` with typecheck and preload syntax/mirror verified; full verify/build was intentionally not repeated, and real shortcut latency remains host-pending.
- RAW-144 incremental-cache/read-recurrence increment is a historical baseline for hot task inventory and per-project Runner invalidation。Its accepted-fallback-open / Turn-bound read acknowledgement is superseded by RAW-177#3；current dispatch changes no unread without native receipt。Historical affected evidence remains `301/301`，while current behavior follows RAW-177。
- RAW-145 persisted-decision increment: current-machine read-only evidence exposed a Preload→Domain provenance break hidden by a duplicated loose preflight predicate. `task-state-v5` now carries only structurally verified ordinary-input/Plan decisions as `persisted-decision`; plain connector hints remain conservative. Focused `192/192`, typecheck and full build passed. The historical v4 installation gate is closed by the 2026-08-07 active-ASAR readback below; RAW-147 has repaired the [real-preflight script](../../scripts/codex-real-preflight.mjs#L1) so its production-Domain gate is reusable again.
- RAW-146 consumer-consistency closeout is historical for the two dedicated attention actions: it originally unified pinned-first “打开第一条” behavior and passed focused `90/90`, full Vitest `752/752`, typecheck and runtime/static gates. RAW-149 now supersedes only those waiting-input/completed-unread action semantics with global newest-first persistent progress; the ordinary display comparator and generic task cycle retain the RAW-146 foundation.
- RAW-147 active→waiting optimization: active-ASAR/readback and current Codex package inspection proved `following=true` is a peer follower-state announcement, not a request. The old branch now represented by the [no-reply boundary](../../preload/index.js#L3519) echoed it, allowing two EyPc followers to create 32,329 messages in 250ms and about 368,000 in 2.5s. The handler now replies only to explicit following-status requests; the new RED/GREEN contract and Bridge `81/81`, exact-change typecheck/production build, current three-way Preload/runtime gates and repaired real preflight pass. A packaged-source probe sends a bounded 24 initial follows and emits no recursive writes after 48 old-client announcements. Error memory is routed as one stream-follow primary plus one pending-request dependency introduction, preventing a second protocol-loop owner. A later concurrent Claude fixture change blocked the whole-tree typecheck/build rerun at that time; RAW-148 current-tree typecheck now passes. Running uTools still uses the pre-RAW-147 ASAR, so reload, owner snapshot and real active→waiting acceptance remain pending.
- RAW-148 recognition/dedup closeout: [codexEnvironmentPresentation.ts](../../src/domain/codexEnvironmentPresentation.ts#L1) now owns the Runtime banner, grid, compatibility-pending predicate and launch help; the Page only renders it. Task/project ownership is resolved once per Float row from the Domain markers, and launch-path mutations publish the Host-returned snapshot without a second inspection. RAW-022 wins over stale Codex-only wording: data/state/quota/empty-state compatibility remains, while every task/project keeps one visible and accessible ownership marker. Focused `188/188` and current-tree typecheck pass; no Bridge/Preload/build/runtime surface was touched.
- RAW-149 permission-attention/latest-first increment is an `automated-verified` foundation：command execution、file change、permissions and MCP elicitation approvals join questions/Plan as input attention；input/approval share one count and are excluded from ongoing。RAW-177#3 refines only progress semantics：accepted dispatch advances the bounded local request sequence，while Provider read progress remains native-authority-only。Its historical `292/292` evidence is retained；current handoff behavior is verified by RAW-177 focused tests。
- RAW-150 waiting-to-continue/archive increment is `automated-verified / host-pending`: Domain keeps `stopped`, while all card/segment copy shows “待继续” without a fifth top Tab, counter or shortcut. Explicit stopped is task-archiveable；Codex rereads exact thread/latest Turn and returns `state-changed` after resume。更新引入：RAW-154 已以 Claude D′ 单目标静默 `isArchived` 事务取代本条历史 Deep Link+AX 路线；App 日志降为增强证据，元数据+私有活动库存双确认即可成功，非成功仍保留卡片。Project batch remains Codex completed-only.
- RAW-151 bidirectional waiting-edge increment is historical `host-exposed-defect / superseded-by-RAW-153` for active-vs-active arbitration. Its reducer、bounded resubscribe and 100-cycle latency intent remain regression foundations；its Renderer phase-only recovery owner is superseded by RAW-160 process-Host native+StatWatcher recovery。The true v7 host proved that current-owner old waiting could survive a newer active/Turn-started and later reappear after shadow replay.
- RAW-152 process-navigation increment is a historical `automated-verified / superseded-by-RAW-155` baseline: it introduced the process-lifetime cursor, one Codex/Claude queue, Preload consumption and concurrency 1. Its fixed 75ms trailing delay is no longer current；RAW-155 keeps the ownership/lifecycle foundation but replaces dispatch timing with leading-immediate plus in-flight final-trailing.
- RAW-153 waiting-clear causal barrier increment is `automated-verified / host-rework`: `task-state-v8` gives private main/Side Chat request instances and runtime waiting flags monotonic observation sequences. Request removal, matching `serverRequest/resolved`, newer active/Turn-started, matching output, user continuation and new `task_started` establish a clear barrier; older snapshot/read-state/refollow/sticky/rollout evidence cannot revive the cleared instance, while a genuinely newer correlation re-enters immediately. Unmatched resolved only bounds a target-task resubscribe and preserves concurrent approvals. Bridge `94/94`, the affected `9/9` files `379/379`, typecheck, production/uTools build, canonical/public syntax+mirror and synchronous-IPC static gates pass；当前源码的真实 Provider→生产 Domain/Presentation 只读预检也返回 v8、connected、completeness verified，匿名瞬时投影为 `waiting=1 / active=2`。运行中 ASAR 仍是 v7，并曾复现 `waiting=1 / active=4` 而同期旧 Provider→Domain 为 `0 / 5`；正常 v8 reconnect 和 1.25 秒/30 秒 no-rebound 门禁仍未完成，所以不得形成完成提交。
- RAW-154 unified companion task kernel is a historical `automated-verified` V9/Actions-v1 baseline. Its Provider-neutral intent、Claude D′ target-only transaction、indexed membership delta and five-second archive confirmation remain foundations；its broad exact-interrupted edge and Actions-v1 identity are superseded by RAW-160 V10/V4/Actions-v2。Historical evidence remains `20/20` files、`550/550` tests plus the separately authorized 2026-08-10 D′ canary；real current-host acceptance follows RAW-160, not the old v9 gate。
- RAW-154 rework is the historical V1 Kernel/package and runtime-identity baseline. Its single intent path、cold fail-closed preflight、silent `onPluginEnter` ownership、Main/Float identity handshake and D′ archive boundary remain current foundations；its shared generation and V1 package identity are superseded by RAW-155 V2 lanes. Historical evidence remains `12/12` files、`485/485` tests plus the older D′/v9 `550/550` baseline and does not replace RAW-155 verification.
- RAW-159 Codex unified-state/archive/diagnostics increment is historical `automated-verified / installed-host-reproduced-failure / superseded-by-RAW-160-v4-rework`. Its `83/83` files、`1272/1272` tests、pagination、minimal membership、Codex archive postconditions、diagnostics and Runtime Identity remain valid regression foundations；the installed-host gate exposed broad interrupted→stopped、unstable Plan candidates and missing consumer applied-state semantics, so V3 is not current acceptance authority.
- RAW-160 Plan lifecycle/change-only-publication increment is a historical `rework-implemented / full-automated-verified / superseded-current-artifact-by-RAW-161` baseline. Earlier green gates were invalidated by 1.5.4 active→待继续, 1.5.5 stale-target/focus publication, Claude hidden-Host timer delay, and finally Codex native completed-unread changes not entering Host at all。That V10/V4 increment kept the private Branch Evidence Store、Host-current same-key opening、focus-private publication and `20×20` counters；Plan pause/execute no longer depended on a dedicated Implement Plan request，while the Host still rechecked real activity/pending on confirmation。Claude Hook/App-log/membership/unread and Codex native unread/rollout decisions processed the first native callback synchronously，used 1-second Node StatWatchers for registered-target recovery，auto-rebuilt directory watchers after errors，and had no Controller phase interval。Codex persisted unread true forced a same-key latest-Turn check even after exact active；Branch Evidence and the matching public draft committed once，so one source event could not create two task revisions。Stopped tasks could archive directly after the existing two-step confirmation and Provider exact reread。The preceding broad matrix remains `20/20` files、`547/547` tests；the latest Codex increment was core `3/3` files、`221/221` tests and expanded `15/15` files、`433/433` tests。The user-required escalation passed full `83/83` files、`1328/1328` tests、typecheck、1871-module build、preload mirrors、Runtime Identity and uTools validator。Its full-gate identity was `host-252d34393f05b238e278 / renderer-ff8fbe75184168a9e150`; RAW-161 below owned the then-current reload target. See [historical Controlled requirement](260810/1155-install-runtime-diagnostics/raw-requirement.md#L1).
- RAW-161 external Codex archive recovery increment is `increment-automated-verified / rebuilt-artifact-ready / dev-plugin-reload-pending`. Real Codex Desktop evidence proved a manual native archive could move the rollout into `archived_sessions` without delivering either compatible archive broadcast to EyPc, leaving Kernel membership unchanged. The process Host now watches exact `sessions/archived_sessions` roots, immediately compares full `thread/list archived:false/true` inventories, recovers dropped directory notification through one-second StatWatchers, rebuilds failed watchers, and forces Codex tasks-only reconciliation on plugin enter/Desktop IPC reconnect/rebuild. A key confirmed only in archived inventory is removed immediately through anonymous `archivedKeys`; dirty recovery subtracts archived IDs before `thread/read`. Local EyPc archive keeps its strict double-inventory/Desktop-ACK transaction and releases its suppression when verify-1 proves the task remains unarchived. Focused recovery `5/5`（4 new + existing local transaction guard）and the affected Bridge `131/131` pass with typecheck、1871-module build、preload mirror/syntax、uTools validator and diff checks. Current identity is `host-78205ae167fc7b27c653 / renderer-9c35abd09a8a390040c5`; the prior `host-252d… / renderer-ff8…` is the RAW-160 full-suite baseline. See [RAW-161](260810/1155-install-runtime-diagnostics/raw-requirement.md#L1).
- RAW-162 Goal-aware completion stability increment is `increment-automated-verified / rebuilt-artifact-ready / dev-plugin-reload-pending`. Codex Turn completion is no longer treated as long-running Goal completion: process-private Goal evidence is cold-read and notification-fed with sequence/`updatedAt` stale-result rejection, then committed atomically with the private Branch Evidence ledger. Active Goals stay running across automatic Turns；paused/blocked/usageLimited/budgetLimited map to stopped/“待继续”；only current Goal `complete` may complete the task，while cleared/unsupported Goal RPC preserves ordinary Turn behavior and a strictly newer Turn opens a new epoch. Transient Goal uncertainty retains the last stable nonterminal in `verifying` instead of publishing a false completion. The affected 7 files pass `333/333` tests, including Bridge `138/138` and Kernel `39/39`, plus syntax、preload mirrors、typecheck、1871-module build、uTools validator and privacy assertions. Current identity is `host-c36f104c3a4cd42e77c2 / renderer-27b635545542097fd7b1`; real uTools Goal canary across two automatic Turns remains user-owned. See [RAW-162](260810/1155-install-runtime-diagnostics/raw-requirement.md#L1).
- RAW-164 Side Chat/Cloud convergence increment is `increment-automated-verified / rebuilt-artifact-ready / superseded-host-gate-by-RAW-165`. Valid same-session inventory forks are now process-private Side Chats rooted through `sessionId/forkedFromId`；nested forks resolve to the root，abnormal relations stay standalone，and public inventory contains roots only。Kernel always aggregates every bead with `running > completed-unread > completed` after existing input/approval/Plan/Goal causality；active and unread groups/counts are mutually exclusive。Goal active/verifying still suppresses intermediate Turn terminal，and Goal complete finalizes once using current unread without stale-snapshot rollback。Three semantic-only anonymous diagnostics cover topology、parent decision and Runtime Identity。Focused Bridge+Kernel+Runtime Diagnostics passed `189/189`，canonical/public mirrors、typecheck、1871-module build and runtime validator passed。Its artifact was `host-251a728efafbf4c7f7d6 / renderer-a671d108ff9d315b7ea4`；the current gate is RAW-165 below。See [RAW-164](260810/1155-install-runtime-diagnostics/raw-requirement.md#L1).
- RAW-165 realtime causality/hot-unread increment is `increment-automated-verified / rebuilt-artifact-ready / dev-plugin-reload-pending`. Inventory success no longer fabricates terminal freshness；stable branch references and per-branch Turn epochs prevent old terminal from replacing realtime running/waiting，attention outranks Side running，and Side authority stays branch-local。Push diagnostics now judge the final canonical package。Claude exact completion/focus supplies process-private hot unread over the LevelDB recovery baseline；persisted catch-up requires an opposite edge plus a post-event matching snapshot，so an equal value from the previous completion cannot release the hot hint。No new visible state、60-second delay or faster polling is added。Affected 8 files pass `364/364`，mirrors/syntax、typecheck、1871-module build and uTools validator pass。Current artifact is `host-649d5936516471adcf60 / renderer-7aa872e3d99f003ac3a0`；real Host reload remains pending。See [RAW-165](260810/1155-install-runtime-diagnostics/raw-requirement.md#L1).
- RAW-166 global error-resolution/bidirectional-causality increment is `increment-automated-verified / rebuilt-artifact-ready / documentation-synchronized / dev-plugin-reload-pending`. Kernel now rejects both stale terminal→new live and stale live→new waiting/terminal reversals，uses one branch admission owner across comparable Turn time or real event sequence，merges phase/unread/Goal as independent evidence lanes，and recomputes derived fields once。Exact Claude unread snapshots establish both known/value；log rotation/truncation cold replay cannot create hot unread。Adapter records are proposals only；Codex/Claude provider outcomes are judged after canonical commit。Error memory routes 99 structured leaves through seven unique-Primary responsibility modules，with two legacy compound records retained only as historical/migration sources；superseded records remain logical history and overdue candidates only warn。The stale RAW-163 main-first current clause was removed in favor of the user-approved RAW-164 all-bead rule，while parent-only opening remains。Affected 11 files pass `457/457`，error-memory/mirror/syntax/typecheck、1871-module build and uTools validator pass。Artifact is `host-6ac8de6597dcf0dd644c / renderer-6e677d084be49c8c7878`；real Host has not loaded RAW-166。See [RAW-166](260810/1155-install-runtime-diagnostics/raw-requirement.md#L1).
- RAW-167 快速任务查看与 Codex 键盘契约修复 is `automated-verified / host-pending`. 核验定位了七个源码级缺陷：`Ctrl+F` 被 Codex 层的 Quick Jump 恒胜抢走、跨进程展开后用单个 `nextTick` 抢 DOM 焦点导致落空、`Math.max(0, findIndex)` 把「无游标」折叠成「游标在第 0 项」、`focusedItem` 的隐式回退让高亮与游标分家、搜索框一刀切吞掉所有按键、`previewBlocked` 把任意输入焦点当阻断、以及命令派发挂在根元素冒泡上导致焦点在 `document.body` 时几乎全部快捷键静默失效。现在派发收敛为单一 `window` capture 入口（仅在事件目标不在根内时补派发，不与子层 `@keydown.stop` 冲突），`focusedKey` 成为唯一键盘游标，焦点落点使用有界渲染帧重试，会话搜索框获得 `codex-search` 输入角色与导航白名单（`codex-composer` 保持完全隔离）。新增 `eypc-companion-quick`（`mainHide`）与 `Ctrl+Alt+K` 进入筛选模式：动态列表前十条编号、`Ctrl+1…9` / `Ctrl+0` 直开并退出模式。同轮追加三项：`Alt` 成为「直接打开」族（`Alt+数字` 不依赖筛选模式、`Alt+F` 是只针对会话行且激活即打开的专项 Quick Jump），编号徽标随之常驻以免形成隐藏快捷键；配置页补上此前只注册动作却无按钮派发的「快速任务查看」「Action 执行工作台」两行，并修复 `completed-unread` 传入非 `cmds` 标签导致「去设置」点了没反应的缺陷。`Ctrl+数字` 由 `codexQuickMode` / `codexDrawerActive` 分流，与 `Alt` 族三者守卫两两互斥。冷启动由 Host 直接激活子窗口，不依赖 Renderer 挂载。配置页另补齐「归档当前任务」行，并把「悬浮球开关」行从 `codex.hotkey.configure`（实际配置的是「直接展开 Codex 卡片」）拆到自己的 `codex.float.toggle.hotkey.configure`，使每行只配置它自己那条全局功能。受影响 9 文件 `288/288` 通过，typecheck、production build、preload 镜像与 uTools validator 全绿。产物身份 `host-663509d5b3e9a508e27d / renderer-4a6e75c942a6c41b7cd8`，状态为 `artifact-ready`；真实全局快捷键、冷启动落点与 Deep Link 打开仍由用户验收。See [RAW-167](260813/1455-companion-quick-task-view/spec.md#L1).
- 2026-08-15 state-source reconciliation is `increment-automated-verified / rebuilt-artifact-ready / documentation-synchronized / rule-evolved / dev-plugin-reload-pending`. Claude `SessionEnd` 现在只有在同一 reducer 已观察到 open Turn 时才形成 stopped；冷启动/生命周期-only 尾事件只记录 lifecycle，不能压制 `completedTurns` 历史。固定语法与 D′ 版本门禁加入当前 Claude App `1.30096.5`。Codex 对 restart 可清除、但运行期长期残留的 Desktop-only Side shadow 增加严格来源法定人数：完整 App Server inventory 明确排除 child，且三次定向 latest-Turn 均为 exact empty，才清理私有 relation/shadow 并恢复 parent terminal；waiting/Plan、App Server live、新证据或不完整库存一律保留。没有引入 TTL、定时完成或正文读取。项目规则 `EYPC-COMPANION-STATE-SOURCE-001` 已锁定同一来源法定人数并把固定语法版本同步为 `1.26832.0 / 1.28929.0 / 1.30096.5`。影响选择的 7 文件 `340/340`、Preload canonical/public 语法与镜像、typecheck、1871-module production/uTools build 通过；artifact 为 `host-931a95f5973c8c7f08e2 / renderer-d238ab7d0c6a67a71a5c`。真实 uTools 仍未加载该 identity。
- 2026-08-16 Codex leftover Plan/question waiting-clear is `increment-automated-verified / documentation-synchronized / rebuild-pending / host-reload-pending`. 用户回复 Plan 或提问后，Desktop runtime 已回到无 waiting flag 的 plain-active，但 `conversationState.requests` 仍可能短暂残留同一请求；旧筛选把任意可见请求并入 waiting，卡片停在「待输入」。现在只在先前已观测到同类等待、且 runtime 从 idle/waiting 转入 plain-active 时清除这些残留；首次 `active + request` 仍待输入，idle 上的 Plan 请求仍覆盖 idle。Canonical/public Preload 已同步；Bridge `146/146`（含该合同）。未跑仓库级 typecheck/build，无新 artifact identity。真实 uTools 重载仍待用户验收。
- RAW-173 expanded-card search chrome is `increment-automated-verified / host-visual-pending`. 额度与列表之间的库存状态整行已取消：过期/失败/`!` 悬停进搜索栏左侧，`最近 N 天的 M 条` 右对齐进搜索框，占位精简为 `别名|任务|项目`。聚焦 Domain+UI `124/124`。真实窄宽度重叠与过期态仍待宿主目视。See [RAW-173](260817/0859-float-search-status-compact/spec.md#L1).
- RAW-175 confirmation speech-bubble is `increment-automated-verified / host-visual-pending`. 点击归档不再插入确认整行；「再次操作确认」立即出现在浮窗自有、带尖头的气泡中，按展开卡夹紧。聚焦 Domain+UI `128/128`。真实上/下与窄卡夹紧仍待宿主目视。See [RAW-175](260817/1618-float-action-hint-popover/spec.md#L1).

## Codex Companion

当前状态修复入口：[Side终态、成员资格与主结束来源仲裁](261013/1946-side-terminal-reconcile/task-card.md)；该任务的历史阶段集中保留在任务卡，当前结论见本页顶部。

- Current cross-source runtime authority: [EyPc V7 global refactor](260824/eypc-v7-global-refactor/spec.md#L1). Companion Task Topology V6 and Codex-specific state documents remain historical foundations in [V6 spec](260823/companion-task-topology-v5/spec.md#L1) and [codex-quota-float](260718/1148-codex-quota-float/spec.md#L1).

The V4–V6 requirement、state、verification and host-gate bullets below are retained historical baselines。Where they name an older Kernel/Package/Actions identity、Renderer/provider task owner、Plan-waiting semantic or host gate，RAW-179 V7 and the user-excluded host boundary above supersede them；their causal、privacy、Goal and Provider-specific safety constraints remain foundations。
- Current requirement: RAW-179 plus retained non-conflicting RAW-116–177 foundations。V7 separates current interaction from Plan artifact，adds atomic clear/tombstones and seven evidence lanes，and makes evidence insufficiency neutral instead of guessing waiting。RAW-161 full inventory remains external-archive authority；RAW-162 Goal status remains the completion boundary when Goal evidence exists；RAW-164 all-bead aggregation、RAW-165 branch authority and RAW-166 bidirectional causal admission remain foundations。Automated verification、development-plugin acceptance and separately authorized real Execute/Claude archive are distinct gates.
- Retained causal invariant, now carried by V7: each root/member branch is reduced independently and all exact members aggregate to one root。A later transport batch cannot make older live、terminal or waiting causally newer。Activity、interaction、unread、plan-artifact and Goal merge independently and derived fields are calculated once。Public order is archived/removed → running → completed-unread → waiting-approval → waiting-input → artifact-only stopped → completed-read → unknown。A new activity epoch crosses the older waiting barrier；only a new interaction instance may wait again。Independent lane revisions and Float applied ACK invariants remain unchanged。
- Handoff/read invariant: every task-open dispatch targets only the parent task。OS/Deep Link acceptance creates a bounded opaque `dispatched` receipt with `confirmsRead=false`；it does not create a Turn read hint。Only a future matching native-visible/target-owner receipt plus exact Turn/read evidence may enter `native-confirmed/applied` or change unread。
- Shortcut cache invariant: non-kill `mainHide` preserves the ready process package、Host current targets and cursor. Hot exact-key actions resolve against the Host target immediately and ignore stale Renderer target fields；only missing Host target/private mapping/cold gap may join a Provider-scoped tasks-only resolution. Renderer focus updates private action context only，and `dispose()` releases only its lease；feature disable、Provider change、kill and process exit retain teardown authority.
- Removed paths: completion presentation delay、provider/local cross-clock ordering、fixed 75ms first-dispatch delay、periodic/manual broad task reconciliation、`taskRefreshSeconds` and historical card-color transient overrides. Targeted corroboration、structural coalescing、phase watchdog and fixed missing-key quarantine remain recovery paths.
- Historical V4 verification baseline: the 2026-08-16 source carried `task-state-v10`、V4 Kernel/package/actions、bidirectional per-branch Turn/event-sequence causality、independent phase/unread/Goal lanes、attention-first all-bead aggregation、Goal-aware completion、parent-only opening、Claude hot unread/known with rotation-safe cold replay、lifecycle-only SessionEnd abstention、Desktop-only Side source-quorum retirement、proposal/final canonical push judgment、Float applied ACK、native recovery、strict Provider mutations，and leftover Plan/question waiting-clear after Desktop runtime resumed plain-active。Its Bridge file was `146/146` with evidence in [historical verify](260810/1155-install-runtime-diagnostics/verify.md#L1)；current V6 implementation/verification and reload boundary are owned by [RAW-176](260823/companion-task-topology-v5/verify.md#L1), not this baseline。
- Gate: reload EyPc only under a separately authorized host task，first confirm the Runtime Identity handshake is `host-loaded`，then validate the first trustworthy Cloud/Claude event and existing topology/causality matrix。For Codex opening，the additional unresolved gate is a native receipt proving visible target、control-owner transition and exact read state；Deep Link dispatch or build identity is insufficient。EyPc must not approve/reject/submit requests or write Codex native state。
- Development-Renderer partial: the project `8092` Float currently renders all observed single-digit counters as circles and preserves one authorized-prefix completed row's classification across filter/tab/focus plus an independent quota refresh. No task was opened or mutated. The AX surface did not expose the newly built Preload identity and macOS locked before the final presentation restore, so Host/open/Plan/hotkey acceptance remains pending rather than inferred from this partial observation.
- Reusable failure routing: [seven validated responsibility modules](../knowledge/error-memory/README.md#L1); fixture contract: [float-bridge mock drift](../knowledge/error-memory/codex-float-bridge-mock-contract-drift.md#L1).

## Claude Code Companion

- Claude-specific authority: [spec](260807/claude-code-companion-authority-reset/spec.md#L1) / [updated plan](260807/claude-code-companion-authority-reset/plan.md#L1) / [research and strict local test route](260807/claude-code-companion-authority-reset/research.md#L1) / [verification](260807/claude-code-companion-authority-reset/verify.md#L1). Cross-source topology、Snapshot、Command and identity are now owned by [RAW-179 V7](260824/eypc-v7-global-refactor/spec.md#L1)；V6 remains a historical foundation.
- Current state: `revision-7 implementation-landed / RAW-160 hidden-host automated-verified / 2026-08-15 lifecycle reconciliation automated-verified / RAW-174 increment-automated-verified / interactive-host-partial`. Claude membership/phase/unread use independent lanes；the process Host owns immediate native Hook/App-log、registered membership and unread fingerprint reads plus 1-second StatWatcher recovery across `background-hidden`，while equal state is a zero-revision no-op and partial metadata JSON retains the verified row。App `1.30096.5` joins `1.26832.0 / 1.28929.0` as an explicitly fixed-grammar state/archive gate。SessionEnd closes only a Turn observed open by the same reducer；cold lifecycle-only SessionEnd cannot create stopped or override completed history。Hook `StopFailure` must not keep a still-working parent Turn as「待继续」；App live running outranks Hook stopped unless Hook proves a newer Prompt。Focused Claude Bridge `74/74`。Real development-plugin running→completed、StopFailure restore and lifecycle sweep behavior still require reload acceptance.
- Verified gates: prior affected Claude regressions (`16/16` files、`343/343` tests)、RAW-024 (`4/4` files、`120/120` tests) and historical RAW-150 automation remain retrieval evidence；RAW-154's exact file-transaction、open preflight、mutation-delta and Controller tests are finalized in the Codex Companion [verify](260718/1148-codex-quota-float/verify.md#L1)。Latest historical local projection has 27 Code rows (0 running / 24 completed / 1 stopped / 2 unknown), 25 from exact App logs；actual uTools LevelDB reads previously passed 30/30 with one native unread membership，and live App quota HTTP 200 yielded exactly 5h + weekly_all + Fable scoped windows with reset。The historical 74-file / 1061-test full ladder remains non-repeatable without a new RAW-018 impact trigger。更新引入（2026-08-10）：真实 D′ canary 已在用户显式授权下执行并通过 —— 生产 Bridge 对真实 App 数据完成单目标 `completed` 会话归档，`outcome=archived`、语义 diff 仅 `isArchived`、权限位与其余 21 键不变、活动库存 14→13、重复调用幂等且文件哈希不变，证据收口于 [reset verify](260807/claude-code-companion-authority-reset/verify.md#L94)。更新引入（2026-08-11）：D-1 成功与幂等提示已明确区分 EyPc 移除和 Claude 原生侧栏未确认，聚焦 `3/3` 文件、`100/100` 测试、Preload 语法/镜像、typecheck、1870-module production build、runtime validator 通过，产物身份为 `host-36616822511986c18f2c / renderer-25da7ef64b81aadc76f8`；D-2 只读核验结论为当前 `unsupported`，因为 D′ 绕过原生 session-manager/`archived` 事件且官方公开入口没有本地 Code 归档。Manual App archive delta、real old-task UI sync、controlled permission/input/response/title/restart、mixed-project filters、final rendered/high-contrast matrix 以及 D′ 在真实 uTools 宿主内经 Float 卡片点击的移除路径仍 pending。
- Decision/archive owner: `DEC-20260807-01..13`, `DEC-20260808-14` and `ARCH-20260807-01..09`/`ARCH-20260808-10` in the current spec. Five directly affected older Claude documents are `archived-linked` at their original paths with this Spec as replacement; no physical migration occurred or is authorized.
- 2026-08-25 版本门扩版：用户报 Claude 任务「已完成/未读」消退特别慢；根因为 App 于 2026-08-21 自更新至 `1.34493.1`（不在白名单）令 app-log 快清车道 fail closed，未读回落到 App 约每分钟一次的 LevelDB 刷盘栅格（诊断日志实测推送锁在每分钟 :16、间隔 59.7–60.3s）。对 `1.34493.1` 完成隐私边界内八类行式锚定核验（无漂移；唯一近似行为非 local 的 `session_*` id，按设计拒收）后，`SUPPORTED_APP_VERSIONS` 加入该版本（canonical `preload/claude/app-state.cjs` + 镜像同步）。聚焦 `3` 文件 `88/88` 测试、`validate:mirrors 73 对` 通过；真实宿主 focused 快清 ≤1s 恢复仍需插件重载验收（dev-plugin-reload-pending）。决策边界与退出条件（若官方提供直接通道则整条日志车道退役）记录于 [ARCHITECTURE](../knowledge/ARCHITECTURE.md#L203) 与 [error-memory](../knowledge/error-memory/claude-unread-decay-blocked-by-version-gate-and-minute-flush.md#L1)。

## Other Active Deliveries

- Window Jump: [WJ-22 spec](260724/1527-window-jump-workbench/spec.md#L1) / [RAW-208 unique-app rebind](260904/window-unique-app-rebind/spec.md#L1) / [RAW-213 tab auto-load](260905/window-tab-auto-refresh/spec.md#L1). WJ-22 keeps exact root identity as `PID+CGWindowID/HWND`. RAW-208 allows in-place locator replacement when that app has one persisted instance record and one live root, including when the old-instance probe is `indeterminate`. Matching is application identity, not window title; a still-live old instance, two live roots, two persisted records, or a different app stay manual. RAW-213 auto-loads the observable list once per process session on Tab enter or plugin remount; same-session re-entry does not rescan. 2026-09-04 host-verified: unique ego lite rebound; Edge ChatGPT tab does not bind to native ChatGPT. Bridge `wj22-native-instance-space-cache`. Focused window tests `233/233`; production/uTools build `2026/09/04 16:01:04`.
- File Favorites: [current increment spec](260806/1120-favorite-quick-open-runners-slots/spec.md#L1) / [original workbench traceability](260711/1452-file-favorites-workbench/requirements-traceability.md#L1). 2026-08-06 状态 `automated-verified / host-pending`：按平台信任的结构化运行器、10 个 `mainHide` 文件槽、跨分组快速搜索、30 天半衰期学习、`Ctrl+1…0` 结果/抽屉分层和完整页槽位/学习管理已完成。收藏聚焦 `91/91`，新增 Runtime `4/4`，typecheck、production build、preload prepare 与 uTools validation 通过；当前并行工作树完整 Vitest 为 `1124/1127`，两项失败来自非收藏 Claude hook 监听，另一项 MQTT Runtime 超时已在干净 `HEAD 28e5db6` 复现。macOS/Windows/Linux 真实默认打开、后台/终端脚本、全局快捷键、重启与平台绑定仍为宿主门禁；固定角独立窗口是第二阶段，未实现。2026-08-07 独立复核 [review](260806/1120-favorite-quick-open-runners-slots/review.md#L1)：需求↔实现逐条取证，无 P0/P1；复跑 8 个 validator 得 `256/257`，唯一失败的 MQTT 巨型用例以 30s timeout 单跑 passed（5.43s，阈值问题）。三处口径差（同平台槽位互斥、只在当前平台配置、学习以宿主受理计数）已回填合同/PRD/用户说明；MQTT 用例阈值明确不归属本增量、暂停并交 MQTT owner。2026-08-07 后继增量 [收藏运行控制台、逐项同步与动态参数](260807/1740-favorite-runner-console-sync-and-args/spec.md#L1) 已批准但**未实现**：插件内终端 UI 已明确否决。**同日落地**：重命名不掉信任（指纹条件纳入 `name` + 旧指纹原地升级）、后台运行 run log 自动采集（fd 重定向、2MB/40 份/60 条上界、目录不可写时只丢日志不丢运行）、运行器选填声明日志路径（占位符展开 + 绝对路径校验，从不创建/执行）、退出码贯通（`已启动 ≠ 成功`，非 0 退出独立措辞与红色态，系统终端明说退出码不可得）。证据：`tests/domain|ui|integration|platform|unit` `66 files / 818 tests`、`action.test.ts` `167/167`、`pnpm run build` 全链通过（typecheck 0 error + uTools validation）、preload 镜像一致；宿主验收未跑。2026-08-08 追加落地：声明式动态参数 `{ask:名称[=默认值]}`（只允许在参数里、取值不二次展开、信任绑声明不绑取值、取消不运行、槽位触发先显示窗口），证据为 `66 files / 822 tests`、`action.test.ts` `168/168` 与 `pnpm run build` 全链通过。**仍未实现**：逐项同步（信任状态永不同步）、L3 自适应日志推测；搜索与使用学习经裁决维持现状不改，系统终端降为逃生舱使 Linux 适配器风险降为常规验收项。该增量未落地前，用户说明与架构文档一律不得按其宣称行为已交付。
- Cross-tab command panels: [spec](260713/0834-cross-tab-responsive-command-panels/spec.md#L1) / [verify](260713/0834-cross-tab-responsive-command-panels/verify.md#L1). Shared panels/tooltips and responsive browser matrix are accepted; real host file actions remain pending.
- Global operation tooltip: [spec](260730/2050-global-operation-tooltip-polish/spec.md#L1). All 271 current main-app native buttons have a static name source (including MQTT tooltip helpers); the shared layer now owns title-chord normalization, descriptions, disabled reasons, dynamic refresh and lifecycle cleanup, and suppresses the competing Codex main-page pseudo-tip. Float remains child-owned; development acceptance is user-owned.
- Quick Jump: [spec](260718/0947-quick-jump-center-overlay/spec.md#L1). Target-center overlay automated/browser acceptance is retained; real uTools visual smoke remains pending.
- MQTT: [current sync](2606231645-eypc-mqtt-websocket-tab/06-sync-doc.md#L1); multi-select merged JSON export: [spec](260730/1016-mqtt-multi-export/spec.md#L1); tooltip/shortcut identifiability polish: [spec](260730/1044-mqtt-tooltip-shortcut-polish/spec.md#L1) / [verify](260730/1044-mqtt-tooltip-shortcut-polish/verify.md#L1), now wired through product `data-operation-*` tips; development acceptance user-owned after reload hover check.
- Settings help: [raw requirement](260729/1135-settings-feature-help/raw-requirement.md#L1); `EYPC-FEATURE-HELP-001` coverage remains active.
- Cursor Agent Companion (2026-08-18): [raw](260818/1335-cursor-companion-feasibility/raw-requirement.md#L1) / [spec](260818/1335-cursor-companion-feasibility/spec.md#L1). Status `research-verified / phase-3-implemented / shortcut-bridge-automated-verified / host-test-not-requested`. 冷库存 + hook 通道已落地；**2026-08-21**：uTools Node 16 无 `node:sqlite`；库存已改为系统 `sqlite3` 白名单只读（需重载插件）。同日跳转翻为 `live-verified`：官方 `agent?id=<composerId>` deeplink 实测切到目标本地对话（Cursor 3.17.8），`preload/cursor/open.cjs` 按 Claude `dispatched` 合同落地。同日归档统一为状态门禁（进行中阻断、待继续/已完成放行、unknown 暂缓，对所有 Provider 一致）：Claude 拆除版本白名单硬闸（本机已升 1.34493.1，保留结构化重验），Cursor 落地 `preload/cursor/archive.cjs` 单行翻转 App 自己的 `isArchived` 对（桥 v5），见 [error-memory](../knowledge/error-memory/provider-version-whitelist-must-not-gate-generic-capability.md#L1)。`companion-navigation-v4` 首轮虽已补 Kernel/Controller 辅助候选，旧宿主仍因生产 preload 暴露层漏转发而只循环 Codex/Claude；D-1 已补转发、将能力纳入严格兼容门禁，并以生产 preload bridge 覆盖发布→Cursor cycle 派发。聚焦 `311/311`、typecheck、1872-module build、uTools validator 与 58 对镜像通过，产物 `host-90b803b87d0962728d5c / renderer-7fd8a53c95d084b6aa77`。用户明确规定 EyPc 真实插件/宿主测试仅在当前任务主动直接要求时执行；本轮不运行、也不保留默认宿主验收待办，见 [error-memory](../knowledge/error-memory/new-companion-source-must-register-with-navigation-authority.md#L1)。主题层新增 `--codex-quota-cursor` 归属色（紫蓝、实心药丸标记），与 Codex/Claude 三向色距 >60°。Does not change the current Codex/Claude Companion contract.
- Shortcut selector readiness (2026-08-21): [raw](260821/2045-shortcut-selector-readiness/raw-requirement.md#L1) / [spec](260821/2045-shortcut-selector-readiness/spec.md#L1). Status `automated-verified / host-pending`. 运行诊断证实 20:14–20:27 五次静默快捷入口被 Kernel 消费后没有任何导航轨迹：`complete` 但 `verifying` 的进程包把上一/下一与待输入入口推进 5 秒两端冷读，失败只剩系统通知。Kernel 选择器改按完整包直接派发；预检开始/接受/失败、空候选退出、入口 feature code 进诊断；`canonical-mismatch-repair` 的 `warn` 级别修正并加 30 秒每 provider 冷却。聚焦 `66/66`、`45/45` 与 bridge 套件通过，production build 重生成 `dist/`；真实宿主需重载插件后验收。**2026-08-22 再核验**：宿主仍运行 21:41 旧包（`host-2cb135f5…`），`dist/` 新包未装入；今日上一个派发成功但 `cycleCount=1`（仅 running Claude 会话，合同层级行为）；`task-next` 从未到达插件；6 月 Codex 任务 Desktop 提议 waiting-input 702 次被 Kernel 维持 completed，待用户确认实况，见 [raw](260821/2045-shortcut-selector-readiness/raw-requirement.md#L1)。

### Historical Claude-related delivery evidence

- Retrieval index only: [feasibility](260805/1130-claude-companion-feasibility/spec.md#L1), [provider](260805/1150-claude-companion-provider/spec.md#L1), [quota row](260805/2051-float-quota-single-line/spec.md#L1), [status visibility](260806/1046-claude-quota-status-visibility/spec.md#L1), [desktop provider](260806/1130-claude-desktop-provider/spec.md#L1), [registration](260806/2115-claude-registration-visibility/spec.md#L1), [N-window quota](260806/2210-claude-quota-all-windows/spec.md#L1), [old open](260806/2147-claude-open-in-desktop-app/verify.md#L1) and [old unread](260806/2147-claude-open-in-desktop-app/unread-authority.md#L1).
- Reusable Hook registration, presentation and N-window domain evidence may be carried forward only through the new plan. Mixed session-family, `resume/import`, byte-scan unread and latest-event conclusions are `ARCH-20260807-01..04` and are not current requirements or acceptance evidence.

## Active Process Index

Claude 的唯一当前行是下表首行；其余 Claude 行保留为历史检索入口，不是并行当前合同。

| Concern | Authority | Verification |
| --- | --- | --- |
| Codex Tab boundary optimization / global current truth | [spec](260823/codex-tab-boundary-optimization/spec.md#L1) / [global truth](PRODUCT_REQUIREMENTS.md#L1) / [source catalog](source-anchors/README.md#L1) | C-1～C-4 integrated；unique owner and deterministic freshness gate current；native Mirasim/Codex receipt not available |
| Claude Code Companion authority reset | [spec](260807/claude-code-companion-authority-reset/spec.md#L1) / [plan](260807/claude-code-companion-authority-reset/plan.md#L1) / [research](260807/claude-code-companion-authority-reset/research.md#L1) | [Implementation landed; automated + quota host verified; interactive UI matrix partial](260807/claude-code-companion-authority-reset/verify.md#L1) |
| Codex quota/task companion | [spec](260718/1148-codex-quota-float/spec.md#L1) | [verify](260718/1148-codex-quota-float/verify.md#L1) |
| Companion quick task view and Codex keyboard contract | [raw](260813/1455-companion-quick-task-view/raw-requirement.md#L1) / [spec](260813/1455-companion-quick-task-view/spec.md#L1) | Spec-owned; `automated-verified / host-pending` |
| Window jump and stable slots | [spec](260724/1527-window-jump-workbench/spec.md#L1) / [RAW-208](260904/window-unique-app-rebind/spec.md#L1) | [verify](260724/1527-window-jump-workbench/verify.md#L1)；2026-09-04 unique-rebind `host-verified` `233/233` |
| Settings feature help | [raw](260729/1135-settings-feature-help/raw-requirement.md#L1) | [verify](260729/1135-settings-feature-help/verify.md#L1) |
| Quick Jump overlay | [spec](260718/0947-quick-jump-center-overlay/spec.md#L1) | Spec-owned |
| Cross-tab panels | [spec](260713/0834-cross-tab-responsive-command-panels/spec.md#L1) | [verify](260713/0834-cross-tab-responsive-command-panels/verify.md#L1) |
| Global operation tooltip | [spec](260730/2050-global-operation-tooltip-polish/spec.md#L1) | User-owned acceptance |
| File favorites | [traceability](260711/1452-file-favorites-workbench/requirements-traceability.md#L1) | Task-owned |
| MQTT workbench | [sync](2606231645-eypc-mqtt-websocket-tab/06-sync-doc.md#L1) / [multi-export](260730/1016-mqtt-multi-export/spec.md#L1) / [tooltip polish](260730/1044-mqtt-tooltip-shortcut-polish/spec.md#L1) | User-owned acceptance |
| Historical Claude deliveries | [retrieval index above](#historical-claude-related-delivery-evidence) | Superseded/partial evidence; not current acceptance |
| Shortcut selector readiness | [spec](260821/2045-shortcut-selector-readiness/spec.md#L1) / [raw](260821/2045-shortcut-selector-readiness/raw-requirement.md#L1) | Complete-package selector dispatch plus silent-exit diagnostics; focused suites and build pass, real-host shortcut acceptance pending after plugin reload |
| Cursor Agent Companion | [spec](260818/1335-cursor-companion-feasibility/spec.md#L1) / [raw](260818/1335-cursor-companion-feasibility/raw-requirement.md#L1) | Phase 3 jump implemented via official `agent?id` deeplink (`dispatched`, verified on 3.17.8); archive is status-gated and mirrors Cursor's own `isArchived`; navigation v4 production bridge forwarding and strict capability gate are automated-verified (`311/311`, build/mirrors pass), real-host Cursor shortcut dispatch pending after reload; dedicated Cursor ownership tone; hook opt-in; Cloud Agent excluded; not current Codex/Claude contract |

### 当前工作树

<!-- worktree-control-observations:start -->
| 任务与主目录记录 | 进度 / 保留 | 核心规划 | 下一步 / 恢复条件 | 标记 |
| --- | --- | --- | --- | --- |
| [261120-eypc-float-card-compact](../../docs/worktree-control/261120-eypc-float-card-compact.md) | local-main-ready / active | 页签顶格，额度与首组标题同排，最后 30 分钟读分钟 | 从主检出产物接入 uTools 并手测外观及交互；手测反馈后在功能工作树继续 | `ace43c208b7ff2fe` |
| [261120-eypc-shortcut-optimization](../../docs/worktree-control/261120-eypc-shortcut-optimization.md) | local-main-ready / active | 分来源发布跳转缓存，复核轮次与派发，收敛主窗、浮窗和 Runner 键位 | 从主检出产物接入 uTools；核对同版加载、连续按键、实际窗口到达和原生清读 | `9833786ee842fa8e` |

[Git、规划摘要与缓存引用记录](../../docs/worktree-control/index.json#L1)
<!-- worktree-control-observations:end -->

### 悬浮卡片紧凑化 Worktree

- 独立分支 `codex/261120-eypc-float-card-compact` 基于 `main@81bf91b`。展示改动和验收进度见[工作树合入索引](../../WORKTREE_TASKS.md#L1)。

### 已关闭工作树：260829-completed-unread-pin-sequence

- 清理结果（2026-08-30 20:29:30 +08:00）：源工作树与临时集成工作树均已移除，两条本地分支保留；原任务远端分支仍为 `129b5f68bb64`。生成身份已独立备份，恢复边界与核验见 [任务收尾记录](260829/companion-pinned-collapse-plan-input/spec.md#L180)。
- 下方受管表是源工作树移除前的最后一次门禁快照，其中 `clean` 和待执行清理动作仅描述该历史时点，不表示目录仍在或需要再次清理；实际清理结果以上述记录及 Git 登记为准。

<!-- worktree-task-index:260829-completed-unread-pin-sequence:start -->
| Task ID | Repository | Child Branch | Detail | Source Head | Target Head | Worktree | Milestone | Merge | Push | Marker | State At | Next Action |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `260829-completed-unread-pin-sequence` | `eypc` | `codex/260829-completed-unread-pin-sequence` | [task owner](260829/companion-pinned-collapse-plan-input/spec.md#L1) | `129b5f68bb64` | `main@b560cf52626b` | clean | complete | integrated 5/5 | observed-upstream-contained | `6585517e853c` | `2026-08-30T12:28:50Z` | execute only the separately authorized exact removal commands |
<!-- worktree-task-index:260829-completed-unread-pin-sequence:end -->
