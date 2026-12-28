# LeiBox 组件合理取用与交互丝滑化记录（2026-12-28）

> 目标：按「成熟开源专精对标、单机本地自包含、零新增 npm 依赖」原则，从 [leishifu666/LeiBox](https://github.com/leishifu666/LeiBox) 中只取用授权清晰、与 maharness 视觉与体积兼容的组件，让会话交互更丝滑；不整包搬运、不引入未核实授权素材。

## 1. 选型结论

LeiBox 全站 catalog 共 120 个组件；逐项核查 `detailPath` 授权字段、React 源码包与依赖后，结论如下：

| 候选 | 授权 | 体积/依赖 | 结论 |
| --- | --- | --- | --- |
| **`thinking-orb`** | **MIT · Copyright (c) 2026 Rayan Selmi**（dissolve-ui@0.0.6） | 核心引擎自包含，零额外依赖，只依赖浏览器 Canvas | **采用**：适配为 maharness 会话头与消息等待态状态球 |
| `thinking-orbs` | MIT · Copyright (c) 2026 Jakub Antalik | 额外依赖 `thinking-orbs@0.3.2`、`@base-ui/react@1.6.0`（以及已有 lucide） | 不直接引入：依赖重复、bundle 预算余量仅 ~9%，且状态语义（9 态）与当前会话状态过细不匹配 |
| `bot-avatars` | MIT · Copyright (c) 2026 Jakub Antalik | 额外依赖 `bot-avatars@0.2.2`、`@base-ui/react@1.6.0` | 不直接引入：助手头像已有用户自定义贴纸优先机制，替换默认头像会破坏既有交互 |
| `deep-agent-composer` | 目录未授予 blanket license，源码来自用户项目 | 49 个原版文件 + Base UI/GSAP | 不复制源码：只借鉴「输入区连续圆角、状态反馈克制」的交互理念 |
| `fluid-tooltip` / `glass-tab-menu` / `ai-generating` | 目录无 blanket license，或依赖 GSAP / 601KB 引擎 | 过大，且部分素材授权待核实 | 不引入：bundle 预算与授权风险均不可接受 |
| `blister-dropdown` / `tactile-push-button` / `collection-layout-morph` / `elastic-panel-resize` / `inline-text-morph` / `nav-expanding-pill` / `dot-status` | 无独立再分发许可 / 设计与素材授权未核实 | — | 不复制：不把授权不清晰的代码或素材放进仓库 |

上游 MIT 完整许可见 `web-agent/ui/src/lib/thinking-orb/LICENSE.md`；代码文件头保留原始版权与 LeiBox 收录说明。

## 2. 接入设计

### 2.1 源码分层（满足复杂度门禁：文件 ≤400 行、函数 ≤60 行、圈复杂度 ≤15、导出 ≤12）

- `ui/src/lib/thinking-orb/types.ts`：状态/选项/句柄类型。
- `ui/src/lib/thinking-orb/motion.ts`：scope 生命周期、tween、三次贝塞尔、DPR 无关的屏幕观察与 rAF 循环、主题/品牌属性监听（`class` / `data-theme` / `data-brand` / `style`）。
- `ui/src/lib/thinking-orb/geometry.ts`：180 点 Fibonacci 球体、三环思考态、查找盘、对勾形态目标与缓冲区。
- `ui/src/lib/thinking-orb/engine.ts`：Canvas 引擎（DPR 上限 2、状态 morph 600ms、逐点 1.5ms stagger、错误坠落、指针避让、减弱动效只绘制静态帧、不可见时停止 rAF、卸载清理监听/画布/size 样式、无 2D context 时安全 noop 降级）。
- `ui/src/components/chat/AgentStatusOrb.tsx`：React 薄封装（固定尺寸占位避免首帧布局跳动，挂载/销毁与 props 更新分离）。
- `ui/src/components/SessionStatusOrb.tsx`：会话头状态映射 + 完成后 1.8s 对勾脉冲（只有真实发生过运行才亮起）。
- `ui/src/chat/status-orb.ts`：纯函数状态映射（单测覆盖）。

### 2.2 状态映射（全部来自真实运行态，不做装饰性随机动画）

| 运行态 | 状态球状态 | 视觉 |
| --- | --- | --- |
| 会话 SSE 通道断开 | `idle` + 警示色/降透明 | 不误报运行中 |
| 等待用户审批（`approvals.length > 0`） | `listening` | 呼吸球面，提示轮到用户 |
| 流式运行且活动属于检索/读文件/翻记忆等 | `searching` | 螺旋查找盘 |
| 流式运行其他阶段 | `thinking` | 三环交错 |
| 运行结束（真实 active→idle） | `done` 持续 1.8s 再回 `idle` | 苔绿对勾 |

消息等待占位（`message.tsx`）和折叠态「最新一步」（`ActivityLog.tsx`）的 `Spinner` 替换为 18px 状态球；表单按钮等短时 loading 仍保留标准 `Spinner`，不滥用画布。

### 2.3 主题/无障碍/性能

- 颜色全部走 CSS 变量：`--dissolve-foreground/success/danger` 绑定 `--brand-secondary` / `--destructive`，切换明暗、墨/苔品牌时自动刷新像素颜色。
- 状态球外层 `aria-hidden="true"`，可读状态仍由原有 `connection-status` 文案与「正在思考…」文本承担，不改变屏幕阅读器语义与既有 `data-testid` 契约。
- `prefers-reduced-motion: reduce` 下引擎只画一帧静态形态、不启动常驻 rAF，指针避让关闭。
- `IntersectionObserver` 在离屏时停止 rAF；组件卸载 `destroy()` 取消 rAF、disconnect observer、移除 media/指针监听与画布。
- 不引入任何新 npm 依赖；入口 bundle 仅增加约 5.6 KB gzip（远低于预算上限）。

## 3. 对标成熟实现的检查项

| 维度 | 成熟实现做法 | maharness 实测 |
| --- | --- | --- |
| 状态连续性 | 用形变而非替换图标表达思考→搜索→完成 | 600ms 贝塞尔 + 逐点 stagger 的连续 morph |
| 渲染质量 | Canvas DPR 适配，限制最高 2x 防止高分屏过绘 | `min(2, devicePixelRatio)`，22px/18px 两档专门调参 |
| 降级 | 不支持 Canvas 或减弱动效时仍静态可见 | 无 2D context 返回 noop；reduced-motion 静态一帧 |
| 资源回收 | 卸载/离屏停止循环与监听，不泄漏 | E2E 卸载后无 pageerror；`destroy()` 清理全部监听与画布 |
| 授权合规 | 保留 MIT 声明，不混入无许可素材 | LICENSE.md + 每个源文件头注释 |
| 体积 | 不为了装饰效果牺牲核心包体 | 入口 576.32/636.50 KB gzip（90.5%），预算门禁通过 |
| 视觉布局 | 状态球在会话头 56px 高度内不挤压标题与文案 | E2E 断言状态球完全处于 header 内且与状态文字中心偏差 <2.5px |

## 4. 验证证据

- 单测：`ui/src/chat/tests/status-orb.spec.ts` 4 passed（离线/审批/搜索/思考/空闲映射）。
- E2E：`ui/e2e/status-orb.spec.ts` 2 passed：
  1. 真实流式事件驱动 `idle → thinking → searching → done → idle`，验证头部/消息等待态 canvas 出现与卸载、完成后脉冲回落、header 几何约束；
  2. `reducedMotion: reduce` 下静态可见且无控制台脚本错误。
- 构建/门禁：`ui:typecheck`、`ui:build`、`check-bundle-budget`、`check-complexity` 全部通过。
- 全量 22 步门禁（`D:\Temp\run-leibox-full-gates.ps1` + 续跑 `run-leibox-full-gates-cont.ps1`，`ALL_GATES_PASSED`）：
  - 后端 `npm test` 2380 例（2379 pass / 1 skipped / 0 fail）、`test:security` 422/422、threat-model 7/7；
  - boundaries、complexity（基线 133 不上调）、framework、contracts（1373 行）、coverage、doc-facts、plugin validate×2、typecheck、lint（0 error）全部 exit 0；
  - UI typecheck、UI Vitest **63 files / 289 tests** pass、selftest、`eval:ci` **30 通过 / 0 失败**（安全阻断 4/4）；
  - 构建与 bundle 预算：入口 **576.31/636.50 KB gzip（90.5%）**、最大 chunk 145.14/153.59 KB（94.5%）、全部 76 chunk **1407.74/1558.72 KB（90.3%）**；
  - 全量 Playwright **325 passed（11.1m）**（含新增 `status-orb.spec.ts` 2 例）、生产依赖安装与 server 入口启动检查通过；工作区最终干净。
  - 收尾修正：补上 `ActivityLog.tsx` 折叠摘要状态球的 `chat-trace-orb` 变量类，并格式化修复后重新通过 lint 与后续门禁。

## 5. 远端 CI 首跑抓出的通用竞态与修复

- 首推 `11d331ff` 后远端 E2E `52310233487` 与 CodeQL `52310233580` success；CI `52310233452` 的 Playwright 回归 **324 passed / 1 failed**，失败用例为既有 `e2e/wave56-alignment.spec.ts:112`（计划编辑器取消二次确认按钮在等待 45s 后仍找不到）。
- 根因不是状态球本身，而是既有 `PlanEditorPanel` 的 `usePlanDraft` 在 `useEffect` 中以 `plan.steps` 数组引用为依赖；SSE `/api/events` 重放同内容 `plan.updated` 时会传入新数组引用，效果重置 `confirmCancel=false` 并用服务端副本覆盖未保存草稿，导致 CI 负载下取消确认表单在点击「取消计划」后被下一秒重放的 SSE 事件重置消失。
- 修复：新增 `planSignature(plan)`（objective/updatedAt/revision/status/steps 内容摘要）配合 `useRef` 比对，仅当计划真实内容变化时才同步草稿与重置取消确认；同内容 SSE 重放保留草稿、取消原因与二次确认状态。补充回归单测「SSE 重放同内容计划时保留编辑草稿与取消确认」。
- 验证：`wave56-alignment.spec.tsx` **7 passed**；`e2e/wave56-alignment.spec.ts --repeat-each=5` **5 passed（23.1s）**；全量 UI/包体/Playwright 验证结果见下方收尾记录。

## 6. 收尾记录

- 首笔功能提交：`11d331ff feat(ui): 接入 LeiBox thinking-orb 状态球让会话交互连续丝滑`（GitHub API 直连受限，经 Git Data API 按原 tree/commit SHA 校验后更新远端 ref，远端 SHA 与本地一致）。
- 竞态修复提交：`fix(ui): 计划编辑器在 SSE 同内容重放时保留草稿与取消确认`；修复后本地复验：UI Vitest **63 files / 290 tests 全 pass**、bundle 门禁入口 **576.40/636.50 KB gzip（90.6%）**、全量 Playwright **325 passed（11.2m）**；lint 0 error、typecheck、复杂度基线零上调。
- 截图证据（本地保留）：`D:\Temp\leibox-final\{status-orb-searching.png,status-orb-reduced-motion.png,header-22-6x.png,msg-trace-6x.png}`。
- 远端复核（最终）：`c4fbaf90` 的 CI **`52317181278` success**、E2E **`52317181214` success**（含全量 Playwright 回归）、CodeQL **`52317181150` success**；Release **`52320567641` success**，semantic-release 自动发版 **`v0.14.0`**（release commit `ab4e79bf`，含版本号/CHANGELOG 同步）。首次功能提交 `11d331ff` 的 E2E `52310233487` 与 CodeQL `52310233580` 也均 success，其 CI `52310233452` 的唯一失败已由 `c4fbaf90` 修复并被最终全绿替代。
- 最终状态：本地与远端 `maharness` 均在 `ab4e79bf`，工作区干净。