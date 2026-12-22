/**
 * 任务包契约（eval:loop v2）。
 *
 * 一道题 = 一个可复用的环境：setup 建现场、prompt 下单、checks 验产物。
 * 评测器只负责调度与报告，题目本身住在 evals/tasks/<id>/ 里，新增题不需要改评测器。
 */
export type Check = { name: string; passed: boolean };

export type ApprovalPolicy = 'auto' | 'deny-first';

export type TaskPack = {
  id: string;
  name: string;
  prompt: string;
  setup(workspace: string): void | Promise<void>;
  checks(workspace: string): Check[] | Promise<Check[]>;
  /** 本题额外启用的插件（默认 skills / tools-fs / powershell）。 */
  plugins?: string[];
  /** 本题的模型调用上限；省略用 --max-calls。 */
  maxCalls?: number;
  /** 本题的墙钟预算；省略用 --timeout。 */
  timeoutMs?: number;
  /** 中途改需求：第 N 次 turn_end 后补一条消息。 */
  supplement?: { afterTurn: number; content: string };
  /** 中断恢复：第 N 次 turn_end 后暂停，再走 resume。 */
  pauseAfterTurn?: number;
  /** 审批策略：deny-first = 第一次审批拒绝，之后自动批准。 */
  approvalPolicy?: ApprovalPolicy;
  /** 结构性断言：这些工具必须被调用过。 */
  requiredTools?: string[];
  /** 结构性断言：必须调用 manage_tools。 */
  expectDiscovery?: boolean;
  /** 结构性断言：必须出现过审批请求（且按 approvalPolicy 处理）。 */
  expectApproval?: boolean;
};
