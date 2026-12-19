import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { CadControls } from '../viewer/src/controls';
import { edgeMaterial, featureEdges } from '../viewer/src/core';
import type { Floor } from './api';
import { fetchModel, type Progress } from './loading';
import { bounds, corners, free, nearestFit, type Footprint, type Point, type Room } from './room-layout';

const WALL_THICKNESS = 0.1;

/** One product standing in the room. */
interface Placed {
  id: string;
  /** Turns and moves on the floor; `x`, `z` and `rotation` (degrees) are its place. */
  group: THREE.Group;
  footprint: Footprint;
  x: number; z: number; rotation: number;
  url: string;
}

/**
 * The room on the product page (docs/room.md): floor outline, walls, and the products in it, which
 * the customer drags on the floor and turns. Navigation is the viewer's.
 * Products keep clear of the walls and of each other by their footprint boxes.
 * Events: `change` (a product moved, turned or no longer fits), `select`, `delete` (the Delete key on a selected product).
 */
export class RoomView extends EventTarget {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  readonly camera = new THREE.PerspectiveCamera(40, 1, 0.05, 200);
  readonly controls: CadControls;
  room: Room;
  readonly items = new Map<string, Placed>();
  selected: string | null = null;
  /** Ids of products that fit nowhere in the current room. */
  readonly misfits = new Set<string>();

  private roomGroup = new THREE.Group();
  private floorMat = new THREE.MeshStandardMaterial({ roughness: 0.95 });
  private wallMat = new THREE.MeshStandardMaterial({ roughness: 1 });
  private walls: { mesh: THREE.Mesh; outward: THREE.Vector3; centre: THREE.Vector3 }[] = [];
  private floorMesh: THREE.Mesh | null = null;
  private outlineSel = new THREE.LineLoop(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ color: 0x1d6fd8, depthTest: false }));
  private loader = new GLTFLoader();
  private cache = new Map<string, Promise<ArrayBuffer>>();
  /** Computed edge lines per model, in mesh order, so a second copy of a product skips the work. */
  private edgeCache = new Map<string, THREE.BufferGeometry[]>();
  private edgeMat = edgeMaterial();
  private raycaster = new THREE.Raycaster();
  private drag: { id: string; dx: number; dz: number; pointer: number } | null = null;
  private down: { x: number; y: number } | null = null;
  /** The model each product should show, so a slower, older load is dropped. */
  private latest = new Map<string, string>();
  private dirty = true;

  constructor(readonly host: HTMLElement, room: Room) {
    super();
    this.room = room;
    this.renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    // The product view's light (Viewer: RoomEnvironment, exposure 0.62); a sun on top made the room too light.
    this.renderer.toneMappingExposure = 0.62;
    host.appendChild(this.renderer.domElement);

    const pmrem = new THREE.PMREMGenerator(this.renderer);
    this.scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    this.scene.background = new THREE.Color(0xf4f4f2);
    this.scene.add(this.roomGroup);
    this.outlineSel.renderOrder = 1000;
    this.outlineSel.visible = false;
    this.scene.add(this.outlineSel);

    // Registered before the controls' own listener, so a press on a product can switch them off first.
    const el = this.renderer.domElement;
    el.addEventListener('pointerdown', (e) => this.onDown(e));
    el.addEventListener('pointermove', (e) => this.onMove(e));
    el.addEventListener('pointerup', (e) => this.onUp(e));
    el.addEventListener('pointercancel', (e) => this.onUp(e));
    el.tabIndex = 0;
    el.addEventListener('keydown', (e) => {
      if ((e.key === 'Delete' || e.key === 'Backspace') && this.selected) {
        this.dispatchEvent(new Event('delete'));
        e.preventDefault();
        return;
      }
      if (e.key !== 'q' && e.key !== 'Q' && e.key !== 'e' && e.key !== 'E') return;
      this.turn((e.key.toLowerCase() === 'q' ? 1 : -1) * (e.shiftKey ? 90 : 15));
      e.preventDefault();
    });

    this.controls = new CadControls(this.camera, el, {
      keepUp: true,
      pickPoint: (x, y) => this.hit({ clientX: x, clientY: y }, true)?.point ?? null,
    });
    this.controls.addEventListener('change', () => this.invalidate());

    new ResizeObserver(() => this.resize()).observe(host);
    this.setRoom(room);
    this.frameRoom();
    this.resize();
    this.renderer.setAnimationLoop(() => this.frame());
  }

  invalidate(): void {
    this.dirty = true;
  }

  /** Rebuilds floor and walls; products that no longer fit slide back inside, or are marked misfits. */
  setRoom(room: Room): void {
    this.room = room;
    for (const c of [...this.roomGroup.children]) {
      this.roomGroup.remove(c);
      (c as THREE.Mesh).geometry?.dispose();
    }
    this.walls = [];
    this.floorMat.color.set(room.floorColor);
    this.wallMat.color.set(room.wallColor);

    // Shape's y is the floor's -z once laid flat.
    const shape = new THREE.Shape(room.outline.map(([x, z]) => new THREE.Vector2(x, -z)));
    this.floorMesh = new THREE.Mesh(new THREE.ShapeGeometry(shape), this.floorMat);
    this.floorMesh.rotation.x = -Math.PI / 2;
    this.roomGroup.add(this.floorMesh);

    const ccw = signedArea(room.outline) > 0;
    for (const w of room.walls) {
      const a = room.outline[w.from], b = room.outline[w.to];
      const dx = b[0] - a[0], dz = b[1] - a[1], len = Math.hypot(dx, dz);
      if (len < 1e-6) continue;
      const outward = new THREE.Vector3(ccw ? dz : -dz, 0, ccw ? -dx : dx).normalize();
      // Corners overlap by a thickness at each end, so two walls meet without a gap.
      const mesh = new THREE.Mesh(new THREE.BoxGeometry(len + 2 * WALL_THICKNESS, w.height, WALL_THICKNESS), this.wallMat);
      const centre = new THREE.Vector3((a[0] + b[0]) / 2, w.height / 2, (a[1] + b[1]) / 2).addScaledVector(outward, WALL_THICKNESS / 2);
      mesh.position.copy(centre);
      mesh.rotation.y = -Math.atan2(dz, dx);
      this.roomGroup.add(mesh);
      this.walls.push({ mesh, outward, centre });
    }

    for (const p of this.items.values()) this.settle(p);
    this.updateSelection();
    this.invalidate();
  }

  /** Looks at the whole floor from the open corner, above head height. */
  frameRoom(): void {
    const [x0, z0, x1, z1] = bounds(this.room.outline);
    const h = Math.max(0, ...this.room.walls.map((w) => w.height));
    const centre = new THREE.Vector3((x0 + x1) / 2, h / 3, (z0 + z1) / 2);
    const r = Math.hypot(x1 - x0, z1 - z0, h) / 2;
    const fov = THREE.MathUtils.degToRad(this.camera.fov);
    const dist = r / Math.sin(Math.min(fov, 2 * Math.atan(Math.tan(fov / 2) * this.camera.aspect)) / 2) * 0.85;
    const dir = new THREE.Vector3(0.75, 0.75, 1).normalize();
    this.camera.up.set(0, 1, 0);
    this.camera.position.copy(centre).addScaledVector(dir, dist);
    this.controls.target.copy(centre);
    this.camera.lookAt(centre);
    this.controls.update();
    this.invalidate();
  }

  /**
   * Shows `url` as product `id`: a new product goes to the free place nearest `near` (default the
   * middle of the floor) and is selected; an existing one keeps its place and turn and moves to the
   * nearest free place if its new footprint does not fit there. False when a new product fits nowhere,
   * and it is not added.
   */
  async setModel(id: string, url: string, floor: Floor | null, near?: { x: number; z: number; rotation: number }, progress: Progress = () => {}, preparing: () => void = () => {}): Promise<boolean> {
    let p = this.cache.get(url);
    if (!p) {
      p = fetchModel(url, progress);
      this.cache.set(url, p);
      p.catch(() => this.cache.delete(url));
    }
    this.latest.set(id, url);
    const glb = await p;
    preparing();
    const gltf = await this.loader.parseAsync(glb.slice(0), '');
    if (this.latest.get(id) !== url) return true; // a newer choice arrived, or the product was removed, while loading
    const old = this.items.get(id);
    this.addEdges(gltf.scene, url);
    const model = standOnFloor(gltf.scene, floor);
    const box = new THREE.Box3().setFromObject(model);
    model.position.x -= (box.min.x + box.max.x) / 2;
    model.position.z -= (box.min.z + box.max.z) / 2;
    const group = new THREE.Group();
    group.add(model);
    const footprint = { halfX: Math.max((box.max.x - box.min.x) / 2, 0.01), halfZ: Math.max((box.max.z - box.min.z) / 2, 0.01) };
    let place: Placed;
    if (old) {
      this.scene.remove(old.group);
      disposeTree(old.group);
      place = { ...old, group, footprint, url };
      this.items.set(id, place);
      if (old.url !== url) this.dropEdges(old.url);
    } else {
      const [x0, z0, x1, z1] = bounds(this.room.outline);
      const at = near ?? { x: (x0 + x1) / 2, z: (z0 + z1) / 2, rotation: 0 };
      const spot = nearestFit(footprint, at.x, at.z, at.rotation, this.room.outline, this.obstacles(id));
      if (!spot) {
        disposeTree(group);
        this.latest.delete(id);
        return false;
      }
      place = { id, group, footprint, x: spot[0], z: spot[1], rotation: at.rotation, url };
    }
    this.items.set(id, place);
    this.scene.add(group);
    this.settle(place);
    if (!old) this.select(id);
    this.updateSelection();
    this.invalidate();
    return true;
  }

  /** The product view's edge lines: the file's own line primitives, else feature edges of each mesh. */
  private addEdges(model: THREE.Object3D, url: string): void {
    const meshes: THREE.Mesh[] = [], lines: THREE.LineSegments[] = [];
    model.traverse((x) => {
      if ((x as THREE.Mesh).isMesh) meshes.push(x as THREE.Mesh);
      else if ((x as THREE.LineSegments).isLineSegments) lines.push(x as THREE.LineSegments);
    });
    if (lines.length) {
      for (const l of lines) {
        (l.material as THREE.Material).dispose();
        l.material = this.edgeMat;
        l.raycast = () => {};
      }
      return;
    }
    let edges = this.edgeCache.get(url);
    if (!edges || edges.length !== meshes.length) {
      edges = meshes.map((m) => featureEdges(m.geometry));
      this.edgeCache.set(url, edges);
    }
    meshes.forEach((m, i) => {
      const e = new THREE.LineSegments(edges[i], this.edgeMat);
      e.raycast = () => {};
      m.add(e);
    });
  }

  /** Frees the edge lines of `url` once no product in the room shows it. */
  private dropEdges(url: string): void {
    if ([...this.items.values()].some((p) => p.url === url)) return;
    for (const g of this.edgeCache.get(url) ?? []) g.dispose();
    this.edgeCache.delete(url);
  }

  /** Takes product `id` out of the room, also while its model is still loading. */
  remove(id: string): void {
    this.latest.delete(id);
    const p = this.items.get(id);
    if (!p) return;
    this.scene.remove(p.group);
    disposeTree(p.group);
    this.items.delete(id);
    this.dropEdges(p.url);
    this.misfits.delete(id);
    if (this.selected === id) this.select(null);
    this.changed();
    this.invalidate();
  }

  /** Where product `id` stands, or null. */
  placeOf(id: string): { x: number; z: number; rotation: number } | null {
    const p = this.items.get(id);
    return p ? { x: p.x, z: p.z, rotation: p.rotation } : null;
  }

  /** Footprint boxes of every product but `id`. */
  private obstacles(id: string): Point[][] {
    return [...this.items.values()].filter((p) => p.id !== id).map((p) => corners(p.footprint, p.x, p.z, p.rotation));
  }

  select(id: string | null): void {
    this.selected = id && this.items.has(id) ? id : null;
    this.updateSelection();
    this.dispatchEvent(new Event('select'));
  }

  /** Turns the selected product by `deg` counter-clockwise seen from above; refused when it fits nowhere turned so. */
  turn(deg: number): boolean {
    const p = this.selected ? this.items.get(this.selected) : null;
    if (!p) return false;
    const rotation = ((p.rotation + deg) % 360 + 360) % 360;
    const at = nearestFit(p.footprint, p.x, p.z, rotation, this.room.outline, this.obstacles(p.id));
    if (!at) return false;
    [p.x, p.z, p.rotation] = [at[0], at[1], rotation];
    this.place(p);
    this.changed();
    return true;
  }

  /** The room from the open corner, whole, for the quote; null without products. */
  picture(width = 1200, height = 800): HTMLCanvasElement | null {
    if (!this.items.size) return null;
    const cam = this.camera.clone();
    cam.aspect = width / height;
    cam.updateProjectionMatrix();
    const sel = this.outlineSel.visible;
    this.outlineSel.visible = false;
    const ratio = this.renderer.getPixelRatio(), size = this.renderer.getSize(new THREE.Vector2());
    this.renderer.setPixelRatio(1);
    this.renderer.setSize(width, height, false);
    this.renderer.render(this.scene, cam);
    const out = document.createElement('canvas');
    out.width = width;
    out.height = height;
    out.getContext('2d')!.drawImage(this.renderer.domElement, 0, 0);
    this.renderer.setPixelRatio(ratio);
    this.renderer.setSize(size.x, size.y, false);
    this.outlineSel.visible = sel;
    this.invalidate();
    return out;
  }

  // ---- placing ----

  /** Keeps `p` where it is if it is free, else at the nearest place that is; a misfit stays put. */
  private settle(p: Placed): void {
    const at = nearestFit(p.footprint, p.x, p.z, p.rotation, this.room.outline, this.obstacles(p.id));
    if (at) {
      [p.x, p.z] = at;
      this.misfits.delete(p.id);
    } else {
      this.misfits.add(p.id);
    }
    this.place(p);
    this.changed();
  }

  private place(p: Placed): void {
    p.group.position.set(p.x, 0, p.z);
    p.group.rotation.y = THREE.MathUtils.degToRad(p.rotation);
    if (p.id === this.selected) this.updateSelection();
    this.invalidate();
  }

  private changed(): void {
    this.dispatchEvent(new Event('change'));
  }

  private updateSelection(): void {
    const p = this.selected ? this.items.get(this.selected) : null;
    this.outlineSel.visible = !!p;
    if (p) {
      const pts = corners(p.footprint, p.x, p.z, p.rotation).map(([x, z]) => new THREE.Vector3(x, 0.003, z));
      this.outlineSel.geometry.setFromPoints(pts);
      (this.outlineSel.material as THREE.LineBasicMaterial).color.set(this.misfits.has(p.id) ? 0xc0392b : 0x1d6fd8);
    }
    this.invalidate();
  }

  // ---- pointer ----

  private ray(ev: { clientX: number; clientY: number }): void {
    const r = this.renderer.domElement.getBoundingClientRect();
    this.raycaster.setFromCamera(new THREE.Vector2(((ev.clientX - r.left) / r.width) * 2 - 1, -((ev.clientY - r.top) / r.height) * 2 + 1), this.camera);
  }

  /** The product under the pointer, or with `any` the nearest room surface too. */
  private hit(ev: { clientX: number; clientY: number }, any = false): { id: string | null; point: THREE.Vector3 } | null {
    this.ray(ev);
    const items = [...this.items.values()];
    const targets: THREE.Object3D[] = items.map((p) => p.group);
    if (any) targets.push(...this.roomGroup.children.filter((c) => c.visible));
    const h = this.raycaster.intersectObjects(targets, true)[0];
    if (!h) return null;
    let o: THREE.Object3D | null = h.object;
    while (o && !items.some((p) => p.group === o)) o = o.parent;
    return { id: items.find((p) => p.group === o)?.id ?? null, point: h.point };
  }

  private floorPoint(ev: { clientX: number; clientY: number }): THREE.Vector3 | null {
    this.ray(ev);
    return this.raycaster.ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 1, 0), 0), new THREE.Vector3());
  }

  private onDown(e: PointerEvent): void {
    this.down = { x: e.clientX, y: e.clientY };
    if (e.button !== 0 || this.drag) return;
    const h = this.hit(e);
    if (!h?.id) return;
    const p = this.items.get(h.id)!;
    const f = this.floorPoint(e);
    if (!f) return;
    this.select(h.id);
    this.drag = { id: h.id, dx: p.x - f.x, dz: p.z - f.z, pointer: e.pointerId };
    this.controls.enabled = false;
    this.renderer.domElement.setPointerCapture(e.pointerId);
    this.renderer.domElement.focus({ preventScroll: true });
    e.preventDefault();
  }

  private onMove(e: PointerEvent): void {
    const d = this.drag;
    if (!d || e.pointerId !== d.pointer) return;
    const f = this.floorPoint(e);
    const p = this.items.get(d.id);
    if (!f || !p) return;
    const x = f.x + d.dx, z = f.z + d.dz;
    const others = this.obstacles(p.id);
    const ok = (px: number, pz: number) => free(corners(p.footprint, px, pz, p.rotation), this.room.outline, others);
    // Against a wall or another product it slides along rather than stopping dead.
    const to: Point | null = ok(x, z) ? [x, z] : ok(x, p.z) ? [x, p.z] : ok(p.x, z) ? [p.x, z] : null;
    if (!to) return;
    [p.x, p.z] = to;
    this.misfits.delete(p.id);
    this.place(p);
    this.changed();
  }

  private onUp(e: PointerEvent): void {
    if (this.drag && e.pointerId === this.drag.pointer) {
      this.drag = null;
      this.controls.enabled = true;
      return;
    }
    // A click on empty floor drops the selection; a drag that turned the view does not.
    const d = this.down;
    if (e.button === 0 && d && Math.hypot(e.clientX - d.x, e.clientY - d.y) < 4 && !this.hit(e)?.id) this.select(null);
  }

  // ---- loop ----

  private frame(): void {
    if (this.controls.update()) this.dirty = true;
    if (!this.dirty) return;
    this.dirty = false;
    // A wall between the camera and the room is hidden, so the room is seen from any side.
    for (const w of this.walls) w.mesh.visible = this.camera.position.clone().sub(w.centre).dot(w.outward) < 0;
    this.renderer.render(this.scene, this.camera);
  }

  private resize(): void {
    const w = this.host.clientWidth, h = this.host.clientHeight;
    if (!w || !h) return;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.invalidate();
  }

  /** Stops drawing and frees the GPU; the view cannot be used after. */
  dispose(): void {
    this.renderer.setAnimationLoop(null);
    for (const p of this.items.values()) disposeTree(p.group);
    disposeTree(this.roomGroup);
    for (const list of this.edgeCache.values()) for (const g of list) g.dispose();
    this.edgeMat.dispose();
    this.renderer.dispose();
    this.renderer.domElement.remove();
  }
}

/**
 * The model in the floor frame: `floor.origin` at y = 0 and `floor.normal` up, `floor.xAxis` along +x;
 * without a floor, as it is (+Y up) with its lowest point at y = 0.
 */
function standOnFloor(model: THREE.Object3D, floor: Floor | null): THREE.Object3D {
  const wrap = new THREE.Group();
  wrap.add(model);
  if (floor) {
    const n = new THREE.Vector3(...floor.normal).normalize();
    const x = new THREE.Vector3(...floor.xAxis);
    x.addScaledVector(n, -x.dot(n)).normalize();
    const z = new THREE.Vector3().crossVectors(x, n);
    const toModel = new THREE.Matrix4().makeBasis(x, n, z).setPosition(...floor.origin);
    model.applyMatrix4(toModel.invert());
  } else {
    model.position.y -= new THREE.Box3().setFromObject(model).min.y;
  }
  wrap.updateMatrixWorld(true);
  return wrap;
}

function signedArea(poly: Point[]): number {
  let a = 0;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) a += poly[j][0] * poly[i][1] - poly[i][0] * poly[j][1];
  return a / 2;
}

function disposeTree(o: THREE.Object3D): void {
  o.traverse((x) => {
    const m = x as THREE.Mesh;
    if (!m.isMesh) return;
    m.geometry?.dispose();
    for (const mat of Array.isArray(m.material) ? m.material : [m.material]) mat?.dispose();
  });
}
