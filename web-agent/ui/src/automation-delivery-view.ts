export const DELIVERY_POLICY_LABELS: Record<string, string> = {
  inherit: '默认汇报',
  report: '每次汇报',
  conditional: '按条件汇报',
};

export const DELIVERY_STATE_LABELS: Record<string, string> = {
  pending: '待判定',
  quiet: '静默完成',
  report: '待查看',
  attention: '需关注',
};

export function deliveryPolicyLabel(policy?: string): string {
  if (!policy) return DELIVERY_POLICY_LABELS.inherit;
  return DELIVERY_POLICY_LABELS[policy] ?? `未知策略（${policy}）`;
}
