import { Button } from '@/components/ui/button';
import type { ProviderInfo } from '../../types';
import {
  CacheProfileCoreFields,
  CacheProfileExtraFields,
  CacheProfileTtlFields,
  ModelSelectField,
  PreviewBlock,
} from './CacheProfileFields';
import { useCacheProfileEditor } from './useCacheProfileEditor';

export function CacheProfileEditor({ providers, onChanged }: { providers: ProviderInfo[]; onChanged: () => void }) {
  const editor = useCacheProfileEditor(providers, onChanged);
  return (
    <details className="settings-cache-advanced">
      <summary>高级诊断：模型缓存画像与 usagePaths（一般不用改）</summary>
      {editor.entries.length === 0 ? (
        <p className="settings-cache-hint">先添加并拉取 Provider 模型后，可在此覆写单个模型的缓存画像。</p>
      ) : (
        <div className="settings-cache-editor">
          <ModelSelectField
            entries={editor.entries}
            value={editor.selected?.key ?? ''}
            onSelect={(key) => {
              editor.setSelectedKey(key);
              editor.setNotice('');
            }}
          />
          <CacheProfileCoreFields draft={editor.draft} onChange={editor.updateDraft} />
          <CacheProfileTtlFields draft={editor.draft} onChange={editor.updateDraft} />
          <CacheProfileExtraFields draft={editor.draft} onChange={editor.updateDraft} onToggleHint={editor.toggleHint} />
          {editor.preview && <PreviewBlock preview={editor.preview} />}
          {editor.error && <p className="settings-cache-error">{editor.error}</p>}
          {editor.notice && <p className="settings-cache-ok">{editor.notice}</p>}
          <div className="settings-cache-actions">
            <Button disabled={editor.busy} onClick={editor.saveDraft}>
              保存缓存画像
            </Button>
            <Button variant="outline" disabled={editor.busy} onClick={() => void editor.save(null)}>
              恢复默认
            </Button>
          </div>
        </div>
      )}
    </details>
  );
}
