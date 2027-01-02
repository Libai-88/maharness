# maharness 全系统深度审核报告（v0.23.2，2027-01-01）

> 审核对象：`D:\DEEPSEEK\maharness`（分支 `maharness`，代码线 `b54b8c4c` / 发布提交 `c8332a51` / 文档提交 `914f1f2e`，Latest `v0.23.2`）
> 审核性质：只读代码、文档、测试与发布证据审计；本报告只如实给结论，不用愿景代替证据。

## 0. 先说结论（不夸大）

**当前 maharness 的核心机制完整度、可信执行闭环与工程门禁，已经达到“单机本地 Agent Harness 前沿梯队”；但还不能诚实盖章“比任何一个开源项目都简约强大”。**

更准确的定位是：

- **强项很硬**：内核边界与插件热回滚、只读并行 + 写串行工具账本、断点/检查点/副作用重放保护、Windows L1 Job Object / L2 Low MIC 原生沙箱、Code-Mode QuickJS 隔离编排、MCP/ACP/技能供应链安全、统一权限与审计、备份恢复、桌面端自动发布与 SLSA 证明。这些不是“功能列表”，而是有门禁、有对抗测试、有实机/远端验证的机制资产。
- **距离“任何开源项目都比不过”的真实差距**：一是**简约债务**仍在（80 个复杂度超标文件、若干 800–1,500 行巨石）；二是**系统性艺术设计尚未收口**（12 个功能主题 CSS 共 11,415 行，与“`index.css` 唯一真源”的文档直接冲突；视觉回归基线只有 2 条且默认不跑）；三是**“最强”还缺外部同口径横评**（在线 SWE-bench 6/12 是金标可运行子集，多供应商真实端点矩阵证据窄，桌面安装包 154–170MB 的体积也谈不上领先的“简约”）。
- **审核结论等级**：核心机制 **A-（前沿且可用）**；稳定性/工程治理 **A-（门禁强、历史故障有闭环）**；架构简约度 **B（方向对、存量债仍重）**；系统性艺术设计 **B（审美方向鲜明、系统一致性未收口）**；综合不能给“绝对第一”，但可以明确说：**在“单机、自包含、本地执行闭环 + 可审计工程体系”这一细分赛道，已经具备与头部开源项目正面比较的资格，下一步要把简约度、艺术一致性和外部实证补齐。**

## 1. 审核范围与方法

- 范围：`kernel/`、`core/`、`server/`、`plugins/`、`ui/src/`、`sdk/`、`evals/`、`desktop/`、`.github/workflows/`、`.release/`、`plan/` 与 `web-agent/docs/`。
- 方法：① 跑当前门禁与审计脚本；② 读取框架宪章、架构、UI 视觉语言、路线图与最近纠错日志；③ 抽样核对真实源码与测试落点；④ 查当前 GitHub Release / CI 证据。
- 说明：本报告新增了结构化审核结论，但不改动任何功能代码；审核中产生的判断均为可复核的工程判断，不是对第三方项目的商业评测。

## 2. 量化基线（审核当日实测）

| 指标 | 实测值 | 判读 |
| --- | --- | --- |
| `kernel/` | 72 文件 / 14,246 行 | 机制与契约集中，但 `types.ts` 970、`cache.ts` 934、`skillsSync.ts` 812、`plugin-loader.ts` 783、`trace.ts` 660 行 |
| `core/` | 345 文件 / 54,525 行 | `core/chat` 约 13.9k 行；`memory` 6.3k、`document` 5.7k、`mcp` 4.1k |
| `server/` | 316 文件 / 46,854 行 | `routes` 10.7k、`store` 6.2k、`run` 2.1k；另有 `automations.ts` 1,476、`experience.ts` 1,234 等顶层巨石 |
| `ui/src/` | 681 文件 / 73,178 行 | 功能覆盖完整；主题 CSS 高度分散（见第 5 节） |
| `plugins/` | 5 文件 / 1,030 行 | 已收窄；`plugin-api` 公共面 6 模块 / 8 导出语句，legacy `plugin-sdk` importer = 0 |
| 公共边界 | `core-sdk` 6 域入口；`core` 依赖 `core-sdk` 23 文件；路由意图正则 0；已下线领域引用 0 | 架构纪律执行到位；`organization_*` 17 张表为惰性兼容遗留 |
| 复杂度门禁 | 扫描 1,472 文件，**基线超标 80 个**；阈值 文件 400 行 / 函数 60 行 / 圈复杂 15 / 导出 12 | 只降不升已生效，但 80 个存量债仍是“简约”最大扣分项 |
| 静态门禁 | `npm run preflight` **9/9 通过，39.5s**（typecheck×2、Biome、威胁模型、边界 7/7、契约 1375+131 行一致、doc-facts 6+9、框架宪章、复杂度） | 提交前门禁可信，确实能拦住跨层/契约/格式回归 |
| 后端测试 | 全量 **2801 例 / 2800 pass / 0 fail / 1 skipped**（304.9s）；安全专项 **422/422**（54.3s） | 主干回归覆盖强；安全测试实跑通过 |
| 前端测试 | UI Vitest **82 文件 / 347 例**（29.1s）；Playwright **332 passed**（最近 CI 实测，约 10 分钟） | 交互层有实机门禁；但全量 E2E 串行耗时偏长 |
| 前端包体 | 最大 chunk **149.03 KB / 153.59 KB（97.0%）**；入口 **374.31 / 416.83 KB（89.8%）**；全部 JS **1505.31 / 1558.72 KB（96.6%）**；原始 6423.70 KB | 预算门禁通过，但余量已很薄，新功能容易顶线 |
| 桌面发布 | `v0.23.2` Latest；11 项资产；setup **154,121,105 B**、zip **169,733,154 B**；10/10 资产 SHA-256 一致且 SLSA 证明通过 | 自动构建/校验链完整；“体积简约”不算优势 |
| 外部基准 | SWE-bench 金标可运行 12 题 **6/12（50%）**；最小测试子集硬门禁、定向 29/29、preflight 9/9 | 有真实硬证据，但只覆盖单一本地模型路由组，不等于“全网任意模型第一” |

## 3. 全系统板块审核清单

> 评级：**A-** 前沿可用、可对外主打；**B+** 成熟但有明确边界；**B** 方向正确但有结构性缺口；**P1/P2** 为建议处理优先级（P0 = 阻断发布/安全，本轮无 P0）。

| # | 板块 | 评级 | 已核实的前沿/稳定性资产 | 审核发现的缺口 | 优先级 |
| --- | --- | --- | --- | --- | --- |
| 1 | 内核与插件契约 | A- | 分层边界 7/7；`plugin-api` 6 模块；`core-sdk` 6 域入口；`coreSdkImporters` 23；legacy 0；插件事务热重载/回滚/EffectScope/进程宿主/快照内容寻址 | 80 个复杂度基线超标文件；`kernel/cache.ts` 934 行/单函数 114 行/复杂度 38；`skillsSync.ts` 812；`plugin-loader.ts` 783；`types.ts` 970 行/60 导出（纯类型块本身合法，但接口面偏宽） | P1/P2 |
| 2 | Agent Loop / 工具执行 | A- | 只读工具最多 4 并行、写/审批/外部副作用串行；7 例并行对抗矩阵；账本顺序、abort、超时、预算、工具版本冻结；Code-Mode QuickJS WASM 沙箱 + 统一工具闸门 | `core/chat/tool-executor.ts` 250 行、单函数 145 行、圈复杂度 **69**（阈值的 4.6 倍）；`core/chat` 总规模 13.9k 行，是所有模块最高 | P1 |
| 3 | 上下文 / 缓存 / 模型兼容 | A- | 稳定前缀、EphemeralTail、压缩事实锚点与 14 场景回归；L1/L2/L3 缓存与缓存账本；供应商兼容矩阵、429/5xx 退避观测；模型工具能力真值探测 | 线上实证集中在本地 MAGPIE 网关与 `group/never-stuck`；对 OpenAI / Anthropic / 其他真实供应商的在线多模型矩阵证据仍窄；缓存真实供应商命中率缺少本轮外部回归证据 | P1/P2 |
| 4 | Run 持久化 / 恢复 / 审批 | A | SQLite WAL + 不可变迁移 + 单写者队列；事件 journal、断点、检查点、工具结果账本、副作用账本；`pending` 未知副作用禁止自动重放；备份/恢复/校验链；schema v30 | 17 张已下线 `organization_*` 表保留为兼容债务（不 drop，已声明）；`server/index.ts` 812 行、单函数 426 行/复杂度 49，启动装配仍是巨石 | P2 |
| 5 | Windows OS 沙箱与命令执行 | A- | `sandbox-helper.exe` 零第三方 Go 依赖；L1 Job Object 硬限额（内存/进程数/CPU 时间/CPU 速率）+ 环境密钥剥离；L2 Low MIC 低完整性 + 可写目录 DACL/标签精确恢复；挂起创建→入 Job→降权→放行零未受控窗口；父死回收；Defender 真实扫描无威胁；stdout 首行 159ms | 仅 Windows 一等公民；生产级受信任 Authenticode 代码签名未完成（当前是开发自签 `UnknownError`）；Linux/macOS 无同等 OS 级沙箱声明 | P1/P2 |
| 6 | MCP / 插件 / 技能 / 生态互操作 | A- | MCP stdio/http、OAuth、工具级策略继承、诊断、重连监督、Prompt allowlist；技能 17 条静态风险规则 + Ed25519 树签名；ACP stdio JSON-RPC 服务端/客户端互验；Claude `.claude` 导入器（hooks 默认不自动执行）；插件包/锁/校验 | 插件进程的 OS 级硬资源配额仍是边界声明（L1/L2 沙箱主要覆盖命令执行）；更细粒度依赖拓扑可视化、跨平台桌面分发未做（可接受） | P2 |
| 7 | 记忆 / 规则 / 黑板 | B+ | 事实/记忆块/向量/评分；LLM 抽取/晋升/遗忘队列；否定/反义/数值冲突预检；本地 OpenAI 兼容 embedding + SecretVault 托管；规则命中审计/精简建议；黑板 TTL 与 LWW/merge/keep-both | 记忆质量评估依赖本地模型/embedding 配置，离线公开基准规模有限；跨工作区长时记忆漂移仍需要持续回归 | P2 |
| 8 | 内置工具生态（搜索 / 浏览器 / LSP / 文档 / OCR / 学术） | A- | 搜索去重评分、站点限速、缓存、多源核验；浏览器 23 工具 + 网络 mock/trace/video 证据；LSP definition/references/symbols/rename/callHierarchy + 多语言握手；文档/OCR/学术离线样本与来源去重 | OCR 依赖外部引擎；复杂 Word 结构和质量评分仍有边界；Playwright/Chromium、部分 OCR 资产属于可选外部依赖 | P2 |
| 9 | 会话 / CodingSession / 工作台 / 自动化 | A- | 消息级 fork（through/before）+ 谱系 + 版本切换 + 含图 ZIP/PNG 导出；worktree 隔离、轮次 diff/回滚、人工冲突解决；任务 `blockedBy` 无环/阻塞保护/批量模板；自动化 IANA 时区/DST、静默抑制/升级/通知渠道 SSRF/Vault | 归档项目的依赖浏览仍可打磨（原 P2）；自动化与工作台边界使用共享 `automations.ts` 巨石；未发现阻断级缺陷 | P2 |
| 10 | 安全 / 权限 / 审计 | A- | 422 安全测试；威胁模型 24 引用文件有效；loopback/Origin/mutation token/SSRF/路径边界；统一权限中心 8 视图；审计 JSON/CSV（BOM、RFC4180、公式注入防护）；SecretVault 轮换/吊销/使用追溯 | 桌面端与 helper 对外发布缺少受信任代码签名；更新器当前依赖 GitHub Release HTTPS + SHA-256，未做独立发布签名校验；本地安装信任链尚未产品化 | P1 |
| 11 | 可观测 / 成本 / OTel | A- | 模型调用账本、Trace、工具延迟/失败率/成本画像；OTLP 批处理背压、429 Retry-After、确定性采样、掩码；供应商退避观测；子代理成本账本；缓存归因 | OTel 外部真实 collector 的长期稳定性/高负载压测证据仍以单测+本地为主；仪表盘可定制化属于后续产品层 | P2 |
| 12 | Evals / 外部实证 | A- | `eval:ci` 回放、selftest 90/90、验收任务包；SWE-bench 金标 12 题 6/12；最小测试子集硬命令门禁；同模型 A/B 与脚手架消融宪章；样本/回执/指纹分离 | 在线只覆盖单一模型路由组；6/12 是子集结果，不能推导为“全面第一”；缺与主流开源 Agent 在同一公开基准上的同口径横向对照表 | P1 |
| 13 | UI/UX 功能与前端稳定 | A- | 58 个 E2E 规格 / 332 用例；82 个 Vitest 文件 / 347 用例；390/768/1024/1440 响应式；虚拟滚动、消息分页、跨年时间修复；20 个文件含 axe 检查；312 处 aria-label | 全量 E2E 串行约 10 分钟；近期两次失败分别为跨年日期假设与加载中按钮竞态，说明测试夹具对真实时钟/异步态仍敏感；2 个像素截图断言默认不执行 | P1/P2 |
| 14 | 艺术性与系统性视觉设计 | B | 明确的“暖纸白瓷 / 墨面”品牌叙事；Geist + Instrument Serif + 楷体点缀；品牌 Mark/Wordmark/Stroke 自绘资产；CSS/JS 共用 motion 时长与贝塞尔；12 份主题样式均覆盖 `prefers-reduced-motion`；未发现 purple/violet | 设计规范与代码事实多处冲突：规范称 `--radius=0.875rem` 实际 0.75rem、称“只改 index.css”实际 12 个 `*-theme.css` 合计 11,415 行；32 处任意值 `shadow-[...]`、多处 `rounded-[18px]` 绕过语义令牌；规范仍写 125 个 E2E / 1,529 测试（实际 332 / 2801）；缺失自动化的设计令牌/任意值 lint 与系统级视觉回归基线 | P1 |
| 15 | 桌面端 / 构建 / 发布 | A- | Tauri 2 Rust 壳 + Node/TS sidecar；托盘/休眠恢复/NSIS/自动更新/唯一构建入口；v0.23.2 自动产出 11 项资产；10/10 SHA-256 + SLSA 证明独立验证通过 | 安装包 154MB / 便携包 170MB，主要来自 Node 运行时和可选重依赖，体积不是“简约”优势；生产代码签名与 SmartScreen 信任未完成；更新器未独立校验发布签名 | P1 |
| 16 | 工程质量 / 文档 / 治理 | B+ | preflight 9/9；契约单一来源；doc-facts 6+9；框架宪章边界；CI/E2E/CodeQL/Release 自动闭环；v0.23.2 发布 SHA/attestation 校验通过；规划日志与纠错记录详尽 | 复杂度基线允许 80 个存量超标文件继续存在；`server/` 顶层 38 个文件仍在四层架构目录之外（含 automations/experience 巨石）；`UI-VISUAL-LANGUAGE.md` 没有被 doc-facts 覆盖，已发生明显漂移 | P1/P2 |

## 4. 底层核心“简约且强大”专项清单

### 4.1 已经很强的部分（不要为了极简拆掉）

1. **统一契约与边界**：`contracts/api.ts` 单一类型源，CI 字节比对；kernel/core/server 分层测试 7/7；插件只经 `plugin-api`，core 只经 `core-sdk`，legacy importer 0。这是很多开源 Agent 项目的薄弱点，maharness 做得更严格。
2. **可信执行内核**：工具契约包含 sideEffect/contentTrust/timeout/outputSchema；审批、取消、预算、副作用账本、检查点、恢复、未知副作用不重放是一整套闭环，而不是零散功能。
3. **插件生命周期**：manifest/权限/版本锁/事务性热重载/失败回滚/EffectScope/进程宿主/内容寻址快照组合完整，达到“真插件化”而不是目录级插件。
4. **原生执行底座**：Windows L1 Job Object + L2 Low MIC 的“先入 Job 再降权后放行”是实打实的 OS 级工程，不是 JS 层伪沙箱；且有真实 Defender 扫描和 36 例沙箱专项回归。
5. **评测诚实度**：SWE-bench 采用金标可运行子集、硬命令门禁和真实 FAIL_TO_PASS，不靠放宽题面虚报；A/B 与消融宪章明确 `infra_blocked` 一票否决。

### 4.2 简约度的主要失分项（按修整价值排序）

| 编号 | 位置 | 实测债务 | 风险 | 建议 |
| --- | --- | --- | --- | --- |
| S1 | `server/index.ts` | 812 行；单函数 426 行；复杂度 49 | 启动/路由/生命周期耦在一处，任何新路由继续加都会放大冲突 | 拆为 bootstrap / middleware / route mounting / shutdown 四段，主函数压到 ≤60 行 |
| S2 | `core/chat/tool-executor.ts` | 250 行；145 行函数；复杂度 69 | 工具执行是最高风险热路径，复杂度太高会使审批/取消/账本顺序回归难定位 | 拆为 preflight/approval/execute/ledger 四个状态处理器，保留单测矩阵 |
| S3 | `server/automations.ts` / `server/experience.ts` | 1,476 / 1,234 行，仍在 `server/` 顶层而非四层目录 | 架构文档描述的四层结构未覆盖这些域，长期漂移 | 按 `usecases` + `store` 迁移公开服务，先加委托薄壳保证兼容 |
| S4 | `kernel/cache.ts` / `skillsSync.ts` / `plugin-loader.ts` | 934 / 812 / 783 行；cache 单函数 114 行、复杂度 38；trace 660 行/复杂度 56 | 内核机制变复杂后单测维护成本上升 | 以“缓存解析 / 缓存账本 / 异步同步 / 加载阶段机”拆子模块，不改公共导出 |
| S5 | `kernel/types.ts` | 970 行 / 60 导出 | 大量纯类型本身合法，但一个文件承担过多域契约，阅读和变更边界不清 | 按 loop/tool/plugin/context/run 域做 `export *` 聚合，保持 `plugin-api` 不变 |
| S6 | 复杂度门禁 | 80 个基线超标文件，阈值 400/60/15/12 | 门禁只防新增，不自动产生“简约” | 下轮以季度预算把基线降到 ≤50，并把 CSS 纳入样式预算/令牌门禁 |
| S7 | `server/` 顶层文件 | 38 个顶层 `.ts`，包含 300–1,500 行服务文件 | 新代码不知道该放四层还是顶层；认知负担大 | 制定目录归属表，新增文件默认禁止放 `server/` 顶层 |
| S8 | 包体/依赖 | 后端运行时依赖 23 个；UI 30 个；桌面 154–170MB；前端总 JS 包体预算用掉 96.6% | 体积和首次加载不是“极简”招牌，重依赖（onnx/office/playwright）全量进桌面包 | 可选能力拆按需下载/独立组件包；前端做路由级 chunk 瘦身并恢复预算余量 |

## 5. 系统性艺术设计专项清单

### 5.1 做得好的艺术资产

- **品牌叙事统一**：`UI-VISUAL-LANGUAGE.md` 提出“暖纸白瓷 / 墨色玻璃”，实际 `index.css` 与 `BrandMark/Wordmark/Stroke` 有独立品牌记忆点，不是通用组件库换皮。
- **字体层级有主张**：Geist Variable 正文 + Instrument Serif 展示衬线 + 楷体 `--font-hand` 作为克制点缀，排版身份清晰；`tnum` 等宽数字用于目录/时间，有编辑设计意识。
- **动效有节奏系统**：CSS `--motion-fast/base/slow` 与 `motion/tokens.ts` 的 `DURATION/EASE_SNAPPY/EASE_GLIDE` 对齐；统一使用高阻尼弹簧，避免弹性过冲。
- **无障碍动效降级做得到位**：每个 `*-theme.css` 与 `composer-run-beam` 等都有 `prefers-reduced-motion` 分支；抽检未见 purple/violet，品牌色克制。
- **响应式与真实页面验收**：390/768/1024/1440 视口、明暗主题、156 张过程截图（作为证据产物）、20 个 axe 检查文件，说明体验不是只看桌面 1440 截图。

### 5.2 系统性艺术设计的问题清单

| 编号 | 问题 | 证据 | 影响 | 建议 |
| --- | --- | --- | --- | --- |
| A1 | “单一真源”名不副实 | `UI-VISUAL-LANGUAGE.md` 称只改 `index.css`；实际 `*-theme.css` 共 12 个、合计 11,415 行（stats 2,095 / settings 1,656 / skills 1,501 / plugins 1,209 / rail 815 / chat 798 等），远大于 `index.css` 的 442 行 | 改主题/对比度需跨十几处维护，容易明暗不一致、设计师与开发者认知分裂 | 建立 token 层（全局语义 token + 每模块只允许局部布局变量），把 12 个 theme CSS 纳入同一设计规范章节；把“禁止 hardcode 颜色”改为可检查规则 |
| A2 | 文档规范与实现数值漂移 | 规范写 `--radius = 0.875rem`，实际 `index.css` 为 `0.75rem`；规范写“浅色暖纸/深色玻璃”，`index.css` 注释写“深色不用玻璃”；规范写 125 E2E / 1,529 测试，实际 58 E2E 规格 / 332 用例 / 后端 2,801 用例 | 新人按文档做会产出与现状不一致的 UI；验收口径不可信 | 先修 `UI-VISUAL-LANGUAGE.md`，再把它纳入 `check-doc-facts`（至少锁定 token 数值与命令计数方式） |
| A3 | 语义令牌纪律不严 | 32 处任意值 `shadow-[...]`，多处 `rounded-[18px]`（Coding 系列/自动化等），覆盖 `rounded-2xl`/`shadow-sm` 语义令牌 | 主题与密度迁移变成搜索替换难题；视觉细节逐渐分叉 | 增加 Tailwind/源码静态规则：正文禁止 `shadow-[...]` 与 `rounded-[1–9]px`，确有特种效果走白名单 token |
| A4 | 视觉回归门禁覆盖薄 | 全仓仅 `visual-layout.spec.ts` 2 条 `toHaveScreenshot`，且由 `PW_VISUAL_PIXEL=1` 才跑；仓库无提交 PNG 基线（0 张） | 色彩/圆角/阴影/布局回归主要靠人眼，艺术设计一致性无法制度化 | 为主视图建立明/暗 × 1440/390 的稳定截图基线（允许少量像素容差），CI 夜间跑；日常跑几何/对比度契约 |
| A5 | 可访问性有抽查但非全量 | 20 个 E2E 文件引用 axe；312 处 `aria-label`、73 处 `focus-visible`；并非每个复杂卡片/弹窗/自定义区域都有键盘闭环 | 视觉优雅但键盘/读屏体验可能局部掉队 | 将 axe 检查扩展到所有主视图 + 关键对话框；把焦点陷阱/键盘 Esc/Tab 顺序作为 E2E 必测项 |
| A6 | 过度装饰性效果的边界 | `border-beam`、`HeroSticker` 等视觉特效存在；有 reduced-motion 与边框 beam 测试，但缺少统一“性能/注意力预算”规则 | 容易从“有品味”滑向“装饰大于内容”，并增加主线程成本 | 明确“每屏最多一个氛围特效”，所有持续动画受 reduced-motion 和离开视口暂停约束 |

## 6. 稳定性与前沿性专项清单

| 编号 | 结论 | 证据/说明 | 建议 |
| --- | --- | --- | --- |
| F1 | 门禁链稳定，自动发布可信 | 最近 `v0.23.2` CI / E2E / CodeQL / Release 全部 success；Release 11 资产、10/10 SHA-256、10/10 SLSA 通过；工作流覆盖 Defender 扫描、桌面构建、校验和合并 | 保持；把 release verify 脚本纳入 Nightly 或发版后自动验证并向仓库回写摘要 |
| F2 | 核心机制前沿性成立 | OS 原生 L1/L2 沙箱、Code-Mode QuickJS、只读并行 + 副作用账本、MCP 策略、ACP、技能签名/风险扫描、备份恢复、OTel 背压 | 继续守住“机制而非提示词”的路线，不为功能数量加浅层壳 |
| F3 | 外部泛化实证仍偏窄（P1） | SWE-bench 6/12 与 A/B 都基于本地 MAGPIE 单网关；没有 OpenAI/Anthropic/Gemini 同任务包在线矩阵和第三方 Agent 同口径横评 | 建“发布前多供应商 × 多模型 × 安全红线”矩阵；固定公开基准、同预算同温度跑，不把 6/12 外推成全局第一 |
| F4 | 桌面端信任链未生产化（P1） | `sandbox-helper` 当前为开发自签证书，`Get-AuthenticodeSignature` 状态 `UnknownError`；更新器校验 GitHub Release 资产 SHA-256，但不验独立发布签名；setup/exe 未做公开可信代码签名 | 接入生产代码签名证书（PFX/云签名 + 时间戳），更新器增加独立签名校验（minisign/Tauri updater 签名任一），在 SmartScreen 实机验证 |
| F5 | E2E 对真实时间/异步态敏感（P2） | 刚修复跨年 `YYYY-MM` 与“加载中按钮改名”竞态；全量 Playwright 仍需约 10 分钟串行；没有时钟注入统一工具 | 抽出 `page.clock`/固定 `now` 夹具，滚动/加载等待改为数据态条件；按 spec 分片，CI 目标 <6 分钟 |
| F6 | 包体预算逼近红线（P1） | 前端主 chunk 149.03/153.59KB（97.0%），全部 JS 1505.31/1558.72KB（96.6%）；桌面包 154–170MB | 拆分重依赖（PDF/Office/图表/插件面板按路由 lazy）、Node sidecar 打包时裁剪可选原生模块；设体积回归门禁 |
| F7 | 文档事实校验有盲区（P1） | `check-doc-facts` 校验 API 6 字段 + headless 9 事实，但未覆盖 `UI-VISUAL-LANGUAGE.md` 的 token 数值/测试数量/样式源规则 | 把设计规范关键数值与命令口径纳入 doc-facts 或单独 check:visual-doc |
| F8 | 存量兼容债务已明示，非隐性 bug | 17 张 organization 表只保留迁移兼容（领域引用 0）；`npm test` 1 条 skipped 为已知边界；MSVC/GNU WebView2Loader 差异已实测后条件处理 | 保持迁移审计记录；每次 schema 变更继续不可变迁移 + 备份；不要为了“干净”做不可逆 drop |

## 7. 建议整改优先级（下一轮真正冲“最强”的路线）

### P0（阻断发布/安全）
- 本轮无 P0。当前 `v0.23.2` 可发布、可校验、核心安全测试通过。

### P1（应在下一轮集中处理）
1. **架构减肥第二刀**：拆 `core/chat/tool-executor.ts`、`server/index.ts`、`server/automations.ts`、`server/experience.ts`，复杂度基线 80 → ≤60，`core/chat` 单文件不再有复杂度 >40 的执行中枢。
2. **艺术设计真源收口**：修正 `UI-VISUAL-LANGUAGE.md`；把 12 个 `*-theme.css` 纳入 token 体系或明确“模块局部主题协议”；加源码 lint 禁止裸 `shadow-[...]`/任意圆角绕令牌；补 2–3 套关键页面视觉基线。
3. **外部实证能力矩阵**：建立多供应商在线验收（OpenAI/Anthropic/本地 MAGPIE 等）与至少一份与头部开源 Agent 的同公开基准同口径对照；把 SWE-bench 12 题扩展为更稳定样本集并记录每次基线。
4. **发布信任链**：生产 Authenticode 签名 + 更新器独立签名校验 + SmartScreen 实机验收；把 `verify-release --verify-attestations` 接入自动发布后校验。
5. **包体/预算治理**：前端 chunk 预算恢复 ≥15% 余量；桌面端可选依赖拆分策略（PDF/Office/OCR/浏览器/onnx），明确“安装包体积预算”。

### P2（持续打磨）
6. 拆分 `kernel/cache.ts`、`skillsSync.ts`、`plugin-loader.ts`、`trace.ts`；`kernel/types.ts` 按域聚合导出。
7. `server/` 顶层服务目录归位，禁止新文件继续堆在顶层。
8. E2E 时钟注入、分片并行、Flake 追踪看板（最近两次 flake 已修，但应制度化）。
9. 记忆/学术/OCR 的离线质量样本扩容；OTel 接真实 collector 压测。
10. 保持 17 张兼容表不 drop、明确桌面仅 Windows 一等公民、Linux/macOS 桌面不承诺的边界文档。

## 8. 与主流开源的诚实对照定位

| 维度 | maharness 现状 | 主流开源参照 | 结论 |
| --- | --- | --- | --- |
| 单机本地完整闭环 | 内核 + 持久 Run + 权限/审批 + 备份 + 自动化 + 工作台 + 桌面端一体 | 多为 CLI/单 Agent 或框架为主，产品层需另搭 | **maharness 有独特完整度** |
| 可信执行与恢复 | 工具账本、副作用账本、检查点、OS 沙箱、审计、恢复 | 头部项目有审批与沙箱，但少见把账本/恢复/审计/备份做成同一产品闭环 | **机制完整度处于前沿** |
| 插件热回滚/生态 | 事务热重载/快照/锁/签名/进程宿主的组合 | VS Code 级生态更大，独立 Agent 插件体系较弱 | **机制强于多数 Agent 开源，生态规模不如 VS Code** |
| 极简/极致体积 | 80 个超标文件、154–170MB 桌面、96.6% JS 预算 | Rust/Go 单二进制项目更小，但功能面通常更窄 | **不同取舍，不能宣称全面更简约** |
| 外部实证/模型覆盖 | 6/12 金标 + 单网关在线 A/B + 422 安全测试 | 头部项目有更大社区、多模型与公开 benchmark 记录 | **证据厚度仍需补，不可自称绝对第一** |
| 艺术设计 | 品牌叙事/字体/动效系统鲜明，但样式源分散、基线不足 | 商业桌面产品通常有更完整设计系统与视觉回归体系 | **有辨识度，系统一致性尚未达到“艺术品级收口”** |

## 9. 审核证据快照（可复核）

```powershell
cd D:\DEEPSEEK\maharness\web-agent
npm run audit:framework        # kernel 72/14246; core 345/54525; server 316/46854; ui 681/73178; baseline 80
npm run preflight              # 9/9 passed, 39.5s
npm run test:security          # 422/422 passed, 54.3s
node scripts/check-bundle-budget.mjs   # main 149.03/153.59KB (97.0%); total 1505.31/1558.72KB (96.6%)
node .release/verify-release.mjs --repo Libai-88/maharness --tag latest --verify-attestations
# Release 完整性校验通过：v0.23.2；10 个资产 SHA-256 一致；10/10 SLSA 证明通过
```

- 最近全量后端测试：2801 例 / 2800 pass / 0 fail / 1 skipped（304.9s）；UI Vitest 82 文件 / 347 例（29.1s）；Playwright 332 passed（最近 CI）。
- 最近远端：CI `53098980831` success；E2E `53098980886` success；CodeQL `53098980985` success；Release `53101488120` success（`v0.23.2` Latest）。
- 关联现有文档：`web-agent/docs/FRAMEWORK-CHARTER.md`、`web-agent/docs/ARCHITECTURE.md`、`web-agent/docs/UI-VISUAL-LANGUAGE.md`、`plan/framework-audit-2026-12.md`、`plan/whole-project-alignment-audit-2026-12-27.md`、`plan/harness-excellence-roadmap-2026-12-29.md`（日志 63）。

## 10. 最终一句话

**机制层面，maharness 已经值得被当作前沿本地 Agent Harness 认真对待；要把“比任何开源项目都简约强大”变成可辩护的事实，下一轮必须做的是减复杂度、统一艺术设计真源、补外部多模型/同公开基准实证、补生产签名与包体预算，而不是继续堆功能。**

## 11. 整改执行记录（2027-01-01 第一轮）

- **已落地**：工具执行器与 server 启动入口拆分（复杂度基线 80→79；`server/index.ts` 移出基线）；UI 设计令牌收敛 + `UI-VISUAL-LANGUAGE.md` v2 + `check:ui-tokens`/`check:visual-doc` 门禁（preflight 11/11）+ 设计令牌契约 E2E；发布更新器独立 Ed25519 签名校验（Rust 单测 7/7、发布工具测试 8/8）、`release.yml` 签名/attestation/`SHA256SUMS` 与发布后 `verify-release` job；server 顶层归属冻结门禁与架构边界文档。
- **受条件限制未完成（如实记录）**：生产受信任 Authenticode 代码签名（无证书，仅开发自签）；外部多供应商在线实证矩阵与同公开基准开源 Agent 对照（缺真实外部 API key）；`automations.ts`/`experience.ts` 与 kernel 大文件拆分、复杂度基线 ≤60；前端包体余量恢复 ≥15% 与桌面可选依赖拆分；E2E 时钟注入/分片；像素截图基线提交；记忆/学术/OCR 样本扩容与真实 OTel collector 压测。

- **发布链实机结果（2027-01-01）**：`v0.23.4`（Latest）自动发布成功，12 项资产含桌面安装包独立签名 `.sig`；`release` / `desktop-windows` / `verify-release` 三个 job 全部 success（Release run `53136192838`）。此前 `v0.23.3` 已由本地独立 `verify-release --verify-attestations` 复核 11/11 资产 SHA-256 与 SLSA 证明通过。

## 12. 性能优化执行记录（2027-01-01 第二轮）

- **启动期依赖懒加载**：`kernel/plugin-review.ts` 的 TypeScript 编译器（约 9.7MB）改为审查插件时才 require；`server/http/security.ts`、`core/mcp/http-connection.ts`、`core/search/index.ts`（新 `core/search/undici-lazy.ts`）的 undici（约 1.3MB）改为真实发起请求时加载。服务/桌面启动图不再解析这两个大依赖；框架行数/复杂度基线未放宽。
- **热查询**：`server/store/sqlite/session-query.ts` 最后可见消息查询由窗口函数全扫改为按会话索引倒序 `LIMIT 1` 相关子查询；`npm run bench:sessions`（60 会话 × 1000 消息）下纯查询 p50 33.25ms → 0.43ms（p95 50.91ms → 0.72ms），结果一致；完整 `listSessionsPage(50)` p50 约 0.94~0.98ms。消息分页基准 `bench:messages` 回归通过（首屏 p50 2.194ms、翻完 25 页 66.811ms、唯一性 5000/5000）。
- **桌面端**：sidecar 改为 `node --import tsx scripts/desktop-sidecar.ts` 单进程；健康探针前 6s 50ms、其后 500ms；新增 `desktop/scripts/bench-sidecar-startup.mjs`（`npm run bench:sidecar`）。同一基准脚本对比基线 `be8263f6`：冷启动 5561→4517ms、冷 RSS 312→187MB；热启动中位 3798→2695ms（-29.0%）、热 RSS 275→156MB（-43.3%），Node 进程 2→1。`cargo test` 8/8。
- **前端**：idle 预取补齐 RunsView/CodingSessionsPanel；UI 构建与包体门禁通过（max chunk 148.93/153.59KB，97.0%；总 JS 96.6%），包体余量 ≥15% 的审计目标仍未达成，继续保留为后续项。
- **验证**：`preflight` 11/11（最终 40.8s）；最终全量 `npm test` 2802 例 / 2801 pass / 0 fail / 1 skipped；定向测试 344/344；三份基准脚本实测完成。未虚报端到端总启动倍数；桌面窗口首帧/安装版冷盘启动、外部模型实测、生产签名证书仍为未完成项。
- **发布与本地桌面闭环（2027-01-01）**：提交 `b5ac37a5` 推送后 CI `53144092165`、CodeQL `53144092287`、E2E `53144092089`（failed job 重跑通过）和 Release `53146082700` 全部 success（含 `verify-release`），自动发布 **`v0.23.5`**（12 项资产含 `.sig`）；本地快进到 `aa9ea547` 后按固定入口 `desktop npm run build:desktop` 清理旧产物并重建 v0.23.5 便携目录/zip/NSIS 安装包与校验文件，`desktop/dist-portable` 中旧 0.23.0 产物已清除。

## 13. 性能优化执行记录（2027-01-01 第三轮：启动期预编译与编译缓存）

- **生产 sidecar 预编译**：新增 `web-agent/scripts/build-sidecar.mjs`，用 esbuild 将 `scripts/desktop-sidecar.ts` + 全部 23 个内置插件构建为 ESM splitting 产物（`web-agent/scripts/dist/`，已被 `.gitignore` 忽略），npm 依赖保持 external 且重写 `import.meta.url` 保持路径语义；`server/startup/compiled-plugins.ts` 在 bundled 模式旁路内置插件运行期快照复制与逐插件 tsx 转译，并保留用户 TS 插件的 `module.registerHooks` 按需转换；源码/开发/测试路径不变。主 sidecar 不再运行时加载 tsx；`plugin-process-host.mjs` 仍保留 tsx 以兼容 process 插件。详见 `plan/performance-extreme-plan-2027-01-01.md`。
- **桌面壳衔接**：`desktop/src-tauri/src/lib.rs` 优先直启 `scripts/dist/desktop-sidecar.mjs`，缺失回退 `node --import tsx`；sidecar 注入 `NODE_COMPILE_CACHE=<data_dir>/cache/node-compile`；`desktop/scripts/build-desktop.mjs` 构建桌面前强制 `npm run build:sidecar`；`scripts/build-sidecar.mjs` 纳入 `web-agent/scripts/preflight.mjs`（11→12 项静态门禁）。
- **启动观测**：新增 `server/startup/profile.ts`（`MAHARNESS_PROFILE_STARTUP=1` 时输出 `[startup]` 分段耗时，默认零日志）。
- **同口径实测**（`desktop/scripts/bench-sidecar-startup.mjs`，默认 bundle + `NODE_COMPILE_CACHE`）：冷启动 **1016ms / ~91MB RSS**、热启动中位 **863ms / ~93MB RSS**；对比本轮之前（单进程 tsx import）冷 4517ms / 187MB、热中位 2695ms / 156MB，冷启动约 -77.5%、热启动约 -68.0%、热 RSS 约 -40%；回退 `--launch=import` 可用（热启动约 3.0s / 167MB）。口径仅为 sidecar ready 与 Node 进程树 RSS，不等同桌面窗口首帧或安装版冷盘首启。
- **验证**：`npm run preflight` **12/12 通过（46.0s，含 build:sidecar）**；全量 `npm test` **2802 例 / 2801 pass / 0 fail / 1 skipped（exit 0，255.1s）**；`cargo test` **9/9 通过**；UI 构建与包体门禁通过（max chunk 148.93/153.59KB 97.0%、入口 89.8%、总 JS 96.6%，包体余量仍保留为 Phase 2 待办）。未虚报端到端总倍数；Phase 2/3/4/5 继续按方案推进。

## 14. 性能优化执行记录（2027-01-01 第四轮：Phase 2 前端包体余量恢复）

- **结果**：前端包体三项预算均恢复 ≥15% 余量——最大 chunk **121.25/153.59KB（78.9%，余量 21.1%）**、入口 **346.03/416.83KB（83.0%，余量 17.0%）**、全部 JS **1247.88/1558.72KB（80.1%，余量 19.9%）**；原为 97.0% / 89.8% / 96.6%。`bundle-budget.json` 未放宽、未收紧。
- **实现**：① `ui/scripts/build-shiki-langs.mjs`（接入 `predev/prebuild/pretest`）把 Shiki 29 个支持语言及传递依赖拆成 35 份按模块去重的 JSON（`regs` + `deps`；2266KB 原始 / 269KB gzip，与旧语法 JS chunk 约 280KB gzip 持平，避免 Ruby 等嵌套语言重复序列化到 2.5MB），`lib/streamdown-code.ts` 按依赖图递归按需 fetch；Shiki core/engine/themes 改为首次高亮动态 import；② `TracePanel.tsx` 包装层懒加载实际面板、`GoalPlanTrace` 懒加载 `PlanEditorPanel`、`ComposerTray` 懒加载 `PendingInferenceCard`，`app-shell.ts` idle 预取补齐三项，占位不白屏；`AppView` 未改以保持复杂度基线。全部语言离线可用，功能不减。
- **验证**：UI 单测 **83 文件 / 349 例通过**（新增 `streamdown-code.spec.ts` 2 例验证 TypeScript/C++ 从 JSON 还原高亮）；真实浏览器定向 E2E `trace-redesign` 8/8、`wave56-alignment` 1/1、`chat-layout` 32/32；`preflight` **12/12（45.4s）**；UI 构建 + `check-bundle-budget` 通过。口径说明：语法数据仍随离线包发布（gzip 约 269KB），收益为 JS chunk/解析与预算余量，不宣称磁盘总字节大幅下降。下一阶段：Phase 3 数据/流式热路径。

## 15. 性能优化执行记录（2027-01-02 第五轮：Phase 3 数据与流式热路径）

- **快照索引移出主线程**：新增 `server/store/snapshot-index-worker.ts` 与 `snapshot-index-async.ts`，工作区遍历、`git ls-files`、文件读取与 SHA-256 全部在按需懒启动的 worker 内执行，主线程仅接收条目数组重建 Map；worker 空闲 10s 自动终止，失败回退同步索引。`workspace-snapshots.ts` 的 begin/end/plan/apply 改为 await 异步索引，沿用 per-run 串行锁，回滚/冲突语义不变。`build-sidecar.mjs` 产出 `scripts/dist/snapshot-index-worker.mjs` 并重写路径，已脱离 tsx 独立运行验证。
- **SSE cork 合帧**：`server/http/sse-visibility.ts` 对支持 cork/uncork 的响应，同 tick 首次写帧 cork、下一 tick 自动 uncork，同 tick 批量事件合并为一次底层写出；保持单事件一次序列化、事件顺序、1MB 背压阈值与断开处理。新增 `scripts/bench-phase3.ts`（`npm run bench:phase3`）。
- **同口径实测**：800 文件 × 32KB=25MB 快照索引同步中位 449.817ms（主线程阻塞 449.817ms）→ worker 异步中位 450.564ms（主线程阻塞 5.527ms，约 -98.8%），结果 equivalent=true（总耗时基本持平，不宣称索引提速；首次 worker 启动成本未计入）；SSE 2,000 事件 × 6 客户端同 tick 编码写出 5.535ms，cork 后每客户端底层写出 1 次、送达 2000/2000；SQLite 复测 `bench:sessions` p50 0.979ms/p95 1.107ms，`bench:messages` 首屏 p50 4.215ms、25 页 111.304ms、5000/5000 唯一。
- **既有能力复核**：SQLite WAL、游标分页、流式落库合批通过；工具输出 4MB 上限/16 进程容量/结束即删除与 SSE `run-events` 100 条批量 + `writableNeedDrain` 背压已存在，本轮无需改动；请求热路径无同步压缩，仅用户手动备份归档使用 `gzipSync`，未冒进改动。验证：定向 48/48、全量 `npm test` **2804 例 / 2803 pass / 0 fail / 1 skipped（257.1s）**、`preflight` **12/12（46.2s）**、后端 typecheck 通过。下一步 Phase 4（选择性 Rust），以 Phase 3 基准继续锁定热点。

## 16. 性能优化执行记录（2027-01-02 第六轮：Phase 4 选择性 Rust 原生哈希）

- **热点选择**：profiling 2000 文件 ×16KB（31.3MB）快照索引，TS 同步约 1.1s 集中在逐文件读取+SHA-256；安全策略与路径筛选仍全部留在 TS，仅将已初筛候选文件的读取与并行 SHA-256 下沉 Rust helper，不做全量重写。
- **实现**：新增 `web-agent/native/rust-index`（Rust crate + `bin/maharness-native.exe` 369,664B + `SHA256SUMS` + `build.ps1`/README）；新增 `server/store/snapshot-index-native.ts` 负责二进制 SHA-256 校验、候选收集、调用 helper、校验读中变化并沿用 TS mtime 保证字段一致；worker 改为 `indexWorkspaceNative(...) ?? indexWorkspace(...)`；支持 `MAHARNESS_DISABLE_NATIVE_INDEX=1` 回退；`stage-portable.mjs` 排除 `rust-index/target/` 避免构建缓存进入便携包；`snapshot-index.ts` 仅导出既有内部 helper，TS 索引路径不变。
- **同口径实测**（`npm run bench:phase4`，3 次中位，含 helper 启动与 JSON 往返）：TS 同步 **1125.613ms**（主线程阻塞 1125.613ms）；worker+TS **1098.918ms**（阻塞 10.16ms）；worker+Rust **282.477ms**（阻塞 0.181ms）；workerTs→native **3.89x**、sync→workerNative **3.985x**，`equivalent=true`（逐文件路径/大小/SHA-256/mtimeMs 一致）。另两次 workerNative 283.818ms（3.92x）与 354.759ms（3.24x），存在调度波动，报告约 3.2–3.9x 区间，不宣称固定倍数。native 当前仅 Windows x64，其他平台自动回退 TS。
- **验证**：定向 40/40（含新增 `snapshot-index-native.spec.ts` 2 例与强制回退开关）；全量 `npm test` **2806 例 / 2805 pass / 0 fail / 1 skipped（237.4s）**；`preflight` **12/12（47.4s）**；后端 typecheck 通过；预编译 worker 独立运行通过；`cargo build --release --offline` 通过。下一步 Phase 5（桌面窗口首帧/安装版冷盘基线）。

## 17. 性能优化执行记录（2027-01-02 第七轮：Phase 5 桌面端启动与生命周期实测）

- **启动分段可观测**：`desktop/src-tauri/src/lib.rs` 以 `run()` 开始为 0ms，设置 `MAHARNESS_DESKTOP_TRACE` 时输出 `[+Nms]` 里程碑（manager ready / sidecar spawn requested/spawned / window built / sidecar ready / navigate dispatch / page started/finished / suspend / resume），默认不写文件；新增 `desktop_trace_mark` command，`desktop/src/main.ts` 在 splash 首次 `requestAnimationFrame` 回调标记 `splash-first-frame`。新增 Rust 单测 `trace_mark_sanitizes_control_chars_and_caps_length`。
- **体验/启动重叠**：默认在创建窗口前启动 sidecar 线程，与窗口/WebView 构建重叠（`MAHARNESS_DESKTOP_SERIAL_START=1` 可回退旧串行顺序）；`wait_and_navigate` 等待窗口存在且 splash 页面 `Finished`（1.5s 兜底）后再跳转，避免提前 eval 丢导航；Tauri 窗口设置深色背景 `Color(7,10,18,255)` 且 `desktop/index.html` 内联深色关键样式防止加载前白闪；suspend/resume 增加 trace。
- **实测脚本**：新增 `desktop/scripts/bench-desktop-startup.mjs`（`npm --prefix desktop run bench:desktop`，真 exe、同二进制交替 A/B early vs serial、每轮全新临时 data/workspace/Node 编译缓存/WebView 数据目录、`taskkill /T /F` 回收、支持 `--exe`/`--runs`/`--json`）与 `desktop/scripts/smoke-desktop-lifecycle.mjs`（`npm --prefix desktop run smoke:desktop`，真实 exe：加载→健康检查→Win32 `WM_CLOSE` 隐藏到托盘→校验 suspend 与 sidecar 退出/端口不可访问/窗口隐藏→二次启动触发 single-instance→校验 resume、新 sidecar pid/端口健康、主界面重载与窗口可见）。
- **同口径结果（中位数）**：便携版 5 轮 early 主界面加载 **1896ms** vs 串行基线 **2138ms（-242ms，约 -11.3%）**；sidecarReady 1704ms vs 1959ms。NSIS 静默安装到临时目录后的安装版 3 轮 early **1882ms** vs 串行 **2126ms（-244ms，约 -11.5%）**；sidecarReady 1696ms vs 1940ms。试跑 1 轮为 2007ms vs 2144ms（-137ms），存在调度波动，不宣称端到端固定倍数。**权衡透明**：并行 overlap 争用 CPU 使 `windowBuilt`/`splashFirstFrame` 中位分别晚约 33/34ms（安装版 58/37ms，约 4–9%，仍在 ~0.82s 内且不白闪），换来到主界面提前约 0.24s；可用环境变量回退串行。口径为 trace 毫秒里程碑：`splashFirstFrame` 为 splash 首次 rAF 回调、`mainPageFinished` 为 WebView `on_page_load Finished`（非像素级 FCP/LCP）；每轮全新数据/缓存/WebView 目录但**未清空 OS 文件缓存**，称“全新数据目录首启基线”，不宣称物理冷盘。
- **生命周期冒烟**：便携版首次启动 port 52377 / sidecar pid 27880 → `WM_CLOSE` 后 trace 出现 `suspend: to tray`，sidecar 退出、旧端口健康失败、窗口隐藏、桌面进程驻留 → 二次启动触发 `resume: show_main_window`，新 sidecar pid 36548 / port 58156 健康 200、主界面重新加载、窗口可见。限制：未注入鼠标点击托盘图标（与 single-instance 共享 `show_main_window`），未做真实系统睡眠唤醒。
- **构建链验证**：`desktop npm run build:desktop` 清理旧 `dist`/`dist-portable`（含历史 0.23.5 产物）→ sidecar 预编译（1550.0KB / plugins 23 / total 3604.1KB）→ Web 构建与包体预算（max 121.24/153.59KB 78.9%、entry 346.02/416.83KB 83.0%、total 1247.85/1558.72KB 80.1%）→ Tauri release 2m24s → portable（560,324,054B，含 native helper、排除 rust-index/target）→ zip 170,912,458B（SHA-256 `0fb6f6d17ed00fe721103120f01f7d1b6d31d5f2d9abfca52407aa865c9fb05d`）→ NSIS 155,224,136B（SHA-256 `e09a08fcdf477055d2bb83acebb0e811d33fff8a6efd1c201c64a8dc9e7895c0`）；静默安装 `/S /D=D:\Temp\mh-nsis-test` 退出码 0，marker/exe/uninstaller 存在，3 轮基准后静默卸载，快捷方式/开始菜单/卸载注册表键清除，安装目录经 NSIS 异步删除后确认完全移除；无残留桌面进程。
- **验证**：`cargo test --offline` **10/10 通过**；`desktop npm run build`（tsc + vite）通过；`preflight` **12/12（49.7s）**。本轮仅改 `desktop/` 与规划文档，未改后端源码，后端全量回归由远端 CI 兜底。Phase 0–5 已全部落地，后续性能追加须以真实 profiling 证据为准。

## 18. 性能优化执行记录（2027-01-02 第八轮：Phase 6 token 热路径与前端首屏/切会话体验）

### 18.1 实现

- **请求 token 估算热路径（`web-agent/kernel/tokens.ts`、`core/chat/agent-model-budget.ts`）**：`estimateTokens` 用单遍 UTF-16 扫描 + 128 字节符号查表替代两次全局正则匹配（复刻原口径：CJK 三个区间、ASCII 符号密度 >0.1 时 3 字符/token，否则 4，结果向上取整）；新增 `WeakMap` 按消息对象缓存 content 与 tool_calls（含 `JSON.stringify` 文本）的 token 估算，content 变化或 tool_calls 引用替换即失效；`countMessageTokens` 与 `sharedPrefixTokens` 共用该缓存，前缀比较避免相同引用重复序列化；`agent-model-budget.ts` 用 `ephemeralTokensOf` 闭包，首次与压缩后各计算一次，避免未压缩时重复统计与重复序列化临时上下文。
- **前端首屏与切会话**：`ui/src/lib/thinking-orb/motion.ts` 新增 `parseFastColor` 与最多 64 条缓存，支持 `#rgb/#rgba/#rrggbb/#rrggbbaa`、`rgb()/rgba()`（空格/逗号、百分比、`/ alpha`），未知格式（HSL/命名色等）回退原 1×1 canvas readback；`engine.ts` 用 `cssTokens` 一次 `getComputedStyle` 读取 foreground/success/danger。`StaticChatThread.tsx` 新增 `EmptyWelcomeThread`：空时间线且无更早消息时直接渲染轻量滚动容器，保留 `region`/`log` 语义、`aria-busy` 与 `ViewNotice`，不挂 `MessageScrollerProvider` 引擎，去掉空态全局 `scrollHeight`/`getComputedStyle(rowGap)` 强制测量。`chat-timeline-rows.tsx` 的 `EnterMotion` 冻结首次挂载是否 fresh：历史行渲染普通 `div` 不再订阅 motion，新消息仍使用 `m.div` + `rise` 入场动效。`use-virtual-chat-scroll.ts` 首帧行数从固定 18 改为 `min(24, max(12, ceil(innerHeight / 96)))`（SSR 回退 18），1440×900 稳定后虚拟行数为 9。
- **可复现基准**：新增 `web-agent/scripts/bench-phase6.ts`（`npm run bench:phase6`，旧实现 vs 当前实现 A/B 并校验 `equal`）与 `web-agent/scripts/bench-phase6-ux.mjs`（`npm run bench:phase6:ux -- --runs=N`，真实 sidecar + Playwright Chromium 1440×900，种子 3 个会话 400/100/100 条消息，测量输入框可见、首条助手气泡可见、切换会话到最新消息可见）。

### 18.2 同口径实测

- **token 基准（`npm run bench:phase6 -- --json`）**：`estimateTokens` legacy 4.217ms → current 0.529ms（**7.97x**，equal=true）；`countGrowingHistory`（160 条基础上再追加 40 轮、每轮 2 条含 tool_calls，共 98,080 字符）73.374ms → 4.516ms（**16.25x**，equal=true）；`sharedPrefix`（240 条共享前缀、每轮尾部新增不同消息，热前缀缓存统计）25.207ms → 1.135ms（**22.20x**，equal=true）。此前同脚本多轮结果约 7.0–8.0x / 14.6–16.3x / 11.7–22.2x，报告可复现区间，不宣称固定倍数。
- **前端 UX 基准（1440×900 headless Chromium，软件渲染，数值受系统负载波动影响）**：优化后 5 轮 composer 526/469/580/525/516ms（中位 **525ms**）、firstAssistant 567/506/596/570/554ms（中位 **567ms**）、switch 159/170/174/187/178ms（中位 **174ms**），稳定后 virtualRows=9。同机同口径临时基线工作树（HEAD `45a1b8c6`）交替 A/B 3 轮：base composer/firstAssistant/switch 中位 **599/615/182ms**；opt 中位 **526/543/169ms**，差值约 **-12.2% / -11.7% / -7.1%**。headless 软件渲染下布局/绘制 `(program)` 占大头，不能宣称端到端 10x/5x；可确定收益是去掉 ThinkingOrb 每次 canvas readback（profile 热路径约 90ms）、空态 scroller 强制测量（约 92ms + 31ms）、历史行 motion 订阅与首帧多余虚拟行，且不删功能、不删动效、不降画质、不放宽包体/复杂度/行数预算。

### 18.3 已否决并还原的方向

- **插件 `scanDir` 并行加载**：临时改为 `Promise.all` 并加同二进制 A/B 开关，交替 4 对测量 serial `kernelMedian=307ms` / `readyMedian=1000ms`，parallel `312ms` / `998ms`，无收益，已完整还原（`kernel/plugin-loader.ts` 无改动）。
- **`MarkdownLazy` 首帧门控延后升级**：用 `paintReady` 状态门控首帧 fallback→Markdown 升级，多条历史消息同时升级出现约 580–600ms 长任务，已还原为原实现（`MarkdownLazy.tsx` 无改动）。
- **首帧固定 18 行**：改为按视口动态 12–24 行并保留，避免高视口首帧露空与低视口多渲染。

### 18.4 验证与诚实口径

- 后端 `npm run typecheck` 通过；`npm test` **2807 例 / 2806 pass / 0 fail / 1 skipped（217.8s）**；token 定向 6/6 通过（含旧口径逐样本等价、content/tool_calls 缓存失效、前缀 tool_calls 差异截断）。
- UI `npm run typecheck` 通过；`npm test` **83 文件 / 350 例全部通过**；`npm run build` 通过（`main-BrPjiCk6.js` 379.48KB）；`preflight` **12/12 通过（41.2s）**，kernel 行数预算维持 14246 基线未放宽（通过精简 `tokens.ts` 复用实现抵消新增行数）。
- E2E 回归修复：远端 CI 全量 Playwright 发现 `chat-layout.spec.ts:729` 断言新消息入场后 `data-motion-fresh="true"` 归零；已让 `EnterMotion` 在保持首次挂载元素类型不切换（避免卸载重挂闪烁）的前提下，随 `fresh` 变为 false 更新 `data-motion-fresh`，新消息仍保留 rise 入场动效，本地目标 E2E 用例通过。
- 结论：本轮在请求 token 统计分项上达到约 8–22x，前端首屏/切会话在无头浏览器口径约 -7% 至 -12%，**未达到端到端性能 10x、体验 5x**；不以删除功能/动效/画质或放宽门禁换取虚报数字，后续继续以真实 CPU profile 寻找可验证热点。
### 18.5 远端闭环与发布（2027-01-02）

- `19431d8f` 推送后 CI `53253306998` success、E2E `53253306988` success、CodeQL `53253306970` success；Release `53255142505` success，semantic-release 发布 **v0.23.11**（release commit `df3a703b`，12 项资产：安装包/zip 及 `.sha256`、`.sig`、SBOM、UI tar、RELEASE.json、SHA256SUMS、build-info.json）。
- 本地已 `git pull --ff-only` 同步 `v0.23.11` 并按桌面唯一入口重建 `desktop/dist-portable/maharness-desktop-0.23.11-win-x64/`（534.4 MB）；zip 163.0 MB（SHA-256 `07339387fab7e9f69892d1a74f33f2ba7a0f134975e43a7734ac34867eda7d60`）、NSIS 安装包 148.0 MB（SHA-256 `892ce42d0c5f6efba26d3a4c78ab187c3adac53685831714ffc64bd93c0db9b3`）。本地构建与 CI 发布资产分别编译，哈希不同属正常。

## 19. 缓存与记忆模块全供应商适配（2027-01-02，离线协议理论与测试）

- **缓存模块**：`core/chat/cache/usage-vendors.ts` 拆分并扩展 usage 方言（嵌套 usage、字符串数字、Gemini snake_case、Bedrock、OpenAI details 字符串、OpenAI 中转混合 Anthropic 字段）；`profiles.ts` 模型名优先 + provider 别名兜底（OpenRouter Claude 走自动缓存且不发 Anthropic 请求字段，补 vertex/moonshotai/z-ai/x-ai/mistralai/ollama 等）；`provider-request.ts` 支持 422 被拒缓存提示/思考字段降级重试并按路由记忆；`kernel/cache.ts` 向量未命中或维度切换时回退精确/Dice 文本匹配，避免换 embedding 模型后 L1 饿死。
- **记忆模块**：新增共享 `core/shared/embedding-client.ts` 自动适配 OpenAI / Azure OpenAI / Ollama / Gemini / Cohere 端点（404 探测并记住方言，支持 base64 Float32 等响应），`core/memory/embedding-client.ts` 与 `core/chat/provider.ts` 复用，`EMBEDDING_BASE_URL + EMBEDDING_MODEL` 即可激活（API Key 可选）；`runtime-embedding.ts` 增加 128 条 LRU 向量缓存（命中返回副本、配置变更清空）；`llm-gateway.ts` 增加健康优先/跨 provider 故障转移、按模型能力下发 `reasoningEffort` 与 `responseFormat`、被拒字段同 provider 剥离重试并记忆；`llm-extract.ts` 剥离 think/reasoning 标签并鲁棒提取 fenced/正文裸 JSON。
- **验证与边界**：新增 4 份离线测试共 14 例全部通过（本地 HTTP 模拟，无真实模型验收）；后端全量 `npm test` **2821 例 / 2820 pass / 0 fail / 1 skipped（209.4s）**；`preflight` **12/12（40.0s）**，Biome/复杂度/框架基线通过；README 与 `.env.example` 同步激活口径。未做真实供应商在线验收，不宣称性能倍数或在线兼容性实证。
- **远端闭环（2027-01-02）**：CI `53261209988`、E2E `53261209920`、CodeQL `53261209926`、Release `53262860254` 全部 success，semantic-release 发布 **v0.24.0**（release commit `f9a58669`，12 项资产）；本地同步后重建 `desktop/dist-portable/maharness-desktop-0.24.0-win-x64/`（zip SHA-256 `1874ae5d…`、NSIS SHA-256 `31c577cc…`）。

## 20. 插件、定时任务、模型配置、Skills、MCP、工具六模块全供应商适配（2027-01-02，离线协议理论与测试，无真实模型验收）

- **兼容画像与请求降级**：新增共享 `contracts/compat-profile.ts`，按 protocol/provider/model 推断兼容画像并支持模型级覆盖/校验；新增 `core/chat/tool-schema-compat.ts`、`core/chat/provider-compat.ts` 完成工具名稳定映射与回写、消息/流式名称同步、portable/minimal schema 清洗、OpenAI 请求字段收敛与 json_schema→json_object 降级、Anthropic/Gemini schema 清洗；`cache/provider-request.ts` 对 400/422 点名的可选字段剥除重试并记忆（最多 7 次，非 400/422 原样抛出）。
- **模型配置**：`ModelCapability`/`models` 表/旧库迁移/基线 schema/模型更新与预览/供应商诊断全链路支持 `compatProfile` 与 `effectiveCompatProfile`，非法覆盖返回 400 不污染数据，契约与 UI 生成类型同步。
- **MCP 与 Skills**：MCP 暴露名统一清洗并在超 64 字符时稳定截断（sha1 后 8 位），描述补充来源与风险/审批提示；Skills 名称归一化、唯一前缀解析、错误“你是不是想用”建议，路由兼容标点/大小写/中英意图扩展与中文二元词，canonical 台账与 allowed-tools 归一化比较。
- **工具、插件与定时任务**：工具名宽松解析/建议、带前后缀 JSON 参数提取、`manage_tools` 容错；为遵守 kernel 隔离边界与行数预算，`kernel/tool-discovery-manager.ts` 内联宽松名称/中文二元搜索词与 enable/release/call 容错，`kernel/plugin-context-factory.ts` 内联插件 capability 自动补齐 discovery 元数据（pluginId/version/keywords/capabilities，不改权限）；定时任务支持中文时间/6 字段 cron/类型别名/缺省 recurrence/宿主时区回退与 JSON 字符串触发器解析。
- **验证与诚实口径**：新增 7 份离线测试共 18 例全部通过（本地纯函数与 mock HTTP，无真实模型验收），同步既有诊断测试期望；后端 `typecheck` 通过；产品级 `selftest` **90 通过 / 0 失败**（含 kernel 隔离边界）；全量 `npm test` **2839 例 / 2838 pass / 0 fail / 1 skipped（228.4s）**；`preflight` **12/12 通过（43.5s）**；UI `typecheck` 通过；kernel 行数 14246 = 基线、复杂度门禁未放宽。

- **远端闭环（2027-01-02）**：修复提交 `e02a36f0`/`be48035a` 推送后 CI `53314202613` success、E2E `53314202614` success、CodeQL `53314202631` success、Release `53316366050` success，semantic-release 发布 **v0.25.0**（release commit `559f531a`，12 项资产）。
