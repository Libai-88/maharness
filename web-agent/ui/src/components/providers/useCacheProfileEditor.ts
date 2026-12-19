import { useEffect, useMemo, useState } from 'react';
import type { Dispatch, SetStateAction } from 'react';
import { modelCacheProfileApi } from '../../cache-admin-api';
import type { CacheCapabilityOverrideInfo, CacheProfilePreviewInfo, ProviderInfo } from '../../types';
import { draftFromProfile, draftToProfile, type CacheProfileDraft } from './cache-profile-model';

type ModelInfo = NonNullable<ProviderInfo['models']>[number];

export interface CacheProfileEntry {
  key: string;
  providerId: string;
  providerLabel: string;
  model: ModelInfo;
}

function useProfileEntries(providers: ProviderInfo[]) {
  const entries = useMemo<CacheProfileEntry[]>(
    () =>
      providers.flatMap((provider) =>
        (provider.models ?? [])
          .filter((model) => model.modelId)
          .map((model) => ({
            key: `${provider.id}@${model.modelId}`,
            providerId: provider.id,
            providerLabel: provider.label,
            model,
          })),
      ),
    [providers],
  );
  const [selectedKey, setSelectedKey] = useState('');
  const selected = entries.find((entry) => entry.key === selectedKey) ?? entries[0];
  useEffect(() => {
    if (selected && selected.key !== selectedKey) setSelectedKey(selected.key);
  }, [selected, selectedKey]);
  return { entries, selected, selectedKey, setSelectedKey };
}

function useDraftState(selected: CacheProfileEntry | undefined) {
  const [draft, setDraft] = useState<CacheProfileDraft>(() => draftFromProfile(null));
  const [preview, setPreview] = useState<CacheProfilePreviewInfo | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!selected) return;
    setDraft(draftFromProfile(selected.model.cacheProfile));
    setError('');
    setNotice('');
    setPreview(null);
  }, [selected?.key, selected?.model.cacheProfile]);
  const updateDraft = (patch: Partial<CacheProfileDraft>) => setDraft((current) => ({ ...current, ...patch }));
  const toggleHint = (key: string) =>
    setDraft((current) => ({
      ...current,
      hintsDisabled: current.hintsDisabled.includes(key)
        ? current.hintsDisabled.filter((hint) => hint !== key)
        : [...current.hintsDisabled, key],
    }));
  return { draft, preview, setPreview, error, setError, notice, setNotice, busy, setBusy, updateDraft, toggleHint };
}

function useProfilePreview(
  selected: CacheProfileEntry | undefined,
  draft: CacheProfileDraft,
  setPreview: Dispatch<SetStateAction<CacheProfilePreviewInfo | null>>,
  setError: Dispatch<SetStateAction<string>>,
) {
  useEffect(() => {
    if (!selected) return;
    const built = draftToProfile(draft);
    if (!built.ok) {
      setError(built.error);
      return;
    }
    let cancelled = false;
    const timer = setTimeout(() => {
      modelCacheProfileApi
        .preview(selected.providerId, selected.model.modelId, built.value)
        .then((result) => {
          if (cancelled) return;
          setPreview(result.effectiveProfile);
          setError('');
        })
        .catch((err: unknown) => {
          if (cancelled) return;
          setError(err instanceof Error ? err.message : String(err));
        });
    }, 350);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [selected, draft, setPreview, setError]);
}

function useProfileSave(editor: {
  selected: CacheProfileEntry | undefined;
  draft: CacheProfileDraft;
  setPreview: Dispatch<SetStateAction<CacheProfilePreviewInfo | null>>;
  setError: Dispatch<SetStateAction<string>>;
  setNotice: Dispatch<SetStateAction<string>>;
  setBusy: Dispatch<SetStateAction<boolean>>;
  onChanged: () => void;
}) {
  const { selected, draft, setPreview, setError, setNotice, setBusy, onChanged } = editor;
  const save = async (profile: CacheCapabilityOverrideInfo | null) => {
    if (!selected) return;
    if (selected.model.updatedAt === undefined) {
      setError('模型画像版本缺失，请刷新页面后再保存');
      return;
    }
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const result = await modelCacheProfileApi.save(selected.providerId, selected.model.modelId, {
        expectedUpdatedAt: selected.model.updatedAt,
        cacheProfile: profile,
      });
      if (result.effectiveProfile) setPreview(result.effectiveProfile);
      setNotice(profile ? '缓存画像已保存并热生效' : '已恢复默认缓存画像');
      onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };
  const saveDraft = () => {
    const built = draftToProfile(draft);
    if (!built.ok) {
      setError(built.error);
      return;
    }
    void save(built.value);
  };
  return { save, saveDraft };
}

export function useCacheProfileEditor(providers: ProviderInfo[], onChanged: () => void) {
  const { entries, selected, selectedKey, setSelectedKey } = useProfileEntries(providers);
  const state = useDraftState(selected);
  useProfilePreview(selected, state.draft, state.setPreview, state.setError);
  const actions = useProfileSave({
    selected,
    draft: state.draft,
    setPreview: state.setPreview,
    setError: state.setError,
    setNotice: state.setNotice,
    setBusy: state.setBusy,
    onChanged,
  });
  return { entries, selected, selectedKey, setSelectedKey, ...state, ...actions };
}
