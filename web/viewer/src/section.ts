import * as THREE from 'three';
import type { SectionState, Vec3 } from './format';
import type { ViewerCore } from './core';

export interface Cut {
  normal: THREE.Vector3;
  /** Distance of the plane from the origin along `normal`, metres. */
  offset: number;
  flip: boolean;
}

/**
 * Up to three cutting planes with filled caps in each part's colour. Caps are drawn per part with
 * the stencil buffer: a part's back faces count up, its front faces down, and where the count is
 * not zero the plane is inside that part.
 */
export class Section {
  static readonly MAX = 3;
  cuts: Cut[] = [];
  private three: THREE.Plane[] = [];
  private capGroup = new THREE.Group();
  private caps: { plane: number; mesh: THREE.Mesh; stencils: THREE.Mesh[]; part: string }[] = [];

  constructor(private core: ViewerCore) {
    core.scene.add(this.capGroup);
  }

  /** The clipping planes of the active cuts, shared by every part material. */
  planes(): THREE.Plane[] {
    return this.three;
  }

  add(axis: 'x' | 'y' | 'z' | THREE.Vector3, through?: THREE.Vector3): void {
    if (this.cuts.length >= Section.MAX) return;
    const normal = axis instanceof THREE.Vector3 ? axis.clone().normalize()
      : new THREE.Vector3(axis === 'x' ? 1 : 0, axis === 'y' ? 1 : 0, axis === 'z' ? 1 : 0);
    const c = through ?? this.core.box.getCenter(new THREE.Vector3());
    this.cuts.push({ normal, offset: normal.dot(c), flip: false });
    this.changed();
  }

  remove(i: number): void {
    this.cuts.splice(i, 1);
    this.changed();
  }

  clear(): void {
    if (!this.cuts.length) return;
    this.cuts = [];
    this.changed();
  }

  update(i: number, patch: Partial<Cut>): void {
    Object.assign(this.cuts[i], patch);
    this.changed();
  }

  /** The model's extent along cut `i`'s normal, for sliders. */
  range(i: number): [number, number] {
    const n = this.cuts[i].normal, b = this.core.box;
    let lo = Infinity, hi = -Infinity;
    for (const x of [b.min.x, b.max.x]) for (const y of [b.min.y, b.max.y]) for (const z of [b.min.z, b.max.z]) {
      const d = n.x * x + n.y * y + n.z * z;
      lo = Math.min(lo, d);
      hi = Math.max(hi, d);
    }
    const pad = (hi - lo) * 0.01 + 1e-4;
    return [lo - pad, hi + pad];
  }

  getState(): SectionState[] {
    return this.cuts.map((c) => ({ normal: c.normal.toArray() as Vec3, offset: c.offset, flip: c.flip || undefined }));
  }

  setState(s: SectionState[]): void {
    this.cuts = s.slice(0, Section.MAX).map((c) => ({ normal: new THREE.Vector3(...c.normal).normalize(), offset: c.offset, flip: !!c.flip }));
    this.changed();
  }

  private changed(): void {
    // Materials hold this array, so it is refilled rather than replaced.
    this.three.length = 0;
    for (const c of this.cuts) {
      const n = c.flip ? c.normal.clone() : c.normal.clone().negate();
      this.three.push(new THREE.Plane(n, c.flip ? -c.offset : c.offset));
    }
    this.core.applyLooks();
    this.rebuild();
    this.core.emit('section');
  }

  /** Remakes the caps for the shown parts; called when cuts, the model or visibility change. */
  rebuild(): void {
    for (const c of this.caps) {
      c.mesh.removeFromParent();
      c.mesh.geometry.dispose();
      (c.mesh.material as THREE.Material).dispose();
      for (const s of c.stencils) {
        s.removeFromParent();
        (s.material as THREE.Material).dispose();
      }
    }
    this.caps = [];
    if (!this.cuts.length) return this.core.invalidate();
    const size = this.core.box.getSize(new THREE.Vector3()).length() * 2 + 0.01;
    let order = 1;
    for (const part of this.core.parts.values()) {
      if (!this.core.isVisible(part.id) || this.core.isGhost(part.id)) continue;
      this.three.forEach((plane, pi) => {
        const others = this.three.filter((_, k) => k !== pi);
        const stencils: THREE.Mesh[] = [];
        for (const mesh of part.meshes) {
          for (const [side, op] of [[THREE.BackSide, THREE.IncrementWrapStencilOp], [THREE.FrontSide, THREE.DecrementWrapStencilOp]] as const) {
            const m = new THREE.MeshBasicMaterial({
              side, colorWrite: false, depthWrite: false, depthTest: false, clippingPlanes: this.three,
              stencilWrite: true, stencilFunc: THREE.AlwaysStencilFunc, stencilFail: op, stencilZFail: op, stencilZPass: op,
            });
            const s = new THREE.Mesh(mesh.geometry, m);
            s.renderOrder = order;
            s.raycast = () => {};
            mesh.add(s);
            stencils.push(s);
          }
        }
        const look = part.looks[0];
        const capMat = new THREE.MeshStandardMaterial({
          color: look.color.clone().multiplyScalar(0.85), roughness: 0.8, metalness: 0,
          clippingPlanes: others, side: THREE.DoubleSide,
          stencilWrite: true, stencilRef: 0, stencilFunc: THREE.NotEqualStencilFunc,
          stencilFail: THREE.ReplaceStencilOp, stencilZFail: THREE.ReplaceStencilOp, stencilZPass: THREE.ReplaceStencilOp,
        });
        const cap = new THREE.Mesh(new THREE.PlaneGeometry(size, size), capMat);
        cap.renderOrder = order + 0.5;
        cap.raycast = () => {};
        // A cap clipped by another plane leaves counts behind; the next part must start at zero.
        cap.onAfterRender = (r) => r.clearStencil();
        this.capGroup.add(cap);
        this.caps.push({ plane: pi, mesh: cap, stencils, part: part.id });
        order++;
      });
    }
    this.beforeRender();
    this.core.invalidate();
  }

  /** Puts each cap on its plane, centred on the model. */
  beforeRender(): void {
    if (!this.caps.length) return;
    const c = this.core.box.getCenter(new THREE.Vector3());
    for (const cap of this.caps) {
      const plane = this.three[cap.plane];
      plane.coplanarPoint(cap.mesh.position);
      cap.mesh.position.add(c.clone().sub(cap.mesh.position).projectOnPlane(plane.normal));
      cap.mesh.lookAt(cap.mesh.position.clone().sub(plane.normal));
    }
  }
}
