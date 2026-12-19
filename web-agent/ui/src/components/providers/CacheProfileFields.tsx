import type { CacheProfilePreviewInfo } from '../../types';
import { CACHE_HINT_OPTIONS, CACHE_TTLS, type CacheProfileDraft } from './cache-profile-model';
import type { CacheProfileEntry } from './useCacheProfileEditor';

export function ModelSelectField({
  entries,
  value,
  onSelect,
}: {
  entries: CacheProfileEntry[];
  value: string;
  onSelect: (key: string) => void;
}) {
  return (
    <label className="settings-cache-field settings-cache-field-wide">
      <span>选择模型（provider@model）</span>
      <select className="settings-cache-select" value={value} onChange={(event) => onSelect(event.target.value)}>
        {entries.map((entry) => (
          <option key={entry.key} value={entry.key}>
            {entry.providerLabel} · {entry.model.modelId}
            {entry.model.cacheProfile ? '（已覆盖）' : ''}
          </option>
        ))}
      </select>
    </label>
  );
}

export function CacheProfileCoreFields({
  draft,
  onChange,
}: {
  draft: CacheProfileDraft;
  onChange: (patch: Partial<CacheProfileDraft>) => void;
}) {
  return (
    <>
      <label className="settings-cache-field">
        <span>缓存机制</span>
        <select className="settings-cache-select" value={draft.mechanism} onChange={(event) => onChange({ mechanism: event.target.value })}>
          <option value="">继承默认</option>
          <option value="automatic">automatic</option>
          <option value="breakpoint">breakpoint</option>
          <option value="explicit-resource">explicit-resource</option>
          <option value="none">none</option>
        </select>
      </label>
      <label className="settings-cache-field">
        <span>最小前缀 token</span>
        <input
          className="settings-cache-input"
          inputMode="numeric"
          value={draft.minPrefixTokens}
          placeholder="继承默认"
          onChange={(event) => onChange({ minPrefixTokens: event.target.value })}
        />
      </label>
      <label className="settings-cache-field">
        <span>读取倍率（×）</span>
        <input
          className="settings-cache-input"
          inputMode="decimal"
          value={draft.readMultiplier}
          placeholder="如 0.1"
          onChange={(event) => onChange({ readMultiplier: event.target.value })}
        />
      </label>
    </>
  );
}

export function CacheProfileTtlFields({
  draft,
  onChange,
}: {
  draft: CacheProfileDraft;
  onChange: (patch: Partial<CacheProfileDraft>) => void;
}) {
  return (
    <>
      <label className="settings-cache-field">
        <span>默认 TTL</span>
        <select
          className="settings-cache-select"
          value={draft.defaultTtl}
          onChange={(event) => onChange({ defaultTtl: event.target.value })}
        >
          <option value="">继承默认</option>
          {CACHE_TTLS.map((ttl) => (
            <option key={ttl} value={ttl}>
              {ttl}
            </option>
          ))}
        </select>
      </label>
      <label className="settings-cache-field">
        <span>usage 方言</span>
        <input
          className="settings-cache-input"
          value={draft.dialect}
          placeholder="继承默认"
          onChange={(event) => onChange({ dialect: event.target.value })}
        />
      </label>
    </>
  );
}

function CacheWriteFields({ draft, onChange }: { draft: CacheProfileDraft; onChange: (patch: Partial<CacheProfileDraft>) => void }) {
  return (
    <fieldset className="settings-cache-field settings-cache-field-wide">
      <legend>写入倍率（按 TTL，留空继承）</legend>
      <div className="settings-cache-write-grid">
        {CACHE_TTLS.map((ttl) => (
          <label key={ttl}>
            <span>{ttl}</span>
            <input
              className="settings-cache-input"
              inputMode="decimal"
              value={draft.writes[ttl]}
              onChange={(event) => onChange({ writes: { ...draft.writes, [ttl]: event.target.value } })}
            />
          </label>
        ))}
      </div>
    </fieldset>
  );
}

function CacheUsagePathsField({ draft, onChange }: { draft: CacheProfileDraft; onChange: (patch: Partial<CacheProfileDraft>) => void }) {
  return (
    <label className="settings-cache-field settings-cache-field-wide">
      <span>自定义 usage 缓存字段路径（每行一条，支持点路径或 /usage/... JSON Pointer）</span>
      <textarea
        className="settings-cache-textarea"
        rows={3}
        value={draft.usagePaths}
        placeholder={'usage.prompt_tokens_details.cached_tokens\n/usage/cache_read_input_tokens'}
        onChange={(event) => onChange({ usagePaths: event.target.value })}
      />
    </label>
  );
}

function CacheHintsField({ draft, onToggleHint }: { draft: CacheProfileDraft; onToggleHint: (key: string) => void }) {
  return (
    <fieldset className="settings-cache-field settings-cache-field-wide">
      <legend>停用请求提示（兼容性降级）</legend>
      <div className="settings-cache-hint-grid">
        {CACHE_HINT_OPTIONS.map((option) => (
          <label key={option.key} className="settings-cache-check">
            <input type="checkbox" checked={draft.hintsDisabled.includes(option.key)} onChange={() => onToggleHint(option.key)} />
            {option.label}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

export function CacheProfileExtraFields({
  draft,
  onChange,
  onToggleHint,
}: {
  draft: CacheProfileDraft;
  onChange: (patch: Partial<CacheProfileDraft>) => void;
  onToggleHint: (key: string) => void;
}) {
  return (
    <>
      <CacheWriteFields draft={draft} onChange={onChange} />
      <CacheUsagePathsField draft={draft} onChange={onChange} />
      <CacheHintsField draft={draft} onToggleHint={onToggleHint} />
    </>
  );
}

export function PreviewBlock({ preview }: { preview: CacheProfilePreviewInfo }) {
  const p = preview.profile;
  const plan = preview.plan;
  const writes = Object.entries(p.pricing.writeMultipliers)
    .map(([ttl, value]) => `${ttl}:${value}×`)
    .join(' ');
  const planText = [
    plan.promptCacheKey ? 'key' : '',
    plan.gpt56Options ? `gpt56(${plan.gpt56Explicit ? 'explicit' : 'implicit'})` : '',
    plan.explicitResource ? `explicit:${String(plan.explicitFamily ?? 'resource')}` : '',
    typeof plan.anthropicMode === 'string' && plan.anthropicMode !== 'none' ? `anthropic:${plan.anthropicMode}` : '',
    plan.ttl ? `ttl:${String(plan.ttl)}` : '',
  ]
    .filter(Boolean)
    .join(' ');
  const disabled = Array.isArray(plan.disabledHints) && plan.disabledHints.length ? ` · 已禁用 ${plan.disabledHints.join('、')}` : '';
  return (
    <div className="settings-cache-preview" aria-live="polite">
      <div className="settings-cache-preview-title">生效画像预览</div>
      <div className="settings-cache-preview-grid">
        <span>家族 / 机制</span>
        <strong>
          {p.family} / {p.mechanism}
        </strong>
        <span>最小前缀</span>
        <strong>{p.minPrefixTokens} tok</strong>
        <span>TTL</span>
        <strong>
          {p.defaultTtl}（可选 {p.ttlOptions.join('·') || '—'}）
        </strong>
        <span>读取 / 写入倍率</span>
        <strong>
          {p.pricing.readMultiplier}× / {writes || '—'}
        </strong>
        <span>usage 方言</span>
        <strong>{p.usageDialect}</strong>
        <span>请求计划</span>
        <strong>
          {planText || '无缓存提示'}
          {disabled}
        </strong>
      </div>
    </div>
  );
}
