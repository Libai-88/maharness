/**
 * ui/src/hooks/use-material-attach.ts —— 文件预览“添加到对话”的挂起状态
 *
 * 从 AppView 拆出：附件与当前会话工作区的一致性校验、预览状态、切回对话页，
 * 都是同一件事，集中在一个 hook 里即可少占主函数行数。
 */
import { useState } from 'react';
import { toast } from 'sonner';
import type { Material } from '../material-api';
import { canAttachMaterial } from '../components/material-workspace';

export function useMaterialAttach({
  hasActiveSession,
  sessionWorkspace,
  onOpenChat,
}: {
  hasActiveSession: boolean;
  sessionWorkspace: string | undefined;
  onOpenChat: () => void;
}) {
  const [pendingFile, setPendingFile] = useState<{ material: Material; quote?: string }>();
  const [viewing, setViewing] = useState<{ material: Material; block?: string; page?: number }>();
  const handleUseMaterial = (material: Material, quote?: string) => {
    if (!canAttachMaterial(hasActiveSession, sessionWorkspace, material.workspace)) {
      toast.error('请打开此文件所属工作区的会话后再添加附件');
      return;
    }
    setPendingFile({ material, quote });
    setViewing(undefined);
    onOpenChat();
  };
  return { pendingFile, setPendingFile, viewing, setViewing, handleUseMaterial };
}
