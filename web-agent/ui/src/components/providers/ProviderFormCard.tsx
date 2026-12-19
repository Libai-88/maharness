import type { Dispatch, ReactNode, SetStateAction } from 'react';
import { useState } from 'react';
import { Check, ChevronsUpDown } from 'lucide-react';
import type { ProviderForm, ProviderInfo, PulledModel } from '../../types';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from '@/components/ui/card';
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from '@/components/ui/command';
import { Field, FieldGroup, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Spinner } from '@/components/ui/spinner';
import { EMPTY, PROVIDER_PRESETS } from '../settings-common';
import type { ProviderBusy, ProviderNotice } from './types';

type FormProps = {
  form: ProviderForm;
  setForm: Dispatch<SetStateAction<ProviderForm>>;
};

function ProviderPresetButtons({ form, setForm }: FormProps) {
  return (
    <div className="provider-presets mb-1 flex flex-wrap gap-2">
      {PROVIDER_PRESETS.map((preset) => (
        <Button
          key={preset.label}
          type="button"
          size="sm"
          variant="outline"
          onClick={() => setForm({ ...EMPTY, ...preset, apiKey: form.apiKey })}
        >
          {preset.label}
        </Button>
      ))}
    </div>
  );
}

function ProviderFormSection({ index, title, children }: { index: string; title: string; children: ReactNode }) {
  return (
    <section className="settings-form-section">
      <header className="settings-form-section-head">
        <span className="settings-form-index" aria-hidden="true">
          {index}
        </span>
        <span className="settings-form-section-title">{title}</span>
      </header>
      {children}
    </section>
  );
}

function ProviderBasicsFields({ form, setForm, editing, isLocal }: FormProps & { editing: ProviderInfo | null; isLocal: boolean }) {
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

function ProviderModelFields({ form, setForm }: FormProps) {
  return (
    <>
      <Field className="md:col-span-2">
        <FieldLabel htmlFor="provider-model">模型名</FieldLabel>
        <Input
          id="provider-model"
          placeholder="输入模型 ID，或拉取后选择"
          value={form.model}
          onChange={(e) => setForm({ ...form, model: e.target.value })}
        />
      </Field>
      <Field>
        <FieldLabel htmlFor="provider-price-in">输入价格（USD / 1M tokens）</FieldLabel>
        <Input
          id="provider-price-in"
          inputMode="decimal"
          value={form.priceIn ?? ''}
          onChange={(e) => setForm({ ...form, priceIn: e.target.value })}
        />
      </Field>
      <Field>
        <FieldLabel htmlFor="provider-price-out">输出价格（USD / 1M tokens）</FieldLabel>
        <Input
          id="provider-price-out"
          inputMode="decimal"
          value={form.priceOut ?? ''}
          onChange={(e) => setForm({ ...form, priceOut: e.target.value })}
        />
      </Field>
    </>
  );
}

function ProviderModelPicker({
  models,
  selected,
  onPick,
}: {
  models: PulledModel[];
  selected: string;
  onPick: (model: PulledModel) => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          variant="outline"
          className="provider-model-picker mt-4 w-full justify-between"
          role="combobox"
          aria-label={`选择已拉取的模型（${models.length}）`}
          aria-expanded={open}
        >
          选择已拉取的模型（{models.length}）<ChevronsUpDown data-icon="inline-end" />
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-[var(--radix-popover-trigger-width)] p-0" align="start" aria-label="选择已拉取的模型">
        <Command>
          <CommandInput placeholder="搜索模型…" aria-label="搜索已拉取的模型" />
          <CommandList>
            <CommandEmpty>无匹配模型</CommandEmpty>
            <CommandGroup heading="可用模型">
              {models.map((model) => (
                <CommandItem
                  key={model.id}
                  value={model.id}
                  onSelect={() => {
                    onPick(model);
                    setOpen(false);
                  }}
                  title={`上下文 ${model.contextWindow} · 最大输出 ${model.maxOutput} · $${model.priceIn}/$${model.priceOut} per 1M`}
                >
                  <span className="min-w-0 flex-1 truncate">{model.id}</span>
                  {model.vision && <Badge variant="secondary">视觉</Badge>}
                  {model.tools && <Badge variant="secondary">工具</Badge>}
                  {model.reasoning && <Badge variant="secondary">推理</Badge>}
                  {selected === model.id && <Check />}
                </CommandItem>
              ))}
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}

function ProviderFormFooter({
  busy,
  onSave,
  onTest,
  onPullModels,
  onCancel,
}: {
  busy: ProviderBusy;
  onSave: () => void;
  onTest: () => void;
  onPullModels: () => void;
  onCancel: () => void;
}) {
  return (
    <CardFooter className="provider-form-footer flex-wrap gap-2">
      <Button onClick={onSave} disabled={busy !== null}>
        {busy === 'save' && <Spinner data-icon="inline-start" />}保存
      </Button>
      <Button variant="outline" onClick={onPullModels} disabled={busy !== null}>
        {busy === 'pull' && <Spinner data-icon="inline-start" />}拉取模型列表
      </Button>
      <Button variant="outline" onClick={onTest} disabled={busy !== null}>
        {busy === 'test' && <Spinner data-icon="inline-start" />}测试连接
      </Button>
      <Button variant="ghost" disabled={busy !== null} onClick={onCancel}>
        取消
      </Button>
    </CardFooter>
  );
}

function applyPickedModel(form: ProviderForm, setForm: Dispatch<SetStateAction<ProviderForm>>, model: PulledModel) {
  setForm({
    ...form,
    model: model.id,
    priceIn: form.priceIn?.trim() ? form.priceIn : String(model.priceIn ?? ''),
    priceOut: form.priceOut?.trim() ? form.priceOut : String(model.priceOut ?? ''),
  });
}

interface ProviderFormCardProps {
  creating: boolean;
  editing: ProviderInfo | null;
  form: ProviderForm;
  setForm: Dispatch<SetStateAction<ProviderForm>>;
  busy: ProviderBusy;
  msg: ProviderNotice | null;
  models: PulledModel[];
  onSave: () => void;
  onTest: () => void;
  onPullModels: () => void;
  onCancel: () => void;
}

export function ProviderFormCard({
  creating,
  editing,
  form,
  setForm,
  busy,
  msg,
  models,
  onSave,
  onTest,
  onPullModels,
  onCancel,
}: ProviderFormCardProps) {
  // 本地网关（Ollama 等）无需 API Key——校验与占位提示随协议切换
  const isLocal = (form.protocol ?? 'openai') === 'ollama';

  return (
    <Card className="settings-card provider-form-card">
      <CardHeader>
        <p className="settings-form-kicker">Provider 配置单</p>
        <CardTitle>{creating ? '新增 Provider' : `编辑 · ${editing?.label ?? ''}`}</CardTitle>
        <CardDescription>保存后即可在对话中切换模型。</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-5">
        {creating && <ProviderPresetButtons form={form} setForm={setForm} />}
        <ProviderFormSection index="01" title="身份与连接">
          <FieldGroup className="grid grid-cols-1 gap-4 md:grid-cols-2">
            <ProviderBasicsFields form={form} setForm={setForm} editing={editing} isLocal={isLocal} />
          </FieldGroup>
        </ProviderFormSection>
        <ProviderFormSection index="02" title="模型与计费">
          <FieldGroup className="grid grid-cols-1 gap-4 md:grid-cols-2">
            <ProviderModelFields form={form} setForm={setForm} />
          </FieldGroup>
        </ProviderFormSection>
        {msg && !msg.ok && (
          <p className="mt-4 text-sm text-muted-foreground">
            检查 Base URL 与 API Key，再点击“测试连接”。失败时可用“拉取模型列表”确认服务端返回的模型 ID。凭据只保存在本机配置中。
          </p>
        )}
        {models.length > 0 && (
          <ProviderModelPicker models={models} selected={form.model} onPick={(model) => applyPickedModel(form, setForm, model)} />
        )}
        {isLocal && (
          <p className="mt-4 text-sm text-muted-foreground">
            本地网关提示：本机模式直接连接即可；Key 留空，地址填 http://localhost:11434/v1（Ollama 默认端口）。
          </p>
        )}
      </CardContent>
      <ProviderFormFooter busy={busy} onSave={onSave} onTest={onTest} onPullModels={onPullModels} onCancel={onCancel} />
    </Card>
  );
}
