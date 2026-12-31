import { useState } from 'react';
import { Plus } from 'lucide-react';
import type { ProviderInfo } from '../types';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from '@/components/ui/empty';
import { Notice, SettingsHeading } from './settings-common';
import { ProviderCard } from './providers/ProviderCard';
import { CacheProfileEditor } from './providers/CacheProfileEditor';
import { ProviderFormCard } from './providers/ProviderFormCard';
import { useProviderEditor, useProviderHealth } from './providers/useProviderSettings';
import type { ProviderTestResult } from './providers/types';

function ProviderRemoveDialog({ editor }: { editor: ReturnType<typeof useProviderEditor> }) {
  return (
    <AlertDialog
      open={!!editor.confirm}
      onOpenChange={(open) => {
        if (!open) editor.setConfirm(null);
      }}
    >
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>请确认</AlertDialogTitle>
          <AlertDialogDescription className="leading-6">{editor.confirm?.text}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>再想想</AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            onClick={() => {
              editor.confirm?.onOk();
              editor.setConfirm(null);
            }}
          >
            删除
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

function ProviderCardsAndEmpty({
  providers,
  health,
  editor,
}: {
  providers: ProviderInfo[];
  health: ReturnType<typeof useProviderHealth>;
  editor: ReturnType<typeof useProviderEditor>;
}) {
  return (
    <>
      {providers.map((provider) => (
        <ProviderCard
          key={provider.id}
          provider={provider}
          isDefault={providers[0]?.id === provider.id}
          testResult={health.testResult[provider.id]}
          diagnostic={health.diagnostics[provider.id]}
          checking={health.checkingId === provider.id}
          toggling={health.togglingId === provider.id}
          onToggle={() => void health.toggle(provider)}
          onCheckTools={() => void health.checkTools(provider)}
          onTest={() => void health.runTest(provider)}
          onDiagnostic={() => void health.runDiagnostic(provider)}
          onEdit={() => editor.startEdit(provider)}
          onRemove={() => editor.remove(provider)}
        />
      ))}
      {providers.length === 0 && !editor.creating && (
        <Empty>
          <EmptyHeader>
            <EmptyTitle>尚未配置 Provider</EmptyTitle>
            <EmptyDescription>添加模型提供商后即可开始对话。</EmptyDescription>
          </EmptyHeader>
          <Button variant="outline" onClick={editor.startCreate}>
            <Plus data-icon="inline-start" />
            新增 Provider
          </Button>
        </Empty>
      )}
    </>
  );
}

export default function ProvidersSection({ providers, onChanged }: { providers: ProviderInfo[]; onChanged: () => void }) {
  const [testResult, setTestResult] = useState<Record<string, ProviderTestResult>>({});
  const editor = useProviderEditor(onChanged, setTestResult);
  const health = useProviderHealth(onChanged, testResult, setTestResult);

  return (
    <>
      <SettingsHeading index="02" title="模型" description="选服务商、填 Key、选模型即可用；地址、协议与价格会自动带出。">
        <Button onClick={editor.startCreate}>
          <Plus data-icon="inline-start" />
          新增 Provider
        </Button>
      </SettingsHeading>
      {editor.msg && <Notice ok={editor.msg.ok}>{editor.msg.text}</Notice>}

      {(editor.creating || editor.editing) && (
        <ProviderFormCard
          creating={editor.creating}
          editing={editor.editing}
          form={editor.form}
          setForm={editor.setForm}
          busy={editor.busy}
          msg={editor.msg}
          models={editor.models}
          onSave={() => void editor.save()}
          onTest={() => void editor.test()}
          onPullModels={() => void editor.pullModels()}
          onCancel={editor.cancelEdit}
        />
      )}

      <ProviderCardsAndEmpty providers={providers} health={health} editor={editor} />

      <CacheProfileEditor providers={providers} onChanged={onChanged} />

      <ProviderRemoveDialog editor={editor} />
    </>
  );
}
