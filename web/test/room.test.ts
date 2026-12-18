import { test } from 'node:test';
import assert from 'node:assert/strict';
import { corners, fits, free, inside, nearestFit, overlaps, rectangleRoom, type Point } from '../src/room-layout';

const L: Point[] = [[0, 0], [6, 0], [6, 3], [3, 3], [3, 8], [0, 8]];

test('the rectangle preset clamps to whole metres and puts walls on the back and left edges', () => {
  const r = rectangleRoom(2.4, 25, '#ffffff', '#000000');
  assert.deepEqual(r.shape, { kind: 'rectangle', width: 3, length: 20 });
  assert.deepEqual(r.outline, [[0, 0], [3, 0], [3, 20], [0, 20]]);
  assert.deepEqual(r.walls.map((w) => [r.outline[w.from], r.outline[w.to]]), [[[0, 20], [0, 0]], [[0, 0], [3, 0]]]);
});

test('corners turn counter-clockwise seen from above', () => {
  const c = corners({ halfX: 1, halfZ: 0.5 }, 0, 0, 90).map(([x, z]) => [Math.round(x * 1e9) / 1e9 + 0, Math.round(z * 1e9) / 1e9 + 0]);
  // The product's +x end (corners 1 and 2) points to -z after a quarter turn.
  assert.deepEqual(c[1], [-0.5, -1]);
  assert.deepEqual(c[2], [0.5, -1]);
});

test('inside counts edges as inside', () => {
  assert.ok(inside([0, 4], L));
  assert.ok(inside([1, 1], L));
  assert.ok(!inside([5, 5], L));
});

test('a footprint fits a rectangle up to the walls, not across them', () => {
  const room = rectangleRoom(5, 8, '', '').outline;
  const f = { halfX: 0.9, halfZ: 0.45 };
  assert.ok(fits(corners(f, 0.9, 0.45, 0), room));
  assert.ok(!fits(corners(f, 0.8, 0.45, 0), room));
  assert.ok(!fits(corners(f, 0.9, 0.45, 30), room));
});

test('the inside corner of an L is caught even with all footprint corners on the floor', () => {
  const box: Point[] = [[3, 1.6], [4.4, 3], [3, 4.4], [1.6, 3]];
  assert.ok(box.every((p) => inside(p, L)));
  assert.ok(!fits(box, L));
  const ok: Point[] = [[0.5, 0.5], [5.5, 0.5], [5.5, 2.5], [0.5, 2.5]];
  assert.ok(fits(ok, L));
});

test('nearestFit slides a footprint back inside', () => {
  const room = rectangleRoom(5, 8, '', '').outline;
  const f = { halfX: 0.9, halfZ: 0.45 };
  const p = nearestFit(f, -1, 4, 0, room)!;
  assert.ok(fits(corners(f, p[0], p[1], 0), room));
  assert.ok(Math.abs(p[0] - 0.9) < 0.1);
  assert.equal(nearestFit({ halfX: 4, halfZ: 4 }, 1, 1, 0, room), null);
});

test('footprints overlap with area, not when they only touch', () => {
  const f = { halfX: 0.5, halfZ: 0.5 };
  assert.ok(overlaps(corners(f, 1, 1, 0), corners(f, 1.9, 1, 0)));
  assert.ok(!overlaps(corners(f, 1, 1, 0), corners(f, 2, 1, 0)));
  // Turned 45°, the second box's corner reaches 0.707 from its centre.
  assert.ok(overlaps(corners(f, 1, 1, 0), corners(f, 2.2, 1, 45)));
  assert.ok(!overlaps(corners(f, 1, 1, 0), corners(f, 2.3, 1, 45)));
});

test('nearestFit keeps clear of other products', () => {
  const room = rectangleRoom(3, 5, '', '').outline;
  const f = { halfX: 0.5, halfZ: 0.5 };
  const other = corners(f, 1.5, 2.5, 0);
  assert.ok(!free(corners(f, 1.5, 2.5, 0), room, [other]));
  const p = nearestFit(f, 1.5, 2.5, 0, room, [other])!;
  assert.ok(free(corners(f, p[0], p[1], 0), room, [other]));
});
