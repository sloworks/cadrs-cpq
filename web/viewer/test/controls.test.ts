import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Vector3 } from 'three';
import {
  dollyAt, dragAction, frame, orbit, orbitUpright, pan, rollAt, ScrollGuess, wheelLines, type Pose,
} from '../src/controls';

const Y = new Vector3(0, 1, 0);
const front = (): Pose => ({ position: new Vector3(0, 0, 10), target: new Vector3(), up: Y.clone() });
/** Screen offset (x right, y down) of a world point, one unit a pixel. */
const screen = (p: Pose, w: Vector3) => {
  const { right, up } = frame(p);
  const d = w.clone().sub(p.target);
  return { x: d.dot(right), y: -d.dot(up) };
};
const near = (a: number, b: number, eps = 1e-6) => assert.ok(Math.abs(a - b) < eps, `${a} != ${b}`);

test('dragging right turns the model right, dragging down tips its top toward the viewer', () => {
  const p = front();
  orbit(p, 10, 0);
  assert.ok(screen(p, new Vector3(0, 0, 1)).x > 0);
  const q = front();
  orbit(q, 0, 10);
  assert.ok(new Vector3(0, 1, 0).dot(frame(q).back) > 0);
});

test('a drag turns 0.4 degrees a pixel about the target', () => {
  const p = front();
  orbit(p, 25, 0);
  near(frame(p).back.angleTo(new Vector3(0, 0, 1)) * (180 / Math.PI), 10, 1e-4);
  near(p.position.length(), 10);
});

test('free rotation rolls: horizontal then vertical then back does not end upright', () => {
  const p = front();
  orbit(p, 100, 0);
  orbit(p, 0, 100);
  orbit(p, -100, 0);
  orbit(p, 0, -100);
  assert.ok(p.up.angleTo(Y) > 0.01);
});

test('turning about a pivot keeps the pivot where it is on screen', () => {
  const p = front();
  const pivot = new Vector3(3, -2, 1);
  const cam = (q: Pose) => { const { right, up, back } = frame(q); const d = pivot.clone().sub(q.position); return [d.dot(right), d.dot(up), d.dot(back)]; };
  const before = cam(p);
  orbit(p, 30, -20, pivot);
  cam(p).forEach((v, i) => near(v, before[i]));
  orbitUpright(p, -40, 15, Y, pivot);
  cam(p).forEach((v, i) => near(v, before[i]));
});

test('rotating without roll keeps the vertical up and stops short of straight above', () => {
  const p = front();
  orbit(p, 60, 40);
  orbitUpright(p, 10, 0, Y);
  assert.deepEqual(p.up.toArray(), [0, 1, 0]);
  near(frame(p).right.y, 0);
  orbitUpright(p, 0, 1000, Y);
  assert.ok(frame(p).back.y > 0.9999 && frame(p).back.y < 1);
  // From the Top view (up along -Z) it turns without losing its way.
  const top: Pose = { position: new Vector3(0, 10, 0), target: new Vector3(), up: new Vector3(0, 0, -1) };
  orbitUpright(top, 20, -20, Y);
  assert.ok(top.position.toArray().every(Number.isFinite));
  near(top.position.length(), 10);
});

test('panning moves the scene with the pointer', () => {
  const p = front();
  const w = new Vector3(1, 1, 0);
  const a = screen(p, w);
  pan(p, 12, -5, 1);
  const b = screen(p, w);
  near(b.x - a.x, 12);
  near(b.y - a.y, -5);
});

test('zooming in perspective keeps the point under the cursor in its place', () => {
  const p = front();
  const at = new Vector3(2, 1, 0);
  const dir = at.clone().sub(p.position).normalize();
  dollyAt(p, 1.15, at);
  near(at.clone().sub(p.position).normalize().distanceTo(dir), 0);
  near(p.position.distanceTo(at), Math.hypot(2, 1, 10) / 1.15);
});

test('two fingers turned clockwise turn the view clockwise about the point between them', () => {
  const p = front();
  rollAt(p, 0.1, new Vector3());
  const s = screen(p, new Vector3(1, 0, 0));
  assert.ok(s.y > 0, 'a point right of the centre goes down');
});

test('mouse buttons follow the Onshape preset', () => {
  assert.equal(dragAction(2, {}), 'rotate');
  assert.equal(dragAction(2, { alt: true }), 'rotateUpright');
  assert.equal(dragAction(2, { ctrl: true }), 'pan');
  assert.equal(dragAction(2, { shift: true }), 'rotate');
  assert.equal(dragAction(1, {}), 'pan');
  assert.equal(dragAction(1, { shift: true }), 'zoom');
  assert.equal(dragAction(0, {}), 'rotate');
  assert.equal(dragAction(3, {}), null);
});

test('a wheel notch is one line; a touchpad is told by its first scroll', () => {
  const ev = (deltaY: number, deltaX = 0, deltaMode = 0, shiftKey = false) => ({ deltaY, deltaX, deltaMode, shiftKey });
  near(wheelLines(ev(-100)), 1);
  near(wheelLines(ev(-3, 0, 1)), 1);
  near(wheelLines(ev(0, 100, 0, true)), -1);
  const g = new ScrollGuess();
  assert.equal(g.note(0, ev(100)), false);
  assert.equal(g.note(0.05, ev(100)), false);
  assert.equal(g.note(1, ev(3)), true);
  assert.equal(g.note(1.02, ev(60)), true, 'fingers that sped up stay fingers');
  assert.equal(g.note(2, ev(0, 40)), true, 'sideways is a touchpad');
  assert.equal(g.note(3, ev(4.000244140625 * 3)), false, "macOS's notch multiple is a wheel");
  assert.equal(g.note(4, ev(-3, 0, 1)), false);
});
