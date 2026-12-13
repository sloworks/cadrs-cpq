import { Vector3 } from 'three';
import type { ExplodeStep } from './format';

/**
 * Each part's offset from its assembled place at explode position `t` (0..1), in model
 * coordinates. With no steps, parts move away from the assembly's centre by `AUTO` times their distance from it.
 */
export const AUTO = 0.6;

export function explodeOffsets(
  parts: { id: string; center: Vector3 }[], assemblyCenter: Vector3, steps: ExplodeStep[], t: number,
): Map<string, Vector3> {
  const out = new Map<string, Vector3>();
  for (const p of parts) out.set(p.id, new Vector3());
  if (t <= 0) return out;
  if (!steps.length) {
    for (const p of parts) out.get(p.id)!.copy(p.center).sub(assemblyCenter).multiplyScalar(t * AUTO);
    return out;
  }
  const orders = [...new Set(steps.map((s, i) => s.order ?? i))].sort((a, b) => a - b);
  const s = t * orders.length;
  steps.forEach((step, i) => {
    const g = orders.indexOf(step.order ?? i);
    const progress = Math.min(Math.max(s - g, 0), 1);
    if (!progress) return;
    const d = new Vector3(...step.direction).normalize().multiplyScalar(step.distance * progress);
    for (const id of step.parts) out.get(id)?.add(d);
  });
  return out;
}

export interface Chain {
  points: Vector3[];
  closed: boolean;
  length: number;
}

/**
 * The run of edge segments through segment `seg` of `pos` (pairs of xyz points), followed while
 * each joint has exactly two segments and turns less than `maxTurnDeg`: a straight edge or a
 * tessellated arc comes back whole.
 */
export function edgeChain(pos: ArrayLike<number>, seg: number, maxTurnDeg = 35): Chain {
  const n = pos.length / 6;
  const pt = (i: number) => new Vector3(pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2]);
  const key = (v: Vector3) => `${Math.round(v.x * 1e6)},${Math.round(v.y * 1e6)},${Math.round(v.z * 1e6)}`;
  const at = new Map<string, number[]>();
  for (let s = 0; s < n; s++) {
    for (const end of [0, 1]) {
      const k = key(pt(s * 2 + end));
      let list = at.get(k);
      if (!list) at.set(k, (list = []));
      list.push(s);
    }
  }
  const cosMax = Math.cos((maxTurnDeg * Math.PI) / 180);
  const used = new Set([seg]);
  const walk = (from: Vector3, to: Vector3): Vector3[] => {
    const out: Vector3[] = [];
    let prev = from, cur = to;
    for (let guard = 0; guard < n; guard++) {
      const here = at.get(key(cur)) ?? [];
      if (here.length !== 2) break;
      const next = here.find((s) => !used.has(s));
      if (next === undefined) break;
      const a = pt(next * 2), b = pt(next * 2 + 1);
      const far = key(a) === key(cur) ? b : a;
      const d0 = cur.clone().sub(prev).normalize(), d1 = far.clone().sub(cur).normalize();
      if (d0.dot(d1) < cosMax) break;
      used.add(next);
      out.push(far);
      prev = cur;
      cur = far;
    }
    return out;
  };
  const a = pt(seg * 2), b = pt(seg * 2 + 1);
  const forward = walk(a, b);
  const backward = walk(b, a);
  let points = [...backward.reverse(), a, b, ...forward];
  let closed = false;
  if (points.length > 3 && key(points[0]) === key(points[points.length - 1])) {
    closed = true;
    points = points.slice(0, -1);
  }
  let length = 0;
  for (let i = 1; i < points.length; i++) length += points[i].distanceTo(points[i - 1]);
  if (closed) length += points[points.length - 1].distanceTo(points[0]);
  return { points, closed, length };
}

export interface Circle {
  center: Vector3;
  normal: Vector3;
  radius: number;
}

/** The circle through three points, or null when they are in line. */
export function circleThrough(p0: Vector3, p1: Vector3, p2: Vector3): Circle | null {
  const a = p1.clone().sub(p0), b = p2.clone().sub(p0);
  const axb = a.clone().cross(b);
  const d = 2 * axb.lengthSq();
  if (d < 1e-24) return null;
  const t1 = b.clone().cross(axb).multiplyScalar(a.lengthSq());
  const t2 = axb.clone().cross(a).multiplyScalar(b.lengthSq());
  const center = p0.clone().add(t1.add(t2).divideScalar(d));
  return { center, normal: axb.normalize(), radius: center.distanceTo(p0) };
}

/** The circle an arc's points lie on, when every point is within `tol` (relative) of it. */
export function fitCircle(points: Vector3[], tol = 0.02): Circle | null {
  if (points.length < 3) return null;
  const n = points.length;
  const c = circleThrough(points[0], points[Math.floor(n / 3)], points[Math.floor((2 * n) / 3)] ?? points[n - 1])
    ?? circleThrough(points[0], points[Math.floor(n / 2)], points[n - 1]);
  if (!c) return null;
  for (const p of points) {
    if (Math.abs(p.distanceTo(c.center) - c.radius) > tol * c.radius) return null;
    if (Math.abs(p.clone().sub(c.center).dot(c.normal)) > tol * c.radius) return null;
  }
  return c;
}

/** Angle at `b` between `a` and `c`, degrees. */
export function angleAt(a: Vector3, b: Vector3, c: Vector3): number {
  return (a.clone().sub(b).angleTo(c.clone().sub(b)) * 180) / Math.PI;
}
