import { useCallback, useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import { toast } from 'sonner';
import { materialApi, type Material } from '../material-api';

async function uploadMaterials(files: File[], sessionKey: string, isCurrent: () => boolean, addMaterial: (material: Material) => void) {
  for (const file of files) {
    if (!isCurrent()) break;
    try {
      const material = await materialApi.upload(file, sessionKey);
      if (isCurrent()) addMaterial(material);
    } catch (error) {
      if (isCurrent()) toast.error(`${file.name} 上传失败`, { description: error instanceof Error ? error.message : String(error) });
    }
  }
}

export function useComposerUpload(sessionKey: string | undefined, setInput: Dispatch<SetStateAction<string>>) {
  const [materials, setMaterials] = useState<Material[]>([]);
  const [uploading, setUploading] = useState(false);
  const uploadLock = useRef(false);
  const generation = useRef(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: 切换会话时重置草稿与附件
  useEffect(() => {
    generation.current++;
    setMaterials([]);
  }, [sessionKey]);
  const addMaterial = useCallback(
    (material: Material, quote?: string) => {
      setMaterials((previous) =>
        previous.some((item) => item.id === material.id) ? previous : previous.length < 10 ? [...previous, material] : previous,
      );
      if (quote) setInput((previous) => `${previous}${previous ? '\n\n' : ''}引用资料：\n${quote}`);
    },
    [setInput],
  );
  const uploadFiles = useCallback(
    async (files: File[]) => {
      if (uploadLock.current || !sessionKey) return;
      if (files.length + materials.length > 10) {
        toast.error('单次任务最多附加 10 个文件');
        return;
      }
      uploadLock.current = true;
      setUploading(true);
      const current = generation.current;
      try {
        await uploadMaterials(files, sessionKey, () => generation.current === current, addMaterial);
      } finally {
        uploadLock.current = false;
        setUploading(false);
      }
    },
    [sessionKey, materials.length, addMaterial],
  );
  return { materials, setMaterials, addMaterial, uploadFiles, uploading };
}
