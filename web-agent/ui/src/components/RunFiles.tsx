import { useEffect, useRef, useState } from 'react';
import { runsApi, type RunArtifact } from '../run-api';
import { latestRunFiles } from '../run-status';
import { materialApi, type Material } from '../material-api';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Attachment, AttachmentContent, AttachmentTitle, AttachmentDescription } from '@/components/ui/attachment';

function ArtifactMeta({ metadata, createdAt }: { metadata?: RunArtifact['metadata']; createdAt: number }) {
  if (!metadata?.status && !metadata?.appliedBlockIds) return null;
  const revisions = metadata.appliedBlockIds?.length ?? 0;
  const skipped = metadata.skipped?.length ?? 0;
  return (
    <div className="flex flex-wrap items-center gap-2">
      {metadata.status && (
        <Badge variant={metadata.status === 'draft' ? 'secondary' : 'outline'}>{metadata.status === 'draft' ? '草稿' : '最终文件'}</Badge>
      )}
      {metadata.appliedBlockIds && (
        <span className="text-xs text-muted-foreground">
          修订 {revisions} 处{skipped > 0 ? ` · 跳过 ${skipped} 项` : ''}
        </span>
      )}
      {metadata.status && (
        <span className="text-xs text-muted-foreground">
          {metadata.format?.toUpperCase()} · 已保存 {metadata.count ?? 0} 个内容块 · {new Date(createdAt).toLocaleString()}
        </span>
      )}
    </div>
  );
}

function RunFileCard({
  file,
  onOpen,
  onUse,
}: {
  file: RunArtifact;
  onOpen: (material: Material) => void;
  onUse?: (material: Material) => void;
}) {
  const withMaterial = (action: (material: Material) => void | Promise<void>) =>
    void materialApi
      .artifact(file.runId, file.id)
      .then(action)
      .catch((error) => toast.error(String(error)));
  return (
    <Attachment className="w-full" data-testid="run-file">
      <AttachmentContent>
        <AttachmentTitle>{file.label}</AttachmentTitle>
        <AttachmentDescription>{file.ref}</AttachmentDescription>
        <ArtifactMeta metadata={file.metadata} createdAt={file.createdAt} />
      </AttachmentContent>
      <Button variant="outline" size="sm" onClick={() => withMaterial(onOpen)}>
        预览
      </Button>
      {onUse && (
        <Button variant="ghost" size="sm" onClick={() => withMaterial(onUse)}>
          作为新任务输入
        </Button>
      )}
      <Button variant="ghost" size="sm" onClick={() => withMaterial(materialApi.download)}>
        下载
      </Button>
    </Attachment>
  );
}

export default function RunFiles({
  sessionId,
  revision,
  runId,
  onOpen,
  onUse,
}: {
  runId?: string;
  sessionId?: string;
  revision?: number;
  onOpen: (material: Material) => void;
  onUse?: (material: Material) => void;
}) {
  const [files, setFiles] = useState<RunArtifact[]>([]);
  const [error, setError] = useState('');
  const selectedSession = useRef(sessionId);
  const selectedRun = useRef(runId);
  useEffect(() => {
    let alive = true;
    if (selectedSession.current !== sessionId || selectedRun.current !== runId) {
      selectedSession.current = sessionId;
      selectedRun.current = runId;
      setFiles([]);
      setError('');
    }
    if (!sessionId) return;
    void (
      runId
        ? runsApi.artifacts(runId).then((files) => [files])
        : runsApi.list(sessionId).then((runs) => Promise.all(runs.filter((run) => !run.parentId).map((run) => runsApi.artifacts(run.id))))
    )
      .then((rows) => {
        if (alive) {
          setFiles(latestRunFiles(rows.flat()));
          setError('');
        }
      })
      .catch((error) => {
        if (alive) setError(String(error));
      });
    return () => {
      alive = false;
    };
  }, [sessionId, revision, runId]);
  if (!files.length && !error) return null;
  return (
    <section className="flex max-h-52 flex-col gap-2 overflow-auto px-4 py-2" aria-label="任务文件">
      {error && (
        <p role="alert" className="text-sm text-destructive">
          文件列表读取失败：{error}
        </p>
      )}
      {files.map((file) => (
        <RunFileCard key={file.id} file={file} onOpen={onOpen} onUse={onUse} />
      ))}
    </section>
  );
}
