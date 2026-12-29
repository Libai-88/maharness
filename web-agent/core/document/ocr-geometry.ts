/**
 * OCR 文本框几何原语：纯 TypeScript 实现凸包、最小外接矩形、DB unclip 外扩、
 * 多边形内概率均值与四点透视单应矩阵，不依赖 OpenCV / pyclipper 原生扩展。
 * 参考 RapidOCR（Apache-2.0）DBPostProcess / get_rotate_crop_image 语义。
 */
export type Pt = [number, number];
export type Quad = [Pt, Pt, Pt, Pt];

export const dist = (a: Pt, b: Pt): number => Math.hypot(a[0] - b[0], a[1] - b[1]);

const cross = (o: Pt, a: Pt, b: Pt): number => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);

/** Andrew 单调链凸包（顺时针/逆时针无重复首尾点）。 */
export function convexHull(input: Pt[]): Pt[] {
  const pts = input.slice().sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (pts.length < 3) return pts;
  const lower: Pt[] = [];
  for (const p of pts) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) lower.pop();
    lower.push(p);
  }
  const upper: Pt[] = [];
  for (let i = pts.length - 1; i >= 0; i--) {
    const p = pts[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) upper.pop();
    upper.push(p);
  }
  lower.pop();
  upper.pop();
  return lower.concat(upper);
}

export interface MiniRect {
  box: Quad;
  side: number;
  area: number;
  perim: number;
}

/** 旋转卡壳求凸包最小面积外接矩形，输出按 tl,tr,br,bl 排列的四点。 */
export function minAreaRect(points: Pt[]): MiniRect {
  const hull = convexHull(points);
  if (hull.length < 3) {
    const xs = points.map((p) => p[0]);
    const ys = points.map((p) => p[1]);
    const x0 = Math.min(...xs);
    const x1 = Math.max(...xs);
    const y0 = Math.min(...ys);
    const y1 = Math.max(...ys);
    const box: Quad = [
      [x0, y0],
      [x1, y0],
      [x1, y1],
      [x0, y1],
    ];
    return { box, side: Math.min(x1 - x0, y1 - y0), area: (x1 - x0) * (y1 - y0), perim: 2 * (x1 - x0) + 2 * (y1 - y0) };
  }
  let best: { area: number; corners: Quad } | null = null;
  for (let i = 0; i < hull.length; i++) {
    const p = hull[i];
    const q = hull[(i + 1) % hull.length];
    const dx = q[0] - p[0];
    const dy = q[1] - p[1];
    const len = Math.hypot(dx, dy);
    if (len < 1e-6) continue;
    const ux = dx / len;
    const uy = dy / len;
    const nx = -uy;
    const ny = ux;
    let umin = Infinity;
    let umax = -Infinity;
    let vmin = Infinity;
    let vmax = -Infinity;
    for (const r of hull) {
      const u = (r[0] - p[0]) * ux + (r[1] - p[1]) * uy;
      const v = (r[0] - p[0]) * nx + (r[1] - p[1]) * ny;
      if (u < umin) umin = u;
      if (u > umax) umax = u;
      if (v < vmin) vmin = v;
      if (v > vmax) vmax = v;
    }
    const area = (umax - umin) * (vmax - vmin);
    if (!best || area < best.area - 1e-4) {
      const corner = (u: number, v: number): Pt => [p[0] + u * ux + v * nx, p[1] + u * uy + v * ny];
      best = { area, corners: [corner(umin, vmin), corner(umax, vmin), corner(umax, vmax), corner(umin, vmax)] };
    }
  }
  const rect = orderPointsClockwise((best as { corners: Quad }).corners);
  const w = (dist(rect[0], rect[1]) + dist(rect[2], rect[3])) / 2;
  const h = (dist(rect[1], rect[2]) + dist(rect[3], rect[0])) / 2;
  return { box: rect, side: Math.min(w, h), area: w * h, perim: 2 * w + 2 * h };
}

/** 按 imutils order_points 规则排成 tl,tr,br,bl（屏幕 y 向下坐标系顺时针）。 */
export function orderPointsClockwise(pts: Pt[]): Quad {
  const s = pts.slice().sort((a, b) => a[0] - b[0]);
  const lm = s.slice(0, 2).sort((a, b) => a[1] - b[1]);
  const rm = s.slice(2).sort((a, b) => a[1] - b[1]);
  return [lm[0], rm[0], rm[1], lm[1]] as Quad;
}

/** DB 多边形按距离 d = area * ratio / perimeter 沿外法线偏移四条边并求相邻交点。 */
export function unclipQuad(box: Quad, ratio: number): Pt[] {
  const area = Math.abs(box.reduce((sum, p, i) => sum + p[0] * box[(i + 1) % 4][1] - box[(i + 1) % 4][0] * p[1], 0) / 2);
  const perim = dist(box[0], box[1]) + dist(box[1], box[2]) + dist(box[2], box[3]) + dist(box[3], box[0]);
  if (perim < 1e-3) return box.map((p) => [...p] as Pt);
  const d = (area * ratio) / perim;
  const lines = box.map((p, i) => {
    const q = box[(i + 1) % 4];
    const dx = q[0] - p[0];
    const dy = q[1] - p[1];
    const len = Math.hypot(dx, dy);
    const nx = dy / len;
    const ny = -dx / len;
    return { nx, ny, c: nx * p[0] + ny * p[1] + d };
  });
  const out: Pt[] = [];
  for (let i = 0; i < 4; i++) {
    const l1 = lines[(i + 3) % 4];
    const l2 = lines[i];
    const det = l1.nx * l2.ny - l2.nx * l1.ny;
    if (Math.abs(det) < 1e-6) out.push([box[i][0], box[i][1]]);
    else out.push([(l1.c * l2.ny - l2.c * l1.ny) / det, (l1.nx * l2.c - l2.nx * l1.c) / det]);
  }
  return out;
}

/** 扫描线求多边形内部像素概率均值（等价 box_score_fast 的 cv2.mean 掩码均值）。 */
export function polygonMean(pred: Float32Array, width: number, height: number, box: Quad): number {
  const xmin = Math.max(0, Math.floor(Math.min(...box.map((p) => p[0]))));
  const xmax = Math.min(width - 1, Math.ceil(Math.max(...box.map((p) => p[0]))));
  const ymin = Math.max(0, Math.floor(Math.min(...box.map((p) => p[1]))));
  const ymax = Math.min(height - 1, Math.ceil(Math.max(...box.map((p) => p[1]))));
  let sum = 0;
  let count = 0;
  for (let y = ymin; y <= ymax; y++) {
    const nodes: number[] = [];
    for (let i = 0, j = 3; i < 4; j = i++) {
      const pi = box[i];
      const pj = box[j];
      if ((pi[1] < y && pj[1] >= y) || (pj[1] < y && pi[1] >= y)) nodes.push(pi[0] + ((y - pi[1]) / (pj[1] - pi[1])) * (pj[0] - pi[0]));
    }
    nodes.sort((a, b) => a - b);
    for (let k = 0; k + 1 < nodes.length; k += 2) {
      const x0 = Math.max(xmin, Math.ceil(nodes[k]));
      const x1 = Math.min(xmax, Math.floor(nodes[k + 1]));
      for (let x = x0; x <= x1; x++) {
        sum += pred[y * width + x];
        count++;
      }
    }
  }
  return count ? sum / count : 0;
}

/** 求解 dst -> src 的四点透视矩阵（返回 3x3 按行展开的 9 元素数组）。 */
export function homographyFromQuad(dst: Pt[], src: Pt[]): number[] {
  const a: number[][] = [];
  const b: number[] = [];
  for (let i = 0; i < 4; i++) {
    const [u, v] = dst[i];
    const [x, y] = src[i];
    a.push([u, v, 1, 0, 0, 0, -x * u, -x * v]);
    b.push(x);
    a.push([0, 0, 0, u, v, 1, -y * u, -y * v]);
    b.push(y);
  }
  const n = 8;
  const m = a.map((row, i) => [...row, b[i]]);
  for (let i = 0; i < n; i++) {
    let piv = i;
    for (let r = i + 1; r < n; r++) if (Math.abs(m[r][i]) > Math.abs(m[piv][i])) piv = r;
    [m[i], m[piv]] = [m[piv], m[i]];
    for (let r = 0; r < n; r++) {
      if (r === i) continue;
      const f = m[r][i] / m[i][i];
      for (let c = i; c <= n; c++) m[r][c] -= f * m[i][c];
    }
  }
  const h8 = m.map((row, i) => row[n] / m[i][i]);
  return [...h8, 1];
}
