# ADR 0013：内核工具易用性原语的边界预算（2026-12-16）

## 背景

真实任务回归中，模型对内置工具的主要摩擦集中在参数与契约层，而不是业务插件层：

- `manage_tools search` 只返回 description/discovery，模型追加 `details:true` 才能拿到必填参数；
- 参数校验只报告 `缺少必填字段`，不给近似字段建议，也不给最小调用示例；
- `present_view` 的 `sources` 在真实 run 下只有内部 resultId，模型可见的 `tool_call_id` 无法读回。

这些能力属于所有第一方工具共享的内核契约，放在 core 会导致每个域重复实现或反向依赖。

## 决定

1. 在 `kernel/tool-usage.ts`（新增 1 个内核文件，约 44 行）提供 `usageExample` / `usageOf`：优先读取 `ToolDef.usage`，缺省由 `parameters.required` 生成最小示例；`manage_tools search` 与参数校验错误统一复用。
2. `kernel/validate.ts` 增加未知参数的近似属性建议（`suggestProperty` / `checkAdditionalProperty`，约 +48 净行）；仅影响错误文案，不改变校验结果与权限边界。
3. `kernel/tool-journal.ts` / `kernel/types.ts` 增加可选的 `alias` / `recent` 与 `usage` / `normalizeArgs` 类型声明，仍保持向后兼容。
4. 框架基线按“显式更新”原则调整：`kernel.files` 67→68，`kernel.lines` 13496→13595。后续若删除或下沉这些原语，应同步下调基线。

## 影响与约束

- 第三方插件不可依赖 `core-sdk`；新增的 `tool-usage` 只经 `kernel/core-sdk/tools.ts` 暴露给第一方 core。
- `normalizeArgs` 只做模型常见别名的参数归一，不放宽 JSONSchema、权限、审批或沙箱校验。
- 内核预算仍按只降不升管理；本次是唯一一次显式上调，并记录在本 ADR。