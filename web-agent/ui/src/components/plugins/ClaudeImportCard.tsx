import { useState } from 'react';
import { toast } from 'sonner';
import type { ClaudeScanPayload } from '../../open-ecosystem-api';
import { approveHookFlow, importClaudeFlow, previewClaudeFlow, runHookFlow } from './open-ecosystem-actions';
import ClaudeImportShell from './ClaudeImportShell';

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

export default function ClaudeImportCard() {
  const [workspace, setWorkspace] = useState('');
  const [scan, setScan] = useState<ClaudeScanPayload | null>(null);
  const [busy, setBusy] = useState(false);
  const [hookBusyId, setHookBusyId] = useState<string | null>(null);
  const [hookOutput, setHookOutput] = useState('');
  const [importNote, setImportNote] = useState('');

  const onPreview = () => guardTask(setBusy, () => previewClaudeFlow(workspace, setScan, setImportNote).then(() => undefined));
  const onImport = () =>
    guardTask(setBusy, () => importClaudeFlow(workspace, { workspace, scan, setScan, setImportNote, setHookOutput }).then(() => undefined));
  const onApprove = (id: string) => {
    setHookBusyId(id);
    void approveHookFlow(workspace, id, setScan)
      .catch((e) => toast.error(String(e)))
      .finally(() => setHookBusyId(null));
  };
  const onRun = (id: string) => {
    setHookBusyId(id);
    void runHookFlow(workspace, id, setHookOutput).finally(() => setHookBusyId(null));
  };

  return (
    <ClaudeImportShell
      workspace={workspace}
      setWorkspace={setWorkspace}
      busy={busy}
      scan={scan}
      importNote={importNote}
      hookOutput={hookOutput}
      hookBusyId={hookBusyId}
      onPreview={() => void onPreview()}
      onImport={() => void onImport()}
      onApprove={onApprove}
      onRun={onRun}
    />
  );
}
