import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { acceleratedRaycast, computeBoundsTree, disposeBoundsTree } from 'three-mesh-bvh';
import type { ExplodeStep, ViewState, Vec3 } from './format';
import { DIMETRIC_BACK, explodeMotions, frameBox } from './geometry';
import { Section } from './section';
import { CadControls } from './controls';
import { t } from './i18n';

THREE.BufferGeometry.prototype.computeBoundsTree = computeBoundsTree;
THREE.BufferGeometry.prototype.disposeBoundsTree = disposeBoundsTree;
THREE.Mesh.prototype.raycast = acceleratedRaycast;

const SELECT = new THREE.Color(0x1f6feb);
const EDGE_ANGLE = 25;

interface Look {
  mesh: THREE.Mesh;
  material: THREE.MeshStandardMaterial;
  color: THREE.Color;
  opacity: number;
  transparent: boolean;
}

export interface Part {
  id: string;
  name: string;
  object: THREE.Object3D;
  meshes: THREE.Mesh[];
  /** Feature edges: from the file when it has line primitives, else computed. */
  edges: THREE.LineSegments[];
  looks: Look[];
  /** The node's own matrix when assembled. */
  baseMatrix: THREE.Matrix4;
  /** Its explode motion now, model coordinates. */
  motion: THREE.Matrix4;
  /** Centre of the assembled part, model coordinates. */
  center: THREE.Vector3;
}

export interface TreeNode {
  id: string;
  name: string;
  part?: Part;
  children: TreeNode[];
}

export interface Hit {
  part: Part;
  point: THREE.Vector3;
  /** World normal of the face hit. */
  normal: THREE.Vector3;
  mesh: THREE.Mesh;
  faceIndex: number;
}

/** A mode that takes clicks in the 3D view instead of selection (measure, pick a section face). */
export interface Tool {
  click(hit: Hit | null, ev: PointerEvent): void;
  move?(hit: Hit | null, ev: PointerEvent): void;
  cancel(): void;
}

export type StandardView = 'front' | 'back' | 'top' | 'bottom' | 'left' | 'right' | 'iso' | 'dimetric';

const VIEW_DIRS: Record<StandardView, [Vec3, Vec3]> = {
  front: [[0, 0, 1], [0, 1, 0]],
  back: [[0, 0, -1], [0, 1, 0]],
  top: [[0, 1, 0], [0, 0, -1]],
  bottom: [[0, -1, 0], [0, 0, 1]],
  left: [[-1, 0, 0], [0, 1, 0]],
  right: [[1, 0, 0], [0, 1, 0]],
  iso: [[1, 0.8, 1], [0, 1, 0]],
  dimetric: [DIMETRIC_BACK, [0, 1, 0]],
};

/** A picture from a fixed view, for a quote. */
export interface PictureOptions {
  view?: StandardView;
  projection?: 'perspective' | 'orthographic';
  /** Pixels. */
  width?: number;
  height?: number;
  /** Space round the model, as a fraction of the picture's width and height on each side. */
  margin?: number;
}

export interface CoreOptions {
  /** A floor disc under the model, as on the product page. */
  ground?: boolean;
  background?: number;
  /** Every rotate turns without roll (CADrs's "Keep the camera up"). */
  keepUp?: boolean;
  /** Tone mapping exposure; below 1 darkens the model against a light background. */
  exposure?: number;
}

/**
 * The 3D side of the viewer: scene, camera, parts, selection, visibility, explode and view state.
 * It knows nothing about panels or packages; events tell the UI what changed.
 *
 * Events: `model`, `selection`, `visibility`, `explode`, `section`, `hover`, `camera`, `render`, and
 * `drawing` (sent by the app when a drawing opens or closes).
 */
export class ViewerCore extends EventTarget {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  readonly perspective = new THREE.PerspectiveCamera(35, 1, 0.001, 1000);
  readonly orthographic = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.001, 1000);
  camera: THREE.PerspectiveCamera | THREE.OrthographicCamera = this.perspective;
  readonly controls: CadControls;
  /** Overlay lines and markers of tools; drawn on top. */
  readonly overlay = new THREE.Group();
  readonly section: Section;

  parts = new Map<string, Part>();
  tree: TreeNode | null = null;
  readonly selection = new Set<string>();
  readonly hidden = new Set<string>();
  isolated: Set<string> | null = null;
  /** Isolate fades the rest to a ghost instead of hiding it. */
  ghostIsolate = true;
  hovered: Part | null = null;
  explode = 0;
  explodeSteps: ExplodeStep[] = [];
  tool: Tool | null = null;
  /** Model metres to display units. */
  readonly units = { scale: 1000, name: 'mm' };

  private root: THREE.Object3D | null = null;
  private ground: THREE.Mesh | null = null;
  private loader = new GLTFLoader();
  private dirty = true;
  private orthoHeight = 1;
  private tween: { from: [THREE.Vector3, THREE.Vector3]; to: [THREE.Vector3, THREE.Vector3]; t0: number; ms: number } | null = null;
  private explodeTween: { from: number; to: number; t0: number; fit: boolean } | null = null;
  private modelBox = new THREE.Box3();
  private down: { x: number; y: number; button: number } | null = null;

  constructor(readonly host: HTMLElement, opts: CoreOptions = {}) {
    super();
    this.renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true, stencil: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = opts.exposure ?? 1;
    this.renderer.localClippingEnabled = true;
    this.renderer.domElement.classList.add('cv-canvas');
    host.appendChild(this.renderer.domElement);

    const pmrem = new THREE.PMREMGenerator(this.renderer);
    this.scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    this.scene.background = new THREE.Color(opts.background ?? 0xf4f4f2);
    if (opts.ground) {
      this.ground = new THREE.Mesh(new THREE.CircleGeometry(1, 64), new THREE.MeshStandardMaterial({ color: 0xf2f2ee, roughness: 1 }));
      this.ground.rotation.x = -Math.PI / 2;
      this.ground.visible = false;
      this.scene.add(this.ground);
    }
    this.overlay.renderOrder = 10_000;
    this.scene.add(this.overlay);

    this.controls = new CadControls(this.camera, this.renderer.domElement, {
      keepUp: opts.keepUp,
      pickPoint: (x, y) => this.pick({ clientX: x, clientY: y })?.point ?? null,
    });
    this.controls.addEventListener('change', () => {
      this.updateClipRange();
      this.invalidate();
    });
    this.perspective.position.set(2, 1.5, 2.4);

    this.section = new Section(this);

    const el = this.renderer.domElement;
    el.addEventListener('pointerdown', (e) => (this.down = { x: e.clientX, y: e.clientY, button: e.button }));
    el.addEventListener('pointerup', (e) => this.onPointerUp(e));
    el.addEventListener('pointermove', (e) => this.onPointerMove(e));
    el.addEventListener('pointerleave', () => this.setHovered(null));
    el.addEventListener('dblclick', (e) => {
      const hit = this.pick(e);
      if (hit) this.flyTo(this.camera.position.clone().add(hit.point).sub(this.controls.target), hit.point, 250);
    });

    new ResizeObserver(() => this.resize()).observe(host);
    this.resize();
    this.renderer.setAnimationLoop((now) => this.frame(now));
  }

  invalidate(): void {
    this.dirty = true;
  }

  /** Loads a GLB. Selection, hidden parts, section and explode carry over by part id. */
  async load(glb: Uint8Array | ArrayBuffer, explodeSteps: ExplodeStep[] = []): Promise<void> {
    const buffer = glb instanceof Uint8Array ? glb.slice().buffer : glb;
    const gltf = await this.loader.parseAsync(buffer as ArrayBuffer, '');
    const first = !this.root;
    if (this.root) {
      this.scene.remove(this.root);
      dispose(this.root);
    }
    this.root = gltf.scene;
    this.scene.add(this.root);
    this.explodeSteps = explodeSteps;
    this.buildParts(gltf.parser.associations as Map<THREE.Object3D, { nodes?: number }>);

    for (const set of [this.selection, this.hidden]) for (const id of [...set]) if (!this.parts.has(id)) set.delete(id);
    if (this.isolated) for (const id of [...this.isolated]) if (!this.parts.has(id)) this.isolated.delete(id);
    if (this.isolated?.size === 0) this.isolated = null;
    this.hovered = null;

    this.modelBox.setFromObject(this.root);
    if (this.ground && !this.modelBox.isEmpty()) {
      const size = this.modelBox.getSize(new THREE.Vector3());
      const c = this.modelBox.getCenter(new THREE.Vector3());
      this.ground.position.set(c.x, this.modelBox.min.y - 0.0005, c.z);
      this.ground.scale.setScalar(Math.max(size.x, size.z) * 1.4);
      this.ground.visible = true;
    }
    this.applyExplode();
    this.applyLooks();
    this.section.rebuild();
    if (first) this.setStandardView('iso', false);
    this.updateClipRange();
    this.emit('model');
    this.emit('selection');
  }

  /** Loads a GLB from a URL, for hosts that serve the files themselves. */
  async loadUrl(url: string, explodeSteps: ExplodeStep[] = []): Promise<void> {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
    await this.load(await res.arrayBuffer(), explodeSteps);
  }

  get hasModel(): boolean {
    return !!this.root;
  }

  /** Bounding box of the assembled model. */
  get box(): THREE.Box3 {
    return this.modelBox.clone();
  }

  private buildParts(assoc: Map<THREE.Object3D, { nodes?: number }>): void {
    this.parts.clear();
    const isNode = (o: THREE.Object3D) => assoc.get(o)?.nodes !== undefined;
    const used = new Map<string, number>();
    const own = (o: THREE.Object3D) => {
      const meshes: THREE.Mesh[] = [], lines: THREE.LineSegments[] = [];
      const visit = (x: THREE.Object3D, top: boolean) => {
        if (!top && isNode(x)) return;
        if ((x as THREE.Mesh).isMesh) meshes.push(x as THREE.Mesh);
        else if ((x as THREE.LineSegments).isLineSegments) lines.push(x as THREE.LineSegments);
        for (const c of x.children) visit(c, false);
      };
      visit(o, true);
      return { meshes, lines };
    };
    const build = (o: THREE.Object3D, top: boolean): TreeNode => {
      const base = String(o.userData.partId ?? o.name ?? '') || (top ? 'model' : 'part');
      const n = (used.get(base) ?? 0) + 1;
      used.set(base, n);
      const id = n === 1 ? base : `${base}#${n}`;
      const node: TreeNode = { id, name: String(o.userData.name ?? o.name ?? '') || t('part'), children: [] };
      if (!top) {
        const { meshes, lines } = own(o);
        if (meshes.length) {
          node.part = this.makePart(id, node.name, o, meshes, lines);
          this.parts.set(id, node.part);
        }
      }
      for (const c of o.children) if (isNode(c)) node.children.push(build(c, false));
      return node;
    };
    this.root!.updateMatrixWorld(true);
    this.tree = build(this.root!, true);
  }

  private makePart(id: string, name: string, object: THREE.Object3D, meshes: THREE.Mesh[], lines: THREE.LineSegments[]): Part {
    const looks: Look[] = [];
    const box = new THREE.Box3();
    for (const mesh of meshes) {
      mesh.geometry.computeBoundsTree();
      const src = Array.isArray(mesh.material) ? mesh.material[0] : mesh.material;
      const material = toStandard(src);
      mesh.material = material;
      looks.push({ mesh, material, color: material.color.clone(), opacity: material.opacity, transparent: material.transparent });
      box.expandByObject(mesh);
    }
    let edges = lines;
    for (const l of lines) l.material = edgeMaterial();
    if (!edges.length) {
      edges = meshes.map((mesh) => {
        const e = new THREE.LineSegments(featureEdges(mesh.geometry), edgeMaterial());
        e.raycast = () => {};
        mesh.add(e);
        return e;
      });
    }
    return { id, name, object, meshes, edges, looks, baseMatrix: object.matrix.clone(), motion: new THREE.Matrix4(), center: box.getCenter(new THREE.Vector3()) };
  }

  // ---- selection, visibility ----

  select(ids: Iterable<string>, mode: 'set' | 'add' | 'toggle' = 'set'): void {
    if (mode === 'set') this.selection.clear();
    for (const id of ids) {
      if (!this.parts.has(id)) continue;
      if (mode === 'toggle' && this.selection.has(id)) this.selection.delete(id);
      else this.selection.add(id);
    }
    this.applyLooks();
    this.emit('selection');
  }

  isVisible(id: string): boolean {
    if (this.hidden.has(id)) return false;
    return !this.isolated || this.isolated.has(id) || this.ghostIsolate;
  }

  isGhost(id: string): boolean {
    return !!this.isolated && !this.isolated.has(id) && this.ghostIsolate;
  }

  setHidden(ids: Iterable<string>, hidden: boolean): void {
    for (const id of ids) {
      if (hidden) this.hidden.add(id);
      else this.hidden.delete(id);
    }
    if (hidden) for (const id of ids) this.selection.delete(id);
    this.visibilityChanged();
  }

  showAll(): void {
    this.hidden.clear();
    this.isolated = null;
    this.visibilityChanged();
  }

  /** Shows what was hidden and hides what was shown. */
  swapHidden(): void {
    const next = [...this.parts.keys()].filter((id) => !this.hidden.has(id));
    this.hidden.clear();
    for (const id of next) this.hidden.add(id);
    this.selection.clear();
    this.visibilityChanged();
  }

  isolate(ids: Iterable<string> | null): void {
    const set = ids ? new Set([...ids].filter((id) => this.parts.has(id))) : null;
    this.isolated = set && set.size ? set : null;
    if (this.isolated) for (const id of this.isolated) this.hidden.delete(id);
    this.visibilityChanged();
  }

  private visibilityChanged(): void {
    this.applyLooks();
    this.section.rebuild();
    this.emit('visibility');
    this.emit('selection');
  }

  private setHovered(p: Part | null): void {
    if (this.hovered === p) return;
    this.hovered = p;
    this.applyLooks();
    this.emit('hover');
  }

  /** Puts every part's material in its state: hidden, ghost, selected, hovered, normal. */
  applyLooks(): void {
    const planes = this.section.planes();
    for (const p of this.parts.values()) {
      const visible = this.isVisible(p.id);
      const ghost = this.isGhost(p.id);
      const selected = this.selection.has(p.id);
      const hover = this.hovered === p && !selected;
      for (const l of p.looks) {
        const m = l.material;
        l.mesh.visible = visible;
        // Tinting the colour, not only glowing, keeps a selected light part visible on a light background.
        m.color.copy(l.color);
        if (selected) m.color.lerp(SELECT, 0.8);
        m.emissive.copy(selected || hover ? SELECT : BLACK);
        m.emissiveIntensity = selected ? 0.25 : hover ? 0.22 : 0;
        m.opacity = ghost ? 0.1 : l.opacity;
        m.transparent = ghost || l.transparent;
        m.depthWrite = !ghost && !l.transparent;
        m.clippingPlanes = planes;
        m.needsUpdate = true;
      }
      for (const e of p.edges) {
        e.visible = visible && !ghost;
        (e.material as THREE.LineBasicMaterial).clippingPlanes = planes;
      }
    }
    this.invalidate();
  }

  // ---- picking ----

  private raycaster = new THREE.Raycaster();

  ndc(ev: { clientX: number; clientY: number }): THREE.Vector2 {
    const r = this.renderer.domElement.getBoundingClientRect();
    return new THREE.Vector2(((ev.clientX - r.left) / r.width) * 2 - 1, -((ev.clientY - r.top) / r.height) * 2 + 1);
  }

  /** The nearest visible, not cut-away, not ghosted part under the pointer. */
  pick(ev: { clientX: number; clientY: number }): Hit | null {
    if (!this.root) return null;
    this.raycaster.setFromCamera(this.ndc(ev), this.camera);
    this.raycaster.firstHitOnly = false;
    const meshes: THREE.Mesh[] = [];
    const owner = new Map<THREE.Mesh, Part>();
    for (const p of this.parts.values()) {
      if (!this.isVisible(p.id) || this.isGhost(p.id)) continue;
      for (const m of p.meshes) {
        meshes.push(m);
        owner.set(m, p);
      }
    }
    const planes = this.section.planes();
    for (const h of this.raycaster.intersectObjects(meshes, false)) {
      if (planes.some((pl) => pl.distanceToPoint(h.point) < 0)) continue;
      const mesh = h.object as THREE.Mesh;
      const normal = h.face ? h.face.normal.clone().transformDirection(mesh.matrixWorld) : new THREE.Vector3(0, 1, 0);
      if (normal.dot(this.raycaster.ray.direction) > 0) normal.negate();
      return { part: owner.get(mesh)!, point: h.point.clone(), normal, mesh, faceIndex: h.faceIndex ?? 0 };
    }
    return null;
  }

  /** World size of one screen pixel at `point`. */
  pixelSize(point: THREE.Vector3): number {
    const h = this.renderer.domElement.clientHeight || 1;
    if (this.camera instanceof THREE.OrthographicCamera) return (this.camera.top - this.camera.bottom) / this.camera.zoom / h;
    const d = this.camera.position.distanceTo(point);
    return (2 * d * Math.tan(THREE.MathUtils.degToRad(this.perspective.fov / 2))) / h;
  }

  /** Screen position (CSS pixels in the host) of a world point, or null behind the camera. */
  toScreen(p: THREE.Vector3): { x: number; y: number } | null {
    const v = p.clone().project(this.camera);
    if (v.z > 1) return null;
    const el = this.renderer.domElement;
    return { x: ((v.x + 1) / 2) * el.clientWidth, y: ((1 - v.y) / 2) * el.clientHeight };
  }

  private onPointerUp(e: PointerEvent): void {
    const d = this.down;
    this.down = null;
    if (!d || d.button !== 0 || Math.hypot(e.clientX - d.x, e.clientY - d.y) > 4) return;
    const hit = this.pick(e);
    if (this.tool) return this.tool.click(hit, e);
    if (!hit) {
      if (!e.shiftKey && !e.ctrlKey && !e.metaKey) this.select([]);
      return;
    }
    this.select([hit.part.id], e.ctrlKey || e.metaKey ? 'toggle' : e.shiftKey ? 'add' : 'set');
  }

  private moveQueued: PointerEvent | null = null;
  private onPointerMove(e: PointerEvent): void {
    if (e.buttons) return;
    if (!this.moveQueued) {
      requestAnimationFrame(() => {
        const ev = this.moveQueued!;
        this.moveQueued = null;
        const hit = this.pick(ev);
        this.setHovered(hit?.part ?? null);
        this.tool?.move?.(hit, ev);
      });
    }
    this.moveQueued = e;
  }

  setTool(tool: Tool | null): void {
    if (this.tool && this.tool !== tool) this.tool.cancel();
    this.tool = tool;
    this.renderer.domElement.style.cursor = tool ? 'crosshair' : '';
  }

  // ---- camera ----

  setProjection(kind: 'perspective' | 'orthographic'): void {
    if ((kind === 'orthographic') === (this.camera === this.orthographic)) return;
    const target = this.controls.target;
    if (kind === 'orthographic') {
      const d = this.perspective.position.distanceTo(target);
      this.orthoHeight = 2 * d * Math.tan(THREE.MathUtils.degToRad(this.perspective.fov / 2));
      this.orthographic.position.copy(this.perspective.position);
      this.orthographic.up.copy(this.perspective.up);
      this.orthographic.zoom = 1;
      this.camera = this.orthographic;
    } else {
      const h = this.orthoHeight / this.orthographic.zoom;
      const d = h / (2 * Math.tan(THREE.MathUtils.degToRad(this.perspective.fov / 2)));
      const dir = this.orthographic.position.clone().sub(target).normalize();
      this.perspective.position.copy(target).addScaledVector(dir, d);
      this.perspective.up.copy(this.orthographic.up);
      this.camera = this.perspective;
    }
    this.controls.object = this.camera;
    this.resize();
    this.controls.update();
    this.emit('camera');
  }

  get projection(): 'perspective' | 'orthographic' {
    return this.camera === this.orthographic ? 'orthographic' : 'perspective';
  }

  /** Frames `box` (default: everything shown) looking along the current direction. */
  fit(box?: THREE.Box3, animate = true, dir?: THREE.Vector3): void {
    const b = box ?? this.visibleBox();
    if (b.isEmpty()) return;
    const sphere = b.getBoundingSphere(new THREE.Sphere());
    const r = Math.max(sphere.radius, 1e-4);
    const d = dir?.clone().normalize() ?? this.camera.position.clone().sub(this.controls.target).normalize();
    const fov = THREE.MathUtils.degToRad(this.perspective.fov);
    const aspect = this.perspective.aspect;
    const dist = (r / Math.sin(Math.min(fov, 2 * Math.atan(Math.tan(fov / 2) * aspect)) / 2)) * 1.05;
    if (this.camera === this.orthographic) {
      this.orthoHeight = (2 * r * 1.1) / Math.min(1, aspect);
      this.orthographic.zoom = 1;
      this.resize();
    }
    this.flyTo(sphere.center.clone().addScaledVector(d, dist), sphere.center, animate ? 350 : 0);
  }

  fitSelection(): void {
    const box = new THREE.Box3();
    for (const id of this.selection) for (const m of this.parts.get(id)!.meshes) box.expandByObject(m);
    this.fit(box.isEmpty() ? undefined : box);
  }

  setStandardView(view: StandardView, animate = true): void {
    const [dir, up] = VIEW_DIRS[view];
    this.camera.up.set(...up);
    this.fit(undefined, animate, new THREE.Vector3(...dir));
  }

  visibleBox(): THREE.Box3 {
    const box = new THREE.Box3();
    for (const p of this.parts.values()) if (this.isVisible(p.id) && !this.isGhost(p.id)) for (const m of p.meshes) box.expandByObject(m);
    return box.isEmpty() ? this.modelBox.clone() : box;
  }

  flyTo(position: THREE.Vector3, target: THREE.Vector3, ms = 350): void {
    if (ms <= 0) {
      this.camera.position.copy(position);
      this.controls.target.copy(target);
      this.controls.update();
      this.updateClipRange();
      this.invalidate();
      return;
    }
    this.tween = { from: [this.camera.position.clone(), this.controls.target.clone()], to: [position.clone(), target.clone()], t0: performance.now(), ms };
  }

  private updateClipRange(): void {
    const sphere = this.modelBox.getBoundingSphere(new THREE.Sphere());
    const r = Math.max(sphere.radius, 0.01);
    // From the model, not the target: turning about a part leaves the target off the model.
    const d = this.modelBox.isEmpty() ? this.camera.position.distanceTo(this.controls.target) : this.camera.position.distanceTo(sphere.center);
    for (const c of [this.perspective, this.orthographic]) {
      c.near = Math.max(r / 1000, (d - r * 4) * 0.5, 1e-4);
      c.far = d + r * 10;
      c.updateProjectionMatrix();
    }
    if (this.camera === this.orthographic) this.orthographic.near = -r * 10;
    this.orthographic.updateProjectionMatrix();
  }

  // ---- explode ----

  /** `fit`: frame what is shown once the parts have moved. */
  setExplode(t: number, animate = false, fit = false): void {
    t = Math.min(Math.max(t, 0), 1);
    if (animate) {
      this.explodeTween = { from: this.explode, to: t, t0: performance.now(), fit };
      return;
    }
    this.explode = t;
    this.applyExplode();
    this.emit('explode');
  }

  private applyExplode(): void {
    const parts = [...this.parts.values()];
    const center = this.modelBox.getCenter(new THREE.Vector3());
    const motions = explodeMotions(parts, center, this.explodeSteps, this.explode);
    const toParent = new THREE.Matrix4();
    for (const p of parts) {
      p.motion.copy(motions.get(p.id)!);
      const parent = p.object.parent!;
      parent.updateMatrixWorld();
      // local = parent⁻¹ · motion · parent · assembled local
      toParent.copy(parent.matrixWorld).invert().multiply(p.motion).multiply(parent.matrixWorld).multiply(p.baseMatrix);
      toParent.decompose(p.object.position, p.object.quaternion, p.object.scale);
    }
    this.root?.updateMatrixWorld(true);
    this.invalidate();
  }

  // ---- named views ----

  getView(): ViewState {
    const cam: ViewState['camera'] = {
      position: this.camera.position.toArray() as Vec3,
      target: this.controls.target.toArray() as Vec3,
      up: this.camera.up.toArray() as Vec3,
      projection: this.projection,
    };
    if (this.camera === this.orthographic) cam.height = this.orthoHeight / this.orthographic.zoom;
    return {
      camera: cam,
      hidden: [...this.hidden],
      isolated: this.isolated ? [...this.isolated] : null,
      section: this.section.getState(),
      explode: this.explode,
    };
  }

  setView(v: ViewState, animate = true): void {
    this.setProjection(v.camera.projection ?? 'perspective');
    if (v.camera.up) this.camera.up.set(...v.camera.up);
    if (this.camera === this.orthographic && v.camera.height) {
      this.orthoHeight = v.camera.height;
      this.orthographic.zoom = 1;
      this.resize();
    }
    this.flyTo(new THREE.Vector3(...v.camera.position), new THREE.Vector3(...v.camera.target), animate ? 450 : 0);
    if (v.hidden) {
      this.hidden.clear();
      for (const id of v.hidden) if (this.parts.has(id)) this.hidden.add(id);
    }
    if (v.isolated !== undefined) this.isolated = v.isolated?.length ? new Set(v.isolated.filter((id) => this.parts.has(id))) : null;
    if (v.section) this.section.setState(v.section);
    this.visibilityChanged();
    if (v.explode !== undefined) this.setExplode(v.explode, animate);
  }

  /** PNG of the current view. */
  snapshot(): string {
    this.renderer.render(this.scene, this.camera);
    return this.renderer.domElement.toDataURL('image/png');
  }

  /**
   * The shown model from `view`, framed whole, without selection or hover highlight. Drawn with its
   * own camera in one task, so the user's view never moves. Null before a model has loaded.
   */
  picture(opts: PictureOptions = {}): HTMLCanvasElement | null {
    if (!this.root) return null;
    const { view = 'dimetric', projection = 'orthographic', width = 1200, height = 800, margin = 0.05 } = opts;
    const [dir, up] = VIEW_DIRS[view];
    const box = this.visibleBox();
    const aspect = width / height;
    const persp = projection === 'perspective';
    const f = frameBox(box, new THREE.Vector3(...dir), new THREE.Vector3(...up), aspect, margin, persp ? this.perspective.fov : undefined);
    const sphere = box.getBoundingSphere(new THREE.Sphere());
    const r = Math.max(sphere.radius, 0.01);
    const cam = persp
      ? new THREE.PerspectiveCamera(this.perspective.fov, aspect)
      : new THREE.OrthographicCamera((-f.height * aspect) / 2, (f.height * aspect) / 2, f.height / 2, -f.height / 2);
    cam.up.set(...up);
    cam.position.copy(f.position);
    cam.lookAt(f.target);
    // The ground disc reaches about 3 r from the centre.
    const dist = f.position.distanceTo(sphere.center);
    cam.near = Math.max(dist - r * 4, r / 1000);
    cam.far = dist + r * 4;
    cam.updateProjectionMatrix();

    const selection = [...this.selection], hovered = this.hovered;
    this.selection.clear();
    this.hovered = null;
    this.applyLooks();
    const overlay = this.overlay.visible;
    this.overlay.visible = false;
    const ratio = this.renderer.getPixelRatio();
    const size = this.renderer.getSize(new THREE.Vector2());
    this.renderer.setPixelRatio(1);
    this.renderer.setSize(width, height, false);
    this.section.beforeRender();
    this.renderer.render(this.scene, cam);
    const out = document.createElement('canvas');
    out.width = width;
    out.height = height;
    out.getContext('2d')!.drawImage(this.renderer.domElement, 0, 0);

    this.renderer.setPixelRatio(ratio);
    this.renderer.setSize(size.x, size.y, false);
    this.overlay.visible = overlay;
    for (const id of selection) this.selection.add(id);
    this.hovered = hovered;
    this.applyLooks();
    this.renderer.render(this.scene, this.camera);
    return out;
  }

  // ---- loop ----

  private frame(now: number): void {
    if (this.tween) {
      const k = Math.min((now - this.tween.t0) / this.tween.ms, 1);
      const e = 1 - (1 - k) ** 3;
      this.camera.position.lerpVectors(this.tween.from[0], this.tween.to[0], e);
      this.controls.target.lerpVectors(this.tween.from[1], this.tween.to[1], e);
      if (k >= 1) this.tween = null;
      this.updateClipRange();
      this.dirty = true;
    }
    if (this.explodeTween) {
      const k = Math.min((now - this.explodeTween.t0) / 400, 1);
      const e = 1 - (1 - k) ** 3;
      this.explode = this.explodeTween.from + (this.explodeTween.to - this.explodeTween.from) * e;
      const done = k >= 1 && this.explodeTween;
      if (done) this.explodeTween = null;
      this.applyExplode();
      this.emit('explode');
      if (done && done.fit) this.fit();
    }
    if (this.controls.update()) this.dirty = true;
    if (!this.dirty) return;
    this.dirty = false;
    this.section.beforeRender();
    this.renderer.render(this.scene, this.camera);
    this.emit('render');
  }

  private resize(): void {
    const w = this.host.clientWidth, h = this.host.clientHeight;
    this.renderer.setSize(w, h, false);
    const aspect = w / Math.max(h, 1);
    this.perspective.aspect = aspect;
    this.perspective.updateProjectionMatrix();
    const hh = this.orthoHeight / 2;
    Object.assign(this.orthographic, { left: -hh * aspect, right: hh * aspect, top: hh, bottom: -hh });
    this.orthographic.updateProjectionMatrix();
    this.invalidate();
  }

  emit(type: string): void {
    this.dispatchEvent(new Event(type));
  }

  on(type: string, fn: () => void): void {
    this.addEventListener(type, fn);
  }
}

const BLACK = new THREE.Color(0);

function toStandard(src: THREE.Material): THREE.MeshStandardMaterial {
  const m = src as THREE.MeshStandardMaterial;
  if (m.isMeshStandardMaterial) {
    const c = m.clone();
    c.side = THREE.DoubleSide;
    return c;
  }
  const color = (src as THREE.MeshBasicMaterial).color ?? new THREE.Color(0xcccccc);
  return new THREE.MeshStandardMaterial({ color, opacity: src.opacity, transparent: src.transparent, side: THREE.DoubleSide, roughness: 0.6 });
}

/** The thin dark lines along a mesh's sharp edges, as the 3D view draws them where the file has none. */
export function featureEdges(geometry: THREE.BufferGeometry): THREE.EdgesGeometry {
  return new THREE.EdgesGeometry(geometry, EDGE_ANGLE);
}

/** The material of the 3D view's edge lines. */
export function edgeMaterial(): THREE.LineBasicMaterial {
  return new THREE.LineBasicMaterial({ color: 0x1d1d1f, transparent: true, opacity: 0.8 });
}

function dispose(o: THREE.Object3D): void {
  o.traverse((x) => {
    const m = x as THREE.Mesh;
    if (m.geometry) {
      m.geometry.disposeBoundsTree?.();
      m.geometry.dispose();
    }
    const mat = m.material as THREE.Material | THREE.Material[] | undefined;
    if (Array.isArray(mat)) mat.forEach((x) => x.dispose());
    else mat?.dispose();
  });
}
