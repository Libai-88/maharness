# maharness

[![CI](https://github.com/Libai-88/maharness/actions/workflows/ci.yml/badge.svg?branch=maharness)](https://github.com/Libai-88/maharness/actions/workflows/ci.yml)
[![E2E](https://github.com/Libai-88/maharness/actions/workflows/e2e.yml/badge.svg?branch=maharness)](https://github.com/Libai-88/maharness/actions/workflows/e2e.yml)
[![Release](https://github.com/Libai-88/maharness/actions/workflows/release.yml/badge.svg?branch=maharness)](https://github.com/Libai-88/maharness/actions/workflows/release.yml)
[![CodeQL](https://github.com/Libai-88/maharness/actions/workflows/codeql.yml/badge.svg?branch=maharness)](https://github.com/Libai-88/maharness/actions/workflows/codeql.yml)
[![Nightly](https://github.com/Libai-88/maharness/actions/workflows/nightly.yml/badge.svg?branch=maharness)](https://github.com/Libai-88/maharness/actions/workflows/nightly.yml)

面向日常办公与学习的 AI 工作台，直接处理文件、资料和轻量自动化任务，并通过插件持续扩展。

底层保持 AI 原生 Agent 操作系统架构：**只放机制与契约 · 能力插件化 · 宿主服务显式化 · 全程可观测**。

**能力默认是插件，但内核、宿主服务与 UI 不是插件。** 内核只保留 Agent 运行所需的契约、跨插件机制与进程级状态；其余能力通过 core / plugins 提供，持久 Run/租户事实由 host service 持有。三者边界见 [框架宪章](web-agent/docs/FRAMEWORK-CHARTER.md)。

- 实现与使用文档：[web-agent/](web-agent/) · 当前版本 `0.13.0`（插件 API 3.0.0，数据库 schema 30）
- 工程体系（自动发版 / 回滚 / 监控 / 提交规范）：[docs/ENGINEERING.md](docs/ENGINEERING.md)
- 开发交接与验收状态：[HANDOFF.md](HANDOFF.md) · 功能成熟度路线图：[feature-maturity-roadmap-2026-12-27.md](plan/feature-maturity-roadmap-2026-12-27.md) · 更新日志：[CHANGELOG.md](CHANGELOG.md)
- 生成式 UI P2.1 进展：[进展备忘](plan/genui-p2.1-status-2026-12-10.md) · [路线](plan/generative-ui-v1.md) · [常驻 ADR](plan/genui-tool-surface-adr.md)
- 文件、Office 与学习工作流：[办公与学习工作台](web-agent/docs/WORKBENCH.md)
- 架构设计：[docs/ARCHITECTURE.md](web-agent/docs/ARCHITECTURE.md) · [框架宪章](web-agent/docs/FRAMEWORK-CHARTER.md)
- 已下线（历史设计，仅供追溯）：AI 劳动组织 / AI 社会运行层 · [验收证据](web-agent/docs/AI-SOCIETY-ACCEPTANCE.md)
- 学术智能体（ARS 技能包融合，上游零修改）：[docs/ARS-学术智能体融合.md](web-agent/docs/ARS-学术智能体融合.md)
