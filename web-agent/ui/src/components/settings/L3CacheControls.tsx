import type { ContextSettings } from './useContextSettings';

function policyText(policy: string): string {
  return policy === 'off' ? '关闭' : policy === 'economy' ? '经济' : policy === 'aggressive' ? '积极' : '自动';
}

function L3Check(props: { label: string; title?: string; checked: boolean; disabled: boolean; onChange: (checked: boolean) => void }) {
  return (
    <label className="settings-cache-check" title={props.title}>
      <input type="checkbox" checked={props.checked} disabled={props.disabled} onChange={(e) => props.onChange(e.target.checked)} />
      {props.label}
    </label>
  );
}

interface L3Next {
  policy?: ContextSettings['l3Policy'];
  longTtl?: boolean;
  retention?: boolean;
  gpt56Explicit?: boolean;
  explicitResources?: boolean;
}

function patchL3(settings: ContextSettings, next: L3Next): Promise<void> {
  const { cfg, l3Policy, l3LongTtl, l3Retention, patch } = settings;
  const policy = next.policy ?? l3Policy;
  return patch(
    {
      cache: {
        l3: {
          policy,
          longTtl: next.longTtl ?? l3LongTtl,
          retention: next.retention ?? l3Retention,
          gpt56Explicit: next.gpt56Explicit ?? cfg?.cache.l3?.gpt56Explicit ?? false,
          explicitResources: next.explicitResources ?? cfg?.cache.l3?.explicitResources ?? false,
          defaultTtl: cfg?.cache.l3?.defaultTtl ?? null,
          maxWritePremiumUsd: cfg?.cache.l3?.maxWritePremiumUsd ?? null,
        },
      },
    },
    `L3 缓存策略 → ${policyText(policy)}`,
  );
}

/** 设置页「三层缓存」L3 策略控件：策略 / 长 TTL / 24h 保留 / 显式资源。 */
export default function L3CacheControls({ settings }: { settings: ContextSettings }) {
  const { cfg, saving, l3Policy, l3LongTtl, l3Retention } = settings;
  const gpt56Explicit = cfg?.cache.l3?.gpt56Explicit ?? false;
  const explicitResources = cfg?.cache.l3?.explicitResources ?? false;
  const disabled = !cfg || saving || l3Policy === 'off';
  const update = (next: L3Next) => patchL3(settings, next);
  return (
    <div className="settings-cache-l3-controls">
      <select
        aria-label="L3 缓存策略"
        className="settings-cache-select"
        value={l3Policy}
        disabled={!cfg || saving}
        onChange={(e) => void update({ policy: e.target.value as ContextSettings['l3Policy'] })}
      >
        <option value="auto">自动</option>
        <option value="economy">经济</option>
        <option value="aggressive">积极</option>
        <option value="off">关闭</option>
      </select>
      <L3Check label="长 TTL" checked={l3LongTtl} disabled={disabled} onChange={(v) => void update({ longTtl: v })} />
      <L3Check label="24h 保留" checked={l3Retention} disabled={disabled} onChange={(v) => void update({ retention: v })} />
      <L3Check
        label="显式断点"
        title="GPT-5.6+ 实验项：发送 prompt_cache_options.mode=explicit；网关不支持时自动降级并记住"
        checked={gpt56Explicit}
        disabled={disabled}
        onChange={(v) => void update({ gpt56Explicit: v })}
      />
      <L3Check
        label="显式资源"
        title="Gemini cachedContents / Qwen / Kimi 显式资源：默认关闭；网关不支持时自动回退自动缓存并记住"
        checked={explicitResources}
        disabled={disabled}
        onChange={(v) => void update({ explicitResources: v })}
      />
    </div>
  );
}
