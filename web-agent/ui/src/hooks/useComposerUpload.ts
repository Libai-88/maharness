import { useCallback, useEffect, useState, type Dispatch, type SetStateAction } from 'react';
import { toast } from 'sonner';
import { materialApi, type Material } from '../material-api';
import type { RemoveReason, UploadFile } from '../lib/upload-tile/vendor/UploadTrayEngine';

const MAX_ATTACHMENTS = 10;
const MAX_FILE_BYTES = 20 * 1024 * 1024;
const TILE_LINGER_MS = 1100;

export interface ComposerUploadTask {
  id: string;
  name: string;
  size: number;
  materialId?: string;
}

interface UploadRecord extends ComposerUploadTask {
  file: File;
  generation: number;
}

interface RefLike<T> {
  current: T;
}

interface UploadStore {
  generation: RefLike<number>;
  session: RefLike<string | undefined>;
  active: RefLike<number>;
  nextId: RefLike<number>;
  files: RefLike<Map<string, UploadRecord>>;
  errors: RefLike<Map<string, string>>;
  materialByTask: RefLike<Map<string, string>>;
  timers: RefLike<Map<string, number>>;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function createUploadStore(sessionKey: string | undefined): UploadStore {
  return {
    generation: { current: 0 },
    session: { current: sessionKey },
    active: { current: 0 },
    nextId: { current: 0 },
    files: { current: new Map() },
    errors: { current: new Map() },
    materialByTask: { current: new Map() },
    timers: { current: new Map() },
  };
}

function clearUploadTimers(timers: RefLike<Map<string, number>>) {
  for (const timer of timers.current.values()) window.clearTimeout(timer);
  timers.current.clear();
}

type SetUploads = Dispatch<SetStateAction<ComposerUploadTask[]>>;
type SetMaterials = Dispatch<SetStateAction<Material[]>>;

/** 传给 upload-tile 瓦片的真实上传函数：XHR 字节进度 + AbortSignal 取消。 */
function useRunUpload(
  store: UploadStore,
  addMaterial: (material: Material) => void,
  setUploading: Dispatch<SetStateAction<boolean>>,
  setUploads: SetUploads,
) {
  return useCallback(
    async (file: UploadFile, onProgress: (progress: number) => void, signal: AbortSignal) => {
      const id = String(file.id);
      const record = store.files.current.get(id);
      const session = store.session.current;
      if (!record || !session) throw new Error('上传上下文已失效，请重新选择文件');
      const uploadGeneration = record.generation;
      try {
        const material = await materialApi.uploadWithProgress(record.file, session, onProgress, signal);
        if (uploadGeneration !== store.generation.current || signal.aborted) return;
        addMaterial(material);
        store.materialByTask.current.set(id, material.id);
        setUploads((previous) => previous.map((task) => (task.id === id ? { ...task, materialId: material.id } : task)));
      } catch (error) {
        if (!signal.aborted && uploadGeneration === store.generation.current) store.errors.current.set(id, errorMessage(error));
        throw error;
      } finally {
        if (uploadGeneration === store.generation.current) {
          store.active.current = Math.max(0, store.active.current - 1);
          if (store.active.current === 0) setUploading(false);
        }
      }
    },
    [addMaterial, setUploading, setUploads, store],
  );
}

function useScheduleTileRemoval(store: UploadStore, setUploads: SetUploads) {
  return useCallback(
    (file: UploadFile) => {
      const id = String(file.id);
      if (store.timers.current.has(id)) return;
      const timer = window.setTimeout(() => {
        store.timers.current.delete(id);
        store.files.current.delete(id);
        store.errors.current.delete(id);
        store.materialByTask.current.delete(id);
        setUploads((previous) => previous.filter((task) => task.id !== id));
      }, TILE_LINGER_MS);
      store.timers.current.set(id, timer);
    },
    [setUploads, store],
  );
}

/** 瓦片退场（取消、失败、点叉移除）后回收任务；点叉移除已完成瓦片时同步移除附件。 */
function useRemoveUpload(store: UploadStore, setUploads: SetUploads, setMaterials: SetMaterials) {
  return useCallback(
    (file: UploadFile, reason: RemoveReason) => {
      const id = String(file.id);
      const timer = store.timers.current.get(id);
      if (timer) {
        window.clearTimeout(timer);
        store.timers.current.delete(id);
      }
      const record = store.files.current.get(id);
      const error = store.errors.current.get(id);
      const materialId = store.materialByTask.current.get(id);
      store.files.current.delete(id);
      store.errors.current.delete(id);
      store.materialByTask.current.delete(id);
      setUploads((previous) => previous.filter((task) => task.id !== id));
      if (reason === 'removed' && materialId) {
        setMaterials((previous) => previous.filter((item) => item.id !== materialId));
      } else if (reason === 'rejected') {
        const description = error ?? (record && record.file.size > MAX_FILE_BYTES ? '单文件不能超过 20 MB' : '上传失败');
        toast.error(`${file.name} 上传失败`, { description });
      } else if (reason === 'cancelled') {
        toast.info(`已取消上传 ${file.name}`);
      }
    },
    [setMaterials, setUploads, store],
  );
}

function useUploadFiles(
  sessionKey: string | undefined,
  materials: Material[],
  uploads: ComposerUploadTask[],
  store: UploadStore,
  setUploading: Dispatch<SetStateAction<boolean>>,
  setUploads: SetUploads,
) {
  return useCallback(
    async (files: File[]) => {
      if (!sessionKey || !files.length) return;
      const slots = materials.length + uploads.filter((task) => !task.materialId).length;
      if (slots + files.length > MAX_ATTACHMENTS) {
        toast.error('单次任务最多附加 10 个文件');
        return;
      }
      const accepted = files.filter((file) => {
        if (file.size <= MAX_FILE_BYTES) return true;
        toast.error(`${file.name} 上传失败`, { description: '单文件不能超过 20 MB' });
        return false;
      });
      if (!accepted.length) return;
      const current = store.generation.current;
      const tasks = accepted.map((file) => {
        const id = `upload-${current}-${++store.nextId.current}`;
        store.files.current.set(id, { id, name: file.name, size: file.size, file, generation: current });
        return { id, name: file.name, size: file.size };
      });
      store.active.current += tasks.length;
      setUploading(true);
      setUploads((previous) => [...previous, ...tasks]);
    },
    [materials.length, sessionKey, setUploading, setUploads, store, uploads],
  );
}

/**
 * 附件上传队列：真实字节进度交给 LeiBox upload-tile 的粒子上传瓦片，
 * 完成后材料进入附件胶囊；取消/失败/移除由瓦片动画退场并回收任务。
 */
export function useComposerUpload(sessionKey: string | undefined, setInput: Dispatch<SetStateAction<string>>) {
  const [materials, setMaterials] = useState<Material[]>([]);
  const [uploads, setUploads] = useState<ComposerUploadTask[]>([]);
  const [uploading, setUploading] = useState(false);
  const [store] = useState(() => createUploadStore(sessionKey));

  // 切换会话时清空草稿与附件；旧上传的 AbortSignal 由瓦片卸载时取消。
  useEffect(() => {
    store.generation.current++;
    store.session.current = sessionKey;
    store.active.current = 0;
    setUploading(false);
    setMaterials([]);
    setUploads([]);
    store.files.current.clear();
    store.errors.current.clear();
    store.materialByTask.current.clear();
    clearUploadTimers(store.timers);
  }, [sessionKey, store]);

  useEffect(() => () => clearUploadTimers(store.timers), [store]);

  const addMaterial = useCallback(
    (material: Material, quote?: string) => {
      setMaterials((previous) =>
        previous.some((item) => item.id === material.id)
          ? previous
          : previous.length < MAX_ATTACHMENTS
            ? [...previous, material]
            : previous,
      );
      if (quote) setInput((previous) => `${previous}${previous ? '\n\n' : ''}引用资料：\n${quote}`);
    },
    [setInput],
  );

  const runUpload = useRunUpload(store, addMaterial, setUploading, setUploads);
  const scheduleTileRemoval = useScheduleTileRemoval(store, setUploads);
  const removeUpload = useRemoveUpload(store, setUploads, setMaterials);
  const uploadFiles = useUploadFiles(sessionKey, materials, uploads, store, setUploading, setUploads);

  return { materials, setMaterials, addMaterial, uploadFiles, uploading, uploads, runUpload, scheduleTileRemoval, removeUpload };
}
