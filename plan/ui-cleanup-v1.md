# maharness 前端精简与视觉收口 v1

状态：已完成（已提交）
日期：2026-12-05
分支：`feat/agent-os-reset`
范围：`web-agent/ui` 为主，`web-agent/server` 仅做低风险静态资源优化

## 目标与边界

- 精简前后端代码，不改变现有功能、路由、数据契约与交互能力。
- 前端从“暖纸 + 玻璃 + 装饰性组件堆叠”收敛为 Freehand 式的内容优先界面：近白/中性灰画布、墨色文字、1px 边框、少阴影、少渐变、多留白。
- 不做彻底重构；保留主题、品牌切换、首页贴纸、审批、轨迹、批量会话、插件等既有能力。
- 现有 E2E 选择器与可访问性契约视为功能的一部分，不随意改文案。

## 设计 token

- 浅色：`#fafaf9` 画布、`#ffffff` 卡片、`#1b1b19` 文字、`#6b6b64` 次级文字、`#e7e7e2` 边框。
- 深色：`#0c0c0d` 画布、`#151517` 卡片、浅色主按钮 `#ecece8`。
- 默认品牌色改为墨黑 `#1f1f1d`；辅助色为苔绿 `#4f7767`、低饱和棕 `#9a7a4d`。
- `--radius` 从 `0.875rem` 收到 `0.75rem`；删除环境光、玻璃模糊变量、紫色模式色与未使用的 `.glass-surface` / `.primary-glow` / `.nav-pill`。
- 计划模式改为低饱和蓝灰 `--mode-plan`，全站不再出现紫色。
- 删除旧别名 token（`--bg-*`、`--text-1..4`、`--teal`、`--orange`、`--red`），模式圆点直接使用语义变量。

## 壳层与导航

- 侧栏 272px → 264px；顶栏由半透明模糊改为实色 + 细边框。
- 删除顶栏面包屑与重复品牌标识，非聊天页直接显示简洁标题。
- 会话列表去掉每项重复的小 Logo，改为纯文字；未读只保留一个苔绿小点。
- 新建会话按钮改为紧凑的墨黑按钮；批量管理按钮降为透明图标。
- 侧栏分组标题改为 10px 全大写、增加字距；小号文字统一使用完整 `text-muted-foreground`，避免透明度导致对比度不足。

## 欢迎页与贴纸

- 欢迎页改为眉题、主标题、一句说明、能力状态、两列编号建议；删除 6 张大描边卡片和大面积色块。
- 保留 `data-testid="chat-welcome"`、全部建议文案、配置模型入口、贴纸换图/恢复默认按钮。
- `HeroSticker` 移除 `browser-image-compression` 与附件组件，改为原生 `Image` + Canvas 等比压缩（最长边 ≤640px，JPEG 0.82）。
- 保留 2deg 旋转、localStorage 持久化、恢复默认与 Spinner；默认图 `object-contain`，自定义图 `object-cover`。

## 消息与输入

- 用户气泡从橙色 tint 改为浅灰 `secondary` + 细边框；助手消息取消气泡底色，头像缩为 24px 透明底。
- 消息区增大纵向留白，正文行高 1.65。
- Composer 保持原生 placeholder “跟 maharness 说点什么…（按 / 看命令）”，以兼容既有 E2E 和可访问性契约。
- 输入框 `min-h-14`，最大高度 `min(14dvh, 7rem)`，为多审批卡留出阅读空间。
- 模型选择、会话成本改为轻量文本，不再使用药丸/色块。

## 设置页与基础组件

- 设置页品牌显示名改为“素白 / 墨灰 / 苔绿”，内部 id 仍为 `doodle` / `ink` / `moss`，保存逻辑不变。
- 设置左侧导航改线式选中；内容列从 `max-w-4xl` 收到 `max-w-3xl`。
- Button、Card、Alert、Dialog、Popover、Dropdown、Select、Sheet 等基础件统一去阴影/去背景模糊、圆角 `rounded-xl` 或 `rounded-lg`、边框 `border-border`。
- 焦点环统一 2px；保留键盘可达性与 axe 对比度要求。

## 性能与依赖

- 从 `ui/package.json` / `package-lock.json` 移除 `browser-image-compression`，删除 `uzip` 锁条目；JSON 已通过 Node 解析校验。
- 构建产物体积（同一构建命令）：
  - 改动前 `main`：300.70 KB / gzip 100.62 KB
  - 改动后 `main`：239.39 KB / gzip 76.28 KB
  - 原始体积约 -20.4%，gzip 约 -24.2%
- 当前 `index CSS`：192.58 KB / gzip 29.76 KB。

## 后端

- `server/index.ts` 的静态托管抽到 `server/ui-static.ts`：入口只保留一行 `mountUi(...)`，`startServer` 不再继续膨胀；`server/index.ts` 从 863 行降到 857 行，低于复杂度基线。
- 静态缓存策略：`index.html` 为 `no-cache`；`assets/` 下带哈希文件为 `public, max-age=31536000, immutable`。不改变路由和 API 行为。
- 尝试把 `server/context.ts` 收口为复用 `core/chat/compact` 的兼容 shim，但被 `server/tests/boundary.spec.ts` 拒绝：server 不得直接 import core。已回退该文件，保留原实现；这是一次被门禁纠正的优化，不强行绕过层级约束。

## 验证记录

已通过：

- `web-agent/ui`：`npm run typecheck`
- `web-agent`：`npm run typecheck`
- `web-agent/ui`：`npm run build`
- `server/tests/boundary.spec.ts`：2/2
- E2E：
  - 全量 125/125 通过（最终构建，含 a11y、file-workbench、chat-layout、settings-layout、bubble-menu、sse 等）
  - 重点视觉用例：浅色欢迎页、深色欢迎页、1440px 多项审批、首页贴纸换图、1440px 设置页
- 全量后端测试：1547 项 / 1546 通过 / 0 失败 / 1 跳过，与历史基线一致。
- `check:complexity` 通过；`check:boundaries` 2/2 通过；`check:contracts` 通过。
- 静态缓存 smoke：`index.html` 与 SPA fallback 为 `no-cache`，`assets/*.js` 为 `public, max-age=31536000, immutable`。

最终截图：

- `ui/test-results/chat-layout-light-doodle-主题与首页贴纸布局/desktop.png`
- `ui/test-results/chat-layout-dark-doodle-主题与首页贴纸布局/desktop.png`
- `ui/test-results/chat-layout-1440px-多项审批、目标与任务状态并存时保留阅读和输入空间/context-layout.png`
- `ui/test-results/settings-layout-1440px-页面布局、表单与详情可访问/settings.png`

提交：

- `refactor(ui): 统一 Freehand 式视觉并精简前后端`（`feat/agent-os-reset`）

## 过程中被测试纠正的两处

- 欢迎建议按钮新增编号后，按钮可访问名变成“04 读懂并对比论文”，导致 `file-workbench` 以精确名称查找失败；先补 `aria-label` 又触发 axe 的 `label-content-name-mismatch`。最终把编号移到按钮外、作为装饰性 `aria-hidden` 文本，按钮本身只保留建议文案，E2E 与 axe 同时通过。
- 输入框 placeholder 一度改成“输入消息，或拖入文件”，导致 `a11y.spec.ts` 依赖原 placeholder 的 4 条测试失败；已恢复原文案“跟 maharness 说点什么…（按 / 看命令）”。

## 已知遗留

- 长草稿 + 多审批卡同时存在时，审批区仍会压缩为滚动区：首张卡完整、后续卡需要滚动查看；输入框上限 7rem 已缓解，但未把所有审批卡同时铺开。
- 插件管理与缓存页保留 1200px 宽内容布局：成本页五张指标卡需要横向空间，插件卡也保持同一宽度；不再强行收窄。
- `server/model-cost-estimator.ts` 等“仅测试引用”的模块尚未删除，避免误删未来能力。
- `ui/package-lock.json` 为手工移除依赖，当前 npm 的 `./cache/policy.js` 缺失导致无法重新生成锁；已用 Node 校验 JSON。

## 第二轮：排版尺度与留白精修（2026-12-05）

触发：用户反馈“前端还是差很多，字体字号、边距不到位，很多地方字体贴边”。这一轮不改颜色、信息结构和交互，只统一排版尺度与控件内留白。

### 统一尺度

- 对话正文 15px / 行高 1.65；Markdown 15px / 1.75；移动端欢迎正文 14.5px / 24px 行高。
- 欢迎标题桌面 34px、移动 28px；眉题、能力状态、建议编号统一到 11–12px，建议正文 14px。
- 侧栏会话标题 14px、预览 12px、时间 11px；分组标题 11px；会话行最小高度 56px，横向内边距 12px。
- 顶栏标题 15px、连接状态 12px；设置分区标题 15px、说明 13px。
- 控件：Button 默认 `px-4`，`sm` 为 `h-8 px-3`，`xs` 为 `h-7 px-2.5`；Input / Select 高 40px、横向 14px；Textarea `px-3.5 py-2.5`；Badge 高 24px、横向 10px。
- 容器：Card 默认内边距 24px、小卡 20px；Item 16px / 12px；页面统一 `p-5 md:p-8`（20 / 32px）；设置导航 192px、内边距 16px，内容列保持 `max-w-3xl`。
- 对话列与输入区统一 `px-5 sm:px-8`；用户气泡 `px-4 py-2.5`；欢迎区桌面间距 40px、移动 28px。
- 插件页同步：待办看板与工作台页改为 20 / 32px 页面留白、24px 页标题，看板列内边距 16px。

### 被本轮审计抓到的真实缺陷

- `DialogContent` 内边距 20px，但 `DialogFooter` 仍用 `-mx-4 -mb-4`，页脚比内容多缩进 4px；`AlertDialog` 同样存在。已改为内容 24px、页脚 `-mx-6 -mb-6 p-5`，并修正关闭按钮位置与标题行高。
- `Input` 已升到 40px，但 `InputGroup` 基础高度仍是 36px，搜索框会出现内外高度不一致；已统一为 40px。
- 命令面板搜索区仅 4px 外边距、输入高 32px、分组标题与条目左缘不对齐；已改为 10px 外边距、40px 输入、统一 16px 文本左缘。
- 侧栏重命名输入行仍是旧的最小高度 52px / 10px 内边距，已与会话行统一为 56px / 12px。

### 取舍

- 设置内容列保持 `max-w-3xl`，不通过拉宽掩盖密度问题；本轮靠字号、行高和 24px 卡片内边距解决。
- 移动端欢迎页优先保证建议项 41px 点击高度，因此第 6 条建议落在输入区上方的滚动渐隐区，需要轻滑查看；没有为了“一屏全见”把点击目标压到 36px 以下。

### 验证

- `web-agent/ui`：`npm run typecheck`、`npm run build` 通过。
- `web-agent`：`npm run typecheck` 通过。
- 后端：1547 项 / 1546 通过 / 1 跳过 / 0 失败。
- UI E2E：125/125 通过（含 390 / 900 / 1440 布局、axe、设置、看板、工作台）。
- `check:complexity`、`check:boundaries` 2/2、`check:contracts` 均通过。
- 体积：`main` 245.28 KB / gzip 78.19 KB；CSS 198.48 KB / gzip 30.73 KB（字号与留白调整带来的小幅增长）。

最终截图：

- `web-agent/ui/test-results/chat-layout-light-doodle-主题与首页贴纸布局/desktop.png`
- `web-agent/ui/test-results/chat-layout-light-doodle-主题与首页贴纸布局/mobile.png`
- `web-agent/ui/test-results/chat-layout-dark-doodle-主题与首页贴纸布局/desktop.png`
- `web-agent/ui/test-results/chat-layout-1440px-多项审批、目标与任务状态并存时保留阅读和输入空间/context-layout.png`
- `web-agent/ui/test-results/settings-layout-1440px-页面布局、表单与详情可访问/settings.png`
- `web-agent/ui/test-results/settings-layout-390px-页面布局、表单与详情可访问/settings.png`
- `web-agent/ui/test-results/todo-board-light-1440px-看板布局与可访问性/board.png`
- `web-agent/ui/test-results/workbench-light-工作台布局与可访问性/light.png`

## 第三轮：品牌感与艺术方向（2026-12-05）

触发：用户反馈页面“特别扁平，少了一些艺术设计”，并直接对比 Microsoft FreeHand 的桌面端。

### 诊断

FreeHand 的“克制”不是把所有东西磨平成灰底黑字，而是三件事同时成立：

1. 一个 authored 的品牌记号与展示字体，建立第一眼识别；
2. 衬线、手写体和 UI 无衬线之间的强对比，让文字本身有表情；
3. 极宽容的留白和一个不喧闹的彩色焦点。

上一轮解决了尺度，但品牌只缩在角落贴纸里，页面没有视觉主角，所以仍然像一张排版正确的工具页。

### 本轮落地

- 字体：自托管 Instrument Serif（OFL，`public/fonts/`），只用于品牌 lockup、英文题眼；中文题句使用 `Kaiti SC / STKaiti / KaiTi` 回退，正文继续 Geist，不把整页变成杂志。
- 品牌：新增 `brand/BrandStroke.tsx`，一条陶土—麦金—苔绿—雨灰的连续笔触（取自羊角），用于侧栏与首页；保留小羊贴纸，但默认图改为纯图标，不再和 wordmark 重复。
- 首页：改为品牌居中 lockup（桌面 68px、移动 46px）+ 手写题句 + 渐变笔划 + 能力状态 + 编号建议；问候与贴纸放在同一顶部行，贴纸仍是可换图的实体照片卡。
- 表面：加很轻的纸面颗粒、两处低饱和径向 wash；卡片加 1px 内高光与几乎看不见的托底；输入区与浮层使用 `surface-sheet`；顶栏/侧栏改成半透明层。
- 页面：设置页标题上移到内容首位（此前“开始使用”卡片会跑到标题前面），并统一为 `Settings` 衬线题眼 + 24px 标题；工作台、待办看板、工作台插件页统一为英文衬线题眼 + 30px 标题，页面背景接入同一画布。
- 修复：欢迎页的“回到底部”按钮只在有消息时显示，避免空会话中浮在建议列表上；侧栏选中态、设置页竖向选中线加入低饱和品牌色。

### 取舍

- 品牌色只出现在笔触、选中态、设置页指示线和极少数状态点，正文保持黑灰；没有引入紫色。
- 深色模式降低 wash 强度，避免大面积棕色雾；贴纸在深色下自然融为一张暗底照片。
- 首页的留白与居中 lockup 会牺牲一点首屏信息密度，但这是本轮“艺术感”的主要来源；建议列表仍保持两列可扫读。

### 验证

- `web-agent/ui`：`npm run typecheck`、`npm run build` 通过。
- `web-agent`：`npm run typecheck` 通过；后端 1547 项 / 1546 通过 / 1 跳过 / 0 失败。
- UI E2E：125/125 通过（含浅/深/三品牌主题、390/900/1440、axe、设置、看板、工作台）。
- `check:complexity`、`check:boundaries` 2/2、`check:contracts` 均通过；复杂度门禁曾抓到 WelcomeHero 63 行、HeroSticker 75 行等新增超标，已通过拆出 `HeroBrand` / `StickerPhoto` 收口。
- 构建体积：`main` 248.46 KB / gzip 79.35 KB；CSS 206.85 KB / gzip 32.37 KB（含字体与品牌层新增样式，字体文件另计）。

## 第四轮：独立品牌手写字标（2026-12-05）

触发：用户认为空状态页的 `maharness` 仍是规整的排版文字，要求像 FreeHand 一样有单独设计的品牌手写体；第一版交付后补充“笔迹太规矩了”。

### 诊断

- 第三轮的 Instrument Serif 解决了“像杂志刊头”的问题，但 wordmark 仍是被排版出来的文本，缺少手写笔迹的个性。
- 品牌字标需要专用字形、可缩放的收笔记号，以及与 `BrandStroke` 的呼应；不能把正文或全站标题都换成手写体。
- 第一版选 Kalam 400 后，清楚但字面仍接近字库，缺少笔势的倾斜、粗细对比和连笔；需要更接近签名而不是“手写字体样例”。

### 反馈修正

- 第一版 Kalam 400 的取舍是“先保证可读”，但用户要的是品牌个性，不是另一套正文字体。
- 改为 Kaushan Script：笔画更斜、粗细对比更强、字与字之间有笔势呼应，仍能一眼读出 `maharness`。
- 字标尺寸随字体的 x-height 上调：桌面 84px、移动 54px、侧栏 27px；`BrandStroke` 保持原尺寸，避免头重脚轻。

### 本轮落地

- 新增自托管 Kaushan Script（OFL，`public/fonts/kaushan-script-latin.woff2`，34 KB），只用于 `maharness` 字标。
- 新增 `brand/BrandWordmark.tsx`：Kaushan Script 手写 `maharness` + 末尾品牌渐变圆点；圆点用 `em` 随字号缩放，浅/深色继承文字色。
- 首页 lockup 改为桌面 84px、移动 54px；侧栏字标 27px。
- 展示衬线 Instrument Serif 继续用于英文题眼，形成“手写品牌 / 衬线题眼 / Geist 正文”的三级对比。

### 取舍

- 比较 Caveat 600/700、Caveat Brush、Kalam 400/700、Kaushan Script、Sriracha、Yellowtail、Permanent Marker、Lugrasimo：Caveat 偏轻，Caveat Brush 偏圆，Kalam 仍像字库，Sriracha 太圆，Yellowtail 太复古，Permanent Marker 太硬，Lugrasimo 仍偏排印；Kaushan 的笔势最接近“签字”，又不牺牲可读性。
- 试过字标尾笔与下划线，都会变成游离笔画；最终只保留圆点，和 `BrandStroke` 的金色中心点形成呼应。
- 字标不参与正文和页面标题，避免全站手账化。

### 验证

- UI typecheck / build、web-agent typecheck 通过。
- UI E2E 125/125 通过（含 axe 首屏、浅/深三主题、390/900/1440、设置/看板/工作台）。
- `check:complexity`、`check:contracts`、`check:boundaries` 通过。
- 构建体积：`main` 248.88 KB / gzip 79.46 KB；CSS 207.41 KB / gzip 32.53 KB；新增字体 34 KB（不打包进 JS/CSS）。

### 路径化（同日第二轮）

用户确认后，把 9 个字母从 Kaushan Script 的轮廓转成 SVG 路径，不再让字标依赖字体文件。

- 用 `fontTools` + `uharfbuzz` 按 `maharness` 的 advance 导出 9 个 glyph 的 path；HarfBuzz shaping 与逐字符取 glyph 的结果一致，没有额外的 contextual alternates 或 kerning。
- 试过三种“更不规矩”的做法：逐字随机位移/旋转、从最后一个 s 接一条锥形尾笔、基线波浪 + 整体倾斜。前两种会撞字母或断连笔，第三种在 84px 下几乎看不出来；均未采用。
- 最终采用整体定制切：字面压窄 6%（`0.94`）、抬高 4%（`1.04`）、前倾 3°；`m`/`h` 各加 6 单位描边配重；最后一个 `s` 自带的回锋直接作为收笔，不再额外加尾笔或句点。金色只留在 `BrandStroke` 的旋涡中心，避免字标读成“maharness.”。
- 逐字强改骨架（尤其是 `m` 起笔、`h` 上升部、`s` 尾部）在 230px 下会拉出尖刺、断开连笔，因此这一版保留了原骨架的连笔关系，只改字面比例、重心和配重；这是“定制切”，不是完全重画。若继续往真正手绘骨架走，需要重新设计单线骨架，而不是继续扭 Kaushan 的控制点。
- `BrandWordmark.tsx` 改为内联 SVG：`role="img"` + `aria-label` 保留可访问名称，内部 SVG `aria-hidden`；浅/深色继续继承 `currentColor`。路径数据在 `brand/wordmarkPaths.ts`，首页/移动/侧栏字号仍为 84/54/27px。
- 删除 `public/fonts/kaushan-script-latin.woff2`、`OFL-KaushanScript.txt`、`index.css` 的 Kaushan `@font-face` 和 `--font-logo` token；仓库不再保留这个字体的运行时依赖。

验证：UI typecheck / build 通过；UI E2E 125/125 通过（含 axe 首屏、浅/深三主题、390/900/1440）；`check:complexity`、`check:contracts`、`check:boundaries` 通过。构建体积：`main` 258.33 KB / gzip 84.58 KB；CSS 206.75 KB / gzip 32.36 KB；字体资产减少 34 KB，主包因内联路径增加约 9.4 KB，首屏总下载净减少约 24.5 KB。
