# 工程体系落地记录（2026-12-27）

## 目标

在「单机、本机、自包含 Agent Harness」边界之外不动产品语义，为持续迭代搭建完整 GitHub 开发工程体系：**AI 推送即门禁，版本自动发布，每次发布可追溯/可校验/可回滚，质量与安全可监控**。

## 选型与开源对标

| 能力 | 采用方案 | 对标/依据 |
| --- | --- | --- |
| 语义化版本与 Release Notes | semantic-release 25.0.9 + Conventional Commits + conventionalcommits preset | semantic-release 官方生态（commit-analyzer / release-notes-generator / changelog / exec / git / github） |
| 版本事实源同步 | `.release/sync-version.mjs`（package/lock/ui/README） | 单一事实来源，避免 tag/代码/文档漂移 |
| 发布门禁 | CI `workflow_run` 成功后才进入 Release | GitHub 官方推荐的门禁构建模式；跳过被更新提交超越的旧运行 |
| 发布资产 | 源码包（git archive）+ CI 同源 UI 包 + CycloneDX SBOM + RELEASE.json + SHA256SUMS | SLSA / CycloneDX / 标准 `sha256sum -c` |
| 构建来源证明 | `actions/attest-build-provenance@v4`（OIDC） | GitHub Artifact Attestations / SLSA Build Provenance |
| 安全回滚 | `rollback.yml` + `.release/rollback.mjs`，新增 `revert:` 提交并自动 patch 发布 | GitOps 保留历史回滚（不 force-push/不删 tag），保留自动化基础设施与 CHANGELOG |
| 静态安全 | CodeQL `javascript-typescript` + `security-extended` | GitHub CodeQL 官方默认查询集 |
| 依赖监控 | Dependabot（npm × 3 + GitHub Actions）+ 仓库安全告警 | GitHub 原生供应链监控 |
| 定时监控 | Nightly：全量回归 + 生产依赖 high/critical 审计 + Release 完整性/来源证明校验 | 失败自动留 Artifact 与 Summary |

## 落地内容

- `release.config.mjs`：分支 `maharness`，tag `v${version}`，版本规则 `feat -> minor`，`fix/perf/revert/security -> patch`，CHANGELOG 分组与中文标题兼容现有 `CHANGELOG.md`，自动提交 `chore(release): x.y.z [skip ci]`。
- `.release/`：独立 Node >=22.22.2 工具链（`package.json` + lockfile 锁定），含 `sync-version.mjs`、`build-release-assets.mjs`、`verify-release.mjs`、`rollback.mjs`、`lib/release-utils.mjs` 与 6 组 `node:test` 回归（本地全过，含真实 bare remote 回滚推送集成测试）。
- `.github/workflows/`：新增 `release.yml`、`rollback.yml`、`codeql.yml`、`nightly.yml`；更新 `ci.yml`（`workflow_dispatch`、权限最小化、发布工具自检、上传 CI UI 产物、超时保护）。
- `.github/dependabot.yml`：三处 npm + actions 分组配置保留；早先因 `exceljs -> unzipper` 传递依赖无修复路径导致 Dependabot 更新作业反复失败/取消并触发错误邮件，曾将各生态 `open-pull-requests-limit` 设为 `0`。2026-12-27 通过 overrides 修复三处清单全部已知漏洞并清零 `npm audit` 后，已改为每月分组、每生态 `open-pull-requests-limit: 1` 重开版本升级 PR。
- `docs/ENGINEERING.md`：分支/提交规范、发版/回滚/监控 SOP、验证命令与权限说明。
- 仓库设置：默认分支切到 `maharness`（定时工作流按默认分支识别）；Dependabot alerts 已开启，automated security updates 实测为关闭（`enabled=false`），文档已按实际状态同步；漏洞由 Dependabot alerts 与 Nightly 生产依赖 `npm audit` 兜底。

## 验证证据

- 工具链测试：`node --test .release/*.test.mjs` → 6/6 通过（版本同步、校验和篡改/缺失/多余/穿越检测、发布资产端到端、manifest 校验、rollback 提交信息/参数、rollback dry-run 与真实 bare remote 推送保留保护路径）。
- semantic-release 本地 dry-run：识别 450 个历史提交、下一版本 `0.3.0`（`refactor`/`docs` 在 release notes 中隐藏后复跑通过；在首次实际发布流程中复核）。
- SBOM 本地实测：`npm sbom --omit=dev --sbom-format=cyclonedx --package-lock-only` 在无 `node_modules` 的 lockfile 副本上输出合法 CycloneDX JSON（server 328 components），并在 server/UI 实装依赖树验证通过；`build-release-assets.mjs` 可递归定位 artifact 下载后的嵌套 UI 目录 `index.html`。
- 实机结果（2026-12-27）：`076c683` 的 CI `52088076015`、CodeQL `52088076003`、E2E `52088075995` 全部 success；Release `52090375281` success，已自动生成 tag `v0.3.0` 与 GitHub Release（资产：源码包 `maharness-0.3.0.tar.gz`、UI 包 `maharness-0.3.0-ui.tar.gz`、两份 CycloneDX SBOM、`RELEASE.json`、`SHA256SUMS`；Dependabot 更新作业失败日志确认为 `exceljs@4.4.0 requires unzipper@^0.10.11` 无升级路径）。
- 独立 Release 校验（2026-12-27 实测）：`node .release/verify-release.mjs --repo Libai-88/maharness --tag latest --verify-attestations` → 通过；`v0.3.0` commit `e5e8f39`（testedCommit `076c683`），5 个校验资产 SHA256SUMS 全量一致，5 个资产 SLSA 来源证明全部通过。
- 待复核：Nightly 尚未手动触发（可 `gh workflow run nightly.yml --ref maharness` 后用 `gh run list` 观察）；依赖漏洞修复提交与 Wave 4.4 推送后需复核 CI/Release 与 GitHub Dependabot alerts 清零。

## 已知边界与后续

- 仓库仍为公开仓库，不涉及私有源或 Docker；本体系不改变 maharness 单机边界。
- 若后续新增版本事实源，需同步修改 `sync-version.mjs` 与测试。
- 回滚保护 `.github/`、`.release/`、`release.config.mjs`、`CHANGELOG.md`，产品代码精确恢复到目标 tag；回滚后由 CI 绿灯自动发布 patch。