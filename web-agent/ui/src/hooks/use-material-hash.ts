// ui/src/hooks/use-material-hash.ts —— 监听地址栏 #material=... 的深链，拉取素材并打开预览。
import { useEffect } from 'react';
import { toast } from 'sonner';
import { materialApi, type Material } from '../material-api';

export interface MaterialHashTarget {
  material: Material;
  block?: string;
  page?: number;
}

export function useMaterialHash(onOpen: (target: MaterialHashTarget) => void) {
  useEffect(() => {
    const openSource = () => {
      const query = new URLSearchParams(location.hash.slice(1));
      const id = query.get('material');
      if (!id) return;
      void materialApi
        .get(id)
        .then((material) => {
          if (query.get('version') !== material.version) throw new Error('来源版本不匹配，请重新选择文件');
          onOpen({ material, block: query.get('block') ?? undefined, page: Number(query.get('page')) || undefined });
        })
        .catch((error) => toast.error(String(error)));
    };
    window.addEventListener('hashchange', openSource);
    openSource();
    return () => window.removeEventListener('hashchange', openSource);
  }, [onOpen]);
}
