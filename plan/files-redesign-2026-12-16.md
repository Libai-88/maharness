# 文件页「资料阅览台」改造记录（2026-12-16）

> 方案来源：本轮会话计划第 10 节（主导航「文件」页，`view=files`）。
> 本轮范围：`web-agent/ui/src/components/FilesView.tsx` 及其拆分组件、纯函数与测试；不改后端 API/协议、不新增依赖、不调整复杂度基线。
> 状态：页面实现、单测、E2E 回归、质量门禁、多视口视觉验收与文档回填完成。

## 1. 为什么改

旧文件页是通用的“左栏列表 + 右栏大白框”：空白态是巨大圆角框里放通用 `Empty` 图标；标准权限下 `FrameworkChangesPanel` 返回 `null` 仍在顶部留一条空带；打开文件后工具按钮平铺、正文是冷灰代码框、脚注信息很弱；390 移动端工具栏把文件名压成竖排单字；`useIsMobile` 只看视口，带主侧栏的 768/1024 视口会被双栏挤压；Git 页签像裸表单，搜索缺结果计数、高亮与清空入口，文件树缺层级、大小与子项计数。

这次把文件页改成一间安静的暖纸档案阅览室：**左侧 272px「目录抽屉」找资料，右侧「阅览台」铺一张稿纸读与改，抽屉页签底部夹一张「版本便签」管 Git**。整页沿用暖纸底与克制冷暖语义色，不使用紫色、印章或老旧图标。

## 2. 页面方案与落地细节

### 2.1 骨架与内容宽度响应

- 去掉顶部无意义空带：`FrameworkChangesPanel` 收进目录抽屉底部工具行，容器 `empty:hidden`，仅开发者权限时出现并保留「框架修改」入口与现有 Sheet/采纳流程；标准权限不占高度。
- `FilesView.tsx` 667 → 342 行，只保留工作区/树/搜索/预览/草稿/保存/离开保护/全屏与布局接线，并用请求序号守卫异步竞态。
- 新增 `hooks/use-element-width.ts` 的 `useElementWidth`（`ResizeObserver` + 初始 `window.innerWidth`）。FilesView 根节点宽度 `< 900px` 进入紧凑单栏：目录收进 Sheet，阅览台占满；`≥ 900px` 固定 272px 抽屉 + 阅览台双栏。全屏时强制非紧凑。
- 实现：`FilesView.tsx`、`hooks/use-element-width.ts`、`components/files/FileViewer.tsx`。

### 2.2 目录抽屉：卷宗工作区、搜索与文件树

- **卷宗区**：眉题「当前工作区」；`FilesWorkspaceMenu` 改为暖纸卡片按钮（图标方块＋名称＋chevrons），保留 `aria-label="切换工作区，${currentLabel}"` 与 Popover/Command/新增/浏览文件夹逻辑；下方等宽小字显示完整路径，右侧显示真实根条目计数 `N 项`（加载后显示）。
- **页签**：`文件` / `Git` 为下划线页签，保留 `TabsTrigger` 名称与图标。
- **搜索**：保留 `aria-label="搜索文件"`、`placeholder="搜索文件名…"`、`刷新文件树`；空值显示 `/` 键帽提示，有值显示 `清空搜索` 按钮；抽屉内按 `/` 聚焦搜索框（跳过 input/textarea/contenteditable 与已打开的 dialog/alertdialog）。结果头显示 `找到 N 个文件`，文件名按 `splitMatch` 命中子串暖金高亮，第二行显示目录路径，右侧显示真实大小；加载时显示骨架；无结果显示 `无匹配文件 / 换个关键词试试`。
- **文件树**：展示层排序（目录在前、文件在后，同级自然排序）；文件夹用 `FolderOpen/Folder` + 旋转 chevron，子项加载后显示 `N` 计数，加载中显示细条骨架，保留「空目录」；文件按扩展名给 Lucide 线性图标，右侧 `aria-hidden` 的大小文本；嵌套层用 1px 导引线，选中行暖纸洗底 + 左侧墨金短条；保留 `title`、`aria-pressed`、按钮语义与文件按钮纯文件名可访问名（`README.md` exact 可用）。
- 实现：`components/files/FilesDrawer.tsx`、`FileTree.tsx`、`FileGlyph.tsx`、`FilesWorkspaceMenu.tsx`、`files-view.ts::sortTreeEntries/formatFileSize/splitMatch/pathSegments`。

### 2.3 Git「版本便签」

- 顶部：分支图标 + 等宽分支名、`↑ N`、`N 项改动`，保留 `刷新 Git 状态` 图标按钮；非 Git 仓库保留「非 Git 仓库」。
- 干净态为紧凑卡片：细圆环 check + 「工作区干净」+「没有待提交的改动」。
- 改动行：状态 chip（`M/A/D/?` 等映射为人话，颜色克制：修改暖金、新增/未跟踪墨绿、删除危险色）+ 路径，点击仍调用 `onOpen(path)`；`title` 为 `${label} · ${path}`，chip `aria-hidden` 另带 `sr-only` 状态文字，保证读屏可读。
- 提交区为「版本便签」卡片：保留 `<FieldLabel htmlFor="commit-message">提交信息</FieldLabel>`、输入框、`Enter 提交全部变更（git add -A）` 提示、`推送`（带 ahead）与 `提交`；保留 busy/disabled、错误 Alert 与 `gitApi` 调用（push 仍带 `{confirm:true}`）。
- 实现：`components/files/GitLedger.tsx`、`files-view.ts::gitChangeLabel/gitChangeTone`。

### 2.4 阅览台：文件签、工具托盘与折角稿纸空态

- **未打开文件**：桌面显示极轻的「阅览台 / 从目录抽屉选择一份资料」，紧凑模式左侧固定 `打开文件目录` 按钮；空态居中一张 CSS 折角稿纸，保留「选择文件查看内容」与桌面/移动端说明，三枚说明 chip：`文本可编辑`、`Office / PDF 内容预览`、`可带入对话`。
- **文件签**：文件类型图标方块 + 文件名（15px 半粗、截断、`title`）+ 类型 chip；第二行是暖灰面包屑路径（根级显示 `工作区 › 文件名`）。
- **工具托盘**：图标收进软分组：`在资源管理器中打开`、`全屏`/`退出全屏`、`复制文件路径`、桌面 `关闭文件`。文字按钮保持精确可访问名：阅读态 `用此文件提问`（暖色描边）+ `编辑`（墨色主按钮）；编辑态 `保存`（`saving || !dirty` 禁用，busy 文案 `保存中…`）+ `取消`。
- **紧凑工具栏两行**：第一行 `打开文件目录` + 文件签 + `关闭文件`；第二行 IconCluster + 主操作，横向可滚动；390 实测文件名不再竖排、无横向溢出。
- **小交互**：复制路径写剪贴板并 toast「已复制文件路径」；`在资源管理器中打开` 调 `fileApi.open`；全屏 `Dialog` 复用同一套文件签 + 稿纸 + 脚注，保留 `全屏`/`退出全屏`。
- 实现：`components/files/FileToolbar.tsx`、`FileEmpty.tsx`、`FileViewer.tsx`。

### 2.5 稿纸阅读、校样编辑、阅览脚注与未保存保护

- **阅读态**：`FilePaper` 暖纸卡片包住 `CodeBlock`，页眉左侧 `MD · 15 行`，右侧保留复制按钮；保留原文/源码阅读语义，不新增 Markdown 渲染依赖。
- **编辑态**：暖纸校样页内是等宽 `Textarea`，保留 `aria-label={`编辑 ${preview.path}`}`、`spellCheck={false}`、`Ctrl/⌘+S` 保存；标题旁显示 `编辑中` 与状态，底部显示未保存提示。
- **阅览脚注**：非资料文件显示类型 chip + 父目录（根级 `工作区根目录`），右侧 dirty 时 `未保存`、编辑态 `Ctrl/⌘+S 保存`、`N 行 · N 字`、`UTF-8`；资料文件显示 `文件版本已记录`。
- **未保存离开保护**：`dirty = editing && preview !== null && draft !== preview.text`；关闭文件、切换文件或切换工作区前若 dirty，弹出 AlertDialog `放弃未保存的修改？`（`继续编辑` / `放弃修改`）；确认离开后执行待定动作；未改动不打扰，保存/取消编辑不触发。
- 实现：`components/files/FilePaper.tsx`、`FileFooter.tsx`、`FilesView.tsx`、`files-view.ts::fileStats/fileTypeLabel/fileKind`。

### 2.6 资料预览嵌入模式

- `MaterialViewer` 增加可选 `embedded?: boolean`（默认 `false`）：默认模式（聊天/产物预览）行为、文案、`data-testid="material-viewer"` 全部不变；嵌入模式隐藏与父级重复的 badge/路径行，仅保留右对齐的 `下载文件` 与 `用此文件提问 / 引用选中文字`，并对小节/段落块、页码标签与警告做暖纸轻换肤。
- 抽出 `useMaterialPreview/MaterialActions/MaterialBlockView/MaterialWarnings`，既有 `file-workbench.spec.ts` 20 例通过。
- 实现：`components/MaterialViewer.tsx`、`components/FilesView.tsx`。

### 2.7 纯函数与组件拆分

- `ui/src/files-view.ts`（11 个导出）：`TreeEntry` 接口 + `fileKind/fileTypeLabel/formatFileSize/fileStats/pathSegments/splitMatch/sortTreeEntries/gitChangeLabel/gitChangeTone/isMaterialPath`。
- `ui/src/components/files/`：`FileGlyph`、`FileEmpty`、`FileTree`、`GitLedger`、`FilesDrawer`、`FileToolbar`、`FilePaper`、`FileFooter`、`FileViewer`。
- 未改后端 API/协议，未新增依赖，未改 `plan/complexity-baseline.json`。

## 3. 实测中发现的问题与修正

1. **拆分后复杂度门禁超标**：新增的 `FileToolbar`、`FilePaper`、`FilesDrawer`、`FileViewer` 等先后触达复杂度上限，先后拆出 `FileToolbar.IconCluster`、`FilePaper`、`FilesDrawer.SearchBar/FileListArea` 等子函数/子组件后 `node scripts/check-complexity.mjs --report` 通过；未改基线。当前门禁提示 `MaterialViewer.tsx 已达标，可从基线移除`，按约束未修改基线并留待后续统一瘦身。
2. **文件按钮可访问名被元信息污染**：文件大小、文件夹子项计数会让按钮可访问名变成 `README.md 4.1 KB` 之类，导致既有 `getByRole('button', { name: 'README.md', exact: true })` 失败；元信息统一加 `aria-hidden="true"`，文件夹按钮只保留名称，由 `Collapsible` 负责展开/加载。
3. **新增 E2E 首跑两处失败**：
   - `getByLabel('添加工作区')` 同时匹配输入框与禁用按钮（strict mode violation），改为 `getByRole('textbox', { name: '添加工作区' })`。
   - 768px 抽屉 Sheet 打开时对整页跑 axe，遮罩后的背景元素被报颜色对比度问题（Radix modal 遮罩叠色所致）；改为抽屉打开时对 `[role="dialog"]` 跑 axe，关闭后再对整页跑 axe，二者均通过。全量首跑时该用例在 Sheet 200ms 进场过渡尚未结束时扫描抽屉（抽样了自身低对比小字），增加 300ms 过渡等待后 `--repeat-each=2` 连跑 8 例通过，并再次全量复跑确认（见第 4、6 节）。
4. **Biome 两个 error**：
   - `<kbd aria-hidden="true">` 被 `lint/a11y/noAriaHiddenOnFocusable` 报错，移除 `aria-hidden`（`/` 快捷键提示读屏可读且合理）。
   - Git 状态 chip 的 `<span aria-label>` 被 `lint/a11y/useAriaPropsSupportedByRole` 报错，改为 chip `aria-hidden="true"` + 旁边 `<span className="sr-only">{label}</span>`，保留可读状态且不破坏行布局。
5. **复用的既有契约**：`settings-layout.spec.ts`「文件预览、编辑和全屏保存保持同一内容」通过；`file-workbench.spec.ts` 20 例通过，`MaterialViewer` 默认模式未回归。

## 4. 自动化与视觉验收

- UI 类型检查与构建：`npm run typecheck`、`npm run build` 通过。
- UI 单测：新增 `ui/src/tests/files-view.spec.ts` 8 例（文件类型/标签/大小/统计/路径分段、搜索匹配拆分、树排序、Git 状态文案与色调、资料判定）；全量 **23 files / 101 tests passed**。
- 新增 E2E `ui/e2e/files-view.spec.ts` 4 例通过：
  1. 目录抽屉搜索、`/` 聚焦、清空、目录展开、稿纸预览编辑、复制路径、打开位置、全屏、未保存离开保护、`Ctrl+S` 保存、资料嵌入预览；
  2. Git 状态与改动列表、提交与推送 `{confirm:true}`、工作区菜单；
  3. 目录加载骨架、读取失败后刷新恢复；
  4. 1440 明暗、1024 紧凑、768 Sheet、390 移动端响应式 + axe + 无横向溢出 + 四档截图。
- 全量 Playwright E2E：首跑 **187 passed / 1 failed**（唯一失败为本轮新增 `files-view.spec.ts` 响应式用例：Sheet 进场过渡未结束时跑 axe，已加 300ms 过渡等待并 `--repeat-each=2` 连跑 8 例通过）；全量复跑 **188 passed（4.8m）**，日志 `C:\Users\Libai\AppData\Local\Temp\files-full-e2e-rerun.log`。
- 完整质量门禁：`npm run check:quality` **EXIT=0**（lint / typecheck / boundaries / complexity / framework / contracts / coverage 全部通过）。
- 多视口视觉验收截图（保存在 `D:\Temp\files-acceptance-2026-12-16\`）：
  - `files-empty-1440.png`：折角稿纸空态、卷宗工作区卡、抽屉与阅览台分栏；
  - `files-1440-light.png`、`files-1440-dark.png`：文件签、工具托盘、暖纸稿纸、目录导引线/计数/大小与底部阅览脚注；
  - `files-1024-compact.png`：带主侧栏时按内容宽度切换紧凑单栏，工具栏两行；
  - `files-768-drawer.png`：768 Sheet 目录抽屉；
  - `files-390.png`：390 移动端文件名单行显示、工具栏两行、无竖排挤压与横向溢出。
  - 截图来自 E2E mock 夹具，不是真实模型运行记录。

## 5. 变更文件

- 纯函数与单测：`web-agent/ui/src/files-view.ts`、`web-agent/ui/src/tests/files-view.spec.ts`
- hook：`web-agent/ui/src/hooks/use-element-width.ts`
- 文件页组件：`web-agent/ui/src/components/files/{FileGlyph,FileEmpty,FileTree,GitLedger,FilesDrawer,FileToolbar,FilePaper,FileFooter,FileViewer}.tsx`
- 页面：`web-agent/ui/src/components/FilesView.tsx`
- 轻改：`web-agent/ui/src/components/MaterialViewer.tsx`、`web-agent/ui/src/components/FilesWorkspaceMenu.tsx`
- E2E：新增 `web-agent/ui/e2e/files-view.spec.ts`
- 文档：本文件、`HANDOFF.md`

## 6. 全量 E2E 复跑、提交与遗留

- 全量 E2E 复跑记录：首跑 **187 passed / 1 failed**（唯一失败为本轮 `files-view.spec.ts` 响应式用例的 Sheet 进场过渡时序，已修复并单独连跑 8 例通过）；全量复跑 **188 passed（4.8m）**。
- 功能提交与文档提交见本轮 Git 记录。
- 遗留：无阻塞项。按“每页有个性”继续下一页面时，仍沿用暖纸阅读气质、克制冷暖语义色、无紫色/印章/老旧图标、按内容宽度响应、不伪造数据，并保留既有 E2E 文案与可访问名契约。