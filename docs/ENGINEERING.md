# maharness 工程体系：自动发版、可追溯、可回滚、可监控

本文件是仓库开发工程体系的唯一操作手册。目标：AI 在 `maharness` 分支持续迭代时，每次推送都经过统一门禁；满足版本规则就自动完成版本号、CHANGELOG、tag、GitHub Release 与可校验资产；任何一次发布都能追溯到提交、CI 运行、构建来源证明，并能用一条命令安全回滚。

## 1. 体系总览

```text
push / rollback dispatch
        │
        ▼
CI (ci.yml) ── 单元/安全/质量/契约/覆盖率/构建/全量 E2E/评测/生产依赖可启动
        │ workflow_run (conclusion == success, branch == maharness)
        ▼
Release (release.yml)
        ├─ semantic-release 计算版本 + 更新 CHANGELOG/版本文件 + 推送 chore(release) 提交与 tag
        ├─ 生成 GitHub Release；下载 CI 同源 UI 产物
        ├─ 生成资产：源码包 / UI 包 / CycloneDX SBOM / RELEASE.json / SHA256SUMS
        ├─ 本地 sha256sum -c；GitHub artifact attestation 生成 SLSA provenance
        └─ gh release upload 上传资产

Rollback (rollback.yml) ── dispatch ──▶ revert 提交 ──▶ dispatch CI ──▶ CI 绿灯 ──▶ Release（自动 patch）

监控：CodeQL（静态安全）+ Dependabot（依赖升级/告警）+ Nightly（定时回归、依赖审计、Release 完整性校验）
```

对标成熟开源实践：Conventional Commits + semantic-release（自动语义化版本与 Release Notes）、Keep a Changelog、semantic-release git/changelog/github 插件、CycloneDX SBOM、SLSA Build Provenance（GitHub Artifact Attestation + OIDC 无长期密钥）、GitHub CodeQL、Dependabot、`workflow_run` 门禁发布。

## 2. 分支与提交规范（可追溯）

- 主开发/发布分支：`maharness`（仓库默认分支）。所有自动发版只在该分支生效。
- 提交信息使用 [Conventional Commits](https://www.conventionalcommits.org/)：`type(scope): 摘要`。
- 每个提交必须能独立解释一个改动；不把互不相关的修改混在一起；提交前确保 `git status --short` 为空。

| type | 示例 | 发布影响 | CHANGELOG 分组 |
| --- | --- | --- | --- |
| `feat` | `feat(chat): 增加消息分支` | **minor**（0.x 的次版本） | Added |
| `fix` | `fix(ui): 修复首屏闪烁` | **patch** | Fixed |
| `perf` | `perf(runtime): 减少重复扫描` | **patch** | Performance |
| `revert` | `revert: 回滚至 v0.3.0` | **patch** | Reverted |
| `security` | `security(api): 限制越权访问` | **patch** | Security |
| `refactor` / `docs` | `docs(readme): 更新说明` | 不单独发版 | Changed / Documentation |
| `test` / `ci` / `chore` / `build` / `style` | `ci: 新增工作流` | 不单独发版（隐藏） | — |
| 破坏性变更 | `feat!: ...` + `BREAKING CHANGE:` | **major** | 按 type 分组并标注 |

说明：只有 `feat/fix/perf/revert/security/breaking` 会推进版本；纯文档/CI 提交只走 CI 门禁，不产生无意义 Release。若只想预览下一个版本与发布说明，手动执行 Release 的 `dry_run=true`。

## 3. CI 门禁（合并/发布前唯一真理）

`.github/workflows/ci.yml` 在任意分支 push、PR、手动触发时运行，`workflow_dispatch` 也供回滚工作流调用。门禁包含：

1. 发布/回滚/完整性工具链自检（`.release/*.test.mjs`）；
2. 后端 `npm test`、`test:security`、威胁模型、分层边界、复杂度、契约单一来源、覆盖率、文档事实、插件 manifest、typecheck、lint；
3. UI 类型检查、UI 单测、构建，并上传 `maharness-ui-dist` artifact（发布流程复用，保证 Release UI 与 CI 测试构建同源）；
4. selftest、`eval:ci`（上传评测报告）、全量 `npm run e2e`；
5. 生产依赖 `npm ci --omit=dev` 可启动性检查。

`.github/workflows/e2e.yml` 另保留快速冒烟（含可选 reasoning-regress），任意 push 与手动触发。

## 4. 自动发版（无需人工点发布）

触发：`CI` 在 `maharness` 上成功完成后，`release.yml` 自动运行；也可 `workflow_dispatch` 手动触发（`dry_run=true` 仅预览，不推送不创建 Release）。

流程细节：

1. 校验待发布提交仍是 `maharness` 最新提交；若远端已前进则跳过旧提交，由最新提交的 CI/release 处理，避免竞态错发。
2. `semantic-release` 读取上次 tag 以来的 Conventional Commits，确定版本、生成发布说明、更新 `CHANGELOG.md`，调用 `.release/sync-version.mjs` 同步：
   - `web-agent/package.json` / `web-agent/package-lock.json`
   - `web-agent/ui/package.json` / `web-agent/ui/package-lock.json`
   - `README.md` 的 `当前版本 \`x.y.z\``
3. 自动生成 `chore(release): x.y.z [skip ci]` 版本提交与 `vX.Y.Z` tag，推送到 `maharness`，并创建 GitHub Release（Release Notes 来自规范提交）。
4. 生成并上传资产：
   - `maharness-X.Y.Z.tar.gz`：源码快照（`git archive`，可完整重现）
   - `maharness-X.Y.Z-ui.tar.gz`：CI 已构建并通过全量 E2E 的 UI 静态产物
   - `maharness-X.Y.Z-sbom-server.cdx.json` / `...-sbom-ui.cdx.json`：CycloneDX SBOM
   - `RELEASE.json`：version、tag、branch、releaseCommit、testedCommit、previousTag、workflowRunUrl、artifact 摘要
   - `SHA256SUMS`：标准 `sha256sum -c` 清单
5. `actions/attest-build-provenance@v4` 通过 OIDC 为资产签发 SLSA 构建来源证明（无长期云密钥）。

本地/第三方验证发布：

```bash
gh release download v0.3.0 --repo Libai-88/maharness --dir release-check
cd release-check && sha256sum -c SHA256SUMS
gh attestation verify maharness-0.3.0.tar.gz --repo Libai-88/maharness
```

发布工作流失败处理：

- CI 失败：不会进入 Release；修复后重新推送即可，旧提交不会抢发。
- Release 已创建但资产上传中途失败：查看日志定位；`release-assets/` 可由 `.release/build-release-assets.mjs` 按同一 tag 重建后 `gh release upload vX.Y.Z <资产> --clobber` 补齐，或重跑失败的 Release workflow（版本 tag 已存在时 semantic-release 会检出“无新版本”，不会重复发布）。
- 版本提交/tag 已生成但需要撤回：**禁止 force-push / 删除 tag / 删除 Release**；使用第 5 节回滚流程，自动产生新的 patch 版本。

## 5. 安全回滚（保留历史，自动补丁发布）

`.github/workflows/rollback.yml` 手动触发（`workflow_dispatch`）：

```bash
# 演练：只输出将回滚的提交与 diff，不改仓库
gh workflow run rollback.yml --repo Libai-88/maharness --ref maharness \
  -f target_tag=v0.3.0 -f reason="回归失败，回滚至上一稳定版" -f dry_run=true

# 正式回滚
gh workflow run rollback.yml --repo Libai-88/maharness --ref maharness \
  -f target_tag=v0.3.0 -f reason="回归失败，回滚至上一稳定版" -f dry_run=false
```

回滚语义：

- **不 force-push、不删 tag/Release**：新增一条 `revert: 回滚至 vX.Y.Z` 提交，把 tracked 文件恢复到目标 tag 树状态，同时保留 `CHANGELOG.md`、`.github/`、`.release/`、`release.config.mjs`（避免把发布/回滚/监控基础设施本身回滚掉）。
- 提交信息记录原因、回滚前 HEAD、被回滚提交列表、执行工作流链接，审计链完整。
- 推送后由工作流 `gh workflow run ci.yml` 触发全量 CI；CI 绿灯后 Release 工作流自动发布下一个 patch（例如回滚 v0.4.0 -> v0.3.0 后发布 v0.3.1）。
- 若回滚提交推送被拒绝（远端有新提交），重新拉取后再次执行；不要绕过流程强推。

回滚实机演练（2026-12-27）：`rollback.yml` dry-run run `52119403799` success，目标 tag `v0.4.0`（`a142e7d`）、当前 HEAD `9b61439`，识别将回滚 6 个提交并保留 `.github`、`.release`、`release.config.mjs`、`CHANGELOG.md`；运行前后 `git ls-remote origin refs/heads/maharness` 与 tag 均未变化，确认未改仓库、未推送。正式（`dry_run=false`）回滚未对真实仓库执行（会移除 Wave 4.4 并自动发 patch）；写仓库/推送路径由 `.release/rollback.test.mjs` 的真实 bare remote 集成测试覆盖。

## 6. 监控与安全（可监控）

| 能力 | 载体 | 触发 | 检查内容/响应 |
| --- | --- | --- | --- |
| 主门禁 | `ci.yml` | push/PR/手动 | 全量测试、质量、契约、E2E、评测；失败阻断合并与发版 |
| 快速 E2E | `e2e.yml` | push/手动 | 气泡/引用/输入区 9 条冒烟 + 可选 reasoning |
| 静态安全 | `codeql.yml` | push/PR/每周日 02:23（北京时间）/手动 | `javascript-typescript` + `security-extended`，SARIF 上传 Security 面板 |
| 依赖升级 | `dependabot.yml` | 每月（18:00 起分批） | 分组升级 `/web-agent`、`/web-agent/ui`、`/.release` 与 Actions；每个生态 `open-pull-requests-limit: 1`。此前因 `exceljs -> unzipper` 无修复路径反复失败已暂停，2026-12-27 通过 overrides 修复三处清单全部 audit=0 后在每月节奏下重开 |
| 依赖告警 | GitHub Dependabot alerts + Nightly 审计 | 持续 | Dependabot alerts 已开启（automated security updates 当前关闭）；high/critical 漏洞由 Nightly 生产依赖 `npm audit` 阻断并留报告，优先修复 |
| 定时回归 | `nightly.yml` | 每天 02:17（北京时间）/手动 | 全量单测/质量/评测/E2E；服务端与 UI 生产依赖 `npm audit` high/critical 阻断并留报告；最新 Release 的 SHA256SUMS、RELEASE.json、commit 可追溯性与 SLSA 来源证明校验 |
| 发布可见性 | README badges + Actions/Releases 页面 | 持续 | CI/E2E/Release/CodeQL/Nightly 状态一眼可见；每次发布有 RELEASE.json 与来源证明 |

Nightly 失败排查入口：Actions -> Nightly -> 对应 run 的 Summary/Artifacts（`nightly-eval-report`、`nightly-dependency-audit-*`）；发布完整性失败时运行：

```bash
node .release/verify-release.mjs --repo Libai-88/maharness --tag latest --verify-attestations
```

最近一次本地收口复核（2026-12-27 Wave 4.4 P1）：`npm run check:quality` EXIT=0（lint / typecheck / boundaries 7/7 / complexity 基线 139 不上调 / framework kernel 14314 < 14340 / contracts 1090 行一致 / coverage 21 项达标）；后端 `npm test` **2247 例（2246 passed / 1 skipped / 0 failed）**、`npm run test:security` **422/422**；UI 单测 **49 文件 / 221 例**、`ui:typecheck` / `ui:build` 通过；`e2e/memory-settings.spec.ts` **7 passed（23.1s）**；`.release` 工具链自检 6/6 通过。推送后远端 CI 首次在 UI 干净安装（`npm ci`）暴露 `@napi-rs/canvas` 双版本锁文件校验失败，已重生成 `web-agent/ui/package-lock.json`（顶层 `1.2.1` 满足 `jsdom` 可选 peer、`pdfjs-dist` 下嵌套 `0.1.100` 满足其可选依赖，新包 `resolved` 归一 `registry.npmjs.org`）并修复 `memory-governance-draft.spec.ts` 的 TS2353 类型错误；本地重新验证 `npm ci --ignore-scripts`、`ui:typecheck`、`ui:build`、UI 单测 49 文件 / 221 例与 `npm audit` 0 漏洞通过。推送后由 CI / Release 自动再次验证并生成下一次发布。

Nightly 实机验证（2026-12-27）：首轮手动触发 run `52119400263`（`9b61439`）中 `release-integrity` 与两项生产依赖审计通过，`regression` 的 Playwright 全量回归 **303 passed / 1 failed（7.9m）**，失败为 `e2e/cards-coding.spec.ts:680` 导出 JSON 等待 `download` 事件超时；根因是全量并发下 Chromium 接管 Blob URL 超过原 1000ms 回收延迟。已将会话导出 Blob URL 回收延迟提高到 60s 并同步单测（`25eed2f`）；修复后 CI `52121435608` success、CodeQL `52121435554` success、E2E `52121435556` success，Release `52123686723` success 自动发布 **v0.5.1**（`b90371c`）。随后 Nightly 重跑 run `52123839987`（`b90371c`）**success**：`release-integrity` 校验 v0.5.1 通过、server/UI 生产依赖审计通过、`regression` 17/17 步通过（单元测试/安全回归/质量门禁/前端类型检查与单测/构建/Playwright **304 passed（7.7m）**/ReplayProvider 评测 **28 通过 / 0 失败**），并成功上传 `nightly-eval-report`、`nightly-dependency-audit-server`、`nightly-dependency-audit-ui` 三个 artifact。

## 7. 仓库设置与权限

- 仓库默认分支指向 `maharness`（定时工作流按默认分支识别，确保 CodeQL/Nightly 定时触发）。
- Workflow 级权限最小化：`ci.yml`/`nightly.yml`/`codeql.yml` 只读内容/安全事件；`release.yml` 需要 `contents: write`、`id-token: write`、`attestations: write`；`rollback.yml` 需要 `contents: write`、`actions: write`。
- 无需自建 PAT 或外部密钥：发版、回滚、来源证明均使用 `GITHUB_TOKEN` + OIDC。若仓库策略将 Actions 权限限制为只读且阻止工作流申请写权限，需在 Settings -> Actions -> General 将 Workflow permissions 调整为允许读写。
- Dependabot alerts 与 secret scanning / push protection 保持启用；版本升级 PR 按 `dependabot.yml` 每月分组、每生态最多 1 个。2026-12-27 依赖漏洞修复：`web-agent` 用 `overrides` 固定 `unzipper@^0.12.5`（`exceljs` 传递依赖）与 `semver@^7.8.6`；`web-agent/ui` 升级 `vite@^6.4.6`、`vitest@^4.1.12`、`jsdom@^31.3.0`、`dompurify@^3.5.2`、补 `react-is@^19.3.1`，并用 `overrides` 固定 `cross-spawn@^7.1.2`、`minimatch@^11.0.28`、`semver@^7.8.6`；`.release` 的 semantic-release 25 声明但配置未使用的 `@semantic-release/npm` 会引入整棵 npm@11 漏洞树（升级 semantic-release 26/npm@12 需 Node >=26，与 CI/发布 Node 22 不兼容），故以 npm alias override `"@semantic-release/npm": "npm:@semantic-release/error@4.0.0"` 移除该未用插件（配置显式插件列表不含 npm 发布），并固定 `glob@^13.0.7`、`minimatch@^11.0.28`、`postcss-selector-parser@^7.2.1`、`tar@^8.2.2`。三份 lockfile 的 `resolved` 统一规范为 `https://registry.npmjs.org/`，integrity 不变，确保海外 CI `npm ci` 可复现。
- 本地工具链：`.release/`（Node >= 22.22.2，与 CI 的 Node 22 一致），依赖由 `.release/package-lock.json` 锁定；脚本自检 `node --test .release/*.test.mjs`。

## 8. 变更本体系时

- 修改 `.github/workflows/*`、`release.config.mjs`、`.release/*` 后必须跑 `node --test .release/*.test.mjs`，推送后观察 CI/Release 结果。
- `release.config.mjs` 的版本同步清单与 `.release/sync-version.mjs` 必须同步；新增版本事实源时同步更新测试。
- 工程体系变更也遵循 Conventional Commits；`feat(engineering)` 会进入下一次 release notes。