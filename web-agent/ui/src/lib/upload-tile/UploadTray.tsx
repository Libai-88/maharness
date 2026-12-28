'use client';
import { useEffect, useRef, type CSSProperties } from 'react';
import { createUploadTray, type UploadTrayOptions, type UploadTrayProps } from './vendor/UploadTrayEngine.js';

type Appearance = { className?: string; style?: CSSProperties };

/**
 * LeiBox `upload-tile` 的受控 React 适配层。
 * maharness 不使用上游演示控件，只保留附件瓦片托盘；文件列表与真实上传由调用方驱动。
 */
export function UploadTray({ className, style, ...props }: Appearance & UploadTrayProps) {
  const host = useRef<HTMLDivElement>(null);
  const controller = useRef<{ update(options: UploadTrayOptions): void; destroy(): void } | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: 挂载时创建 tray 实例，后续由 update effect 同步 props
  useEffect(() => {
    const target = host.current;
    if (!target) return;
    const instance = createUploadTray(target, props);
    controller.current = instance;
    return () => {
      instance.destroy();
      controller.current = null;
    };
  }, []);
  useEffect(() => {
    controller.current?.update(props);
  }, [props]);
  return <div ref={host} className={className} style={style} data-motion-component="upload-tile-tray" />;
}
