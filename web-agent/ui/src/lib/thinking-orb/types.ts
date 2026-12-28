// ui/src/lib/thinking-orb/types.ts —— 状态球类型
// 核心算法取自 LeiBox 收录的 thinking-orb（dissolve-ui@0.0.6，MIT，Copyright (c) 2026 Rayan Selmi）。
export type ThinkingOrbState = 'idle' | 'thinking' | 'searching' | 'listening' | 'done' | 'error';

export interface ThinkingOrbOptions {
  state?: ThinkingOrbState;
  size?: number;
  dots?: number;
  dotSize?: number;
  interactive?: boolean;
  haptics?: boolean;
  color?: string;
  reducedMotion?: boolean;
  level?: number | { value: number };
  ariaLabel?: string;
}

export interface ThinkingOrbHandle {
  update(next: ThinkingOrbOptions): void;
  destroy(): void;
}
