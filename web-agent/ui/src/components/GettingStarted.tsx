import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { providersApi, workspacesApi } from '../api';
import { runsApi, type WorkspacePermission } from '../run-api';
import type { ProviderInfo } from '../types';
import type { WorkspaceInfo } from '../workspace-types';
import { workspaceLabel } from '../workspace-label';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { StepConfigure, StepConnect, StepPermission, StepRail, StepWorkspace } from './settings/OnboardingSteps';

export default function GettingStarted({
  providers,
  onModels,
  onChanged,
  onStart,
}: {
  providers: ProviderInfo[];
  onModels: () => void;
  onChanged: () => void;
  onStart?: () => void;
}) {
  const [step, setStep] = useState(0);
  const [selected, setSelected] = useState('');
  const [connection, setConnection] = useState<string>();
  const [workspaces, setWorkspaces] = useState<WorkspaceInfo[]>([]);
  const [permission, setPermission] = useState<WorkspacePermission>();
  const [path, setPath] = useState('');
  const [busy, setBusy] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const provider = providers.find((item) => item.id === selected) ?? providers.find((item) => item.enabled);
  const currentWorkspace = workspaces.find((item) => item.current);
  const ready = Boolean(provider && (provider.hasKey || provider.protocol === 'ollama') && currentWorkspace && permission);
  useEffect(() => {
    setConnection(undefined);
  }, [provider?.id, provider?.updatedAt]);
  const refreshWorkspace = async () => {
    const [items, current] = await Promise.all([workspacesApi.list(), runsApi.permission()]);
    setWorkspaces(items);
    setPermission(current);
  };
  useEffect(() => {
    void refreshWorkspace().catch((error) => toast.error(String(error)));
  }, []);
  const perform = async (action: () => Promise<void>) => {
    setBusy(true);
    try {
      await action();
    } catch (error) {
      toast.error(String(error));
    } finally {
      setBusy(false);
    }
  };
  const switchWorkspace = (value: string) =>
    void perform(async () => {
      await workspacesApi.switchTo(value);
      await refreshWorkspace();
    });
  const addWorkspace = () =>
    void perform(async () => {
      await workspacesApi.add(path.trim());
      await workspacesApi.switchTo(path.trim());
      setPath('');
      await refreshWorkspace();
    });
  if (ready && !expanded) {
    return (
      <Card data-testid="getting-started" data-state="ready" className="settings-card settings-onboarding settings-onboarding-ready">
        <CardHeader>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0">
              <CardTitle>开始使用 · 已就绪</CardTitle>
              <CardDescription>
                {provider?.label}
                {currentWorkspace ? ` · ${workspaceLabel(currentWorkspace)}` : ''} · 需要改配置时再展开四步清单
              </CardDescription>
            </div>
            <Button variant="outline" size="sm" onClick={() => setExpanded(true)}>
              继续配置
            </Button>
          </div>
        </CardHeader>
      </Card>
    );
  }
  return (
    <Card data-testid="getting-started" data-state={ready ? 'expanded' : 'setup'} className="settings-card settings-onboarding">
      <CardHeader>
        <CardTitle>开始使用</CardTitle>
        <CardDescription>按四步完成启用清单；每一步都可以随时回来调整。</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-5">
        <StepRail step={step} />
        <div className="settings-onboarding-body">
          {step === 0 && <StepConfigure provider={provider} onModels={onModels} />}
          {step === 1 && (
            <StepConnect
              providers={providers}
              provider={provider}
              connection={connection}
              busy={busy}
              onSelect={setSelected}
              onTest={() => void runConnectionTest(provider, perform, setConnection, onChanged)}
            />
          )}
          {step === 2 && (
            <StepWorkspace
              workspaces={workspaces}
              path={path}
              busy={busy}
              onSwitch={switchWorkspace}
              onPath={setPath}
              onAdd={addWorkspace}
            />
          )}
          {step === 3 && <StepPermission permission={permission} />}
        </div>
        <div className="settings-onboarding-foot">
          {ready && (
            <Button variant="ghost" disabled={busy} onClick={() => setExpanded(false)}>
              收起清单
            </Button>
          )}
          {step > 0 && (
            <Button variant="ghost" disabled={busy} onClick={() => setStep((value) => value - 1)}>
              上一步
            </Button>
          )}
          {step < 3 ? (
            <Button
              disabled={busy || !provider || (step === 1 && connection !== provider.id) || (step === 2 && !permission)}
              onClick={() => setStep((value) => value + 1)}
            >
              下一步
            </Button>
          ) : (
            <Button disabled={busy || !permission} onClick={onStart}>
              开始任务
            </Button>
          )}
        </div>
      </CardContent>
    </Card>
  );
}

/** 检测连接与工具调用：provider 可能尚未就绪，未就绪时直接跳过。 */
async function runConnectionTest(
  provider: ProviderInfo | undefined,
  perform: (action: () => Promise<void>) => Promise<void>,
  onConnected: (id: string) => void,
  onChanged: () => void,
) {
  if (!provider) return;
  await perform(async () => {
    const result = await providersApi.test({
      providerId: provider.id,
      baseUrl: provider.baseUrl,
      apiKey: '',
      model: provider.model,
      protocol: provider.protocol,
    });
    if (!result.ok) throw new Error(result.error ?? '连接失败');
    const check = await providersApi.checkTools(provider.id);
    onConnected(provider.id);
    if (check.status !== 'confirmed') toast.warning(check.reason ?? '工具能力未知，可继续配置；执行前请确认模型支持原生工具调用');
    onChanged();
  });
}
