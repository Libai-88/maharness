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
