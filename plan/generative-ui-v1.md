# 生成式 UI 路线（v1）

Status: P2.1 交互与度量已执行（发现率未达标）— L1/L2、8 个 recipe fixture、列宽、30 条发现率任务集与 live runner 已落地；旧 473 token schema 为 **8/30（26.7%，严格 6/30）**；247 token schema 双轮为 **11/60（18.3%，严格 9/60=15.0%）**，两轮均低于 40% 门槛，压缩没有带来提升，已回填 `plan/genui-tool-surface-adr.md`；真实浏览器 P95 **32.3ms**，内置浏览器 12 项验收 **12/12**，GenUI CI 自动化 e2e 仍未新增（2026-12-10）
进展备忘：[genui-p2.1-status-2026-12-10.md](genui-p2.1-status-2026-12-10.md)
Date: 2026-12-09（更新 2026-12-10）
Scope: `web-agent/contracts`、`web-agent/core/present`、`web-agent/server`、`web-agent/ui/src/genui`、`web-agent/plugins/*`
Depends on: `plan/agent-os-reset-v1.md`（进行中）
Non-goals: kernel 新机制、自由生成 React/HTML、替代 Markdown、可视化搭建器、跨端渲染

> 本文是提案，不是承诺。第 7 节的引擎选型已由 P0 bake-off 确认（2026-12-09，见 `plan/genui-engine-decision.md`）；第 10 节的周期是量级估计，不是排期承诺。

---

## 0. 结论

三句话：

1. **接缝已经出现。** 12-09 的提交把 `run` 主函数从约 1,596 行压到 426 行，工具调用拆成 preflight / invoke / turn 三段，provider 工具探测接进运行时。现在挂一个新阶段不需要动状态机，这是做 UI 扩展最好的窗口。
2. **路线是「一个 IR、两类供给、三层交互、零内核新机制」。** 能力自带视图（零模型成本）+ 模型按需编排视图（一个工具、只在需要时出现）。模型面 +1，人类面 +20。
3. **不自研渲染引擎。** 以 `@json-render/core` + `@json-render/react`（Apache-2.0，0.24.0）的 flat spec / catalog / renderer 为底座，目录自己写；`@json-render/shadcn` 只作为 copy-in 的组件参考。`MCP Apps` 留给不可信/富交互 iframe；`OpenUI Lang` 作为 P5 的 token 优化备选，不进 v1。

目标数字（先立尺，再施工）：

| 指标 | 目标 | 测量方式 |
|---|---|---|
| 首轮工具面增量 | 0 个常驻工具；环境事实 ≤ 40 token | 对比 base prompt + tool schema 的 token |
| 需要编排时的工具成本 | ≤ 250 token（schema + 一行版式清单） | 序列化后计数 |
| 结构化回答的视图覆盖率 | ≥ 60% | 30 个真实任务人工标注 |
| 模型手写 spec 占比 | ≤ 30%，其余走 recipe 或工具自带 | 运行日志 |
| 视图数值可回溯率 | 100%（`$state` 或显式 `literal` 标记） | 确定性校验 |
| 渲染失败降级 | 无空白卡，全部降级为文本/提示 | 6 类损坏用例 |
| 首屏渲染 | 80 elements < 50ms（本机） | performance.mark |

---

## 1. 最近提交读到了什么

### 1.1 事实

截至 2026-12-09，仓库 `maharness` 分支版本 0.2.0，插件 API 3.0.0；P0 启动时 DB schema 16，P1 完成后 schema 17。仅 12-09 一天有 26 次提交，近一周 163 次。最近 30 条的主线不是加功能，而是**拆循环 + 让运行时事实可信 + UI 不再假装知道**。

| 提交 | 改了什么 | 对生成式 UI 的含义 |
|---|---|---|
| `9100976` | 工具调用拆三段：`agent-tool-call.ts`(16) / `agent-tool-preflight.ts`(399) / `agent-tool-invoke.ts`(255) / `agent-tool-turn.ts`(201)，`agent.ts` −639 行 | 工具结果有了明确的落点；视图可以挂在 tool result 上，不必碰主循环 |
| `a99b79b` | 上下文组装独立成 `agent-context.ts`(233)，`run` 降到 963 行 | 上下文阶段可单独决定「要不要给模型看视图目录」 |
| `650b53b` | 模型与收尾阶段独立：`agent-finish.ts`(68)、`agent-runtime.ts`(43)，`run` 降到 1,103 行 | 收尾可以统一处理「回答 + 视图」的持久化 |
| `903c836` | 工具探测结果接入运行时工具面；`confirmed/not_confirmed` 经 `refreshChatProviders` 生效，`tools=false` 时两条协议都不发 schema | UI 必须 provider-agnostic，不能依赖 OpenAI Apps SDK 这类专有生成式 UI 通道 |
| `9b16b11` | 新增 179 行 `tool-check-runtime.spec.ts`，锁住探测的运行时副作用 | 任何视图特性都要有同等级的确定性测试，不能只靠手测 |
| `5e5aa2c` | 未探测的工具能力明确显示「未验证」，同步 Settings/GettingStarted/e2e | 产品的诚实文化：视图必须带来源/验证状态，不能伪装成已验证数据 |
| `2c83539` | 三件目录工具合并为 `manage_tools` | 发现/启用走同一套机制；`present_view` 也应可发现、可释放，而不是又一个常驻工具 |
| `d30153f` / `4f80bd2` | persona 按需注入（`item_` / `workbench_` 前缀条件注入） | 视图版式说明也应在调用点加载，不要膨胀 base prompt |
| `fca7a91` | OpenAI 请求体按模型能力收敛 | 视图 spec 的复杂度可以按模型能力分档，弱模型只给 recipe |
| `129bb1c` | 防止快速切换模型时旧响应覆盖新选择 | 视图必须绑定 run/tool_call_id；`retry` 作废、切换清空、恢复重放 |

`run` 主函数：1,596 → 1,103 → 963 → 426 行（−73%）；`agent.ts` 文件仍有 1,137 行，说明外围函数还在，但状态机已经收口。

### 1.2 三个直接约束

1. **Provider-agnostic。** 不能假设模型能输出 JSX、RSC 或某个厂商的 UI 协议。视图必须是可校验的数据（spec），由宿主渲染。
2. **模型面极小。** 默认 8 个常驻工具 + 4 个发现工具已经是预算上限。生成式 UI 不能变成「每个组件一个工具」，只能是**一个按需工具**。
3. **证据链文化。** 现有 `ToolStep.evidence`、`taskVerification`、`artifact` 都在强调「说清楚来源」。视图如果不带 provenance，会比纯文本更危险，因为它看起来更可信。

---

## 2. 今天的输出面与差距

### 2.1 现状

- **正文**：唯一出口是 `ui/src/components/Markdown.tsx`，`Streamdown` + `streamdownCode`（shiki）。表格、代码、链接都能渲染，但只有「文档形态」。
- **工具**：`ui/src/components/chat/message.tsx` 的 `ToolTrace` 显示 summary / evidence / warnings，可折叠。结构化结果被压成一段文本或一张朴素卡。
- **交互**：`ChatPart` 只有 `narration | reasoning | tool | verification | text | status | failure | stopped`，没有 view。所有后续动作都要回到输入框重新打字。
- **样式**：`components/ui/*` 里已经有 bubble / message / message-scroller / trace / code-block / chart / table / card / tabs / collapsible，实际上已经把 AI Elements 的 Trace + Code Block 模式搬进来了。

### 2.2 差距不是「不好看」，是「形态不够」

| 内容形态 | Markdown 表现 | 用户实际要做的事 |
|---|---|---|
| 8 个方案的对比 | 一张宽表，列一多就横向滚动 | 扫读、排序、选中一个 |
| 20 条待办 | 无序列表，优先级靠文字 | 勾选、筛选、排优先级 |
| 一次改动的 6 个文件 | diff 代码块，没有文件树 | 按文件看、逐块审、应用 |
| 一周运行记录 | 时间线写成段落 | 找失败点、看耗时、重跑 |
| 需要澄清的需求 | 一串追问 | 填表、选择、一次提交 |

Markdown 擅长叙述，不擅长**比较、扫读、操作**。生成式 UI 要补的是这三件事，不是把回答变花。

一个量级例子：20 行 × 4 列的结果，Markdown 约 1.1–1.4k token；同样的数据已经在工具结果里，视图只需要约 120–200 token 的布局 + `$state` 绑定。**数据不重打，是这条路线的经济性来源。**

---

## 3. 设计原则

1. **模型面 +1，人类面 +N。** 生成式 UI 是给人看的，不是给模型加工具。`present_view` 默认不常驻，通过 `manage_tools` 发现/启用；工具自带的视图完全不经模型。
2. **描述视图，不重抄数据。** spec 只写结构与 `$state` 绑定，数据从工具结果注入。模型不复制数字、表格、文件内容。
3. **目录封闭，组合开放。** 组件是白名单（20 个），组合与数据无限；模型不能发明组件、HTML、脚本或工具名。
4. **一个 IR，多个引擎。** View Spec 是契约；json-render 是 v1 引擎；`ui/src/genui/engine.ts` 是适配层，未来可换 A2UI/OpenUI 渲染器而不改工具、存储、事件。
5. **视图是能力，不是内核。** 不改 kernel 的进程模型、调度、审批；`present_view` 是 core 能力，`ui/src/genui` 是宿主 UI；插件只能贡献视图模板/数据映射，不能注入任意 React。

### 反原则（明确不做）

- 不做「AI 生成整页应用」：聊天里只出 answer-shaped UI，整页留给 artifact panel / 插件 page。
- 不做聊天内联任意 HTML/iframe：不可信 UI 只能走 sandboxed `ui://` surface（P5/触发式）。
- 不做每组件一个工具：新增第二个 UI 工具需要 ADR。
- 不做模型生成 React/JSX：不可校验、不可回放、不可审计。
- 不做低代码搭建器：用户不编辑 spec；spec 是模型的中间产物，不是产品界面。
- 不为「丰富」牺牲可读：一个视图首屏 ≤ 7 个信息块，3 秒扫不完就是失败。

### 3.1 丰富度从哪里来

不是给模型更多组件，而是三件事：

1. **形态**：8 个 recipe 覆盖概览、比较、过程、审阅、分布、来源、计划、澄清；同一份数据换形态，回答就从「一段话」变成「一张能用的东西」。
2. **密度**：视图直接吃工具结果里的表格、diff、文件树、时间线、来源，不经过「模型复述成 Markdown」的损耗。
3. **交互**：本地状态（筛选/排序/勾选）+ 宿主动作（prompt/open/copy/export），让用户停在结果上，而不是回到输入框。

三条都加完，模型输出的「信息量」没变，但「可用信息量」变了。这是这条路线的产品价值，也是不该做整页应用生成的原因。

---

## 4. 目标架构

```
                      ┌──────────────────────────────┐
模型 ──tool_call──────▶│ core/present                  │
                      │  recipe → spec               │
工具结果(自带 view)───▶│  validate / bind / budget     │
                      └──────────────┬───────────────┘
                                     │ ViewPayload
                                     ▼
                      tool_result.view（SSE，可选字段）
                                     │
                      ┌──────────────▼───────────────┐
                      │ ui/src/genui                 │
                      │  engine adapter              │
                      │  registry(20) + recipes      │
                      │  actions + fallback          │
                      └──────┬───────────┬───────────┘
                             │           │
                    components/ui   host actions
                    (tokens)        prompt/open/copy/export
```

### 4.1 两类供给

**A. 能力视图（capability view）——零模型成本，覆盖高频。**

工具在返回结果时附带一个视图：

```ts
return {
  ok: true,
  data: { tasks, summary },
  view: dashboard({
    title: '今天先做这三件',
    metrics: [
      { label: '待办', value: summary.todo },
      { label: '逾期', value: summary.overdue, tone: 'warn' },
      { label: '今日完成', value: summary.done, suffix: '/ 6' },
    ],
    progress: { label: '今日进度', value: summary.ratio },
    items: tasks.slice(0, 6),
    action: { kind: 'prompt', text: '按今天剩余时间，给这几件排优先级。' },
  }),
};
```

工具作者只调用 `recipes.*`，不手写 spec。首批接入：`workbench_today`、`read_file`/`diff`、`search`（工作区/网页）、`run_diagnostics`。这四类占日常结构化回答的大头。

**B. 组合视图（composed view）——模型创作，覆盖跨工具综合。**

模型调用唯一工具 `present_view`，只写「版式 + 绑定 + 动作」，数据用 `sources` 指向已有工具调用：

```json
{
  "action": "render",
  "recipe": "compare",
  "sources": { "scan": "call_9f3a" },
  "data": {
    "title": "三个方案，我建议 B",
    "columns": ["方案", "首屏", "改动面", "风险"],
    "rows": { "$state": "/scan/options" },
    "highlight": 1,
    "note": "B 的首屏最慢，但改动面最小；A 的风险在权限。"
  },
  "actions": [
    { "id": "pick-b", "kind": "prompt", "label": "按 B 展开实施", "text": "按方案 B 展开实施步骤。" }
  ]
}
```

`sources` 的值可以是 `tool_call_id` 字符串（推荐），也可以是 `{ "name": "read_file" }`；后者只在 id 缺失时回退到当前 run 最近一次成功结果。

模型不抄 `options` 的内容，只给路径。宿主把 `call_9f3a` 的结果注入为 state，`$state` 直接由 json-render 解析。

### 4.2 数据流（一次渲染）

1. 模型流式产出 `present_view` 的 arguments；`agent-tool-preflight` 解析、校验参数。
2. `core/present` 把 `recipe + data` 编译成 `{spec, state}`；或直接接收 `spec` 并做预算/目录校验。
3. `sources` 通过 `ToolContext.results.read(...)` 回读完整结果（`kernel/tool-journal.ts` 已提供），解析 JSON，按 `sources` 的 key 组成 state 根。P1 起支持两种键：`{tool_call_id}` 精确优先；`{name}` 回退到**当前 run 内该工具最近一次成功结果**。解析只在宿主做，模型不需要理解 journal；`name` 必须在本次 run 的工具 allowlist 里，跨 run/跨会话不解析。
4. `ToolResult.view` 随 `tool_result` 事件发给前端；同一份 payload 写入消息（见 5.4）。
5. `ui/src/genui` 校验、选择 engine、用 `StateProvider` + `Renderer` 渲染。
6. 动作点击 → 宿主 action handler；`prompt` 以用户身份发一条新消息，`open` 打开产物/文件/URL。
7. `retry` / 重新生成 → 旧视图随 run 作废；`resume` 从消息里的 `view` 重放。

### 4.3 为什么不是「一个组件注册表 + 模型自由拼」

那是低代码，不是生成式 UI。自由拼会让模型在 20 个组件里做出 200 种不一致的页面，而且每次都要为布局付 token。**recipe 是默认路径**（8 个版式，覆盖 80% 场景），**spec 是逃生门**（跨工具、特殊结构）。这个分层同时解决质量、成本和一致性。

---

## 5. View Spec v1

### 5.1 形态

**View Spec v1 = json-render React schema 的子集 + 三条项目规则。**

```json
{
  "v": 1,
  "root": "card",
  "elements": {
    "card": {
      "type": "Card",
      "props": { "title": "今天先做这三件", "subtitle": "工作台 · 12 月 9 日" },
      "children": ["metrics", "progress", "list", "act"]
    },
    "metrics": {
      "type": "Grid",
      "props": { "cols": 3, "gap": "sm" },
      "children": ["m1", "m2", "m3"]
    },
    "m1": { "type": "Metric", "props": { "label": "待办", "value": { "$state": "/summary/todo" } }, "children": [] },
    "m2": { "type": "Metric", "props": { "label": "逾期", "value": { "$state": "/summary/overdue" }, "tone": "warn" }, "children": [] },
    "m3": { "type": "Metric", "props": { "label": "今日完成", "value": { "$state": "/summary/done" }, "suffix": "/ 6" }, "children": [] },
    "progress": { "type": "Progress", "props": { "label": "今日进度", "value": { "$state": "/summary/ratio" } }, "children": [] },
    "list": {
      "type": "List",
      "props": {
        "items": { "$state": "/tasks" },
        "item": { "title": { "$item": "title" }, "meta": { "$item": "project" }, "badge": { "$item": "priority" }, "checked": { "$item": "done" } },
        "checkable": true
      },
      "children": []
    },
    "act": { "type": "Button", "props": { "label": "帮我排优先级", "variant": "primary", "action": "plan" }, "children": [] }
  },
  "actions": [
    { "id": "plan", "kind": "prompt", "text": "按今天剩余时间，给这 3 件待办排优先级，并说明理由。" }
  ]
}
```

绑定只保留四个表达式，全部来自 json-render：

| 表达式 | 含义 | 例 |
|---|---|---|
| `$state` | JSON Pointer 到 state | `{ "$state": "/tasks" }` |
| `$item` | 当前 repeat 项字段 | `{ "$item": "title" }` |
| `$index` | 当前下标 | `{ "$index": true }` |
| `visible` | 条件显示 | `{ "$state": "/hasDiff", "eq": true }` |

项目规则（在 json-render 之上）：

1. **数据属性必须是 `$state` / `$item`。** `Metric.value`、`Table.rows`、`Chart.series`、`List.items`、`Diff.hunks` 这些「数据位」不接受裸数字/数组。模型自己推算的数字必须写成 `{ "$literal": 3, "reason": "由 12 条结果归纳" }`，UI 标注「模型整理」。这是防幻觉的硬规则，不是风格建议。
2. **动作必须来自 `actions` 白名单。** `Button.props.action` 只能引用 `actions[].id`；`actions[].kind` v1 只允许 `prompt | open | copy | export`。工具名不可由模型填写。
3. **预算。** ≤ 24KB、≤ 80 elements、depth ≤ 6、id ≤ 64 字符、≤ 12 actions、单字符串 ≤ 2,000 字符。超限报 `VIEW_TOO_LARGE` / `VIEW_TOO_DEEP`，并给出可执行的缩减建议（例如「把 Table 改为前 10 行 + 总计」）。

### 5.2 组件目录 v1（20 个）

| 组 | 组件 | 映射到现有实现 | 说明 |
|---|---|---|---|
| 布局 4 | `Stack` | flex | 纵向/横向，gap |
| | `Grid` | grid | cols 1–4 |
| | `Card` | `components/ui/card` | 标题、副标题、脚注、tone |
| | `Tabs` | `components/ui/tabs` | 面板引用子元素 id |
| 数据 7 | `Text` | 现有排版 | 纯文本 + 轻量 markdown（粗体/行内码/链接） |
| | `List` | 新建 ~80 行 | 复选、状态、徽标、次级信息 |
| | `KeyValue` | `table` 简化 | 2 列元信息 |
| | `Metric` | 新建 ~60 行 | 大数字 + delta + 单位 |
| | `Badge` | `components/ui/badge` | tone 5 种 |
| | `Table` | `components/ui/table` | 排序、高亮行、列对齐 |
| | `Timeline` | 新建 ~120 行 | 时间、标题、详情、状态 |
| 视觉 4 | `Chart` | `components/ui/chart`（recharts） | bar/line/area，单轴，≤ 3 系列 |
| | `Progress` | `components/ui/progress` | 单值/分段 |
| | `Diff` | 新建 ~140 行 | 统一 diff，行号，折叠上下文 |
| | `Media` | 新建 ~60 行 | 图片/视频缩略图 + caption，点击走 `open`；完整播放仍归 artifact panel |
| 文件/来源 2 | `FileTree` | 新建 ~120 行 | 目录、状态点、选中 |
| | `SourceList` | 新建 ~90 行 | 标题、域名、摘要、引用锚点 |
| 动作 3 | `Button` | `components/ui/button` | primary/secondary/ghost |
| | `Form` | `input/select/switch/slider` | 字段 + 提交动作 |
| | `Callout` | 新建 ~50 行 | info/warn/success/danger，用于「未验证」「风险」 |

硬上限 20，不按数量指标砍到 16。准入规则：≥3 个 recipe 用到，或 ≥2 个真实任务需要；能用现有组件组合出来的不算；单组件 ≤ 120 行；深浅色 + 键盘 + axe 通过。退休规则：单组件连续两个评测周期使用率 < 5%，且能被现有组件组合替代，才降级为 recipe 内部实现；空出的名额不自动补。

### 5.3 八个 recipe（默认路径）

| recipe | 必填 | 版式 | 典型场景 |
|---|---|---|---|
| `dashboard` | metrics, items | 指标行 + 进度 + 列表 | 工作台、今日概览 |
| `compare` | columns, rows | 表 + 高亮 + 结论 | 方案对比、选型 |
| `timeline` | items | 时间线 + 状态 | 运行记录、事件、过程 |
| `review` | files, diff? | 文件树 + diff + 动作 | 代码/文档审阅 |
| `chart` | series | 图 + 表 + caption | 分布、趋势 |
| `sources` | items | 来源列表 + 引用 | 调研、检索综述 |
| `plan` | steps | 步骤 + 状态 + 风险 | 实施计划、排期 |
| `form` | fields, submit | 表单 + 提交 | 澄清、参数确认 |

每个 recipe 只允许少量布局参数（title、note、tone、action），不允许任意 children。需要特殊结构时走 `spec`。

recipe 同时是**工具 API**和**模型 API**：工具调用 `recipes.dashboard(...)`，模型调用 `present_view({recipe:'dashboard', data:{...}})`。同一份实现，两条供给，视觉必然一致。

### 5.4 契约与存储

四处小改动，全部可选字段，不新增 kernel 机制：

| 位置 | 改动 | 理由 |
|---|---|---|
| `kernel/types.ts` `ToolResult` | `view?: ViewPayload` | 视图随结果走，不是并行通道 |
| `kernel/loop.ts` `AgentEvent.tool_result` | `view?: ViewPayload` | 前端实时渲染；无视图时字节不变 |
| `contracts/api.ts` `Message` | `view?: ViewPayload` | 刷新/回放/导出 |
| DB `messages` | 新增 nullable `view_json`（schema v17）**已定** | spec ≤24KB + state ≤24KB，不能塞进 `content`（8k 截断） |

`ViewPayload`：

```ts
interface ViewPayload {
  v: 1;
  spec: ViewSpec;                 // root + elements + actions
  state: Record<string, unknown>; // 从工具结果注入，或 recipe 产出
  meta: {
    sourceToolCallId?: string;
    sourceName?: string;
    generatedBy: 'tool' | 'model';
    createdAt: number;
    truncated?: boolean;
  };
}
```

不新增 `view` 事件。视图是工具结果的一部分，生命周期跟 `tool_call_id` 走：`retry` 丢弃、`resume` 重放、会话切换清空。这直接复用 `129bb1c` 修过的「旧响应覆盖新选择」不变量。

### 5.5 校验与降级

**工具侧（阻断）：**

- 未知组件、缺 root、children 指向不存在、环、超预算 → 返回 `ok:false`，错误信息带修复建议；模型可重试一次。
- `$state` 路径在 source 中不存在 → 阻断（这是模型可以自己修的错）。
- 动作引用不存在的 id、`kind` 不在白名单 → 阻断。

**渲染侧（不阻断）：**

| 情况 | 行为 |
|---|---|
| 组件在目录里但当前 UI 版本不认 | 用 `Text` 渲染 `props.title`/`props.summary`，加「此视图由更新版本生成」 |
| 某个 `$state` 在运行时缺失 | 该节点显示「数据已过期」，其余继续 |
| spec 整体不可解析 | 一张 `Callout`：「视图无法显示」+ 查看 JSON + 以文本查看 |
| `v` > 1 | 同上，不尝试猜测 |
| state 被截断 | 顶部「仅显示前 N 项」+ 打开完整结果 |

原则：**视图失败不能吃掉回答**。文本永远在，视图是增强。

---

## 6. 交互模型

### L1 本地状态（v1）

Tabs、筛选、排序、展开、勾选、列宽。纯前端，`useState`/`StateProvider`，不落库、不发请求。刷新后回到默认态（除非 recipe 显式声明 `persist: true`，v1 不做）。

### L2 宿主动作（v1）

| kind | 行为 | 安全 |
|---|---|---|
| `prompt` | 以用户身份发一条消息，输入框可见原文 | 默认；不隐藏、不自动发送 |
| `open` | 打开文件/产物/URL；URL 只允许 http/https/mailto/`#material=` | 复用现有 `MaterialViewer`/`open` 逻辑 |
| `copy` | 复制一段文本（可含 `$state` 绑定） | 无副作用 |
| `export` | 导出当前视图数据为 CSV/JSON | 走现有导出；不新建通道 |

所有动作在点击后显示一个 1.6s 的「来自视图」标记，避免用户以为自己手打了这句话。P2 实测 200ms 太短，看不到；改为 1.6s。

### L3 工具动作（v2）

`{ kind:'tool', name, args }`，且：

- `name` 必须在**产出该视图的工具/宿主**声明的 allowlist 里，模型不能自造。
- 必须走既有 `approval` / `policy` / side-effect 账本，UI 不得绕过。
- 只允许 `sideEffect: 'none' | 'read'`；写操作一律回退成 `prompt`，让用户看见将要发生什么。
- 每个视图最多 1 个 tool action。

### L4 实时刷新（v3）

`refresh` 重跑 source 工具的只读路径，diff 后 patch 视图；写工具不自动重跑。用于运行监控、文件变更。v1 不做。

### 安全底线

- 文本转义；`Text` 只支持粗体/行内码/链接，不渲染 HTML。
- 禁止 `javascript:` / `data:` URL；外链加 `rel="noreferrer"`。
- 动作参数做 schema 校验；`prompt` 文本 ≤ 2,000 字符。
- 单视图动作频率限制：1 次/500ms，20 次/分钟。
- 任何 iframe 必须 `sandbox` 且不同源；聊天内不内联 iframe（P5/触发式的 `ui://` 除外）。

---

## 7. 开源复用与选型

### 7.1 候选对比（2026-12-09 实测）

| 项目 | 许可证 / 版本 | 可复用什么 | 不采用什么 | 结论 |
|---|---|---|---|---|
| **json-render**（vercel-labs） | Apache-2.0，`@json-render/core|react` 0.24.0，约 1.9 万 star | flat `{root,elements}` spec、catalog+registry、`$state/$item/$index/visible`、`validateSpec`、`Renderer/StateProvider/VisibilityProvider`、actions、SpecStream | `@json-render/shadcn` 的 36 个默认样式（与自有 token 冲突） | **v1 引擎**；先直接用，P0 后评估是否 fork |
| **A2UI**（Google） | Apache-2.0，`@a2ui/react` 0.17.0 | Surface / Data Model / Action 的语义、跨端渲染器清单、catalog 安全模型 | 整套 runtime（依赖 zod3 + markdown-it，协议面更大） | **语义参考**；P5 可做 A2UI 导出/渲染适配 |
| **OpenUI**（thesysdev） | MIT，`@openuidev/react-lang` 1.3.0 | OpenUI Lang 的行式语法、prompt 生成、官方 token 基准（比 JSON 少约 58%） | 新语言 + parser；peer 依赖 react-native / MCP SDK，面偏大 | **P5 线格式备选**，不进 v1 |
| **MCP Apps**（SEP-1865） | MIT，`@modelcontextprotocol/ext-apps` 2.0.4；2026-01-26 Final | `ui://` 资源、sandboxed iframe、JSON-RPC over postMessage、CSP 预声明、host 审批 | 聊天内联；v1 不需要 | **触发式，未排期**；P4 只做 artifact panel，真出现第三方交互 UI 再单独立项 |
| **AI Elements / shadcn** | Apache-2.0 / MIT | Trace、Code Block、Message、Sources、FileTree、Task、Plan 的组合模式 | npm 依赖（已是 copy-in pattern） | 已吃到大半红利；组件形态参考 |
| **assistant-ui** | MIT，约 1.36 万 star | tool call → 交互组件的组织方式 | 整套聊天 runtime | 参考 |
| **CopilotKit / AG-UI** | MIT，约 3.9 万 / 2.27 万 star | agent→frontend 事件词汇（message/tool/state delta/custom）、action 语义 | 框架 | 借词汇，不引框架 |
| **Streamdown** | 已在用 | 正文渲染 | — | 保留，视图不替代正文 |

### 7.2 为什么是 json-render

1. **形状对。** flat element map 与 maharness「契约小、组合开放」一致；不是整页 DSL，也不是组件树 DSL。
2. **catalog 即安全边界。** 模型只能使用开发者定义的组件和 props schema，天然满足「不生成任意 React」。
3. **绑定现成。** `$state` 正好承载「数据来自工具结果」，不需要自研 `$ref` 解析器。
4. **可替换。** spec 是 JSON，`engine.ts` 一层适配；将来换 A2UI/OpenUI 不动工具与存储。
5. **许可证干净。** Apache-2.0，可 fork、可修改、可闭源分发。

风险与对策：

| 风险 | 对策 |
|---|---|
| 0.x，破坏性变更 | 锁精确版本；`engine.ts` 隔离；升级只改适配层；P0 记录 API 快照 |
| 多包独立版本 | 只引 `core` + `react` 两个包；不引 `shadcn` |
| zod 4 进入 UI bundle | 只用于 catalog 定义（构建期可摇树）；P0 量 gzip；超 60KB 则改为手写 validator |
| 样式像 shadcn 默认 | 不直接用 `@json-render/shadcn`；registry 用自有 `components/ui` 重写 |
| 流式能力用不上 | v1 完整渲染即可；`useUIStream` 留给 P5 |

### 7.3 P0 bake-off（2 天，必须做）

三个候选，同一组 8 个 recipe、同一份数据：

- A：`@json-render/core` + `@json-render/react` + 自有 registry
- B：`@a2ui/react` + A2UI catalog
- C：300 行自研渲染器（flat spec + 20 组件）

评分：

| 维度 | 权重 | 说明 |
|---|---|---|
| spec/目录贴合 | 30 | 是否支持 flat、`$state`、actions、visible |
| bundle / 运行时 | 20 | gzip 增量、首屏、依赖数 |
| 流式 | 15 | 增量渲染、断点恢复 |
| 动作/状态 | 15 | action、局部状态、双向绑定 |
| 许可证/维护 | 10 | LICENSE、近 6 个月提交、issue 响应 |
| 主题/a11y | 10 | token 覆盖、键盘、axe |

决策规则：**A 的「总交付成本」必须比 C 低 20% 以上才采用 A；否则用 C。** B 只有在跨端需求被确认时才选。结果写入 `plan/genui-engine-decision.md`，并回填本文第 7 节。

### 7.4 P0 结果（2026-12-09）

选型已确认 **A**；完整证据、评分与退出触发见 `plan/genui-engine-decision.md`。

- 真实 Vite 产物：`vendor-genui` 47.03KB gzip + GenUI 运行时 10.49KB gzip = **57.52KB gzip**，在 60KB 预算内。
- A2UI 未安装、未测；v1 无跨端需求，按规则不选。C 保留为退出预案，不在 P0 实现。
- `?view=ui-lab` 已用内置浏览器验收：当时 6 个正常 fixture、6 个损坏用例、深浅色、390px 窄屏、Tabs、prompt 动作、Form 字段回传均正常（后续已扩到 8 个正常 fixture，见 P2.1 的 12/12 验收）。
- 后端 `npm run typecheck`、contracts 6 项测试、前端 35 项测试、`ui:build` 均通过；全量回归在 P1 收尾时跑完：1614 项，1613 通过，1 跳过，0 失败（2026-12-09）。

---

## 8. 极简主义守则

### 五个一

1. **一个 IR**：View Spec v1。
2. **一个工具**：`present_view`（按需启用）。
3. **一个目录**：20 个组件，硬上限。
4. **一个事件字段**：`tool_result.view`。
5. **一个渲染入口**：`ui/src/genui/View.tsx`。

新增第二个 UI 工具、第二个 IR、第二个渲染入口，都需要 ADR。

### 预算

| 项 | 上限 |
|---|---|
| `present_view` schema | 250 token |
| 版式清单（tool description） | 150 token |
| 完整 catalog（`action:'catalog'` 按需） | 900 token |
| 单条消息视图数 | 1（多视角用视图内 Tabs/Stack；多出的不渲染） |
| 单视图 elements | 80 |
| 单视图 bytes | 24KB spec + 24KB state |
| 单视图 actions | 12 |
| 首屏信息块 | 7 |
| 主操作 | 1 + 2 次操作 |

### 模型面策略

默认不常驻 `present_view`。base prompt 只加一句环境事实（约 30 字，≤ 40 token）：

> 结构化结果可用 `present_view` 呈现；需要时用 `manage_tools` 搜索 view。

模型的发现路径与现有工具一致：search → enable → 调用 → release。**已决定（2026-12-09）：P1 不常驻，走发现式。** P2 只做复核：30 个任务里发现率低于 40% 时，才提出「常驻」并单独立 ADR 记录 token 增量；数据不自动改决策。

### 人类面策略

- 视图必须能在 3 秒内扫完；扫不完就用视图内 Tabs 收纳，或降级为文本，不拆成多条消息视图。
- 视觉完全服从 `UI-VISUAL-LANGUAGE.md`：暖纸白瓷 / 墨色玻璃、投影浮起、选中态白底药丸、`rounded-md` 起步、lucide 线性图标、**禁紫、禁印章/复古徽记/拟物金属**。
- 空态最多两行；错误态必须给出下一步。
- 深浅色、窄屏（≤ 390px）、键盘、axe 是准入条件，不是加分项。

---

## 9. 路线图

### P0 契约与选型（2–3 天）

- `contracts/ui.ts`（零 import 纯类型）→ `ui/src/generated/ui.ts`；`check-contracts --write` 纳入 CI。
- `ui/src/genui/spec.ts`：校验、预算、`$state` 路径检查；12 个 fixture（含 6 个损坏）。
- `ui/src/genui/registry/`：20 个组件的第一版（复用现有 `components/ui`）。
- `?view=ui-lab`（dev only）：fixtures 画廊 + 主题/窄屏/动作；axe 扫描留到 P2。
- bake-off，写 `plan/genui-engine-decision.md`。
- **验收**：12/12 fixture 渲染；6/6 损坏用例降级正确；`npm run typecheck`、`ui build` 通过；bundle 增量 ≤ 60KB gzip（若选 json-render）。
- **P0 完成（2026-12-09）**：上述验收全部通过；实测 57.52KB gzip；选型 A 已确认，证据见 `plan/genui-engine-decision.md`。未做：全量 1529 项回归、git commit。

### P1 单工具闭环（4–5 天）

- `core/present/`：`recipes.ts`（8 个）、`compile.ts`、`validate.ts`、`view.ts`。
- `present_view` 工具：`action: 'render' | 'catalog'`；`sideEffect:'none'`；无权限要求；按需启用。
- `sources` 回读：`ctx.results.read(id)` → 解析 → state；单 source 起步。
- SSE `tool_result.view` + `messages.view_json`（v17，已定）+ 回放。
- `ChatPart.view`、`ToolStep.view`、`message.tsx` 渲染 + 降级。
- 10 个真实任务手测（工作台、文件、搜索、运行、对比、时间线、来源、表单各 1+）。
- **验收**：数值可回溯 100%；无空白卡；刷新/回放一致；`present_view` 未启用时工具 schema 增量为 0、首轮 token 增量 ≤ 40；`scripts/run-tests.mjs` 不回归。

#### P1 结果（2026-12-09）

**已完成**：`core/present/` 的 8 个 recipe、`compile`、`validate`、`sources`、`present_view`；chat 插件注册；`tool_result.view` SSE、`messages.view_json`（schema v17）、刷新回放；聊天内懒加载渲染与 `prompt/open/copy/export` 动作。

**验证证据**：

- 后端全量 `node scripts/run-tests.mjs`：**1614 项，1613 通过，1 跳过，0 失败**；后端/前端 typecheck 通过；`ui:build` 通过；`check-contracts.mjs` 通过。
- 真实模型 `auto/deepseek-v4-pro`：`manage_tools search → enable present_view → catalog → render dashboard` 全链路成功；SSE `tool_result.view` 带 `v1`，`messages.view_json` 落库，刷新后聊天内重放同一视图。
- `sources` 真实回读：`todo_list` 后 `present_view` 用 `{"todos":{"name":"todo_list"}}`；首次 `{"$state":"/todos/data/cards"}` 被服务端 `unknown_state_path` 拒绝，模型改成 `/todos/cards` 后成功；证明 name 回退与校验器都在工作。
- 表单动作：聊天内 `Form` 输入 `P1 单工具闭环` 并提交，实际发送 `按这个范围继续 {"scope":"P1 单工具闭环"}`，`onViewAction` 的 prompt 路径通。
- 视觉：内置浏览器在真实聊天页验收了 dashboard 与 form；视图作为消息的一部分渲染，不是独立页面；深浅色画廊验收沿用 P0 的 `?view=ui-lab`。

**发现并修复的内核缺陷**：`manage_tools` 显式启用的 `onDemand` 工具，下一轮 `refreshToolCatalog` 会因 `initiallyActive()` 无条件拒绝 onDemand 而丢失，表现为“工具不存在: present_view”。已改为“onDemand 仅在 `restored` 显式启用时激活”，并补 `kernel/tests/tool-discovery.spec.ts` 回归。

**P1 未完成/已知边界**：10 个真实任务发现率手测尚未做（目前只跑了 2 个真实任务）；recipe 数据形状与真实工具结果的自动适配未做；服务端与前端组件白名单仍是两份；run 失败/中断时已产生的 view 不持久化；P0/P1 全部改动尚未 commit。

### P2 交互与目录补齐（5–6 天）

- L1 本地状态（tabs/筛选/排序/展开/勾选/列宽）。
- L2 动作：`prompt/open/copy/export`；「来自视图」标记；频率限制。
- 补齐 `Chart/Diff/FileTree/Timeline/SourceList/Form/Media/Callout`。
- 8 个 recipe 每个至少 1 个 fixture + 1 个评测任务。
- 移动端、键盘、axe；深浅色截图对比。
- **验收**：键盘可达；axe 0 serious；动作不绕过审批；新增 12 项 e2e；视图渲染 P95 < 50ms（80 elements）。

#### P2 结果（2026-12-09）

已落地：

- L1：`Table` 增加 `sortable/filterable/selectable/widths`，排序用 `aria-sort`，筛选/勾选都有可读标签，选中后显示“已选 N 行”，窄屏 `min-w-[30rem]` 横向滚动；列宽由 `widths` 初始化，支持拖拽和方向键微调；`List` 增加 `filterable/checkable`；`FileTree` 文件夹可折叠，按钮带 `aria-expanded`；Tabs 继续用 Radix 本地状态。`compare` fixture 已开启表格交互，`chart`、`plan` 两个 fixture 补齐，正常 fixture 8 个、损坏 fixture 6 个。
- L2：`prompt` 改为优先 `onDraft` 填入输入框并显示「来自视图 · 已填入输入框，按发送继续」，没有 `onDraft` 才自动发送；`open` 二次校验 `isSafeOpenUrl` 后用 `noopener,noreferrer` 打开；`copy` 走剪贴板并反馈；`export` 按内容推断 JSON/CSV/TXT 下载。前端频率限制 1 次/500ms、20 次/分钟；`prompt` 文本服务端与前端都限制 2000 字。
- 可访问性：新增 `ui/src/genui/tests/a11y.spec.tsx`，8 个正常 fixture 跑 axe，在 jsdom 中关闭 `color-contrast`，serious/critical 为 0；`Progress` 补 `aria-label` 修复 `aria-progressbar-name`。
- 验收：`?view=ui-lab` 已看 8 正常/6 损坏、深浅色、390px 窄屏；聊天页实测 compare 排序/筛选/勾选、FileTree 收起/展开、prompt 填输入框不自动发送、快速双击触发频率限制；`ui` 测试 44 项通过，`ui:typecheck`、`typecheck`、`ui:build` 通过；新增 `evals/genui-cases.ts` 8 条自然语言种子，单测覆盖 8 recipe 且 prompt 不点名工具；后端全量 1618 项、1617 通过、1 跳过、0 失败（2026-12-09）。

未完成/偏差：

- 30 条真实任务已跑：8/30（26.7%）发现，低于 40% 门槛；审阅类 0/5。12 项 e2e 未新增（遵守不安装 Playwright/Chromium 的约束，用 Vitest 组件测试和内置浏览器手测替代）；80 elements 已有 jsdom P95，真实浏览器 P95 未测。
- 服务端/前端 20 组件白名单仍是两份；`form` 无 action 时仍渲染禁用表单；run 失败中断前的 view 是否持久化未决策。
- 内置浏览器对“按 B 展开”按钮的 locator 点击曾失败（截图可见、DOM `elementsFromPoint` 命中输入区），改用 DOM `.click()` 后功能正常；判断为内置浏览器缩放/坐标映射或滚动层遮挡，尚未确认真实用户点击是否受影响。
- `biome check` 在 `data.tsx`/`sources.tsx`/`visual.tsx` 仍有既有 `noArrayIndexKey` 与 `Media` video caption 告警，不是 typecheck 错误。


#### P2.1 补充（2026-12-09）

- 发现率任务集：`evals/genui-cases.ts` 新增 `GENUI_DISCOVERY_CASES` 30 条，按工作台/审阅/检索/运行/对比/澄清 6 类各 5 条，覆盖 8 个 recipe；每条补了 `context`，避免「这次 run / 这个 PR」在空白会话里没有指代；prompt 与 context 都不出现 `present_view`。
- live runner：新增 `scripts/genui-discovery.ts`（`npm run eval:genui:discovery -- --live`），通过本地 API 创建临时会话、解析 SSE、记录 `present_view`、recipe、状态与耗时；默认不发模型请求，`--approve-read-only` 只自动批准单条只读 powershell/read_file，拒绝重定向、管道、串联命令，写工具仍拒绝；报告写入 `evals/reports/genui-discovery/`。
- **30 条真实结果（旧 473 token schema 版本）：8/30，26.7%，低于 40% 门槛**（`2026-12-09T14-40-25-993Z.json`）。其中 `wb-02`、`run-02` 是超时前已调用 `present_view`、未完成回答；严格按 `completed` 算是 **6/30（20%）**。分类：工作台 3/5、审阅 0/5、检索 2/5、运行 1/5、对比 1/5、澄清 1/5；命中 `wb-01/wb-02/wb-03/se-01/se-03/run-02/cmp-02/cl-04`。这是旧 schema 基线；247 token 版复跑见下一条，不能把 8/30 直接外推。
- **247 token schema 双轮复跑（2026-12-10）**：r1（`2026-12-10-247-token-30case-longcat.json`）**5/30（16.7%）**，严格 **4/30（13.3%）**，completed 27/30；r2（`2026-12-10-247-token-30case-longcat-r2.json`）**6/30（20.0%）**，严格 **5/30（16.7%）**，completed 24/30。合并 **11/60（18.3%，Wilson 95% 10.6–29.9%）**，严格 **9/60（15.0%，8.1–26.1%）**，上界仍低于 40%。分类（严格，两轮合并）：工作台 5/10、检索 1/10、对比 1/10、澄清 2/10、运行 0/10、审阅 0/10。**结论：压缩 schema 没有提升发现率；单轮波动大（5/30 vs 6/30），既不能把 8/30 外推到 247 版，也不能宣称压缩导致下降。**
- **路径诊断（两轮 247）**：r1 有 **20/30**、r2 有 **19/30** 完全没有调用任何工具，直接长文本回答；真正调用 `present_view` 的只有 5/30、6/30。主要瓶颈不是 schema 太大看不见，而是模型判断“不需要视图/不需要工具”。审阅类 r1 3/5、r2 4/5 去扫文件系统，0/5 调 `present_view`，两条 120s 超时；继续加 base prompt 没有收益，留给 P3 的“文件工具结果自带视图”。
- 复核中发现并修正两个测法问题：1）P0 计划的 base prompt 环境事实此前未实现，已补「比较/进度/时间线/文件/来源/表单优先用 present_view；需要时用 manage_tools 搜索 view」（约 45 token，略高于 40 目标）；2）30 条原任务没有上下文，模型会去仓库盲找 git/glob，已在 runner 合并背景资料并明确不必再检索仓库。补完后 wb-01 从 0/1 变为 1/1，但整体仍未过门槛。
- 审阅类是明显缺口：5 条全部 0 发现，模型倾向用长文本列 diff，不选 `review` recipe。工具关键词补了工作台/一屏/面板/健康度/复盘/进度/耗时/趋势/清单/差异，schema 仍不常驻。
- **审阅类复跑诊断（2026-12-09）**：多轮 5 条复跑在 **0/5 到 1/5** 之间；`rv-01` 曾成功调用 `present_view` 并渲染 `review`，证明 recipe 链路本身可用；但其余样本里模型不信任给定的背景摘要，转去 `glob/read_file/git` 扫真实仓库，`rv-01` 一次跑到 180s 超时。把工具面缩到 `manage_tools,present_view` 单测 `rv-04` 仍 **0/1**，说明不是工具太多看不见，而是模型判断“这段文字不需要视图”。评测侧已修：run 传 `authorization.readOnly: true`，禁止写文件；SSE 记录工具名序列（`--trace`，不记参数正文）。曾有一次 `rv-03` 用 `write_file` 写了 `D:\DEEPSEEK\迁移评审_003_v17_view_sql.md`，已删除；这是评测隔离缺陷，不是产品行为。强化“不要检索”或“文件树/diff 用 review recipe”的提示实验均未提升（0/5），已回退，保留 30 条基线时的原句。审阅类应走 P3 的“文件工具结果自带视图”，而不是继续加 base prompt。
- 门槛未过，按 P0 规则另立 `plan/genui-tool-surface-adr.md` 记录选项与 token：常驻 schema 已从约 **473 token** 压到 **247 token**（`core/present/tool.ts`，含 name/description/parameters 序列化；新增测试守住 ≤250），低于 P0 目标；ADR 仍建议暂不改 0 常驻，先由用户决定是否用精简版常驻。
- 性能与列宽保留：同一份 80 elements（80 个 Text）spec，jsdom 20 次样本 P95 本轮 **48.13ms**（此前 35.37ms、27.54ms）；真实浏览器（内置 Chromium 1280×960，2026-12-10）20 个样本、丢弃前 4 个预热后 P95 **32.3ms**（样本 10.3–37.3ms）。两者都低于 50ms，但 jsdom 余量已经很小；真实浏览器测的是简单文本列表，不是 80 个 Table/Chart 的最坏情况，不能外推。`Table` 的 `widths` 生成 `colgroup`，支持拖拽分隔条和方向键。
- 内置浏览器验收（2026-12-10，Chromium，829×870）：**12/12 通过**。覆盖：8 个正常 fixture 全渲染且无 fallback；6 个损坏 fixture 全降级；表格筛选 3→1 行；排序后 `aria-sort="ascending"`；勾选显示“已选 1 行”；Tabs 点击切换；Tabs `ArrowRight` 键盘切换；FileTree `aria-expanded` true→false；prompt 动作显示“来自视图 · prompt · 按 B 展开”；form 提交显示 prompt 和 values；窄屏容器 390px、表格 scrollWidth 480 > clientWidth 291；axe WCAG 2A/AA serious/critical 为 0。**这是内置浏览器验收，不是 CI 可重复的 Playwright e2e。**
- schema 压缩：`present_view` 模型面从 **473 token** 降到 **247 token**（name+description+parameters 序列化），保留 action/render+catalog、8 个 recipe enum；服务端 sources/validate 校验未变。`core/present/tests/present.spec.ts` 新增 ≤250 token 断言。压缩后 `wb-01` live smoke **1/1 命中、completed、52.0s**，路径为 `manage_tools search → enable → present_view catalog → render dashboard`；但 30 条双轮只有 18.3%，冒烟不能当整体结论。
- 评测口径：`scripts/genui-discovery.ts` 已补 `completed`、`discoveredCompleted`、`strictDiscoveryRate` 和 `--label`，报告不再把“中断前已调用”算成完整命中；`npm run typecheck` 通过。
- 回归：UI 44 项通过；后端全量 1619 项、1618 通过、1 跳过、0 失败；`typecheck`、`ui:typecheck`、`ui:build` 通过。

仍缺：CI 自动化 Playwright e2e（浏览器缓存 `D:\Hermes\ms-playwright` 不存在，遵守“不安装 Chromium”约束，未新增；内置浏览器 12/12 已过但不能替代 CI 可重复测试）、审阅类 0/5（两轮 247 仍为 0/10，待 P3“文件工具结果自带视图”）、provider 路由 400 的回归；30 条结论来自 `catpaw/longcat-2.5`，不能替代默认模型结论。247 token 双轮已跑完，低于 40%，不再用加 prompt 的方式硬拉。真实浏览器 P95 已用内置 Chromium 补测 32.3ms，但只覆盖 80 Text 列表。




### P3 能力自带视图（约 5 天）

- `ToolResult.view` 约定 + `viewOf()` helper；工具作者只调 recipe。
- 首批 4 个：`workbench_today`、`read_file`/`diff`、`search`、`run_diagnostics`。
- 插件工具同样可用（只返回 payload，不注入组件）。
- **验收**：这 4 类回答的视图覆盖率 ≥ 80%；模型 token 与 baseline 相比不增加（甚至下降，因为不用复述表格）。

### P4 产物面板（约 1 周）

- artifact panel：视图里的 `open` 打开完整产物；面板可固定、可拖宽；复用现有 `MaterialViewer`/产物查看器。
- 聊天内仍只出 spec；不引入第二套渲染路径，不做 iframe。
- **验收**：打开/固定/回放；移动端；e2e 覆盖；无新增全局状态。

### P5 可选（不承诺）

- OpenUI Lang 线格式编译器（模型输出 Lang，服务端转 spec），目标再省 30–50% token。
- A2UI 导出/渲染适配（跨端）。
- 视图质量 eval 公开集（30 任务 × 3 模型）。
- SpecStream 增量渲染（工具参数流式 → 骨架 → 填充）。
- MCP Apps bridge（**触发式**）：只有出现真实第三方插件需要在聊天内跑交互 UI 时才立项；`ui://` 资源、sandboxed iframe、CSP、JSON-RPC、host 审批。没有触发条件就不做。

### 依赖关系

```
P0 ──▶ P1 ──▶ P2 ──▶ P3
              └──▶ P4（可与 P3 并行）
P5 依赖 P1 的 IR 稳定 + P0 的引擎适配层
```

---

## 10. 验收与度量

### 10.1 确定性检查（CI 必过）

| 检查 | 用例 |
|---|---|
| schema / 目录 | 12 fixture，未知组件、缺 root、环、重复 id |
| 预算 | 81 elements、25KB、depth 7、13 actions 各 1 例 |
| 绑定 | `$state` 不存在、`$item` 越界、`$index` 非数组 |
| 动作 | 未声明 id、`kind:'tool'` 在 v1、`javascript:` URL |
| 降级 | 6 类损坏各 1 例，断言「文本仍在」 |
| 安全 | 文本/标题/URL/action 各 3 个 XSS payload，0 执行 |
| 性能 | 80 elements 渲染 < 50ms；100 条带视图消息回放 |
| 回放 | 同一 payload 渲染两次，DOM 结构 hash 一致 |

### 10.2 质量评测

- **集**：30 个真实任务（工作台 5、文件审阅 5、检索 5、运行 5、对比 5、澄清 5）× 3 个模型（强/中/弱）。
- **方式**：同一任务生成「纯文本」与「文本 + 视图」，盲评。
- **维度**（1–5）：信息密度、可扫读、可行动、保真（数字/引用是否可回溯）、克制（是否过度可视化）。
- **目标**：视图版胜率 ≥ 65%；「不必要视图」比例 ≤ 15%；弱模型也能 ≥ 55%（recipe 的作用）。
- **token**：同内容下，视图版总 token ≤ 1.15× 纯文本；工具自带视图 ≤ 1.0×。

### 10.3 人工与遥测

- 5 位内部用户 × 10 个任务，5 题 Likert（找信息更快、更愿意点、更信任、更少回输入框、整体更好）。
- 本地遥测（不上传内容）：`view_render`、`view_fallback`、`action_click`、`recipe`、`elements`、`bytes`、`render_ms`、`model`。
- 每周回看：视图使用率、回退率、动作点击率、平均 elements、平均 token。

---

## 11. 风险与退出

| 风险 | 早期信号 | 对策 / 退出 |
|---|---|---|
| json-render 0.x 破坏 | 升级后 3 个以上 fixture 失败 | 锁版本 + `engine.ts`；最坏 3 天内切自研渲染器（IR 是自己的） |
| 模型滥用视图 | 简单问答也出 dashboard；克制分 < 3 | recipe 默认 + 「不需要视图」示例 + 评测扣分 + 单条消息 1 个上限 |
| token 反噬 | 视图版 token > 1.3× | 强制 `$state`；spec 预算；弱模型只给 recipe；P5 Lang |
| 视觉走样 | 出现紫色、印章、圆角过小、卡片套卡片 | catalog 固定 props；设计 token 唯一真源；截图 diff；评审 gate |
| 交互绕过审批 | tool action 直接执行 | v1 不做 tool action；v2 只读 + 复用 approval；写操作强制 `prompt` |
| 视图过期 | 文件已改，视图仍旧 | `meta.createdAt` + 「数据截至」；后续 refresh；不假装实时 |
| a11y 退化 | 键盘进不去、表格无表头 | 组件准入 + axe CI + 键盘 e2e |
| 范围膨胀 | 第 21 个组件、第 2 个工具 | 五个一 + ADR + 预算表 |

**回滚**：`GENUI=off|inline|actions|apps` 四级开关，默认 `off` 直到 P2 验收。关闭后 `view` 字段被忽略，消息照常以文本显示，DB 列保留不删。

---

## 12. 已决定（2026-12-09）

| # | 决策 | 选择 | 复核 / 触发条件 |
|---|---|---|---|
| 1 | `present_view` 默认形态 | **发现式，0 常驻** | P2 30 任务发现率 < 40% 才提「常驻」，且需 ADR 记录 token 增量 |
| 2 | 视图存储 | **`messages.view_json` nullable（schema v17），一条消息一个视图** | P2 真出现多视图/版本历史，再迁 `message_views` 表 |
| 3 | P4 边界 | **只做 artifact panel，不做 MCP Apps/iframe** | 真出现第三方插件要在聊天内跑交互 UI，再单独立项 |
| 4 | 组件上限 | **保持 20，不主动砍到 16** | 单组件连续两个评测周期使用率 < 5% 且可被现有组件组合替代，才退休；空位不自动补 |
| 5 | 单条消息视图数 | **1** | 多视角用视图内 Tabs/Stack；第 2 个不渲染 |
| 6 | `sources` 引用 | **`tool_call_id` 优先 + `name` 回退到当前 run 最近一次成功结果** | 回退失败率 > 2% 就退回纯 id，并加强提示 |

P2 只验证，不再改方向：

- 组件使用率：连续两个周期 < 5% 的进入退休观察，不按总数砍；
- 视图密度：第 2 个视图尝试率、首屏信息块数，超预算就收紧 recipe，不放开多视图；
- 引用可靠性：`name` 回退失败率、view fallback 率，> 2% 就退回纯 `tool_call_id`。

取舍依据：

- **20 个组件不砍**：catalog 是按需 900 token，组件本身是 copy-in，边际成本主要是维护；砍 4 个只省约 150–250 token/次，却会让文件审阅、表单、来源列表退化成文本。用使用率退休比按数量砍更准。
- **1 个视图**：第二个视图的收益主要是「换一种看法」，Tabs 已能覆盖；多视图会翻倍渲染、存储和注意力成本，和「克制」冲突。
- **id + name 双键**：name 回退只是宿主侧几十行解析，不增加模型 token，却能把「模型记错 id」这类失败降下来；失败率 > 2% 再退回纯 id。

---

## 13. 交付物与下一步

- 本文：`plan/generative-ui-v1.md`。
- 视觉样张：`plan/genui-preview.html`（自包含，无依赖；用同一份 spec 渲染 4 个 recipe，可切深浅色、看 spec、试 tabs/勾选/表单/动作）。
- 决策记录：第 12 节已锁定六项决策；ADR 0013 只补架构约束与引擎结果。
- P0 开工前：补 `plan/adr/0013-generative-ui.md`（只记录「一个 IR、一个工具、一个目录、一个事件字段、一个入口」和引擎决策）。
- P0 结束后：把 bake-off 结果、bundle 数字、fixture 通过率回填本文第 7、9 节；如果证据推翻选型，直接改，不维护旧结论。

---

## 附录 A：文件布局

```
web-agent/
  contracts/
    ui.ts                     # ViewSpec / ViewPayload / Action（零 import）
  core/
    present/
      recipes.ts              # 8 个 recipe → spec
      compile.ts              # recipe + data → payload
      validate.ts             # 目录/预算/绑定/动作
      view.ts                 # viewOf() / 类型守卫
      tools.ts                # present_view
  server/
    migrations/002_v17_view.sql
    http/chat-service.ts      # tool_result.view 透传
  ui/src/
    genui/
      View.tsx                # 唯一入口
      engine.ts               # json-render 适配层
      registry/               # 20 个组件
      recipes/                # 与 core 共享的 fixture
      fallback.tsx
      lab.tsx                 # ?view=ui-lab
    generated/ui.ts
    chat/model.ts             # ChatPart + 'view'
    components/chat/message.tsx
```

## 附录 B：`present_view` 工具草案

```json
{
  "name": "present_view",
  "description": "把结构化结果呈现为可读、可操作的视图。只在回答含比较、时间线、文件改动、数据分布、来源或需要用户补充时使用。版式：dashboard / compare / timeline / review / chart / sources / plan / form。不确定字段时先 action=catalog。",
  "parameters": {
    "type": "object",
    "properties": {
      "action": { "enum": ["render", "catalog"], "default": "render" },
      "recipe": { "enum": ["dashboard", "compare", "timeline", "review", "chart", "sources", "plan", "form"] },
      "sources": {
        "type": "object",
        "additionalProperties": { "type": "string" },
        "description": "key → 工具调用 id；数据用 $state 引用，不要重抄"
      },
      "data": { "type": "object", "description": "recipe 的字段；数据位用 { \"$state\": \"/key/path\" }" },
      "spec": { "type": "object", "description": "高级：完整 View Spec v1，与 recipe 二选一" },
      "actions": { "type": "array", "maxItems": 12 }
    }
  },
  "sideEffect": "none",
  "permissions": []
}
```

schema 目标 ≤ 250 token；附录草案是起点，不是结论。P0 要实测序列化后的 token，如果超出，先删描述、把版式清单移到 `action:'catalog'` 的返回里。完整 catalog 只在 `action:'catalog'` 时返回。

## 附录 C：最近提交证据

```
5e5aa2c fix(ui): 工具能力未探测时明确标成未验证
9b16b11 test(provider): 锁定工具探测的运行时副作用
903c836 fix(provider): 工具探测结果接入运行时工具面
9100976 refactor(agent): 工具调用拆三段，run 降到 426 行
a99b79b refactor(agent): 上下文组装独立阶段，run 降到 963 行
650b53b refactor(agent): 模型与收尾阶段独立，run 降到 1103 行
8abef6c refactor(agent): 初始历史组装移到 agent-support
ce8ca72 refactor(agent): 抽出最终答复收尾阶段
076c5b9 refactor(agent): 抽出发送序列同步游标
6298a26 refactor(agent): 拆出 run 初始化与钩子派发
f59145e refactor(agent): 抽出 agent 外围纯函数
356c88c refactor(agent): 抽出 agent 外围纯函数
d828dd6 refactor(tools): 三件目录工具合并为 manage_tools
2c83539 refactor(tools): 目录工具合并
fca7a91 fix(openai): 请求体按模型能力收敛
99fbc0d feat(persona): persona 按需注入
d30153f feat(persona): 功能型 persona 默认按需
4f80bd2 fix(persona): 条件注入前缀
132b481 fix(server): 校验模型画像数值字段
129bb1c fix(ui): 防止快速切换模型时旧响应覆盖新选择
```

来源：`git log --oneline -30`，2026-12-09。
