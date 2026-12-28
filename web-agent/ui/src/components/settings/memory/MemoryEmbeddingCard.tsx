import type { MemoryEmbeddingViewWire } from '@/generated/contracts';
import type { MemoryEmbeddingPatchInput } from '@/memory-governance-api';
import { EMBEDDING_SOURCE_LABELS } from './memory-embedding-draft';
import { useEmbeddingForm } from './useEmbeddingForm';
import MemoryEmbeddingFields from './MemoryEmbeddingFields';
import { EmbeddingActions, EmbeddingStatus } from './MemoryEmbeddingStatus';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';

interface Props {
  view: MemoryEmbeddingViewWire;
  busy: boolean;
  onSave: (patch: MemoryEmbeddingPatchInput) => Promise<boolean>;
}

function MemoryEmbeddingForm({ view, busy, onSave }: Props) {
  const form = useEmbeddingForm(view, busy, onSave);
  return (
    <form
      className="flex flex-col gap-3"
      data-testid="memory-embedding-form"
      onSubmit={(event) => {
        event.preventDefault();
        void form.submit();
      }}
    >
      <div className="flex items-start justify-between gap-3 rounded-xl border border-border/70 bg-muted/20 px-4 py-3">
        <div className="flex flex-col gap-0.5">
          <Label htmlFor="memory-embedding-enabled">启用本地 Embedding</Label>
          <p className="text-xs leading-relaxed text-muted-foreground">
            启用前需填写服务地址与模型名；关闭后仅使用本地 bigram 相似度，已有向量仍可用于查重。当前生效来源：
            {EMBEDDING_SOURCE_LABELS[view.source]}。
          </p>
        </div>
        <Switch
          id="memory-embedding-enabled"
          checked={form.draft.enabled}
          disabled={form.busy || form.testing}
          onCheckedChange={(checked) => form.patch({ enabled: checked })}
        />
      </div>
      <MemoryEmbeddingFields
        draft={form.draft}
        disabled={form.busy || form.testing}
        patch={form.patch}
        apiKeyRef={view.apiKeyRef}
        apiKeySource={view.apiKeySource}
      />
      <EmbeddingActions
        busy={form.busy}
        testing={form.testing}
        problem={form.problem}
        testResult={form.testResult}
        hasStoredKey={!!view.apiKeyRef}
        onClearKey={() => void form.clearKey()}
        onTest={() => void form.runTest()}
        onSave={() => void form.submit()}
      />
    </form>
  );
}

/** 本地 Embedding 设置：OpenAI 兼容服务、超时/维度/批大小与月度 token/成本预算，失败自动回退本地 bigram。 */
export default function MemoryEmbeddingCard({ view, busy, onSave }: Props) {
  return (
    <Card data-testid="memory-embedding-card">
      <CardHeader>
        <CardTitle>本地 Embedding 与月度预算</CardTitle>
        <CardDescription>
          接入本机 Ollama、vLLM 或任意 OpenAI 兼容 /embeddings
          服务，用于语义查重、语义冲突检测与向量召回；超预算、维度不符或请求失败时自动回退本地 bigram，不阻断记忆写入。
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <EmbeddingStatus view={view} />
        <MemoryEmbeddingForm view={view} busy={busy} onSave={onSave} />
      </CardContent>
    </Card>
  );
}
