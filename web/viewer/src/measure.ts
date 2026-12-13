import * as THREE from 'three';
import type { HitPointInfo, MeshBVH } from 'three-mesh-bvh';
import type { Hit, Part, Tool, ViewerCore } from './core';
import type { PartInfo } from './format';
import { angleAt, edgeChain, fitCircle, type Circle } from './geometry';

export type MeasureMode = 'distance' | 'edge' | 'angle' | 'parts';

interface Result {
  objects: THREE.Object3D[];
  label: HTMLElement;
  anchor: THREE.Vector3;
  text: string;
}

const SNAP_PX = 10;
const EDGE_PX = 7;
const LINE = new THREE.LineBasicMaterial({ color: 0xd9480f, depthTest: false, transparent: true });
const MARK = new THREE.PointsMaterial({ color: 0xd9480f, size: 9, sizeAttenuation: false, depthTest: false, transparent: true });
const SNAPMARK = new THREE.PointsMaterial({ color: 0x1f6feb, size: 11, sizeAttenuation: false, depthTest: false, transparent: true });

/**
 * Point to point, edge length, radius and diameter, angle, and minimum distance between parts.
 * Points snap to triangle corners, feature edges and circle hints, so on CAD edges and hinted
 * holes the result is exact to the export; elsewhere on curved faces it is within the export's
 * chord tolerance.
 */
export class Measure implements Tool {
  mode: MeasureMode = 'distance';
  results: Result[] = [];
  /** Circle hints from the file, by part id. */
  hints: Record<string, PartInfo> = {};
  private picks: THREE.Vector3[] = [];
  private pickedParts: Part[] = [];
  private pending: THREE.Object3D[] = [];
  private snapMark: THREE.Points;
  private status: HTMLElement;
  private labels: HTMLElement;

  constructor(private core: ViewerCore, private onChange: () => void = () => {}) {
    this.labels = document.createElement('div');
    this.labels.className = 'cv-labels';
    core.host.appendChild(this.labels);
    this.status = document.createElement('div');
    this.status.className = 'cv-measure-status';
    this.status.hidden = true;
    core.host.appendChild(this.status);
    this.snapMark = new THREE.Points(new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0], 3)), SNAPMARK);
    this.snapMark.visible = false;
    this.snapMark.renderOrder = 10_001;
    core.overlay.add(this.snapMark);
    core.on('render', () => this.placeLabels());
    core.on('model', () => this.clear());
    core.on('explode', () => this.clear());
  }

  start(mode: MeasureMode): void {
    this.reset();
    this.mode = mode;
    this.core.setTool(this);
    this.prompt();
  }

  stop(): void {
    if (this.core.tool === this) this.core.setTool(null);
    else this.cancel();
  }

  get active(): boolean {
    return this.core.tool === this;
  }

  cancel(): void {
    this.reset();
    this.status.hidden = true;
    this.snapMark.visible = false;
    this.core.invalidate();
    this.onChange();
  }

  clear(): void {
    for (const r of this.results) {
      for (const o of r.objects) o.removeFromParent();
      r.label.remove();
    }
    this.results = [];
    this.reset();
    if (this.active) this.prompt();
    this.core.invalidate();
    this.onChange();
  }

  private reset(): void {
    this.picks = [];
    this.pickedParts = [];
    for (const o of this.pending) o.removeFromParent();
    this.pending = [];
  }

  private prompt(): void {
    const need: Record<MeasureMode, string[]> = {
      distance: ['Click the first point', 'Click the second point'],
      edge: ['Click an edge: a straight edge gives its length, an arc or hole its radius and diameter'],
      angle: ['Click a point on the first arm', 'Click the corner', 'Click a point on the second arm'],
      parts: ['Click the first part', 'Click the second part'],
    };
    const steps = need[this.mode];
    this.status.textContent = steps[Math.min(this.mode === 'parts' ? this.pickedParts.length : this.picks.length, steps.length - 1)] + ' · Esc to stop';
    this.status.hidden = false;
  }

  move(hit: Hit | null, ev: PointerEvent): void {
    let p: THREE.Vector3 | null = null;
    if (this.mode === 'edge') {
      const e = this.nearestEdge(ev);
      p = e?.point ?? null;
    } else if (this.mode !== 'parts' && hit) {
      p = this.snap(hit, ev).point;
    }
    this.snapMark.visible = !!p;
    if (p) (this.snapMark.geometry.getAttribute('position') as THREE.BufferAttribute).setXYZ(0, p.x, p.y, p.z).needsUpdate = true;
    this.core.invalidate();
  }

  click(hit: Hit | null, ev: PointerEvent): void {
    if (this.mode === 'edge') return this.measureEdge(ev);
    if (!hit) return;
    if (this.mode === 'parts') {
      if (this.pickedParts.includes(hit.part)) return;
      this.pickedParts.push(hit.part);
      this.core.select(this.pickedParts.map((p) => p.id));
      if (this.pickedParts.length === 2) this.measureParts();
      else this.prompt();
      return;
    }
    const p = this.snap(hit, ev).point;
    this.picks.push(p);
    this.pending.push(this.addPoints([p]));
    const need = this.mode === 'angle' ? 3 : 2;
    if (this.picks.length < need) return this.prompt();
    const [a, b, c] = this.picks;
    this.reset();
    if (this.mode === 'distance') {
      const d = b.clone().sub(a);
      const u = this.core.units;
      this.addResult([a, b], [[a, b]], a.clone().lerp(b, 0.5),
        `${this.len(d.length())}`, `Δx ${fmt(Math.abs(d.x) * u.scale)}  Δy ${fmt(Math.abs(d.y) * u.scale)}  Δz ${fmt(Math.abs(d.z) * u.scale)}`);
    } else {
      this.addResult([a, b, c], [[a, b], [b, c]], b, `${fmt(angleAt(a, b, c))}°`);
    }
    this.prompt();
  }

  /** The point to use for a hit: a corner, circle centre or edge point near the cursor, else the surface point. */
  snap(hit: Hit, ev: { clientX: number; clientY: number }): { point: THREE.Vector3; kind: 'vertex' | 'center' | 'edge' | 'face' } {
    const px = this.core.pixelSize(hit.point);
    const pos = hit.mesh.geometry.getAttribute('position');
    const index = hit.mesh.geometry.index;
    let best: THREE.Vector3 | null = null, bestD = SNAP_PX * px;
    for (let k = 0; k < 3; k++) {
      const i = index ? index.getX(hit.faceIndex * 3 + k) : hit.faceIndex * 3 + k;
      const v = new THREE.Vector3().fromBufferAttribute(pos, i).applyMatrix4(hit.mesh.matrixWorld);
      const d = v.distanceTo(hit.point);
      if (d < bestD) [best, bestD] = [v, d];
    }
    if (best) return { point: best, kind: 'vertex' };
    for (const c of this.circles(hit.part)) {
      if (c.center.distanceTo(hit.point) < Math.max(SNAP_PX * px, c.radius * 0.25)) return { point: c.center, kind: 'center' };
    }
    const e = this.nearestEdge(ev, hit.part);
    if (e) return { point: e.point, kind: 'edge' };
    return { point: hit.point, kind: 'face' };
  }

  /** The part's circle hints in world coordinates, following explode. */
  private circles(part: Part): Circle[] {
    const info = this.hints[part.id];
    if (!info?.circles?.length) return [];
    const offset = part.object.getWorldPosition(new THREE.Vector3()).sub(worldBase(part));
    return info.circles.map((c) => ({
      center: new THREE.Vector3(...c.center).add(offset), normal: new THREE.Vector3(...c.normal).normalize(), radius: c.radius,
    }));
  }

  /** The feature edge segment nearest the cursor on screen, within a few pixels. */
  private nearestEdge(ev: { clientX: number; clientY: number }, only?: Part): { part: Part; positions: Float32Array; seg: number; point: THREE.Vector3 } | null {
    const r = this.core.renderer.domElement.getBoundingClientRect();
    const mx = ev.clientX - r.left, my = ev.clientY - r.top;
    const planes = this.core.section.planes();
    let best: ReturnType<Measure['nearestEdge']> = null, bestD = EDGE_PX;
    const parts = only ? [only] : [...this.core.parts.values()].filter((p) => this.core.isVisible(p.id) && !this.core.isGhost(p.id));
    const a = new THREE.Vector3(), b = new THREE.Vector3();
    for (const part of parts) {
      for (const e of part.edges) {
        const attr = e.geometry.getAttribute('position');
        const positions = new Float32Array(attr.count * 3);
        for (let i = 0; i < attr.count; i++) {
          a.fromBufferAttribute(attr, i).applyMatrix4(e.matrixWorld);
          positions.set([a.x, a.y, a.z], i * 3);
        }
        for (let s = 0; s < attr.count / 2; s++) {
          a.fromArray(positions, s * 6);
          b.fromArray(positions, s * 6 + 3);
          if (planes.some((pl) => pl.distanceToPoint(a) < 0 && pl.distanceToPoint(b) < 0)) continue;
          const sa = this.core.toScreen(a), sb = this.core.toScreen(b);
          if (!sa || !sb) continue;
          const dx = sb.x - sa.x, dy = sb.y - sa.y;
          const t = Math.min(Math.max(((mx - sa.x) * dx + (my - sa.y) * dy) / (dx * dx + dy * dy || 1), 0), 1);
          const d = Math.hypot(sa.x + dx * t - mx, sa.y + dy * t - my);
          if (d < bestD) {
            bestD = d;
            best = { part, positions, seg: s, point: a.clone().lerp(b, t) };
          }
        }
      }
    }
    return best;
  }

  private measureEdge(ev: PointerEvent): void {
    const e = this.nearestEdge(ev);
    if (!e) return;
    const chain = edgeChain(e.positions, e.seg);
    const pts = chain.closed ? [...chain.points, chain.points[0]] : chain.points;
    const segs: [THREE.Vector3, THREE.Vector3][] = [];
    for (let i = 1; i < pts.length; i++) segs.push([pts[i - 1], pts[i]]);
    let circle = chain.points.length >= 4 ? fitCircle(chain.points) : null;
    if (circle) {
      const hint = this.circles(e.part).find((h) => h.center.distanceTo(circle!.center) < circle!.radius * 0.05 && Math.abs(h.radius - circle!.radius) < circle!.radius * 0.05);
      if (hint) circle = hint;
      const r = circle.radius;
      const text = chain.closed ? `Ø ${this.len(2 * r)}` : `R ${this.len(r)}`;
      const sub = chain.closed ? `R ${this.len(r)}${hint ? ' · exact' : ''}` : `Ø ${this.len(2 * r)} · arc ${this.len(chain.length)}${hint ? ' · exact' : ''}`;
      const rim = pts[Math.floor(pts.length / 2)];
      segs.push([circle.center, rim]);
      this.addResult([circle.center], segs, circle.center.clone().lerp(rim, 0.5), text, sub);
    } else {
      const straight = chain.points.length === 2;
      this.addResult([pts[0], pts[pts.length - 1]], segs, pts[Math.floor(pts.length / 2)].clone().lerp(pts[Math.ceil((pts.length - 1) / 2)], 0.5),
        this.len(chain.length), straight ? 'edge length' : 'curve length');
    }
  }

  private measureParts(): void {
    const [pa, pb] = this.pickedParts;
    this.pickedParts = [];
    let best: { d: number; a: THREE.Vector3; b: THREE.Vector3 } | null = null;
    const t1 = {} as HitPointInfo, t2 = {} as HitPointInfo;
    const m = new THREE.Matrix4();
    for (const ma of pa.meshes) {
      const bvh = ma.geometry.boundsTree as MeshBVH | undefined;
      if (!bvh) continue;
      for (const mb of pb.meshes) {
        m.copy(ma.matrixWorld).invert().multiply(mb.matrixWorld);
        const r = bvh.closestPointToGeometry(mb.geometry, m, t1, t2);
        if (!r) continue;
        const a = t1.point.clone().applyMatrix4(ma.matrixWorld), b = t2.point.clone().applyMatrix4(ma.matrixWorld);
        const d = a.distanceTo(b);
        if (!best || d < best.d) best = { d, a, b };
      }
    }
    if (!best) return this.prompt();
    this.addResult([best.a, best.b], [[best.a, best.b]], best.a.clone().lerp(best.b, 0.5),
      best.d < 1e-7 ? 'touching' : this.len(best.d), `min distance ${pa.name} – ${pb.name}`);
    this.prompt();
  }

  private len(m: number): string {
    return `${fmt(m * this.core.units.scale)} ${this.core.units.name}`;
  }

  private addPoints(points: THREE.Vector3[]): THREE.Points {
    const g = new THREE.BufferGeometry().setFromPoints(points);
    const o = new THREE.Points(g, MARK);
    o.renderOrder = 10_000;
    this.core.overlay.add(o);
    return o;
  }

  private addResult(points: THREE.Vector3[], segs: [THREE.Vector3, THREE.Vector3][], anchor: THREE.Vector3, text: string, sub?: string): void {
    const objects: THREE.Object3D[] = [this.addPoints(points)];
    if (segs.length) {
      const lines = new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints(segs.flat()), LINE);
      lines.renderOrder = 10_000;
      this.core.overlay.add(lines);
      objects.push(lines);
    }
    const label = document.createElement('div');
    label.className = 'cv-label';
    label.append(text);
    if (sub) {
      const s = document.createElement('small');
      s.textContent = sub;
      label.append(s);
    }
    this.labels.append(label);
    this.results.push({ objects, label, anchor, text: sub ? `${text} (${sub})` : text });
    this.core.invalidate();
    this.onChange();
  }

  private placeLabels(): void {
    for (const r of this.results) {
      const s = this.core.toScreen(r.anchor);
      r.label.hidden = !s;
      if (s) r.label.style.transform = `translate(${s.x}px, ${s.y}px) translate(-50%, -130%)`;
    }
  }
}

function fmt(v: number): string {
  return v.toFixed(2);
}

/** Where the part sits when assembled, so hints follow it when exploded. */
function worldBase(part: Part): THREE.Vector3 {
  const parent = part.object.parent;
  return part.basePosition.clone().applyMatrix4(parent ? parent.matrixWorld : new THREE.Matrix4());
}
