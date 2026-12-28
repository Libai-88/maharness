/*! dissolve-ui@0.0.6 · UploadTile / UploadTray
MIT License

Copyright (c) 2026 Rayan Selmi

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
*/

// src/lib/motion-core/upload-tile-demo.ts
import { createSurface } from "./motion-runtime";

// src/lib/motion-core/dissolve/kit.ts
var reducedMotion = () => typeof matchMedia !== "undefined" && matchMedia("(prefers-reduced-motion: reduce)").matches;
function vibrate(pattern) {
  if (typeof navigator === "undefined" || !navigator.userActivation?.hasBeenActive) return;
  navigator.vibrate?.(pattern);
}
function injectStyle(id, css3, root) {
  if (typeof document === "undefined" || (root ?? document).getElementById(id)) return;
  const s = document.createElement("style");
  s.id = id;
  s.textContent = css3;
  (root ?? document.head).appendChild(s);
}
function token(node, name2, fallback) {
  return getComputedStyle(node).getPropertyValue(`--dissolve-${name2}`).trim() || fallback;
}
var fontOf = (node) => getComputedStyle(node).fontFamily || "system-ui, sans-serif";
function onThemeChange(sc, fn) {
  const mo = new MutationObserver(fn);
  mo.observe(document.documentElement, { attributes: true, attributeFilter: ["class", "data-theme", "style"] });
  const mq = matchMedia("(prefers-color-scheme: dark)");
  mq.addEventListener("change", fn);
  sc.onDispose(() => {
    mo.disconnect();
    mq.removeEventListener("change", fn);
  });
}
function propsOf(defaults, initial) {
  let raw = { ...initial };
  const resolve = () => {
    const out = { ...defaults };
    for (const [k, v] of Object.entries(raw)) if (v !== void 0) out[k] = v;
    return out;
  };
  const box = {
    current: resolve(),
    update(next) {
      raw = { ...raw, ...next };
      const prev = box.current;
      box.current = resolve();
      const cur = box.current;
      return new Set([...Object.keys(prev), ...Object.keys(cur)].filter((k) => prev[k] !== cur[k]));
    }
  };
  return box;
}
function bezier(x1, y1, x2, y2) {
  const cx = 3 * x1, bx = 3 * (x2 - x1) - cx, ax = 1 - cx - bx;
  const cy = 3 * y1, by = 3 * (y2 - y1) - cy, ay = 1 - cy - by;
  const X = (t) => ((ax * t + bx) * t + cx) * t;
  const dX = (t) => (3 * ax * t + 2 * bx) * t + cx;
  const Y = (t) => ((ay * t + by) * t + cy) * t;
  return (x) => {
    if (x <= 0) return 0;
    if (x >= 1) return 1;
    let t = x;
    for (let i = 0; i < 8; i++) {
      const e = X(t) - x, d = dX(t);
      if (Math.abs(e) < 1e-6 || Math.abs(d) < 1e-6) break;
      t -= e / d;
    }
    if (t < 0 || t > 1 || Math.abs(X(t) - x) > 1e-4) {
      let lo = 0, hi = 1;
      t = x;
      for (let i = 0; i < 40; i++) {
        if (X(t) < x) lo = t;
        else hi = t;
        t = (lo + hi) / 2;
      }
    }
    return Y(t);
  };
}
var CALM = bezier(0.32, 0.72, 0, 1);
var SPLIT = bezier(0.45, 0, 0.2, 1);
var clamp = (x, a = 0, b = 1) => x < a ? a : x > b ? b : x;
var hash = (i, k) => {
  const x = Math.sin(i * 12.9898 + k * 78.233) * 43758.5453;
  return x - Math.floor(x);
};
function scope() {
  const timers = /* @__PURE__ */ new Set(), handles = /* @__PURE__ */ new Set(), fns = [];
  const sc = {
    alive: true,
    wait: (ms) => new Promise((res) => {
      const t = setTimeout(() => {
        timers.delete(t);
        if (sc.alive) res();
      }, ms);
      timers.add(t);
    }),
    track(h) {
      handles.add(h);
      h.done.then(() => handles.delete(h));
      return h;
    },
    onDispose(fn) {
      fns.push(fn);
    },
    dispose() {
      if (!sc.alive) return;
      sc.alive = false;
      timers.forEach(clearTimeout);
      handles.forEach((h) => h.cancel());
      fns.forEach((f) => f());
    }
  };
  return sc;
}
function value(sc, v0, onChange) {
  let id = 0;
  const a = {
    v: v0,
    vel: 0,
    set(x) {
      id++;
      a.v = x;
      a.vel = 0;
      onChange();
    },
    to(to, ms, ease = CALM, delay = 0) {
      const my = ++id, from = a.v;
      return new Promise((res) => {
        const t0 = performance.now() + delay;
        let lastT = t0;
        const f = (now) => {
          if (my !== id) return res(false);
          if (!sc.alive) return;
          if (now < t0) return void requestAnimationFrame(f);
          const k = ms > 0 ? Math.min(1, (now - t0) / ms) : 1;
          const prev = a.v;
          a.v = from + (to - from) * ease(k);
          const dt = (now - lastT) / 1e3;
          a.vel = dt > 0 ? (a.v - prev) / dt : 0;
          lastT = now;
          onChange();
          if (k < 1) requestAnimationFrame(f);
          else {
            a.vel = 0;
            res(true);
          }
        };
        requestAnimationFrame(f);
      });
    },
    spring(to, { stiffness = 260, damping = 31, mass = 1, eps = 0.02 } = {}) {
      const my = ++id;
      return new Promise((res) => {
        let last = performance.now();
        const f = (now) => {
          if (my !== id) return res(false);
          if (!sc.alive) return;
          let dt = Math.min(0.064, (now - last) / 1e3);
          last = now;
          while (dt > 0) {
            const h = Math.min(1 / 480, dt);
            a.vel += (-stiffness * (a.v - to) - damping * a.vel) / mass * h;
            a.v += a.vel * h;
            dt -= h;
          }
          if (Math.abs(a.v - to) < eps && Math.abs(a.vel) < eps * 10) {
            a.v = to;
            a.vel = 0;
            onChange();
            return res(true);
          }
          onChange();
          requestAnimationFrame(f);
        };
        requestAnimationFrame(f);
      });
    }
  };
  return a;
}
function el(tag, cls = "", html = "") {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (html) e.innerHTML = html;
  return e;
}
var frame = () => new Promise(requestAnimationFrame);
function rr(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
}
function fit(ctx, str, maxW) {
  if (ctx.measureText(str).width <= maxW) return str;
  let out = str;
  while (out.length > 1 && ctx.measureText(out + "\u2026").width > maxW) out = out.slice(0, -1);
  return out.trimEnd() + "\u2026";
}

// src/lib/motion-core/dissolve/engine.ts
var DPR = typeof window === "undefined" ? 1 : Math.min(2, window.devicePixelRatio || 1);
var MAX_GRAINS = 5e3;
var DEFAULT_END = 1.2;
var BASE = 8;
var ss = (t) => t * t * (3 - 2 * t);
var eo = (t) => {
  const u = 1 - t;
  return 1 - u * u * u;
};
var backOut = (t) => {
  const u = t - 1;
  return 1 + 2.7 * u * u * u + 1.7 * u * u;
};
var stage = null;
var canvas2d = (c, opts) => c.getContext("2d", opts);
function ensureStage() {
  if (stage) return stage;
  const overlay = document.createElement("canvas");
  overlay.className = "dissolve-overlay";
  overlay.setAttribute("aria-hidden", "true");
  Object.assign(overlay.style, { position: "fixed", left: "0", top: "0", pointerEvents: "none", zIndex: "var(--dissolve-overlay-z, 2147483000)" });
  document.body.appendChild(overlay);
  const resize = () => {
    overlay.width = innerWidth * DPR;
    overlay.height = innerHeight * DPR;
    overlay.style.width = innerWidth + "px";
    overlay.style.height = innerHeight + "px";
  };
  resize();
  addEventListener("resize", resize);
  window.visualViewport?.addEventListener("resize", resize);
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("width", "0");
  svg.setAttribute("height", "0");
  svg.setAttribute("aria-hidden", "true");
  svg.style.position = "absolute";
  svg.innerHTML = '<filter id="dissolve-goo" color-interpolation-filters="sRGB"><feColorMatrix type="matrix" values="1 0 0 0 0  0 1 0 0 0  0 0 1 0 0  0 0 0 18 -7"/></filter>';
  document.body.appendChild(svg);
  const goo = document.createElement("canvas");
  goo.width = goo.height = 0;
  const flap = document.createElement("canvas");
  stage = { overlay, ctx: canvas2d(overlay), goo, gctx: canvas2d(goo), flap, fctx: canvas2d(flap) };
  return stage;
}
function cloudScale(P) {
  const s = Math.sqrt(P.w * P.h) / 160;
  return s < 0.6 ? 0.6 : s > 1.8 ? 1.8 : s;
}
function burstOut(d, P, strength, extraIdx, randomDir) {
  return (k) => {
    const dx = d[k] - P.ox, dy = d[k + 1] - P.oy;
    const dist = Math.sqrt(dx * dx + dy * dy);
    let ux, uy;
    if (dist < 1) {
      const an = (randomDir ? Math.random() : d[k + 5]) * Math.PI * 2;
      ux = Math.cos(an);
      uy = Math.sin(an);
    } else {
      ux = dx / dist;
      uy = dy / dist;
    }
    const push = (30 + d[k + 3] * 110) * strength;
    const swirl = (d[k + 4] - 0.5) * 30;
    d[k + extraIdx] = ux * push - uy * swirl;
    d[k + extraIdx + 1] = uy * push + ux * swirl;
  };
}
function flingAxis(P) {
  let vx = P.vx, vy = P.vy, sp = Math.hypot(vx, vy);
  if (sp < 1) {
    vx = 1e3;
    vy = 0;
    sp = 1e3;
  }
  const ux = vx / sp, uy = vy / sp;
  return { ux, uy, nx: -uy, ny: ux, sp, k: Math.min(2, Math.max(0.4, sp / 1500)) };
}
function maxTargetDist(P) {
  let m = 0;
  for (let i = 0; i < 4; i++) {
    const dd = Math.hypot(P.x + (i & 1 ? P.w : 0) - P.tx, P.y + (i & 2 ? P.h : 0) - P.ty);
    if (dd > m) m = dd;
  }
  return m || 1;
}
var dust = {
  grain: 3,
  spread: 0.62,
  jitter: 0.1,
  timing: (g, P) => ({ delay: g.lx / P.w * 0.62 + (1 - g.ly / P.h) * 0.04 + g.r1 * 0.1, life: 0.42 }),
  step(o2, t, d, k) {
    const e = t * t;
    o2.cx += (50 + d[k + 3] * 150) * e;
    o2.cy += -(15 + d[k + 4] * 110) * e + Math.sin(t * 7 + d[k + 5] * 6.28) * 5 * t;
    o2.s = 1 - t * 0.55;
    o2.rot = (d[k + 5] - 0.5) * 6 * e;
  }
};
var sand = {
  grain: 2.5,
  spread: 0.5,
  jitter: 0.15,
  timing: (g, P) => ({ delay: g.lx / P.w * 0.5 + g.r1 * 0.15, life: 0.5 }),
  step(o2, t, d, k) {
    const e = t * t;
    o2.cx += (d[k + 3] - 0.3) * 30 * e;
    o2.cy += (60 + d[k + 4] * 220) * e;
    o2.s = 1 - t * 0.3;
  }
};
var ember = {
  grain: 3,
  spread: 0.6,
  jitter: 0.12,
  tint: "dominant",
  timing: (g, P) => ({ delay: g.lx / P.w * 0.52 + (P.h - g.ly) / P.h * 0.12 + g.r1 * 0.12, life: 0.4 }),
  step(o2, t, d, k) {
    const e = t * t;
    o2.cx += (d[k + 3] - 0.5) * 40 * e + Math.sin(t * 5 + d[k + 5] * 6.28) * 8 * t;
    o2.cy += -(40 + d[k + 4] * 140) * e;
    o2.rot = (d[k + 5] - 0.5) * 3 * e;
    const heat = t < 0.12 ? t / 0.12 : t < 0.35 ? 1 - (t - 0.12) / 0.23 * 0.6 : 0.4;
    o2.k = heat * 0.8;
    o2.a = 1;
    const f = t < 0.2 ? 0 : (t - 0.2) / 0.8;
    o2.s = 1 - f * f * (3 - 2 * f);
  }
};
var pixel = {
  grain: 7,
  spread: 0.65,
  jitter: 0.1,
  timing: (g) => ({ delay: g.r1 * 0.75, life: 0.32 }),
  step(o2, t, d, k) {
    const q = Math.floor(t * 5) / 5;
    o2.cx += (d[k + 3] - 0.5) * 24 * q;
    o2.cy += (d[k + 4] - 0.5) * 24 * q;
    o2.s = 1 - q;
    o2.a = 1 - q * q;
  }
};
var vortex = {
  grain: 3,
  timing: (g, P) => {
    const dx = g.lx - P.w / 2, dy = g.ly - P.h / 2;
    return { delay: (1 - Math.sqrt(dx * dx + dy * dy) / P.maxR) * 0.55 + g.r1 * 0.1, life: 0.55 };
  },
  step(o2, t, d, k, P) {
    const dx = d[k] - P.w / 2, dy = d[k + 1] - P.h / 2;
    const e = t * t, r0 = Math.sqrt(dx * dx + dy * dy), an0 = Math.atan2(dy, dx);
    const an = an0 + e * (2.5 + d[k + 3] * 1.5), rr2 = r0 * (1 - e);
    o2.cx = P.x + P.w / 2 + Math.cos(an) * rr2;
    o2.cy = P.y + P.h / 2 + Math.sin(an) * rr2;
    o2.s = 1 - t * 0.6;
    o2.rot = an - an0;
  }
};
var snap = {
  grain: 3,
  ownsOrigin: true,
  extra: 2,
  timing: (g, P) => ({ delay: Math.hypot(g.lx - P.ox, g.ly - P.oy) / (P.maxD || 1) * 0.55 + g.r1 * 0.08, life: 0.45 }),
  prepare(d, stride, count, P) {
    const f = burstOut(d, P, P.n0 > 0 ? P.n0 : 1, 8, true);
    for (let i = 0; i < count; i++) f(i * stride);
  },
  step(o2, t, d, k) {
    const u = 1 - t, e = 1 - u * u * u;
    o2.cx += d[k + 8] * e;
    o2.cy += d[k + 9] * e - 20 * t * t;
    o2.s = 1 - 0.6 * t;
    o2.rot = (d[k + 5] - 0.5) * 4 * e;
  }
};
var fling = {
  grain: 3,
  extra: 5,
  spread: 0.5,
  jitter: 0.08,
  duration: (P) => {
    const sp = Math.hypot(P.vx, P.vy) || 1e3;
    return Math.min(1500, Math.max(700, 1800 - sp * 0.4));
  },
  timing: (g, P) => {
    const { ux, uy, k } = flingAxis(P);
    const pn = ((g.lx - P.w / 2) * ux + (g.ly - P.h / 2) * uy) / (P.maxR || 1);
    return { delay: (1 - (pn + 1) / 2) * 0.45 + g.r1 * 0.1, life: Math.min(0.42 / Math.sqrt(k), 0.6) };
  },
  prepare(d, stride, count, P) {
    const { ux, uy, nx, ny, sp, k } = flingAxis(P);
    const msp = Math.min(sp, 5e3);
    for (let i = 0; i < count; i++) {
      const o2 = i * stride;
      const travel = (80 + d[o2 + 3] * 160) * k, side = (d[o2 + 4] - 0.5) * 40 * k;
      d[o2 + 8] = ux * travel + nx * side;
      d[o2 + 9] = uy * travel + ny * side;
      const mom = msp * (d[o2 + 7] * P.sec / DEFAULT_END) / 3;
      d[o2 + 10] = ux * mom;
      d[o2 + 11] = uy * mom;
      d[o2 + 12] = (d[o2 + 5] - 0.5) * 5 * k;
    }
  },
  step(o2, t, d, k) {
    const e = t * t, u = 1 - t, m = 1 - u * u * u;
    o2.cx += d[k + 8] * e + d[k + 10] * m;
    o2.cy += d[k + 9] * e + d[k + 11] * m;
    o2.s = 1 - 0.5 * t;
    o2.rot = d[k + 12] * e;
  }
};
var stream = {
  grain: 3.5,
  natural: "both",
  extra: 4,
  timing: (g, P) => ({ delay: Math.hypot(P.x + g.lx - P.tx, P.y + g.ly - P.ty) / maxTargetDist(P) * 0.45 + g.r1 * 0.15, life: 0.5 }),
  prepare(d, stride, count, P) {
    const jx = P.tw > 0 ? Math.min(P.tw * 0.5, 14) : 6, jy = P.th > 0 ? Math.min(P.th * 0.5, 14) : 6;
    for (let i = 0; i < count; i++) {
      const k = i * stride;
      const p0x = P.x + d[k], p0y = P.y + d[k + 1], r2 = d[k + 3], r3 = d[k + 4], r4 = d[k + 5];
      const ex = P.tx + (r2 - 0.5) * jx, ey = P.ty + (r3 - 0.5) * jy;
      const dx = p0x - ex, dy = p0y - ey, D = Math.sqrt(dx * dx + dy * dy) || 1;
      const near = Math.min(1, 0.35 + D / 450);
      let c1x, c1y;
      if (P.dir === 0) {
        c1x = (p0x + ex) / 2 + (r4 - 0.5) * 120 * near;
        c1y = Math.min(p0y, ey) - (80 + r2 * 120) * near;
      } else {
        const side = (r4 - 0.5) * Math.min(D, 320) * 0.7;
        c1x = (p0x + ex) / 2 + -dy / D * side;
        c1y = (p0y + ey) / 2 + dx / D * side - (20 + r2 * 60) * near;
      }
      d[k + 8] = c1x;
      d[k + 9] = c1y;
      d[k + 10] = ex;
      d[k + 11] = ey;
    }
  },
  step(o2, t, d, k, P) {
    const rx = P.x + d[k], ry = P.y + d[k + 1], c1x = d[k + 8], c1y = d[k + 9], ex = d[k + 10], ey = d[k + 11], r4 = d[k + 5];
    if (P.dir === 0) {
      const u2 = ss(t), v2 = 1 - u2;
      o2.cx = v2 * v2 * rx + 2 * v2 * u2 * c1x + u2 * u2 * ex;
      o2.cy = v2 * v2 * ry + 2 * v2 * u2 * c1y + u2 * u2 * ey;
      o2.s = 1 - 0.7 * u2;
      o2.rot = (r4 - 0.5) * 8 * u2;
      o2.a = t < 0.9 ? 1 : (1 - t) * 10;
      return;
    }
    if (t >= 1) {
      o2.a = 1;
      return;
    }
    const u = eo(t), v = 1 - u;
    o2.cx = v * v * ex + 2 * v * u * c1x + u * u * rx;
    o2.cy = v * v * ey + 2 * v * u * c1y + u * u * ry;
    o2.s = 0.3 + 0.7 * u;
    o2.rot = (r4 - 0.5) * 8 * v;
    o2.a = ss(Math.min(1, t * 4));
  }
};
var gather = {
  grain: 3,
  natural: "in",
  extra: 2,
  timing: (g, P) => ({ delay: g.ly / P.h * 0.4 + g.lx / P.w * 0.1 + g.r1 * 0.15, life: 0.5 }),
  prepare(d, stride, count, P) {
    const sc = cloudScale(P);
    for (let i = 0; i < count; i++) {
      const k = i * stride, ang = d[k + 3] * Math.PI * 2, dist = (40 + d[k + 4] * 120) * sc;
      d[k + 8] = Math.cos(ang) * dist;
      d[k + 9] = Math.sin(ang) * dist;
    }
  },
  step(o2, t, d, k) {
    if (t >= 1) {
      o2.a = 1;
      return;
    }
    const v = 1 - backOut(t);
    o2.cx += d[k + 8] * v;
    o2.cy += d[k + 9] * v;
    o2.s = 1 - 0.6 * (1 - Math.min(1, t * 1.5));
    o2.rot = (d[k + 5] - 0.5) * 4 * v;
    o2.a = ss(Math.min(1, t * 2.5));
  }
};
var rain = {
  grain: 3,
  natural: "in",
  extra: 2,
  timing: (g, P) => ({ delay: (1 - g.ly / P.h) * 0.45 + g.r1 * 0.2, life: 0.5 }),
  prepare(d, stride, count, P) {
    const sc = cloudScale(P);
    for (let i = 0; i < count; i++) {
      const k = i * stride;
      d[k + 8] = (d[k + 3] - 0.5) * 20;
      d[k + 9] = (120 + d[k + 4] * 200) * sc;
    }
  },
  step(o2, t, d, k) {
    if (t >= 1) {
      o2.a = 1;
      return;
    }
    const LAND = 0.82;
    if (t < LAND) {
      const q = t / LAND;
      o2.cx += d[k + 8] * (1 - q);
      o2.cy -= d[k + 9] * (1 - q * q);
    } else {
      const q = (t - LAND) / (1 - LAND);
      o2.cy -= Math.sin(q * Math.PI) * (1.5 + d[k + 5] * 2.5) * (1 - q);
    }
    o2.a = ss(Math.min(1, t * 4));
  }
};
var print = {
  grain: 3,
  natural: "in",
  tint: [0.08, 0.08, 0.09],
  // fresh ink is black
  timing: (g, P) => ({ delay: g.row / Math.max(1, P.rows - 1) * 0.8 + g.r1 * 0.03, life: 0.3 }),
  step(o2, t) {
    if (t >= 1) {
      o2.a = 1;
      return;
    }
    const v = 1 - eo(t);
    o2.cy -= 8 * v;
    o2.s = 1 + 0.45 * v;
    o2.k = 1 - ss(t);
    o2.a = ss(Math.min(1, t * 2.5));
  }
};
var charge = {
  grain: 3,
  end: 1,
  ownsOrigin: true,
  extra: 5,
  tint: "dominant",
  // heats toward the element's own color
  timing: (g, P) => ({ delay: Math.hypot(g.lx - P.ox, g.ly - P.oy) / (P.maxD || 1) * 0.4 + g.r1 * 0.06, life: 0.5 }),
  prepare(d, stride, count, P) {
    const f = burstOut(d, P, (P.n0 > 0 ? P.n0 : 1) * 1.4, 8, false);
    for (let i = 0; i < count; i++) {
      const k = i * stride, lx = d[k], ly = d[k + 1];
      f(k);
      let edge = lx, nx = -1, ny = 0;
      if (P.w - lx < edge) {
        edge = P.w - lx;
        nx = 1;
        ny = 0;
      }
      if (ly < edge) {
        edge = ly;
        nx = 0;
        ny = -1;
      }
      if (P.h - ly < edge) {
        edge = P.h - ly;
        nx = 0;
        ny = 1;
      }
      d[k + 10] = nx;
      d[k + 11] = ny;
      d[k + 12] = Math.max(0, edge);
    }
  },
  step(o2, t, d, k, _P, a0, a1) {
    const c = a0 < 0 ? 0 : a0 > 1 ? 1 : a0;
    if (c > 0) {
      const c2 = c * c, keep = 1 - t, r2 = d[k + 3], r4 = d[k + 5];
      const A = c2 * 2.5 * keep;
      o2.cx += Math.sin(a1 * 0.05 + r4 * 6.28) * A;
      o2.cy += Math.cos(a1 * 0.047 + r2 * 6.28) * A;
      const band = c * 12, edge = d[k + 12];
      if (edge < band) {
        const f = 1 - edge / band;
        const push = f * c * 6 * d[k + 4] * keep * (0.6 + 0.4 * Math.sin(a1 * 0.013 + r2 * 6.28));
        o2.cx += d[k + 10] * push;
        o2.cy += d[k + 11] * push;
        o2.a *= 1 - 0.3 * f * c;
      }
      o2.k = c2 * 0.85;
    }
    if (t > 0) {
      const u = 1 - t, e = 1 - u * u * u;
      o2.cx += d[k + 8] * e;
      o2.cy += d[k + 9] * e - 20 * t * t;
      o2.s = 1 - 0.6 * t;
      o2.rot = (d[k + 5] - 0.5) * 4 * e;
    }
  }
};
function peelGeom(P, t, a0, a1) {
  const L = Math.sqrt(P.w * P.w + P.h * P.h);
  if (P.n0 === 1) return { ax: P.n1, ay: P.n2, fx: a0, fy: a1, L, hand: true };
  const q = t < 0.72 ? t / 0.72 : 1, f = ss(q) * L * 1.04;
  return { ax: P.w, ay: P.h, fx: P.w - P.w / L * 2 * f, fy: P.h - P.h / L * 2 * f, L, hand: false };
}
var peel = {
  grain: 3,
  end: 1.2,
  ownsOrigin: true,
  tint: "paper",
  // back of the sticker
  duration: () => 1900,
  timing: () => ({ delay: 0, life: 1.2 }),
  step(o2, t, d, k, P, a0, a1) {
    const { ax, ay, fx, fy, L, hand } = peelGeom(P, t, a0, a1);
    o2.a = 1;
    let nx = fx - ax, ny = fy - ay;
    const len = Math.sqrt(nx * nx + ny * ny);
    if (len > 0.5) {
      nx /= len;
      ny /= len;
      const lx = d[k], ly = d[k + 1];
      const sd = (lx - (ax + fx) / 2) * nx + (ly - (ay + fy) / 2) * ny;
      if (sd < 0) {
        o2.cx -= 2 * sd * nx;
        o2.cy -= 2 * sd * ny;
        o2.s = 0;
      } else {
        const mx = lx - 2 * sd * nx, my = ly - 2 * sd * ny;
        if (mx >= 0 && mx <= P.w && my >= 0 && my <= P.h) o2.s = 0;
        else if (sd < 26) {
          const q = 1 - sd / 26;
          o2.dark = 0.32 * q * q;
        }
      }
    }
    if (hand) {
      if (t > 0.6) o2.s *= 1 - ss((t - 0.6) / 0.4);
      return;
    }
    if (t > 0.62) {
      const v = (t - 0.62) / 0.38, e = v * v;
      o2.cx -= P.w / L * 160 * e;
      o2.cy -= P.h / L * 160 * e + 40 * e;
      o2.rot = -0.6 * e;
      o2.s *= 1 - ss(v);
    }
  },
  /**
   * Draws the peeled flap in one piece: the view mirrored across the fold, clipped to the
   * peeled half plane, then covered with a paper gradient (crease, curl highlight, matte).
   * The view's own alpha shapes it, so rounded corners stay rounded.
   */
  post(b, p, offX, offY) {
    const { overlay, ctx, flap, fctx } = ensureStage();
    const { P } = b;
    const t = Math.min(1, Math.max(0, p / 1.2));
    const G = peelGeom(P, t, b.aux.a0, b.aux.a1);
    let nx = G.fx - G.ax, ny = G.fy - G.ay;
    const len = Math.sqrt(nx * nx + ny * ny);
    if (len < 0.5) return;
    nx /= len;
    ny /= len;
    const mx = (G.ax + G.fx) / 2, my = (G.ay + G.fy) / 2;
    const c0 = mx * nx + my * ny;
    let tx = 0, ty = 0, rot = 0, sc = 1;
    if (G.hand) {
      if (t > 0.6) sc = 1 - ss((t - 0.6) / 0.4);
    } else if (t > 0.62) {
      const v = (t - 0.62) / 0.38, e = v * v;
      tx = -(P.w / G.L) * 160 * e;
      ty = -(P.h / G.L) * 160 * e - 40 * e;
      rot = -0.6 * e;
      sc = 1 - ss(v);
    }
    if (sc <= 0.01) return;
    if (flap.width !== overlay.width || flap.height !== overlay.height) {
      flap.width = overlay.width;
      flap.height = overlay.height;
    }
    fctx.setTransform(1, 0, 0, 1, 0, 0);
    fctx.clearRect(0, 0, flap.width, flap.height);
    fctx.translate((P.x + offX) * DPR, (P.y + offY) * DPR);
    fctx.scale(DPR, DPR);
    fctx.translate(mx + tx, my + ty);
    fctx.rotate(rot);
    fctx.scale(sc, sc);
    fctx.translate(-mx, -my);
    fctx.transform(1 - 2 * nx * nx, -2 * nx * ny, -2 * nx * ny, 1 - 2 * ny * ny, 2 * c0 * nx, 2 * c0 * ny);
    const big = 4 * G.L + P.w + P.h;
    const ux = -ny, uy = nx;
    fctx.beginPath();
    fctx.moveTo(mx + ux * big, my + uy * big);
    fctx.lineTo(mx - ux * big, my - uy * big);
    fctx.lineTo(mx - ux * big - nx * big, my - uy * big - ny * big);
    fctx.lineTo(mx + ux * big - nx * big, my + uy * big - ny * big);
    fctx.closePath();
    fctx.drawImage(b.source, 0, 0, P.w, P.h);
    fctx.globalCompositeOperation = "destination-in";
    fctx.fillStyle = "#000";
    fctx.fill();
    fctx.globalCompositeOperation = "source-atop";
    const gr = fctx.createLinearGradient(mx, my, mx - nx * G.L, my - ny * G.L);
    const stop = (px, shade) => {
      const v = Math.round(shade * 246);
      gr.addColorStop(Math.min(1, px / G.L), `rgb(${v - 5}, ${v - 3}, ${v})`);
    };
    stop(0, 0.8);
    stop(6, 0.97);
    stop(40, 0.88);
    stop(G.L, 0.86);
    fctx.fillStyle = gr;
    fctx.fillRect(-big, -big, big * 2 + P.w, big * 2 + P.h);
    fctx.globalCompositeOperation = "source-over";
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1;
    ctx.drawImage(flap, 0, 0);
    ctx.restore();
  }
};
var melt = {
  // Warm wax: sag + drips on one global clock (see src/dissolve/variants/melt.tsx).
  grain: 3,
  extra: 3,
  end: 1.2,
  ownsOrigin: true,
  goo: 2.6,
  duration: () => 1800,
  timing: () => ({ delay: 0, life: 1.2 }),
  prepare(d, stride, count, P) {
    const ph = Math.random() * Math.PI * 2;
    const drips = 3 + Math.floor(Math.random() * 4), dx = [], da = [], dw = [];
    for (let j = 0; j < drips; j++) {
      dx.push((j + 0.25 + Math.random() * 0.5) / drips * P.w);
      da.push(0.55 + Math.random() * 0.45);
      dw.push(5 + Math.random() * 7);
    }
    for (let i = 0; i < count; i++) {
      const k = i * stride, x = d[k];
      d[k + 8] = 0.55 + 0.45 * (0.5 + 0.5 * Math.sin(x / P.w * 5.2 + ph));
      let best = 0, off = 0;
      for (let j = 0; j < drips; j++) {
        const g = da[j] * Math.exp(-((x - dx[j]) ** 2) / (2 * dw[j] * dw[j]));
        if (g > best) {
          best = g;
          off = dx[j] - x;
        }
      }
      d[k + 9] = best;
      d[k + 10] = off;
    }
  },
  step(o2, t, d, k, P) {
    const v = d[k + 1] / P.h, e = t * t * (1.6 - 0.6 * t), sag = d[k + 8], drip = d[k + 9];
    const v15 = v * Math.sqrt(v), v4 = v * v * v * v;
    const A = P.h * 0.55 * sag, B = (P.h * 1.6 + 160) * drip;
    o2.cy += e * (A * v15 + B * v4) + 14 * e * sag;
    o2.cx += d[k + 10] * 0.45 * e * drip * v4;
    o2.a = 1;
    const stretch = 1 + e * (A * 1.5 * Math.sqrt(v) + B * 4 * v * v * v) / P.h;
    o2.s = Math.min(3.2, stretch) * (t < 0.72 ? 1 : 1 - ss((t - 0.72) / 0.28));
  }
};
var SHARDS = 220;
var GRAVITY_HALF = 450;
var PI3 = Math.PI * 3;
function clipRect(poly, w, h) {
  const planes = [(p) => p.x, (p) => w - p.x, (p) => p.y, (p) => h - p.y];
  let out = poly;
  for (const f of planes) {
    if (!out.length) break;
    const inp = out;
    out = [];
    for (let i = 0; i < inp.length; i++) {
      const a = inp[i], b = inp[(i + 1) % inp.length], fa = f(a), fb = f(b);
      if (fa >= 0) out.push(a);
      if (fa >= 0 !== fb >= 0) {
        const u = fa / (fa - fb);
        out.push({ x: a.x + (b.x - a.x) * u, y: a.y + (b.y - a.y) * u });
      }
    }
  }
  return out;
}
function centroid(poly) {
  let A = 0, cx = 0, cy = 0;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i], b = poly[(i + 1) % poly.length], c = a.x * b.y - b.x * a.y;
    A += c;
    cx += (a.x + b.x) * c;
    cy += (a.y + b.y) * c;
  }
  A /= 2;
  if (Math.abs(A) < 1e-9) return { A: 0, x: poly[0].x, y: poly[0].y };
  return { A, x: cx / (6 * A), y: cy / (6 * A) };
}
function polarShards(w, h, ox, oy, maxD, q, S) {
  const base = Math.random() * Math.PI * 2, sector = Math.PI * 2 / S;
  const rMin = Math.min(14, Math.max(8, maxD * 0.04)), rEnd = maxD / Math.cos(sector / 2) * 1.05;
  const radii = [0];
  for (let r = rMin; ; r *= q) {
    radii.push(r);
    if (r >= rEnd) break;
  }
  const rings = radii.length, grid = [];
  for (let k = 0; k < rings; k++) {
    const row = [], last = k === rings - 1;
    for (let j = 0; j < S; j++) {
      if (k === 0) {
        row.push({ x: ox, y: oy });
        continue;
      }
      const th = base + j * sector + (last ? 0 : (Math.random() - 0.5) * 0.3 * sector);
      const r = last ? radii[k] : radii[k] * (1 + (Math.random() - 0.5) * 0.12);
      row.push({ x: ox + Math.cos(th) * r, y: oy + Math.sin(th) * r });
    }
    grid.push(row);
  }
  const out = [];
  const keep = (tri) => {
    const c = clipRect(tri, w, h);
    if (c.length >= 3 && Math.abs(centroid(c).A) > 1e-4) out.push(c);
  };
  const cross = (p, q2, r) => (q2.x - p.x) * (r.y - p.y) - (q2.y - p.y) * (r.x - p.x);
  for (let k = 0; k < rings - 1; k++)
    for (let j = 0; j < S; j++) {
      const j2 = (j + 1) % S, A = grid[k][j], B = grid[k][j2], C = grid[k + 1][j2], D = grid[k + 1][j];
      const acOk = cross(A, B, C) * cross(A, C, D) > 0, bdOk = cross(A, B, D) * cross(B, C, D) > 0;
      if (k === 0) keep([A, C, D]);
      else if (acOk && (!bdOk || Math.random() < 0.5)) {
        keep([A, B, C]);
        keep([A, C, D]);
      } else {
        keep([A, B, D]);
        keep([B, C, D]);
      }
    }
  return out;
}
function shatterMesh(w, h, ox, oy, target, fvx, fvy) {
  const cx = Math.min(w, Math.max(0, ox)), cy = Math.min(h, Math.max(0, oy));
  const maxD = Math.max(Math.hypot(cx, cy), Math.hypot(w - cx, cy), Math.hypot(cx, h - cy), Math.hypot(w - cx, h - cy), 1);
  let S = 10 + Math.floor(Math.random() * 5), q = 1.8;
  let polys = polarShards(w, h, cx, cy, maxD, q, S);
  for (let guard = 0; polys.length < target && guard < 80; guard++) {
    if (q > 1.42) q -= 0.06;
    else if (S < 64) S += 2;
    else break;
    polys = polarShards(w, h, cx, cy, maxD, q, S);
  }
  const shards = polys.map((poly) => {
    const g = centroid(poly);
    let ux = g.x - cx, uy = g.y - cy;
    const len = Math.hypot(ux, uy);
    if (len < 1e-3) {
      const a = Math.random() * Math.PI * 2;
      ux = Math.cos(a);
      uy = Math.sin(a);
    } else {
      ux /= len;
      uy /= len;
    }
    const dn = Math.min(1, len / maxD), speed = (120 + Math.random() * 200) * (1 - 0.6 * dn);
    const pts = new Float32Array(poly.length * 2);
    poly.forEach((p, i) => {
      const dx = p.x - g.x, dy = p.y - g.y, l = Math.hypot(dx, dy) || 1;
      pts[i * 2] = dx + dx / l * 0.5;
      pts[i * 2 + 1] = dy + dy / l * 0.5;
    });
    return {
      gx: g.x,
      gy: g.y,
      vx: ux * speed + fvx * 0.3,
      vy: uy * speed + fvy * 0.3,
      ux,
      uy,
      spin: Math.random() - 0.5,
      flip: Math.random(),
      delay: dn * 0.15 + Math.random() * 0.05,
      life: 0.8,
      pts
    };
  });
  return { shards, ox: cx, oy: cy, flashR: Math.min(170, Math.max(60, maxD * 0.55)) };
}
var shatter = {
  grain: 3,
  end: 1,
  custom: true,
  start(opts, finish, aux) {
    const { ctx } = ensureStage();
    const { w, h, source } = opts;
    const o2 = originPoint(opts.origin, w, h);
    const n0 = opts.n?.[0] ?? 0;
    const target = Math.round(Math.min(400, Math.max(60, n0 > 0 ? n0 : SHARDS)));
    const M = shatterMesh(w, h, o2.x, o2.y, target, opts.velocity?.x ?? 0, opts.velocity?.y ?? 0);
    const duration = opts.duration ?? 1500, sec = duration / 1e3, rev = opts.direction === "in";
    const pattern = ctx.createPattern(source, "no-repeat");
    const path = (pts) => {
      ctx.beginPath();
      ctx.moveTo(pts[0], pts[1]);
      for (let i = 2; i < pts.length; i += 2) ctx.lineTo(pts[i], pts[i + 1]);
      ctx.closePath();
    };
    return {
      end: 1,
      rev,
      duration,
      start: opts.hold ? null : performance.now(),
      sx0: scrollX,
      sy0: scrollY,
      aux,
      manual: null,
      finish,
      draw(tn, offX, offY) {
        const X = opts.x + offX, Y = opts.y + offY;
        for (const s of M.shards) {
          let t = (tn - s.delay) / s.life;
          t = t < 0 ? 0 : t > 1 ? 1 : t;
          let px = X + s.gx, py = Y + s.gy, ang = 0, fy = 1, a = 1, light = 1, gl = 0;
          if (t > 0) {
            const gap = t < 0.08 ? 1.5 * t / 0.08 : 1.5, T = t * sec * s.life;
            px += s.ux * gap + s.vx * T;
            py += s.uy * gap + s.vy * T + GRAVITY_HALF * T * T;
            ang = s.spin * 6 * t;
            const phi = s.flip * PI3 * t;
            fy = Math.cos(phi);
            const f = t <= 0.6 ? 0 : (t - 0.6) / 0.4;
            a = t >= 1 ? 0 : 1 - f * f * (3 - 2 * f);
            light = 0.6 + 0.4 * Math.abs(fy);
            const sp = Math.sin(phi), s2 = sp * sp;
            gl = sp > 0 ? 0.55 * s2 * s2 * s2 * a : 0;
          }
          if (a <= 0.01 || Math.abs(fy) < 0.02) continue;
          const ca = Math.cos(ang), sa = Math.sin(ang);
          ctx.setTransform(ca * DPR, sa * DPR, -sa * fy * DPR, ca * fy * DPR, px * DPR, py * DPR);
          pattern.setTransform(new DOMMatrix([1 / DPR, 0, 0, 1 / DPR, -s.gx, -s.gy]));
          path(s.pts);
          ctx.globalAlpha = a;
          ctx.fillStyle = pattern;
          ctx.fill();
          if (light < 0.99) {
            ctx.globalAlpha = (1 - light) * a;
            ctx.fillStyle = "#000";
            ctx.fill();
          }
          if (gl > 0.01) {
            ctx.globalAlpha = gl;
            ctx.fillStyle = "rgb(240, 247, 255)";
            ctx.fill();
          }
        }
        if (!rev && tn > 0) {
          const g = Math.min(1, tn / 0.22), u = 1 - g, r = Math.max(0.5, M.flashR * (1 - u * u * u));
          const fc = Math.min(1, tn / 0.3), op = 0.85 * (1 - fc * fc * (3 - 2 * fc)) * Math.min(1, tn / 0.015);
          if (op > 0.01) {
            const cx = X + M.ox, cy = Y + M.oy;
            ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
            const grad = ctx.createRadialGradient(cx, cy, 0, cx, cy, r);
            grad.addColorStop(0, "rgba(255,255,255,0.95)");
            grad.addColorStop(1, "rgba(255,255,255,0)");
            ctx.globalAlpha = op;
            ctx.fillStyle = grad;
            ctx.beginPath();
            ctx.arc(cx, cy, r, 0, Math.PI * 2);
            ctx.fill();
          }
        }
        ctx.globalAlpha = 1;
      }
    };
  }
};
var VARIANTS = {
  dust,
  sand,
  ember,
  pixel,
  vortex,
  snap,
  fling,
  stream,
  gather,
  rain,
  print,
  charge,
  peel,
  melt,
  morph: { grain: 4, custom: true },
  shatter
};
function originPoint(o2, w, h) {
  if (o2 === "left") return { x: 0, y: h / 2 };
  if (o2 === "right") return { x: w, y: h / 2 };
  if (o2 === "top") return { x: w / 2, y: 0 };
  if (o2 === "bottom") return { x: w / 2, y: h };
  if (o2 === "center" || !o2) return { x: w / 2, y: h / 2 };
  return o2;
}
function originField(o2, lx, ly, P) {
  if (o2 === "left") return lx / P.w;
  if (o2 === "right") return 1 - lx / P.w;
  if (o2 === "top") return ly / P.h;
  if (o2 === "bottom") return 1 - ly / P.h;
  return Math.hypot(lx - P.ox, ly - P.oy) / (P.maxD || 1);
}
function buildParams(b, grain, duration) {
  const { w, h } = b;
  const o2 = originPoint(b.origin, w, h);
  const maxD = Math.max(Math.hypot(o2.x, o2.y), Math.hypot(w - o2.x, o2.y), Math.hypot(o2.x, h - o2.y), Math.hypot(w - o2.x, h - o2.y));
  const t = b.target, n = b.n ?? [];
  return {
    x: b.x,
    y: b.y,
    w,
    h,
    grain,
    cols: Math.ceil(w / grain),
    rows: Math.ceil(h / grain),
    maxR: Math.hypot(w / 2, h / 2),
    dir: b.direction === "in" ? 1 : 0,
    sec: duration / 1e3,
    hasOrigin: b.origin ? 1 : 0,
    ox: o2.x,
    oy: o2.y,
    maxD,
    vx: b.velocity?.x ?? 0,
    vy: b.velocity?.y ?? 0,
    tx: t ? t.x + t.width / 2 : innerWidth / 2,
    ty: t ? t.y + t.height / 2 : innerHeight - 64,
    tw: t?.width ?? 24,
    th: t?.height ?? 24,
    n0: n[0] ?? 0,
    n1: n[1] ?? 0,
    n2: n[2] ?? 0,
    n3: n[3] ?? 0
  };
}
function dominant(canvas) {
  const w = 48, h = Math.max(1, Math.round(48 * canvas.height / canvas.width));
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  const x = canvas2d(c, { willReadFrequently: true });
  x.drawImage(canvas, 0, 0, w, h);
  const px = x.getImageData(0, 0, w, h).data;
  const count = new Float32Array(512), sum = new Float32Array(1536);
  for (let i = 0; i < px.length; i += 4) {
    if (px[i + 3] < 128) continue;
    const r = px[i], g = px[i + 1], b = px[i + 2];
    const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
    const wt = 0.15 + (mx ? (mx - mn) / mx : 0);
    const q = r >> 5 << 6 | g >> 5 << 3 | b >> 5;
    count[q] += wt;
    sum[q * 3] += r * wt;
    sum[q * 3 + 1] += g * wt;
    sum[q * 3 + 2] += b * wt;
  }
  let best = 0;
  for (let q = 1; q < 512; q++) if (count[q] > count[best]) best = q;
  const n = count[best] || 1;
  return [sum[best * 3] / n, sum[best * 3 + 1] / n, sum[best * 3 + 2] / n];
}
function tintLayer(source, tint) {
  const c = document.createElement("canvas");
  c.width = source.width;
  c.height = source.height;
  const t = canvas2d(c);
  t.drawImage(source, 0, 0);
  if (tint === "paper") {
    t.globalCompositeOperation = "source-atop";
    t.fillStyle = "rgb(236, 238, 243)";
    t.fillRect(0, 0, c.width, c.height);
    return c;
  }
  if (tint === "dominant") {
    const lift = (v) => Math.round(v + (255 - v) * 0.3);
    const [r, g, b] = dominant(source);
    t.globalCompositeOperation = "source-atop";
    t.fillStyle = `rgb(${lift(r)}, ${lift(g)}, ${lift(b)})`;
  } else {
    t.globalCompositeOperation = "multiply";
    t.fillStyle = `rgb(${tint.map((v) => Math.round(v * 255)).join(",")})`;
    t.fillRect(0, 0, c.width, c.height);
    t.globalCompositeOperation = "destination-in";
    t.drawImage(source, 0, 0);
    return c;
  }
  t.fillRect(0, 0, c.width, c.height);
  return c;
}
var bursts = /* @__PURE__ */ new Set();
var running = false;
function play(opts) {
  const v = VARIANTS[opts.preset ?? "dust"];
  let resolveDone;
  const done = new Promise((r) => resolveDone = r);
  const handle = { done, aux: { a0: 0, a1: 0 }, set() {
  }, release() {
  }, cancel() {
  } };
  if (!v || reducedMotion() || !(opts.w > 0 && opts.h > 0)) {
    resolveDone();
    return handle;
  }
  if (v.custom) {
    if (!v.start) {
      resolveDone();
      return handle;
    }
    launch(v.start(opts, resolveDone, handle.aux), handle);
    return handle;
  }
  let grain = opts.grain ?? v.grain;
  const min = Math.sqrt(opts.w * opts.h / MAX_GRAINS);
  if (grain < min) grain = Math.ceil(min * 2) / 2;
  const P0 = buildParams(opts, grain, 1e3);
  const duration = opts.duration ?? (v.duration ? v.duration(P0) : 1500);
  const P = buildParams(opts, grain, duration);
  const end = v.end ?? DEFAULT_END;
  const natural = v.natural ?? "out";
  const dirName = opts.direction ?? (natural === "in" ? "in" : "out");
  const rev = natural !== "both" && natural !== dirName;
  const stride = BASE + (v.extra ?? 0);
  const count = P.cols * P.rows;
  const d = new Float32Array(count * stride);
  const origin = !v.ownsOrigin ? opts.origin : void 0;
  const cascade = opts.field === "cascade" ? cascadeField(P, opts.rows, end) : null;
  const spread = v.spread ?? 0.55, jitter = v.jitter ?? 0.08;
  for (let r = 0; r < P.rows; r++)
    for (let c = 0; c < P.cols; c++) {
      const i = r * P.cols + c, k = i * stride;
      const g = { i, col: c, row: r, lx: (c + 0.5) * grain, ly: (r + 0.5) * grain, r1: Math.random(), r2: Math.random(), r3: Math.random(), r4: Math.random() };
      const tm = v.timing(g, P);
      d[k] = g.lx;
      d[k + 1] = g.ly;
      d[k + 2] = g.r1;
      d[k + 3] = g.r2;
      d[k + 4] = g.r3;
      d[k + 5] = g.r4;
      d[k + 6] = cascade ? cascade(g, tm.life) : origin ? originField(origin, g.lx, g.ly, P) * spread + g.r1 * jitter : tm.delay;
      d[k + 7] = tm.life;
    }
  v.prepare?.(d, stride, count, P);
  launch({
    v,
    P,
    d,
    stride,
    count,
    end,
    rev,
    duration,
    source: opts.source,
    tinted: v.tint ? tintLayer(opts.source, v.tint) : null,
    sx0: opts.fixed ? null : scrollX,
    sy0: opts.fixed ? null : scrollY,
    start: opts.hold ? null : performance.now(),
    aux: handle.aux,
    finish: resolveDone,
    manual: null
  }, handle);
  return handle;
}
function launch(b, handle) {
  ensureStage();
  handle.set = (p) => {
    b.manual = Math.max(0, Math.min(b.end, p));
  };
  handle.release = () => {
    if (b.start) return;
    b.start = performance.now() - (b.manual ?? 0) / b.end * b.duration;
    b.manual = null;
  };
  handle.end = b.end;
  handle.cancel = () => {
    bursts.delete(b);
    b.finish();
  };
  bursts.add(b);
  if (!running) {
    running = true;
    requestAnimationFrame(frame2);
  }
}
function cascadeField(P, rows, end) {
  const bounds = (rows ?? []).filter(Number.isFinite).sort((a, b) => a - b);
  const indexOf = (y) => {
    let lo = 0, hi = bounds.length;
    while (lo < hi) {
      const m = lo + hi >> 1;
      if (bounds[m] <= y) lo = m + 1;
      else hi = m;
    }
    return lo;
  };
  const first = indexOf(0), span = Math.max(0, indexOf(Math.max(0, P.h - 0.5)) - first);
  return (g, life) => {
    const B = Math.max(0, end - life - 5e-3);
    const fx = Math.min(1, Math.max(0, g.lx / P.w));
    if (bounds.length) {
      const total2 = span * 0.06 + 0.3 + 0.08, k2 = total2 > B ? B / total2 : 1;
      const idx = Math.min(span, Math.max(0, indexOf(g.ly) - first));
      return (idx * 0.06 + fx * 0.3 + g.r1 * 0.08) * k2;
    }
    const total = 0.78, k = total > B ? B / total : 1;
    return (g.ly / P.h * 0.45 + fx * 0.25 + g.r1 * 0.08) * k;
  };
}
var o = { cx: 0, cy: 0, s: 1, rot: 0, a: 1, k: 0, shade: 1, dark: 0, paper: 0 };
function frame2(now) {
  const { overlay, ctx, goo, gctx } = ensureStage();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, overlay.width, overlay.height);
  for (const b of bursts) {
    const raw = b.manual != null ? b.manual : b.start ? (now - b.start) / b.duration * b.end : 0;
    if (raw >= b.end) {
      bursts.delete(b);
      b.finish();
      continue;
    }
    const p = b.rev ? b.end - raw : raw;
    const offX = b.sx0 == null ? 0 : b.sx0 - scrollX, offY = b.sy0 == null ? 0 : b.sy0 - scrollY;
    if ("draw" in b) {
      b.draw(p, offX, offY);
      continue;
    }
    const { P, d, stride, v } = b;
    const g = P.grain, sg = g * DPR, a0 = b.aux.a0, a1 = b.aux.a1;
    const x = v.goo ? gctx : ctx;
    if (v.goo) {
      if (goo.width !== overlay.width) goo.width = overlay.width;
      if (goo.height !== overlay.height) goo.height = overlay.height;
      gctx.setTransform(1, 0, 0, 1, 0, 0);
      gctx.clearRect(0, 0, goo.width, goo.height);
    }
    for (let i = 0; i < b.count; i++) {
      const k = i * stride;
      let t = (p - d[k + 6]) / d[k + 7];
      t = t < 0 ? 0 : t > 1 ? 1 : t;
      o.cx = P.x + d[k];
      o.cy = P.y + d[k + 1];
      o.s = 1;
      o.rot = 0;
      o.k = 0;
      o.shade = 1;
      o.dark = 0;
      o.paper = 0;
      o.a = 1 - t * t * (3 - 2 * t);
      v.step(o, t, d, k, P, a0, a1);
      if (o.a <= 0.01 || o.s <= 0) continue;
      const cs = Math.cos(o.rot) * o.s * DPR, sn = Math.sin(o.rot) * o.s * DPR;
      x.setTransform(cs, sn, -sn, cs, (o.cx + offX) * DPR, (o.cy + offY) * DPR);
      x.globalAlpha = o.a > 1 ? 1 : o.a;
      const sx = d[k] * DPR - sg / 2, sy = d[k + 1] * DPR - sg / 2;
      if (o.paper > 0) {
        const pv = Math.round(o.paper * 246);
        x.fillStyle = `rgb(${pv - 5}, ${pv - 3}, ${pv})`;
        x.fillRect(-g / 2, -g / 2, g, g);
        continue;
      }
      x.drawImage(b.source, sx, sy, sg, sg, -g / 2, -g / 2, g, g);
      if (o.dark > 5e-3) {
        x.globalAlpha = o.dark;
        x.fillStyle = "#000";
        x.fillRect(-g / 2, -g / 2, g, g);
      }
      if (o.k > 0.01 && b.tinted) {
        x.globalAlpha = (o.a > 1 ? 1 : o.a) * (o.k > 1 ? 1 : o.k);
        x.drawImage(b.tinted, sx, sy, sg, sg, -g / 2, -g / 2, g, g);
        if (o.shade < 1) {
          x.globalAlpha = (1 - o.shade) * 0.9;
          x.fillStyle = "#1a1d24";
          x.fillRect(-g / 2, -g / 2, g, g);
        }
      }
    }
    v.post?.(b, p, offX, offY);
    if (v.goo) {
      const r = Math.min(1, Math.max(0, (raw - 0.2) / 0.5)) * v.goo * DPR;
      ctx.save();
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.globalAlpha = 1;
      ctx.filter = r > 0.2 ? `blur(${r.toFixed(2)}px) url(#dissolve-goo)` : "none";
      ctx.drawImage(goo, 0, 0);
      ctx.restore();
    }
  }
  ctx.globalAlpha = 1;
  if (bursts.size) requestAnimationFrame(frame2);
  else {
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, overlay.width, overlay.height);
    running = false;
    if (goo.width) goo.width = goo.height = 0;
  }
}
function snapshot(w, h, fn) {
  const c = document.createElement("canvas");
  c.width = Math.ceil(w * DPR);
  c.height = Math.ceil(h * DPR);
  const x = canvas2d(c);
  x.scale(DPR, DPR);
  fn(x);
  return c;
}

// src/lib/motion-core/dissolve/upload-tile.core.ts
var DEFAULTS = { size: 72, spacing: 0, haptics: true };
var PAD = 6;
var GRAIN = 2;
var WINDOW = 0.18;
var DRIFT = 10;
var CHASE = 240;
var INTRO = 420;
var CROSS_IN = 220;
var OPEN = 300;
var CALM_CSS = "cubic-bezier(0.32, 0.72, 0, 1)";
var DOC = "M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z M14 3v5h5";
var X_ICON = '<svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true"><path d="M2.5 2.5l5 5M7.5 2.5l-5 5"/></svg>';
var CSS = `
:where([data-dissolve="upload-tile"]) { position: relative; flex: none; }
:where(.dissolve-upload-box) { position: absolute; left: 0; top: 0; box-sizing: border-box; }
:where(.dissolve-upload-box[role="button"]) { cursor: pointer; -webkit-tap-highlight-color: transparent; }
:where(.dissolve-upload-box:focus-visible) { outline: 2px solid var(--dissolve-accent, rgb(10 132 255)); outline-offset: -2px; border-radius: 22px; }
:where(.dissolve-upload-spot) { position: absolute; border-radius: 16px; box-shadow: inset 0 0 0 1px var(--dissolve-border, rgb(60 60 67 / 0.12)); pointer-events: none; }
:where(.dissolve-upload-face) { display: block; border-radius: 16px; background: var(--dissolve-surface-2, rgb(229 229 234)); }
:where(.dissolve-upload-cross:focus-visible) { outline: 2px solid var(--dissolve-accent, rgb(10 132 255)); outline-offset: 2px; }
:where(.dissolve-upload-asm) { position: absolute; left: 0; top: 0; display: block; pointer-events: none; }
`;
function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
function grainField(size) {
  const n = Math.floor(size / GRAIN), data = [];
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) {
    const i = r * n + c, lx = (c + 0.5) * GRAIN, ly = (r + 0.5) * GRAIN;
    data.push(lx, ly, (0.78 * (lx / size) + 0.22 * hash(i, 1)) * (1 - WINDOW), (hash(i, 2) - 0.5) * 2 * DRIFT, (hash(i, 3) - 0.5) * 2 * DRIFT);
  }
  return { n, data };
}
function cover(x, img, w, h) {
  const s = Math.max(w / img.naturalWidth, h / img.naturalHeight), sw = w / s, sh = h / s;
  x.drawImage(img, (img.naturalWidth - sw) / 2, (img.naturalHeight - sh) / 2, sw, sh, 0, 0, w, h);
}
function createUploadTile(host, initial) {
  const root = host.getRootNode();
  injectStyle("dissolve-upload-tile", CSS, root instanceof ShadowRoot ? root : void 0);
  const props = propsOf(DEFAULTS, initial);
  const p = () => props.current;
  const sc = scope();
  const file = p().file;
  const TILE = p().size, OUT = TILE + PAD * 2;
  const reduce = () => p().reducedMotion ?? reducedMotion();
  const zh = () => p().locale === "zh";
  host.dataset.dissolve = "upload-tile";
  host.setAttribute("role", "listitem");
  Object.assign(host.style, { width: "0px", height: OUT + "px" });
  const box = el("div", "dissolve-upload-box");
  Object.assign(box.style, { width: OUT + "px", height: OUT + "px", padding: PAD + "px" });
  box.setAttribute("aria-label", file.name);
  const spot = el("div", "dissolve-upload-spot");
  Object.assign(spot.style, { left: PAD + "px", top: PAD + "px", width: TILE + "px", height: TILE + "px" });
  const face = el("canvas");
  face.width = face.height = Math.round(TILE * DPR);
  Object.assign(face.style, { width: TILE + "px", height: TILE + "px", opacity: "0" });
  const fx = face.getContext("2d");
  const asm = el("canvas", "dissolve-upload-asm");
  asm.width = asm.height = Math.round(OUT * DPR);
  Object.assign(asm.style, { width: OUT + "px", height: OUT + "px" });
  const ax = asm.getContext("2d");
  const cross = el("button", "dissolve-upload-cross", X_ICON);
  face.setAttribute("aria-hidden", "true");
  asm.setAttribute("aria-hidden", "true");
  cross.type = "button";
  cross.tabIndex = -1;
  Object.assign(cross.style, {
    position: "absolute",
    right: "0",
    top: "0",
    width: "20px",
    height: "20px",
    padding: "0",
    border: "0",
    borderRadius: "50%",
    display: "grid",
    placeItems: "center",
    cursor: "pointer",
    opacity: "0",
    visibility: "hidden",
    pointerEvents: "none",
    background: "var(--dissolve-primary, rgb(28 28 30))",
    color: "var(--dissolve-primary-foreground, rgb(255 255 255))"
  });
  box.append(spot, face, asm, cross);
  host.append(box);
  let img = null;
  let bad = false, whole = false, phase = "enter";
  let reportedProgress = 0;
  let settling = false;
  const ctrl = new AbortController();
  sc.onDispose(() => ctrl.abort());
  function decorate() {
    face.className = "dissolve-upload-face" + (p().tileClassName ? " " + p().tileClassName : "");
    cross.setAttribute("aria-label", zh() ? `\u79FB\u9664 ${file.name}` : `Remove ${file.name}`);
    if (phase === "uploading") box.setAttribute("aria-label", zh() ? `\u6B63\u5728\u4E0A\u4F20 ${file.name}\uFF0C\u70B9\u51FB\u53D6\u6D88` : `Uploading ${file.name}, press to cancel`);
  }
  const radius = () => parseFloat(getComputedStyle(face).borderTopLeftRadius) || 0;
  const paper = document.createElement("canvas");
  paper.width = paper.height = face.width;
  const px = paper.getContext("2d");
  function paintFace() {
    const x = px, T = TILE, font = fontOf(host);
    const col = (name2, fallback) => token(host, name2, fallback);
    x.setTransform(DPR, 0, 0, DPR, 0, 0);
    x.clearRect(0, 0, T, T);
    x.save();
    rr(x, 0, 0, T, T, radius());
    x.clip();
    if (img) cover(x, img, T, T);
    else {
      const bg = getComputedStyle(face).backgroundColor;
      x.fillStyle = bg && bg !== "rgba(0, 0, 0, 0)" ? bg : col("surface-2", "rgb(229 229 234)");
      x.fillRect(0, 0, T, T);
      const muted = col("muted", "rgb(142 142 147)");
      x.strokeStyle = muted;
      x.lineWidth = 1.4;
      x.lineJoin = "round";
      x.save();
      x.translate(8, 8);
      x.scale(20 / 24, 20 / 24);
      x.stroke(new Path2D(DOC));
      x.restore();
      x.fillStyle = muted;
      x.font = `700 9px ${font}`;
      x.fillText((file.name.split(".").pop() ?? "").slice(0, 4).toUpperCase(), 31, 21.5);
      x.fillStyle = col("foreground", "rgb(28 28 30)");
      x.font = `600 11px ${font}`;
      x.fillText(fit(x, file.name, T - 16), 8, T - 20);
      x.fillStyle = muted;
      x.font = `400 10px ${font}`;
      x.fillText(formatBytes(file.size), 8, T - 8);
    }
    if (bad) {
      const danger = col("danger", "rgb(255 59 48)");
      x.fillStyle = danger;
      x.globalAlpha = 0.16;
      x.fillRect(0, 0, T, T);
      x.globalAlpha = 1;
      x.strokeStyle = danger;
      x.lineWidth = 1.5;
      rr(x, 0.75, 0.75, T - 1.5, T - 1.5, Math.max(0, radius() - 0.75));
      x.stroke();
      x.font = `700 9px ${font}`;
    }
    x.restore();
    fx.clearRect(0, 0, face.width, face.height);
    fx.drawImage(paper, 0, 0);
  }
  const field = grainField(TILE);
  function drawAsm(P) {
    const G = GRAIN * DPR, d = field.data, n = field.n;
    ax.setTransform(DPR, 0, 0, DPR, 0, 0);
    ax.clearRect(0, 0, OUT, OUT);
    for (let i = 0; i < n * n; i++) {
      const k = i * 5;
      const t = clamp((P - d[k + 2]) / WINDOW);
      if (t <= 0) continue;
      const e = 1 - (1 - t) ** 3, w = e * GRAIN;
      const cx = PAD + d[k] + d[k + 3] * (1 - e), cy = PAD + d[k + 1] + d[k + 4] * (1 - e);
      ax.drawImage(face, i % n * G, (i / n | 0) * G, G, G, cx - w / 2, cy - w / 2, w, w);
    }
  }
  function paintProgress() {
    if (whole) return;
    const plain = reduce();
    face.style.opacity = plain ? (0.15 + 0.85 * prog.v).toFixed(3) : "0";
    asm.style.visibility = plain ? "hidden" : "";
    if (!plain) drawAsm(prog.v);
  }
  const prog = value(sc, 0, paintProgress);
  const crossIn = value(sc, 0, () => {
    cross.style.opacity = crossIn.v.toFixed(3);
    cross.style.transform = reduce() ? "" : `scale(${(0.6 + 0.4 * crossIn.v).toFixed(3)})`;
  });
  async function complete(ms) {
    settling = true;
    const finished = await prog.to(1, reduce() ? 150 : ms, CALM);
    if (!finished || !sc.alive || ctrl.signal.aborted) return;
    whole = true;
    spot.remove();
    face.style.opacity = "1";
    asm.style.visibility = "hidden";
  }
  async function close(reason, burst) {
    host.style.width = "0px";
    await Promise.all([sc.wait(reduce() ? 150 : OPEN), burst]);
    if (sc.alive) p().onRemove?.(file, reason);
  }
  async function leave(reason, preset, origin) {
    phase = "gone";
    prog.set(prog.v);
    box.removeAttribute("role");
    box.tabIndex = -1;
    cross.style.pointerEvents = "none";
    cross.tabIndex = -1;
    if (reduce()) {
      box.style.visibility = "hidden";
      return close(reason);
    }
    const r = box.getBoundingClientRect();
    const src = whole ? snapshot(OUT, OUT, (c) => c.drawImage(face, PAD, PAD, TILE, TILE)) : snapshot(OUT, OUT, (c) => c.drawImage(asm, 0, 0, OUT, OUT));
    box.style.visibility = "hidden";
    const burst = sc.track(play({ source: src, x: r.left, y: r.top, w: OUT, h: OUT, preset, origin, duration: preset === "snap" ? 900 : 1100, grain: 2 }));
    await close(reason, burst.done);
  }
  async function reject(ms, tooLarge = false) {
    phase = "gone";
    box.removeAttribute("role");
    box.tabIndex = -1;
    await complete(ms);
    if (!sc.alive) return;
    const shake = box.animate([0, 6, -6, 0, 6, -6, 0, 6, -6, 0].map((v) => ({ transform: `translateX(${v}px)` })), { duration: reduce() ? 1 : 240 });
    sc.onDispose(() => shake.cancel());
    await shake.finished.catch(() => {
    });
    if (!sc.alive) return;
    bad = true;
    paintFace();
    if (p().haptics) vibrate([20, 60, 20]);
    host.setAttribute("aria-label", zh() ? `${file.name}${tooLarge ? " \u8D85\u51FA\u5927\u5C0F\u9650\u5236" : " \u4E0A\u4F20\u5931\u8D25"}` : `${file.name} ${tooLarge ? "exceeds the size limit" : "failed to upload"}`);
    await sc.wait(260);
    if (sc.alive) leave("rejected", "dust");
  }
  function cancel(origin) {
    if (phase !== "uploading") return;
    ctrl.abort();
    if (p().haptics) vibrate(6);
    leave("cancelled", "snap", origin);
  }
  const onBoxClick = (e) => {
    const r = box.getBoundingClientRect(), s = r.width / OUT || 1;
    cancel({ x: clamp((e.clientX - r.left) / s, 0, OUT), y: clamp((e.clientY - r.top) / s, 0, OUT) });
  };
  const onBoxKey = (e) => {
    if (phase !== "uploading" || e.target !== box) return;
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      cancel({ x: OUT / 2, y: OUT / 2 });
    }
  };
  const onCross = (e) => {
    e.stopPropagation();
    if (phase !== "done") return;
    if (p().haptics) vibrate(6);
    leave("removed", "snap", { x: OUT - 10, y: 10 });
  };
  box.addEventListener("click", onBoxClick);
  box.addEventListener("keydown", onBoxKey);
  cross.addEventListener("click", onCross);
  async function start() {
    if (file.uri) {
      const im = new Image();
      im.crossOrigin = "anonymous";
      im.src = file.uri;
      await Promise.race([im.decode().then(() => {
        img = im;
      }, () => {
      }), sc.wait(1500)]);
    }
    if (!sc.alive) return;
    paintFace();
    await frame();
    if (!sc.alive) return;
    host.style.transition = `width ${reduce() ? 150 : OPEN}ms ${CALM_CSS}`;
    host.style.width = OUT + p().spacing + "px";
    await sc.wait(260);
    if (!sc.alive) return;
    const { maxSize } = p();
    if (maxSize != null && file.size > maxSize) return reject(INTRO, true);
    phase = "uploading";
    box.tabIndex = 0;
    box.setAttribute("role", "button");
    decorate();
    try {
      await p().upload(file, (v) => {
        const progress = clamp(v);
        if (!ctrl.signal.aborted && sc.alive && phase === "uploading" && !settling && Number.isFinite(v) && progress > reportedProgress) {
          reportedProgress = progress;
          prog.to(reportedProgress, CHASE, CALM);
        }
      }, ctrl.signal);
    } catch {
      if (!ctrl.signal.aborted && sc.alive && phase === "uploading") reject(CHASE);
      return;
    }
    if (ctrl.signal.aborted || phase !== "uploading") return;
    await complete(CHASE);
    if (phase !== "uploading" || !sc.alive) return;
    phase = "done";
    box.removeAttribute("role");
    box.tabIndex = -1;
    box.setAttribute("aria-label", file.name);
    cross.tabIndex = 0;
    cross.style.visibility = "visible";
    cross.style.pointerEvents = "auto";
    crossIn.to(1, reduce() ? 150 : CROSS_IN, CALM);
    if (p().haptics) vibrate([10, 40, 18]);
    p().onDone?.(file);
  }
  onThemeChange(sc, () => {
    paintFace();
    paintProgress();
  });
  const media = matchMedia("(prefers-reduced-motion: reduce)");
  media.addEventListener("change", paintProgress);
  sc.onDispose(() => media.removeEventListener("change", paintProgress));
  decorate();
  host.setAttribute("aria-label", file.name);
  start();
  return {
    update(next) {
      const changed = props.update(next);
      if (changed.has("tileClassName") || changed.has("locale")) decorate();
      if (changed.has("tileClassName")) paintFace();
      if (changed.has("tileClassName") || changed.has("reducedMotion")) paintProgress();
      if (changed.has("spacing") && phase !== "gone" && host.style.width !== "0px") host.style.width = OUT + p().spacing + "px";
    },
    destroy() {
      sc.dispose();
      box.remove();
      delete host.dataset.dissolve;
      host.removeAttribute("role");
      host.removeAttribute("aria-label");
      for (const k of ["width", "height", "transition"]) host.style.removeProperty(k);
    }
  };
}

// src/lib/motion-core/dissolve/upload-tray.ts
var css = `
:where(.dissolve-upload-row) { display: flex; min-width: 0; overflow-x: auto; }
:where(.dissolve-upload-add) { flex: none; box-sizing: border-box; padding: 6px; border: 0; background: none; cursor: pointer; display: grid; }
:where(.dissolve-upload-add > span) {
  display: grid; place-items: center; border-radius: 16px;
  color: var(--dissolve-muted, #646464); border: 1.5px dashed var(--dissolve-border, #b9b9b9);
}
:where(.dissolve-upload-add:focus-visible) {
  outline: 2px solid var(--dissolve-accent, #2563eb); outline-offset: -2px; border-radius: 22px;
}
`;
function createUploadTray(host, initial) {
  const root = host.getRootNode();
  injectStyle("dissolve-upload-tray", css, root instanceof ShadowRoot ? root : void 0);
  let props = initial;
  let destroyed = false;
  const row = el("div", "dissolve-upload-row");
  row.setAttribute("role", "list");
  const addItem = el("div");
  addItem.setAttribute("role", "listitem");
  const add = el("button", "dissolve-upload-add", '<span><svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg></span>');
  add.type = "button";
  addItem.append(add);
  row.append(addItem);
  host.append(row);
  const tiles = /* @__PURE__ */ new Map();
  let newest;
  row.ontransitionend = (event) => {
    if (event.target !== newest || event.propertyName !== "width") return;
    newest = void 0;
    row.scrollTo({ left: row.scrollWidth, behavior: props.reducedMotion ?? reducedMotion() ? "instant" : "smooth" });
  };
  add.onclick = () => {
    if (props.haptics !== false) vibrate(6);
    props.onAdd?.();
  };
  function render() {
    const { files, gap = 6, size = 72, onAdd, locale } = props;
    const retained = new Set(files.map((file) => file.id));
    const zh = locale === "zh";
    row.setAttribute("aria-label", zh ? "\u9644\u4EF6" : "Attachments");
    add.setAttribute("aria-label", zh ? "\u6DFB\u52A0\u9644\u4EF6" : "Add attachment");
    addItem.hidden = !onAdd;
    add.style.width = add.style.height = size + 12 + "px";
    add.style.marginRight = gap + "px";
    for (const [id, entry] of tiles) {
      if (retained.has(id)) continue;
      entry.tile?.destroy();
      entry.host.remove();
      tiles.delete(id);
    }
    let position = addItem;
    for (const file of files) {
      let entry = tiles.get(file.id);
      const tileProps = {
        file,
        size,
        spacing: gap,
        upload: props.upload,
        maxSize: props.maxSize,
        haptics: props.haptics,
        tileClassName: props.tileClassName,
        reducedMotion: props.reducedMotion,
        locale
      };
      if (!entry) {
        const tileHost = el("div");
        const record = { host: tileHost };
        row.insertBefore(tileHost, position.nextSibling);
        record.tile = createUploadTile(tileHost, {
          ...tileProps,
          onDone: (uploaded) => props.onDone?.(uploaded),
          onRemove: (removed, reason) => {
            record.tile?.destroy();
            record.host.remove();
            record.tile = void 0;
            props.onRemove?.(removed, reason);
          }
        });
        tiles.set(file.id, record);
        entry = record;
        newest = tileHost;
      } else if (entry.tile) {
        if (position.nextSibling !== entry.host) row.insertBefore(entry.host, position.nextSibling);
        entry.tile.update(tileProps);
      }
      if (entry.tile) position = entry.host;
    }
  }
  render();
  return {
    update(next) {
      if (destroyed) return;
      props = { ...props, ...next };
      render();
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      for (const entry of tiles.values()) entry.tile?.destroy();
      tiles.clear();
      row.remove();
    }
  };
}

export {
  createUploadTile,
  createUploadTray
};
