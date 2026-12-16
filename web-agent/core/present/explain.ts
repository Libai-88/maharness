/**
 * core/present/explain.ts —— 把校验 issue code 翻成人话 + 修复提示（保留原 code 供测试匹配）。
 *
 * semantic（semantics.ts）产出的 issue 本身已是“code: 人话+示例”，这里原样透传。
 */
export interface ExplainContext {
  stateKeys?: string[];
}

type Mapper = (detail: string, ctx: ExplainContext) => string;

const MAPPERS: Record<string, Mapper> = {
  unknown_state_path: (detail, ctx) => {
    const path = detail.split('->').pop()?.trim() ?? detail;
    const root = path.split('/')[1] ?? '';
    const keys = ctx.stateKeys ?? [];
    const hint = keys.length && !keys.includes(root) ? `当前 sources 键只有 [${keys.join(', ')}]，` : '检查工具结果的实际字段路径，';
    return `state 引用 ${path} 不存在：${hint}确认是否拼错（unknown_state_path）`;
  },
  unknown_action_ref: (detail) =>
    `引用了不存在的动作 ${detail.split('->').pop()?.trim() ?? detail}：在 actions 里定义同 id 的 prompt 动作；form 也可以不写 actionId，服务端会自动补（unknown_action_ref）`,
  form_requires_action: () =>
    '表单缺少可提交的 prompt 动作：删掉 actionId（服务端自动补），或传 actions:[{"id":"submit","kind":"prompt","label":"提交","text":"..."}]（form_requires_action）',
  invalid_form_fields: () =>
    '表单 fields 不合法：每项要有唯一 name，例如 {"name":"scope","label":"范围","type":"text"}（invalid_form_fields）',
  bad_action_kind: (detail) => `动作 ${detail} 的 kind 不支持；可用 prompt / open / copy / export（bad_action_kind）`,
  missing_action_label: (detail) => `动作 ${detail} 缺少 label（missing_action_label）`,
  bad_prompt_text: (detail) => `动作 ${detail} 是 prompt 类型，缺少非空 text（bad_prompt_text）`,
  prompt_too_long: (detail) => `动作 ${detail} 的 text 超过 2000 字（prompt_too_long）`,
  missing_action_value: (detail) => `动作 ${detail} 是 copy/export 类型，缺少 value（missing_action_value）`,
  unsafe_open_url: (detail) => `动作 ${detail} 的 url 只能以 http(s)://、mailto: 或 #material= 开头（unsafe_open_url）`,
  duplicate_action: (detail) => `动作 id 重复：${detail}（duplicate_action）`,
  too_many_actions: (detail) => `动作数量超过上限：${detail}（too_many_actions）`,
  invalid_actions: () => 'actions 必须是动作对象数组（invalid_actions）',
  bad_action: (detail) => `actions[${detail}] 必须是带 id 的对象（bad_action）`,
  unknown_component: (detail) => `未知组件 ${detail}：只用 20 个白名单组件，或改用 recipe（unknown_component）`,
  unexpected_children: (detail) => `组件 ${detail} 不是容器，不能带 children（unexpected_children）`,
  missing_child: (detail) => `子节点不存在：${detail}（missing_child）`,
};

export function explainIssue(issue: string, ctx: ExplainContext = {}): string {
  const split = issue.indexOf(': ');
  const code = split >= 0 ? issue.slice(0, split) : issue;
  const detail = split >= 0 ? issue.slice(split + 2) : '';
  const mapper = MAPPERS[code];
  return mapper ? mapper(detail, ctx) : issue;
}

export function explainIssues(issues: string[], ctx: ExplainContext = {}): string[] {
  return issues.map((issue) => explainIssue(issue, ctx));
}
