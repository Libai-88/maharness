import type { Dispatch, SetStateAction } from 'react';
import { useState } from 'react';
import { Check, ChevronsUpDown } from 'lucide-react';
import type { ProviderForm, ProviderInfo, PulledModel } from '../../types';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from '@/components/ui/card';
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from '@/components/ui/command';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Spinner } from '@/components/ui/spinner';
import { EMPTY, PROVIDER_PRESETS } from '../settings-common';
import { ProviderCredentialsSection, ProviderModelSection } from './ProviderFormSections';
import type { ProviderBusy, ProviderNotice } from './types';

type FormProps = { form: ProviderForm; setForm: Dispatch<SetStateAction<ProviderForm>> };

function ProviderPresetButtons({ form, setForm, brand, onBrand }: FormProps & { brand: string; onBrand: (label: string) => void }) {
  return (
    <div className="mb-1">
      <p className="mb-2 text-[11px] font-medium tracking-wide text-muted-foreground">第一步：选择服务商</p>
      <div className="provider-presets grid grid-cols-2 gap-1.5 md:grid-cols-4">
        {PROVIDER_PRESETS.map((preset) => (
          <Button
            key={preset.label}
            type="button"
            size="sm"
            variant={brand === preset.label ? 'default' : 'outline'}
            className="justify-center"
            onClick={() => {
              onBrand(preset.label);
              setForm({ ...EMPTY, ...preset, apiKey: form.apiKey });
            }}
          >
            {preset.label}
          </Button>
        ))}
        <Button
          type="button"
          size="sm"
          variant={brand === '自定义' ? 'default' : 'outline'}
          className="justify-center"
          onClick={() => onBrand('自定义')}
        >
          自定义
        </Button>
      </div>
    </div>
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
  onSaveLabel,
  onTest,
  onPullModels,
  onCancel,
}: {
  busy: ProviderBusy;
  onSave: () => void;
  onSaveLabel: string;
  onTest: () => void;
  onPullModels: () => void;
  onCancel: () => void;
}) {
  return (
    <CardFooter className="provider-form-footer flex-wrap gap-2">
      <Button onClick={onSave} disabled={busy !== null}>
        {busy === 'save' && <Spinner data-icon="inline-start" />}
        {onSaveLabel}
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
  const isLocal = (form.protocol ?? 'openai') === 'ollama';
  const [brand, setBrand] = useState('自定义');
  const preset = creating ? PROVIDER_PRESETS.find((item) => item.label === brand) : undefined;

  return (
    <Card className="settings-card provider-form-card">
      <CardHeader>
        <p className="settings-form-kicker">Provider 配置单</p>
        <CardTitle>{creating ? '新增 Provider' : `编辑 · ${editing?.label ?? ''}`}</CardTitle>
        <CardDescription>
          {creating ? '选服务商、填 Key、选模型即可用；地址、协议与价格会自动带出。' : '保存后即可在对话中切换模型。'}
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-5">
        {creating && <ProviderPresetButtons form={form} setForm={setForm} brand={brand} onBrand={setBrand} />}
        <ProviderCredentialsSection form={form} setForm={setForm} editing={editing} preset={preset} />
        <ProviderModelSection form={form} setForm={setForm} />
        {msg && !msg.ok && (
          <p className="text-sm text-muted-foreground">
            检查 Base URL 与 API Key 后再试；失败时可用「拉取模型列表」确认服务端返回的模型 ID。凭据只保存在本机配置中。
          </p>
        )}
        {models.length > 0 && (
          <ProviderModelPicker models={models} selected={form.model} onPick={(model) => applyPickedModel(form, setForm, model)} />
        )}
        {isLocal && (
          <p className="text-sm text-muted-foreground">
            本地网关提示：本机模式直接连接即可；Key 留空，地址默认 http://localhost:11434/v1（Ollama 默认端口）。
          </p>
        )}
      </CardContent>
      <ProviderFormFooter
        busy={busy}
        onSave={onSave}
        onSaveLabel={creating ? '保存并测试' : '保存'}
        onTest={onTest}
        onPullModels={onPullModels}
        onCancel={onCancel}
      />
    </Card>
  );
}
