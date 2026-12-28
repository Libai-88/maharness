// ui/src/lib/thinking-orb/motion.ts —— 状态球的轻量动效/生命周期工具
// 核心算法取自 LeiBox 收录的 thinking-orb（dissolve-ui@0.0.6，MIT，Copyright (c) 2026 Rayan Selmi）。
export interface Scope {
  alive: boolean;
  onDispose(fn: () => void): void;
  dispose(): void;
}

export interface Tween {
  readonly value: number;
  set(value: number): void;
  to(target: number, ms: number, ease: (t: number) => number): void;
}

export interface FrameLoop {
  kick(): void;
}

interface ScreenWatcher {
  on: boolean;
  shown(): Promise<void>;
}

function createScope(): Scope {
  const disposers: (() => void)[] = [];
  const scope: Scope = {
    alive: true,
    onDispose(fn) {
      disposers.push(fn);
    },
    dispose() {
      if (!scope.alive) return;
      scope.alive = false;
      for (const fn of disposers) fn();
    },
  };
  return scope;
}

function createTween(scope: Scope, initial: number): Tween {
  let value = initial;
  let generation = 0;
  return {
    get value() {
      return value;
    },
    set(next) {
      generation += 1;
      value = next;
    },
    to(target, ms, ease) {
      const mine = ++generation;
      const from = value;
      const start = performance.now();
      const frame = (now: number) => {
        if (mine !== generation || !scope.alive) return;
        const progress = ms > 0 ? Math.min(1, (now - start) / ms) : 1;
        value = from + (target - from) * ease(progress);
        if (progress < 1) requestAnimationFrame(frame);
      };
      requestAnimationFrame(frame);
    },
  };
}

function cubicBezier(x1: number, y1: number, x2: number, y2: number): (x: number) => number {
  const cx = 3 * x1;
  const bx = 3 * (x2 - x1) - cx;
  const ax = 1 - cx - bx;
  const cy = 3 * y1;
  const by = 3 * (y2 - y1) - cy;
  const ay = 1 - cy - by;
  const sampleX = (t: number) => ((ax * t + bx) * t + cx) * t;
  const slopeX = (t: number) => (3 * ax * t + 2 * bx) * t + cx;
  const sampleY = (t: number) => ((ay * t + by) * t + cy) * t;
  return (x) => {
    if (x <= 0) return 0;
    if (x >= 1) return 1;
    let t = x;
    for (let i = 0; i < 8; i++) {
      const error = sampleX(t) - x;
      const slope = slopeX(t);
      if (Math.abs(error) < 1e-6 || Math.abs(slope) < 1e-6) break;
      t -= error / slope;
    }
    if (t < 0 || t > 1 || Math.abs(sampleX(t) - x) > 1e-4) {
      let low = 0;
      let high = 1;
      t = x;
      for (let i = 0; i < 40; i++) {
        if (sampleX(t) < x) low = t;
        else high = t;
        t = (low + high) / 2;
      }
    }
    return sampleY(t);
  };
}

const clamp = (value: number, min = 0, max = 1) => Math.min(max, Math.max(min, value));
const prefersReducedMotion = () => typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches;

function vibrate(pattern: number | number[]): void {
  if (typeof navigator === 'undefined') return;
  const activation = (navigator as Navigator & { userActivation?: { hasBeenActive?: boolean } }).userActivation;
  if (!activation?.hasBeenActive) return;
  navigator.vibrate?.(pattern);
}

function injectOrbStyle(root: Node): void {
  const target = root instanceof ShadowRoot ? root : document.head;
  const id = 'maharness-thinking-orb';
  if (typeof document === 'undefined' || target.querySelector(`#${id}`)) return;
  const style = document.createElement('style');
  style.id = id;
  style.textContent =
    ':where([data-dissolve="thinking-orb"]){position:relative;display:block;flex:none;-webkit-tap-highlight-color:transparent;}:where(.dissolve-orb-canvas){display:block;}';
  target.appendChild(style);
}

function cssToken(node: HTMLElement, name: string, fallback: string): string {
  return getComputedStyle(node).getPropertyValue(`--dissolve-${name}`).trim() || fallback;
}

function rgbTuple(color: string): [number, number, number, number] {
  const canvas = document.createElement('canvas');
  canvas.width = 1;
  canvas.height = 1;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return [28, 28, 30, 1];
  ctx.clearRect(0, 0, 1, 1);
  ctx.fillStyle = '#000';
  ctx.fillStyle = color;
  ctx.fillRect(0, 0, 1, 1);
  const [r, g, b, a] = ctx.getImageData(0, 0, 1, 1).data;
  return [r, g, b, a / 255];
}

function onThemeChange(scope: Scope, fn: () => void): void {
  const observer = new MutationObserver(fn);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'data-theme', 'data-brand', 'style'] });
  const media = matchMedia('(prefers-color-scheme: dark)');
  media.addEventListener('change', fn);
  scope.onDispose(() => {
    observer.disconnect();
    media.removeEventListener('change', fn);
  });
}

function createFrameLoop(scope: Scope, node: HTMLElement, draw: (now: number) => void, active: () => boolean): FrameLoop {
  let raf = 0;
  const kick = () => {
    if (!raf && scope.alive) raf = requestAnimationFrame(tick);
  };
  const tick = (now: number) => {
    raf = 0;
    if (!scope.alive) return;
    draw(now);
    if (seen.on && active()) raf = requestAnimationFrame(tick);
  };
  const seen = observeScreen(scope, node, (on) => on && kick());
  kick();
  scope.onDispose(() => cancelAnimationFrame(raf));
  return { kick };
}

function observeScreen(scope: Scope, node: HTMLElement, onChange: (on: boolean) => void): ScreenWatcher {
  let waiting: (() => void)[] = [];
  const state: ScreenWatcher = {
    on: true,
    shown: () => (state.on ? Promise.resolve() : new Promise<void>((resolve) => waiting.push(resolve))),
  };
  const observer = new IntersectionObserver(([entry]) => {
    state.on = entry.isIntersecting;
    if (state.on) {
      waiting.forEach((resolve) => {
        resolve();
      });
      waiting = [];
    }
    onChange(state.on);
  });
  observer.observe(node);
  scope.onDispose(() => observer.disconnect());
  return state;
}

export const ORB_CALM = cubicBezier(0.32, 0.72, 0, 1);

export const orbMotion = {
  createScope,
  createTween,
  clamp,
  prefersReducedMotion,
  vibrate,
  injectOrbStyle,
  cssToken,
  rgbTuple,
  onThemeChange,
  createFrameLoop,
} as const;
