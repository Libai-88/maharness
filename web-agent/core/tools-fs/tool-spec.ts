import type { ToolDef } from '../../kernel/plugin-api';

export type ToolSpec = Omit<ToolDef, 'handler' | 'assessApproval'>;

export function bindTool(spec: ToolSpec, handler: ToolDef['handler'], assessApproval?: ToolDef['assessApproval']): ToolDef {
  return assessApproval ? { ...spec, assessApproval, handler } : { ...spec, handler };
}
