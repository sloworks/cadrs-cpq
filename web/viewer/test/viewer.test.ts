import { test } from 'node:test';
import assert from 'node:assert/strict';
import { zipSync, strToU8 } from 'fflate';
import { Vector3 } from 'three';
import {
  bomCsv, checkManifest, combinationLabel, decodeView, encodeView, FormatError, modelPath, normaliseBom,
  type Manifest,
} from '../src/format';
import { angleAt, circleThrough, edgeChain, explodeMotions, explodeOffsets, fitCircle } from '../src/geometry';
import { ZipSource } from '../src/source';
import { Product } from '../src/product';

const manifest: Manifest = {
  format: 'cadrs-product', version: 1, name: 'Table',
  inputs: [
    { id: 'top', name: 'Top', type: 'list', options: [{ id: 'oak', name: 'Oak' }, { id: 'glass', name: 'Glass', label: { en: 'Clear glass' } }] },
    { id: 'len', name: 'Length', type: 'value', unit: 'mm' },
    { id: 'shelf', name: 'Shelf', type: 'checkbox' },
  ],
  combinations: [
    { key: 'c001', values: { top: 'glass', len: 1200, shelf: false }, model: 'combinations/c001.glb',
      bom: [{ name: 'Top', part_number: 'T-1', material: 'Glass', mass: 9.51234 }, { name: 'Leg', quantity: 4 }] },
    { key: 'big', label: 'Big one', values: { top: 'oak', len: 2400, shelf: true } },
  ],
};

test('manifest checks refuse other formats and newer versions', () => {
  assert.throws(() => checkManifest({ ...manifest, format: 'x' }), FormatError);
  assert.throws(() => checkManifest({ ...manifest, version: 2 }), /version 2/);
  assert.throws(() => checkManifest({ ...manifest, combinations: [] }), /no pre-built/);
  assert.equal(checkManifest(manifest).name, 'Table');
});

test('configuration labels come from the label or the input values', () => {
  assert.equal(combinationLabel(manifest, manifest.combinations![0]), 'Top Clear glass, Length 1200 mm, Shelf off');
  assert.equal(combinationLabel(manifest, manifest.combinations![1]), 'Big one');
});

test('model path follows CADrs and the CPQ folder layout', () => {
  assert.equal(modelPath(manifest.combinations![0]), 'combinations/c001.glb');
  assert.equal(modelPath(manifest.combinations![1]), 'combinations/big/model.glb');
});

test('inline CADrs BOM rows normalise and export as CSV', () => {
  const bom = normaliseBom(manifest.combinations![0], null);
  assert.deepEqual(bom.columns, ['Quantity', 'Name', 'Part number', 'Material', 'Mass (kg)']);
  assert.equal(bom.rows[0].cells['Mass (kg)'], 9.512);
  assert.equal(bom.rows[1].quantity, 4);
  assert.equal(bom.rows[1].name, 'Leg');
  assert.equal(bomCsv(bom).split('\r\n')[1], '1,Top,T-1,Glass,9.512');
});

test('get_bom shaped bom.json keeps its columns and part links', () => {
  const bom = normaliseBom(manifest.combinations![1], {
    properties: { 'Part number': 'TBL' },
    columns: ['Quantity', 'Part number', 'Description'],
    rows: [{ quantity: 4, cells: { 'Part number': 'LEG', Description: 'Leg, "steel"' }, parts: ['leg-1', 'leg-2'] }],
    parts: { 'leg-1': { name: 'Leg 1' } },
  });
  assert.deepEqual(bom.columns, ['Quantity', 'Part number', 'Description']);
  assert.deepEqual(bom.rows[0].parts, ['leg-1', 'leg-2']);
  assert.equal(bom.parts['leg-1'].name, 'Leg 1');
  assert.match(bomCsv(bom), /4,LEG,"Leg, ""steel"""/);
});

test('views round-trip through the link fragment', () => {
  const v = { name: 'Ä', camera: { position: [1, 2, 3] as [number, number, number], target: [0, 0, 0] as [number, number, number] }, explode: 0.5, hidden: ['a'] };
  assert.deepEqual(decodeView(encodeView(v)), v);
  assert.equal(decodeView('nonsense!'), null);
});

test('a zipped package opens, also with a folder around it', async () => {
  const files = {
    'table/product.json': strToU8(JSON.stringify(manifest)),
    'table/combinations/c001.glb': new Uint8Array([1, 2, 3]),
    'table/drawings/Assembly.pdf': new Uint8Array([4]),
  };
  const product = await Product.open(new ZipSource('table.cadrs-product', zipSync(files)));
  assert.equal(product.configurations.length, 2);
  assert.deepEqual([...(await product.model('c001'))], [1, 2, 3]);
  assert.deepEqual(product.drawings().map((d) => d.name), ['Assembly']);
  await assert.rejects(product.model('big'), /no model/);
  assert.throws(() => new ZipSource('x', new Uint8Array([1, 2, 3])), /not a ZIP/);
});

test('auto explode moves parts away from the centre; steps run in order', () => {
  const parts = [{ id: 'a', center: new Vector3(1, 0, 0) }, { id: 'b', center: new Vector3(0, 0, 0) }];
  const auto = explodeOffsets(parts, new Vector3(), [], 0.5);
  assert.ok(Math.abs(auto.get('a')!.x - 0.3) < 1e-12);
  assert.deepEqual(auto.get('b')!.toArray(), [0, 0, 0]);
  const steps = [{ parts: ['a'], direction: [0, 2, 0] as [number, number, number], distance: 1 }, { parts: ['a', 'b'], direction: [1, 0, 0] as [number, number, number], distance: 2 }];
  const half = explodeOffsets(parts, new Vector3(), steps, 0.5);
  assert.deepEqual(half.get('a')!.toArray(), [0, 1, 0]);
  assert.deepEqual(half.get('b')!.toArray(), [0, 0, 0]);
  const all = explodeOffsets(parts, new Vector3(), steps, 1);
  assert.deepEqual(all.get('a')!.toArray(), [2, 1, 0]);
});

test('a turn step turns its parts about its axis, and a later move goes on from there', () => {
  const parts = [{ id: 'a', center: new Vector3(1, 0, 0) }];
  const steps = [
    { parts: ['a'], rotate: { point: [0, 0, 0] as [number, number, number], axis: [0, 0, 1] as [number, number, number], angle: Math.PI / 2 } },
    { parts: ['a'], direction: [1, 0, 0] as [number, number, number], distance: 2 },
  ];
  const half = explodeMotions(parts, new Vector3(), steps, 0.5).get('a')!;
  const p = new Vector3(1, 0, 0).applyMatrix4(half);
  assert.ok(p.distanceTo(new Vector3(0, 1, 0)) < 1e-12, p.toArray().join());
  const all = new Vector3(1, 0, 0).applyMatrix4(explodeMotions(parts, new Vector3(), steps, 1).get('a')!);
  assert.ok(all.distanceTo(new Vector3(2, 1, 0)) < 1e-12, all.toArray().join());
});

/** Segments of a polygon approximating a circle, as edge line pairs. */
function circleSegments(r: number, n: number, z = 0): number[] {
  const out: number[] = [];
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2, b = ((i + 1) / n) * Math.PI * 2;
    out.push(r * Math.cos(a), r * Math.sin(a), z, r * Math.cos(b), r * Math.sin(b), z);
  }
  return out;
}

test('an edge chain follows a tessellated hole and gives its diameter', () => {
  const pos = [...circleSegments(0.025, 48), 0, 0, 1, 1, 0, 1];
  const chain = edgeChain(pos, 5);
  assert.equal(chain.closed, true);
  assert.equal(chain.points.length, 48);
  const c = fitCircle(chain.points)!;
  assert.ok(Math.abs(c.radius - 0.025) < 1e-9);
  assert.ok(c.center.length() < 1e-9);
});

test('an edge chain stops at a corner', () => {
  // A square: each side is one chain; two collinear segments make one side.
  const pos = [0, 0, 0, 0.5, 0, 0, 0.5, 0, 0, 1, 0, 0, 1, 0, 0, 1, 1, 0, 1, 1, 0, 0, 1, 0, 0, 1, 0, 0, 0, 0];
  const chain = edgeChain(pos, 0);
  assert.equal(chain.closed, false);
  assert.ok(Math.abs(chain.length - 1) < 1e-12);
  assert.equal(fitCircle(chain.points), null);
});

test('circle through three points and angles', () => {
  const c = circleThrough(new Vector3(1, 0, 0), new Vector3(0, 1, 0), new Vector3(-1, 0, 0))!;
  assert.ok(Math.abs(c.radius - 1) < 1e-12);
  assert.equal(circleThrough(new Vector3(), new Vector3(1, 0, 0), new Vector3(2, 0, 0)), null);
  assert.ok(Math.abs(angleAt(new Vector3(1, 0, 0), new Vector3(), new Vector3(0, 1, 0)) - 90) < 1e-9);
});

test('the viewer imports nothing from the CPQ', async () => {
  const { readdirSync, readFileSync } = await import('node:fs');
  const { dirname, join, normalize } = await import('node:path');
  // Run from web/ (npm test); the bundled test has no source path of its own.
  for (const f of readdirSync('viewer/src', { recursive: true }) as string[]) {
    if (!f.endsWith('.ts')) continue;
    const text = readFileSync(`viewer/src/${f}`, 'utf8');
    for (const m of text.matchAll(/from '([^']+)'/g)) {
      assert.ok(!m[1].startsWith('.') || !normalize(join(dirname(f), m[1])).startsWith('..'), `${f} imports ${m[1]}`);
    }
  }
});

const DXF = [
  '0', 'SECTION', '2', 'BLOCKS',
  '0', 'BLOCK', '2', 'BOLT', '10', '0', '20', '0', '30', '0',
  '0', 'CIRCLE', '8', '0', '10', '0', '20', '0', '30', '0', '40', '2',
  '0', 'ENDBLK',
  '0', 'ENDSEC',
  '0', 'SECTION', '2', 'ENTITIES',
  '0', 'LINE', '8', '0', '62', '1', '10', '0', '20', '0', '30', '0', '11', '100', '21', '0', '31', '0',
  '0', 'ARC', '8', '0', '10', '50', '20', '0', '30', '0', '40', '10', '50', '0', '51', '180',
  '0', 'LWPOLYLINE', '8', '0', '90', '2', '70', '0', '10', '0', '20', '20', '42', '1', '10', '20', '20', '20',
  '0', 'TEXT', '8', '0', '10', '5', '20', '40', '30', '0', '40', '3.5', '1', 'Table <A>',
  '0', 'MTEXT', '8', '0', '10', '5', '20', '60', '30', '0', '40', '2.5', '71', '1', '1', '{\\fArial;Ø50}\\PSecond',
  '0', 'INSERT', '8', '0', '2', 'BOLT', '10', '80', '20', '30', '30', '0',
  '0', 'ENDSEC', '0', 'EOF',
].join('\n');

test('DXF drawings become SVG with their lines, arcs, text and blocks', async () => {
  const { dxfToSvg, mtextLines } = await import('../src/dxf');
  const svg = dxfToSvg(DXF);
  assert.match(svg, /<line x1="0" y1="0" x2="100" y2="0" stroke="#ff0000"/);
  assert.match(svg, /<path d="M60 0A10 10 0 0 1 40 0"/);
  assert.match(svg, /A10 10 0 0 1 20 20/, 'bulge 1 is a half circle');
  assert.match(svg, /Table &lt;A&gt;/);
  assert.match(svg, /<g transform="matrix\(1 0 0 1 80 30\)"><circle cx="0" cy="0" r="2"/);
  assert.match(svg, /viewBox="-[\d.]+ -[\d.]+ [\d.]+ [\d.]+" width="[\d.]+mm"/);
  assert.deepEqual(mtextLines('{\\fArial;Ø50}\\PSecond %%c10'), ['Ø50', 'Second Ø10']);
  assert.throws(() => dxfToSvg('0\nSECTION\n2\nENTITIES\n0\nENDSEC\n0\nEOF'), /nothing to draw/);
});

test('dimetric view matches CADrs: X and Y foreshortened alike (0.75), Z 0.935', async () => {
  const { DIMETRIC_BACK } = await import('../src/geometry');
  const d = new Vector3(...DIMETRIC_BACK);
  assert.ok(Math.abs(d.length() - 1) < 1e-9);
  // GLB X, -Z, Y are CADrs X, Y, Z; foreshortening of an axis a is sqrt(1 - (a·d)^2).
  const fs = (a: Vector3) => Math.sqrt(1 - a.dot(d) ** 2);
  assert.ok(Math.abs(fs(new Vector3(1, 0, 0)) - 0.75) < 1e-3);
  assert.ok(Math.abs(fs(new Vector3(0, 0, -1)) - 0.75) < 1e-3);
  assert.ok(Math.abs(fs(new Vector3(0, 1, 0)) - 0.935) < 1e-3);
});

test('frameBox fits every corner inside the margin and touches it', async () => {
  const { DIMETRIC_BACK, frameBox } = await import('../src/geometry');
  const { Box3, OrthographicCamera, PerspectiveCamera } = await import('three');
  const box = new Box3(new Vector3(-0.9, 0, -0.4), new Vector3(0.9, 0.75, 0.4)).translate(new Vector3(3, 1, -2));
  const back = new Vector3(...DIMETRIC_BACK), up = new Vector3(0, 1, 0), aspect = 1.5, margin = 0.05;
  for (const fov of [undefined, 35]) {
    const f = frameBox(box, back, up, aspect, margin, fov);
    const cam = fov === undefined
      ? new OrthographicCamera((-f.height * aspect) / 2, (f.height * aspect) / 2, f.height / 2, -f.height / 2, 0.01, 100)
      : new PerspectiveCamera(fov, aspect, 0.01, 100);
    cam.up.copy(up);
    cam.position.copy(f.position);
    cam.lookAt(f.target);
    cam.updateMatrixWorld();
    cam.updateProjectionMatrix();
    let maxX = 0, maxY = 0, minX = 1, maxXs = -1;
    for (let i = 0; i < 8; i++) {
      const p = new Vector3(i & 1 ? box.max.x : box.min.x, i & 2 ? box.max.y : box.min.y, i & 4 ? box.max.z : box.min.z).project(cam);
      maxX = Math.max(maxX, Math.abs(p.x));
      maxY = Math.max(maxY, Math.abs(p.y));
      minX = Math.min(minX, p.x);
      maxXs = Math.max(maxXs, p.x);
    }
    const edge = 1 - 2 * margin;
    assert.ok(maxX <= edge + 1e-9 && maxY <= edge + 1e-9, `${fov}: inside`);
    assert.ok(Math.max(maxX, maxY) > edge - 1e-6, `${fov}: tight`);
    if (fov === undefined) assert.ok(Math.abs(minX + maxXs) < 1e-9, 'centred');
  }
});
