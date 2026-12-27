# maharness P1 / P2 清零总台账（2026-12-28 起）

- 基线：`maharness` 分支，Wave 5.0 收口后 tag `v0.6.0`（HEAD `fa920b7`）。
- 目标：关闭 `whole-project-alignment-audit-2026-12-27.md` 3.1–3.10 表及第 5 节、以及 `feature-maturity-roadmap-2026-12-27.md` 中所有标注为 P1 / P2 的未完成缺口；每一项必须给出专精开源对标、实现落点、测试/实机证据与状态，不靠口头宣称完成。
- 单机本地自包含硬边界（非未完成项，属威胁模型/产品边界声明）：不做多主机协调、设备配对、跨机心跳/远程 JWT、Team Room 多人协作、云端多租户同步、远程审计归档、云对象存储异地备份、跨设备实时同步、OS 内核级沙箱（改由进程隔离、路径沙箱、权限审批与威胁模型边界声明覆盖）。
- 每波闭环标准：后端 + 契约（`contracts/api.ts` 与生成物字节一致）+ 前端 UI + 单测/集成测试 + 复杂度基线只降不升 + 文档同步 + 单独提交可追溯 + GitHub CI/E2E/CodeQL/Release 复核。

## 批次总览

| 波次 | 主题 | 覆盖缺口（对应审计章节） | 专精开源对标 | 状态 |
| --- | --- | --- | --- | --- |
| Wave 5.1 | 技能供应链安全与 MCP 策略面板 | 技能安装前静态风险扫描、来源信誉/签名强制策略、依赖冲突诊断（3.4）；MCP 工具级策略面板、prompt 模板管理、自动重连策略配置 UI（3.4、第 5 节） | Socket.dev / OSV-Scanner / Semgrep 规则集；Sigstore policy-controller / cosign 与 VS Code 扩展信任策略；npm arborist；MCP Inspector / FastMCP | 已完成 |
| Wave 5.2 | OTel/成本/工具画像与插件运维 | `core/otel` 生产化、预算告警、成本归因导出、采样配置 UI（3.9）；缓存失效原因诊断（3.9）；工具延迟/失败率/成本画像与按需禁用 UI（3.3）；插件资源/错误率、崩溃重启策略与自动禁用面板（3.1/3.4） | OpenTelemetry JS SDK (OTLP/HTTP) / Langfuse；Helicone 预算告警；Langfuse tool metrics；VS Code Extension Host 监控 / PM2 restart policy | 待做 |
| Wave 5.3 | 会话谱系/导出图片与 CodingSession 冲突流 | 导出图片与保留图片导出（3.6）；分支谱系树与消息版本切换（3.6）；CodingSession 冲突人工解决工作流与批量管理、合并冲突可视化（3.6、第 5 节） | ChatGPT branch navigator / share image、LobeChat 导出；GitLens / GitHub conflict editor / Vibe Kanban | 待做 |
| Wave 5.4 | 卡片历史/密钥追溯与审计保留 | 卡片历史中心/筛选、卡片过期清理（3.6/第 5 节）；按卡片/编码会话追溯密钥使用（3.6/3.10）；审计保留策略配置 UI（3.10） | Linear Inbox / OpenHands confirmations；1Password item usage history；Langfuse retention settings | 待做 |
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

