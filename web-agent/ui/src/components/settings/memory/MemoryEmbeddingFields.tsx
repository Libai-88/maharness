import type { MemoryEmbeddingViewWire } from '@/generated/contracts';
import type { EmbeddingDraft } from './memory-embedding-draft';
import { EMBEDDING_KEY_SOURCE_LABELS } from './memory-embedding-draft';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';

interface InputProps {
  id: string;
  label: string;
  value: string;
  type?: 'text' | 'number' | 'url' | 'password';
  min?: number;
  max?: number;
  step?: number;
  placeholder?: string;
  hint?: string;
  disabled: boolean;
  onChange: (value: string) => void;
}

function EmbeddingInput(props: InputProps) {
  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={props.id}>{props.label}</Label>
      <Input
        id={props.id}
        type={props.type ?? 'text'}
        min={props.min}
        max={props.max}
        step={props.step}
        placeholder={props.placeholder}
        value={props.value}
        disabled={props.disabled}
        onChange={(event) => props.onChange(event.target.value)}
      />
      {props.hint && <p className="text-xs text-muted-foreground">{props.hint}</p>}
    </div>
  );
}

interface FieldsProps {
  draft: EmbeddingDraft;
  disabled: boolean;
  patch: (value: Partial<EmbeddingDraft>) => void;
}

interface EndpointProps extends FieldsProps {
  apiKeyRef?: string;
  apiKeySource?: MemoryEmbeddingViewWire['apiKeySource'];
}

interface SecretProps extends FieldsProps {
  apiKeyRef?: string;
  apiKeySource?: MemoryEmbeddingViewWire['apiKeySource'];
}

function EmbeddingKeyFields({ draft, disabled, patch, apiKeyRef, apiKeySource }: SecretProps) {
  const sourceLabel = apiKeySource ? EMBEDDING_KEY_SOURCE_LABELS[apiKeySource] : '未配置';
  return (
    <>
      <EmbeddingInput
        id="memory-embedding-api-key"
        label="API Key（写入本机加密保管库，一次性输入，保存后不回显）"
        type="password"
        placeholder={apiKeyRef ? '留空保持保管库中已存密钥不变' : '可留空；不填则回退环境变量'}
        hint={
          apiKeyRef
            ? `当前保管库引用 ${apiKeyRef} · 密钥来源：${sourceLabel}。明文只随本次请求送入本机加密保管库，不写入 memory.json。`
            : `当前密钥来源：${sourceLabel}。填写后自动写入本机加密保管库并改为引用读取，不在磁盘保存明文。`
        }
        value={draft.apiKey}
        disabled={disabled}
        onChange={(value) => patch({ apiKey: value })}
      />
      <EmbeddingInput
        id="memory-embedding-api-key-env"
        label="API Key 环境变量名（无保管库密钥时回退）"
        placeholder="EMBEDDING_API_KEY（可留空）"
        hint="仅在未配置保管库密钥时从进程环境读取，密钥本身不写入磁盘。"
        value={draft.apiKeyEnv}
        disabled={disabled}
        onChange={(value) => patch({ apiKeyEnv: value })}
      />
    </>
  );
}

function EndpointFields({ draft, disabled, patch, apiKeyRef, apiKeySource }: EndpointProps) {
  return (
    <>
      <EmbeddingInput
        id="memory-embedding-base-url"
        label="Base URL（OpenAI 兼容 /embeddings 根地址）"
        type="url"
        placeholder="http://127.0.0.1:11434/v1"
        value={draft.baseUrl}
        disabled={disabled}
        onChange={(value) => patch({ baseUrl: value })}
      />
      <EmbeddingInput
        id="memory-embedding-model"
        label="Embedding 模型名"
        placeholder="nomic-embed-text"
        value={draft.model}
        disabled={disabled}
        onChange={(value) => patch({ model: value })}
      />
      <EmbeddingKeyFields draft={draft} disabled={disabled} patch={patch} apiKeyRef={apiKeyRef} apiKeySource={apiKeySource} />
    </>
  );
}

function RuntimeFields({ draft, disabled, patch }: FieldsProps) {
  return (
    <>
      <EmbeddingInput
        id="memory-embedding-timeout"
        label="超时时间（毫秒，1000–120000）"
        type="number"
        min={1000}
        max={120000}
        step={1000}
        value={draft.timeoutMs}
        disabled={disabled}
        onChange={(value) => patch({ timeoutMs: value })}
      />
      <EmbeddingInput
        id="memory-embedding-dimensions"
        label="向量维度（0–16384）"
        type="number"
        min={0}
        max={16384}
        step={1}
        hint="0 表示不校验维度。"
        value={draft.dimensions}
        disabled={disabled}
        onChange={(value) => patch({ dimensions: value })}
      />
      <EmbeddingInput
        id="memory-embedding-batch-size"
        label="批大小（1–16）"
        type="number"
        min={1}
        max={16}
        step={1}
        value={draft.batchSize}
        disabled={disabled}
        onChange={(value) => patch({ batchSize: value })}
      />
    </>
  );
}

function BudgetFields({ draft, disabled, patch }: FieldsProps) {
  return (
    <>
      <EmbeddingInput
        id="memory-embedding-max-tokens"
        label="月度 token 预算（0 表示不限）"
        type="number"
        min={0}
        max={1_000_000_000}
        step={10000}
        value={draft.maxTokensPerMonth}
        disabled={disabled}
        onChange={(value) => patch({ maxTokensPerMonth: value })}
      />
      <EmbeddingInput
        id="memory-embedding-max-cost"
        label="月度成本预算 USD（0 表示不限）"
        type="number"
        min={0}
        max={1_000_000}
        step={0.5}
        value={draft.maxCostPerMonthUsd}
        disabled={disabled}
        onChange={(value) => patch({ maxCostPerMonthUsd: value })}
      />
      <EmbeddingInput
        id="memory-embedding-price"
        label="每百万 token 单价 USD（0–100000）"
        type="number"
        min={0}
        max={100_000}
        step={0.01}
        hint="用于估算月度成本；本地模型通常填 0。"
        value={draft.pricePerMillionTokens}
        disabled={disabled}
        onChange={(value) => patch({ pricePerMillionTokens: value })}
      />
    </>
  );
}

/** 本地 Embedding 表单字段：连接参数 + 预算参数。 */
export default function MemoryEmbeddingFields({ draft, disabled, patch, apiKeyRef, apiKeySource }: EndpointProps) {
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <EndpointFields draft={draft} disabled={disabled} patch={patch} apiKeyRef={apiKeyRef} apiKeySource={apiKeySource} />
      <RuntimeFields draft={draft} disabled={disabled} patch={patch} />
      <BudgetFields draft={draft} disabled={disabled} patch={patch} />
    </div>
  );
}
