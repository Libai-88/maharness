# 办公与学习工作台

maharness 是面向日常办公与学习的 AI 工作台，能直接处理文件、资料和轻量自动化任务，并通过插件持续扩展。底层采用 AI 原生 Agent 操作系统架构：内核管理执行、资源、权限、状态和扩展契约，文件格式与学术方法由插件和按需读取的技能提供。

## 日常使用

1. 在聊天输入区添加或拖入文件，也可选择当前工作区中的文件。
2. 输入自然语言要求，例如“解释这份资料并标注来源”或“把第二段的截止日期改为下周五，另存文档”。空会话中的示例可编辑后发送。
3. 检查任务过程、来源链接和结果文件。PDF 可跳转原页；Office 文件提供内容预览。
4. 从结果卡片预览、下载文件，或将文件作为下一项任务的输入。

默认使用当前工作区。上传副本位于 `imports/<materialId>/`，文档工具生成的文件位于 `outputs/<runId>/`。同名文件使用独立路径，不覆盖原件。轻量自动化沿用现有文件与命令工具、审批和取消机制。

主导航提供会话、文件、工作台、AI 社会和自动化，设置固定在底部。工作台聚合今日与逾期事项、待确认自动化、最近运行、产物、项目、笔记和继续处理入口；自动化页展示自然语言任务、简单触发器、下次运行、上次结果、审批状态与执行历史。

AI 社会独立页面（`view=society`）展示执行中、等待处理、已交付和异常任务。详情可查看实际角色、分支、工具操作、产物、缺项与恢复状态，并提供补充要求、停止、恢复、审批和原工作单返工。对话负责下达任务、指定角色与纠偏；普通任务交付后可直接查看和下载，明确要求的验收仍然保留。制度、负载、费用与历史社会调度按需展开。日程与待办可直接编辑，交给 Agent 执行的事项关联统一 Run。

## AI 用户复盘

运行诊断和工作台提供“AI 使用复盘”。选择一条至十条同一原始模型的已结束运行后，先查看证据路径、Token 上限和预计费用，再由该模型在新上下文中读取精简事实与按需证据。复盘结果分别展示“实际发生”“AI 用户复盘”和“人工校准”，并把原始评分与人工追加意见分开保存。设置的高级页展示固定 Rubric、三类 Token 上限、最近复盘和费用，并提供进入运行复盘的入口。

快速路径用于结果清楚的普通任务，聚焦路径用于失败、循环、事实冲突或证据不足的运行。无有效证据的评价不进入报告；虚假成功、未知或未授权副作用以及 P0/P1 事实不会被好评抵消。复盘建议只有经人类加入问题池后才会进入分诊、复现、修复和验证流程。关闭问题需要已通过的回归结果，或由人类在 `statusNote` 中记录明确例外。

## AI 劳动组织

每个任务自动形成工作契约和工作回执。普通任务由单个角色完成；只有任务包含 2 至 5 个独立、互不重叠且验收明确的分支，并通过权限与依赖检查时，模型才能组织团队。预算可省略，显式预算和部署限制继续生效，价格未知不阻止执行。团队角色通过契约交接产物与证据，任务结束后角色和组织关系仍可跨项目使用。客观履历来自已交付契约，少于 3 个终态样本时只作为弱提示。

在 AI 社会的次级观察信息中打开项目组织详情。界面展示成员、职责、契约、依赖、预算、负载、证据、异常、最近交接和费用；可暂停、恢复、改派、解散团队，确认临时角色进入持久池，处理异常并采纳制度提案。工作回执默认先展示结果、费用、来源和未完成项，专家可按需展开完整责任链。相同证据引用和工具 L2 缓存减少重复读取；Provider 没有返回可验证 usage 时，缓存命中与节省保持“未知”。

父任务配置硬预算时，使用达到 80% 后不再启动新分支，达到 100% 后停止新模型调用。连续失败或无收益时，未开始分支回退单角色，已完成产物与事实保留。角色调度受能力、记忆、工具、协作、履历和负载共同影响；审批等待保持休眠，连续两次失败进入短期退避。AI 福祉只表示并发负载、上下文压力、审批等待、失败、返工和恢复条件。组织能力、社会制度、接口和治理边界见 [AI 社会运行层](AI-SOCIETY.md) 与 [AI 劳动组织](AI-ORGANIZATION.md)。

## 文件能力

| 格式 | 读取与预览 | 交付与修改 |
| --- | --- | --- |
| PDF | 本地 PDF.js 原页、分页正文、检测到的表格和页来源 | 摘要、问答、提取，结果可创建为 Markdown、DOCX、XLSX |
| DOCX | 标题、普通段落、列表文字和表格 | 创建常规文档；按内容块修改普通段落或表格中的单段文字，另存 DOCX |
| XLSX | 工作表、非空单元格、公式和缓存值 | 创建表格；修改现有普通数值、文本、布尔和日期单元格，另存 XLSX |
| CSV | 引号、逗号、换行单元格和行预览 | 创建、整理及按行列修改，另存 CSV |
| PPTX | 幻灯片顺序、文本、表格、包内 PNG/JPEG 图片 | 创建基础汇报；修改普通单段文本框或表格文字，另存 PPTX |
| Markdown / TXT / JSON / BibTeX | 文本内容预览 | Markdown 生成；其他文本沿用工作区文件工具 |

单文件上限为 20 MB，单项任务最多附加 10 个文件。Office 预览为内容预览，不提供推测的 Word 页码或原版式还原。表格和正文预览有范围与长度限制，长资料按块继续读取。

定点修改需要来源 SHA-256 版本、目标定位和预期原文或原值。版本变化会拒绝整批修改。DOCX 读取结果中的 `editBlockReason` 标出不可编辑块；同批只应用通过校验的修改，`changes` 列出实改前后文本，`skipped` 列出未改项及原因。至少应用一项才返回另存件路径，原件保持不变。

域、修订、内容控件、链接和其他复杂 Word 结构不做定点修改；无法确定格式归属的跨样式修改也会跳过。合并单元格、富文本及公式单元格不在电子表格定点修改范围内。日期新值使用 `YYYY-MM-DD` 或 UTC ISO 时间，保留原有单元格格式。

XLSX 不提供公式计算引擎；公式显示已有缓存值，修改后标记需要重算。DOC、XLS、PPT、加密包、宏和数字签名文件不支持编辑。PDF 不支持页面编辑。

## 论文与学习资料

四个轻量技能按任务读取：`paper-reading`、`paper-comparison`、`paper-discovery`、`reference-checking`。普通阅读和对比直接执行；系统综述、正式评审和完整研究流程使用现有 ARS 技能包。

公开文献发现使用 Crossref 题录检索及现有联网搜索。DOI 核验使用 DOI 内容协商，逐字段展示标题、作者顺序、年份、期刊与 DOI 的差异。结果包含来源、检索时间和核验状态，并可导出 BibTeX。多候选需要选择，无法取得题录表示未核验；题录匹配不等于论文结论已核验。只有摘要时，判断限于摘要。检索不保证付费全文或全部数据库覆盖，本地阅读不依赖联网成功。

## OCR（内置 RapidOCR 优先，兼容外部命令）

设置中的“文件与资料处理”显示文件、联网和 OCR 状态，并提供内置中文 OCR 模型管理卡片。

- **内置 RapidOCR 模型（默认推荐）**：模型未安装时不会自动下载。点击“一键下载内置模型（约 16 MB）”后，后端仅从 RapidAI 官方 ModelScope 仓库下载 PP-OCRv4 det/cls/rec 模型与 `ppocr_keys_v1.txt` 字典，逐文件做固定 SHA-256 校验后原子落盘；也可填写本地模型目录路径离线导入，哈希不符的文件会被拒绝且不残留 `.part` 半截文件。
- 模型保存在本机数据盘（默认 `<数据目录>/ocr-models`，可用 `document.ocr.modelDir` 指定到 D 盘等目录），不占用 C 盘系统临时目录持久存储。推理放在按需懒启动的 fork 子进程中执行（未使用时 0 进程、0 CPU、0 常驻内存；`onnxruntime-node` 只在子进程内 `require`），模型会话跨任务复用、串行队列；空闲保留时长可配（`document.ocr.idleMs`：0 用完即停 / 30s / 默认 120s / 300s，0–600000ms），停用插件（`onUnload`）、切为外部引擎、点“立即释放内存”或卸载模型时立即整进程回收；崩溃或超时后下次调用自动重建。ONNX 单算子线程数限制为 2，给桌面和其他应用留足 CPU 余量。
- **运行时状态与启停控制**：设置卡片直接展示子进程状态（未运行 / 空闲常驻 / 识别中）、最近一次任务回包捎带的真实 RSS 内存（MB）、空闲自动释放倒计时与 PID；读取状态为纯内存 O(1) 快照（不拉起 `tasklist` 等外部命令）。提供“立即释放内存”按钮、引擎模式下拉（`auto`/`builtin`/`external`，选 `external` 后端立即释放内置子进程，下次识别即生效，无需重载插件）、“卸载模型”两步确认按钮（先停子进程释放 Windows 文件句柄，仅删除 4 个官方模型/字典文件，保留目录内其它用户文件，不删目录本身）。前端仅在子进程存活且页面可见时以 5 秒间隔低频刷新快照；子进程停止时零后台轮询、零定时器。
- 安装模型后，`ocr_image` 与 `ocr_pdf`（`ocr_pdf` 直接通过 PDF 渲染生成页面图像，无需外部 `pdfCommand`）开箱可用，返回 `engine: 'builtin-rapidocr'` 与带四点框坐标的行级 `lines`。配置 `document.ocr.engine` 为 `builtin` 强制内置、`external` 强制外部、`auto`（默认）优先内置。
- **外部命令（完整保留）**：图片命令将文本写到标准输出，参数不经过 shell 解释，`{file}` 替换为图片路径；扫描 PDF 外部流水线另需 `pdfCommand`（`{input}` 为 PDF 路径，`{outDir}` 为临时图片目录）。参数填写为 JSON 字符串数组。未安装内置模型且未配外部命令时返回明确“OCR 未配置”错误。
- DOCX 阅读器支持“原版式预览”（`docx-preview` 懒加载渲染，HTML 经 DOMPurify 清洗、剥离外部资源与脚本，放进无 `allow-scripts` 权限的 sandbox iframe 并注入严格 CSP）与“结构化分块”切换。PDF 阅读器支持 PDF 页面工具箱（合并/重排/旋转/删除/提取/英文水印/页码，另存新材料副本，不覆盖原件）。

## 文件与插件契约

## 文件与插件契约

`MaterialRef` 为 `{ id, version }`。服务端登记文件的工作区、租户、相对路径、名称、格式、大小和 SHA-256。客户端引用不能指定任意读取路径；解析时重新校验工作区边界、保护路径、大小和实际内容版本。

Run 创建参数可附加 `materials`。引用参与幂等指纹，保存到任务记录和检查点；恢复前重新验证。历史任务不传该字段时行为不变。数据库 schema 16 保留文件登记、事项、插件、审批、自动化、Run 来源与 AI 复盘，并包含工作单、角色、团队周期、分工契约、账本、回执、异常、制度提案、社会任务、机构调度、角色生命史、交流关系、制度/角色/评价标准版本审计、不可变社会生命周期审计与迁移审计；schema 10 到 16 使用已有备份与不可变迁移机制。

| 接口 | 行为 |
| --- | --- |
| `POST /api/materials/import?name=文件名` | `application/octet-stream` 二进制上传 |
| `POST /api/materials/register` | `{ path }` 登记工作区文件 |
| `POST /api/materials/artifact` | `{ runId, artifactId }` 登记本任务的文件产物 |
| `GET /api/materials/:id` | 读取当前工作区的登记信息 |
| `GET /api/materials/:id/preview?version=...&offset=0&limit=60&block=...` | 读取分页内容或聚焦来源块 |
| `GET /api/materials/:id/content?version=...` | 受控下载指定版本 |
| `GET /api/materials/capabilities` | 文件、联网、OCR 状态（含 `ocr.runtime` 子进程 O(1) 运行时内存快照）和大小限制 |
| `PUT /api/document/ocr` | 管理员更新 OCR 配置：支持部分更新 `{ engine }` 或 `{ idleMs }`（保留已有命令/modelDir），或完整外部命令四字段；切到 `external` 立即释放内置子进程 |
| `POST /api/document/ocr/models/install` | 下载或从本地 `sourceDir` 导入内置 RapidOCR 模型（SHA-256 校验） |
| `POST /api/document/ocr/process/stop` | 立即停止内置 OCR 子进程并返回最新运行时快照（幂等） |
| `POST /api/document/ocr/models/uninstall` | 先停止子进程再仅卸载 4 个官方 OCR 模型/字典文件（保留目录内其它文件） |
| `POST /api/materials/:id/pdf-pages` | 执行 PDF 页面合并/重排/旋转/删除/提取/水印/页码并另存新材料副本 |
| `POST /api/materials/:id/xlsx-recalc` | 重算 XLSX 公式缓存值并另存新材料副本，返回完整重算报告 |

预览与 Agent 工具共用 `service:document`，由 `document` 插件注册。`read_document_content` 返回版本、来源锚点、范围和限制；`create_document` 接收结构化内容；`patch_document` 接收版本、定位、预期原文和新内容，返回另存文件与实际修改摘要。`read_document`、`ocr_image` 和 `ocr_pdf` 保留兼容调用。

XLSX 公式重算：工具 `recalc_xlsx` 或 `POST /api/materials/:id/xlsx-recalc`（阅读器对 `.xlsx` 展示“重算公式（另存副本）”按钮）基于 `fast-formula-parser`（MIT）在 worker 线程中计算并写回 OOXML `<v>` 缓存，不修改原 `<f>` 公式也不覆盖原件；数字/字符串/布尔与真实 Excel 错误码（`t="e"`，`#DIV/0!` 等）按规范写入，引擎未实现函数（如 `XLOOKUP`）、外部工作簿引用、超大区间、循环引用及依赖它们的下游公式不伪造数值，分别计入 `unsupportedCount`/`circularCount` 并保留原缓存值。单次上限 20,000 个公式、20 MB 包体，循环引用与区间面积有硬保护。完成后 `xl/workbook.xml` 写入 `fullCalcOnLoad="1"`。

PDF 批量模板生成（对标 `pdfme` 无头报表/证件生成，Agent 工具 `pdf_template`）：`mode: 'report'` 传 `columns`（1–8 列）、`rows`（1–5000 行，单元格数与列数一致）、可选 `title`/`subtitle`/`pageRows`（默认 18，1–40），自动分页且每页重复表头；`mode: 'pages'` 传 `template`（pdfme JSON，`basePdf` + `schemas`，支持嵌套页组，字段 `type` 仅允许 `text`/`table`/`image`）与 `data`（1–1000 条对象，每条渲染一套模板页），统一强制 `fontName: 'cn'`。`fontPath` 可省略（按顺序只读查找系统字体目录 `NotoSansSC-VF.ttf`、`simhei.ttf`、`Deng.ttf` 等）或指定沙箱内及系统字体目录内的 `.ttf`/`.otf`（1 KB–40 MB，`.ttc` 集合字体明确拒绝）；生成前用 `fontkit` 检查全部 CJK 字符是否有字形（`hasGlyphForCodePoint`），缺字时报出具体缺字清单并中止。所有生成均在 `service:document` 的 worker 线程中执行，返回真实页数（`pdf-lib` 读取 `getPageCount()`）并另存到 `outputs/<runId>/`。

浏览器定位（对标 `playwright-mcp`）：`browser_snapshot` 默认 `mode: 'aria'` 返回 Playwright `ariaSnapshot({ mode: 'ai' })` 生成的带 `[ref=eN]` ARIA 树（`snapshot` 字段，支持 `depth`、`ref` 子树与 `maxChars` 截断），`text` 仍为页面可见正文以兼容既有调用；`browser_click`/`browser_type` 参数 `{ ref, selector }` 至少传一项（`ref` 形如 `"e12"`，经原生 `aria-ref` 选择器引擎定位），`browser_type` 额外支持 `submit: true` 回车提交。ref 无效或失效时返回中文提示重新调用 `browser_snapshot`。

来源链接为 `#material=<id>&version=<sha256>&block=<encodedBlockId>`，PDF 可附加 `&page=2`。DOCX/PPTX 普通文字定位使用包成员及内容块序号；XLSX 使用工作表 ID 与单元格地址；CSV 修改定位为 `row:行号:列号`，均从 1 开始。来源版本变化后必须重新读取。

文件产物沿用 RunArtifact，可选元数据包括 `format`、`version` 和 `sources`。文档工具先校验生成文件，再通过临时文件发布为唯一结果路径；取消或失败不登记成功产物。Office 局部修改保留未修改包成员的解压内容，不保证 ZIP 容器二进制一致。

文档解析与生成通过受限并发和可终止的隔离执行器运行。PDF 原生依赖使用独立进程，其余格式使用工作线程。Office 包限制条目数、单部件和总解压体积，拒绝 XML 外部实体；预览不主动加载文档外部资源。材料正文始终是不可信资料，不能提升为系统指令。

## 针对性验收

```powershell
npm run eval:workbench
npm --prefix ui run e2e -- e2e/file-workbench.spec.ts
npm run build
npm run plugin:lock:verify
npm run skill:lock:verify
```

`eval:workbench` 在 `evals/reports/workbench/` 生成八个任务的样本、确定性断言、相关测试结果与源码指纹。联网题录使用固定响应回放，模型请求数和费用为零，不代表真实模型自主执行结果。

兼容 Office 应用检查可使用已有 LibreOffice：

```powershell
npx tsx scripts/workbench-office.ts <报告中的samples目录> <本机soffice可执行文件>
```

该检查打开 DOCX、XLSX、PPTX 样本并导出 PDF，核对内容，单独记录结果；基本版式通过导出页检查。自动检查、界面验收、兼容应用检查与真实模型验收分别记录。

## 长文档、草稿与继续任务

Markdown、DOCX、PPTX 支持按章节或幻灯片分段保存。模型可根据任务选择一次创建或使用草稿工具；用户直接描述内容与交付要求即可。

成功保存的草稿有独立文件和版本，可在任务文件卡片中预览、下载。卡片区分“草稿”和“最终文件”，同一草稿默认展示最新快照。快照是不可变文件，选中旧版本继续处理时仍绑定该版本。

请求超时、连接中断、输出达到上限和用户停止分别显示。输出截断的工具参数不会执行；模型可拆小参数后重新提交。连续两次截断且未保存新内容时，任务中断并保留已有草稿。

“继续任务”沿用原任务的检查点、累计费用、轮数和截止时间。恢复前检查来源版本、权限及剩余额度；结果未知的写入不会自动重放。截止时间已过、轮数或预算耗尽时，可先检查和下载草稿，再明确发起新任务。用户停止后不自动恢复。

草稿接口：

| 工具 | 输入与结果 |
| --- | --- |
| `begin_document_draft` | `format`、可选 `name/title/sources`；返回 `draftId/runId/version`。`fromDraft` 接收确切的 `runId/draftId/version`，在当前任务创建独立副本。 |
| `read_document_draft` | `draftId`、可选 `version`；默认返回内容清单。`partId` 或 `offset/limit` 按需读取正文。 |
| `update_document_draft` | `draftId/version/operationId/parts`；新 ID 追加、已有 ID 原位替换，返回新草稿版本及下载文件。 |
| `finalize_document_draft` | `draftId/version`；校验文件结构和来源后发布最终文件，空稿拒绝。 |

Markdown 内容块为 `section`；DOCX 为 `paragraph` 或 `table`；PPTX 为 `slide`。内容块使用稳定 ID。DOCX 段落与表格保持提交顺序；幻灯片保持内容块顺序。每次更新最多 64 KiB、200 个内容块；单个草稿最多 10,000 块、状态及生成文件分别最多 20 MB。草稿快照和状态均计入存储配额。

更新采用预期版本检查。相同 `operationId` 和参数重试返回已保存结果；操作 ID 对应不同参数时拒绝。状态位于 `outputs/<runId>/.drafts/<draftId>/`，下载快照和最终文件位于任务输出目录。草稿版本与文件版本分别表达：草稿工具的 `version` 为内容状态版本，产物元数据的 `version` 为文件 SHA-256，`draftVersion` 关联草稿状态。

克隆保留父草稿的来源约束，新增来源与原来源合并；传入空来源列表不能解除原来源的版本校验。来源变化时，需要重新读取资料并开始新草稿。

Run 的可选 `problem` 包含错误代码、阶段和操作提示。产物可选元数据包含 `status: draft/final`、`draftId`、`draftVersion`、`previousVersion` 和 `count`。历史任务与产物可以缺少这些字段。最终发布校验不等同于内容质量或人工验收通过。

长内容真实模型验收：

```powershell
npm run eval:long-content:live
```

使用当前已配置模型路由执行两次长篇笔记、多章节 DOCX、十二页 PPTX 和草稿中断恢复。每项最多 24 次请求、24 轮、15 分钟；全批最多 100 次请求和 1,000,000 Token 保守计账，并受既有费用预算约束。`EVAL_CASES=11,12,13,14,15` 可选择场景，非零登记价格需要 `EVAL_BUDGET_USD`。先运行 `npm run build`；恢复场景使用已有 Playwright Chromium，在隔离本地验收服务中操作实际 Run/文件路由及构建后的界面，模型响应与文件结果不使用回放。人工验收单独记录。
