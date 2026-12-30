import { Button } from '@/components/ui/button';
import type { PackageLockEntry, PackageReviewPreview } from '../../open-ecosystem-api';

export function ReviewDetails({
  preview,
  allowRisk,
  onToggleRisk,
}: {
  preview: PackageReviewPreview;
  allowRisk: boolean;
  onToggleRisk: (v: boolean) => void;
}) {
  const highRisk = preview.riskSeverity === 'critical' || preview.riskSeverity === 'high';
  return (
    <div className="space-y-2 rounded-md border p-3 text-xs" data-testid="package-review">
      <div className="flex flex-wrap items-center gap-2">
        <strong>{preview.name}</strong>
        <span className="text-muted-foreground">
          v{preview.version} · id={preview.pluginId}
        </span>
        <span className="rounded bg-muted px-1.5 py-0.5">
          风险 {preview.riskSeverity}（{preview.riskScore}）
        </span>
      </div>
      {preview.permissions.map((p) => (
        <span
          key={p}
          className={`mr-1 inline-block rounded px-1.5 py-0.5 ${preview.addedPermissions.includes(p) ? 'bg-amber-100 text-amber-900' : 'bg-muted'}`}
        >
          {preview.addedPermissions.includes(p) ? `+ ${p}` : p}
        </span>
      ))}
      {preview.lifecycleScripts.length > 0 && (
        <div className="rounded border border-red-300 bg-red-50 p-2 text-red-800" role="alert" data-testid="lifecycle-warning">
          <div className="font-semibold">npm 生命周期脚本（安装 0 执行，仅静态展示）：</div>
          {preview.lifecycleScripts.map((s) => (
            <div key={s.name} className="font-mono">
              {s.name}: {s.command}
            </div>
          ))}
        </div>
      )}
      {preview.blockingErrors.map((e) => (
        <div key={e} className="text-red-700" role="alert">
          阻断：{e}
        </div>
      ))}
      {highRisk && (
        <label className="flex items-center gap-2 pt-1">
          <input type="checkbox" checked={allowRisk} onChange={(e) => onToggleRisk(e.target.checked)} />
          <span>我已审阅并接受 high/critical 高风险权限（不勾选无法安装）</span>
        </label>
      )}
    </div>
  );
}

function MirrorSelect(props: { registryUrl: string; presets: Array<{ label: string; url: string }>; onRegistry: (v: string) => void }) {
  const known = props.presets.some((p) => p.url === props.registryUrl);
  const onSelect = (e: React.ChangeEvent<HTMLSelectElement>) => {
    if (e.target.value !== '__custom__') props.onRegistry(e.target.value);
  };
  return (
    <select
      className="rounded-md border px-2 py-1.5 text-xs"
      value={known ? props.registryUrl : '__custom__'}
      onChange={onSelect}
      aria-label="npm 镜像源"
    >
      {props.presets.map((p) => (
        <option key={p.url} value={p.url}>
          {p.label}
        </option>
      ))}
      <option value="__custom__">自定义</option>
    </select>
  );
}

function PackageToolbar(props: {
  source: string;
  onSource: (v: string) => void;
  registryUrl: string;
  onRegistry: (v: string) => void;
  presets: Array<{ label: string; url: string }>;
  netStatus: string;
  disabled: boolean;
  onCheck: () => void;
  onPreview: () => void;
}) {
  return (
    <div className="space-y-1.5">
      <div className="flex flex-wrap items-center gap-2">
        <input
          className="min-w-[240px] flex-1 rounded-md border px-2.5 py-1.5 text-sm"
          placeholder="npm 包名、.tgz 路径或 git URL"
          value={props.source}
          onChange={(e) => props.onSource(e.target.value)}
          aria-label="插件包来源"
        />
        <MirrorSelect registryUrl={props.registryUrl} presets={props.presets} onRegistry={props.onRegistry} />
        <input
          className="w-48 rounded-md border px-2 py-1.5 text-xs"
          value={props.registryUrl}
          onChange={(e) => props.onRegistry(e.target.value)}
          aria-label="镜像地址"
        />
        <Button type="button" variant="outline" size="sm" disabled={props.disabled} onClick={props.onCheck}>
          检测镜像
        </Button>
        <Button type="button" size="sm" disabled={props.disabled || !props.source.trim()} onClick={props.onPreview}>
          下载与预检
        </Button>
      </div>
      {props.netStatus && <div className="text-xs text-muted-foreground">{props.netStatus}</div>}
    </div>
  );
}

export default function PluginPackageShell(props: {
  source: string;
  setSource: (v: string) => void;
  registryUrl: string;
  setRegistryUrl: (v: string) => void;
  presets: Array<{ label: string; url: string }>;
  netStatus: string;
  busy: boolean;
  preview: PackageReviewPreview | null;
  allowRisk: boolean;
  setAllowRisk: (v: boolean) => void;
  installed: PackageLockEntry[];
  highRisk: boolean;
  onPreview: () => Promise<void>;
  onCheck: () => Promise<void>;
  onInstall: () => Promise<void>;
}) {
  return (
    <section className="space-y-3 rounded-lg border p-4" aria-labelledby="pkg-install-title">
      <h2 id="pkg-install-title" className="text-base font-semibold">
        标准插件包安装（npm / git / 本地 .tgz）
      </h2>
      <p className="text-xs text-muted-foreground">纯解包安装 + 预检权限/风险审查，绝不执行 npm 生命周期脚本。</p>
      <PackageToolbar
        source={props.source}
        onSource={props.setSource}
        registryUrl={props.registryUrl}
        onRegistry={props.setRegistryUrl}
        presets={props.presets}
        netStatus={props.netStatus}
        disabled={props.busy}
        onCheck={() => void props.onCheck()}
        onPreview={() => void props.onPreview()}
      />
      {props.preview && <ReviewDetails preview={props.preview} allowRisk={props.allowRisk} onToggleRisk={props.setAllowRisk} />}
      {props.preview && (
        <Button
          type="button"
          size="sm"
          disabled={props.busy || props.preview.blockingErrors.length > 0 || (props.highRisk && !props.allowRisk)}
          onClick={() => void props.onInstall()}
        >
          {props.busy ? '处理中…' : `确认安装 ${props.preview.pluginId}`}
        </Button>
      )}
      {props.installed.length > 0 && (
        <div className="text-xs text-muted-foreground" data-testid="package-lock-list">
          已装外部包：{props.installed.map((p) => `${p.pluginId}@${p.version}`).join('、')}
        </div>
      )}
    </section>
  );
}
