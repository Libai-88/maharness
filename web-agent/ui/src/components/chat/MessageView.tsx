import { lazy, Suspense } from 'react';
import { Marker, MarkerContent } from '@/components/ui/marker';
import { sys } from '../../voice';
import type { ViewActionRunner } from '../../genui/actions';

// 引擎与 20 个组件走独立 chunk：没有视图的会话不下载 GenUI。
const GenUiView = lazy(() => import('../../genui/View').then((module) => ({ default: module.View })));

export interface MessageViewProps {
  payload: unknown;
  onAction?: ViewActionRunner;
}

export function MessageView({ payload, onAction }: MessageViewProps) {
  if (payload === undefined) return null;
  return (
    <Suspense fallback={null}>
      <GenUiView payload={payload} onAction={onAction} />
    </Suspense>
  );
}

export function StoppedMarker() {
  return (
    <Marker data-testid="message-stopped" role="status">
      <MarkerContent>{sys.stopped}</MarkerContent>
    </Marker>
  );
}
