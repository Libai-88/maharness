import type { ContextSettings } from './useContextSettings';

function policyText(policy: string): string {
  return policy === 'off' ? '关闭' : policy === 'economy' ? '经济' : policy === 'aggressive' ? '积极' : '自动';
}

/** 设置页「三层缓存」L3 策略控件：策略 / 长 TTL / 24h 保留。 */
export default function L3CacheControls({ settings }: { settings: ContextSettings }) {
  const { cfg, saving, l3Policy, l3LongTtl, l3Retention, patch } = settings;
  const gpt56Explicit = cfg?.cache.l3?.gpt56Explicit ?? false;
  const disabled = !cfg || saving || l3Policy === 'off';
  const update = (next: { policy?: ContextSettings['l3Policy']; longTtl?: boolean; retention?: boolean; gpt56Explicit?: boolean }) => {
    const policy = next.policy ?? l3Policy;
    return patch(
      {
        cache: {
          l3: {
            policy,
            longTtl: next.longTtl ?? l3LongTtl,
            retention: next.retention ?? l3Retention,
            gpt56Explicit: next.gpt56Explicit ?? gpt56Explicit,
            defaultTtl: cfg?.cache.l3?.defaultTtl ?? null,
            maxWritePremiumUsd: cfg?.cache.l3?.maxWritePremiumUsd ?? null,
          },
        },
      },
      `L3 缓存策略 → ${policyText(policy)}`,
    );
  };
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
      <label className="settings-cache-check">
        <input type="checkbox" checked={l3LongTtl} disabled={disabled} onChange={(e) => void update({ longTtl: e.target.checked })} />长 TTL
      </label>
      <label className="settings-cache-check">
        <input type="checkbox" checked={l3Retention} disabled={disabled} onChange={(e) => void update({ retention: e.target.checked })} />
        24h 保留
      </label>
      <label className="settings-cache-check" title="GPT-5.6+ 实验项：发送 prompt_cache_options.mode=explicit；网关不支持时自动降级并记住">
        <input
          type="checkbox"
          checked={gpt56Explicit}
          disabled={disabled}
          onChange={(e) => void update({ gpt56Explicit: e.target.checked })}
        />
        显式断点
      </label>
    </div>
  );
}
