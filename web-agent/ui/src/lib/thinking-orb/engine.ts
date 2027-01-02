// ui/src/lib/thinking-orb/engine.ts —— 状态球 Canvas 引擎（DPR / 粒子形态 / 指针避让 / 降级）
// 核心算法取自 LeiBox 收录的 thinking-orb（dissolve-ui@0.0.6，MIT，Copyright (c) 2026 Rayan Selmi）。
import {
  ORB_FALL_MS,
  ORB_FLEE_RADIUS,
  ORB_MORPH_MS,
  ORB_STAGGER_MS,
  ORB_TAU,
  createOrbBuffers,
  orbTarget,
  type OrbBuffers,
} from './geometry';
import { ORB_CALM, type FrameLoop, type Scope, type Tween, orbMotion } from './motion';
import type { ThinkingOrbHandle, ThinkingOrbOptions, ThinkingOrbState } from './types';

type Rgb = [number, number, number];
type OrbKey = keyof ThinkingOrbOptions;

interface ResolvedOrbProps {
  state: ThinkingOrbState;
  size: number;
  dots: number;
  interactive: boolean;
  haptics: boolean;
  dotSize?: number;
  color?: string;
  reducedMotion?: boolean;
  level?: number | { value: number };
  ariaLabel?: string;
}

interface PropsBox {
  readonly current: ResolvedOrbProps;
  update(next: ThinkingOrbOptions): Set<OrbKey>;
}

function resolveProps(raw: ThinkingOrbOptions): ResolvedOrbProps {
  return {
    state: raw.state ?? 'idle',
    size: raw.size ?? 64,
    dots: raw.dots ?? 180,
    interactive: raw.interactive ?? false,
    haptics: raw.haptics ?? true,
    dotSize: raw.dotSize,
    color: raw.color,
    reducedMotion: raw.reducedMotion,
    level: raw.level,
    ariaLabel: raw.ariaLabel,
  };
}

function createPropsBox(initial: ThinkingOrbOptions): PropsBox {
  let raw = { ...initial };
  let current = resolveProps(raw);
  return {
    get current() {
      return current;
    },
    update(next) {
      const previous = current as unknown as Record<string, unknown>;
      raw = { ...raw, ...next };
      current = resolveProps(raw);
      const nextRecord = current as unknown as Record<string, unknown>;
      return new Set((Object.keys(nextRecord) as OrbKey[]).filter((key) => previous[key] !== nextRecord[key]));
    },
  };
}

function toUnitColor(color: string): Rgb {
  const [r, g, b] = orbMotion.rgbTuple(color);
  return [r / 255, g / 255, b / 255];
}

function lerpColor(a: Rgb, b: Rgb, t: number): Rgb {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}

class ThinkingOrbRuntime implements ThinkingOrbHandle {
  private readonly host: HTMLElement;
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private readonly scope: Scope;
  private readonly propsBox: PropsBox;
  private readonly ok: Tween;
  private readonly bad: Tween;
  private readonly target = new Float32Array(4);
  private readonly dpr: number;
  private buffers: OrbBuffers;
  private size = 0;
  private radius = 0;
  private dotRadius = 0;
  private colors: { fg: Rgb; ok: Rgb; bad: Rgb } | null = null;
  private shape: ThinkingOrbState = 'idle';
  private t0 = -1e9;
  private fallUntil = 0;
  private level = 0;
  private last = performance.now();
  private readonly epoch = performance.now();
  private pointer: { x: number; y: number } | null = null;
  private motion: FrameLoop | null = null;

  constructor(host: HTMLElement, initial: ThinkingOrbOptions, canvas: HTMLCanvasElement, ctx: CanvasRenderingContext2D) {
    this.host = host;
    this.canvas = canvas;
    this.ctx = ctx;
    this.propsBox = createPropsBox(initial);
    this.dpr = Math.min(2, window.devicePixelRatio || 1);
    this.scope = orbMotion.createScope();
    this.ok = orbMotion.createTween(this.scope, 0);
    this.bad = orbMotion.createTween(this.scope, 0);
    this.buffers = createOrbBuffers(this.propsBox.current.dots);
    orbMotion.injectOrbStyle(host.getRootNode());
    host.dataset.dissolve = 'thinking-orb';
    host.setAttribute('role', 'img');
    host.appendChild(canvas);
    this.layout();
    this.decorate();
    const state = this.propsBox.current.state;
    this.shape = state === 'error' ? 'idle' : state;
    if (this.shape === 'done') this.ok.set(1);
    this.draw(performance.now());
    if (state === 'error') this.go('error');
    this.bindEvents();
    this.motion = orbMotion.createFrameLoop(
      this.scope,
      canvas,
      (now) => this.draw(now),
      () => !this.reduce() || this.last < this.t0 + ORB_MORPH_MS,
    );
  }

  update(next: ThinkingOrbOptions): void {
    const changed = this.propsBox.update(next);
    if (!changed.size) return;
    if (changed.has('size') || changed.has('dotSize')) this.layout();
    if (changed.has('dots')) this.seed();
    if (changed.has('color')) this.colors = null;
    if (changed.has('state')) this.handleStateChange();
    this.decorate();
    this.motion?.kick();
  }

  destroy(): void {
    this.scope.dispose();
    this.host.removeEventListener('pointermove', this.onMove);
    this.host.removeEventListener('pointerdown', this.onMove);
    this.host.removeEventListener('pointerleave', this.onLeave);
    this.host.removeEventListener('pointerup', this.onUp);
    this.host.removeEventListener('pointercancel', this.onLeave);
    this.canvas.remove();
    delete this.host.dataset.dissolve;
    this.host.removeAttribute('role');
    this.host.removeAttribute('aria-label');
    for (const key of ['width', 'height', 'touch-action']) this.host.style.removeProperty(key);
  }

  private readonly onMove = (event: PointerEvent) => {
    this.pointer = this.localPoint(event);
  };

  private readonly onLeave = () => {
    this.pointer = null;
  };

  private readonly onUp = (event: PointerEvent) => {
    if (event.pointerType !== 'mouse') this.pointer = null;
  };

  private readonly onMotionChange = () => {
    this.motion?.kick();
  };

  private bindEvents(): void {
    this.host.addEventListener('pointermove', this.onMove);
    this.host.addEventListener('pointerdown', this.onMove);
    this.host.addEventListener('pointerleave', this.onLeave);
    this.host.addEventListener('pointerup', this.onUp);
    this.host.addEventListener('pointercancel', this.onLeave);
    orbMotion.onThemeChange(this.scope, () => {
      this.colors = null;
      this.motion?.kick();
    });
    const media = matchMedia('(prefers-reduced-motion: reduce)');
    media.addEventListener('change', this.onMotionChange);
    this.scope.onDispose(() => media.removeEventListener('change', this.onMotionChange));
  }

  private handleStateChange(): void {
    const props = this.propsBox.current;
    if (props.haptics && props.state === 'done') orbMotion.vibrate(10);
    if (props.haptics && props.state === 'error') orbMotion.vibrate([20, 60, 20]);
    this.go(props.state);
  }

  private reduce(): boolean {
    return this.propsBox.current.reducedMotion ?? orbMotion.prefersReducedMotion();
  }

  private layout(): void {
    const props = this.propsBox.current;
    this.size = props.size;
    this.radius = props.size * 0.4;
    this.dotRadius = props.dotSize !== undefined ? props.dotSize / 2 : Math.max(1.25, props.size * 0.0105);
    this.canvas.width = Math.round(props.size * this.dpr);
    this.canvas.height = Math.round(props.size * this.dpr);
    this.canvas.style.width = `${props.size}px`;
    this.canvas.style.height = `${props.size}px`;
    this.host.style.width = `${props.size}px`;
    this.host.style.height = `${props.size}px`;
  }

  private seed(): void {
    this.buffers = createOrbBuffers(this.propsBox.current.dots);
    this.t0 = -1e9;
  }

  private decorate(): void {
    const props = this.propsBox.current;
    this.host.setAttribute('aria-label', props.ariaLabel ?? `Assistant ${props.state}`);
    this.host.style.touchAction = props.interactive ? 'pan-y' : '';
  }

  private go(next: ThinkingOrbState): void {
    if (next === this.shape && next !== 'error') return;
    const buffers = this.buffers;
    buffers.from.set(buffers.cur);
    this.shape = next;
    this.t0 = performance.now();
    this.ok.to(next === 'done' ? 1 : 0, ORB_MORPH_MS, ORB_CALM);
    if (next === 'error') {
      this.bad.to(1, 150, ORB_CALM);
      for (let i = 0; i < buffers.n; i++) {
        buffers.vel[i * 2] = (buffers.r1[i] - 0.5) * 0.7;
        buffers.vel[i * 2 + 1] = -buffers.r2[i] * 0.6;
      }
      this.fallUntil = this.t0 + (this.reduce() ? 0 : ORB_FALL_MS);
    } else {
      this.bad.to(0, 500, ORB_CALM);
    }
  }

  private inputLevel(tm: number): number {
    const level = this.propsBox.current.level;
    if (level === undefined) {
      return orbMotion.clamp(0.3 + 0.35 * Math.sin(tm * 47e-4) * Math.sin(tm * 13e-4 + 1) + 0.3 * Math.abs(Math.sin(tm * 0.011)));
    }
    return orbMotion.clamp(typeof level === 'number' ? level : level.value);
  }

  private updateColors(): void {
    if (this.colors) return;
    const props = this.propsBox.current;
    const [foreground, success, danger] = orbMotion.cssTokens(this.host, [
      { name: 'foreground', fallback: 'rgb(28 28 30)' },
      { name: 'success', fallback: 'rgb(52 199 89)' },
      { name: 'danger', fallback: 'rgb(255 59 48)' },
    ]);
    this.colors = {
      fg: toUnitColor(props.color ?? foreground ?? 'rgb(28 28 30)'),
      ok: toUnitColor(success ?? 'rgb(52 199 89)'),
      bad: toUnitColor(danger ?? 'rgb(255 59 48)'),
    };
  }

  private draw(now: number): void {
    const dt = Math.min(0.05, (now - this.last) / 1000);
    this.last = now;
    const reduced = this.reduce();
    const tm = reduced ? 0 : now - this.epoch;
    const duration = reduced ? 150 : ORB_MORPH_MS;
    const stagger = reduced ? 0 : ORB_STAGGER_MS;
    this.level += (this.inputLevel(tm) - this.level) * (reduced ? 1 : 0.15);
    if (this.shape === 'error' && this.fallUntil && (reduced || now >= this.fallUntil)) {
      this.fallUntil = 0;
      this.go('idle');
    }
    this.updateColors();
    const colors = this.colors ?? { fg: [0, 0, 0] as Rgb, ok: [0, 0, 0] as Rgb, bad: [0, 0, 0] as Rgb };
    const color = lerpColor(lerpColor(colors.fg, colors.ok, this.ok.value), colors.bad, this.bad.value);
    const ctx = this.ctx;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, this.size, this.size);
    ctx.fillStyle = `rgb(${Math.round(color[0] * 255)},${Math.round(color[1] * 255)},${Math.round(color[2] * 255)})`;
    const falling = this.shape === 'error' && this.fallUntil > 0;
    const flee = this.pointer && !reduced && this.propsBox.current.interactive ? this.pointer : null;
    for (let i = 0; i < this.buffers.n; i++) {
      this.advanceDot(i, now, tm, duration, stagger, dt, falling);
      this.paintDot(i, dt, reduced, flee);
    }
    ctx.globalAlpha = 1;
  }

  private advanceDot(i: number, now: number, tm: number, duration: number, stagger: number, dt: number, falling: boolean): void {
    const buffers = this.buffers;
    const k4 = i * 4;
    if (falling) {
      buffers.vel[i * 2 + 1] += 4.2 * dt;
      buffers.cur[k4] += buffers.vel[i * 2] * dt;
      buffers.cur[k4 + 1] += buffers.vel[i * 2 + 1] * dt;
      if (buffers.cur[k4 + 1] > 1.05) {
        buffers.cur[k4 + 1] = 1.05;
        buffers.vel[i * 2 + 1] *= -0.28;
        buffers.vel[i * 2] *= 0.7;
      }
      return;
    }
    orbTarget(this.shape, i, tm, buffers, this.level, this.target);
    const progress = ORB_CALM(orbMotion.clamp((now - this.t0 - i * stagger) / duration));
    for (let c = 0; c < 4; c++) buffers.cur[k4 + c] = buffers.from[k4 + c] + (this.target[c] - buffers.from[k4 + c]) * progress;
  }

  private paintDot(i: number, dt: number, reduced: boolean, flee: { x: number; y: number } | null): void {
    const buffers = this.buffers;
    const k4 = i * 4;
    const px = this.size / 2 + buffers.cur[k4] * this.radius;
    const py = this.size / 2 + buffers.cur[k4 + 1] * this.radius;
    this.applyFlee(i, px, py, dt, reduced, flee);
    const x = px + buffers.off[i * 2];
    const y = py + buffers.off[i * 2 + 1];
    const depth = orbMotion.clamp((buffers.cur[k4 + 2] + 1) / 2);
    this.ctx.globalAlpha = (0.38 + 0.62 * depth) * buffers.cur[k4 + 3];
    this.ctx.beginPath();
    this.ctx.arc(x, y, this.dotRadius * (0.8 + 0.4 * depth), 0, ORB_TAU);
    this.ctx.fill();
  }

  private applyFlee(i: number, px: number, py: number, dt: number, reduced: boolean, flee: { x: number; y: number } | null): void {
    const buffers = this.buffers;
    let gx = 0;
    let gy = 0;
    if (flee) {
      const dx = px - flee.x;
      const dy = py - flee.y;
      const distance = Math.hypot(dx, dy);
      if (distance < ORB_FLEE_RADIUS && distance > 0.01) {
        const push = ((ORB_FLEE_RADIUS - distance) * 0.8) / distance;
        gx = dx * push;
        gy = dy * push;
      }
    }
    for (let c = 0; c < 2; c++) {
      const j = i * 2 + c;
      const target = c ? gy : gx;
      if (reduced) {
        buffers.offV[j] = 0;
        buffers.off[j] = 0;
      } else {
        buffers.offV[j] += (260 * (target - buffers.off[j]) - 22 * buffers.offV[j]) * dt;
        buffers.off[j] += buffers.offV[j] * dt;
      }
    }
  }

  private localPoint(event: PointerEvent): { x: number; y: number } {
    const bounds = this.canvas.getBoundingClientRect();
    const scale = bounds.width / this.size || 1;
    return { x: (event.clientX - bounds.left) / scale, y: (event.clientY - bounds.top) / scale };
  }
}

function noop(): ThinkingOrbHandle {
  return { update: () => undefined, destroy: () => undefined };
}

export function mountThinkingOrb(host: HTMLElement, initial: ThinkingOrbOptions = {}): ThinkingOrbHandle {
  const canvas = document.createElement('canvas');
  canvas.className = 'dissolve-orb-canvas';
  const ctx = canvas.getContext('2d');
  if (!ctx) return noop();
  return new ThinkingOrbRuntime(host, initial, canvas, ctx);
}
