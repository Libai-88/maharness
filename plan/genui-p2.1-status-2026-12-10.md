# 生成式 UI P2.1 进展备忘（2026-12-10）

> 用途：给后续开发/评审一个单页现状，不替代 `generative-ui-v1.md` 的完整设计与 `genui-tool-surface-adr.md` 的决策记录。
> 结论先说：P1/P2 的视图链路、交互、a11y、性能和真实浏览器验收都已经跑通；P2.1 的发现率没有达到 40%，247 token 压缩没有带来提升。P0 的 6 项决策未改，`present_view` 仍是 0 常驻。
> 2026-12-12 更新：C-lite 常驻 A/B 为 8/30 发现、6/30 严格（20%）、无效视图 1/8（12.5%），未达 ≥12/30 与 ≤10% 门槛；ADR 已 rejected，默认仍 0 常驻。见 `genui-tool-surface-adr.md` 与 `web-agent/evals/reports/genui-discovery/2026-12-12-resident-on-30case.json`。

## 1. 当前状态

| 阶段 | 状态 | 说明 |
|---|---|---|
| P0 选型 | 完成 | 选 A（json-render 路线），证据在 `plan/genui-engine-decision.md` |
| P1 单工具闭环 | 完成 | `present_view`、8 个 recipe、schema v17、SSE、持久化、刷新回放 |
| P2 交互层 | 完成 | Table/List/FileTree 本地状态、宿主动作、限流、a11y、性能 |
| P2.1 发现率 | 已执行，未达标 | 旧 473 token 8/30；247 token 双轮合并 11/60 |
| P3 | 未开始 | 建议先做“文件工具结果自带 review 视图” |
| GenUI CI e2e | 未完成 | 内置浏览器 12/12 已过，但不是 Playwright CI |

P0 的 6 项决策保持不变：发现式 0 常驻、`messages.view_json`（schema v17）、P4 只做 artifact panel、组件上限 20、一条消息 1 个视图、`sources` 用 `tool_call_id` 优先 + `name` 回退。

## 2. 已完成

### P1 单工具闭环

- `web-agent/core/present/`：8 个 recipe（`dashboard`、`compare`、`timeline`、`review`、`chart`、`sources`、`plan`、`form`）、编译、服务端校验、source 回读、工具定义。
- `present_view` 通过 `manage_tools search → enable` 发现；`tool_result.view` SSE 下发；`messages.view_json` 持久化；刷新/回放一致；聊天前端懒加载视图。
- 修复 `kernel/tool-discovery.ts` 的 `onDemand` 工具跨轮丢失缺陷。

### P2 交互与可访问性

- `Table`：`sortable/filterable/selectable/widths`；排序有 `aria-sort`，筛选/勾选有可读标签，选中显示“已选 N 行”，窄屏 `min-w-[30rem]` 横向滚动，列宽可拖动/方向键调整。
- `List`：`filterable/checkable`；`FileTree`：文件夹折叠 + `aria-expanded`。
- 宿主 `prompt` 优先通过 `onDraft` 填入输入框，显示“来自视图 · 已填入输入框，按发送继续”，不自动发送；`open` 二次校验安全 URL；`copy` 接剪贴板；`export` 按内容推断 JSON/CSV/TXT。
- 前端 1 次/500ms、20 次/分钟限流；`prompt` 文本前后端都限制 2000 字。
- axe 覆盖 8 个正常 fixture，关闭 jsdom 无法计算的 `color-contrast`，serious/critical 为 0；`Progress` 补 `aria-label`。
- 8 个正常 fixture、6 个损坏 fixture；损坏用例全部走 fallback。

### P2.1 发现率与度量

- `evals/genui-cases.ts`：30 条 `GENUI_DISCOVERY_CASES`，工作台/审阅/检索/运行/对比/澄清 6 类各 5 条，覆盖 8 个 recipe；prompt 不点名 `present_view`，每条有背景上下文。
- `scripts/genui-discovery.ts`：live runner，支持 `--live/--limit/--case/--ids/--model/--provider/--approve-read-only/--trace/--tool-names/--label/--report`；默认不发请求；run 强制 `authorization.readOnly: true`；只自动批准单条只读 powershell/read_file。
- runner 报告新增 `completed`、`discoveredCompleted`、`strictDiscoveryRate`，不再把“中断前已调用”算成完整命中。
- schema 从 473 token 压到 247 token，`core/present/tests/present.spec.ts` 守住 ≤250。

## 3. 关键度量

### 发现率（同一模型 `catpaw/longcat-2.5`，provider `magpie-99t6`，120s 超时）

| 版本 | 原始命中 | 严格 completed | completed | 报告 |
|---|---:|---:|---:|---|
| 473 token 旧基线 | 8/30（26.7%） | 6/30（20.0%） | 27/30 | `2026-12-09T14-40-25-993Z.json` |
| 247 token r1 | 5/30（16.7%） | 4/30（13.3%） | 27/30 | `2026-12-10-247-token-30case-longcat.json` |
| 247 token r2 | 6/30（20.0%） | 5/30（16.7%） | 24/30 | `2026-12-10-247-token-30case-longcat-r2.json` |
| 247 token 合并 | **11/60（18.3%）** | **9/60（15.0%）** | 51/60 | — |

- 合并原始命中 Wilson 95% 区间：**10.6–29.9%**；严格命中：**8.1–26.1%**，上界仍低于 40%。
- 分类（严格，两轮合并）：工作台 5/10、检索 1/10、对比 1/10、澄清 2/10、运行 0/10、审阅 0/10。
- 路径诊断：r1 有 **20/30**、r2 有 **19/30** 完全没有调用任何工具，直接长文本回答；真正调用 `present_view` 的只有 5/30、6/30。
- 审阅类两轮 **0/10**：r1 3/5、r2 4/5 去扫文件系统，2 条 120s 超时；不是 recipe 不能渲染，而是模型不信背景摘要、去扫真实仓库。
- 结论：压缩 schema 没有提升发现率；单轮 5/30 与 6/30 波动大，不能把差异归因于压缩，也不能把 8/30 外推到 247 版。

### 性能与体积

- 80 个 Text：jsdom 20 次样本 P95 **48.13ms**；内置 Chromium 1280×960 真实浏览器 P95 **32.3ms**（丢弃前 4 个预热）。
- 两者都低于 50ms，但真实浏览器只测简单文本列表，不等于 80 个 Table/Chart 的最坏情况。
- `vendor-genui` **47.03KB gzip** + GenUI 运行时 **10.49KB gzip** = **57.52KB gzip**，在 60KB 预算内。

### 测试与验收

- 后端：**1619 项，1618 通过，1 跳过，0 失败**（本轮 runner 改动后复跑）。
- UI：**10 个测试文件、44 项通过**。
- `npm run typecheck`、`npm run ui:typecheck`、`npm run ui:build`、`npm run check:contracts` 通过。
- 内置浏览器 12 项验收 **12/12**：8 正常 fixture、6 损坏 fixture、表格筛选/排序/勾选、Tabs 点击与 ArrowRight、FileTree 折叠、prompt 回填、form 提交、390px 横向滚动、axe serious/critical 0。
- 这是真实浏览器验收，不是 CI 可重复的 Playwright e2e；Playwright 浏览器缓存 junction 指向不存在的 `D:\Hermes\ms-playwright`，按“不安装 Chromium”约束未安装。

## 4. 关键文件

- 契约：`web-agent/contracts/ui.ts`、`web-agent/ui/src/generated/ui.ts`
- 服务端：`web-agent/core/present/{recipes,compile,validate,sources,tool,index}.ts`
- 聊天接线：`web-agent/core/chat/{index.ts,plugin.json,agent-tool-turn.ts}`
- 内核：`web-agent/kernel/{types.ts,loop.ts,tool-journal.ts,tool-discovery.ts}`
- 持久化：`web-agent/server/{run-store.ts,run/executor-flow.ts,run/executor-support.ts,db.ts,store/sqlite/sessions.ts}`、`server/migrations/003_v17_view.sql`
- 前端：`web-agent/ui/src/genui/*`、`ui/src/components/chat/{message,ChatThread}.tsx`、`ui/src/{types,replay,chat/model,api,run-api,App}.tsx`
- 评测：`web-agent/evals/genui-cases.ts`、`web-agent/evals/genui-cases.spec.ts`、`web-agent/scripts/genui-discovery.ts`

## 5. 未完成 / 风险

- GenUI CI 自动化 Playwright e2e 未新增；内置浏览器验收不能替代 CI。
- 审阅类 0/10，待 P3“文件工具结果自带视图”。
- 30 条结论只来自 `catpaw/longcat-2.5`，不能替代默认模型结论；`auto/auto`、`auto/deepseek-v4-flash-0731`、`auto/qwen3.8-flash` 在 `magpie-99t6` 上仍被上游 400 拒绝。
- `form` recipe 没有 `actionId` 时仍渲染禁用表单，是否直接报错未定。
- 服务端 `core/present/validate.ts` 与前端 `ui/src/genui/catalog.ts` 的 20 组件白名单仍是两份。
- run 失败/中断前已产生的 view 是否持久化未定；当前主要处理 `assistant_done`。
- 视图 `prompt` 填入输入框后是否自动聚焦未定。
- P2.1 改动未 `git commit`；`biome check` 仍有既有 `noArrayIndexKey` 与 `Media` video caption 告警（不是 typecheck 错误）。
- 发现率仍低于 40%，ADR 状态仍为 proposed；P0 未改。

## 6. 推荐下一步（待拍板）

推荐 **C-lite**：把 247 token 版做成可开关的常驻实验，默认仍关。

1. 加 `present_view.resident` 开关，默认 `false`，P0 的 0 常驻不变。
2. 同一模型、同一 30 条任务跑常驻 on/off 对比。
3. 门槛：严格发现率 **≥40%（12/30）**、无效视图 **≤10%**、无新增校验/fallback 错误、P95 延迟恶化不超过 20%，才考虑默认开启。
4. 不达标就回退 A，转 P3 的 `read_file`/`diff` 自带 `review` 视图；不再继续加 prompt 硬拉发现率。

备选：直接保持 A，接受发现率作为诊断指标，不做常驻实验，把精力放到 P3。
