# maharness P1 / P2 清零总台账（2026-12-28 起）

- 基线：`maharness` 分支，Wave 5.0 收口后 tag `v0.6.0`（HEAD `fa920b7`）。
- 目标：关闭 `whole-project-alignment-audit-2026-12-27.md` 3.1–3.10 表及第 5 节、以及 `feature-maturity-roadmap-2026-12-27.md` 中所有标注为 P1 / P2 的未完成缺口；每一项必须给出专精开源对标、实现落点、测试/实机证据与状态，不靠口头宣称完成。
- 单机本地自包含硬边界（非未完成项，属威胁模型/产品边界声明）：不做多主机协调、设备配对、跨机心跳/远程 JWT、Team Room 多人协作、云端多租户同步、远程审计归档、云对象存储异地备份、跨设备实时同步、OS 内核级沙箱（改由进程隔离、路径沙箱、权限审批与威胁模型边界声明覆盖）。
- 每波闭环标准：后端 + 契约（`contracts/api.ts` 与生成物字节一致）+ 前端 UI + 单测/集成测试 + 复杂度基线只降不升 + 文档同步 + 单独提交可追溯 + GitHub CI/E2E/CodeQL/Release 复核。

## 批次总览

| 波次 | 主题 | 覆盖缺口（对应审计章节） | 专精开源对标 | 状态 |
| --- | --- | --- | --- | --- |
| Wave 5.1 | 技能供应链安全与 MCP 策略面板 | 技能安装前静态风险扫描、来源信誉/签名强制策略、依赖冲突诊断（3.4）；MCP 工具级策略面板、prompt 模板管理、自动重连策略配置 UI（3.4、第 5 节） | Socket.dev / OSV-Scanner / Semgrep 规则集；Sigstore policy-controller / cosign 与 VS Code 扩展信任策略；npm arborist；MCP Inspector / FastMCP | 已完成 |
| Wave 5.2 | OTel/成本/工具画像与插件运维 | `core/otel` 生产化、预算告警、成本归因导出、采样配置 UI（3.9）；缓存失效原因诊断（3.9）；工具延迟/失败率/成本画像与按需禁用 UI（3.3）；插件资源/错误率、崩溃重启策略与自动禁用面板（3.1/3.4） | OpenTelemetry JS SDK BatchSpanProcessor (OTLP/HTTP) / Langfuse；LiteLLM / Helicone 预算告警；LangSmith / Langfuse tool metrics；VS Code Extension Host 监控 / systemd StartLimitBurst / PM2 restart policy | 已推送 `8519b43`（远端 CI 1 例导出 flaky 失败已在 Wave 5.3 加固，详见完成记录） |
| Wave 5.3 | 会话谱系/导出图片与 CodingSession 冲突流 | 导出图片与保留图片导出（3.6）；分支谱系树与消息版本切换（3.6）；CodingSession 冲突人工解决工作流与批量管理、合并冲突可视化（3.6、第 5 节）+ PR 状态同步（3.6） | ChatGPT branch navigator / `< 1/n >` 版本切换 / share image、LobeChat/ChatGPT ZIP 导出；GitHub Resolve conflicts / GitLens / Vibe Kanban | 已完成（commit `697911c`，远端 CI `52168729583` / CodeQL / E2E / Release 全 success，自动发版 `v0.7.0` release commit `52bfa38`） |
| Wave 5.4 | 卡片历史/密钥追溯与审计保留 | 卡片历史中心/筛选、卡片过期清理（3.6/第 5 节）；按卡片/编码会话追溯密钥使用（3.6/3.10）；审计保留策略配置 UI（3.10） | Linear Inbox / OpenHands confirmations；1Password item usage history；Langfuse retention settings | 本地全量门禁全绿，提交推送与远端复核中 |
| Wave 5.5 | 自动化通知/告警治理与工作台联动 | SMTP/Webhook 通知（SSRF/凭据/失败降级）、告警抑制/升级/静默窗口/按错误类型分流、时区/DST 边界（3.7、第 5 节）；工作台提醒到点升级、项目归档联动、模板与批量依赖编辑（3.3/3.8） | Alertmanager（silence/inhibit/route/group_interval）/ n8n notification nodes；Todoist reminders / Vikunja / Things | 待做 |
| Wave 5.6 | 搜索质量/压缩保护/计划编辑/MCP 只读并行 | 搜索质量评分/去重/站点限速/缓存策略、研究级多源核验（3.3）；压缩前后关键事实不丢失回归样本（3.2）；计划可视化与人工编辑回写、复杂多步重排/取消（3.2）；MCP 只读工具并行判定（3.2） | SearXNG engine 调度 / Firecrawl；Claude Code compaction / Cursor context；Claude Code plan mode / OpenHands plan；MCP `readOnlyHint` annotations | 待做 |
| Wave 5.7 | 浏览器证据与 LSP 高级能力 | 浏览器网络拦截 mock、trace/video 证据与完整 Chromium 下载实机回归（3.3）；LSP workspaceSymbol/codeAction/rename/callHierarchy、LSP server 配置 UI 与多语言实机测试（3.3） | Playwright route mock / MSW / trace viewer；VS Code LSP specification | 待做 |
| Wave 5.8 | 长会话性能/键盘无障碍/视觉与 bundle 门禁 | 长会话虚拟滚动（3.8、第 5 节）；复杂卡片键盘全链路（3.8、第 5 节）；视觉回归基线（3.8）；bundle 分析与预算门禁（3.8） | TanStack Virtual / react-virtuoso；Linear/Raycast 键盘交互；Playwright visual comparisons；Vite build manifest / bundlesize | 待做 |
| Wave 5.9 | 记忆模型抽取/评测/多跳冲突/密钥托管 | 模型驱动 LLM 抽取/精炼与记忆质量评测基准、多跳冲突推理、embedding 密钥接 SecretVault（3.5，Wave 4.4 剩余 P2） | Mem0 extraction pipeline / LongMemEval 评测；Zep graph conflict；1Password secret references | 待做 |
| Wave 5.10 | 模型/子代理/ACP/SDK/引擎/内核/规则/黑板/备份等清尾 | 见下方明细表 | 见下方明细表 | 待做 |

## Wave 5.10 明细（防遗漏清单）

1. **模型供应商兼容与限流退避**（3.2）：多供应商工具调用/流式/错误码矩阵测试（OpenAI/Anthropic/Gemini 协议本地回放 + 本地 magpie 网关实机冒烟）；provider 429/5xx 限流退避观测（退避次数/当前延迟/下次可重试时间）与 UI 展示；显式缓存真实供应商命中/Breakpoint 实测脚本与缓存失效原因归因（LiteLLM / Anthropic prompt cache 对标）。
2. **子代理与本地引擎**（3.2/3.10）：子代理成本/延迟实时可视化（树形耗时/token/成本）；ACP live session E2E 与按引擎能力矩阵选择读写/续聊、失败重试与成本上限 UI（OpenHands delegation / ACP / Aider）。
3. **SDK / CLI / Evals**（3.10）：SDK 示例集与版本兼容矩阵、headless 权限模式文档并纳入文档事实校验；离线重放覆盖面扩充（工具/恢复/权限/压缩场景回放纳入 `eval:ci`）与多供应商发布验收脚本（OpenHands SDK / promptfoo 对标）。
4. **内核与原子性 P2**（3.1）：kernel 大文件拆分或下调基线（`complexity-baseline.json` 中 4 个已达标 warn 文件直接移除，其余只降不升；`check:framework` 可收紧 kernel 行数基线同步下调）；Windows 长路径与跨卷（EXDEV）恢复测试（跨卷模拟 rename 回退 copy+unlink 原子写）；跨进程资源取消观测（插件进程取消后状态/进程回收可见）；账本查询 UI 细化（tool journal 多维筛选/详情展开）。
5. **Shell / 文档 / 学术 / 规则 / 黑板 / 自扩展 P2**（3.3/3.5/3.4）：
   - 跨平台 shell 适配与长命令预算策略（Windows PowerShell 之外支持 cmd / 本机 bash（Git Bash/WSL 仅检测本机存在）非交互执行边界、命令长度/超时/输出预算配置与超限提示）。
   - 文档批量格式校验报告（标题层级/必需段落/占位符残留/表格一致性报告）与边界测试；学术检索离线质量样本集与来源去重核验测试。
   - 规则命中审计与精简建议、跨工作区规则继承预览（Claude Code CLAUDE.md / Cursor rules 对标）：记录规则注入命中/token 估算、标记重复/超长/长期未命中规则并给精简建议，预览全局规则与工作区规则合并结果。
   - 黑色板冲突合并与过期清理（`core/blackboard` TTL 过期清理、LWW/merge/keep-both 策略、多子代理写入冲突测试）。
   - 自扩展失败回滚证据链与用户可读诊断（回滚快照 ID、执行步骤与校验结果、失败分类与修复建议结构化展示）。
6. **备份域 P2**（3.9）：租户工作区备份的界面创建/恢复（复用既有租户备份脚本/服务，执行前 dry-run 与确认、恢复前安全快照）；本地定时备份计划（应用内调度器触发，非外部守护进程，支持 cron 间隔与保留策略）与本地加密归档（用本机 SecretBox/主密钥或用户口令派生密钥加密备份包，支持校验与解密恢复）；「异地」仅限用户自选的本机其它盘符/外接目录路径（不引入云上传）。

## 完成记录（每波收口后追加实测数字与提交 SHA）

### Wave 5.1（技能供应链安全 + MCP 策略/重连/Prompt 管理）

- 状态：**已完成**（提交 SHA、GitHub CI / CodeQL / E2E / Release run id 与自动发版版本号在推送复核后以 `[skip ci]` 注记补录于下方与本仓 `HANDOFF.md`）。
- 对标实现：
  - Socket.dev / Semgrep / OSV-Scanner：17 条静态风险规则（critical 5 / high 5 / medium 7）覆盖危险命令、混淆/编码执行、凭据外传、宽工具通配、隐藏执行等，只读扫描器拒扫符号链接、`score` 0–100 风险分、`treeHash` SHA-256；四类依赖诊断（`requires` 技能版本 semver 匹配、`requires-bins` PATH 存在性、`requires-env` 环境变量就绪、`requires-tools` 内核工具可用性）。
  - Sigstore cosign / policy-controller：Ed25519 目录树签名（`skill-signature.json`、`publicKeyFingerprint`），策略模式 `off` / `warn` / `enforce-trusted` + `trustedPublishers` 信任库；阻断阈值 `blockThreshold` 与确认阈值 `ackThreshold` 门控，`evaluateInstallGate` 输出 `allow` / `ack-required`（409 `SKILL_RISK_ACK_REQUIRED`）/ `block`（422 `SKILL_SECURITY_BLOCKED`）。
  - npm arborist / staging 原子安装：4 条安装链路（本地市场 `/api/skills/install`、本机导入 `/api/skills/import`、在线市场 `/api/skills/market/install`、锁文件 `/api/skills/sync`）统一接入 `createInstallReviewHook`，审查不过 staging 零残留、不落盘半成品；在线预检 `preview-online` 临时目录扫描后自动清理；私钥生成服务端不落盘、客户端持有签名。
  - MCP Inspector / FastMCP：22 条新路由注册（8 条技能安全 + 14 条 MCP 管理，全部经 host adapter 与 `requireAdmin` 守卫）。MCP 工具热策略（启用/禁用/审批，`reapplyPolicies` 在线零网络按缓存重注册工具刷新审批闭包）、手动重连（`reconnectNow` 失败 HTTP 502 带结构化 server 状态）、指数退避 ±20% jitter 自动重连监督器（`maxAttempts` 熔断 exhausted、`auth-required` 不盲目拉起、手动 reset 复位、定时器 `unref` + 插件卸载 `dispose()` 零悬挂句柄）、远程 Prompt 只读浏览与 `contentTrust:'untrusted'` / `PROMPT_NOT_ALLOWED` allowlist、MCP 服务列表仅暴露 `envKeys`/`headerKeys` 键名不泄露值；Prompt 模板 CRUD/变量渲染/收藏/200 配额/导入导出三策略（skip/overwrite/rename，保留原 id 匹配）。
- 界面：设置「权限与审计」下新增技能供应链安全策略/可信公钥/目录扫描卡片与密钥面板；本地市场、本机导入、在线市场、锁文件同步 4 处安装遇 `ack-required` 弹统一 `SkillRiskDialog`（确认后带 `acknowledgeRisk:true` 重发）；「规则与技能」在线市场新增「安全预检」；设置新增一级 tab「MCP 服务」（服务状态与手动重连/自动重连配置、工具级策略表、远程 Prompt 浏览器、本地模板库与编辑器）。
- 实测数字：
  - 后端新增测试：`wave51-skills-security.spec.ts` **8 passed**、`wave51-mcp-admin.spec.ts` **7 passed**（含零残留回滚、策略阻断/确认、签名强制策略、重连退避熔断与模板导入 overwrite 语义）。
  - 全量后端 `npm test`：**2269 tests / 2268 pass / 0 fail / 1 skip**（exit 0）；`npm run test:security`：**422/422 pass**（exit 0）。
  - `check:quality` 全部 7 项子门禁实测 exit 0：biome 全仓 **0 error**、`tsc -p tsconfig.json` **0 error**、boundaries **7/7**、复杂度门禁通过（基线文件由 139 降至 **135**，4 项已达标文件移出基线）、framework-audit 无基线失败（`kernel.lines` 由 14340 下调至 **14313**，`coreSdkImporters` 保持 **37** 未涨——frontmatter 解析改用零依赖 `core/skills/security/manifest.ts`）、`check:contracts` 与 `check:coverage` 均 exit 0。
  - UI 单测 **52 files / 231 tests 全 pass**（新增 mcp-admin 2 例、skill-security 3 例），UI `tsc --noEmit` 与 `npm run build` 通过；Playwright 新 spec `mcp-skill-security.spec.ts` **3 passed**（MCP 热策略+模板渲染、安全策略保存+目录扫描、409 风险确认二次请求带 `acknowledgeRisk:true` 闭环），`settings-layout` + 新 spec 合计 **34 passed**，`settings-redesign` **10 passed**。
- 本轮门禁/E2E 抓出并修复的关键缺陷：MCP 监督器定时器未 unref 且未 defer 卸载导致测试进程悬挂（修复后 `runner-seam` 4.5s 干净退出）；server 直连 `core/` 与 core 直连 `kernel/types` 跨层边界违规（统一走 `host/adapters` 白名单与本地最小接口）；设置页技能安全卡片重复挂载两次、`McpAdminSection` 残缺响应覆盖 `toolStates` 崩溃、`applyPolicy` 在 `setState` updater 内读取异常响应嵌套字段触发 render 阶段 ErrorBoundary（均加防御合并/结构校验）。
- **Wave 5.1 远端 CI 真实经过（如实补录，含失败根因与修复）**：
  - `4f569d8 feat(security)`（CI run `52149727400`）：前 26 步全过，Playwright 全量 306 pass / **2 fail**（`skills-redesign.spec.ts:557` 提案采纳后列表未移除仍显示 `· 2`；`:710` 导入成功 toast 被改为固定文案不含 `已导入 draft-skill`，且部分失败 sync 汇总文案被改固定）。修复提交 `d871a29`：恢复提案采纳后本地移除并刷新、`importFolder` 返回 `已导入 ${name}`、`syncSummaryText` 恢复汇总文案（部分失败不 throw），保留安全确认能力；本地 16/16 定向 E2E 过。
  - `d871a29`（CI run `52152196617`）：本地漏跑 `check-complexity.mjs`，`useSkillActions.ts` 主函数 72 行超门禁。修复提交 `d251c11`：拆出 `makeDecide`/`makeImportFolder`/`makePreviewOnline` 工厂函数，推送前实测复杂度门禁与 UI tsc exit 0。
  - `d251c11`（CI run `52152931644`）：复杂度/安全/覆盖率等全过，在 step 8 `npm test` 失败于 Wave 4.0 遗留并发测试 `core/chat/tests/parallel-tool-calls.spec.ts:118` 的毫秒墙钟硬断言 `elapsed < 170`（CI 共享 runner 高负载下两个 90ms 只读工具实测 172ms）。该 flaky 断言在 Wave 5.2 一并根治为基于 Promise 屏障的 `maxActive === 2` 确定性并发证明（与机器速度无关）。后续铁律：**每次 push 前本地必须串行跑完 `npm test`、complexity、framework 及全量 Playwright 全绿后再推送**。

### Wave 5.2（OTel 生产化 + 成本预算/归因 + 缓存诊断 + 工具画像 + 插件运维）

- 状态：本地全量门禁与 CI 步骤逐项对齐全绿并已推送；远端 CI/Release run id 在确认绿灯后于下一批文档注记补录。
- 本地全量实测：后端 `npm test` **2278 tests / 2277 pass / 0 fail / 1 skip**、`test:security` **422/422**；`release-tests`（`.release/*.test.mjs`）、threat-model、boundaries（7/7）、complexity（exit 0）、framework（exit 0）、contracts、coverage、doc-facts、插件 manifest×2、后端 typecheck、全仓 lint（biome 0 error）全部 exit 0；UI typecheck 与 Vitest **53 files / 234 tests 全 pass**、selftest、eval:ci、build 全过；全量 Playwright **309 passed（10.2m）**；CI 末尾生产依赖安装可启动性检查（`npm ci --omit=dev` 后导入 `server/index.ts`）exit 0（验证后已恢复 dev 依赖）。复杂度拆分过程中 5 个超标前端文件/函数已全部拆分合规清零（未上调任何基线）。
- 对标实现与功能落点：
  - **OpenTelemetry JS BatchSpanProcessor（`core/otel/{sampler,exporter,payload,index}.ts`）**：TraceID 前 8 hex 确定性分桶采样（`off`/`always_on`/`always_off`/`parentbased_traceidratio`）；`OtelBatchExporter` 有界队列（满队列背压丢弃并计 `droppedSpans`）、按 `maxBatchSize` 自动/周期 flush、429 与 `Retry-After`（秒或 HTTP 日期）/5xx 指数退避重试（`maxRetries`）、失败批隔离不阻塞后续批、OTLP/HTTP JSON（自动补 `/v1/traces`）携带 `maharness.cost.usd` 与 `maharness.tokens.cached` 属性、运行期热更新（`transportSignature` 未变不重建连接，采样参数热生效）与 `__MASKED__` header 原值保留、runtime 指标；OTel 插件升 `0.7.0`，服务接口提供 `status/config/applyConfig/flush`，路由持久化 11 个扁平 `otel.*` 键与 `readInitialConfig` 一致。
  - **工具画像与热启停（`core/chat/tool-governance.ts` + `server/routes/tool-ops.ts`）**：聚合 `calls/failureRatePct/avgMs/p50Ms/p95Ms/maxMs/tokensIn/tokensOut/costUsd` 并合并目录零调用工具；禁用名单持久化于 `tools.disabled`，Agent 装配 `filterEnabledTools` 与工具解析双层拦截（执行返回 `TOOL_DISABLED`），保护工具 `recall_tool_result`/`search_history`/`read_history` 不可禁用。
  - **成本预算与归因导出（`server/observability/cost-budget.ts`）**：月/日限额与多级阈值状态机（`ok/watch/warning/exceeded`），告警按周期+阈值去重且忽略后不复活；归因支持 `model/provider/session/day` 四维，CSV 导出 RFC 4180 + UTF-8 BOM + 防公式注入。
  - **缓存失效诊断（`server/observability/cache-diagnostics.ts`）**：聚合 `cacheChangeReason` 桶分布、可避免/结构性/预期分类、估算未命中 Token 与优化建议。
  - **插件进程监督（`server/observability/plugin-ops.ts` + kernel 指标钩子）**：子进程 4s 周期上报 `__metrics__`（RSS/heap/CPU）与 `plugin.process.exit`（`intentional` 区分主动停机）；`PluginOpsSupervisor` 实现 systemd `StartLimitBurst` 式窗口预算 + 指数退避 `reload` + 超限熔断（自动 `disable` 并审计）+ `restartNow`/`resume` + `dispose` 清理定时器与订阅；RSS、工具错误率与重启次数统一展示。
- 接口与安全：新增 14 条契约（`/api/tool-ops/*` 2 + `/api/observability/*` 12），`server/api-contract.ts` 以等价 `obj()` helper 重构保持 ≤400 行（188 条契约完整无丢失，api-contract.spec 4/4）；`/api/tool-ops` 与 `/api/observability` 纳入 `requireAdmin`。
- 前端界面：设置「系统」组新增一级 tab「观测与成本」（`observability`，序号 08，备份/高级顺延 09/10），含工具画像与启停、OTel 配置与指标、成本预算与归因 CSV、缓存失效诊断、插件重启策略 5 张卡片；滚动容器配 `tabIndex=0` 与 `role="region"`，settings-layout 补与 settings-redesign 一致的 1.2s 有界动画落定等待，390/900/1440 三宽度 axe 与无明暗溢出实测通过。
- 测试覆盖：后端新增 `otel-prod.spec.ts`（4 例）与 `wave52-observability.spec.ts`（5 例：工具治理、预算/归因/缓存、监督器状态机、Express+`registerApiAuthorization` 全 REST 集成含 viewer/member 403）共 9 例通过；UI 新增 `observability-cards.spec.tsx`（3 例）与 `e2e/observability-cost.spec.ts`（1 例）通过。
- **Wave 5.2 远端复核（如实补录）**：commit `8519b43` 推送后 CodeQL `52158872011` success、独立 E2E workflow `52158871991` success，但主 CI run `52158872010` 的 `quality` job 在「Playwright UI 回归」失败于 `cards-coding.spec.ts:668` 导出 Markdown 等待 `download` 45s 超时（导致 Release `52160766453` 按设计 skipped 未误发版）。已在 Wave 5.3 做双保险加固（`fork` 先 `setBusy(null)` 再广播切换事件 + E2E 等待导出项 `toBeEnabled` 后点击），Wave 5.3 推送后复核 CI 绿与 Release 自动发版结果。

### Wave 5.3（会话谱系与版本切换 + 保留图片导出 + CodingSession 冲突人工解决/批量/PR 同步）

- 对标实现与功能落点：
  - **分支谱系树与消息版本切换（对标 ChatGPT branch navigator 与 `< 1/n >` 版本导航）**：`sessions` 以 `applySessionColumns` 幂等加 `parent_session_id/branch_root_id/fork_message_id/fork_index` 四列（不改 schema 版本号、零 SQL 迁移文件）；fork 写入谱系元数据；`server/session-lineage.ts` 沿 `parentSessionId` 防环找根并 BFS 聚合会话家族，按共享用户前缀分组生成同位版本组（仅保留含当前会话且 ≥2 选项的组）；`GET /api/sessions/:id/lineage`（跨租户 404）与侧栏谱系弹窗 `SessionLineageDialog`、用户消息底部 `UserMessageFooter` 版本导航（切换目标版本所在会话并复用 `maharness:session-forked` 装载链路）。
  - **保留图片导出（对标 ChatGPT 导出 ZIP 与分享长图）**：`server/session-archive.ts` 零依赖 Store-only ZIP（自算 CRC32、UTF-8 flag `0x0800`），`GET /api/sessions/:id/export?format=zip` 输出 `session.md` + `session.json`（图片引用改写为相对路径 `images/image-001.png`）+ `images/` 原始二进制；`utils/session-image-export.ts` 纯 Canvas 2D 渲染圆角气泡分享长图（按 code point 折行、原子行/图片块贪心分页防字符跨页截断、单页像素上限自动拆多页 PNG，零新增 npm 依赖）。
  - **CodingSession 冲突人工解决（对标 GitHub Resolve conflicts / GitLens）**：在会话专属 worktree 内 `git merge --no-ff --no-commit`（主工作区 HEAD 与文件全程零污染），冲突标记解析为 text/conflict segments；`GET .../conflicts`、`POST .../conflicts/start`（worktree 脏 409 `WORKTREE_DIRTY`、干净自动 merge 直接提交、已在 merging 幂等）、`POST .../conflicts/resolve`（严格校验 path 属于 U 文件、防路径穿越/symlink 逃逸、拒绝残留冲突标记行 `CONFLICT_MARKER_LEFT`、支持 `blockChoices: ours/theirs/both` 或手工全文，U 归零后生成双亲 merge commit）、`POST .../conflicts/abort`（`git merge --abort`）。UI `CodingConflictDialog` 并排 ours/theirs 预览与三选一、逐文件提交、中止合并。
  - **批量管理与 PR 状态同步（对标 Vibe Kanban 批量管理、GitHub PR 状态面板）**：`POST /api/coding/sessions/batch`（1–50 id 去重；`merge` 仅生成合并审批卡不绕过审批；`cleanup` 必须 `confirmBranches` 数组逐项复述分支名，失败单项隔离返回 `{results,succeeded,failed}`；readonly 403）；`POST .../pr-status` 从 Vault 读 `github.token`（不明文返回、错误不含 token）查询 `/pulls` 列表与单 PR `mergeable/mergeable_state`，UI `CodingPrStatusPanel` 常驻入口与状态徽标、`CodingBatchBar` 多选与复述确认面板。
- 本轮 E2E 抓出并根治的缺陷：
  - `useBranchVersionSwitch` 在 lineage 接口返回非预期 JSON（`versions` 缺失）时执行 `groups.map` 抛 `TypeError`，导致整个会话视图触发 ErrorBoundary（"这个页面没有加载出来"）——已加 `Array.isArray(res?.versions)` 防御兜底并复测通过。
  - `CodingSessionsPanel` 为压缩函数行数误将空态文案里的搜索词 `「${query}」` 省略导致既有 `cards-coding` 断言失败——抽 `emptyListHint` 纯函数恢复原插值文案且函数行数 ≤60。
  - `fork` 广播切换事件先于 `setBusy(null)` 导致的菜单解锁竞态已调整为解锁在前、广播在后。
  - 本地全量 `npm test` 抓出普通 Markdown 导出误把原有 `> 附图片 N 张（导出仅保留数量）` 改成了引用行（破坏 `session-branch.spec.ts` 向后兼容契约）——已修复为无 `linkBySource` 时严格保持原有图片计数格式，仅 ZIP 内 `session.md` 改写为 `images/` 相对链接。
- 专项测试证据：后端 `wave53-alignment.spec.ts` **4 passed**（谱系/ZIP CRC32 与 PNG 二进制校验、真实 git worktree 冲突解决与 abort 全流程主工作区零污染、批量 merge/cleanup/readonly 403、PR 状态 mock 不含 token 与缺失 token 400）；Windows `Expand-Archive` 实测中文文件名与 PNG 字节解压正确；UI `wave53-alignment.spec.tsx` **7 passed**；Playwright `wave53-alignment.spec.ts` 3 例 + `cards-coding.spec.ts` 9 例合计 **12/12 passed**。
- **本地全量门禁与 CI 逐项对齐串行实测全绿**：`release-tests` exit 0；后端 `npm test` **2282 tests / 2281 pass / 0 fail / 1 skip**；`test:security` exit 0；threat-model、boundaries、complexity（基线只降不升，未上调任何基线）、framework（`kernel.lines` 压回 ≤ 基线 14310）、contracts、coverage、doc-facts、插件 manifest×2、后端 typecheck、biome lint（0 error）、ui:typecheck 全部 exit 0；UI Vitest **54 files / 241 tests 全 pass**；selftest、eval:ci、build 全过；全量 Playwright **312 passed（10.3m，含本波新增 3 例与加固后的导出 2 例）**；`npm ci --omit=dev` 后生产启动检查 exit 0（已恢复 dev 依赖）。提交推送后的远端 CI/CodeQL/E2E/Release run id 与 tag 将在下一批文档同步时一并落盘（避免单独文档提交额外触发全量 CI）。
- **远端 CI 与自动发版复核（已确认）**：commit `697911c` 推送后 GitHub CI run `52168729583` **success**、CodeQL success、独立 E2E workflow success；Release workflow 触发后 **success**，自动发布 tag **v0.7.0** 与 release commit `52bfa38 chore(release): 0.7.0 [skip ci]`（此前 Wave 5.2 未发出的版本顺延累积在 v0.7.0 中正常发出，无漏发/误发）。

### Wave 5.4（卡片历史中心 + Vault 密钥使用追溯 + 审计保留策略）

- 对标实现与功能落点：
  - **卡片历史中心（对标 Linear Inbox 与 OpenHands confirmations 历史筛选）**：不改 `GET /api/cards` 默认只返回 pending 的兼容语义；`CardsRepository` 新增统一 `whereOf`（LIKE 通配符 `%` `_` `\` 转义后 `ESCAPE '\'` 防注入）、`count`/`statusCounts`/`pruneTerminal`（`COALESCE(resolved_at, created_at) < cutoff` 且严格 `status != 'pending'` 绝不删待处理卡）。新路由 `server/routes/card-history.ts`：`GET /api/cards/history`（先惰性 `expireStale()` 把超时 pending 标记过期，支持 `q`/`kind`/`status`（含 `all`/`resolved`）/`sessionId`/`codingSessionId`/`limit`/`before` 游标，返回 `{cards,total,nextBefore,statusCounts}` 且不签发 cardToken）；`POST .../history/expire` 与 `POST .../history/prune`（readonly 403 `USER_AUTHORIZATION_REQUIRED`，写 `card.history.expire`/`card.history.prune` 审计）。前端 `CardHistoryCenter.tsx` 挂在工作台 `CardReminder` 下方，采用渐进式披露（默认收起，展开后加载筛选列表、状态徽标计数、分页加载更多、超时清理与「N 天前终态清理」确认）。
  - **Vault 密钥使用追溯（对标 1Password item usage history）**：`SecretVault.get(tenantId, ref, context?)` 新增可选上下文（`codingSessionId/sessionId/cardId/subject`）与 `setUseAuditHook`；内部调用点全部传入真实上下文（`coding-action-executor.ts` 的 `coding-push`/`coding-pr` 与 `coding-ops.ts` 的 `pr-status-sync`）。钩子绑定在路由层 `bindVaultUseAudit`（不增长 `cards-service.ts` 400 行硬上限），写 `secret.use` 审计仅含 `vault:<ref>`、`subject` 与上下文 JSON，**绝不记录明文**；`GET /api/security/secrets/usage` 位于 admin 保护前缀 `/api/security/secrets` 下，支持 `secretRef`/`cardId`/`codingSessionId` 组合过滤（精确匹配 object 与解析后 reason 字段）。前端安全中心新增 `SecretUsageCard.tsx`（筛选输入 + 使用表格）。
  - **审计保留策略（对标 Langfuse data retention settings）**：新建 `server/store/audit-retention.ts`（`retentionDays` 0–3650、0 表示不按时间清理，`maxRows` 1000–100000，先按 `occurred_at` 索引删超龄再按最新 `maxRows` 截断，`previewAuditRetention` 精确区分 `byAge`/`byOverflow`）；`appendAuditEntry` 在事务内自动应用当前策略（`occurred_at` 已有 `idx_authorization_audit_time` 索引）；`runAuditRetention` 通过 `Store.runAuthorizationAuditRetention` 薄委托暴露（`db.ts` 总行数压回 1044 < 基线 1046）。新路由 `server/routes/security-audit-tools.ts`：`GET/PUT /api/security/audit/retention`（`setPersistent` 落盘 `audit.retentionDays`/`audit.maxRows` + `configureAuditRetention` 热更新 + 审计）、`POST .../retention/preview`（无副作用精确预览）、`POST .../retention/prune`（写 `audit.retention.prune` 汇总审计，readonly 403）。前端 `AuditRetentionCard.tsx`（天数/最大条数输入、预览数字拆解、保存策略、确认后立即清理）挂在安全中心审计日志卡前。
  - 契约登记 8 条于 `server/api-contract.ts` 并通过 `check-contracts.mjs --write` 同步生成物；复杂度与框架基线零上调（`check:framework` kernel 保持 14310 ≤ 14310）。
- 专项测试证据：后端 `server/tests/wave54-alignment.spec.ts` **4 passed**（超龄精确预览/执行一致、Vault 使用审计含上下文且全文无明文 + 组合过滤、卡片历史自动过期/关键字/游标分页/readonly 403/只删旧终态、保留策略路由持久化+热更新即时裁剪+preview 无副作用+prune 审计）；前端 Vitest `wave54-alignment.spec.tsx` **3 passed** 且 `security-center-cards`/`wave53-alignment` 无回归（合计 **13/13**）；Playwright `e2e/wave54-alignment.spec.ts` **2 passed**（工作台历史筛选与清理全链路、安全中心密钥过滤与保留策略预览/保存/立即清理全链路）。
- 本轮开发抓出并修复的缺陷：后端 `card-history.ts` 初版 `kind` 类型推断与查询处理函数超复杂度（拆 `resolveKind`/`resolveStatuses`/`registerHistoryListRoute`）、测试用默认租户 `default` 而 mock 请求为 `t1` 导致查不到数据、Vitest 未启用 jest-dom 匹配器改原生 `textContent` 断言、E2E 外层卡片与「卡片 ID」输入框曾共用 `secret-usage-card` testid（输入框改名为 `secret-usage-card-id`）、`AuditRetentionCard` 拆 `useRetentionSettings` hook 后 biome format 与 functionLines ≤60 双过。全量 21 步门禁串行实测 **`ALL_GATES_PASSED`**（2026-12-28 05:23 完成）：`release-tests`、后端 `npm test`（**pass 2285 / fail 0**，含本波 4 新例）、`test:security`（**422 pass**）、threat-model、boundaries（7/7）、complexity（基线零上调）、framework（kernel 14310 不变）、contracts、coverage、doc-facts、插件 manifest×2、后端 typecheck、biome lint（0 error）、ui:typecheck、UI Vitest（**55 files / 244 tests 全 pass**，含本波 3 新例）、selftest、eval:ci、build、全量 Playwright（**314 passed（10.4m）**，含本波 2 新例）、`npm ci --omit=dev` 生产启动检查（已恢复 dev 依赖）全部 exit 0。提交推送后的远端 CI/Release run id 将在确认后补录。

