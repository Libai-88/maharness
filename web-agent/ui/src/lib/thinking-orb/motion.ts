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

type Rgba = [number, number, number, number];
const colorCache = new Map<string, Rgba>();
const COLOR_CACHE_LIMIT = 64;

function parseAlpha(raw: string): number | undefined {
  const text = raw.trim();
  if (!text) return undefined;
  const value = text.endsWith('%') ? Number(text.slice(0, -1)) / 100 : Number(text);
  return Number.isFinite(value) ? clamp(value) : undefined;
}

function parseHexColor(color: string): Rgba | undefined {
  const hex = color.slice(1);
  if (!/^[0-9a-f]+$/i.test(hex)) return undefined;
  if (hex.length !== 3 && hex.length !== 4 && hex.length !== 6 && hex.length !== 8) return undefined;
  if (hex.length <= 4) {
    const r = Number.parseInt(hex[0] + hex[0], 16);
    const g = Number.parseInt(hex[1] + hex[1], 16);
    const b = Number.parseInt(hex[2] + hex[2], 16);
    const a = hex.length === 4 ? Number.parseInt(hex[3] + hex[3], 16) / 255 : 1;
    return [r, g, b, a];
  }
  const r = Number.parseInt(hex.slice(0, 2), 16);
  const g = Number.parseInt(hex.slice(2, 4), 16);
  const b = Number.parseInt(hex.slice(4, 6), 16);
  const a = hex.length === 8 ? Number.parseInt(hex.slice(6, 8), 16) / 255 : 1;
  return [r, g, b, a];
}

function parseChannel(raw: string): number | undefined {
  const text = raw.trim();
  if (!text) return undefined;
  const value = text.endsWith('%') ? (Number(text.slice(0, -1)) / 100) * 255 : Number(text);
  return Number.isFinite(value) ? clamp(value, 0, 255) : undefined;
}

function parseRgbColor(color: string): Rgba | undefined {
  const match = /^rgba?\(([^)]+)\)$/i.exec(color);
  if (!match?.[1]) return undefined;
  const parts = match[1]
    .replace(/\//g, ' ')
    .split(/[\s,]+/)
    .filter(Boolean);
  if (parts.length !== 3 && parts.length !== 4) return undefined;
  const r = parseChannel(parts[0] ?? '');
  const g = parseChannel(parts[1] ?? '');
  const b = parseChannel(parts[2] ?? '');
  if (r === undefined || g === undefined || b === undefined) return undefined;
  const a = parts[3] === undefined ? 1 : parseAlpha(parts[3]);
  return a === undefined ? undefined : [r, g, b, a];
}

function parseFastColor(color: string): Rgba | undefined {
  return color.startsWith('#') ? parseHexColor(color) : parseRgbColor(color);
}

function canvasRgba(color: string): Rgba {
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

function rgbTuple(color: string): [number, number, number, number] {
  const key = color.trim();
  const cached = colorCache.get(key);
  if (cached) return [cached[0], cached[1], cached[2], cached[3]];
  const parsed = parseFastColor(key) ?? canvasRgba(key);
  if (colorCache.size >= COLOR_CACHE_LIMIT) colorCache.delete(colorCache.keys().next().value as string);
  colorCache.set(key, parsed);
  return [parsed[0], parsed[1], parsed[2], parsed[3]];
}

function cssToken(node: HTMLElement, name: string, fallback: string): string {
  return getComputedStyle(node).getPropertyValue(`--dissolve-${name}`).trim() || fallback;
}

/** 一次样式计算读取多枚颜色变量，避免每个颜色单独触发 getComputedStyle 读取。 */
function cssTokens(node: HTMLElement, specs: readonly { name: string; fallback: string }[]): string[] {
  const style = getComputedStyle(node);
  return specs.map(({ name, fallback }) => style.getPropertyValue(`--dissolve-${name}`).trim() || fallback);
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
  cssTokens,
  rgbTuple,
  onThemeChange,
  createFrameLoop,
} as const;
