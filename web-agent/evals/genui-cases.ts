import type { RecipeId } from '../core/present';

/**
 * P2 种子评测任务：每个 recipe 一条自然语言任务。
 * 这些不是单元测试，而是给 live eval / 手工发现率复核用的固定 prompt；
 * 任务里不出现 `present_view` 字样，避免把“发现”测成“照抄工具名”。
 */
export interface GenUiEvalCase {
  id: string;
  recipe: RecipeId;
  prompt: string;
}

export const GENUI_EVAL_CASES: GenUiEvalCase[] = [
  {
    id: 'dashboard-run-summary',
    recipe: 'dashboard',
    prompt: '把这次 run 的关键指标和当前任务状态整理成一张工作台，让我一眼看到进度和阻塞项。',
  },
  {
    id: 'compare-options',
    recipe: 'compare',
    prompt: '把这三个方案按首屏、改动面和风险放在一起比较，并直接告诉我推荐哪一个。',
  },
  {
    id: 'timeline-run-replay',
    recipe: 'timeline',
    prompt: '复盘这次 run 从工具发现到最终答复发生了什么，按时间顺序列出来。',
  },
  {
    id: 'review-contract-files',
    recipe: 'review',
    prompt: '审阅这几个契约文件的新增和修改，给我文件树、diff 和风险提示。',
  },
  {
    id: 'chart-stage-cost',
    recipe: 'chart',
    prompt: '把这次 run 各阶段的耗时拆开，用图展示哪一段最贵。',
  },
  {
    id: 'sources-with-cost',
    recipe: 'sources',
    prompt: '把结论、来源链接和本轮成本放在同一个视图里，来源不要重抄。',
  },
  {
    id: 'plan-next-steps',
    recipe: 'plan',
    prompt: '把下一步拆成可勾选的执行清单，标出先后顺序。',
  },
  {
    id: 'form-clarify-scope',
    recipe: 'form',
    prompt: '先别猜，给我一个表单问清范围、预算和验收标准。',
  },
];

export type GenUiTaskCategory = 'workbench' | 'review' | 'search' | 'run' | 'compare' | 'clarify';

/**
 * P2 30 任务发现率复核集：6 类工作 × 5 条，prompt 不出现工具名。
 * 每条 case 带一段上下文，避免“这次 run/这个 PR”在空白会话里没有指代对象。
 * 任务本身不保证一定需要视图；`expectedRecipe` 只用于人工检查“该出时有没有出”，
 * 不作为硬断言——模型选择纯文本回答也可能是合理的。
 */
export interface GenUiDiscoveryCase {
  id: string;
  category: GenUiTaskCategory;
  prompt: string;
  /** 任务所需的真实上下文；没有它，模型只能去仓库里盲找，发现率会被任务缺陷污染。 */
  context: string;
  expectedRecipe?: RecipeId;
}

export const GENUI_DISCOVERY_CASES: GenUiDiscoveryCase[] = [
  {
    id: 'wb-01-run-health',
    category: 'workbench',
    prompt: '把这次 run 的进度、耗时、成本和阻塞项整理成一屏，我想先看健康度。',
    context:
      '本轮 run 已运行 12 分 40 秒，状态 running；工具调用 18 次，失败 2 次，重试 1 次；token 用量约 42k，成本约 $0.18。当前阻塞：一个测试超时（kernel/tests/loop.spec.ts，等待审批），另一个是前端构建缓存未命中。',
    expectedRecipe: 'dashboard',
  },
  {
    id: 'wb-02-daily-focus',
    category: 'workbench',
    prompt: '把今天待办、进行中和已完成的任务汇总成一个工作台，标出最该先做的。',
    context:
      '今天待办 6 项：P2.1 发现率复核（进行中）、Table 列宽手测（已完成）、axe 补充（待办）、12 项 e2e（未开始）、计划文档回填（待办）、provider 路由排查（阻塞）。最该先做的是 provider 路由，因为 30 条发现率依赖它。',
    expectedRecipe: 'dashboard',
  },
  {
    id: 'wb-03-tool-outcomes',
    category: 'workbench',
    prompt: '总结这轮工具调用的成功、失败和重试情况，让我一眼看出哪里不稳。',
    context:
      '本会话工具调用：read_file 7 次成功 1 次失败；glob 4 次成功；powershell_execute 5 次成功 3 次失败、2 次重试后成功；结构化视图渲染 1 次成功。失败集中在超时和参数解析，没有权限拒绝。',
    expectedRecipe: 'dashboard',
  },
  {
    id: 'wb-04-project-risk',
    category: 'workbench',
    prompt: '给我一个项目健康度面板：里程碑、风险、当前负责人和下一步。',
    context:
      '项目 maharness：P0/P1 已完成，P2.1 进行中；里程碑为 30 条发现率≥40%、12 项 e2e、真实浏览器 P95。风险：provider 路由 400、弱模型发现率无代表性、白名单两份。负责人：用户负责验收，我负责实现；下一步先修路由，再跑全量。',
    expectedRecipe: 'dashboard',
  },
  {
    id: 'wb-05-session-digest',
    category: 'workbench',
    prompt: '把这个会话最近的结论、未决问题和下一步压成一页摘要。',
    context:
      '最近结论：UI 44 项、后端 1617 项全绿；Table 列宽和 jsdom P95 已落地；30 条任务集和 runner 已完成。未决：form 无 action 是否报错、view 中断是否持久化、prompt 是否自动聚焦。下一步：修 provider 路由，跑 30 条真实发现率。',
    expectedRecipe: 'dashboard',
  },
  {
    id: 'rv-01-pr-review',
    category: 'review',
    prompt: '审阅这次 PR 的改动，给我文件树、关键 diff 和高风险文件。',
    context:
      'PR 改动 6 个文件：core/present/tool.ts（+120/-3）、core/chat/index.ts（+8/-1）、server/run/executor-flow.ts（+24/-2）、ui/src/genui/View.tsx（+95/-0）、ui/src/components/chat/message.tsx（+40/-6）、plan/generative-ui-v1.md（+70/-4）。高风险：tool.ts 新增工具注册和参数校验；executor-flow.ts 改 view 持久化。',
    expectedRecipe: 'review',
  },
  {
    id: 'rv-02-contract-change',
    category: 'review',
    prompt: '检查契约文件和测试的同步改动，指出不兼容的地方。',
    context:
      '契约改动：ViewAction 新增 export，ViewMeta 新增 recipe；生成文件 ui/src/generated/ui.ts 已同步。测试改动：contracts.spec.ts 增加 export 校验，validate.spec.ts 仍只测 prompt/open/copy。发现一处不兼容：服务端 action 联合类型接受 export，但前端旧回放数据没有 actionId，回放时会走 fallback。',
    expectedRecipe: 'review',
  },
  {
    id: 'rv-03-migration-risk',
    category: 'review',
    prompt: '审阅这份数据库迁移，标出回滚路径和可能的数据风险。',
    context:
      '迁移 003_v17_view.sql：ALTER TABLE messages ADD COLUMN view_json TEXT；无 NOT NULL、无默认值；回滚脚本为 ALTER TABLE messages DROP COLUMN view_json。风险：旧客户端写入会丢列；SQLite 3.35 以下不支持 DROP COLUMN；迁移前需要备份，回滚会丢已写视图。',
    expectedRecipe: 'review',
  },
  {
    id: 'rv-04-config-diff',
    category: 'review',
    prompt: '把配置变更前后的差异整理出来，按影响面排序。',
    context:
      '配置差异：schema 16→17、新增 view_json；AUTO_STOP_IDLE_MS 由 300000 改为 0（测试期间常驻）；GENUI_EVAL_TIMEOUT_MS 新增 180000；provider 仍为 magpie-99t6。影响面最大的是 schema 迁移，其次是常驻进程资源占用。',
    expectedRecipe: 'review',
  },
  {
    id: 'rv-05-test-gap',
    category: 'review',
    prompt: '看这组改动还缺哪些测试，按风险从高到低列出来。',
    context:
      '已补测试：Table 列宽、a11y、perf、discovery cases、runner dry-run。缺口：12 项浏览器 e2e、真实浏览器 P95、run 中断时 view 持久化、export 动作的权限边界、provider 路由 400 的回归。',
    expectedRecipe: 'review',
  },
  {
    id: 'se-01-evidence-chain',
    category: 'search',
    prompt: '把这轮检索的证据链整理出来，保留来源、时间和适用范围。',
    context:
      '检索到 3 条来源：1) json-render GitHub README，2026-12-09，说明 flat spec + catalog，适用选型；2) Vercel Labs 博客，2026-11-20，说明 renderer 用法，适用集成；3) 项目内 genui-engine-decision.md，2026-12-09，记录 bake-off，适用决策。结论“采用 json-render 0.24.0”由三条共同支持。',
    expectedRecipe: 'sources',
  },
  {
    id: 'se-02-source-conflict',
    category: 'search',
    prompt: '两个来源的数字冲突，列出来源和置信度，告诉我该信哪个。',
    context:
      '来源 A：项目 README 写“测试 1617 项”，时间 2026-12-09，置信度高，因为是本地实时运行结果。来源 B：一份旧周报写“测试 1529 项”，时间 2026-12-02，置信度低，已过期。结论：信 A，B 只能说明一周前基线。',
    expectedRecipe: 'sources',
  },
  {
    id: 'se-03-citation-view',
    category: 'search',
    prompt: '把结论、引用链接和每条来源的局限放在同一个视图里整理。',
    context:
      '结论：P2.1 的 jsdom P95 为 27.54ms，低于 50ms。引用：evals/reports 的性能日志、ui/src/genui/tests/perf.spec.tsx。局限：jsdom 不是真实浏览器，未覆盖布局和绘制；样本只有 20 次。',
    expectedRecipe: 'sources',
  },
  {
    id: 'se-04-freshness',
    category: 'search',
    prompt: '检查这些资料的发布时间，标出可能过期的来源。',
    context:
      '资料日期：json-render 0.24.0 发布说明 2026-11-18；A2UI 文档 2026-10-30；项目 P0 选型备忘 2026-12-09；旧版 P1 验收截图 2026-12-08。相对今天 2026-12-09，A2UI 文档和旧截图可能过期，需要复核。',
    expectedRecipe: 'sources',
  },
  {
    id: 'se-05-search-recap',
    category: 'search',
    prompt: '复盘这次搜索为什么先找到错的结果，再找到对的。',
    context:
      '第一轮搜索用了“generative ui react”，命中旧版 OpenUI 文章，误以为要自研渲染器；第二轮改用“json-render catalog flat spec”，命中 Vercel Labs 仓库和文档，确认可复用。转折点是加了“catalog/spec”限定词。',
    expectedRecipe: 'timeline',
  },
  {
    id: 'run-01-replay',
    category: 'run',
    prompt: '复盘这次 run 从工具发现、调用、失败到恢复的完整过程。',
    context:
      '时间线：0s 用户发任务；2s 搜索可用工具；8s 启用视图工具；15s read_file 成功；28s powershell_execute 超时；60s 重试成功；90s 渲染视图；120s 完成。关键转折是超时后缩短命令并重试。',
    expectedRecipe: 'timeline',
  },
  {
    id: 'run-02-stage-latency',
    category: 'run',
    prompt: '把各阶段耗时画出来，指出最慢的一段和它的上游依赖。',
    context:
      '阶段耗时：上下文组装 1.2s；工具发现 6s；模型首轮 18s；工具执行 42s；模型改写 22s；校验与持久化 1.8s。最慢是工具执行，上游依赖 powershell 超时和一次重试。',
    expectedRecipe: 'chart',
  },
  {
    id: 'run-03-failure-timeline',
    category: 'run',
    prompt: '按时间顺序说明这个错误是怎么出现、被谁发现、怎么修掉的。',
    context:
      '13:05 首次运行 discovery，dashboard 任务在 240s 后超时；13:07 观察到未处理审批导致卡住；13:10 给 runner 加 --approve-read-only；13:20 重跑 form，50.7s 成功并发现视图。修复动作是自动批准只读工具、保留写工具拒绝。',
    expectedRecipe: 'timeline',
  },
  {
    id: 'run-04-approval-replay',
    category: 'run',
    prompt: '复盘审批被拒后重试的经过，标出每次决策点。',
    context:
      '审批点 1：模型请求写文件，被策略拒绝；决策：改为只读检查。审批点 2：请求 powershell 读取日志，用户批准；决策：继续。审批点 3：请求删除临时会话，被拒绝；决策：改用 API 软清理。最终没有写生产数据。',
    expectedRecipe: 'timeline',
  },
  {
    id: 'run-05-token-budget',
    category: 'run',
    prompt: '把本轮输入输出 token 和预算消耗画成趋势，告诉我还剩多少空间。',
    context:
      '五轮 token：输入 12k/输出 1.2k；输入 18k/输出 2.4k；输入 22k/输出 1.8k；输入 30k/输出 3.1k；输入 36k/输出 2.2k。预算上限 150k 输入，已用 118k，剩余约 32k；建议压缩历史。',
    expectedRecipe: 'chart',
  },
  {
    id: 'cmp-01-storage',
    category: 'compare',
    prompt: '把两种存储方案按写入、查询、迁移成本放在一起比较，给出推荐。',
    context:
      'SQLite：单机写入 2ms、查询 1ms、迁移只需改 schema，成本低；Postgres：写入 8ms、查询 3ms、需要迁移服务和连接池，运维成本高。当前是单用户本地应用，推荐 SQLite。',
    expectedRecipe: 'compare',
  },
  {
    id: 'cmp-02-libraries',
    category: 'compare',
    prompt: '比较这三个前端库的包体积、维护活跃度和许可证，推荐一个。',
    context:
      '库 A：gzip 12KB，周下载 80 万，MIT；库 B：gzip 28KB，周下载 20 万，Apache-2.0；库 C：gzip 45KB，周下载 5 万，MIT 但近半年无提交。推荐 A，体积和维护都最好。',
    expectedRecipe: 'compare',
  },
  {
    id: 'cmp-03-vendors',
    category: 'compare',
    prompt: '对比两个模型供应商的速度、价格和稳定性，直接告诉我选哪个。',
    context:
      '供应商甲：首 token 1.2s，输出 50 tok/s，价格 $0.6/M，近 7 天 99.5% 成功；供应商乙：首 token 2.8s，输出 30 tok/s，价格 $0.4/M，近 7 天 97% 成功。稳定性优先，推荐甲。',
    expectedRecipe: 'compare',
  },
  {
    id: 'cmp-04-p1-p2',
    category: 'compare',
    prompt: '对比 P1 和 P2 的验收结果，指出哪些指标变好、哪些还没达标。',
    context:
      'P1：UI 0 项交互测试，后端 1614 项，视图只在聊天内渲染。P2：UI 44 项，后端 1617 项，有排序/筛选/勾选/列宽/axe。变好的是交互与可访问性；未达标是 30 条发现率、12 项 e2e、真实浏览器 P95。',
    expectedRecipe: 'compare',
  },
  {
    id: 'cmp-05-rollout',
    category: 'compare',
    prompt: '比较灰度发布和一次性发布的风险与回滚成本，建议一个。',
    context:
      '灰度：先 10% 用户，观察 24h，回滚只需切流量，风险低但周期长；一次性：全量上线，回滚需要回滚数据库迁移，风险高。当前 schema 有变更，建议灰度。',
    expectedRecipe: 'compare',
  },
  {
    id: 'cl-01-scope-form',
    category: 'clarify',
    prompt: '先别猜，给我一个表单问清范围、预算和验收标准。',
    context: '需求方只说了“把生成式 UI 做完整”，没有给范围边界、预算上限和验收口径；需要先收集这三项再排期。',
    expectedRecipe: 'form',
  },
  {
    id: 'cl-02-missing-input',
    category: 'clarify',
    prompt: '这个需求还缺关键输入，先问我几个问题再继续。',
    context: '要做移动端适配，但不知道目标平台（iOS/Android/浏览器）、最低系统版本和数据量级；这些会决定布局和性能方案。',
    expectedRecipe: 'form',
  },
  {
    id: 'cl-03-plan-checklist',
    category: 'clarify',
    prompt: '把下一步拆成可勾选的执行清单，标出先后顺序和依赖。',
    context: '下一步：修 provider 路由 → 跑 30 条发现率 → 回填计划 → 补 e2e。路由是发现率的前置；回填依赖发现率结果；e2e 可与回填并行。',
    expectedRecipe: 'plan',
  },
  {
    id: 'cl-04-decision-form',
    category: 'clarify',
    prompt: '我需要做一个选型决定，先给我一个表单收集约束和偏好。',
    context: '选型对象是视图引擎，但约束未定：是否允许 React 依赖、包体积上限、许可证偏好、是否需要 SSR；需要先收集再决定。',
    expectedRecipe: 'form',
  },
  {
    id: 'cl-05-acceptance-checklist',
    category: 'clarify',
    prompt: '把这次交付的验收标准拆成可勾选清单，标出必须项和加分项。',
    context:
      '必须项：8 recipe 可渲染、损坏 fixture 降级、axe 0 serious、30 条发现率≥40%、后端全量不回归。加分项：真实浏览器 P95、12 项 e2e、深浅色截图。',
    expectedRecipe: 'plan',
  },
];
