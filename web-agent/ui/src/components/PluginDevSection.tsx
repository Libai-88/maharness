import type { WorkspacePermission } from '../run-api';
import { Field, FieldDescription, FieldLabel } from '@/components/ui/field';
import { Switch } from '@/components/ui/switch';

const TOGGLES = [
  ['network', '网络工具'],
  ['process', '进程工具'],
  ['delegate', '委派工具'],
] as const;

interface PluginDevSectionProps {
  permission: WorkspacePermission;
  busy: boolean;
  onChange: (enabled: boolean, permissions?: string[], dependencies?: string[]) => void;
}

/** 任务插件开发开启后的工具权限与依赖开关。 */
export function PluginDevSection({ permission, busy, onChange }: PluginDevSectionProps) {
  const dev = permission.pluginDevelopment;
  if (!dev) return null;
  return (
    <div className="pd-board">
      <div className="pd-board-head">
        <span className="pd-board-kicker" aria-hidden="true">
          开发闸板 · 工具闸位
        </span>
        <FieldDescription>
          有效工具权限：{dev.permissions.join('、') || '无'}。外部依赖：
          {dev.dependencies.join('、') || '无'}。
        </FieldDescription>
      </div>
      <div className="pd-board-gates">
        {TOGGLES.map(([name, label]) => (
          <Field key={name} orientation="horizontal" className="pd-gate">
            <FieldLabel htmlFor={`plugin-${name}`}>{label}</FieldLabel>
            <Switch
              id={`plugin-${name}`}
              disabled={busy}
              checked={dev.permissions.includes(name)}
              onCheckedChange={(checked) =>
                void onChange(true, checked ? [...dev.permissions, name] : dev.permissions.filter((item) => item !== name))
              }
            />
          </Field>
        ))}
        {permission.allowedPluginDependencies?.map((name) => (
          <Field key={name} orientation="horizontal" className="pd-gate">
            <FieldLabel htmlFor={`dependency-${name}`}>依赖 {name}</FieldLabel>
            <Switch
              id={`dependency-${name}`}
              disabled={busy}
              checked={dev.dependencies.includes(name)}
              onCheckedChange={(checked) =>
                void onChange(
                  true,
                  dev.permissions,
                  checked ? [...dev.dependencies, name] : dev.dependencies.filter((item) => item !== name),
                )
              }
            />
          </Field>
        ))}
      </div>
    </div>
  );
}
