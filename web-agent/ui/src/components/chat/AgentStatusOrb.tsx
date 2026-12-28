// ui/src/components/chat/AgentStatusOrb.tsx —— 状态球 React 适配层
// 视觉核心来自 LeiBox 收录的 thinking-orb（dissolve-ui@0.0.6，MIT，Copyright (c) 2026 Rayan Selmi）。
import { memo, useEffect, useRef } from 'react';
import { mountThinkingOrb } from '@/lib/thinking-orb/engine';
import type { ThinkingOrbHandle, ThinkingOrbState } from '@/lib/thinking-orb/types';
import { cn } from '@/lib/utils';

interface Props {
  state: ThinkingOrbState;
  size?: number;
  dots?: number;
  dotSize?: number;
  interactive?: boolean;
  className?: string;
}

function AgentStatusOrb({ state, size = 18, dots = 64, dotSize = 1.1, interactive = false, className }: Props) {
  const hostRef = useRef<HTMLSpanElement>(null);
  const handleRef = useRef<ThinkingOrbHandle | null>(null);
  const initialRef = useRef({ state, size, dots, dotSize, interactive });
  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const initial = initialRef.current;
    const handle = mountThinkingOrb(host, {
      state: initial.state,
      size: initial.size,
      dots: initial.dots,
      dotSize: initial.dotSize,
      interactive: initial.interactive,
      haptics: false,
    });
    handleRef.current = handle;
    return () => {
      handle.destroy();
      handleRef.current = null;
    };
  }, []);
  useEffect(() => {
    handleRef.current?.update({ state, size, dots, dotSize, interactive });
  }, [state, size, dots, dotSize, interactive]);
  return (
    <span
      data-testid="agent-status-orb"
      data-state={state}
      aria-hidden="true"
      className={cn('inline-flex shrink-0 items-center justify-center', className)}
      style={{ width: size, height: size }}
    >
      <span ref={hostRef} className="block" />
    </span>
  );
}

export default memo(AgentStatusOrb);
