import type { Dispatch, SetStateAction } from 'react';
import type { ProviderForm, ProviderInfo } from '../../types';
import { Field, FieldGroup, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { ProviderFormSection } from './ProviderFormSection';

type FormProps = { form: ProviderForm; setForm: Dispatch<SetStateAction<ProviderForm>> };

export interface ProviderPresetInfo {
  label: string;
  baseUrl: string;
  model: string;
  protocol: string;
}

function ProviderIdentityFields({
  form,
  setForm,
  editing,
  isLocal,
  hideKey,
}: FormProps & { editing: ProviderInfo | null; isLocal: boolean; hideKey?: boolean }) {
  return (
    <>
      <Field>
        <FieldLabel htmlFor="provider-label">Provider 名称</FieldLabel>
        <Input
          id="provider-label"
          placeholder="如 DeepSeek"
          value={form.label}
          onChange={(e) => setForm({ ...form, label: e.target.value })}
        />
      </Field>
      <Field>
        <FieldLabel htmlFor="provider-base">Base URL</FieldLabel>
        <Input
          id="provider-base"
          placeholder={isLocal ? 'http://localhost:11434/v1' : 'https://api.deepseek.com'}
          value={form.baseUrl}
          onChange={(e) => setForm({ ...form, baseUrl: e.target.value })}
        />
      </Field>
      {!hideKey && (
        <Field>
          <FieldLabel htmlFor="provider-key">API Key</FieldLabel>
          <Input
            id="provider-key"
            placeholder={isLocal ? '本地网关可留空' : editing ? '留空保留已保存的密钥' : '输入 API Key'}
            type="password"
            autoComplete="off"
            value={form.apiKey}
            onChange={(e) => setForm({ ...form, apiKey: e.target.value })}
          />
        </Field>
      )}
      <Field>
        <FieldLabel htmlFor="provider-protocol">协议类型</FieldLabel>
        <Select value={form.protocol ?? 'openai'} onValueChange={(value) => setForm({ ...form, protocol: value })}>
          <SelectTrigger id="provider-protocol" className="w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectGroup>
              <SelectItem value="openai">OpenAI 兼容（多数网关/国产）</SelectItem>
              <SelectItem value="anthropic">Anthropic 原生</SelectItem>
              <SelectItem value="gemini">Gemini 原生</SelectItem>
              <SelectItem value="ollama">Ollama 本地</SelectItem>
            </SelectGroup>
          </SelectContent>
        </Select>
      </Field>
    </>
  );
}

export function ProviderCredentialsSection({
  form,
  setForm,
  editing,
  preset,
}: FormProps & { editing: ProviderInfo | null; preset?: ProviderPresetInfo }) {
  const isLocal = (form.protocol ?? 'openai') === 'ollama';
  const compact = preset && preset.protocol !== 'ollama';
  return (
    <ProviderFormSection index="01" title={compact ? `${preset.label} 凭据` : '身份与连接'}>
      {compact ? (
        <FieldGroup className="grid grid-cols-1 gap-4">
          <Field>
            <FieldLabel htmlFor="provider-key">API Key</FieldLabel>
            <Input
              id="provider-key"
              placeholder="粘贴 API Key"
              type="password"
              autoComplete="off"
              value={form.apiKey}
              onChange={(e) => setForm({ ...form, apiKey: e.target.value })}
            />
          </Field>
          <p className="text-xs text-muted-foreground">
            已自动匹配 {preset.protocol} 协议与 {preset.baseUrl}
          </p>
        </FieldGroup>
      ) : (
        <FieldGroup className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <ProviderIdentityFields form={form} setForm={setForm} editing={editing} isLocal={isLocal} />
        </FieldGroup>
      )}
      {compact && (
        <details className="mt-3 rounded-lg border border-border/70 bg-secondary/20 px-3 py-2">
          <summary className="cursor-pointer select-none text-xs text-muted-foreground">高级：名称 / 地址 / 协议（已自动填入）</summary>
          <div className="pt-3">
            <FieldGroup className="grid grid-cols-1 gap-4 md:grid-cols-2">
              <ProviderIdentityFields form={form} setForm={setForm} editing={editing} isLocal={isLocal} hideKey />
            </FieldGroup>
          </div>
        </details>
      )}
    </ProviderFormSection>
  );
}

export function ProviderModelSection({ form, setForm }: FormProps) {
  return (
    <ProviderFormSection index="02" title="模型">
      <FieldGroup className="grid grid-cols-1 gap-4 md:grid-cols-2">
        <Field className="md:col-span-2">
          <FieldLabel htmlFor="provider-model">模型名</FieldLabel>
          <Input
            id="provider-model"
            placeholder="输入模型 ID，或拉取后选择"
            value={form.model}
            onChange={(e) => setForm({ ...form, model: e.target.value })}
          />
        </Field>
      </FieldGroup>
      <p className="mt-2 text-xs text-muted-foreground">不知道模型 ID？点下方「拉取模型列表」，从可用模型里直接选。</p>
      <details className="mt-3 rounded-lg border border-border/70 bg-secondary/20 px-3 py-2">
        <summary className="cursor-pointer select-none text-xs text-muted-foreground">高级：调用价格（用于成本估算，可留空）</summary>
        <div className="pt-3">
          <FieldGroup className="grid grid-cols-1 gap-4 md:grid-cols-2">
            <Field>
              <FieldLabel htmlFor="provider-price-in">输入价格（USD / 1M tokens，可选）</FieldLabel>
              <Input
                id="provider-price-in"
                inputMode="decimal"
                placeholder="选到已知模型会自动带入"
                value={form.priceIn ?? ''}
                onChange={(e) => setForm({ ...form, priceIn: e.target.value })}
              />
            </Field>
            <Field>
              <FieldLabel htmlFor="provider-price-out">输出价格（USD / 1M tokens，可选）</FieldLabel>
              <Input
                id="provider-price-out"
                inputMode="decimal"
                placeholder="留空按默认估算"
                value={form.priceOut ?? ''}
                onChange={(e) => setForm({ ...form, priceOut: e.target.value })}
              />
            </Field>
          </FieldGroup>
        </div>
      </details>
    </ProviderFormSection>
  );
}
