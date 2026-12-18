/** The room as data, and the footprint test; no three.js, so node tests run it (docs/room.md). */

export type Point = [number, number];
export interface Wall { from: number; to: number; height: number }
export interface RectangleShape { kind: 'rectangle'; width: number; length: number }
export type Shape = RectangleShape;
export interface Room { shape: Shape; outline: Point[]; walls: Wall[]; floorColor: string; wallColor: string }
export interface Item {
  id: string; product: string; version: string;
  values: Record<string, number | string | boolean>; quantity: number; extras: string[];
  x: number; z: number; rotation: number;
}
export interface Layout { format: 'cpq-room'; version: 1; room: Room; items: Item[] }

export const RECTANGLE_LIMITS = { width: [3, 10], length: [5, 20] } as const;
export const WALL_HEIGHT = 3;

/** A rectangle with walls on its back (z = 0) and left (x = 0) edges, measures clamped to whole metres in RECTANGLE_LIMITS. */
export function rectangleRoom(width: number, length: number, floorColor: string, wallColor: string): Room {
  const w = clampStep(width, ...RECTANGLE_LIMITS.width), l = clampStep(length, ...RECTANGLE_LIMITS.length);
  return {
    shape: { kind: 'rectangle', width: w, length: l },
    outline: [[0, 0], [w, 0], [w, l], [0, l]],
    walls: [{ from: 3, to: 0, height: WALL_HEIGHT }, { from: 0, to: 1, height: WALL_HEIGHT }],
    floorColor, wallColor,
  };
}

const clampStep = (v: number, min: number, max: number) => Math.min(max, Math.max(min, Math.round(v)));

/** Half sizes of a footprint box along the product's own x and z. */
export interface Footprint { halfX: number; halfZ: number }

/** The footprint's corners on the floor for an item at (x, z) turned `rotation` degrees counter-clockwise seen from above. */
export function corners(f: Footprint, x: number, z: number, rotation: number): Point[] {
  const a = (rotation * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a);
  // Counter-clockwise from above (+y) maps the product's +x towards -z.
  return ([[-1, -1], [1, -1], [1, 1], [-1, 1]] as const).map(([i, j]) => {
    const px = i * f.halfX, pz = j * f.halfZ;
    return [x + px * c + pz * s, z - px * s + pz * c] as Point;
  });
}

/** Whether a point lies inside a simple polygon (even-odd rule); points on an edge count as inside. */
export function inside(p: Point, poly: Point[], eps = 1e-9): boolean {
  let odd = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [ax, az] = poly[i], [bx, bz] = poly[j];
    if (onSegment(p, poly[i], poly[j], eps)) return true;
    if ((az > p[1]) !== (bz > p[1]) && p[0] < ((bx - ax) * (p[1] - az)) / (bz - az) + ax) odd = !odd;
  }
  return odd;
}

function onSegment(p: Point, a: Point, b: Point, eps: number): boolean {
  const cross = (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]);
  if (Math.abs(cross) > eps * Math.max(1, Math.hypot(b[0] - a[0], b[1] - a[1]))) return false;
  return p[0] >= Math.min(a[0], b[0]) - eps && p[0] <= Math.max(a[0], b[0]) + eps
    && p[1] >= Math.min(a[1], b[1]) - eps && p[1] <= Math.max(a[1], b[1]) + eps;
}

/** Whether segments ab and cd cross at a point inside both (touching ends do not count). */
function crosses(a: Point, b: Point, c: Point, d: Point): boolean {
  const o = (p: Point, q: Point, r: Point) => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
  const d1 = o(c, d, a), d2 = o(c, d, b), d3 = o(a, b, c), d4 = o(a, b, d);
  const eps = 1e-9;
  return ((d1 > eps && d2 < -eps) || (d1 < -eps && d2 > eps)) && ((d3 > eps && d4 < -eps) || (d3 < -eps && d4 > eps));
}

/**
 * Whether the polygon `box` lies within the floor outline: every corner inside and no outline edge
 * crossing it, which also catches an inside corner of an L poking into the box.
 */
export function fits(box: Point[], outline: Point[]): boolean {
  if (!box.every((p) => inside(p, outline))) return false;
  for (let i = 0; i < outline.length; i++) {
    const a = outline[i], b = outline[(i + 1) % outline.length];
    for (let j = 0; j < box.length; j++) if (crosses(a, b, box[j], box[(j + 1) % box.length])) return false;
    // An outline corner strictly inside the box means the floor bends away inside it.
    if (strictlyInsideConvex(a, box)) return false;
  }
  return true;
}

function strictlyInsideConvex(p: Point, box: Point[]): boolean {
  let sign = 0;
  for (let i = 0; i < box.length; i++) {
    const a = box[i], b = box[(i + 1) % box.length];
    const o = (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]);
    if (Math.abs(o) < 1e-9) return false;
    const s = Math.sign(o);
    if (sign && s !== sign) return false;
    sign = s;
  }
  return true;
}

/** Whether two convex polygons overlap with some area; touching edges do not count (separating axes). */
export function overlaps(a: Point[], b: Point[], eps = 1e-6): boolean {
  for (const poly of [a, b]) {
    for (let i = 0; i < poly.length; i++) {
      const p = poly[i], q = poly[(i + 1) % poly.length];
      const nx = q[1] - p[1], nz = p[0] - q[0];
      const len = Math.hypot(nx, nz) || 1;
      const project = (ps: Point[]) => ps.map(([x, z]) => (x * nx + z * nz) / len);
      const pa = project(a), pb = project(b);
      if (Math.max(...pa) <= Math.min(...pb) + eps || Math.max(...pb) <= Math.min(...pa) + eps) return false;
    }
  }
  return true;
}

/** Whether a footprint box lies on the floor and clear of every obstacle box. */
export function free(box: Point[], outline: Point[], obstacles: Point[][] = []): boolean {
  return fits(box, outline) && !obstacles.some((o) => overlaps(box, o));
}

/** The outline's bounding box: [minX, minZ, maxX, maxZ]. */
export function bounds(outline: Point[]): [number, number, number, number] {
  const xs = outline.map((p) => p[0]), zs = outline.map((p) => p[1]);
  return [Math.min(...xs), Math.min(...zs), Math.max(...xs), Math.max(...zs)];
}

/**
 * A place for a footprint near (x, z) on the floor and clear of `obstacles`: the point itself, else the first fit on
 * rings around it (5 cm apart up to 1 m, then 20 cm), else null when the footprint fits nowhere.
 */
export function nearestFit(f: Footprint, x: number, z: number, rotation: number, outline: Point[], obstacles: Point[][] = []): Point | null {
  const ok = (px: number, pz: number) => free(corners(f, px, pz, rotation), outline, obstacles);
  if (ok(x, z)) return [x, z];
  const [x0, z0, x1, z1] = bounds(outline);
  const reach = Math.hypot(x1 - x0, z1 - z0) + Math.hypot(x - (x0 + x1) / 2, z - (z0 + z1) / 2);
  for (let r = 0.05; r <= reach; r += r < 1 ? 0.05 : 0.2) {
    const n = Math.min(256, Math.max(16, Math.ceil((2 * Math.PI * r) / 0.05)));
    let best: Point | null = null;
    for (let k = 0; k < n; k++) {
      const a = (2 * Math.PI * k) / n, px = x + r * Math.cos(a), pz = z + r * Math.sin(a);
      if (ok(px, pz)) { best = [px, pz]; break; }
    }
    if (best) return best;
  }
  return null;
}
