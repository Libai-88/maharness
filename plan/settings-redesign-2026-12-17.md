# 设置页「工作间」改造记录（2026-12-17）

> 方案来源：本轮会话计划第 12 节；用户确认“可以，按顺序开始执行”。范围：设置页外壳、分类索引与八个分类的视觉表面；不改后端 API / 协议、不新增依赖、不改复杂度基线。
> 状态：正式实现、单测、E2E、全量 E2E、质量门禁、多视口视觉验收与文档回填完成（2026-12-17）。

## 1. 为什么改

原版设置页是「左栏纯文字页签 + 右栏一列白卡」：八个分类视觉同构，长表单直接纵向堆叠，Provider 与上下文统计缺少可读的层次，技能系统还出现外层与内层重复标题。设置页需要的是**可逐项校准的配置目录**，而不是另一组通用卡片。

「工作间」把设置页组织成左侧编号配置索引 + 右侧当前分类校准单：沿用暖纸底、发丝边、白卡与苔绿/暖金语义色，不用紫色、印章或老旧图标。八个分类各自保留专属小概念（启用清单、线路卡、容量尺、接替链、人设签、规则稿纸、统一技能纸面、三段入口签），同时共享同一套间距、圆角、状态点与可访问契约。

## 2. 页面方案与落地细节

### 2.1 外壳、索引与宽度响应

- `SettingsView.tsx` 从 530 行缩为 106 行编排壳：只保留 `tab` 状态、`Tabs` 与 `TabsContent`，依次渲染 `SettingsNav`、通用页组合 `GeneralTab`、Provider / 上下文 / 备用线路 / 人设 / 规则 / 技能 / 高级。
- 新增 `components/settings/settings-types.ts` 与 `SettingsNav.tsx`：按「基础（01–04）/ 个性（05–07）/ 系统（08）」分组；序号放在 `aria-hidden` 的 span 中，`TabsTrigger` 可访问名仍是原分类名；窄屏变横向滚动索引条。另加 `@media (max-width: 1023px)` 规则：即使 JS 仍按桌面分栏，也把配置目录折到顶部，修复 768px 下侧栏 + 目录 + 内容三栏挤压。
- `settings-common.tsx` 新版 `SettingsHeading` 改为「编号 + 刻度线 + 工作间」眉题与标题/描述，支持 `index`，移除旧 `BrandStroke`。
- 新增 `settings/settings-theme.css`，所有规则限定在 `.settings-clear` / `.settings-*` 前缀内；统一卡片、输入框、Alert、Empty 的暖纸发丝边与苔绿/暖金语义。
- 实现：`SettingsView.tsx`、`settings-common.tsx`、`settings/{settings-types.ts,SettingsNav.tsx,GeneralTab.tsx,settings-theme.css}`。

### 2.2 01 通用：启用清单、能力状态条与外观色板

- `GettingStarted.tsx` 拆出 `settings/OnboardingSteps.tsx`（`StepRail` + 四个步骤体）：四步节点用细线串联，当前步苔绿、已完成打勾；保留 `data-testid="getting-started"`、步骤文案 `1 · 配置模型` 等、全部按钮名与检测逻辑。
- `DocumentSettings.tsx` 只保留状态逻辑，渲染 `settings/DocumentCapabilityCard.tsx`：四格能力状态条保留精确文本 `文档：...`、`图片 OCR：未配置`、`扫描 PDF：未配置`，OCR 折叠区为双列等宽输入面板，错误用 `role="alert"` 轻警示条显示并去掉裸露 `Error:` 前缀。
- `GeneralSection.tsx` 拆为 `ThemePreview` / `BrandPicker` / `AppearanceCard` / `DialogueCard`：外观与对话在 ≥1200px 并排；品牌 `ToggleGroup` 保持 radio 语义与 `素白 / 墨灰 / 苔绿` 名称，色点用 CSS `--swatch-a/--swatch-b` 与选中环；保留 `切换深色主题`、`自动滚动` 与 localStorage 行为。
- 实现：`GettingStarted.tsx`、`DocumentSettings.tsx`、`settings/{OnboardingSteps.tsx,DocumentCapabilityCard.tsx,GeneralSection.tsx}`。

### 2.3 02 模型与 Provider：线路卡与配置单

- `ProviderCard.tsx` 改为「线路卡」：左缘细状态条（`data-state="ready|off|error"` 对应苔绿/灰/红）；标题行保留名称、`密钥失效` Badge 与启用 Switch（可访问名不变）；baseUrl 等宽字截断；`ProviderBadges` 保留全部原徽标文案并集中为徽标行；`API Key / 模型 / 输入价格 / 输出价格` 改为 2×2「参数格」；底部操作收进工具栏，验证成功/延迟 chip 紧挨 `验证密钥`，编辑/删除靠右。
- `ProviderFormCard.tsx` 改为「配置单」：按 `01 身份与连接`、`02 模型与计费` 分段；保留所有 label、预设、模型搜索/拉取、保存/取消与并发版本字段；抽出 `ProviderFormCardProps` 接口避免主函数超 60 行。
- 实现：`providers/{ProviderCard.tsx,ProviderFormCard.tsx}`、`settings-theme.css` 的 `.provider-*` 与 `.settings-form-*` 规则。

### 2.4 03 上下文与 04 备用线路：容量尺、三层缓存架与接替链

- 新增 `settings/useContextSettings.ts` 抽取配置读取/轮询/保存逻辑；`ContextSection.tsx` 重写为 `NumberInput`、`CapacityStrip`、`CapacityCard`、`CacheRow`、`CacheMeter`、`L2TtlInput`、`CacheCard`。
- 容量尺三格展示真实 `maxTokens`（`60,000`）、`maxTurns`（`30`）与 `stats.overview.truncations`；输入框 label 仍严格保持 `context.maxTokens` / `agent.maxTurns`（兼容 `getByLabel(..., { exact: true })`），旁加 `tokens` / `轮` 单位。
- 三层缓存架 L1/L2/L3 显示真实命中率（`stats.cache.l1.rate` / `l2.rate`；L3 仅在 `realTokens + realMissTokens > 0` 时显示真实 `realRate`，否则 `命中率 —`，不虚构数据）；保留 L1 `可用/不可用`、L3 `自动`、L2 TTL 输入与 `cache.semanticAnswers 控制是否参与对话（默认关闭，本页不提供开关）` 原文案。
- `RoutingSection.tsx` 重写：`FallbackChain` 仅由真实 `selected + providers` 渲染 `主线路 → 备用 01 → …`，未启用显示虚线空位；`FallbackRow` 行带 `01/02` 顺序编号与已启用暖苔洗底，保留 `备用顺序 N`、`未启用备用` 与 Switch 可访问名（Provider 名称），抽出子组件保持函数 ≤60 行。
- 实现：`settings/{useContextSettings.ts,ContextSection.tsx,RoutingSection.tsx}`。

### 2.5 05 人设与提示词：人设签与编辑弹窗

- 去掉 `PersonaPanel` 内部重复 `h1`，由外层 `SettingsHeading` 统一标题；工具条显示真实计数 `共 N 条 · M 条启用`；抽出 `settings/PersonaCard.tsx` 保持既有复杂度基线只降不升。
- 人设卡改为「人设签」：等宽序号 + 启用状态点 + 名称/状态 + Switch，正文预览左侧一条细引线；保留 `启用/停用人设 ${name}`、`编辑`、`删除`、`还没有人设`。
- 编辑弹窗加宽到 `sm:max-w-2xl`，提示词文本域暖纸底、行高放宽，右下角显示真实 `content.length 字`；保留 `新建人设`、`保存（热生效）` 与必填校验。
- 实现：`PersonaPanel.tsx`、`settings/PersonaCard.tsx`。

### 2.6 06 用户规则：规则稿纸

- `RuleFileCard` 改为「规则稿纸 · R-01」：作用域 `项目 / 全局` 保持 radio 语义与名称，样式为双联签；规则文件选择与 `新建 .md` 保持原按钮名；正文文本域为暖纸底等宽字并带左侧装订线留白；页眉固定显示真实 `当前注入 ${promptChars} 字符`；底部 `保存规则` 主按钮与保存提示统一状态条。
- `RulePolicyCard` 沿用稿纸与签条风格（「策略稿纸 · P-01」、暖金顶边），统一卡片/表头/操作行样式，不改策略草稿与预览逻辑。
- 实现：`settings-rules/{RuleFileCard.tsx,RulePolicyCard.tsx}`。

### 2.7 07 技能系统与 08 高级：统一纸面、三段入口签

- `SkillsView` 只移除内层重复的 `技能系统` 标题与重复描述，保留 `已安装 N` Badge 与 `导入技能文件夹` 到 `settings-skills-toolbar`；不重写搜索、启停、卸载、详情 Sheet 等交互逻辑；样式在 `.settings-skills` 作用域内统一卡片、分组标题与空态。
- `AdvancedSection` 拆成三段，每段加等宽小节眉题：**运行与诊断**（Agent 模式卡 + AI 用户复盘保持原功能，只加 `settings-card` 类与内部栅格样式）、**扩展入口**（`插件管理` / `运行记录` / `缓存与成本` + 插件页面改为两列入口签，小图标方块 + 名称 + 说明，说明用 `aria-hidden` 使按钮可访问名保持精确原名）、**审计、存储与权限**（四个 `打开` 按钮保留 `aria-label="打开${label}"`，路径用等宽小标签）。
- `WorkspacePermissions` 与 `SettingsSecuritySection` 只做标题眉题、状态点与警示边轻改，保留 `任务插件开发`、`开发者权限`、`网络工具` 等所有开关名称、确认弹窗与接口调用。
- 实现：`SkillsView.tsx`、`settings/AdvancedSection.tsx`、`ExperienceSettings.tsx`、`WorkspacePermissions.tsx`、`SettingsSecuritySection.tsx`。

## 3. 实测中发现的问题与修正

1. **768px 双栏挤压**：在 768 视口 JS 判为桌面分栏，应用侧栏 + 配置目录 + 内容三栏挤到约 170px，四步启用清单文字竖排。新增 `@media (max-width: 1023px)`：`.settings-clear` 改纵向，`.settings-nav` 折为顶部横向滚动索引；768 截图恢复为完整单列内容。
2. **深色主题 axe 对比度**：切换主题后立刻跑 axe 命中按钮 `transition` 中间帧（前景/背景同时过渡导致瞬时对比度 3.62）。E2E 等待按钮背景色稳定为深色主色后再 axe；深色下八个分类 axe 全部通过。
3. **高级入口签 label-in-name**：按钮用 `aria-label` 只写名称、内部又包含描述文字，axe 报 `label-content-name-mismatch`。将说明文字设为 `aria-hidden` 并移除 `aria-label`，可访问名精确为 `插件管理` / `运行记录` / `缓存与成本`，同时既有 `exact: true` 查询保持通过。
4. **复杂度门禁**：`ProviderFormCard` 与 `RoutingSection` 主函数曾达 65 行（新文件阈值 60），分别抽出 props interface + `FallbackRow` / `FallbackChain` 节点对象后通过；`PersonaPanel` 抽 `PersonaCard` 使基线指标只降不升，未改 `plan/complexity-baseline.json`。
5. **技能页重复标题**：`SettingsSkillsSection` 与 `SkillsView` 各有 `技能系统` h1；移除 `SkillsView` 内部 header 与 `descriptionFor` 后 h1 唯一，导入按钮保留。
6. **规则稿纸装订线对齐**：正文 textarea 增加左内边距 50px（移动端 46px），文字从暖金装订线右侧起排。
7. **E2E 构建产物**：Playwright webServer 运行 `npm start` 读取 `web-agent/ui/dist`；每次改样式后先 `npm run build` 再跑 E2E，避免旧包误判。
8. **全量 E2E 的 genui 标题定位竞态**：全量首跑 196/197，唯一失败为既有 `genui-replay.spec.ts:196` 在流式过程中 `getByText('review.md', { exact: true })` 同时命中过程摘要里的工具描述与视图卡标题（strict mode violation）；单独复跑 4/4 通过，确认是时序竞态而非设置页回归。将该断言限定到视图卡 `[data-slot="card-title"]`（仅测试定位收紧，无产品逻辑改动）。
9. **全量 E2E 的目录快捷键竞态**：全量二跑 196/197，唯一失败为既有 `session-outline.spec.ts:26`：点击目录项 u-2 后立刻按 `Alt+↓`，`outlineActiveId` 仍依赖 IntersectionObserver 异步回调，快捷键从旧选中态起算导致跳到 u-1 而非 u-3。修复为 `ChatView.jumpFromOutline` 同步 `setOutlineActiveId(anchorId)`（1 行，同时修正真实交互中快速连按的跳转偏差）；定向 `session-outline` + `genui-replay` 7 passed（18.1s），全量复跑全绿。

## 4. 自动化与视觉验收

- UI 类型检查与构建：`npm run typecheck`、`npm run build` 通过。
- UI 单测：全量 **24 files / 104 tests passed**。
- 定向 E2E：`settings-layout.spec.ts` 31 例 + 新增 `settings-redesign.spec.ts` 8 例 = **39 passed（1.4m）**。新 spec 覆盖：1440 浅/深色主题切换与八分类 axe、通用启用清单与色点、Provider 线路卡/参数格/编辑与新增配置单、上下文容量尺与三层缓存真实数值、备用链顺序与 PATCH 持久化、人设计数/弹窗字数、规则稿纸标签与字符数、技能单一标题、高级三段入口签与插件/网络权限开关、768/390 各分类 axe + 无横向溢出 + 截图。
- 竞态修复定向验证：`session-outline.spec.ts` 3 例 + `genui-replay.spec.ts` 4 例 = **7 passed（18.1s）**。
- 全量 Playwright E2E：**197 passed（4.7m）**，日志见 `D:\Temp\settings-acceptance-2026-12-17\e2e-full.log`。
- 完整质量门禁：`npm run check:quality` **EXIT=0**（lint / typecheck / boundaries / complexity / framework / contracts / coverage 全部通过），日志见 `D:\Temp\settings-acceptance-2026-12-17\check-quality.log`。
- 多视口视觉验收截图（保存在 `D:\Temp\settings-acceptance-2026-12-17\`）：
  - `settings-1440-light.png`、`settings-1440-dark.png`：工作间 1440 浅色/深色；
  - `settings-768.png`、`settings-390.png`：768 折顶索引与 390 移动横向索引；
  - `settings-{providers,context,routing,personas,rules,skills,advanced}-1440.png`：其余七个分类 1440 浅色；
  - `provider-form-1440.png`：Provider 编辑配置单。
  - 截图来自 E2E mock 夹具，不是真实运行数据。

## 5. 变更文件

- 新增：`web-agent/ui/src/components/settings/{settings-types.ts,SettingsNav.tsx,GeneralTab.tsx,GeneralSection.tsx,ContextSection.tsx,RoutingSection.tsx,useContextSettings.ts,AdvancedSection.tsx,OnboardingSteps.tsx,DocumentCapabilityCard.tsx,PersonaCard.tsx,settings-theme.css}`
- 修改：`web-agent/ui/src/components/{SettingsView.tsx,settings-common.tsx,GettingStarted.tsx,DocumentSettings.tsx,SettingsProviders.tsx,SettingsRulesSection.tsx,SettingsSkillsSection.tsx,SkillsView.tsx,PersonaPanel.tsx,ExperienceSettings.tsx,WorkspacePermissions.tsx,SettingsSecuritySection.tsx}`、`providers/{ProviderCard.tsx,ProviderFormCard.tsx}`、`settings-rules/{RuleFileCard.tsx,RulePolicyCard.tsx}`；`ChatView.tsx`（1 行：目录跳转同步写入选中 anchor）
- E2E：`web-agent/ui/e2e/settings-redesign.spec.ts`（新增）；`web-agent/ui/e2e/genui-replay.spec.ts`（1 行标题断言定位收紧）
- 文档：本文件、`HANDOFF.md`、本轮会话计划第 12.6 节

## 6. 全量 E2E、提交与遗留

- 功能实现与全量回归已完成：设置页定向 39 passed；竞态修复定向 7 passed；全量 E2E **197 passed（4.7m）**；`check:quality` EXIT=0。
- 功能提交与文档提交见本轮 Git 记录，推送 `origin maharness`。
- 遗留：无阻塞项。后续继续「一页一策」时沿用本次原则：保留既有功能与可访问名契约，优先通过局部 CSS / 小组件实现，不扩大页面组件复杂度；所有可见统计数字必须来自已有 props / stats / API。