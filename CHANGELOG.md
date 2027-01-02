# 更新日志

## [0.25.0](https://github.com/Libai-88/maharness/compare/v0.24.0...v0.25.0) (2027-01-02)

### Added

* **compat:** 增强插件/定时任务/模型配置/Skills/MCP/工具全供应商适配 ([50f2c88](https://github.com/Libai-88/maharness/commit/50f2c88c9bbeca7f24adb1f6b5f0eca0a4be689b))

### Fixed

* **compat:** 内联内核兼容逻辑并同步适配文档 ([be48035](https://github.com/Libai-88/maharness/commit/be48035ab2446264c7c4010360befd115fd9b06c))
* **compat:** 遵守内核隔离边界并同步适配文档 ([e02a36f](https://github.com/Libai-88/maharness/commit/e02a36f0319fda03ac4b41ccdaf3a5f5ee63b48e))

## [0.24.0](https://github.com/Libai-88/maharness/compare/v0.23.11...v0.24.0) (2027-01-02)

### Added

* **cache,memory:** 增强全供应商缓存与记忆适配 ([f2fcf2a](https://github.com/Libai-88/maharness/commit/f2fcf2acbd3708f5388486c3d68f43853a4bacb4))

## [0.23.11](https://github.com/Libai-88/maharness/compare/v0.23.10...v0.23.11) (2027-01-02)

### Fixed

* **ui:** 新消息入场结束后复位 fresh 标记 ([19431d8](https://github.com/Libai-88/maharness/commit/19431d8f47722dccb8c6b4e87e1dbb47949a643a))

### Performance

* **web:** Phase 6 token 热路径与首屏/切会话优化 ([393c944](https://github.com/Libai-88/maharness/commit/393c944b6657c7741aa1987c7117447888b5d639))

## [0.23.10](https://github.com/Libai-88/maharness/compare/v0.23.9...v0.23.10) (2027-01-01)

### Performance

* **desktop:** 启动分段重叠与生命周期实测 ([4f79887](https://github.com/Libai-88/maharness/commit/4f798870c212e605dd23f51590158039863f7ba6))

## [0.23.9](https://github.com/Libai-88/maharness/compare/v0.23.8...v0.23.9) (2027-01-01)

### Performance

* **native:** Rust 并行快照哈希 helper ([0521b31](https://github.com/Libai-88/maharness/commit/0521b31b3734d0c52b30d25a769d3026ea842055))

## [0.23.8](https://github.com/Libai-88/maharness/compare/v0.23.7...v0.23.8) (2027-01-01)

### Performance

* **hotpath:** 快照索引 worker 与 SSE 合帧 ([90f6c63](https://github.com/Libai-88/maharness/commit/90f6c6370bf70d1b6320f360a5125c91b0c0923f))

## [0.23.7](https://github.com/Libai-88/maharness/compare/v0.23.6...v0.23.7) (2027-01-01)

### Performance

* **ui:** 前端包体余量恢复与重组件懒加载 ([25c2ef8](https://github.com/Libai-88/maharness/commit/25c2ef81c680a9a8f09632011bbc130eea91ad62))

## [0.23.6](https://github.com/Libai-88/maharness/compare/v0.23.5...v0.23.6) (2027-01-01)

### Performance

* **startup:** 生产 sidecar 预编译与 Node 编译缓存 ([f48c8e8](https://github.com/Libai-88/maharness/commit/f48c8e867c33f1a5db8bb76d2f8b92a2f3151c1e))

## [0.23.5](https://github.com/Libai-88/maharness/compare/v0.23.4...v0.23.5) (2027-01-01)

### Performance

* **harness:** lazy-load startup deps and streamline desktop sidecar ([b5ac37a](https://github.com/Libai-88/maharness/commit/b5ac37a5a8b3b4edf7847f404a419fe8767e1ff3))

## [0.23.4](https://github.com/Libai-88/maharness/compare/v0.23.3...v0.23.4) (2027-01-01)

### Fixed

* **release:** verify published release from the branch head commit ([0829750](https://github.com/Libai-88/maharness/commit/08297504c2636c4157a05906588747f3ae118fa4))

## [0.23.3](https://github.com/Libai-88/maharness/compare/v0.23.2...v0.23.3) (2027-01-01)

### Fixed

* **release:** clean partial update signature file when download fails ([a46933a](https://github.com/Libai-88/maharness/commit/a46933a61c605522a46e1ea1f8a46da62a864d41))

## [0.23.2](https://github.com/Libai-88/maharness/compare/v0.23.1...v0.23.2) (2027-01-01)

### Fixed

* **desktop:** skip WebView2Loader.dll requirement on MSVC builds ([b54b8c4](https://github.com/Libai-88/maharness/commit/b54b8c4cbdcabd4e4df9b21e7ef4a32503322b46))
* **eval:** cap SWE-bench strata quotas to pool capacity ([34ae17a](https://github.com/Libai-88/maharness/commit/34ae17aba8f07af6719832a8e492938d59345584))

## [0.23.1](https://github.com/Libai-88/maharness/compare/v0.23.0...v0.23.1) (2027-01-01)

### Fixed

* **ci:** attest desktop assets and merge release checksums ([5d02ead](https://github.com/Libai-88/maharness/commit/5d02ead2ea13bbbd1c1433445efcf13a7289e6ec))
* **ci:** validate desktop release assets before upload ([d36d0c2](https://github.com/Libai-88/maharness/commit/d36d0c2b46f419ef66ec8c4c170675d435c26197))
* **e2e:** stabilize year-boundary rail time and pagination checks ([f213183](https://github.com/Libai-88/maharness/commit/f213183621223f65e1f00ce6e00cecb938fb5e7c))

## [0.23.0](https://github.com/Libai-88/maharness/compare/v0.22.1...v0.23.0) (2026-12-31)

### Added

* **desktop:** add tray lifecycle, NSIS installer and auto-update ([5c81664](https://github.com/Libai-88/maharness/commit/5c81664e41af6d4008df9b02cc9ef09f33418c93))
* **sandbox:** sign helper binary with Authenticode support ([f50959d](https://github.com/Libai-88/maharness/commit/f50959dded8905299b3cc96a093e3136777424b3))

### Fixed

* **eval:** gate SWE-bench finishing on minimal tests ([90f7ba0](https://github.com/Libai-88/maharness/commit/90f7ba0d692a1b6124353ae22e4edeaba3236036))

## [0.22.1](https://github.com/Libai-88/maharness/compare/v0.22.0...v0.22.1) (2026-12-31)

### Fixed

* **sandbox:** rebuild helper and wake stream iterator on output ([c972205](https://github.com/Libai-88/maharness/commit/c9722057c0103d66ab4e71f3c28321e2da093af5))

## [0.22.0](https://github.com/Libai-88/maharness/compare/v0.21.2...v0.22.0) (2026-12-31)

### Added

* **eval:** wave 6.7 slice 3 patch checkpoint guard for swe-bench runner ([ca889ca](https://github.com/Libai-88/maharness/commit/ca889ca5a27fe4b156530fb7f05b2475aaca994b))

## [0.21.2](https://github.com/Libai-88/maharness/compare/v0.21.1...v0.21.2) (2026-12-31)

### Fixed

* **core,eval,ui:** wave 6.7 bounded empty-response recovery, idle request timeout and residual cleanup ([14348a4](https://github.com/Libai-88/maharness/commit/14348a44cd765c2f9fe5a605d86bae80719cea40))

## [0.21.1](https://github.com/Libai-88/maharness/compare/v0.21.0...v0.21.1) (2026-12-31)

### Fixed

* **core,eval:** harden agent execution resilience for tool timeouts, socket drops and reasoning budget ([dc38efa](https://github.com/Libai-88/maharness/commit/dc38efacd4fa764898d3d76aee2b015c5b2d3278))

## [0.21.0](https://github.com/Libai-88/maharness/compare/v0.20.0...v0.21.0) (2026-12-31)

### Added

* **ci:** add preflight command mirroring 9 static CI gates including ui:typecheck ([f8dee03](https://github.com/Libai-88/maharness/commit/f8dee0341a2e5b5d8de59388a6c18da5573d3329))

## [0.20.0](https://github.com/Libai-88/maharness/compare/v0.19.0...v0.20.0) (2026-12-30)

### Added

* **evals:** add Wave 6.5 scaffold ablation charter, bench-win-office and SWE-bench harness ([99ec25d](https://github.com/Libai-88/maharness/commit/99ec25dbb5ee1f8e07047e19fa219cd55033a563))

### Fixed

* **evals:** make Wave 6.5 temp paths and python lookup cross-platform ([68d66e5](https://github.com/Libai-88/maharness/commit/68d66e582aa4150f20eeb93222051f877900a975))

## [0.19.0](https://github.com/Libai-88/maharness/compare/v0.18.0...v0.19.0) (2026-12-30)

### Added

* **ecosystem:** Wave 6.4 open ecosystem interoperability (Claude import, ACP server, safe plugin packages) ([8433a3e](https://github.com/Libai-88/maharness/commit/8433a3ecb93c2ffa70988d692d32e3432261fb89))

### Fixed

* **ecosystem:** use cross-platform helper script for Claude hook sandbox test ([b2b7528](https://github.com/Libai-88/maharness/commit/b2b7528279073e806916ab0d8af5c38a7664e6bb))

## [0.18.0](https://github.com/Libai-88/maharness/compare/v0.17.0...v0.18.0) (2026-12-30)

### Added

* **provider:** Wave 6.3 跨模型兼容管线、流式容错与真实能力探测 ([ed611b1](https://github.com/Libai-88/maharness/commit/ed611b1789d4b8f7f656061c112a70242087dd3d))
* **sandbox:** 收口外部一次性命令与后台沙箱并持久化宿主沙箱设置 ([ca24291](https://github.com/Libai-88/maharness/commit/ca24291cec4ed5904f7a3e93384bbc94868479ec))

## [0.17.0](https://github.com/Libai-88/maharness/compare/v0.16.0...v0.17.0) (2026-12-30)

### Added

* **code-mode:** add sandboxed QuickJS script tool orchestration (Wave 6.2) ([6c93ade](https://github.com/Libai-88/maharness/commit/6c93ade78e990f48aa14375d56029d65155756ab))

## [0.16.0](https://github.com/Libai-88/maharness/compare/v0.15.0...v0.16.0) (2026-12-30)

### Added

* **document:** Wave A 深度体检、批注脚注备注解析与 PDF 页面工具箱 ([eef1db3](https://github.com/Libai-88/maharness/commit/eef1db3b9d64700142e668e5aec8ba0bc6f80eb9))
* **document:** Wave B 内置 RapidOCR 零配置中文 OCR + docx-preview 原版式预览 ([a137666](https://github.com/Libai-88/maharness/commit/a137666a2b48cf9668a1c1de661008b3d4b2a7a5))
* **document:** 内置 OCR 按需启停与资源治理闭环 ([eda3ab4](https://github.com/Libai-88/maharness/commit/eda3ab4a33dad353d542203df99ae206140f1fe7))
* **evals:** add same-model A/B evaluation harness with comparable gates ([f5b6445](https://github.com/Libai-88/maharness/commit/f5b6445e396e8c0597be2df660aa827d4d6b66d1))
* **evals:** complete online A/B baseline and task driver parity ([43293ae](https://github.com/Libai-88/maharness/commit/43293aed3d6f575cf62bf7a3ef266aafb6472d4e))
* **kernel:** isolate plugin snapshots into shared CAS cache with ESM singleton safety ([f3d593f](https://github.com/Libai-88/maharness/commit/f3d593fcfc89796da5d29adeaa7765088f109158))
* **sandbox:** add native Windows OS sandbox and security controls ([46b7794](https://github.com/Libai-88/maharness/commit/46b7794ba9f71540518455f66a82ce770c2bf219))
* **wave-c:** 浏览器 ARIA 快照与 ref 定位 + XLSX 公式重算闭环 ([9edc5fd](https://github.com/Libai-88/maharness/commit/9edc5fd4d372195c5d97a8e2b0c39c5c8205116f))
* **wave-d:** pdfme 批量模板 PDF 生成 + 修复 document 插件真实加载 P0 并完成四波终验 ([982b5e7](https://github.com/Libai-88/maharness/commit/982b5e7f5cdf20b6aef28c78149a62adc2776045))

### Fixed

* harden persisted JSON reads against legacy or corrupt shapes ([99f34ca](https://github.com/Libai-88/maharness/commit/99f34ca83a75560a4d389b7bde5cda0aba23164f))
* **ui:** root-fix 14 legacy Playwright failures blocking release chain ([acbbf01](https://github.com/Libai-88/maharness/commit/acbbf015328ab5fcd3c9976b33d27a564ee76c70))
* **workbench:** tolerate legacy tasks missing blockedBy in item_create ([87b7085](https://github.com/Libai-88/maharness/commit/87b7085c26cd8d960c616589ee8eeeac407061b3))

### Performance

* 系统稳定性/任务性价比/前端渲染与流式管道两轮深度攻坚 ([f828a0d](https://github.com/Libai-88/maharness/commit/f828a0da6fcc7ba0435af8740f017ee229820b9b))

## [0.15.0](https://github.com/Libai-88/maharness/compare/v0.14.0...v0.15.0) (2026-12-28)

### Added

* **ui:** 接入 LeiBox upload-tile 与 border-beam 完善附件上传与运行态反馈 ([d780b80](https://github.com/Libai-88/maharness/commit/d780b80a95e47b48e2bc250e5d8465e8156ce288))

## [0.14.0](https://github.com/Libai-88/maharness/compare/v0.13.0...v0.14.0) (2026-12-28)

### Added

* **ui:** 接入 LeiBox thinking-orb 状态球让会话交互连续丝滑 ([11d331f](https://github.com/Libai-88/maharness/commit/11d331ffdf6dff21cbe6b3ea34c09e07c51a8984))

### Fixed

* **ui:** 计划编辑器在 SSE 同内容重放时保留草稿与取消确认 ([c4fbaf9](https://github.com/Libai-88/maharness/commit/c4fbaf900452149709248c3c8d952f6a70fabc1c))

## [0.13.0](https://github.com/Libai-88/maharness/compare/v0.12.0...v0.13.0) (2026-12-28)

### Added

* **harness:** 收尾 Wave 5.10 四项残留（ACP 会话/压缩回放/tool journal/缓存实测） ([15862f9](https://github.com/Libai-88/maharness/commit/15862f9d37fdff5eee79694b45d2397c5cba6dff))

## [0.12.0](https://github.com/Libai-88/maharness/compare/v0.11.0...v0.12.0) (2026-12-28)

### Added

* **harness:** 模型限流/子代理成本/内核与备份等 Wave 5.10 收尾 ([a968f7d](https://github.com/Libai-88/maharness/commit/a968f7d6293e90010b5f6e39faecb20d36a18a14))
* **memory:** LLM 抽取精炼、质量评测基准、多跳冲突与 Embedding 密钥入 Vault (Wave 5.9) ([e4f169a](https://github.com/Libai-88/maharness/commit/e4f169a9bf542e32069b01bccb0e35ca3c6ab876))
* **ui:** 长会话虚拟滚动、卡片键盘全链路与视觉/bundle 门禁 (Wave 5.8) ([a1b0e28](https://github.com/Libai-88/maharness/commit/a1b0e28f5266f5a4554bdf432fa7678c3f9236ed))

## [0.11.0](https://github.com/Libai-88/maharness/compare/v0.10.0...v0.11.0) (2026-12-28)

### Added

* **browser,lsp:** browser network mock/trace/video evidence and LSP advanced tools with server config UI ([d7cf8c0](https://github.com/Libai-88/maharness/commit/d7cf8c0f6312ef620d270733739115c459ae62be))

### Fixed

* **browser:** guard video recording when Playwright ffmpeg is unavailable ([a57d28e](https://github.com/Libai-88/maharness/commit/a57d28e2e1b0536fd35091cc7c6c0006b92fe813))

## [0.10.0](https://github.com/Libai-88/maharness/compare/v0.9.0...v0.10.0) (2026-12-28)

### Added

* **search,plan,mcp:** search quality/rate-limit/cache/verify, compaction fact preservation, editable goal plans and parallel MCP read-only tools ([ec15549](https://github.com/Libai-88/maharness/commit/ec155496f521708af631cd7192047e288a81dc71))

## [0.9.0](https://github.com/Libai-88/maharness/compare/v0.8.0...v0.9.0) (2026-12-27)

### Added

* **automation:** external notifications with governance and workbench due reminders, templates and batch tools ([88145d7](https://github.com/Libai-88/maharness/commit/88145d745f3da7f810058df686408007fe763309))

## [0.8.0](https://github.com/Libai-88/maharness/compare/v0.7.0...v0.8.0) (2026-12-27)

### Added

* **security:** add card history center, vault secret usage trace and audit retention ([daca059](https://github.com/Libai-88/maharness/commit/daca0594ba0cd39ec82e91596a8139c05661bd06))

## [0.7.0](https://github.com/Libai-88/maharness/compare/v0.6.0...v0.7.0) (2026-12-27)

### Added

* **observability:** OTel生产化采样与退避导出、成本预算归因与工具画像插件监督面板 ([8519b43](https://github.com/Libai-88/maharness/commit/8519b43cbe57c6d2573562fe37fc69341b93690d))
* **security:** 技能供应链安全扫描签名与 MCP 策略/重连/Prompt 管理面板 ([4f569d8](https://github.com/Libai-88/maharness/commit/4f569d80a1adccd40c239bad9de137fa95806da2))
* **sessions:** add branch lineage/version switch, image exports and CodingSession conflict/batch/PR tools ([697911c](https://github.com/Libai-88/maharness/commit/697911c209fe7103d9db80e3ac986c9abf8b0318))

### Fixed

* **skills:** 修复安全审查接入后的提案移除与导入/同步提示回归 ([d871a29](https://github.com/Libai-88/maharness/commit/d871a29819feb5f5ff8d67c2a3496e1f223b8d60))
* **skills:** 拆分技能操作子函数使函数行数回归复杂度门禁 ([d251c11](https://github.com/Libai-88/maharness/commit/d251c11b05571e85b80e8e40d92234c461dea9bc))

## [0.6.0](https://github.com/Libai-88/maharness/compare/v0.5.1...v0.6.0) (2026-12-27)

### Added

* **maintenance:** 本地备份恢复与数据运维中心 ([f599b5b](https://github.com/Libai-88/maharness/commit/f599b5bb71e0c26c1853df0688e2821cfad273fe))

## [0.5.1](https://github.com/Libai-88/maharness/compare/v0.5.0...v0.5.1) (2026-12-27)

### Fixed

* **export:** 延长会话导出 Blob URL 回收延迟以避免夜间回归下载超时 ([25eed2f](https://github.com/Libai-88/maharness/commit/25eed2ffca8be38621edafe93a052a07a23503f1))

## [0.5.0](https://github.com/Libai-88/maharness/compare/v0.4.0...v0.5.0) (2026-12-27)

### Added

* **memory:** 补齐记忆自动抽取、遗忘队列、语义冲突与本地 embedding 治理 ([8b4dd14](https://github.com/Libai-88/maharness/commit/8b4dd14c328e280b36888ce4b321054995b95110))

### Fixed

* **security:** 修复三处依赖清单已知漏洞并清零 npm audit ([b7595f3](https://github.com/Libai-88/maharness/commit/b7595f3652f9c218ddcbc83737ee127453a54420))
* **ui:** 修复 UI 锁文件 canvas 冲突与记忆治理草稿测试类型 ([3772f90](https://github.com/Libai-88/maharness/commit/3772f90dff9a8e584cc96d82671119afc035c6fc))

## [0.4.0](https://github.com/Libai-88/maharness/compare/v0.3.0...v0.4.0) (2026-12-27)

### Added

* **security:** 统一权限与审计中心与密钥轮换吊销 ([ab48dca](https://github.com/Libai-88/maharness/commit/ab48dca79074d4683e0af8c1f366c83e4b492870))

### Fixed

* **engineering:** 暂停 Dependabot 版本升级作业并记录 Release v0.3.0 校验 ([5ac1769](https://github.com/Libai-88/maharness/commit/5ac176919b08d0f2c7bc7fa6e78d31a4198a833b))

## [0.3.0](https://github.com/Libai-88/maharness/compare/v0.2.0...v0.3.0) (2026-12-27)

### Added

* **academic:** deepen evidence checks and sync upstream skills ([a1f0f6c](https://github.com/Libai-88/maharness/commit/a1f0f6c31c08e751b713d6f469f22d298c0c9920))
* add coding session round diff rollback, search and merge conflict preflight ([37c9ef6](https://github.com/Libai-88/maharness/commit/37c9ef67503cc3da5d59a333b685501befaa249b))
* add memory admin and automation resilience ([f95ab06](https://github.com/Libai-88/maharness/commit/f95ab06edb8d2031e134ede40b0fc6333b13626f))
* add memory portability and automation governance ([399e981](https://github.com/Libai-88/maharness/commit/399e981fc1001169c9c54eb2aa0e5d3a8506b4d6))
* add message-level session branch and edit-resend ([4bd8ed3](https://github.com/Libai-88/maharness/commit/4bd8ed39b0ca94066ff795f13627dfec40b61981))
* add parallel read-only tools, LSP symbols, browser actions and workbench dependencies ([adf6f9c](https://github.com/Libai-88/maharness/commit/adf6f9c7329b1cad77f1fd9ebc524b19f24570c3))
* add session fork/export and coding session merge/cleanup ([5a1407b](https://github.com/Libai-88/maharness/commit/5a1407be8242708088524f3f45e5ccdbd0deabd8))
* **agent:** harden native config and close handoff role loop ([5626967](https://github.com/Libai-88/maharness/commit/56269674f0bbf4447083194b55069eefd7b48ae6))
* **agent:** 三档模式 minimal/standard/full ([472643f](https://github.com/Libai-88/maharness/commit/472643fc6b9885605bc0474daf4a8b480bf1420a))
* **agent:** 运行时 meter 与按需 history_edit，记忆编辑不写回历史 ([eaeef02](https://github.com/Libai-88/maharness/commit/eaeef0229352825506e7e3582375c4cdcf3c3dfb))
* **approvals:** attribute pending approvals to runs ([af4ed52](https://github.com/Libai-88/maharness/commit/af4ed527ca024acf904305a98e110ad9bb246614))
* **approvals:** distinguish delegated approval sources ([195f721](https://github.com/Libai-88/maharness/commit/195f721cff1abd0674a453a0d95b02a805f2e2df))
* **approvals:** show subagent ownership on approval cards ([f41d234](https://github.com/Libai-88/maharness/commit/f41d234faf548dc1feead6add216b471f3cc4e5c))
* **automation:** 完成结果投递策略、运行代次与未读收据 ([676e5bf](https://github.com/Libai-88/maharness/commit/676e5bf2c0e4699e4b1b688f709c3563f827fbb1))
* **cache:** 全供应商缓存适配、可信账本与高命中率策略 ([421900d](https://github.com/Libai-88/maharness/commit/421900dea28e41b953d35bbd9919c621c9adbce0))
* **cache:** 完成缓存前缀稳定 M0-M4 与工具目录冻结 ([8058bba](https://github.com/Libai-88/maharness/commit/8058bba30f3a2f83215528633cf47041f51514d1))
* **cache:** 收口缓存真实成本结算并定稿完整优化方案 ([964b8e4](https://github.com/Libai-88/maharness/commit/964b8e4d6ae456856957e01941f3597cca9f29b7))
* **cache:** 显式缓存资源接入主链与 Gemini 原生协议 ([e0fd5fe](https://github.com/Libai-88/maharness/commit/e0fd5fea4856d26bb6a5c0fbbbc9c6c391071b66))
* **cache:** 落地 P1 显式模式、画像持久化与降级观测 ([ff81871](https://github.com/Libai-88/maharness/commit/ff818717b574fe6b0d8a62832796a23dc5f84abd))
* **cache:** 落地缓存 P2 显式资源、跨进程账本与运营视图 ([c86672d](https://github.com/Libai-88/maharness/commit/c86672d2bdf7bf37d88305b4c2c8caa2b66faf49))
* **cards,coding:** add local cards protocol and coding sessions ([7fe1bd8](https://github.com/Libai-88/maharness/commit/7fe1bd832ca323d20caf013618fb53f10043a1c6))
* **chat): 恢复语义写进基础运行时提示；docs(plan:** organization_* 审计结论为保留不 drop ([4e45f43](https://github.com/Libai-88/maharness/commit/4e45f434dd9e3bc0dfcf17bc1e47d9f5f416ad3b))
* **chat:** add freehand harness profile and longer shell timeout ([df25b76](https://github.com/Libai-88/maharness/commit/df25b76ac05ba5a0f58b33a95c4c2c5338948246))
* **chat:** add repeated tool-call breaker and stability baseline ([0d0bb4a](https://github.com/Libai-88/maharness/commit/0d0bb4aa4a291cb9f669597e27da0e2ce572908e))
* close Wave 4.1 P0 browser, MCP policy and dependency gaps ([ae4e49f](https://github.com/Libai-88/maharness/commit/ae4e49f7e430ce081ac4470bc83b61b9d21efe8a))
* **config:** 第二轮减法 P0，收敛设置页入口与详情 ([5aab01d](https://github.com/Libai-88/maharness/commit/5aab01d7a88c75072f2be842d3d23429ef4351aa))
* **config:** 第二轮减法 P1，折叠备用线路与时区并归口缓存策略 ([9bd381e](https://github.com/Libai-88/maharness/commit/9bd381e4ac489e50746b4e8d30a696da8e8c7a56))
* **config:** 配置减法 P0-P4，模型卡与设置页开箱即用 ([82eca5c](https://github.com/Libai-88/maharness/commit/82eca5c974f6a5587231f8cfd1b82816ce29c2e0))
* **db:** close session cleanup and schedule maintenance ([19c415f](https://github.com/Libai-88/maharness/commit/19c415ff0614b5dc510cf2c0f247cd63ef7f0130))
* **db:** maintain storage and page long sessions ([df5a201](https://github.com/Libai-88/maharness/commit/df5a201fe36c6784997c3a868338b55fdacf3d25))
* **engineering:** 自动语义化发版、安全回滚与持续监控工程体系 ([50d0a19](https://github.com/Libai-88/maharness/commit/50d0a1960cf500bed165c1ceeb6e1785ec4e1a40))
* **eval:** close freehand A/B gaps and recover shell failures ([5c0cda8](https://github.com/Libai-88/maharness/commit/5c0cda886f84fac8a7c06dc94447eb07ec8528dd))
* **eval:** SkillOpt-lite 种子技能训练闭环，提升门与 held-out 防回退 ([81dddb5](https://github.com/Libai-88/maharness/commit/81dddb55bafdf7164c55173b4a3f9ac66a17afb7))
* **eval:** 任务包化 8 题与失败归因，报告升级 schema 2 ([088a182](https://github.com/Libai-88/maharness/commit/088a1823aba7f7642a74637abb31c92661d456c9))
* **eval:** 工具循环评测 eval:loop 与首轮矩阵结果 ([a8f51fc](https://github.com/Libai-88/maharness/commit/a8f51fce3bd28cb08908f7c313556a8afbad01e1))
* **eval:** 超长上下文题与 meter/history_edit 开关，修复中断轮询卡死 ([51ca223](https://github.com/Libai-88/maharness/commit/51ca223d5ec8ea5c05a4b226b1ba3cf8fe011705))
* **evidence:** 交付证据包、风险画像与运行检查器摘要 ([17dbbbd](https://github.com/Libai-88/maharness/commit/17dbbbd3c0100ba8996b45372455b969cf0535c9))
* **experience:** deep-reference evidence packs in review and surface automation risk hints ([4f977ed](https://github.com/Libai-88/maharness/commit/4f977ed057d3763336a9b8bdb8d3ac0d83627f61))
* **files:** add per-turn workspace snapshot and safe rewind ([5d0b869](https://github.com/Libai-88/maharness/commit/5d0b86910b5d648476a8d83e65d8b3826b00b44d))
* **files:** harden rewind revalidation and snapshot lifecycle ([e9e4004](https://github.com/Libai-88/maharness/commit/e9e40047399f47756d184d0348d2f4b4cf9249a4))
* **files:** merge rewind candidates with bounded concurrency ([5e6e31b](https://github.com/Libai-88/maharness/commit/5e6e31b8a269fe1443d20228227b70c404d2a73f))
* **files:** merge user edits and harden snapshot lifecycle ([4e8883c](https://github.com/Libai-88/maharness/commit/4e8883ce5005727022f524813178929fca15b3f2))
* **files:** reuse manifest indexes and cool snapshot maintenance ([713fefe](https://github.com/Libai-88/maharness/commit/713fefede25b6740145f0b6be6e3b7ec39e7e8de))
* **files:** reuse rewind plans and stop staging early ([1d061e0](https://github.com/Libai-88/maharness/commit/1d061e0a45439ce68059dc0e8a78dbf1505d141d))
* **framework:** 完成 P3 模块归属与 P4 统一验收回放 ([3c983e9](https://github.com/Libai-88/maharness/commit/3c983e97e24bd5b6f4ab4dcfd7715f0a70092c34))
* **freehand:** add configurable shell timeout and mcp auto-restart ([ca61d9d](https://github.com/Libai-88/maharness/commit/ca61d9d73960a166509e0fc85b56ea0284686587))
* **freehand:** align overflow fallback, terminal cleaning and lazy recall ([90f892d](https://github.com/Libai-88/maharness/commit/90f892d265c742c203cc6377b4a35ce5dcde7528))
* **freehand:** carry previous run transcript into next run ([71bba52](https://github.com/Libai-88/maharness/commit/71bba52e39d51df517b035bbda728564fb1da29e))
* **freehand:** make history editing replaceable and restorable ([a992059](https://github.com/Libai-88/maharness/commit/a992059caf9a21d7e98e2c612bfc0f6e7a7bf51d))
* **genui:** add resident experiment switch and unify component whitelist ([aa0296a](https://github.com/Libai-88/maharness/commit/aa0296a3691f0cd61ec8f33405acbe6d15811080))
* **genui:** persist and replay interactive tool results ([ff0aadf](https://github.com/Libai-88/maharness/commit/ff0aadfaec5a9a05c8e140b78042a2338346931b))
* land agent OS reset and lean framework cleanup ([#3](https://github.com/Libai-88/maharness/issues/3)) ([9ef0b24](https://github.com/Libai-88/maharness/commit/9ef0b24a1db752c7b73d619323c209629c517e8e))
* **mcp:** add loopback bridge with per-turn credentials, revocation, and depth limits ([df97c5b](https://github.com/Libai-88/maharness/commit/df97c5bc6d2409e85a0e4f0acdc3edfb37b076e4))
* **persona:** activate professional rules on demand ([8c336ac](https://github.com/Libai-88/maharness/commit/8c336ac54c1219f02f6b9561f08937b1a5598f46))
* **projection:** 单写者 Turn 投影、位置游标与会话读栅栏 ([6b4a953](https://github.com/Libai-88/maharness/commit/6b4a95387c058cc774445a7140a0d79b44d36769))
* **rules:** filter effective persona by run activation ([55c9562](https://github.com/Libai-88/maharness/commit/55c9562e6638ae464d5bbc4669097a9235f9f865))
* **runtime:** inject tool-scoped context after catalog changes ([75c8b4b](https://github.com/Libai-88/maharness/commit/75c8b4b4b0a3d25a426f6b0aa37bd78365370097))
* **run:** wire freehand profile into production server ([7c9ad70](https://github.com/Libai-88/maharness/commit/7c9ad70cf0ae9de14fa8ed63c23a8ea8f0565dbb))
* **sdk:** add typed approval callbacks, CLI budgets/max-turns, and shared protocol fixture ([3739d27](https://github.com/Libai-88/maharness/commit/3739d27f0705d81a46b25b6cc31c6d30ebd24fad))
* **sdk:** 能力握手、Headless CLI 与 TS SDK 最小闭环 ([a40375e](https://github.com/Libai-88/maharness/commit/a40375e9a4f290c4910c03064a46c7f5e00bfd0d))
* **search:** add session full-text search ([408e173](https://github.com/Libai-88/maharness/commit/408e17323fa0aa14613a57d150408ca4760b8e2e))
* **search:** keep result context and keyboard flow ([bfa9c5c](https://github.com/Libai-88/maharness/commit/bfa9c5caa36f04c674198a842d7c768c8d84a7fc))
* **search:** match multi-term queries with AND ([10219bf](https://github.com/Libai-88/maharness/commit/10219bf560e14c295dab4a0885f190e517e20e76))
* **search:** scope results and version the FTS index ([c3ecf4b](https://github.com/Libai-88/maharness/commit/c3ecf4b6a21cb11ca0807546bef63bffb77567ae))
* **server:** enforce workspace integrity and bound skills import ([bfa0137](https://github.com/Libai-88/maharness/commit/bfa0137658f9abd7ef261cb6bb1ba0bdd379ae3a))
* **sessions:** add stable cursor pagination ([3d9fcad](https://github.com/Libai-88/maharness/commit/3d9fcad9b0f89b2050e9fc9d297e49597fe3a874))
* **skills:** integrate ModelScope skills market and fix builtin skill audit findings ([c575786](https://github.com/Libai-88/maharness/commit/c57578671d7c96ca378f9f5a7e25c5838532838a))
* **subagent:** add local engine adapter runtime, scheduler, and settings UI ([cb504cb](https://github.com/Libai-88/maharness/commit/cb504cbff8289e7e0ba55a36fc3061b51bdd93bd))
* **subagent:** isolate external write tasks in git worktrees and feed evidence packs ([6861360](https://github.com/Libai-88/maharness/commit/68613607521f4a16dc034219e320d2d1f31bdb1c))
* **subagent:** 外部 Agent JSONL 只读适配器与默认关闭注册 ([6a4332c](https://github.com/Libai-88/maharness/commit/6a4332c222e211ad80a222501f2d4c548c542d9a))
* **ui): 文件/设置/自动化/运行记录页收口；test(chat:** 锁住基础提示的恢复语义 ([8ecec02](https://github.com/Libai-88/maharness/commit/8ecec02268a75fdb3f5b6aa121850516cc18a1b1))
* **ui:** add app and view error boundaries ([81a945a](https://github.com/Libai-88/maharness/commit/81a945a9ce29c09372b12efd9cac1b1df23e7ef7))
* **ui:** add restrained motion system across core pages ([714cbd4](https://github.com/Libai-88/maharness/commit/714cbd484bd9e4fb47ecc4dd14765ea82967d994))
* **ui:** add run inspector summary ([7fa7bfc](https://github.com/Libai-88/maharness/commit/7fa7bfc658908a21c49b3f4d1c786da69eef32cb))
* **ui:** add session cards and coding workspace panel ([bfb767d](https://github.com/Libai-88/maharness/commit/bfb767d3a9946557784df930286689abb983349b))
* **ui:** bound api requests with readable timeout semantics ([96926ec](https://github.com/Libai-88/maharness/commit/96926ec9c598b321586bdd70f71cef74a881ec99))
* **ui:** expose freehand harness profile ([0139970](https://github.com/Libai-88/maharness/commit/013997060eb9292ad1089ef8031be2d7141887fc))
* **ui:** refresh pending approvals in inspector ([5be7462](https://github.com/Libai-88/maharness/commit/5be74623a7977a83a16360c57a3613bcf4efa70e))
* **ui:** show pending approvals in run inspector ([8cf285e](https://github.com/Libai-88/maharness/commit/8cf285e7c41cf43a7e60241b3e93c002af73f929))
* **ui:** show run harness profile in inspector ([a93a4cf](https://github.com/Libai-88/maharness/commit/a93a4cf6828dab129c397c84c288d341b2b054d6))
* **ui:** show run lineage in inspector ([88f608b](https://github.com/Libai-88/maharness/commit/88f608b2661f6c6582ac06d23bacb02853b755af))
* **ui:** surface rule resolution in run inspector ([db5e2b2](https://github.com/Libai-88/maharness/commit/db5e2b2568dad3565e8c40dd752e7803bd042a68))
* **ui:** unify workspace naming and paginate session sidebar ([e5bb4ca](https://github.com/Libai-88/maharness/commit/e5bb4cacb9d15b8a1dee16a031a32968948566dd))
* **ui:** 优化长会话运行体验（过程折叠/排队补充/目录落点） ([96a9368](https://github.com/Libai-88/maharness/commit/96a93680e2755eb73ee03fc5484459992af309d1))
* **ui:** 会话页清稿视觉重构并联动值班头像 ([54ccb32](https://github.com/Libai-88/maharness/commit/54ccb32a0be3d8839d77e5471165198c556dc624))
* **ui:** 共享三板块定制——引文笺、插件舱、分卷签/检验单/权限闸板 ([55886f4](https://github.com/Libai-88/maharness/commit/55886f446eff21d917c5ce3d5f0490ecdcb6d8f4))
* **ui:** 助手消息头、思考折叠与运行卡收口 ([d8e88d6](https://github.com/Libai-88/maharness/commit/d8e88d646d7a1013385b365e5bdf4abce74747b9))
* **ui:** 品牌字标改为矢量路径 ([92d8b32](https://github.com/Libai-88/maharness/commit/92d8b32fe2e8adc45b89802c9e06a0ce0f00fa9f))
* **ui:** 增加手写品牌字标 ([6fde84d](https://github.com/Libai-88/maharness/commit/6fde84d9f4700d0262a701db92152f65cf8bce2f))
* **ui:** 完整办公工作台页「工位台」视觉与视图重构 ([6bd52e8](https://github.com/Libai-88/maharness/commit/6bd52e81e3a17de283ac8db49412281af6763b17))
* **ui:** 左侧栏「目录脊」视觉重构（针脚脊线 / 切签 / 页码列时间 / 页签凸起） ([fc7c872](https://github.com/Libai-88/maharness/commit/fc7c87298e634b5ab3090e6cf2cd85267e955945))
* **ui:** 待办/工作台页精修与原生文件选择器统一 ([184cc9e](https://github.com/Libai-88/maharness/commit/184cc9ea76fee6a717cb245fc5c9049c4e8837c9))
* **ui:** 待办插件页「待办手账」手账纸面与事项行重构 ([9c27bd1](https://github.com/Libai-88/maharness/commit/9c27bd11ba88a6d0a3914e1846d7f6e425d1f882))
* **ui:** 思考过程胶囊化、运行卡片改玻璃卡片 ([8fad1ee](https://github.com/Libai-88/maharness/commit/8fad1ee10f6e28f424733c2ba0f17ff199831880))
* **ui:** 技能系统页「技能书阁」书脊目录与开卷抽屉重构 ([3fd2740](https://github.com/Libai-88/maharness/commit/3fd2740f8ef38c78c2cfe371dd3fecc03532bdb3))
* **ui:** 插件管理页「扩展工具墙」工具墙视觉重构 ([1f13145](https://github.com/Libai-88/maharness/commit/1f13145f7d60f6ec20f39b1617386099325d76b4))
* **ui:** 插件管理页标题层级 ([f462885](https://github.com/Libai-88/maharness/commit/f4628859c63129703211f712a465af2060cffd47))
* **ui:** 暖纸圆润 + 墨色玻璃双主题首轮刷新 ([e2de41d](https://github.com/Libai-88/maharness/commit/e2de41df478d4d9e53b55bb52bc69dbf458a78f0))
* **ui:** 统一日期分隔、表头、徽标与文件树行样式 ([d53c952](https://github.com/Libai-88/maharness/commit/d53c952a603ab11825ff07b82dfbfb83a176d315))
* **ui:** 缓存与成本页「算力账房」账页视觉重构 ([43a956f](https://github.com/Libai-88/maharness/commit/43a956f11e9d6543bd4f6915628ce33b3440e960))
* **ui:** 设置页工作间视觉重构与分类索引 ([dc6bfde](https://github.com/Libai-88/maharness/commit/dc6bfdeb5c0e36adda19c00d445436c50e5e05a0))
* **ui:** 输入区键位提示与模型/费用控件精修 ([76f6d5f](https://github.com/Libai-88/maharness/commit/76f6d5f27424e2339af6d13b05567eab343ffdd3))
* **ui:** 输入区附件入口与已选附件改胶囊 ([42b3309](https://github.com/Libai-88/maharness/commit/42b330994934ad578afbdebab32f3888ed2e1ca7))
* **ui:** 运行卡跨页统一与侧栏会话卡收口 ([ed772a2](https://github.com/Libai-88/maharness/commit/ed772a26745141ce500e76317aecb709adb5c74d))
* **ui:** 运行记录页「运行检修台」主从检修台视觉重构 ([afe3220](https://github.com/Libai-88/maharness/commit/afe32204177821657835b1dec6ad347477ed763e))
* **ui:** 运行轨迹面板改为「走纸带」，拆纯函数与步骤行子组件 ([866eeef](https://github.com/Libai-88/maharness/commit/866eeef77856b4147f4a7c2c42ab59dda038943d))
* **ui:** 重做空会话首屏 ([fa05544](https://github.com/Libai-88/maharness/commit/fa0554463aebcd68f88fe28057cfec3b79a9814e))
* **ui:** 重构工作台为「今日案头」页面 ([e84b154](https://github.com/Libai-88/maharness/commit/e84b154d97dab5551824f66d0e8681c41f2140a2))
* **ui:** 重构文件页为「资料阅览台」 ([cca97fe](https://github.com/Libai-88/maharness/commit/cca97fee6b791cd367e8e065cbe414866f2e588a))
* **ui:** 重构自动化页为「值守时刻表」 ([71d56fa](https://github.com/Libai-88/maharness/commit/71d56fa32e682659f0daf2f971cbf0b8ec0aa763))
* **workspace:** stabilize project identity and restore quality gates ([85ca478](https://github.com/Libai-88/maharness/commit/85ca47853415ab6eb79e6c93aea56c3cb172ff83))
* 强化内置工具 AI 易用性与稳定性（present_view/参数校验/usage 发现） ([1140b1e](https://github.com/Libai-88/maharness/commit/1140b1e89cc3db02a3356f5a2ec331e3df76241d))

### Fixed

* **agent:** align readonly handoff tool surface ([fbfccb4](https://github.com/Libai-88/maharness/commit/fbfccb4d83b8d0aa14e954a31a2486f885fa2b14))
* **agent:** 修复真实验收暴露的审批与文件写入问题并补齐五领域验收 ([11c3ca3](https://github.com/Libai-88/maharness/commit/11c3ca37aa22a89d90b089440aa48745fd0eff01))
* **agent:** 最后一次可用调用不下发工具，终态由结构保证 ([f9e6b26](https://github.com/Libai-88/maharness/commit/f9e6b264938260511c947e4a12203f42417e3487))
* **agent:** 收尾 full 插件依赖与风险提示 ([e4b1e85](https://github.com/Libai-88/maharness/commit/e4b1e855cbf047f087adfa9966333d7b466c8d37))
* **approvals:** attribute inline run approvals ([6035045](https://github.com/Libai-88/maharness/commit/60350454d5e3c6a38c015b36a8ad6060b22141bd))
* **approvals:** preserve run ownership on streamed approvals ([e73e6a5](https://github.com/Libai-88/maharness/commit/e73e6a51cbfa9ce64bfd13930a8e37b141e876a8))
* **approvals:** 先校验凭据再判断过期，避免向错值持有人在语义上泄露挂起状态 ([9e2ef5e](https://github.com/Libai-88/maharness/commit/9e2ef5ec5bce4ee8a3b2fb6a2b6b24b9a1a8bb31))
* **boundary:** route loopback MCP through host adapter and gate server boundary ([8a66bb6](https://github.com/Libai-88/maharness/commit/8a66bb627aac1f127b2c2f71ae8a3c1c3f50e16d))
* **cache:** L1 写入 embedding 失败时降级为文本条目，避免未处理拒绝与整条丢失 ([a2b31d5](https://github.com/Libai-88/maharness/commit/a2b31d5b133c8c36c00b0e9d90fcf56d63a85ecc))
* **cache:** L1 条目键纳入会话 scope，全局与会话答案并存不互相覆盖 ([9b6bf77](https://github.com/Libai-88/maharness/commit/9b6bf77bdc3bef4f3ed5d27921d7426f253e234c))
* **cache:** 先过滤动作类别再选最高分，避免异类高分条目遮蔽可命中语义条目 ([9a842e6](https://github.com/Libai-88/maharness/commit/9a842e6d80b3f767176950a7dd54c1361f2f7d20))
* **cache:** 加载与热更新统一遵守 L1/L2 容量上限 ([9e47de7](https://github.com/Libai-88/maharness/commit/9e47de72433186387731ccc2343244296110bfa3))
* **cache:** 向量路径命中后同步刷新 L1 LRU 位置 ([1d1f402](https://github.com/Libai-88/maharness/commit/1d1f402026b720fb3da805b88c2d79ade2b05957))
* **cache:** 第二轮质量审查修复租户持久化、真实成本与请求提示 ([743b2cb](https://github.com/Libai-88/maharness/commit/743b2cbacd269a2600060ab1e18ad4d074fc0bac))
* **cache:** 防抖落盘定时器 unref，不再拖住进程退出 ([e268dbb](https://github.com/Libai-88/maharness/commit/e268dbb19da0ce5b2dbecf8dd57d44b0ff33ac78))
* **chat:** drop blank persona messages before model calls ([3438787](https://github.com/Libai-88/maharness/commit/34387879a2cad1712572d26ae436f378f40d614b))
* **chat:** use template literal in result tool error ([eedcc50](https://github.com/Libai-88/maharness/commit/eedcc50802c1a465d9c15f98af0720ebc545884f))
* **ci:** defer blob URL revoke and scope E2E workflow to smoke ([6cb3eb3](https://github.com/Libai-88/maharness/commit/6cb3eb3b6ab230006ef5a553279c9046edf43445))
* **core:** 简化 present_view 常驻开关判定 ([b6483bd](https://github.com/Libai-88/maharness/commit/b6483bdf6d1faec2072a2e0119a67e8597db0bb2))
* **document:** deepen safe Word review and targeted patching ([46b4deb](https://github.com/Libai-88/maharness/commit/46b4debce05742527754376b7332472838d8a1df))
* **engineering:** CI 先安装发布工具链依赖并改为 lockfile 生成 SBOM ([076c683](https://github.com/Libai-88/maharness/commit/076c683218c22c632a7d71ed1e4c4cc6581c574f))
* **eval:** cache-correctness 补契约原文并对齐 rubric ([ed5e564](https://github.com/Libai-88/maharness/commit/ed5e564bd0ed7e50b8abfbd2163a0eb0aa6a5a51))
* **eval:** ground the tool-contract case and add a persona-injected run mode ([147fb22](https://github.com/Libai-88/maharness/commit/147fb22bd27faaf07feac2ec9646bc9ee99384ab))
* **eval:** make the live gauges honest - longer answers, judge retry, 180s timeout, truncation flag ([4f7fd0e](https://github.com/Libai-88/maharness/commit/4f7fd0e01d5926b9064dc5ac0e42cfbbbfccda2b))
* **eval:** retry once on an empty candidate answer so routing noise is not scored as a wrong answer ([0b295ae](https://github.com/Libai-88/maharness/commit/0b295aee4511c002998cf6b83664ddf3476afa99))
* **eval:** 单目标矩阵不得标为可比 ([28782f0](https://github.com/Libai-88/maharness/commit/28782f0a8d8385c1ea65ed2875128dc38d209425))
* **eval:** 在报告失败明细中显示 gateway runError ([0f43742](https://github.com/Libai-88/maharness/commit/0f43742415f8eb67481cd668b17ad08b4ceac7ce))
* **eval:** 把任务 deadline 归因为 gauge ([04954bd](https://github.com/Libai-88/maharness/commit/04954bd469c020d3af131a2a305021b5c7333736))
* **events:** SSE 背压时推进已写事件游标，避免 drain 重放重复事件 ([c7bed8b](https://github.com/Libai-88/maharness/commit/c7bed8b5f1ea1c66c86ce045711ae6be6d5a0521))
* **files:** preserve case-only renames during workspace rewind ([9d2cb9d](https://github.com/Libai-88/maharness/commit/9d2cb9d45201937d0cd06a5c42c5368111467ea7))
* harden file workflows and generative UI replay ([fcd536d](https://github.com/Libai-88/maharness/commit/fcd536d2546efc0bad9982b330f48260d8eea782))
* improve project workspace isolation and skills ([2507c24](https://github.com/Libai-88/maharness/commit/2507c241bebf5bbc6410e367f64538c160f9e7d9))
* **kernel:** bound trace parent resolution by depth and filter archives before limit ([bc72fdb](https://github.com/Libai-88/maharness/commit/bc72fdb8d125d45d268cadecbe902da6f7d7b0d8))
* **kernel:** close createConnection and Socket.prototype.connect bypasses ([9e7245d](https://github.com/Libai-88/maharness/commit/9e7245d912b5c6faaa0f0158ee150dd1d3099ad8))
* **kernel:** cover enumeration and metadata entries in fs guard ([69abdf6](https://github.com/Libai-88/maharness/commit/69abdf6c75597827a0229b382c5eafe7f30cba1c))
* **kernel:** flush task profile on shutdown ([4dc8a43](https://github.com/Libai-88/maharness/commit/4dc8a43d54466ec81d78df1c6bc53132f822b197))
* **kernel:** harden restart, dispatch and shutdown invariants ([7d7f013](https://github.com/Libai-88/maharness/commit/7d7f013f6c2abe969b5b427a024812b4e143f1cc))
* **kernel:** reject invalid acceptance regexes and symlink escapes ([8efc080](https://github.com/Libai-88/maharness/commit/8efc0801e83a511e52125b05cf7985ab192eeaf3))
* **kernel:** reject invalid policy argPattern at load time ([e3a1402](https://github.com/Libai-88/maharness/commit/e3a1402f1b1da08dbe241a27c1854abd50146be1))
* **kernel:** reject non-finite numbers at budget and schema boundaries ([88eeab9](https://github.com/Libai-88/maharness/commit/88eeab909f729d2b1e22e7c3387f7ba2d8373aa8))
* **kernel:** reject non-finite persisted counters and manifest limits ([1d2bb15](https://github.com/Libai-88/maharness/commit/1d2bb15202fe7f7559cfee8f29c134bf4c09e066))
* **kernel:** surface recursion-depth storm errors from emitAsync ([6139852](https://github.com/Libai-88/maharness/commit/61398523d5b3d062c7b4367d1af4dd12e0a4a630))
* **mcp:** reuse kernel address checks and close the teredo gap ([62f1c6e](https://github.com/Libai-88/maharness/commit/62f1c6e3a3299e255e001b45950b765b3607a5a0))
* **parallel:** keep tool contract metadata inline ([2c8c57b](https://github.com/Libai-88/maharness/commit/2c8c57b646928838c62bf2c5acaa79256b3a1348))
* **provider:** SSE 流结束时 flush 解码器并解析无尾随换行的末尾事件 ([c108d05](https://github.com/Libai-88/maharness/commit/c108d055cf402dd21e99dd0f9a9227773e21d17d))
* **provider:** 工具探测结果接入运行时工具面 ([903c836](https://github.com/Libai-88/maharness/commit/903c836d9707331e5297892835e54c6dc9cb7ff2))
* **run:** 完全访问退出计划模式延后到创建事务，校验失败不产生会话副作用 ([673bb02](https://github.com/Libai-88/maharness/commit/673bb02387c5145c3316cb5294eb4b6312964481))
* **run:** 恢复后只剩一轮时强制收尾，避免 max-turns 伪装成失败 ([71b20d7](https://github.com/Libai-88/maharness/commit/71b20d7741110cb1f0aafcacd6e3f26e23514879))
* **run:** 被迫收尾不再伪装完成，按 interrupted 保留续跑 ([ff9641d](https://github.com/Libai-88/maharness/commit/ff9641dad99ee14b8d51cbb55baed19a75b1b10f))
* **sdk:** SSE 读取在流结束 flush 解码器并响应 AbortSignal 取消 ([f4f4d5a](https://github.com/Libai-88/maharness/commit/f4f4d5a21c77dcbd436c892a4b40e8b2a6adbd58))
* **server:** isolate instance maintenance and lifecycle ([8c95ad9](https://github.com/Libai-88/maharness/commit/8c95ad9795694b5c357d7122b4a5dcb66e620156))
* **server:** 已发送响应头后出错交回 Express 终止连接，避免请求悬挂 ([dad8fcc](https://github.com/Libai-88/maharness/commit/dad8fcc1670180a8aeee15c964e7b3bc1a5239c5))
* **server:** 校验模型画像数值字段 ([132b481](https://github.com/Libai-88/maharness/commit/132b4810f0ef2348448c7296e0448710ff4178c2))
* **sessions:** scope project pagination by workspace id ([1757bc2](https://github.com/Libai-88/maharness/commit/1757bc2f08419271137fdd587e6cfebdb29a5541))
* **tools:** 父路径是文件时写入返回可恢复错误，不再中断 run ([1531ebd](https://github.com/Libai-88/maharness/commit/1531ebdbaeceb1267e89bd5070657f4ed8bc4f09))
* **ui:** backfill project sessions when opening a session ([468d622](https://github.com/Libai-88/maharness/commit/468d622b241c41b0200e491cb6255fef4f18cca8))
* **ui:** honor radix switch checked state ([c70cf0c](https://github.com/Libai-88/maharness/commit/c70cf0cf6172b7ef0978892594741530f454dac9))
* **ui:** ignore stale project session responses ([af6111a](https://github.com/Libai-88/maharness/commit/af6111a74259c7ac387bf8a44c57d04e1a8d25d2))
* **ui:** load the hydrated project scope on first paint ([0ddf26b](https://github.com/Libai-88/maharness/commit/0ddf26bc43dddbb406a538d69f675bb2140a931c))
* **ui:** reuse idempotency key when retrying a failed send ([7da091d](https://github.com/Libai-88/maharness/commit/7da091d7fc937c36308d45cfdfb886d7d75e10f8))
* **ui:** 保留原始换行避免 CRLF 跨块切分丢失 SSE 帧边界 ([aae3980](https://github.com/Libai-88/maharness/commit/aae39802b08964493d5313fffc5828d7f4c2de09))
* **ui:** 修复工作台产物下载并清理 lint 规则错误 ([7509da7](https://github.com/Libai-88/maharness/commit/7509da710b4b4f4a16d2a81e0970b4b956fda306))
* **ui:** 工具能力未探测时明确标成未验证 ([5e5aa2c](https://github.com/Libai-88/maharness/commit/5e5aa2ce5daa96e3fda47919e64329adbae5e1e8))
* **ui:** 目录跳转同步选中态并收紧 genui 回归定位 ([9f157c5](https://github.com/Libai-88/maharness/commit/9f157c5478006958a401f84d1d1a891aaff4b165))
* **ui:** 统一会话视图重置并修正欢迎态命令发送 ([8494942](https://github.com/Libai-88/maharness/commit/849494208ce326df2de12c1ca678682d51607c23))
* **ui:** 让品牌字标更有笔势 ([4a6b7d6](https://github.com/Libai-88/maharness/commit/4a6b7d60d64aa9028949e09c04a1cf0218b5cc99))
* **ui:** 防止快速切换模型时旧响应覆盖新选择 ([129bb1c](https://github.com/Libai-88/maharness/commit/129bb1c5c5186e9af5a9eb8d1a63913a82b9b09d))
* 会话模型失效时回退到可用模型 ([ce6ef6c](https://github.com/Libai-88/maharness/commit/ce6ef6cab7d15b6f90fb487bb5e66c23c0035090))
* 修复 /model 命令的供应商落库与执行 ([42a9804](https://github.com/Libai-88/maharness/commit/42a98040038f8b97a3089732aebf7157c9af5bb0))
* 修复模型配置保存、拉取与会话切换 ([966410a](https://github.com/Libai-88/maharness/commit/966410a9f9ef609c191e5f3fd54d086322f5727c))
* 修复模型配置保存、拉取与会话切换 ([#4](https://github.com/Libai-88/maharness/issues/4)) ([c002445](https://github.com/Libai-88/maharness/commit/c002445367c18f64e75ccb20029a8ccf2b489869))
* 允许欢迎态执行斜杠命令 ([afdcb5c](https://github.com/Libai-88/maharness/commit/afdcb5c71a43a0d8f4d8b4fd3e4f41e57ed81c84))
* 同步会话模型切换的本地状态 ([fa35cc2](https://github.com/Libai-88/maharness/commit/fa35cc2352c2c305786eddc5e0de5853d5f4f614))
* 同步命令与会话本地状态 ([fee40c9](https://github.com/Libai-88/maharness/commit/fee40c9aac4d177919cbe2b360d572a519fa5adb))
* 支持 /model 切换非默认模型 ([2cd4a02](https://github.com/Libai-88/maharness/commit/2cd4a02a6e4ab32c08f76f8581c2f0c69c2c4c37))
* 校验 Provider 与模型画像价格 ([37a987c](https://github.com/Libai-88/maharness/commit/37a987c7c62016a711141a91ad52377f9c26368f))
* 补齐命令结果的 roleReset 类型 ([0613742](https://github.com/Libai-88/maharness/commit/0613742b437b84a025c2cd6db85fb0c7546359ef))
* 避免斜杠命令候选收窄后索引越界 ([68efcbf](https://github.com/Libai-88/maharness/commit/68efcbfdbc1ab233b482872a41b2c36e5fa81a87))

### Performance

* **approvals:** 审批列表按唯一会话校验租户，消除全量会话扫描 ([d2d0f07](https://github.com/Libai-88/maharness/commit/d2d0f07a52398e28feb0214b7c909762fda6df92))
* **db:** index workspace-scoped session pagination ([e91b336](https://github.com/Libai-88/maharness/commit/e91b336e7585defa0687357b8951ea3d9d575cbc))
* **maintenance:** 数据库维护快照只执行一次完整性检查 ([4b92eb9](https://github.com/Libai-88/maharness/commit/4b92eb904654965316e2548ec5d441ef0c25cfca))
* **run-events:** 同批审批事件复用一次挂起列表快照，避免逐事件全表扫描 ([cfe127d](https://github.com/Libai-88/maharness/commit/cfe127d26da13aa5ce64c753e27166e271c13d03))
* **run-store:** 工具产物落库预取一次既有记录，消除证据条目 N+1 扫描 ([6e61033](https://github.com/Libai-88/maharness/commit/6e61033edfaf0eb5c05c50cf6b655745e329f7d1))
* **run:** 复用活动任务查询并仅在配置费用上限时聚合租户费用 ([872391e](https://github.com/Libai-88/maharness/commit/872391e746ca1486cff72e89c6e33a2041bb8e33))
* **sessions:** 批量删除会话复用预编译语句并轻量校验租户归属 ([1d7b7de](https://github.com/Libai-88/maharness/commit/1d7b7dee7bbcce220c70567d2b7a998a162f5c81))
* **sessions:** 更新会话时只读会话行，省去无用的最后消息补水查询 ([80628b8](https://github.com/Libai-88/maharness/commit/80628b8bf819d3cd5ca04e6414e163b54cc381e7))

格式参考 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)；版本号与 `web-agent/package.json` 一致。

## [Unreleased] - 2026-12-12

质量门禁恢复 + 项目身份/工作区收口。数据库 schema 升到 20；`present_view` 默认仍按 P0 保持 0 常驻，新增 `present_view.resident` 实验开关。

### Added

- `sessions.workspace_id`（schema v19）作为稳定的项目身份；`workspace` 保留为兼容绝对路径。迁移按项目路径与团队 `.tenants` 子目录回填。
- schema v20：合并等价 `workspaces.path`（分隔符/尾斜杠/大小写）并迁走会话引用，再建唯一索引；删除仍有会话的工作区默认 409，`force=1` 解绑后删除。
- schema v21：新增项目会话分页索引 `idx_sessions_tenant_workspace_updated(tenant_id, workspace_id, updated_at DESC)`，项目分页先按租户+工作区过滤；“全部工作区”继续使用 `idx_sessions_tenant`。
- schema v22：新增 FTS5 会话搜索索引 `session_search`（标题 + 可见消息）与一次性回填标记；中文按逐字空格规范化后用 `unicode61` 短语检索，支持租户隔离和可选工作区过滤，默认排除归档会话。
- 工作区显示名统一：登记名优先，团队 `.tenants` 回退父目录名；UI 入口统一改称“工作区”，完整路径只作为 `title`。
- 技能扫描 LRU（默认 32 个工作区）与 realpath/大小写去重；技能列表、lock、read 统一使用团队租户工作区。
- 技能导入配额：默认 2000 文件 / 20MB，可用 `MAHARNESS_SKILL_IMPORT_MAX_FILES` / `_BYTES` 覆盖；支持取消，超限 413、取消 499。
- 会话列表分页：`GET /api/sessions` 支持稳定游标 `cursor`（空串为首屏）与旧 `limit`/`offset` 兼容，返回真实首屏 `total`、`nextCursor`、`hasMore`；`cursor` 与 `offset` 互斥。新增 `GET /api/sessions/:id`；UI 首屏 50 条并支持“加载更多会话”，切换工作区后分页只在该工作区内进行。首屏自动定位到项目、点击项目历史会话或快速连续切换工作区时都会补拉/只接受最后一次项目分页，旧项目的加载更多结果不会追加到新列表。
- 会话全文搜索：侧栏新增会话内容搜索框（250ms 防抖、两字起查），服务端合并标题与可见消息命中，返回会话级结果和命中片段；会话/消息更新、删除、清空与首次回填都会同步 FTS 索引。
- 会话分页查询计划回归：EXPLAIN QUERY PLAN 断言项目分页/计数命中 `idx_sessions_tenant_workspace_updated`，“全部工作区”命中 `idx_sessions_tenant`；首屏 total 为真实 COUNT，后续 cursor 页不重复计数。
- `present_view.resident` / `PRESENT_VIEW_RESIDENT=1` 常驻实验开关（默认关闭），用于同口径 A/B；默认发现式行为不变。
- 技能导入安全回归（根目录/内部 symlink、重名与大小写冲突、缺 `SKILL.md`、remote 模式、文件数/字节配额）与工作区切换持久化测试。
- `GET /api/skills?workspaceId=` 的合法/未知项目回归；`POST /api/sessions` 持久化 `workspaceId`。

### Changed

- UI 项目会话过滤从 `session.workspace === project.path` 改为优先 `workspaceId`，修复团队 `.tenants` 路径下项目视图为空。
- 文件/git 入口的 `requestWorkspace` 优先按 `workspaceId` 解析项目，项目目录移动后旧会话仍可用。
- `/api/workspaces/switch` 改为 `config.setPersistent`，重启后保持；`GET /api/workspaces` 的 current 比较在 Windows 上大小写不敏感。
- 单测/质量门禁恢复：Linux 专属根路径用例平台无关化；复盘 E2E 的 `/api/workspaces` mock 返回 `[]`；12 个复杂度恶化文件拆回基线；`requestWorkspace` 统一复检危险根。
- 危险根判定集中到 `server/workspace-path.ts`，补齐 `LOCALAPPDATA` / `APPDATA`；登记、切换、列表与文件入口均先 `realpath` 再评估，根部 junction/symlink 按真实目录判定。
- 会话侧栏不再全量查询：`use-session-pagination` 管理首屏/加载更多，`session-bootstrap` 处理空库建会话与深链接单条补取；`api.ts` 的 HTTP 凭据与分页请求拆到 `http.ts` / `session-page-api.ts`。

### Fixed

- `App.loadAll` 对 `/api/workspaces` 非数组响应归一化，避免 `ProjectPicker` 调 `.filter` 崩页。
- `requestWorkspace` 对 `session.workspace` / `project.path` / fallback 统一 `assessWorkspaceRoot`，修复前入库的危险会话走文件 API 返回 400。
- `biome check` 的 18 个 error 级格式问题；格式化造成的行数膨胀通过拆 `FolderPicker` / `ProjectPicker` / `StatsView` / `api.ts` 消化。

### Known

- GenUI 247 token 双轮发现率 11/60（18.3%），严格 9/60（15.0%），低于 40%；常驻 A/B 结果见 `evals/reports/genui-discovery/2026-12-12-resident-on-30case.json` 与 ADR。
- 审阅类两轮 0/10，待 P3“文件工具结果自带 review 视图”。
- 本轮复跑的选定 E2E 为 32/32；全量 67 条套件未重跑，`bubble-menu.spec.ts` 的 `download.path: canceled` 已在 HEAD `2507c24` 复现，属 Playwright 1.63 环境既存问题。
- 常驻 A/B：8/30 发现、6/30 严格（20%）、无效视图 1/8（12.5%），未达 ≥12/30 与 ≤10% 门槛；ADR 已 rejected，默认保持发现式。
- Linux 结论仍待 GitHub Actions 复核；本机 Windows 已通过 1,649 项单测、47 项 UI 单测、typecheck、lint、复杂度与 `db:verify`。

## [0.2.0] - 2026-11-21

破坏性架构与语义收敛版本。API schema 升到 2，数据库 schema 升到 16；插件 API 仍为 3.0.0。

### Added

- `server/host/` 宿主服务边界：`container.ts` 统一装配，`ports.ts` 定义路由可见的窄接口，`adapters/` 是 server 访问 core 的唯一入口。
- `server/services/` 领域目录：society、organization、experience 归入明确模块。
- 社会任务 `capabilitySource`（explicit / legacy_heuristic）与 `teamMode`（auto / solo / team）。
- 社会快照改为 `observations[]` 观察指标，每项带公式、分子分母、样本量与 quality。
- 评价标准新增 `review.providerId` / `review.model`，复盘可使用独立 reviewer。
- `evals/experience-v2.ts` 与 `npm run eval:experience:v2`：7 条真实工具事实样本，按裁决一致率、证据有效率、建议可用率验收。
- 不可变迁移：`server/migrations/` 下 SQL 文件 + `manifest.json` checksum，`schema_migrations` 审计表。
- `npm run db:export` / `db:upgrade` / `db:verify` 数据库维护命令。
- ADR 0002–0005：host service 边界、社会观察指标、数据库 v16、Experience Review v2。
- `plan/api-contract-v2.md`：API v2 破坏性变更清单。

### Changed

- `server/services/society/` 拆出 `snapshot.ts`、`experiments.ts`、`institutions.ts`、`types.ts`；`server/services/organization/` 拆出 `projections.ts`；`server/experience.ts` 拆出 `services/experience/{facts,shared}` 与 `experience-error.ts`。
- 数据库最低支持版本为 v15；v14 及以下 fail-closed，必须先导出或恢复备份。
- 社会任务创建要求显式 `requiredCapabilities` 与 `needsWrite`，缺失返回 `400 TASK_CAPABILITIES_REQUIRED`。
- 复盘预算按完整复盘所需调整：fast 8,000、focused 14,000、multi 16,000 token（原 3,800 / 9,200 / 11,500 会在 JSON 未闭合时截断）。
- 复盘输出上限可借用总预算余量（最高 8,192 token），总预算仍是硬上限。
- 复盘输出被截断时自动以加倍输出上限重试一次，仍受总预算与 Provider `maxOutput` 约束。
- 社会协作关系分只由人工复核事件写入；调度入队和任务完成不再批量赋值。
- 体验复盘建议的 `category` 兼容字符串与单元素数组两种输入。

### Removed

- `Store.MIGRATIONS` 与 `server/migration-lock.ts`，由不可变迁移 manifest 取代。
- `SocialHealth.score` / `scoreKind` / `weights` 与 UI 的 `/100` 社会健康展示。

### Fixed

- `jsonText(undefined)` 返回 `undefined` 导致证据索引构建崩溃（`.length` of undefined）。
- 证据索引在缺少验收/回答时不再抛错。
- 复盘建议因 `category` 为数组被静默丢弃。

## 0.1.0 之后、0.2.0 之前（历史记录）

> 以下条目已在 0.2.0 发布前落地，保留作历史记录；本节不是待发布清单，
> 新的未发布条目请写在 `[0.2.0]` 之上的独立小节。

### Added

- 数据库 schema 版本化迁移（`PRAGMA user_version`）+ 启动备份/完整性校验/自动恢复（API-04）。
- HTTP API schema v1 契约登记与运行时校验（API-01）。
- 插件 manifest API 兼容范围与能力权限声明（SEC-04 / PL-01）。
- 确定性 eval 门禁与质量率阈值（QA-03）。
- SSRF 连接 pinning（SEC-02）、SSE 生命周期审计与配额（SEC-03 / API-03）。
- 长任务取消传播审计面 `/api/ready resources`（LR-05）。
- Provider 诊断端点与多协议探测（MD-06）。
- 文件缓存外部变更指纹（CT-06）。
- 可访问性 axe-core 门禁（UX-05）。
- 从零开发环境文档 `web-agent/docs/DEVELOPMENT.md`（DX-01）。
- 版本/迁移/兼容策略 `plan/release-policy-v1.md`（DX-03）。
- 部署模式 local/trusted/remote 与启动安全自检（API-02）。
- Windows 运维手册：安装、升级、恢复、数据目录、密钥异常、remote 暴露前置与回滚（API-08）。
- 供应链策略文档 `plan/supply-chain-policy-v1.md`：npm/技能包/插件三类对象的哈希锚定、升级与回滚路径（SEC-07）。
- 插件 SDK 公共边界：core/plugins 源码统一从 `kernel/plugin-sdk` 导入，新增依赖边界测试与 `npm run check:boundaries` / `check:quality`。
- 体验复盘支持 reasoning 模型的输出预算：reasoning token 计入总预算，输出上限可使用总预算余量；`experience-live` 支持 `EVAL_REASONING=1`。

### Changed

- 对话、个人事项与自动化共用 Run 执行链，返工关联原工作单并保留历史交付。
- 工作台聚焦个人事务；独立 AI 社会页面提供角色、分支、交付和异常观察，以及补充要求、停止、恢复、审批与返工。
- 普通任务支持预算缺省与未知价格，显式预算仍然生效；基础观察工具直接可用，其他工具按任务与阶段加载。
- 清理过时的规划文档与历史评测报告目录，文档引用统一指向现行开发与验收入口；重新生成插件锁，恢复 workbench 源码完整性校验。
- `OrganizationService` / `SocietyService` 注入可测试时钟；角色选择权重进入制度版本；`society` 政策常量与校验、角色选择评分、社会观察指标分别拆到 `server/services/society/{policy,selection,health}.ts`，宿主服务装配集中到 `server/host/container.ts`，热点路径复用单个 `OrganizationService`。

### Fixed

- 完成状态核对有效答复、必交产物与契约验收，缺项和失败保留可检查的部分成果。
- 契约产物按父任务与角色权限收窄写入，执行时复检路径；暂停、重启和恢复复用已确认副作用。
- 工具结果采用 8,000 字符内联边界，模型输出与上下文预算统一，调用用量去重并保留未知费用。
- CI 的 golden 回归改用 `evals/replay-v2-baseline.json`，与本地 `eval:ci` 使用同一基线，修复旧基线造成的假回归。

### Security

- body-parser、proxy-addr、qs、undici 与 DOMPurify 的安全修复已纳入依赖锁（SEC-07）。当前生产依赖审计与发布门禁见 `web-agent/evals/acceptance/optimization-closeout/summary.json`。
- 生产依赖审计清零：`exceljs` 的 `uuid` 固定到 11.1.1，`pptxgenjs` 的 `image-size` 固定到 2.1.0；前端将 `shadcn` CLI 移入 devDependencies。`npm audit --omit=dev` 在前后端均报告 0 漏洞。

## [0.1.0]

### Added

- 初始发布：薄内核 + 插件化 Agent + 网页面板 + 轨迹观测。
