import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Field, FieldContent, FieldDescription, FieldGroup, FieldLabel } from '@/components/ui/field';
import { Switch } from '@/components/ui/switch';
import type { ContextSettings } from './useContextSettings';

export default function CodeModeCard({ settings }: { settings: ContextSettings }) {
  const { cfg, saving, patch } = settings;
  const enabled = cfg?.agent.codeModeEnabled ?? false;
  return (
    <Card className="settings-card">
      <CardHeader>
        <CardTitle>Code-Mode 脚本工具编排（实验性）</CardTitle>
        <CardDescription>
          允许模型在隔离的 QuickJS WASM 沙箱里写一小段 JavaScript
          批量调用工具、筛选聚合后只回传结果，适合多工具批量检索与循环汇总以节省上下文 Token。
        </CardDescription>
      </CardHeader>
      <CardContent>
        <FieldGroup>
          <Field orientation="responsive">
            <FieldContent>
              <FieldLabel htmlFor="code-mode-enabled">codeMode.enabled</FieldLabel>
              <FieldDescription>
                默认关闭（关闭态工具目录与首轮上下文零注入、无 Worker/WASM 常驻开销）。开启后新任务可通过 manage_tools 搜索 codemode
                按需加载；脚本内每次子工具调用仍走原有权限、审批与工具账本，不支持 admin 或子代理委派工具。
              </FieldDescription>
            </FieldContent>
            <Switch
              id="code-mode-enabled"
              data-testid="code-mode-enabled-switch"
              checked={enabled}
              disabled={!cfg || saving}
              onCheckedChange={(checked) =>
                void patch(
                  { agent: { codeModeEnabled: checked } },
                  checked ? '已开启 Code-Mode（新任务生效）' : '已关闭 Code-Mode（即时零注入）',
                )
              }
            />
          </Field>
        </FieldGroup>
      </CardContent>
    </Card>
  );
}
