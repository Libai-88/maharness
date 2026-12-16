# 会话页「清稿」改造记录（2026-12-16）

> 方案来源：本轮会话计划第 11 节；先经「往来手札 / 清稿」两版试样评审，用户认可方向 B「清稿」，并追加两条要求：① 原版值班头像框（`HeroSticker`）的边框、样式、自选图片与恢复默认功能保持不变；② 值班头像同时作为对话页助手头像，让模型更拟人化。
> 本轮范围：`web-agent/ui/src/components/chat/*` 视觉表面与共享贴纸状态；不改后端 API/协议、不改运行轨迹面板、不新增依赖、不修改复杂度基线。
> 状态：正式实现、单测、E2E 回归、全量 E2E、质量门禁、多视口视觉验收与文档回填完成（验收日期 2026-12-17）。

## 1. 为什么改

原版会话页功能完整，但视觉仍偏通用工作台：空态是巨大品牌词标与通用卡片，对话态用户气泡、助手正文、过程记录与任务托盘之间缺少统一层次；过程摘要是普通折叠行，运行条、目标、审批、排队等状态各自为政，390 移动端压力场景下还怀疑阅读与输入空间不足。第一版试样「往来手札」尝试做旧手账风（大面积暖黄纸、小号字、金色批注），用户反馈“不如原版好看”，说明会话页需要的是**更安静、更清晰、更精致的现代阅读面**，而不是换一套复古主题。

「清稿」保留原版近白清爽、正文易读、白卡输入区的优势，在此之上做四件事：统一暖白纸面与苔绿/暖金克制的语义色、把过程摘要做成不抢正文的点阵步骤、重排任务与输入区层次、给空态与每个小部件加入只属于会话页的细节。不伪造数据，不引入紫色、印章或老旧图标。

## 2. 页面方案与落地细节

### 2.1 共享值班贴纸状态与助手头像

- 新增 `ui/src/sticker.ts`：存储 key 仍为 `maharness-sticker`，采用内存缓存 + `localStorage` 持久化，监听 `storage` 事件实现跨标签同步，`useStickerSrc` 通过 `useSyncExternalStore` 订阅，默认返回 `null`。
- `HeroSticker.tsx` 仅把原 `STORAGE_KEY/readStored/writeStored/clearStored` 抽成共享 store，改用 `useStickerSrc/setStickerSrc`；原 DOM 结构、`rotate-2` 旋转、crop 压缩（最大边 640 / JPEG 0.82）、“点击换一张图片”、恢复默认按钮、`aria-label`、`data-testid` 与“今日值班” caption 全部保留原样。
- 新增 `ui/src/components/chat/AssistantAvatar.tsx`：复用 `MessageAvatar`，默认显示 `BRAND_MARK_SRC`，换上自选贴纸时显示同一张 JPEG 圆形头像，并带白色纸环与深色主题适配；保留双击拍一拍与 `title="双击拍一拍"`，以 `data-testid="assistant-avatar"`、`data-sticker="default|custom"` 暴露状态。
- 实现：`ui/src/sticker.ts`、`ui/src/components/HeroSticker.tsx`、`ui/src/components/chat/AssistantAvatar.tsx`。

### 2.2 会话头与会话目录

- `SessionHeader.tsx` 改为两行：第一行标题 + 目录触发器；第二行在线状态点/连接状态 + `·` + 工作区项目名，移动端隐藏项目名与分隔符；根加 `chat-session-header` 与元信息类。
- `SessionOutline.tsx` 触发器显示“目录 N”，为通过 axe 将 `aria-label` 调整为 `会话目录 ${count}`；目录项加入 `01` 等编号，激活项苔绿底；超过 12 轮可筛选；底部提供 `Alt + ↑ / ↓` 快捷键提示；搜索框使用柔和 focus ring；窄屏继续以右侧抽屉呈现。
- 为了复杂度门禁，抽出 `MobileOutlineSheet` 子组件；目录搜索与列表逻辑保留在 `OutlineList`。
- 会话顶栏样式不修改 `AppView.tsx`，改为 `chat-theme.css` 中 `.workspace-canvas:has(.chat-clear) > header` 精确命中，避免 `AppView` 复杂度和行数恶化。
- 实现：`ui/src/components/SessionHeader.tsx`、`ui/src/components/chat/SessionOutline.tsx`、`ui/src/components/chat/chat-theme.css`。

### 2.3 消息、过程摘要与验证条

- `ChatThread.tsx`：内容类 `chat-thread-content`，间距 `gap-6 sm:gap-[22px]`，padding `px-4 pt-5 sm:px-8 sm:pt-7`，底部保留 `pb-40 sm:pb-44`；日期/时间标记加 `chat-marker`。
- `message.tsx`：用户气泡 `chat-user-bubble` 为浅白便笺（20/20/6/20 圆角、14.5px/1.72 行高，保留非透明背景契约）；助手正文 `chat-assistant-turn`/`chat-assistant-head`/`chat-model-tag`/`chat-assistant-body` 保持透明底与 15px/1.78 行高；验证条 `chat-verify` 带 `data-state={verification.status}`；助手头像替换为 `AssistantAvatar`。
- 新增 `ActivitySummary.tsx`：按真实步骤数最多显示 8 个点阵；失败点红色、运行中末点金色呼吸、完成苔绿；按钮保留 `activity-summary`、`aria-expanded` 与“展开/收起处理过程”可访问名，`summary.headline`、`summary.detail`（包含测试依赖的“工具 3 次”）仍留在 DOM 中。
- `ActivityLog.tsx` 使用新摘要组件；展开时包进 `chat-process-panel` 白色步骤面板，行间细分隔线，Trace 行加 `chat-process-rows`，默认仍折叠。
- 实现：`ui/src/components/chat/ChatThread.tsx`、`ui/src/components/chat/message.tsx`、`ui/src/components/chat/ActivitySummary.tsx`、`ui/src/components/chat/ActivityLog.tsx`。

### 2.4 输入台、运行条与任务托盘

- `ChatComposer.tsx` 增加 `chat-composer-dock`/`chat-composer-card`/`chat-composer-input`/`chat-composer-bar`/`chat-model-chip`/`chat-emoji-btn`/`chat-send-btn` 类与底部渐隐；输入卡 `focus-within` 柔和苔绿 focus ring；原生随草稿增长、停止/排队补充逻辑不动。
- `AttachmentControls`、`QueueHint`、`ShortcutHints`、`ThreadEndButton` 加对应 `chat-*` 类，保持原功能与可访问名。
- `RunControls.tsx` 根加 `chat-run-strip` 与 `data-status`；`RunMeta` 根加 `chat-run-meta`；`GoalPlanTrace.tsx` 加 `chat-goal-row`/`chat-goal-trigger` 与真实完成比例进度条 `.chat-goal-progress`；`ApprovalList.tsx` 为白卡、浅金图标圆、墨黑主按钮、移动端换行，保留审批按钮文案与流程；`ComposerTray.tsx` 加 `chat-task-details`/`chat-details-toggle`/`chat-task-top` 类。
- 实现：`ui/src/components/chat/ChatComposer.tsx`、`AttachmentControls.tsx`、`QueueHint.tsx`、`ShortcutHints.tsx`、`ThreadEndButton.tsx`、`RunControls.tsx`、`GoalPlanTrace.tsx`、`ApprovalList.tsx`、`ComposerTray.tsx`。

### 2.5 空态「起笔页」

- `WelcomeHero.tsx` 重写布局与类，但保留原 `HeroSticker` 组件不动：更大手写问候、`font-hand` 副标语、品牌词标与彩色下划线、白底胶囊能力标签（`chat-cap-chip`、`data-available`）、双列白色建议卡（编号 `01..06`、悬浮小箭头）、分隔线与无模型提示卡。
- 移动端收紧间距，保证值班贴纸在首屏可见。
- 实现：`ui/src/components/chat/WelcomeHero.tsx`、`ui/src/components/chat/chat-theme.css`。

### 2.6 响应式与 `min-w-0` 修正

- 发现从 1440 缩到 390 时消息区宽度残留 742px 导致右侧裁切；根因是 `ChatView` 外层弹性容器缺少收缩约束。
- 为不改 `AppView.tsx` 复杂度，改为 `chat-theme.css` 的 `.workspace-canvas:has(.chat-clear) > div { min-width: 0; }` 修复；实测 390 视口下 section/viewport/content 宽度均为 390 / 380 / 380。
- 390 高度压力场景通过收紧输入台间距（桌面 gap 10→7、padding-top 8、输入栏 padding-bottom 6；移动端 gap 6、padding-top 7）解决，最终线程高度 **135.86（>120）/ 169.66（>160）/ 315.44**，无横向 overflow。

## 3. 实测中发现的问题与修正

1. **390 响应式宽度残留**：`ViewBoundary` 外层 `div` 没加 `min-w-0`，resize 后消息区仍宽 742px 被右侧裁切；先尝试在 `AppView` 加类与 `min-w-0`，但触达复杂度门禁（`AppView.tsx` 418→423 行、complexity 38→40），最终全部撤回并用 `:has(.chat-clear)` CSS 精准修复。
2. **目录触发器 a11y**：axe 报 `label-content-name-mismatch`，初始 `aria-label` 与可见文本不一致；改为 `aria-label={\`会话目录 ${count}\`}`，可见文本保持“目录 N”，移动端隐藏计数但可访问名仍完整。
3. **目录搜索框 focus ring 过重**：自定义柔和 ring（苔绿 42% 边框 + 12% 3px 外环）替代默认粗环；用 Playwright 读取 `:focus-visible` 计算样式确认生效（`outline: none`，`box-shadow` 为苔绿 12% 3px）。
4. **压力用例空间不足**：390×640 `threadHeight` 曾低于 120；调整输入台间距与内边距后达标，并重跑 390/900/1440 三档压力用例全部通过。
5. **复杂度门禁**：`SessionOutline` 默认函数 63 行超过 60 行阈值，抽出 `MobileOutlineSheet` 后通过；未修改 `plan/complexity-baseline.json`。
6. **Biome 格式门禁**：`npm run check:quality` 初次失败于 10 个格式化 error，均为本轮新增/修改文件；用定向 `biome check --write` 修复后 `check:quality` 全链 EXIT=0（剩余 warning 为既有问题）。
7. **既有契约保持**：用户气泡非透明、助手正文透明且可选中、`activity-summary` 默认折叠且保留“工具 3 次”、`HeroSticker` 上传后 `data:image/jpeg` 持久化与恢复默认、助手头像默认/自选联动均通过回归。

## 4. 自动化与视觉验收

- UI 类型检查与构建：`npm run typecheck`、`npm run build` 通过。
- UI 单测：新增 `ui/src/tests/sticker.spec.tsx` 3 例（默认/自选/清空、`storage` 事件跨标签同步、`HeroSticker` 恢复默认按钮清 localStorage）；全量 **24 files / 104 tests passed**。
- 定向 E2E（chat-layout、session-outline、a11y、activity-fold）：**40 passed**；包含新增「换上的值班头像同步成为对话助手头像」与既有 6 主题贴纸、持久化/恢复默认共 8 例。
- 全量 Playwright E2E：**189 passed（4.6m）**，日志 `D:\Temp\chat-clear-acceptance-2026-12-17\e2e-full.log`。
- 完整质量门禁：`npm run check:quality` **EXIT=0**（lint / typecheck / boundaries / complexity / framework / contracts / coverage 全部通过）。
- 多视口视觉验收截图（保存在 `D:\Temp\chat-clear-acceptance-2026-12-17\`）：
  - `chat-welcome-1440.png`、`chat-welcome-390.png`：清稿空态与移动端首屏贴纸；
  - `chat-answer-1440.png`、`chat-answer-390.png`：对话页折叠态与 390 修复后布局；
  - `chat-process-open-1440.png`：处理过程展开后的白色步骤面板；
  - `chat-answer-dark-1440.png`：深色主题对话页；
  - `final-answer-1440.png`、`final-outline-focus-1440.png`、`final-outline-390.png`：最终目录搜索 focus 与移动端抽屉；
  - `chat-welcome-custom-1440.png`、`chat-answer-custom-1440.png`：自定义值班贴纸在空态与助手头像上的同步效果。
  - 截图来自 E2E mock 夹具，不是真实模型运行记录。

## 5. 变更文件

- 共享状态与单测：`web-agent/ui/src/sticker.ts`、`web-agent/ui/src/tests/sticker.spec.tsx`
- 新增组件：`web-agent/ui/src/components/chat/{AssistantAvatar,ActivitySummary}.tsx`、`web-agent/ui/src/components/chat/chat-theme.css`
- 修改组件：顶层 `HeroSticker.tsx`、`ChatView.tsx`、`SessionHeader.tsx`、`RunControls.tsx`，以及 `chat/{ActivityLog,ApprovalList,AttachmentControls,ChatComposer,ChatThread,ComposerTray,GoalPlanTrace,QueueHint,SessionOutline,ShortcutHints,ThreadEndButton,WelcomeHero,message}.tsx`（`AppView.tsx` 最终未改，顶栏与 `min-w-0` 均由 `chat-theme.css` 的 `:has(.chat-clear)` 规则处理）
- E2E：`web-agent/ui/e2e/chat-layout.spec.ts`（新增头像同步用例）
- 文档：本文件、`HANDOFF.md`、本轮会话计划文件

## 6. 全量 E2E、提交与遗留

- 功能实现与全量回归已完成：定向 40 passed，全量 189 passed（4.6m），`check:quality` EXIT=0。
- 功能提交与文档提交见本轮 Git 记录。
- 遗留：无阻塞项。后续继续「一页一策」时沿用本次原则：保留既有功能与可访问名契约，优先通过局部 CSS / 小组件实现，不扩大页面组件复杂度；值班头像共享状态可供后续页面复用。