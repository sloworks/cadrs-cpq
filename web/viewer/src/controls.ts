import * as THREE from 'three';

/**
 * Mouse, wheel, touchpad and touch navigation as CADrs's 3D view does it (sloworks/cadrs
 * `cadrs_app/src/camera.rs`, `viewport.rs`, `cadrs_ui/src/gesture.rs`, Onshape mouse preset):
 *
 * - right-drag rotates freely about the screen axes, 0.4° a pixel, no damping; Alt+right-drag
 *   rotates without roll (about the vertical, tilting at most to straight above or below);
 * - a rotate drag that starts on a part turns about the point under the pointer, one that
 *   starts on the background about the part at the middle of the view or nearest to it;
 * - middle-drag and Ctrl+right-drag pan, Shift+middle-drag zooms;
 * - the wheel zooms toward the cursor, 1.15× a notch;
 * - on a touchpad two fingers rotate, with Shift pan, and a pinch zooms;
 * - on a touch screen one finger rotates, two pan, pinch and (turned about each other) roll.
 *
 * Left-drag rotates too: CADrs selects with it, but on a web page it is the drag people try first.
 */

export const ORBIT_DEG_PER_PX = 0.4;
export const ZOOM_PER_LINE = 1.15;
export const DRAG_ZOOM_PER_PX = 1.006;
export const PINCH_PER_PX = 0.01;
/** Browser wheel pixels a notch on Windows; one notch zooms as one line does in CADrs. */
const WHEEL_PX_PER_LINE = 100;
/** Firefox scrolls three lines a notch. */
const WHEEL_LINES_PER_NOTCH = 3;
/** A scroll this long after the last starts a new run (s), whose first scroll tells wheel from touchpad. */
const RUN_GAP = 0.4;
const NOTCH_PX = 30;
const MAC_NOTCH = 4.000244140625;
/** Fingers nearer than this point every way, so their twist is not read. */
const TWIST_MIN_SPREAD = 40;
/** Turning without roll stops this short of straight above or below, where the up vector is lost. */
const MAX_ELEVATION = THREE.MathUtils.degToRad(89.9);

export type ViewAction = 'rotate' | 'rotateUpright' | 'pan' | 'zoom';

/** What a drag with `button` (DOM numbering) and these modifiers does: CADrs's Onshape preset. */
export function dragAction(button: number, mods: { alt?: boolean; ctrl?: boolean; shift?: boolean }): ViewAction | null {
  if (button === 0 || button === 2) {
    if (mods.ctrl) return 'pan';
    return mods.alt ? 'rotateUpright' : 'rotate';
  }
  if (button === 1) return mods.shift ? 'zoom' : 'pan';
  return null;
}

/** Camera position, the point it looks at, and its up; what every move below changes. */
export interface Pose {
  position: THREE.Vector3;
  target: THREE.Vector3;
  up: THREE.Vector3;
}

/** Screen right, up and back (toward the camera) as world directions. */
export function frame(p: Pose): { right: THREE.Vector3; up: THREE.Vector3; back: THREE.Vector3 } {
  const back = p.position.clone().sub(p.target).normalize();
  const right = p.up.clone().cross(back);
  // An up along the view direction leaves right undefined: any perpendicular does.
  if (right.lengthSq() < 1e-12) right.set(0, 1, 0).cross(back);
  if (right.lengthSq() < 1e-12) right.set(1, 0, 0);
  right.normalize();
  return { right, up: back.clone().cross(right).normalize(), back };
}

/** Applies the world rotation `q` to the pose about `pivot` (the target when none). */
function turn(p: Pose, q: THREE.Quaternion, pivot?: THREE.Vector3): void {
  const c = pivot ?? p.target.clone();
  p.position.sub(c).applyQuaternion(q).add(c);
  p.target.sub(c).applyQuaternion(q).add(c);
  p.up.applyQuaternion(q).normalize();
}

/**
 * Free rotation about the screen axes: dragging right turns the model to the right, dragging down
 * tips its top toward the viewer. Roll is kept in `up`.
 */
export function orbit(p: Pose, dx: number, dy: number, pivot?: THREE.Vector3): void {
  const { right, up } = frame(p);
  const k = THREE.MathUtils.degToRad(ORBIT_DEG_PER_PX);
  const q = new THREE.Quaternion().setFromAxisAngle(up, -dx * k)
    .multiply(new THREE.Quaternion().setFromAxisAngle(right, -dy * k));
  p.up.copy(up);
  turn(p, q, pivot);
}

/** Rotation without roll: about `worldUp`, tilting toward it; `up` ends as `worldUp`. */
export function orbitUpright(p: Pose, dx: number, dy: number, worldUp: THREE.Vector3, pivot?: THREE.Vector3): void {
  const f = frame(p);
  const Y = worldUp.clone().normalize();
  const k = THREE.MathUtils.degToRad(ORBIT_DEG_PER_PX);
  const level = f.back.clone().addScaledVector(Y, -f.back.dot(Y));
  // Straight above or below: the level direction is the one screen right turns to.
  if (level.lengthSq() < 1e-8) level.copy(f.right).cross(Y).multiplyScalar(Math.sign(f.back.dot(Y)) || 1);
  level.normalize().applyAxisAngle(Y, -dx * k);
  const elevation = THREE.MathUtils.clamp(Math.asin(THREE.MathUtils.clamp(f.back.dot(Y), -1, 1)) + dy * k, -MAX_ELEVATION, MAX_ELEVATION);
  const back = level.multiplyScalar(Math.cos(elevation)).addScaledVector(Y, Math.sin(elevation));
  const before = basis(f.right, f.up, f.back);
  const right = Y.clone().cross(back).normalize();
  const after = basis(right, back.clone().cross(right), back);
  turn(p, after.multiply(before.invert()), pivot);
  p.up.copy(Y);
}

function basis(x: THREE.Vector3, y: THREE.Vector3, z: THREE.Vector3): THREE.Quaternion {
  return new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(x, y, z));
}

/** The scene follows the pointer: `unitsPerPx` world units for a screen pixel at the target. */
export function pan(p: Pose, dx: number, dy: number, unitsPerPx: number): void {
  const { right, up } = frame(p);
  const by = right.multiplyScalar(-dx * unitsPerPx).addScaledVector(up, dy * unitsPerPx);
  p.position.add(by);
  p.target.add(by);
}

/** Perspective zoom by `factor` (> 1 zooms in) keeping the world point `at` where it is on screen. */
export function dollyAt(p: Pose, factor: number, at: THREE.Vector3): void {
  p.position.sub(at).divideScalar(factor).add(at);
  p.target.sub(at).divideScalar(factor).add(at);
}

/** Turns what is shown by `radians`, clockwise on screen, about the view direction through `at`. */
export function rollAt(p: Pose, radians: number, at: THREE.Vector3): void {
  const { back } = frame(p);
  turn(p, new THREE.Quaternion().setFromAxisAngle(back, radians), at);
}

/**
 * Tells a wheel from a touchpad in a browser, where both scroll in pixels: a run of scrolls is a
 * wheel's when its first is a notch's size (or macOS's notch multiple) and not sideways.
 */
export class ScrollGuess {
  touchpad = true;
  private last = -Infinity;

  note(now: number, e: { deltaMode: number; deltaX: number; deltaY: number; shiftKey: boolean }): boolean {
    if (e.deltaMode !== 0) return false;
    const fresh = now - this.last > RUN_GAP;
    this.last = now;
    // (Shift turns a wheel's scroll sideways in a browser.)
    const sideways = e.deltaX !== 0 && !e.shiftKey;
    const size = e.deltaY !== 0 ? Math.abs(e.deltaY) : Math.abs(e.deltaX);
    const notches = size / MAC_NOTCH;
    const macWheel = size > 0 && Math.abs(notches - Math.round(notches)) * MAC_NOTCH < 5e-5;
    const likeAWheel = !sideways && (macWheel || size >= NOTCH_PX);
    if (fresh) this.touchpad = !likeAWheel;
    else if (!likeAWheel) this.touchpad = true;
    return this.touchpad;
  }
}

/** Wheel notches of a scroll, positive away from the user (zooming in). */
export function wheelLines(e: { deltaMode: number; deltaY: number; deltaX: number; shiftKey: boolean }): number {
  const d = e.deltaY !== 0 || !e.shiftKey ? e.deltaY : e.deltaX;
  if (e.deltaMode === 1) return -d / WHEEL_LINES_PER_NOTCH;
  if (e.deltaMode === 2) return -d;
  return -d / WHEEL_PX_PER_LINE;
}

export interface ControlsOptions {
  /** Every rotate turns without roll, as CADrs's "Keep the camera up" preference. Off by default. */
  keepUp?: boolean;
  /** A rotate drag turns about the part under the pointer (CADrs's default); off, about the target. */
  orbitAboutPointer?: boolean;
  /** The world point on a visible part under a client position, for the pivot and zooming. */
  pickPoint?: (clientX: number, clientY: number) => THREE.Vector3 | null;
}

type Drag = { action: ViewAction; x: number; y: number; startX: number; startY: number; pivot?: THREE.Vector3 | null; grip?: THREE.Vector3 | null; started: boolean };

/**
 * The viewer's camera controls. Same surface as three's OrbitControls where the viewer uses it:
 * `target`, `object`, `enabled`, `update()` and `start`/`change`/`end` events.
 */
export class CadControls extends EventTarget {
  readonly target = new THREE.Vector3();
  enabled = true;
  keepUp: boolean;
  orbitAboutPointer: boolean;
  /** The vertical that rotating without roll keeps up. */
  readonly worldUp = new THREE.Vector3(0, 1, 0);

  private drag: Drag | null = null;
  private touches = new Map<number, { x: number; y: number }>();
  private pinch: { x: number; y: number; spread: number; angle: number } | null = null;
  /** The point on a part between the fingers when they landed, which the pan keeps under them. */
  private pinchGrip: THREE.Vector3 | null = null;
  /** After a pinch, a finger left on the screen does nothing until all are lifted. */
  private spent = false;
  private scroll = new ScrollGuess();
  private swipe: { t: number; pivot: THREE.Vector3 | null } | null = null;
  private changed = true;

  constructor(public object: THREE.PerspectiveCamera | THREE.OrthographicCamera, readonly dom: HTMLElement, private opts: ControlsOptions = {}) {
    super();
    this.keepUp = opts.keepUp ?? false;
    this.orbitAboutPointer = opts.orbitAboutPointer ?? true;
    dom.style.touchAction = 'none';
    dom.addEventListener('contextmenu', (e) => e.preventDefault());
    dom.addEventListener('pointerdown', (e) => this.onDown(e));
    dom.addEventListener('pointermove', (e) => this.onMove(e));
    dom.addEventListener('pointerup', (e) => this.onUp(e));
    dom.addEventListener('pointercancel', (e) => this.onUp(e));
    dom.addEventListener('wheel', (e) => this.onWheel(e), { passive: false });
  }

  /** Points the camera at the target; true when the view moved since the last call. */
  update(): boolean {
    this.object.lookAt(this.target);
    const c = this.changed;
    this.changed = false;
    return c;
  }

  private pose(): Pose {
    return { position: this.object.position, target: this.target, up: this.object.up };
  }

  private emit(type: 'start' | 'change' | 'end'): void {
    this.dispatchEvent(new Event(type));
  }

  private moved(): void {
    this.object.lookAt(this.target);
    this.changed = true;
    this.emit('change');
  }

  /** World units a screen pixel covers at the target, or in perspective at the depth of `at`. */
  unitsPerPx(at?: THREE.Vector3 | null): number {
    const h = Math.max(this.dom.clientHeight, 1);
    const cam = this.object;
    if ((cam as THREE.OrthographicCamera).isOrthographicCamera) {
      const o = cam as THREE.OrthographicCamera;
      return (o.top - o.bottom) / o.zoom / h;
    }
    const pc = cam as THREE.PerspectiveCamera;
    const { back } = frame(this.pose());
    const d = at ? Math.max(cam.position.clone().sub(at).dot(back), 1e-6) : cam.position.distanceTo(this.target);
    return (2 * d * Math.tan(THREE.MathUtils.degToRad(pc.fov / 2))) / pc.zoom / h;
  }

  /** Offset of a client position from the view's centre, x right, y down (px). */
  private offset(clientX: number, clientY: number): THREE.Vector2 {
    const r = this.dom.getBoundingClientRect();
    return new THREE.Vector2(clientX - r.left - r.width / 2, clientY - r.top - r.height / 2);
  }

  /** The point on the plane through the target facing the camera under a client position. */
  private onTargetPlane(clientX: number, clientY: number): THREE.Vector3 {
    const o = this.offset(clientX, clientY);
    const { right, up } = frame(this.pose());
    const s = this.unitsPerPx();
    return this.target.clone().addScaledVector(right, o.x * s).addScaledVector(up, -o.y * s);
  }

  /** What a rotate starting at a client position turns about: the part there, else one near the middle. */
  private pivotAt(clientX: number, clientY: number, searchMiddle: boolean): THREE.Vector3 | null {
    const pick = this.opts.pickPoint;
    if (!this.orbitAboutPointer || !pick) return null;
    const hit = pick(clientX, clientY);
    if (hit || !searchMiddle) return hit;
    const r = this.dom.getBoundingClientRect();
    const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
    for (const ring of [0, 0.2, 0.45, 0.75]) {
      for (let k = 0; k < (ring ? 8 : 1); k++) {
        const a = (k * Math.PI) / 4;
        const p = pick(cx + Math.cos(a) * (r.width / 2) * ring, cy + Math.sin(a) * (r.height / 2) * ring);
        if (p) return p;
      }
    }
    return null;
  }

  rotate(dx: number, dy: number, pivot?: THREE.Vector3 | null, upright = false): void {
    if (upright || this.keepUp) orbitUpright(this.pose(), dx, dy, this.worldUp, pivot ?? undefined);
    else orbit(this.pose(), dx, dy, pivot ?? undefined);
    this.moved();
  }

  /** In perspective, what is at the depth of `at` follows the pointer exactly. */
  panBy(dx: number, dy: number, at?: THREE.Vector3 | null): void {
    pan(this.pose(), dx, dy, this.unitsPerPx(at));
    this.moved();
  }

  /** Zooms by `factor` (> 1 in) keeping what is under the client position where it is. */
  zoomAt(factor: number, clientX: number, clientY: number): void {
    const cam = this.object;
    if ((cam as THREE.OrthographicCamera).isOrthographicCamera) {
      const o = this.offset(clientX, clientY);
      const { right, up } = frame(this.pose());
      const before = this.unitsPerPx();
      cam.zoom = THREE.MathUtils.clamp(cam.zoom * factor, 1e-4, 1e6);
      cam.updateProjectionMatrix();
      const by = right.multiplyScalar(o.x).addScaledVector(up, -o.y).multiplyScalar(before - this.unitsPerPx());
      cam.position.add(by);
      this.target.add(by);
    } else {
      // In perspective about the part under the cursor, as CADrs does.
      const at = this.opts.pickPoint?.(clientX, clientY) ?? this.onTargetPlane(clientX, clientY);
      const d = cam.position.distanceTo(at);
      dollyAt(this.pose(), THREE.MathUtils.clamp(factor, d / 1e4, d / 1e-5), at);
    }
    this.moved();
  }

  private actionFor(button: number, e: PointerEvent): ViewAction | null {
    const a = dragAction(button, { alt: e.altKey, ctrl: e.ctrlKey || e.metaKey, shift: e.shiftKey });
    return a === 'rotate' && this.keepUp ? 'rotateUpright' : a;
  }

  private onDown(e: PointerEvent): void {
    if (!this.enabled) return;
    if (e.pointerType === 'touch') return this.touchDown(e);
    const action = this.actionFor(e.button, e);
    if (!action || this.drag) return;
    // (A middle press would start the browser's autoscroll.)
    if (e.button === 1) e.preventDefault();
    this.dom.setPointerCapture?.(e.pointerId);
    this.drag = { action, x: e.clientX, y: e.clientY, startX: e.clientX, startY: e.clientY, started: false };
  }

  private onMove(e: PointerEvent): void {
    if (e.pointerType === 'touch') return this.touchMove(e);
    const d = this.drag;
    if (!d || !this.enabled) return;
    const dx = e.clientX - d.x, dy = e.clientY - d.y;
    d.x = e.clientX;
    d.y = e.clientY;
    if (!dx && !dy) return;
    if (!d.started) {
      d.started = true;
      this.emit('start');
    }
    // The modifiers held now pick the action, as in CADrs; the button stays the one pressed.
    const button = e.buttons & 2 ? 2 : e.buttons & 4 ? 1 : 0;
    const action = this.actionFor(button, e) ?? d.action;
    if (action === 'rotate' || action === 'rotateUpright') {
      if (d.pivot === undefined) d.pivot = this.pivotAt(d.startX, d.startY, true);
      this.rotate(dx, dy, d.pivot, action === 'rotateUpright');
    } else if (action === 'pan') {
      if (d.grip === undefined) d.grip = this.opts.pickPoint?.(d.startX, d.startY) ?? null;
      this.panBy(dx, dy, d.grip);
    }
    else this.zoomAt(DRAG_ZOOM_PER_PX ** -dy, d.startX, d.startY);
  }

  private onUp(e: PointerEvent): void {
    if (e.pointerType === 'touch') return this.touchUp(e);
    if (!this.drag) return;
    if (this.drag.started) this.emit('end');
    this.drag = null;
  }

  private onWheel(e: WheelEvent): void {
    if (!this.enabled) return;
    e.preventDefault();
    this.emit('start');
    const touchpad = this.scroll.note(e.timeStamp / 1000, e);
    if (!touchpad) this.zoomAt(ZOOM_PER_LINE ** wheelLines(e), e.clientX, e.clientY);
    // A pinch comes as Ctrl with a scroll.
    else if (e.ctrlKey) this.zoomAt(Math.exp(-e.deltaY * PINCH_PER_PX), e.clientX, e.clientY);
    else if (e.shiftKey) this.panBy(-e.deltaX, -e.deltaY);
    else {
      const now = e.timeStamp / 1000;
      // A swipe keeps the pivot it started with until the fingers rest.
      const pivot = this.swipe && now - this.swipe.t <= 0.3 ? this.swipe.pivot : this.pivotAt(e.clientX, e.clientY, false);
      this.swipe = { t: now, pivot };
      this.rotate(-e.deltaX, -e.deltaY, pivot);
    }
    this.emit('end');
  }

  private pair(): { x: number; y: number; spread: number; angle: number } | null {
    const [a, b] = [...this.touches.values()];
    if (!a || !b) return null;
    return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, spread: Math.hypot(b.x - a.x, b.y - a.y), angle: Math.atan2(b.y - a.y, b.x - a.x) };
  }

  private touchDown(e: PointerEvent): void {
    this.dom.setPointerCapture?.(e.pointerId);
    this.touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (this.touches.size === 1) {
      this.spent = false;
      this.drag = { action: 'rotate', x: e.clientX, y: e.clientY, startX: e.clientX, startY: e.clientY, started: false };
    } else if (this.touches.size === 2 && !this.spent) {
      this.drag = null;
      this.pinch = this.pair();
      this.pinchGrip = this.pinch && (this.opts.pickPoint?.(this.pinch.x, this.pinch.y) ?? null);
      this.emit('start');
    }
  }

  private touchMove(e: PointerEvent): void {
    const t = this.touches.get(e.pointerId);
    if (!t || !this.enabled) return;
    t.x = e.clientX;
    t.y = e.clientY;
    if (this.pinch) {
      const now = this.pair();
      if (!now) return;
      const was = this.pinch;
      this.pinch = now;
      if (now.x !== was.x || now.y !== was.y) this.panBy(now.x - was.x, now.y - was.y, this.pinchGrip);
      if (was.spread > 1 && now.spread > 1 && now.spread !== was.spread) this.zoomAt(now.spread / was.spread, now.x, now.y);
      if (!this.keepUp && Math.min(was.spread, now.spread) >= TWIST_MIN_SPREAD) {
        const turned = Math.atan2(Math.sin(now.angle - was.angle), Math.cos(now.angle - was.angle));
        if (turned) {
          rollAt(this.pose(), turned, this.onTargetPlane(now.x, now.y));
          this.moved();
        }
      }
    } else if (!this.spent) this.onMoveMouseLike(e);
  }

  private onMoveMouseLike(e: PointerEvent): void {
    const d = this.drag;
    if (!d) return;
    const dx = e.clientX - d.x, dy = e.clientY - d.y;
    d.x = e.clientX;
    d.y = e.clientY;
    if (!dx && !dy) return;
    if (!d.started) {
      d.started = true;
      this.emit('start');
    }
    if (d.pivot === undefined) d.pivot = this.pivotAt(d.startX, d.startY, false);
    this.rotate(dx, dy, d.pivot);
  }

  private touchUp(e: PointerEvent): void {
    if (!this.touches.delete(e.pointerId)) return;
    if (this.pinch) {
      this.pinch = null;
      this.spent = this.touches.size > 0;
      this.emit('end');
    } else if (this.drag?.started) this.emit('end');
    if (this.touches.size === 0) {
      this.drag = null;
      this.spent = false;
    }
  }
}
