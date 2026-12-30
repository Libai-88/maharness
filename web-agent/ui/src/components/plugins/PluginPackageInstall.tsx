import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { pluginPackagesApi, type PackageLockEntry, type PackageReviewPreview } from '../../open-ecosystem-api';
import { checkMirrorFlow, installPackageFlow, previewPackageFlow } from './open-ecosystem-actions';
import PluginPackageShell from './PluginPackageShell';

const DEFAULT_PRESETS = [
  { label: '国内镜像 npmmirror（推荐）', url: 'https://registry.npmmirror.com' },
  { label: 'npm 官方源 registry.npmjs.org', url: 'https://registry.npmjs.org' },
];
const DEFAULT_REGISTRY_URL = 'https://registry.npmmirror.com';

async function guardTask(setBusy: (b: boolean) => void, fn: () => Promise<void>): Promise<void> {
  setBusy(true);
  try {
    await fn();
  } catch (e) {
    toast.error(e instanceof Error ? e.message : String(e));
  } finally {
    setBusy(false);
  }
}

export default function PluginPackageInstall({ onInstalled }: { onInstalled?: () => void }) {
  const [source, setSource] = useState('');
  const [registryUrl, setRegistryUrl] = useState(DEFAULT_REGISTRY_URL);
  const [presets, setPresets] = useState(DEFAULT_PRESETS);
  const [installed, setInstalled] = useState<PackageLockEntry[]>([]);
  const [preview, setPreview] = useState<PackageReviewPreview | null>(null);
  const [busy, setBusy] = useState(false);
  const [allowRisk, setAllowRisk] = useState(false);
  const [netStatus, setNetStatus] = useState('');

  useEffect(() => {
    pluginPackagesApi
      .presets()
      .then((d) => {
        if (d.presets?.length) setPresets(d.presets);
        setRegistryUrl(d.defaultRegistry || DEFAULT_REGISTRY_URL);
        setInstalled(d.packages || []);
      })
      .catch(() => undefined);
  }, []);

  const state = { setSource, setPreview, setAllowRisk, setInstalled, setNetStatus };
  const onPreview = () => guardTask(setBusy, () => previewPackageFlow(source, registryUrl, state));
  const onInstall = () =>
    preview
      ? guardTask(setBusy, () => installPackageFlow(preview.previewId, allowRisk, state, onInstalled).then(() => undefined))
      : Promise.resolve();
  const onCheck = () => guardTask(setBusy, () => checkMirrorFlow(registryUrl, setNetStatus).then(() => undefined));
  const highRisk = preview ? preview.riskSeverity === 'critical' || preview.riskSeverity === 'high' : false;

  return (
    <PluginPackageShell
      source={source}
      setSource={setSource}
      registryUrl={registryUrl}
      setRegistryUrl={setRegistryUrl}
      presets={presets}
      netStatus={netStatus}
      busy={busy}
      preview={preview}
      allowRisk={allowRisk}
      setAllowRisk={setAllowRisk}
      installed={installed}
      highRisk={highRisk}
      onPreview={onPreview}
      onCheck={onCheck}
      onInstall={onInstall}
    />
  );
}
