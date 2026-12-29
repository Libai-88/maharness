# maharness 开源对标补强 Wave A–D 总验收报告

- 日期：2026-12-29
- 仓库与分支：`D:\DEEPSEEK\maharness`（`Libai-88/maharness`），分支 `maharness`
- 主线规划：`plan/opensource-borrow-research-2026-12-29.md`（Wave A → B → C → D 顺序执行，全部落地）
- 约束遵守：严格单机、本机、自包含；优先复用成熟开源实现或借鉴其机制，不重复造轮子；**零 GPL/AGPL 代码引入、零无许可证（license=null）包引入、零商业/系统字体打包分发**。

## 1. 四波成果与开源对标一览

| 波次 | 交付能力 | 对标 / 集成的专精开源项目 | 许可证 | 集成或借鉴方式 | 提交 |
| --- | --- | --- | --- | --- | --- |
| Wave A | `validate_documents` 批量体检真实化；DOCX 批注/脚注/尾注/修订解析；`edit_pdf_pages` PDF 页面工具箱（旋转/删除/重排/提取/合并/水印）+ `PdfPagesPanel` UI | `pdf-lib`、`docx-preview` / 文档阅读器机制 | MIT / Apache-2.0 | 复用 `pdf-lib` 页面级算子 + 借鉴 `docx-preview` 结构模型解析批注脚注 | `eef1db3b`（已推送） |
| Wave B | 内置 RapidOCR PP-OCRv4 中文 OCR（`ocr_image`/`ocr_pdf` 免外部命令，设置页一键下载或离线目录导入，SHA-256 固定校验）+ `docx-preview` 原版式预览（DOMPurify 清洗 + 严格 CSP + 无脚本 iframe） | RapidOCR / PaddleOCR、`onnxruntime-node`、`docx-preview`、DOMPurify | Apache-2.0 / MIT | 集成官方 PP-OCRv4 ONNX 模型（det/cls/rec + 字典共 16,215,256B）与 `onnxruntime-node` 常驻 fork 子进程；懒加载 `docx-preview`（独立 chunk，不进首屏） | `a137666a`（已推送） |
| Wave C | 浏览器 ARIA 快照 + `aria-ref` 定位（`browser_snapshot`/`browser_click`/`browser_type` 升 v2.1.0）；XLSX 公式重算（`recalc_xlsx` 工具 + HTTP 路由 + UI「重算公式（另存副本）」） | `playwright-mcp`、`fast-formula-parser` | Apache-2.0 / MIT | 直接复用 `playwright-core` 官方 `page.ariaSnapshot({ mode:'ai' })` 与 `aria-ref` 引擎；选用轻量 MIT `fast-formula-parser` 在 worker_threads 重算并安全写回 OOXML `<v>` 缓存（不改 `<f>`、保留 `fullCalcOnLoad`、unsupported/circular 不污染下游） | `9edc5fd4`（已推送） |
| Wave D | `pdfme` 无头批量模板 PDF 生成（`pdf_template` 工具 v1.0.0，report/pages 双模式，worker 执行，中文字体 fontkit 字形检查 + 子集嵌入，另存 `outputs/<runId>/`） | `@pdfme/generator` / `@pdfme/common` / `@pdfme/schemas` v6.2.8、`fontkit`、`pdf-lib` | MIT（`pdfjs-dist` 测试坐标读取为 Apache-2.0） | 纯 Node 集成 pdfme，无需浏览器打印；report 自动分页重复表头，pages 白名单 `text/table/image` 字段；测试用 `pdfjs-dist` 坐标断言版式不重叠 | 随 Wave D 验收提交推送 |

### 明确排除的候选与依据
- **HyperFormula（GPLv3）**：传染性许可证与闭源商用分发冲突，坚决不引。
- **Formula.js（`formulajs`）**：npm 包 `license=null` 许可证缺失，按供应链政策禁引。
- **Univer Sheets 全家桶（含 `@univerjs/engine-formula`）**：协议虽为 Apache-2.0，但单 `engine-formula` 包 unpacked 43.69MB 且强绑 DI/rxjs；全前端 JS chunk gzip 预算余量仅 **61.94 KB**（1496.78 / 1558.72 KB），并入必击穿预算，改用 `fast-formula-parser`（MIT）+ 现有预览重算栏闭环。

## 2. 真实端到端验收抓出并修复的重大缺陷（mock 测试从未发现）

### 2.1 P0：`document` 插件在真实 Kernel 中被权限白名单拒载（自 Wave A 起的历史欠账）
- **现场证据**：真实启动服务端做四波 UI 验收时，DOCX/PDF/XLSX 预览全部弹出红横幅「文件预览失败：文档插件未启用，请在插件设置中启用」；服务端日志记录 `[plugin] 加载失败 document: 插件 document 未获准注册 capability tool:pdf_template`。
- **根因**：`core/document/plugin.json` 的 `permissions.capabilities.tool` 漏登了 Wave A `edit_pdf_pages`、Wave C `recalc_xlsx`、Wave D `pdf_template` 三个工具；`kernel/plugin-manifest.ts` 严格按 manifest 白名单逐项校验注册能力，超范围即抛错并拒载整个 `document` 插件。此前所有测试都用 mock `ctx` 调用 `documentPlugin.onLoad` 或直接调 `documentService`，绕过了 Kernel 真实 `loadAll` 校验，导致该 P0 潜伏了三波。
- **修复**：`plugin.json` 的 `permissions.capabilities.tool` 与 `capabilityIndex` 同步补齐为精确 14 个工具且双向一一对应；验收复跑后左下角恢复「22 个插件运行中」，红横幅全部消失，OCR 能力状态同步点亮。

### 2.2 P1：pdfme 动态分页布局导致报表标题与副标题叠字、表格丢失页边距
- **现场证据**：pdfjs 提取坐标显示标题基线距页顶 21.45mm、副标题 19.05mm（副标题反而更高），两排字重叠；表格左缘文字几乎贴 x=0。
- **根因**：pdfme v6 在含 `table` schema 时走动态分页布局，静态字段 `position.y` 若小于 `basePdf.padding[0]` 会被夹到 `paddingTop`（原 title `y=0` 被顶到 `paddingTop=16`，与 subtitle `y=16` 同一行起笔）；文本基线 ≈ `position.y + 字体 ascent`。
- **修复**：标题 `y=16`、副标题 `y=26`、表格 `x=16, width=178, y=34`（无副标题 `y=28`）；`pages` 自定义模板默认 `padding` 改为 `[0,0,0,0]` 防止小坐标被顶移。新增 pdfjs 真实坐标断言测试（副标题低于标题 ≥18pt、首列文字 x ∈ 44–75pt、右列不越右边距）。

### 2.3 测试基建两处纠偏
1. `kernel/tests/plugin-tool-contract.spec.ts` 的 `toolBlocks` 由脆弱正则改为 TypeScript AST 精确抽取（支持 `ctx.register({kind:'tool', tool: makeTool(...)})` 工厂函数、`as ToolDef`、多行/单行混排），消除了对 `read_document`/`ocr_image`/`ocr_pdf`/`browser_snapshot` 已声明 `contentTrust`/`timeoutMs` 的误报；实际纳入契约检查的工具由 91 个增至 99 个，断言标准未放宽。
2. `ui/src/tests/stream-subtree-isolation.spec.tsx` 补齐 `use-app-bootstrap` 三个导出桩（`bootstrap`/`useInitialBootstrap`/`usePreloadSecondaryViews`），恢复 Sidebar 回调引用稳定性测试。

## 3. 真实 Chromium 实机验收证据（非 mock，全链路真实文件与模型）

验收方式：全新临时 `data`/`sandbox` 启动真实 `server/index.ts`（端口 3399，托管生产构建 `ui/dist`），用 `playwright-core` 驱动本机 Chromium（`chromium_headless_shell-1255`），通过前端深链 `/#material=<id>&version=<sha256>` 打开材料查看器实机截图。证据 JSON 位于 `D:\Temp\maharness-acceptance\acceptance-evidence.json`。

- **pdfme 中文报表**：50 行样品数据、`pageRows:14` → 生成 **4 页、17,250 字节**，引擎耗时 **205ms**（总 210ms）；中文字体子集嵌入，标题/副标题/表格边距清晰，跨页重复表头。
- **内置 RapidOCR 状态**：本地目录导入 4 个官方模型文件接口返回 **200**；设置 → 高级 → OCR 引擎配置显示 `文档：可用`、`图片 OCR：内置 RapidOCR 已就绪`、`扫描 PDF：内置 RapidOCR 已就绪` 与绿色「已就绪」徽标（OCR 识别精度单测已实证 `FC851-2`、`2026-12-29` 置信度 0.9992）。
- **DOCX 原版式预览**：`docx-preview` 在无脚本沙箱 iframe 中真实渲染页眉（`3N 聚酯环氧项目组 · 内部资料`）、蓝色标题、加粗/蓝色强调、脚注上标 `1`、带底纹表头的参数表与脚注区文本（`GB/T 1040`）。
- **PDF 页面工具箱**：4 页缩略图 canvas 全部真实绘制、4 页全选状态正确、操作栏可用，下方 PDF 预览正常。
- **XLSX 公式重算**：点击「重算公式（另存副本）」返回 `重算 7 个公式 · 已更新缓存 7 · 已另存为新副本，原件未改动（3180 ms）`，自动打开新副本 `强度数据计算-recalc.xlsx`；表格块真实显示 `ƒ` 徽标、原公式与重算后缓存值（`B2*C2 → 1200`、`B3*C3 → 5000`、`SUM(B2:B5) → 500`、`SUM(D2:D5) → 8900`、`IFERROR(VLOOKUP(250,B2:D5,3,0),-1) → 5000`）。实测预览 worker 冷启动约 4.1s（非卡死）。
- **页面健康度**：全流程 `pageErrors = []`；DOCX / PDF / XLSX 三个查看器的错误提示列表均为空（`[]`）。

## 4. 实机截图文件（均经逐张像素复核）

- Wave D 中文报表 PDF：`D:\Temp\maharness-acceptance\wave-d-pdfme-report-pdf.png`
- Wave A PDF 页面工具箱：`D:\Temp\maharness-acceptance\wave-a-pdf-toolbox.png`
- Wave B DOCX 原版式预览：`D:\Temp\maharness-acceptance\wave-b-docx-layout.png`
- Wave B RapidOCR 内置模型就绪：`D:\Temp\maharness-acceptance\wave-b-ocr-ready.png`
- Wave C XLSX 重算报告与数值预览：`D:\Temp\maharness-acceptance\wave-c-xlsx-recalc.png`

## 5. 诚实边界与已知限制

1. **XLSX 公式函数覆盖**：`fast-formula-parser` 支持 `SUM`/`IF`/`IFERROR`/`VLOOKUP` 及常规四则与跨表引用（错误对象按 Excel 语义返回给 `onCell`，`IFERROR` 与错误传播正确）；现代动态数组函数 `XLOOKUP`/`FILTER`/`LET` 未实现，重算报告如实归入 `unsupported` 且不改原缓存，同时写 `fullCalcOnLoad` 交由 Excel/WPS 打开兜底；无外部 LibreOffice 桥（本机未安装）。
2. **PDF 工具箱文本水印**：页面工具箱水印沿用原英文字体路径（中文水印请用 `pdf_template` 的 `cn` 字体文本 schema）。
3. **OCR 模型分发**：约 15.5 MiB 官方 PP-OCRv4 模型不内置进 git 仓库，需用户在设置页一键下载或离线导入（SHA-256 校验防篡改）；扫描件逐页 OCR 耗时随页数增长，受 `maxPages` 与 600s 工具超时保护。
4. **字体范围**：支持本机 `.ttf`/`.otf` 单字体文件（`simhei.ttf`、`NotoSansSC-VF.ttf` 等）；`.ttc` 集合（如 `msyh.ttc`）直接拒绝并提示替代字体；缺中文字形时 fontkit 直接报错拒绝输出豆腐块。

## 6. 最终全量回归与质量门禁汇总（全部 exit 0）

| 门禁 / 测试项 | 最终结果 | 关键数据 |
| --- | --- | --- |
| 全量后端 `npm test`（`scripts/run-tests.mjs`） | **通过（exit 0）** | **tests 2416 / suites 339 / pass 2415 / fail 0 / skipped 1**（378.2s） |
| `npm run check:quality`（七项门禁） | **全部通过（exit 0）** | Biome lint 0 error；`tsc --noEmit` 0 error；boundaries 通过；complexity 基线 0 恶化、新文件 0 超标；framework-audit 未超基线（kernel 源码 0 行改动、`coreSdkImporters=36`）；contracts 一致；coverage 21 个目标文件全部 ≥70%（最低 73.20%） |
| UI 全量 vitest（`vitest run`） | **全部通过（exit 0）** | **Test Files 77 passed (77) / Tests 328 passed (328)**（177.4s） |
| `npm run ui:build` | **成功（exit 0）** | vite 构建完成，中文报表/pdfme 无头执行不占前端包体，DOCX 原版式预览独立懒加载 chunk 178.27 KB（gzip 53.15 KB） |
| `check-bundle-budget.mjs` | **通过（exit 0）** | 首屏 `main` gzip **148.42 KB / 153.59 KB**；入口 10 chunk **373.66 KB / 416.83 KB**；全部 86 JS chunk **1496.78 KB / 1558.72 KB** |
| 新增真实 Kernel 防回归与 pdfme 坐标测试 | **通过** | `document-kernel-load.spec.ts`（真实 `Kernel.loadAll` 加载 document + 14 工具权限/索引双向一致）2 用例、`pdf-template.spec.ts`（含 pdfjs 坐标防重叠）3 用例全部通过 |
| 契约抽取器修复回归 | **通过** | `plugin-tool-contract.spec.ts` 4/4 通过，纳入契约检查的真实 core 工具数由 91 增至 99 |
