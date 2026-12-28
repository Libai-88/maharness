// ui/src/lib/thinking-orb/geometry.ts —— 180 点球体/三环/查找盘/对勾的形态目标
// 核心算法取自 LeiBox 收录的 thinking-orb（dissolve-ui@0.0.6，MIT，Copyright (c) 2026 Rayan Selmi）。
import type { ThinkingOrbState } from './types';

export const ORB_TAU = Math.PI * 2;
export const ORB_MORPH_MS = 600;
export const ORB_STAGGER_MS = 1.5;
export const ORB_FALL_MS = 900;
export const ORB_FLEE_RADIUS = 40;

const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5));
const RING_SPEED = [21e-4, -16e-4, 12e-4];
const RING_TILT = [0, 1.05, -1.05];
const CHECK = [
  [-0.52, 0.02],
  [-0.16, 0.38],
  [0.56, -0.36],
];

export interface OrbBuffers {
  n: number;
  r1: Float32Array;
  r2: Float32Array;
  fib: Float32Array;
  check: Float32Array;
  cur: Float32Array;
  from: Float32Array;
  vel: Float32Array;
  off: Float32Array;
  offV: Float32Array;
}

export function createOrbBuffers(dots: number): OrbBuffers {
  const n = Math.max(1, Math.round(dots));
  const r1 = new Float32Array(n);
  const r2 = new Float32Array(n);
  const fib = new Float32Array(n * 3);
  const check = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    r1[i] = Math.random();
    r2[i] = Math.random();
    const y = 1 - ((i + 0.5) / n) * 2;
    const radius = Math.sqrt(1 - y * y);
    const theta = i * GOLDEN_ANGLE;
    fib[i * 3] = Math.cos(theta) * radius;
    fib[i * 3 + 1] = y;
    fib[i * 3 + 2] = Math.sin(theta) * radius;
  }
  fillCheck(n, r1, r2, check);
  const cur = new Float32Array(n * 4);
  for (let i = 0; i < n; i++) {
    cur[i * 4] = fib[i * 3];
    cur[i * 4 + 1] = fib[i * 3 + 1];
    cur[i * 4 + 2] = fib[i * 3 + 2];
    cur[i * 4 + 3] = 1;
  }
  const from = new Float32Array(cur);
  return { n, r1, r2, fib, check, cur, from, vel: new Float32Array(n * 2), off: new Float32Array(n * 2), offV: new Float32Array(n * 2) };
}

function fillCheck(n: number, r1: Float32Array, r2: Float32Array, check: Float32Array): void {
  const segs = CHECK.map((point, index) => {
    const next = CHECK[index + 1];
    return next ? { a: point, b: next, length: Math.hypot(next[0] - point[0], next[1] - point[1]), end: 0 } : null;
  }).filter((seg): seg is { a: number[]; b: number[]; length: number; end: number } => seg !== null);
  let total = 0;
  for (const seg of segs) {
    total += seg.length;
    seg.end = total;
  }
  for (let i = 0; i < n; i++) {
    let along = ((i + 0.5) / n) * total;
    let seg = segs[0];
    for (const candidate of segs) {
      if (along > candidate.end) along -= candidate.length;
      else {
        seg = candidate;
        break;
      }
    }
    const u = along / seg.length;
    const nx = -(seg.b[1] - seg.a[1]) / seg.length;
    const ny = (seg.b[0] - seg.a[0]) / seg.length;
    const jitter = (r1[i] - 0.5) * 0.11;
    check[i * 3] = seg.a[0] + (seg.b[0] - seg.a[0]) * u + nx * jitter;
    check[i * 3 + 1] = seg.a[1] + (seg.b[1] - seg.a[1]) * u + ny * jitter;
    check[i * 3 + 2] = (r2[i] - 0.5) * 0.5;
  }
}

function fillThinking(i: number, tm: number, n: number, out: Float32Array): void {
  const ring = i % 3;
  const angle = (Math.floor(i / 3) / (n / 3)) * ORB_TAU + tm * RING_SPEED[ring];
  const x0 = Math.cos(angle) * 0.95;
  const z0 = Math.sin(angle) * 0.95;
  const y1 = -z0 * Math.sin(0.45);
  const z1 = z0 * Math.cos(0.45);
  const tiltCos = Math.cos(RING_TILT[ring]);
  const tiltSin = Math.sin(RING_TILT[ring]);
  out[0] = x0 * tiltCos - y1 * tiltSin;
  out[1] = x0 * tiltSin + y1 * tiltCos;
  out[2] = z1;
  out[3] = 1;
}

function fillSearching(i: number, tm: number, n: number, out: Float32Array): void {
  const radius = 0.95 * Math.sqrt((i + 0.5) / n);
  const theta = i * GOLDEN_ANGLE;
  let delta = ((tm / 1000) * ORB_TAU - theta) % ORB_TAU;
  if (delta < 0) delta += ORB_TAU;
  const alpha = 0.3 + 0.7 * Math.exp(-delta * 1.4);
  out[0] = Math.cos(theta) * radius;
  out[1] = Math.sin(theta) * radius;
  out[2] = alpha * 0.6 - 0.3;
  out[3] = alpha;
}

function fillIdle(state: ThinkingOrbState, i: number, tm: number, fib: Float32Array, level: number, out: Float32Array): void {
  let scale = 0.98 + 0.02 * Math.sin((tm / 2400) * ORB_TAU);
  if (state === 'listening') scale = (0.84 + level * 0.2) * (1 + 0.06 * level * Math.sin(fib[i * 3 + 1] * 5 - tm * 0.012));
  let x = fib[i * 3] * scale;
  let y = fib[i * 3 + 1] * scale;
  let z = fib[i * 3 + 2] * scale;
  const rotA = tm * 4e-4;
  const cosA = Math.cos(rotA);
  const sinA = Math.sin(rotA);
  const xr = x * cosA + z * sinA;
  const zr = -x * sinA + z * cosA;
  const cosB = Math.cos(0.3);
  const sinB = Math.sin(0.3);
  x = xr;
  z = y * sinB + zr * cosB;
  y = y * cosB - zr * sinB;
  out[0] = x;
  out[1] = y;
  out[2] = z;
  out[3] = 1;
}

export function orbTarget(state: ThinkingOrbState, i: number, tm: number, buffers: OrbBuffers, level: number, out: Float32Array): void {
  if (state === 'thinking') {
    fillThinking(i, tm, buffers.n, out);
    return;
  }
  if (state === 'searching') {
    fillSearching(i, tm, buffers.n, out);
    return;
  }
  if (state === 'done') {
    out[0] = buffers.check[i * 3];
    out[1] = buffers.check[i * 3 + 1];
    out[2] = buffers.check[i * 3 + 2];
    out[3] = 1;
    return;
  }
  fillIdle(state, i, tm, buffers.fib, level, out);
}
