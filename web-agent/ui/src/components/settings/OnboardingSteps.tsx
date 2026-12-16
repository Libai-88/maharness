import type { WorkspacePermission } from '../../run-api';
import type { ProviderInfo } from '../../types';
import type { WorkspaceInfo } from '../../workspace-types';
import { workspaceLabel } from '../../workspace-label';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Field, FieldDescription, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';

const STEPS = ['1 · 配置模型', '2 · 检测连接与工具调用', '3 · 选择工作区', '4 · 确认权限'];

export function StepRail({ step }: { step: number }) {
  return (
    <ol className="settings-onboarding-rail" aria-label="启用步骤">
      {STEPS.map((label, index) => {
        const state = index === step ? 'current' : index < step ? 'done' : 'todo';
        return (
          <li key={label} data-state={state} aria-current={index === step ? 'step' : undefined}>
            <span className="settings-onboarding-node" aria-hidden="true">
              {index < step ? '✓' : String(index + 1).padStart(2, '0')}
            </span>
            <span className="settings-onboarding-label">{label}</span>
          </li>
        );
      })}
    </ol>
  );
}

export function StepConfigure({ provider, onModels }: { provider?: ProviderInfo; onModels: () => void }) {
  return (
    <>
      <p className="settings-step-lead">添加模型提供商、协议、地址与凭据。</p>
      <div className="flex flex-wrap items-center gap-3">
        <Button variant="outline" onClick={onModels}>
          配置模型
        </Button>
        {provider && (
          <p className="settings-step-note">
            已配置：{provider.label} · {provider.model}
          </p>
        )}
      </div>
    </>
  );
}

export function StepConnect({
  providers,
  provider,
  connection,
  busy,
  onSelect,
  onTest,
}: {
  providers: ProviderInfo[];
  provider?: ProviderInfo;
  connection?: string;
  busy: boolean;
  onSelect: (id: string) => void;
  onTest: () => void;
}) {
  return (
    <>
      <Field>
        <FieldLabel htmlFor="onboarding-provider">检测线路</FieldLabel>
        <Select value={provider?.id ?? ''} onValueChange={onSelect}>
          <SelectTrigger id="onboarding-provider">
            <SelectValue placeholder="选择 Provider" />
          </SelectTrigger>
          <SelectContent>
            {providers
              .filter((item) => item.enabled)
              .map((item) => (
                <SelectItem key={item.id} value={item.id}>
                  {item.label} · {item.model}
                </SelectItem>
              ))}
          </SelectContent>
        </Select>
      </Field>
      <Button variant="outline" className="self-start" disabled={!provider || busy} onClick={onTest}>
        检测连接与工具调用（模型请求可能计费）
      </Button>
      <p className="settings-step-note">
        {connection === provider?.id ? '连接成功' : '尚未检测'} · 工具能力：
        {provider?.toolCheck?.status === 'confirmed' ? '已确认' : provider?.toolCheck?.status === 'not_confirmed' ? '本次未确认' : '未验证'}
      </p>
    </>
  );
}

export function StepWorkspace({
  workspaces,
  path,
  busy,
  onSwitch,
  onPath,
  onAdd,
}: {
  workspaces: WorkspaceInfo[];
  path: string;
  busy: boolean;
  onSwitch: (value: string) => void;
  onPath: (value: string) => void;
  onAdd: () => void;
}) {
  return (
    <>
      <Field>
        <FieldLabel htmlFor="onboarding-workspace">工作区</FieldLabel>
        <Select value={workspaces.find((item) => item.current)?.path ?? ''} onValueChange={onSwitch}>
          <SelectTrigger id="onboarding-workspace">
            <SelectValue placeholder="选择工作区目录" />
          </SelectTrigger>
          <SelectContent>
            {workspaces.map((item) => (
              <SelectItem key={item.id} value={item.path}>
                {workspaceLabel(item)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </Field>
      <form
        className="flex flex-wrap items-end gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          onAdd();
        }}
      >
        <Field className="min-w-0 flex-1">
          <FieldLabel htmlFor="onboarding-path">其他工作区路径（可选）</FieldLabel>
          <Input id="onboarding-path" value={path} onChange={(event) => onPath(event.target.value)} />
          <FieldDescription>
            已默认沿用当前工作区；只有需要切换目录时才填写。导入文件位于 imports/，生成文件位于 outputs/。
          </FieldDescription>
        </Field>
        <Button variant="outline" disabled={busy || !path.trim()}>
          添加并选择
        </Button>
      </form>
    </>
  );
}

export function StepPermission({ permission }: { permission?: WorkspacePermission }) {
  return (
    <>
      <Badge variant="secondary" className="self-start">
        {permission?.profile === 'developer' ? '开发者权限' : '常规权限'}
      </Badge>
      <p className="break-all text-sm">{permission?.workspace}</p>
      <p className="settings-step-lead">
        常规权限允许工作区普通读写；敏感或高风险操作需要审批，框架源码受保护。开发者权限在工作区权限设置中明确开启。
      </p>
    </>
  );
}
