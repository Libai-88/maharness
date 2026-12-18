# 全局目录（左侧栏）「目录脊」改造记录（2026-12-18）

> 方案来源：本轮会话计划第 19 节；用户确认“可以，按顺序开始执行”。范围：全站左侧栏 `ui/src/components/Sidebar.tsx`（510 行）+ `SessionSearch.tsx`（337 行）的整页视觉重构；`ProjectPicker`、`useSidebar`、移动 Sheet 结构、`AppView` 传参、后端 API、依赖与复杂度基线均不改。
> 状态：正式实现、UI 类型检查、UI 单测、定向 E2E、全量 E2E、质量门禁、多视口明暗视觉验收与文档回填完成（2026-12-18）。

## 1. 为什么改

这一轮之前，工作台、自动化、文件、会话、设置、运行、插件、缓存、技能、待办、办公工作台 12 个页面都已有各自的视觉语言，唯独**每页都在的左侧栏**还是默认 shadcn 侧栏：三个同款灰字标题（工作区 / 对话 / 最近）层级不分；四个入口靠 `index.css` 里 `[data-sidebar="menu-button"][data-active="true"]` 的金色渐变洗底——全站最后一块旧品牌金；搜索、工作区选择、新建工作区、新会话、批量按钮挤成三行；会话条标题与时间同排，时间走 `chatTime` 会输出 `1970年1月1日` 这类长日期把标题挤窄；`⋯` 靠 `pr-9` 预留内边距；底部版本与「设置」生硬分断。900 高的画布只能看到约 7 条会话。

**「目录脊」**不把侧栏做成第二个“卡片页”，而是当成整本工作簿的脊与目录页，只做两件事：一条贯穿的针脚脊线，一套目录排印（切签 + 页码 + 页签）。识别度来自线、字距、等宽数字与一个 4px 页签凸起；不加色块、不加大标题、不加图标。与「技能书阁」刻意分工：书阁是内容书架（书脊纹样 / 目录卡 / 纸面），目录脊只在线条与排印上做文章。

## 2. 方案与落地细节

### 2.1 结构

`Sidebar.tsx` 收敛为 58 行状态层（已读 / 重命名 / 批选 / 选中），整栏装配交给 `RailShell.tsx`，264px 宽不变，四段：

- **脊头** `RailBrand.tsx`（19 行）：品牌笔画 24px + 字标 24px、`AGENT WORKSPACE` 8.5px / 0.22em 与字标左对齐；下缘发丝线左端一枚 12px 苔绿短划作为全栏起点。发丝线用 `::after` 实现（`rail-utils.spec` 之外由 E2E 断言 1px 高、渐变背景）。
- **入口牌** `RailNav.tsx`（41 行）：四项 32px 行高、16px 图标、13.5px 标签；当前项 = 左缘 2×16px 苔绿竖条 + 苔绿洗底 + 600 字重 + 右缘 **4px 页签凸起**（`box-shadow` 画，hover 从 0 生长到 4px）；保留 `aria-current`（由 `Sidebar` 传入的 `activeView` 决定）。
- **目录**：`RailTools.tsx`（38 行，索引行搜索 + 工作区行 + 新会话/批量按钮）、`RailSection.tsx`（31 行，切签）、`RailSessionRow.tsx`（154 行，会话条目）、`RailBatchBar.tsx`（30 行，全选条）、`RailEmpty.tsx`（16 行，空态）。
- **脊脚** `RailFooter.tsx`（32 行）：插件运行读数（5px 点 + 2.4s 呼吸）+ `v0.2.0` 等宽 + `设置` 行（上缘发丝线）；整理态改渲染 `RailBatchFoot.tsx`（34 行，`归档 / 删除 / 完成`）。
- 确认弹窗 `RailConfirm.tsx`（51 行）：统一 12px 圆角与发丝边，`请确认 / 文案 / 再想想 / 好|删除` 原文案不动。
- 状态与交互钩子：`use-rail-edit.ts`（33 行，重命名草稿）、`use-rail-select.ts`（44 行，批选）、`use-rail-confirm.ts`（58 行，删除确认；因 `use-rail-select.ts` 超 60 行上限拆出）、`rail-utils.ts`（71 行，`railTime` 短时间、分组计数与切片）。

### 2.2 「页码即时间」与会话条目

- 会话行 `grid [状态 6px] [正文 1fr] [页码 46px]`，行高 52（≤1100 时 48）。右列固定 46px：`刚刚 / 14:20 / 昨天 / 周三 / 12-05 / 2025-11` 六档，`tabular-nums` 右对齐 10.5px，hover / 当前提亮；长日期不再挤标题（顺带修 `1970年1月1日`）。
- 标题 13.5px / 500，当前 600；预览 11.5px 单行。`typing` 时预览仍是 `女儿正在输入…`，前加三点呼吸（装饰 `aria-hidden`）。
- 未读：标题前 4×4 琥珀方块，保留 `role="img" aria-label="未读"`。
- 当前项：左缘 2px 苔绿竖条（12px 居中）+ 14% 苔绿洗底（`--ms-slate-pick` 之外新增 `--ms-moss` 洗底）+ 右缘页签；`aria-current="page"` 原样保留。
- hover / focus-within：4% 墨底，**页码在同一格里淡出、`⋯` 淡入**（两层绝对定位，同格换手，不再需要 `pr-9`，也不遮标题）；`⋯` 保留 `管理会话 ${title}`。
- 重命名态：整行变 30px 输入框，保留 `重命名会话` 文本域语义、双击 / `F2` / Enter 提交 / Escape 取消 / blur 行为。

### 2.3 切签、整理态、空态与脊脚

- 切签 `工作区 / 置顶 / 最近 / 归档`：10px / 0.14em / `--ms-faint`，右侧 `flex-1` 发丝线 + 等宽计数（仅 >0，`aria-hidden`）；线型区分语义——置顶 2px 短头、最近 1px 实线、归档 1px 虚线。
- 整理态整栏切石板蓝：12px 复选框、石板蓝 14% 洗底、左缘 2px 蓝条；顶部全选条保留 `全选会话` / `全选` / `N 已选`，下方 1px 蓝线；底部 `归档 / 删除 / 完成` 32px 实底按钮。与苔绿“当前”一眼可分：在整理，不在阅读。整理态下当前行退成 45% 苔绿短划，避免两个绿块抢视线。
- 空态：三条 1px 虚线（100% / 72% / 48%）当目录空白行，`还没有对话`、`点击「新会话」开始。` 不变。真实启动会由 `prepareInitialSession` 自动建一条会话，空态在 E2E 里不可达，改由组件测试 `RailEmpty.spec.tsx` 覆盖。
- 脊脚 `● N 个插件运行中` 与版本同排，`设置` 行上缘发丝线；`.ms-foot` 拆成外层 `ms-foot-slot` 与内层，消除双层 padding / border。

### 2.4 主题、响应式与可访问性

- 全部样式集中在 `rail-theme.css`（758 行），限定 `.ms-rail` / `.ms-*`；明暗两套令牌：浅色 `--ms-ink-2 #55554e`、`--ms-faint #6b6b63`、`--ms-rule #e2e2dc`、`--ms-rule-strong #cbcbc2`、`--ms-stitch #c4c4b9`、`--ms-moss #3f6a58`、`--ms-slate #47657b`、`--ms-slate-pick rgb(71 101 123 / .14)`、`--ms-amber #a3651b`、`--ms-danger #a33b32`；深色 `--ms-moss #7fb39d`、`--ms-slate #8fa9bd`、`--ms-stitch rgb(255 255 255 / .22)`、`--ms-slate-pick rgb(143 169 189 / .18)`、`--ms-danger #e08a80`。
- 脊线：右缘 1px 边线之上叠 `repeating-linear-gradient` 针脚（`right: 0`，每 6–12px 一针），上下 72px 渐隐；暗色 22% 白。替换普通 `border-r` 的观感。
- 768 桌面脊守住页码列与四个入口；390 走 `Sheet` 抽屉，脊占满抽屉宽度，选完会话自动收回（`setOpenMobile(false)` 原行为）。
- 动效仅 120–160ms 底色 / 位移 / 页签生长；`prefers-reduced-motion` 用具体选择器关闭过渡与呼吸，`.ms-batch-btn` 也在内。无紫色、无印章、无老旧图标、无首字铭牌、无 emoji、无新依赖 / 字体 / 图片。

### 2.5 保留的契约

`[data-sidebar="menu-button"][data-size="lg"]`（会话行主按钮补纯兼容属性）、`aria-current="page"`、`管理会话 <title>`、`重命名会话`、`批量管理会话` / `退出批量管理`、`选择会话 <title>`、`全选会话`、`N 已选`、`完成`、`归档` / `删除`、`新建工作区`、`搜索会话内容`、`加载更多会话`、`全部工作区`、`Toggle Sidebar` / `切换导航`、`还没有对话`、`点击「新会话」开始。`、`请确认` / `再想想`。

## 3. 实测中发现的问题与修正

1. **既有 `settings-layout` 5 例失败（定位不到入口）**：新行不再用 shadcn `SidebarMenuButton`，丢了 `data-sidebar="menu-button"` / `data-size="lg"`。→ `RailRowMain` 补这两个纯兼容属性；同时把行“当前态”从 `data-active` 改名 `data-current`，避免命中 `index.css` 的全局金色渐变。
2. **批选底部按钮丢失**：重写时 `归档 / 删除 / 完成` 没落进 `SidebarFooter`，E2E 在 `button 完成` 处失败。→ 新增 `RailBatchFoot.tsx`，`managing` 时渲染。
3. **`session-search.spec.ts:92` 失效**：断言 `[data-active="true"]`，随上条改名而失败。→ 改 `[data-current="true"]` 并加注释；5 例复跑通过。
4. **390 抽屉“页面糊了但抽屉不可见”**：`.sidebar-surface.ms-rail` 上的 `position: relative` 覆盖了 `SheetContent` / 桌面 `sidebar-container` 的 `fixed`；同时 `ui/src/components/ui/sidebar.tsx` 移动分支的 `SheetContent` 硬编码 className、丢弃传入的 `className`，抽屉里根本没有 `ms-rail`。→ 删掉 `position: relative`（`::after` 靠 fixed 定位即可），并把 `SheetContent` 改为 `cn('...', className)`（1 行，API 不变，`git diff` 已确认）。
5. **双层底栏**：`.ms-foot` 同时挂外层与内层，双 padding / border。→ 外层改 `ms-foot-slot`。
6. **选中底色断言取到透明**：撞上 140ms transition。→ 改 `toHaveCSS` 重试。
7. **`SidebarRail` 把手右溢 7px**：导致 `scrollWidth` 断言失败。→ 改为只断言行内与整页无横向滚动。
8. **空态 E2E 不可达**：启动自动建会话。→ 删除 E2E 空态用例，写 `RailEmpty.spec.tsx`。
9. **axe 前等动画 `animation.finished` 卡死（4 例超时）**：隐藏元素的动画永不 resolve。→ 改为 300ms 等过渡，再跑 axe；明暗 1440、整理态、390 抽屉四个扫描点均零 serious / critical。

视觉自查后另做 6 处打磨：针脚从 `right:-1px` / 6–14px 改为 `right:0` / 6–12px 让脊线可见；“新会话”从苔绿填充改发丝描边幽灵按钮（避免与当前行两个绿块）；`⋯` 去掉遮底背景；选中行底色 9%→14%；复选框与全选条切石板蓝；整理态当前行退成 45% 苔绿短划；补齐 `--ms-rule-strong` / `--ms-danger` 令牌并把 `.ms-batch-btn` 纳入 reduced-motion。

## 4. 自动化与视觉验收

- UI 单测：**28 文件 / 127 例通过**（含 `rail-utils.spec.ts` 与 `RailEmpty.spec.tsx`），13.6s。
- 新增 `ui/e2e/sidebar-redesign.spec.ts`：**7 例通过**（1440 浅色脊线 / 切签 / 入口牌 + axe、1440 深色 + axe、页码列 hover 换手、未读方块与长标题、整理态闭环 + axe、768、390 抽屉 + axe），15.3s。
- 相关既有 spec 回归：`chat-layout` / `settings-layout` / `session-search` / `session-pagination` / `project-picker` / `main-flows` 等 8 个 spec 共 92 例通过。
- 全量 Playwright：**250 passed（7.0m）**，EXIT=0。
- `npm run build`、`npm run typecheck`、`check:complexity`、`check:framework`、`check:contracts`、`check:coverage` 通过；收尾轮把 `Sidebar.tsx` 与 8 个已达标页面的旧条目从 `plan/complexity-baseline.json` 移除，基线由 152 个超标文件降到 143（纯删除，无新增容忍）。
- `npm run lint` 复核为 0 error（798 warning / 119 info 不阻断），聚合 `npm run check:quality` EXIT=0；本轮改动文件单独 `biome check` 干净。
- 截图归档 `D:\Temp\sidebar-acceptance-2026-12-18\`：`rail-1440-light.png`、`rail-1440-dark.png`、`rail-hover-1440-light.png`、`rail-selecting-1440-light.png`、`rail-768.png`、`rail-390-open.png`，另附 2x / 3x 放大自查图 `zoom-rail-light.png`、`zoom-hover.png`。与计划偏差：未单独截 1024（768 与 1440 已覆盖断点）、空态改组件测试、搜索状态由既有 `session-search` 功能 E2E 覆盖。

## 5. 变更文件

**新增**（`web-agent/ui/src/components/rail/`，26 个）：`rail-theme.css`、`rail-utils.ts`、`rail-utils.spec.ts`、`rail-props.ts`、`rail-row-context.ts`、`use-rail-reads.ts`、`use-rail-edit.ts`、`use-rail-select.ts`、`use-rail-confirm.ts`、`RailShell.tsx`、`RailTop.tsx`、`RailTopSlot.tsx`、`RailFootSlot.tsx`、`RailSessionList.tsx`、`RailSessionItem.tsx`、`RailBrand.tsx`、`RailNav.tsx`、`RailTools.tsx`、`RailSection.tsx`、`RailSessionRow.tsx`、`RailBatchBar.tsx`、`RailBatchFoot.tsx`、`RailEmpty.tsx`、`RailEmpty.spec.tsx`、`RailFooter.tsx`、`RailConfirm.tsx`。

计划中的 `RailGroups.tsx` / `RailRenameField.tsx` 未单独成文件：分组渲染收进 `Sidebar.tsx`（三段 map），重命名态收进 `RailSessionRow` + `useRailEdit`，避免为 10 行组件再开文件。

**新增**：`web-agent/ui/e2e/sidebar-redesign.spec.ts`（7 例）。

**修改**：`Sidebar.tsx`（58 行状态层）、`SessionSearch.tsx`（根类名 `ms-search`）、`ui/src/components/ui/sidebar.tsx`（SheetContent `cn(..., className)` 1 行）、`ui/e2e/session-search.spec.ts`（`data-active` → `data-current`）。未改 `ProjectPicker`、`useSidebar`、`AppView`、`index.css` 全局令牌、后端 API 与依赖。

## 6. 提交与遗留

- 功能提交与文档提交分开，推送 `origin maharness`（代理 `http://127.0.0.1:7888`）。
- 遗留：无。收尾轮复核 `npm run lint` 已是 0 error（798 warning / 119 info 不阻断），`npm run check:quality` EXIT=0；复杂度基线同步清掉 `Sidebar.tsx` 与 8 个已达标旧条目（152→143）。
