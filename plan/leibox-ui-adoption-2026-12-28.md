# LeiBox 组件合理取用与交互丝滑化记录（2026-12-28）

> 目标：按「成熟开源专精对标、单机本地自包含、逐项核实授权与依赖、不挤压首屏 bundle 预算」原则，从 [leishifu666/LeiBox](https://github.com/leishifu666/LeiBox) 中只取用授权清晰、与 maharness 真实交互与体积兼容的组件，让会话交互更丝滑；不整包搬运、不引入未核实授权素材。
>
> 两轮结果：第一轮 `thinking-orb`（MIT 自包含引擎，零新增依赖）；第二轮 `upload-tile`（MIT 自包含引擎，零新增依赖，懒加载 chunk 15.80 KB gzip）与 `border-beam`（MIT，上游 npm 包 `border-beam@1.4.1`，懒加载 chunk 13.14 KB gzip）。

## 1. 选型结论

LeiBox 全站 catalog 共 120 个组件；逐项核查 `detailPath` 授权字段、React 源码包与依赖后，结论如下：

| 候选 | 授权 | 体积/依赖 | 结论 |
| --- | --- | --- | --- |
| **`thinking-orb`** | **MIT · Copyright (c) 2026 Rayan Selmi**（dissolve-ui@0.0.6） | 核心引擎自包含，零额外依赖，只依赖浏览器 Canvas | **采用**：适配为 maharness 会话头与消息等待态状态球 |
| **`upload-tile`** | **MIT · Copyright (c) 2026 Rayan Selmi**（dissolve-ui@0.0.6，`canRedistributeSource:true`） | 源码包自包含（UploadTrayEngine.js 裁剪后 60.8KB + motion-runtime.ts），仅 peer react/react-dom | **采用**：接入聊天输入区真实附件上传，按 XHR 字节进度驱动粒子上传瓦片 |
| **`border-beam`** | **MIT · Copyright (c) 2026 Jakub Antalik** | 上游 npm `border-beam@1.4.1`，无第三方 dependencies，懒加载 chunk 13.14 KB gzip | **采用**：仅在真实 streaming 阶段显示输入卡片底边流光描边 |
| `thinking-orbs` / `bot-avatars` | MIT · Copyright (c) 2026 Jakub Antalik | 额外依赖 `@base-ui/react@1.6.0` 等 | 不采用：与状态球/头像机制重复且增加依赖 |
| `deep-agent-composer` | 目录未授予 blanket license，源码来自用户项目 | `DeepAgentComposerEngine.js` 437KB + GSAP/Base UI/fortawesome 等重依赖 | 不采用：许可与体积均不合格，只借鉴交互理念 |
| `voice-glow` | MIT · Copyright (c) 2026 Jakub Antalik | 依赖 `voice-glow@0.3.0` | 不采用：maharness UI 无 MediaRecorder / SpeechRecognition 语音输入链路，无真实落点 |
| `distortion-waves` | MIT · Copyright (c) 2026 Jakub Antalik | WebGL2 + DOM 快照转场 | 暂不采用：转场复杂且对现有会话/表单布局有视觉侵入风险 |
| `liquid-glass-*`（23 项） | MIT upstream（Bilal Abdullah Gürşen） | 单组件引擎 161KB，示例还依赖 `@ui-sdk/*`、`@hugeicons/*`、`@number-flow/react` | 不采用：体积与依赖远超首屏/懒加载预算，且玻璃折射风格与当前纸质清稿视觉不匹配 |
| `dot-status` | 目录未提供独立 emoji 美术许可 | — | 不采用：素材授权不清晰 |
| `ai-generating` / `genie-menu` / `fluid-tooltip` / `glass-tab-menu` / `metaball-menu` / `soft-action-wheel` / `folded-emoji-scroll` / `elastic-panel-resize` / `inline-text-morph` / `nav-expanding-pill` / `collection-layout-morph` / `deep-agent-composer` / `selection-flower` | 目录无 blanket license 或设计/素材授权待核实 | 部分依赖 GSAP / 601KB 引擎 | 不采用：不把授权不清晰的代码或素材放进仓库 |

**许可核实结论**：LeiBox `/docs` 明确「使用须遵守原权利人的许可，学习用途声明不是统一授权，也不保证不会发生权利争议」；`/copyright` 说明不授予复制/分发/商业使用第三方内容的权利，代码许可不当然涵盖图片/字体/商标/参考设计；仓库 `LICENSE.md` 为 MIT + Commons Clause v1.0（可作为应用/产品的一部分使用与分发，但不得单独/打包出售或再分发组件本身）；`COPYRIGHT.md` 明确 9 个原有效果（`ascii-object` / `asciify` / `frost` / `glass` / `glass-object` / `glyph-rain` / `particle-object` / `particle-scroll` / `liquid-object`）不打包给 AI 拉取。因此不能把站点 120/129 项视为统一无条件可搬运，只能逐项核对 `detail.source.license`、`distribution.canRedistributeSource`、上游包许可与真实依赖后再取用。

上游 MIT 完整许可见 `web-agent/ui/src/lib/thinking-orb/LICENSE.md`、`web-agent/ui/src/lib/upload-tile/LICENSE.md`、`web-agent/ui/src/lib/border-beam/LICENSE.md`；代码文件头保留原始版权与 LeiBox 收录说明。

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
- `thinking-orb` 本身不引入任何新 npm 依赖；入口 bundle 仅增加约 5.6 KB gzip（远低于预算上限）。

### 2.4 upload-tile：真实附件上传进度与粒子上传瓦片

- 源码：`ui/src/lib/upload-tile/{UploadTray.tsx,LICENSE.md}` 为受控 React 适配层与许可说明；上游文件统一置于 `ui/src/lib/upload-tile/vendor/{UploadTrayEngine.js,UploadTrayEngine.d.ts,motion-runtime.ts}`，保留上游 MIT 文件头并纳入 biome/复杂度忽略的 vendor 约定。裁剪掉上游演示数据与内嵌预览 base64，只保留 `createUploadTile/createUploadTray`（引擎 1771 行 / 60,813 bytes），不伪装成自研代码也不计入自研复杂度基线。
- 数据链：`materialApi.uploadWithProgress(file, session, onProgress, signal)` 使用 `XMLHttpRequest` 调用真实 `/api/materials/import`，`upload.onprogress` 上报 0..1 真实字节进度，支持 `AbortSignal` 取消（reject `AbortError`）、20MB 预检与后端错误文案解析；原有 fetch `upload` 保持不变。
- 队列状态（`useComposerUpload.ts`）：附件上限 10、单文件 20MB，预过滤超限并在同批拦截后继续处理合法文件；每个上传任务生成 `upload-{generation}-{n}`，切换会话 `generation++` 并中止旧上传，卸载清理定时器与队列；失败/取消/移除分别走 `toast.error` / `toast.info` 并保留或同步移除对应附件胶囊。
- 组件（`ComposerUploadTray.tsx`）：把 `composer.uploads` 映射为 `UploadTray` 的 `{id,name,size}`，`size=56`、`gap=2`、`locale="zh"`；`onDone` 延迟 1100ms 自动回收已完成瓦片（保留附件胶囊），`onRemove` 由队列处理取消/失败退场并同步附件。
- 懒加载：`AttachmentControls.tsx` 在点击「添加文件」时预加载 `ComposerUploadTray`，`composer.uploads.length > 0` 才 `Suspense` 渲染，新增独立 chunk `ComposerUploadTray-*.js` **36.84 KB raw / 15.80 KB gzip**，不进入首屏入口包。

### 2.5 border-beam：运行态流光描边

- 依赖：`border-beam@1.4.1`（MIT，Copyright (c) 2026 Jakub Antalik，`peerDependencies` 仅 react/react-dom，无第三方 dependencies；`ui/package.json` 精确锁定 `1.4.1`）。
- 组件：`ui/src/components/chat/ComposerRunBeam.tsx` 仅在 `streaming === true` 时渲染 `BorderBeam size="line" colorVariant="forest"`，通过 `React.lazy` 独立懒加载；用 `useDarkTheme` 监听根节点 `class/data-theme` 使 `theme` 跟随应用主题（不是只跟随系统 `prefers-color-scheme`）；用 `usePrefersReducedMotion` 在 `prefers-reduced-motion: reduce` 下直接返回 `null`，不渲染动画。
- 叠放方式：`ChatComposer.tsx` 保持原 `InputGroup` 结构与 `data-testid="chat-composer"` 不变，仅给卡片加 `relative` 并把流光作为绝对定位装饰层 `inset:0` 放在卡片内末尾，`pointer-events: none` 不参与布局、不拦截输入；通过 CSS 变量按主题微调描边强度（浅色 `--beam-stroke-opacity: 2.4` / 深色 `0.9` 等），保持克制但清晰可见；`aria-hidden="true"`。
- 性能：未 streaming 时不渲染组件也不加载 chunk；懒加载 chunk `ComposerRunBeam-*.js` **84.06 KB raw / 13.14 KB gzip**；入口仅增加 `React.lazy` 边界约 +0.14 KB gzip。

## 3. 对标成熟实现的检查项

| 维度 | 成熟实现做法 | maharness 实测 |
| --- | --- | --- |
| 状态连续性 | 用形变而非替换图标表达思考→搜索→完成 | 600ms 贝塞尔 + 逐点 stagger 的连续 morph |
| 渲染质量 | Canvas DPR 适配，限制最高 2x 防止高分屏过绘 | `min(2, devicePixelRatio)`，22px/18px 两档专门调参 |
| 降级 | 不支持 Canvas 或减弱动效时仍静态可见 | 无 2D context 返回 noop；reduced-motion 静态一帧 |
| 资源回收 | 卸载/离屏停止循环与监听，不泄漏 | E2E 卸载后无 pageerror；`destroy()` 清理全部监听与画布 |
| 授权合规 | 保留 MIT 声明，不混入无许可素材 | LICENSE.md + 每个源文件头注释 |
| 体积 | 不为了装饰效果牺牲核心包体 | 入口 577.73/636.50 KB gzip（90.8%），预算门禁通过 |
| 视觉布局 | 状态球在会话头 56px 高度内不挤压标题与文案 | E2E 断言状态球完全处于 header 内且与状态文字中心偏差 <2.5px |
| 上传进度真实感 | 成熟上传队列用真实字节进度、可取消、失败可恢复，不伪造进度条 | XHR `upload.onprogress` 真实进度 + AbortSignal + 413/20MB 错误详情 toast + 保留任务草稿 |
| 上传队列边界 | 多文件并发/切会话/超限/卸载都要清理干净，不留孤儿请求与定时器 | 队列 generation 递增中止旧上传、卸载清理定时器、10 个/20MB 预检；单测 8 例覆盖 |
| 运行态反馈 | 动效必须绑定真实状态，不装饰性常驻；不拦截输入 | 仅 `streaming` 时出现，E2E 验证结束后卸载、运行中仍可在输入框追加文字 |
| 无障碍/主题 | 跟随应用明暗与 `prefers-reduced-motion`，不影响读屏与布局 | `MutationObserver` 跟随 `class/data-theme`，reduced-motion 直接不渲染；`aria-hidden` + 绝对定位不参与布局 |
| 懒加载与预算 | 重视觉组件按需加载，不挤占首屏入口包 | upload-tile 15.80 KB gzip、border-beam 13.14 KB gzip 均为独立懒加载 chunk |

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

### 4.1 第二轮（upload-tile + border-beam）验证证据

- 专项单测：`ui/src/tests/composer-upload.spec.ts` **8 passed**（完成回收、失败 toast、取消/叉移除附件、>10 与 >20MB 拦截、切 session 清空、mock XHR 真实进度与 AbortError/413）。
- 专项 E2E：`ui/e2e/upload-tile.spec.ts` **3 passed**（真实后端 + CDP 300KB/s 限速上传进度/取消、mock 上传完成回收、413 失败退场且草稿保留/无 console error），`ui/e2e/border-beam.spec.ts` **2 passed**（streaming 显示且对齐卡片内可绘制区域、pointer-events none、主题切换、结束后卸载、输入框可追加、reduced-motion 不渲染无 pageerror）。
- 门禁期间抓出并修复的问题：
  1. lint 7 error（全部位于新增 upload-tile）：把上游 `UploadTrayEngine.js` / `UploadTrayEngine.d.ts` 与 `motion-runtime.ts` 一并纳入 `vendor/`（与仓库 biome/复杂度忽略 vendor 的约定一致），`UploadTray.tsx` 格式化为单引号、清理非空断言与重复对象引用，`useComposerUpload.ts` 类型导入同步到 vendor 路径。
  2. border-beam 几何断言在移除外层 wrapper 后稳定失败：输入卡片 `overflow:hidden` + 1px 边框，绝对定位 `inset:0` 对齐的是卡片 padding box（比 border box 各边内缩 1px）。将流光圆角从 16 修正为与卡片 20px 外圆角匹配的内圆角 19px，E2E 改为按卡片边框宽度计算 padding box 期望矩形并断言各边误差 <1px。
- 最终全量 22 步门禁（`D:\Temp\run-leibox2-full-gates.ps1`，`ALL_GATES_PASSED`）：
  - `npm test` **2380 例（2379 pass / 1 skipped / 0 fail）**、`test:security` **422/422**、`threat-model`、`boundaries`、`complexity`、`framework`、`contracts`、`coverage`、`doc-facts`、两项插件校验、`typecheck`、`lint` **0 error** 全部 exit 0；
  - UI `tsc`、UI Vitest **64 files / 298 tests 全 pass**、`selftest`、`eval:ci` **30 通过 / 0 失败**、`build`、`bundle-budget`；
  - 最终包体：最大 chunk `main-Du8Oceos.js` **146.20/153.59 KB gzip（95.2%）**，入口 10 chunk **577.73/636.50 KB（90.8%）**，全部 78 chunk **1437.28/1558.72 KB（92.2%）**，原始总计 6194.16 KB；`ComposerUploadTray` 36.84 KB raw / 15.81 KB gzip，`ComposerRunBeam` 84.06 KB raw / 13.14 KB gzip；
  - 全量 Playwright **330 passed（11.6m）**（含 upload-tile 3 例、border-beam 2 例），`prod-deps-check` 生产依赖安装 + server 入口启动检查通过；
  - 证据截图：`D:\Temp\leibox2-final\{composer-run-beam.png,composer-run-beam-dark.png,composer-run-beam-crop.png,composer-run-beam-edge.png,upload-tile-progress.png,upload-tile-uploading.png,upload-tile-done.png,upload-tile-failed.png}`。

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

## 7. 第二轮（upload-tile + border-beam）收尾记录

- 本地全量 22 步门禁 `ALL_GATES_PASSED`（见 4.1），功能提交 `d780b80a feat(ui): 接入 LeiBox upload-tile 与 border-beam 完善附件上传与运行态反馈`（21 files, +3031/-53）经 GitHub Git Data API 校验 tree/commit 一致后推送成功。
- 远端复核：功能提交 `d780b80a` 的 CI **`52338226050` success**、E2E **`52338226003` success**、CodeQL **`52338226021` success**、Release **`52341435622` success**；semantic-release 自动发版 **`v0.15.0`**（release commit `f59c07e9`，含 CHANGELOG、README 徽章与三处版本号同步）。本地已快进到 `f59c07e9`，完成本记录回填后以 `[skip ci]` 推送，远端与本地一致、工作区干净。
- 工作区改动范围：`ui/package.json` 新增精确锁定 `border-beam@1.4.1`（无第三方依赖）、`ui/package-lock.json` 同步（resolved 归一 `registry.npmjs.org`），新增 `ui/src/lib/upload-tile/*`（上游文件在 `vendor/`）、`ui/src/lib/border-beam/LICENSE.md`、`ComposerUploadTray.tsx`、`ComposerRunBeam.tsx`、相关 hooks/API/CSS 与 3 个测试文件（composer-upload 单测、upload-tile/border-beam E2E）。