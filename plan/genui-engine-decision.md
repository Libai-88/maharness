# 生成式 UI 引擎选型（P0 bake-off）

状态：**Accepted（2026-12-09）**
对应路线：`plan/generative-ui-v1.md` 第 7.3 节
决策：**v1 采用 A —— `@json-render/core` + `@json-render/react` 0.24.0 + 自有 registry。**
C（300 行自研渲染器）保留为退出预案，不在 P0 实现；B（A2UI）不进入 v1，P5 有跨端需求时再评估。

---

## 1. 结论先行

| 候选 | 结果 | 理由 |
|---|---|---|
| **A. json-render 0.24.0 + 自有 registry** | **采用** | 形状贴合 flat spec；`$state` / `visible` / actions 现成；实测总增量 **57.52KB gzip**，在 60KB 预算内；Apache-2.0；集成成本最低 |
| B. A2UI 0.17.0 | 不进入 v1 | 排除原因不是体积，而是需求：v1 没有跨端要求。按第 7.3 节规则，B 只有跨端需求被确认才选；未安装、未测 bundle，避免为不采用的方案增加依赖 |
| C. 300 行自研渲染器 | 保留为退出预案 | bundle 会更小，但 state / visible / actions / 流式 / a11y 都要自己补；总交付成本高于 A，且长期维护面更大 |

一句话：**A 不是「零成本」，但它是当前唯一同时满足「flat spec + 20 组件 + 60KB 预算 + 1.5 天集成」的选项。**

---

## 2. 实测方法与数字

### 2.1 方法

在 `D:\DEEPSEEK\maharness\web-agent\ui` 下用真实 Vite 生产构建，而不是只跑 esbuild 整包：

- 临时入口：`ui/genui-probe.html` + `ui/src/genui/probe.tsx`
- 临时配置：`ui/vite.genui-probe.config.ts`
- 复用正式 `vite.config.ts` 的 `manualChunks`，把 `@json-render|zod` 单独拆成 `vendor-genui`
- probe 只渲染一个最小 `ViewPayload`（Card + Text），**不引入 12 个 fixture**，模拟真实聊天路径
- 产物目录：`ui/dist-genui-probe`；以上临时文件与产物已在 P0 收尾时删除，不进入产品代码。

### 2.2 结果

| chunk | raw | gzip | 说明 |
|---|---:|---:|---|
| `vendor-genui` | 157.90KB | **47.03KB** | `@json-render/core` + `@json-render/react` + `zod`，经 Vite tree-shaking |
| `probe`（GenUI 运行时） | 32.80KB | **10.49KB** | `View` + `spec` + `registry` + `fallback` + `actions` + 最小 payload；不含 fixtures |
| **合计** | **190.70KB** | **57.52KB** | 对照预算 ≤60KB gzip，**通过** |

补充记录：

- 带全部 12 个 fixture 的旧 probe 为 `40.01KB / 13.49KB gzip`；生产聊天路径不会带 fixture，因此取 `10.49KB` 作为净增量。
- `card` chunk 为 `65.41KB / 24.05KB gzip`，**未计入增量**：Card / Tabs / Table 等原语已在主包共享 chunk `dist/assets/index--mRwJiKx.js` 中存在（已确认其中含 `data-slot="card"`），不是 GenUI 新引入的体积。
- `zod` 单独未压缩 bundle 约 `457.8KB / 95.0KB gzip`，`@json-render/core` 整包约 `545.6KB / 122.4KB gzip`；最终引擎只有 `47.03KB gzip`，说明 tree-shaking 生效，但也说明 **zod 是引擎体积的主要组成部分**。
- A2UI 未安装、未测量；C 未实现、未测量。原因见第 1 节与第 5 节，不把估算写成实测。

---

## 3. 评分

评分是工程判断，不是 benchmark；权重沿用 `plan/generative-ui-v1.md` 第 7.3 节。

| 维度 | 权重 | A json-render | B A2UI | C 自研 |
|---|---:|---:|---:|---:|
| spec / 目录贴合 | 30 | 5 | 4 | 4 |
| bundle / 运行时 | 20 | 4 | 2 | 5 |
| 流式 | 15 | 5 | 3 | 1 |
| 动作 / 状态 | 15 | 5 | 5 | 2 |
| 许可证 / 维护 | 10 | 5 | 5 | 5 |
| 主题 / a11y | 10 | 4 | 4 | 3 |
| **加权总分（/500）** |  | **470（94%）** | **370（74%）** | **345（69%）** |

关键不是分数本身，而是两条硬约束：

1. **A 的 57.52KB 已经压线通过 60KB 预算**，没有触发「超 60KB 就手写 validator / 换 C」的条件。
2. **C 的 bundle 优势不足以抵消工程成本。** C 预计比 A 少 30–40KB gzip，但要多做 state、visible、actions、流式、a11y 与长期维护；按「总交付成本」规则，A 明显低于 C。这里没有把 C 的 bundle 估算写成实测，因为 P0 没有实现 C。

B 的排除与分数无关：**v1 没有跨端渲染需求**，引入 A2UI 的 Surface / Data Model / Action 整套 runtime 只会扩大协议面。P5 若出现跨端需求，优先做 A2UI 导出/适配，而不是替换 v1 引擎。

---

## 4. 决策

1. **锁定 A。** `@json-render/core@0.24.0`、`@json-render/react@0.24.0`，精确版本，Apache-2.0；不引 `@json-render/shadcn`，20 个组件全部用自有 `components/ui` 重写。
2. **`engine.ts` 是唯一引擎边界。** registry、View、fixtures 不直接 import json-render；将来换引擎只改适配层。
3. **自有 `spec.ts` 是权威校验器。** 不把安全边界完全交给上游 `validateSpec`；12 个 fixture 与 6 个损坏用例继续作为 CI 门禁。
4. **降级只替换视图区域。** 校验失败或渲染异常不吞文字回答；保留「查看视图数据」的 JSON details。
5. **C 不实现，但保留退出路径。** 若 A 触发第 6 节任一条件，按 IR 不变、只换 `engine.ts` 的方式切 C，不动工具、存储、事件。
6. **B 不在 v1 安装。** P5 有真实跨端需求时再单独立项；不把 A2UI 作为「看起来更完整」的备选塞进 P0。

---

## 5. 为什么不是「再省 30KB 用 C」

这是本次 bake-off 最重要的取舍，单独说明：

- **A 的增量是 57.52KB gzip，不是 60KB+。** 对桌面端懒加载 chunk 来说，这个量级可接受；主包本身约 86KB gzip，GenUI 是可选能力，不阻塞首屏。
- **C 的 300 行只是渲染器核心，不是产品能力。** 要做到 A 现成的 `$state`、`visible`、actions、错误边界、流式更新，C 实际会变成 800–1200 行，且每个边界都要自己写测试。
- **C 的维护成本是持续的。** A 的 0.x 升级风险可以用精确版本 + `engine.ts` 隔离 + fixture 门禁控制；C 的 bug 只能自己修。
- **20 个组件已经是自研。** 我们复用的是引擎，不是样式；这与「不重复造轮子」一致，也没有把 maharness 的视觉 token 交给 shadcn 默认样式。

因此：**bundle 预算内，优先买「状态/可见性/动作/流式」的成熟实现；只有预算被击穿或上游失维时，才把 C 拿出来。**

---

## 6. 风险与退出触发

| 风险 | 触发条件 | 动作 |
|---|---|---|
| 引擎体积超预算 | P1 接入聊天后，GenUI 懒加载 chunk > 70KB gzip，或总增量 > 60KB | 先裁组件/减少 zod 使用；仍超标则切 C |
| 0.x 破坏性升级 | 升级后 >3 个 fixture 失败，且 2 天内无法修 | 回滚精确版本；仍不可用则切 C |
| 流式/动作能力不足 | P2 需要增量渲染或双向绑定，上游 API 不支持 | 评估 fork；fork 成本高于 3 天则切 C |
| 许可证变化 | 上游改为非 Apache-2.0 / 非 OSI | 立即切 C，停止升级 |
| 样式被上游绑架 | 必须引 `@json-render/shadcn` 才能满足需求 | 拒绝；保持自有 registry |

退出时 IR 不变：`contracts/ui.ts`、`spec.ts`、fixtures、`messages.view_json` 全部保留，只重写 `engine.ts` 与 `View.tsx` 的渲染调用。

---

## 7. P0 验收记录（2026-12-09）

已通过：

- `npm run ui:typecheck`：通过。
- `npm --prefix ui run test`：8 个测试文件、35 项全部通过。
- `npx vitest run src/genui`：2 个文件、11 项全部通过。
- `npm run ui:build`：通过；生产构建不含 `lab` chunk，也不含 `vendor-genui`（聊天尚未接入 `View`）。
- 后端 `npm run typecheck`：通过。
- `node --import tsx --test server/tests/contracts.spec.ts`：6/6 通过，含「两份契约源无 import」检查。
- `node scripts/check-contracts.mjs`：API 与 UI 两份契约一致。
- 真实 Vite probe：`vendor-genui 47.03KB gzip + GenUI 运行时 10.49KB gzip = 57.52KB gzip`。
- `?view=ui-lab` 内置浏览器验收：6 个正常 fixture 全部渲染；6 个损坏用例全部降级且保留文字；深浅色切换、390px 窄屏、Tabs 切换、prompt 动作 toast、Form 提交字段回传均正常。

未完成 / 未执行：

- 后端全量 `scripts/run-tests.mjs`（1529 项）未跑；只跑了 typecheck 与 contracts 测试。
- 临时 probe 文件与 `dist-genui-probe` 在本文写完后清理；它们不是产品产物。
- 没有 git commit；P0 代码仍为未提交状态。
- P1 未开工：`present_view`、`messages.view_json`（schema v17）、SSE `tool_result.view`、`ChatPart.view` 均未创建/修改。

---

## 8. 对路线的影响

- 第 7 节从「默认候选」改为「已由 P0 实测确认」；第 9 节 P0 标记完成，P1 可以按原计划开工。
- P1 的验收不再重复做引擎 bake-off；只验证「真实聊天链路 + 10 个任务」。
- P2 如果发现 `Chart` / `Diff` 等组件在 json-render 下 props 适配成本过高，优先改 registry，不轻易换引擎。
- P5 的 A2UI / OpenUI 仍是可选支线，不与 v1 引擎绑定。

---

## 附录：复现命令

```powershell
Set-Location D:\DEEPSEEK\maharness\web-agent\ui
npx vite build --config vite.genui-probe.config.ts
# 看 dist-genui-probe/assets/vendor-genui-*.js 与 probe-*.js 的 gzip 行
```

清理：

```powershell
Remove-Item -LiteralPath .\genui-probe.html, .\src\genui\probe.tsx, .\vite.genui-probe.config.ts -Force
Remove-Item -LiteralPath .\dist-genui-probe -Recurse -Force
```
