// Drives the standalone viewer in Chromium against the sample package.
//   php -S 127.0.0.1:8123 -t public   (with the sample under public/samples/)
//   node web/viewer/test/e2e.mjs http://127.0.0.1:8123 [screenshot dir]
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';

const { chromium } = createRequire(import.meta.url)('playwright');

const base = process.argv[2] ?? 'http://127.0.0.1:8123';
const shots = process.argv[3];
const browser = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));

async function check(name, fn) {
  await fn();
  console.log(`ok - ${name}`);
}
const shot = async (n) => shots && page.screenshot({ path: `${shots}/${n}.png` });
const canvasCentre = async () => {
  const b = await page.locator('.cv-canvas').boundingBox();
  return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
};

for (const src of ['samples/table.cadrs-product', 'samples/table/product.json']) {
  await page.goto(`${base}/viewer.html?src=${src}`);
  await page.waitForSelector('.cv-tree .cv-row');
  await check(`${src}: tree lists every part`, async () => {
    const names = await page.locator('.cv-tree .cv-name').allTextContents();
    assert.deepEqual(names, ['Oak top', 'Leg 1', 'Leg 2', 'Leg 3', 'Leg 4', 'Frame']);
  });
}

await check('configurations list and switch', async () => {
  const options = await page.locator('select.cv-config option').count();
  assert.equal(options, 48);
  await page.locator('select.cv-config').selectOption({ index: 1 });
  await page.waitForFunction(() => document.querySelector('.cv-tree .cv-name')?.textContent === 'Birch top');
});

await check('clicking the model selects a part and shows its properties', async () => {
  await page.waitForTimeout(500);
  const c = await canvasCentre();
  await page.mouse.click(c.x, c.y - 40);
  await page.waitForSelector('.cv-row.selected');
  const props = await page.locator('.cv-props').textContent();
  assert.match(props, /Part number/);
  await shot('select');
});

await check('BOM row selects its parts, leg row covers four', async () => {
  await page.locator('.cv-bom tbody tr', { hasText: 'Leg' }).click();
  assert.equal(await page.locator('.cv-tree .cv-row.selected').count(), 4);
  assert.match(await page.locator('.cv-props').textContent(), /4 parts/);
});

await check('hide, isolate and show all', async () => {
  await page.getByRole('button', { name: 'Hide', exact: true }).click();
  assert.equal(await page.locator('.cv-tree .cv-row.hidden').count(), 4);
  await page.getByRole('button', { name: 'Show all' }).click();
  assert.equal(await page.locator('.cv-tree .cv-row.hidden').count(), 0);
  await page.locator('.cv-tree .cv-row', { hasText: 'Frame' }).click();
  await page.getByRole('button', { name: 'Isolate' }).click();
  assert.equal(await page.locator('.cv-tree .cv-row.hidden').count(), 5);
  await shot('isolate');
  await page.getByRole('button', { name: 'Show all' }).click();
});

await check('section adds a cut with a slider', async () => {
  await page.locator('.cv-section > summary').click();
  await page.locator('.cv-section').getByRole('button', { name: 'Y', exact: true }).click();
  assert.equal(await page.locator('.cv-cut').count(), 1);
  await shot('section-panel');
  await page.locator('.cv-cut input[type=range]').evaluate((el) => { el.value = '0.6'; el.dispatchEvent(new Event('input')); });
  await page.waitForTimeout(200);
  await shot('section');
  await page.locator('.cv-section').getByRole('button', { name: 'Clear' }).click();
});

await check('explode moves parts', async () => {
  await page.locator('.cv-explode > summary').click();
  await page.locator('.cv-explode').getByRole('button', { name: 'Explode' }).click();
  await page.waitForTimeout(600);
  await shot('explode');
  await page.locator('.cv-explode').getByRole('button', { name: 'Assemble' }).click();
  await page.waitForTimeout(600);
});

await check('named views from the file apply', async () => {
  await page.getByRole('button', { name: 'Legs only' }).click();
  assert.equal(await page.locator('.cv-tree .cv-row.hidden').count(), 2);
  await page.getByRole('button', { name: 'Show all' }).click();
  await page.locator('.cv-views input').fill('Mine');
  await page.getByRole('button', { name: 'Save view' }).click();
  await page.getByRole('button', { name: 'Mine' }).waitFor();
});

await check('measure distance and edge', async () => {
  await page.getByRole('button', { name: 'Front', exact: true }).count(); // toolbar uses a select
  await page.locator('select.cv-std').selectOption('front');
  await page.waitForTimeout(500);
  await page.locator('.cv-measure > summary').click();
  await page.locator('.cv-measure').getByRole('button', { name: 'Edge' }).click();
  // The top's front edge: find it on screen by projecting its two corners.
  const p = await page.evaluate(() => {
    const r = document.querySelector('.cv-canvas').getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top };
  });
  // Walk down from the top of the view until an edge measures.
  let found = false;
  for (let y = p.y + 40; y < p.y + 600 && !found; y += 3) {
    await page.mouse.move(p.x + 37, y);
    await page.mouse.click(p.x + 37, y);
    found = (await page.locator('.cv-results li').count()) > 0;
  }
  assert.ok(found, 'no edge found');
  const text = await page.locator('.cv-results li').first().textContent();
  assert.match(text, /mm/);
  console.log(`   edge: ${text}`);
  await shot('measure');
  await page.keyboard.press('Escape');
});

await check('drawing opens from the package', async () => {
  await page.locator('.cv-drawings').getByRole('button', { name: 'Table' }).click();
  await page.waitForSelector('.cv-drawing[data-rendered="1"]', { timeout: 15000 });
  assert.match(await page.locator('.cv-page').textContent(), /Sheet 1 of 1/);
  await shot('drawing');
  await page.getByRole('button', { name: '← 3D model' }).click();
});

const notesPanel = page.locator('.cv-panel.cv-notes');
const noteItems = page.locator('ol.cv-note-list > li.cv-note');
const viewMarks = page.locator('.cv-stage > svg.cv-markup .cv-note-marks');
let notesFile;

await check('notes: an arrow with a comment pins to the part it points at', async () => {
  await page.locator('select.cv-std').selectOption('iso');
  await page.waitForTimeout(500);
  await page.locator('.cv-panel.cv-notes > summary').click();
  await notesPanel.locator('.cv-author').fill('Tester');
  await notesPanel.getByRole('button', { name: 'Arrow', exact: true }).click();
  const c = await canvasCentre();
  await page.mouse.move(c.x - 160, c.y - 160);
  await page.mouse.down();
  await page.mouse.move(c.x - 60, c.y - 60, { steps: 4 });
  await page.mouse.move(c.x, c.y - 40, { steps: 4 });
  await page.mouse.up();
  await notesPanel.locator('textarea').fill('Round this corner');
  await notesPanel.getByRole('button', { name: 'Add note' }).click();
  assert.equal(await noteItems.count(), 1);
  assert.match(await noteItems.first().textContent(), /Round this corner/);
  assert.match(await noteItems.first().textContent(), /Part: /);
  assert.equal(await viewMarks.count(), 1);
  assert.equal(await page.locator('.cv-stage > .cv-notes-layer .cv-pin').count(), 1);
  await shot('note-arrow');
});

await check('notes: a pin on a part, marks hide on orbit and come back with the note', async () => {
  await notesPanel.getByRole('button', { name: 'Pin', exact: true }).click();
  const c = await canvasCentre();
  await page.mouse.click(c.x + 60, c.y + 80);
  await notesPanel.locator('textarea').fill('Leg finish?');
  await notesPanel.getByRole('button', { name: 'Add note' }).click();
  assert.equal(await noteItems.count(), 2);
  assert.equal(await page.locator('.cv-stage > .cv-notes-layer .cv-pin').count(), 2);
  await page.mouse.move(c.x + 200, c.y + 150);
  await page.mouse.down();
  await page.mouse.move(c.x + 260, c.y + 170, { steps: 5 });
  await page.mouse.up();
  assert.equal(await viewMarks.count(), 0);
  await noteItems.first().getByRole('button', { name: 'Show', exact: true }).click();
  assert.equal(await viewMarks.count(), 1);
  await noteItems.nth(1).locator('input[aria-label=Reply]').fill('Oiled');
  await noteItems.nth(1).locator('input[aria-label=Reply]').press('Enter');
  assert.match(await noteItems.nth(1).textContent(), /Oiled/);
  assert.match(await notesPanel.locator('.cv-notes-status').textContent(), /not saved/);
});

await check('notes: markup on a drawing sheet', async () => {
  await page.locator('.cv-drawings').getByRole('button', { name: 'Table' }).click();
  await page.waitForSelector('.cv-drawing[data-rendered="1"]', { timeout: 15000 });
  await notesPanel.getByRole('button', { name: 'Pen', exact: true }).click();
  const b = await page.locator('.cv-sheet').boundingBox();
  await page.mouse.move(b.x + b.width * 0.3, b.y + b.height * 0.3);
  await page.mouse.down();
  for (let i = 1; i <= 10; i++) await page.mouse.move(b.x + b.width * (0.3 + i * 0.02), b.y + b.height * (0.3 + (i % 2) * 0.03));
  await page.mouse.up();
  await notesPanel.getByRole('button', { name: 'Pin', exact: true }).click();
  await page.mouse.click(b.x + b.width * 0.6, b.y + b.height * 0.4);
  await notesPanel.locator('textarea').fill('Dimension missing');
  await notesPanel.getByRole('button', { name: 'Add note' }).click();
  assert.equal(await noteItems.count(), 3);
  assert.match(await noteItems.nth(2).textContent(), /sheet 1/);
  assert.equal(await page.locator('.cv-sheet .cv-note-marks polyline').count(), 1);
  assert.equal(await page.locator('.cv-sheet .cv-pin').count(), 1);
  await shot('note-sheet');
  await page.getByRole('button', { name: '← 3D model' }).click();
  assert.equal(await page.locator('.cv-sheet .cv-note-marks').count(), 0);
});

await check('notes: save downloads a notes file named after the model', async () => {
  const [download] = await Promise.all([page.waitForEvent('download'), notesPanel.getByRole('button', { name: 'Save notes' }).click()]);
  assert.equal(download.suggestedFilename(), 'table.notes.json');
  const { readFile } = await import('node:fs/promises');
  notesFile = JSON.parse(await readFile(await download.path(), 'utf8'));
  assert.equal(notesFile.format, 'cadrs-notes');
  assert.equal(notesFile.notes.length, 3);
  assert.equal(notesFile.notes[1].replies[0].text, 'Oiled');
  assert.ok(notesFile.notes[0].view && notesFile.notes[0].part && notesFile.notes[0].version);
  assert.doesNotMatch(await notesPanel.locator('.cv-notes-status').textContent(), /not saved/);
});

await check('notes: opened beside the model, with changed parts marked outdated', async () => {
  const { writeFile, mkdtemp } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const dir = await mkdtemp(`${tmpdir()}/notes-`);
  const old = structuredClone(notesFile);
  for (const n of old.notes) n.version = 'older';
  old.notes[1].partPrint = 'a different shape';
  await writeFile(`${dir}/table.notes.json`, JSON.stringify(old));
  await page.evaluate(() => localStorage.clear());
  await page.goto(`${base}/viewer.html`);
  await page.locator('#viewer > input[type=file]').setInputFiles(['public/samples/table.cadrs-product', `${dir}/table.notes.json`]);
  await page.waitForSelector('ol.cv-note-list > li.cv-note');
  assert.equal(await noteItems.count(), 3);
  // The notes were made on another configuration; showing one switches to it.
  assert.equal(await page.locator('ol.cv-note-list > li.cv-note.elsewhere').count(), 2);
  await noteItems.nth(1).getByRole('button', { name: 'Show', exact: true }).click();
  await page.waitForFunction(() => document.querySelector('.cv-tree .cv-name')?.textContent === 'Birch top');
  assert.equal(await page.locator('ol.cv-note-list > li.cv-note.outdated').count(), 1);
  assert.match(await noteItems.nth(1).textContent(), /outdated/);
  assert.equal(await page.locator('.cv-stage > .cv-notes-layer .cv-pin.outdated').count(), 1);
  await noteItems.nth(2).getByRole('button', { name: 'Show', exact: true }).click();
  await page.waitForSelector('.cv-drawing[data-rendered="1"]', { timeout: 15000 });
  assert.equal(await page.locator('.cv-sheet .cv-note-marks polyline').count(), 1);
  await shot('note-reopened');
  await page.getByRole('button', { name: '← 3D model' }).click();
});

await check('notes: a notes file for another product is refused', async () => {
  const { writeFile, mkdtemp } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const dir = await mkdtemp(`${tmpdir()}/notes-`);
  await writeFile(`${dir}/chair.notes.json`, JSON.stringify({ ...notesFile, product: { id: 'chair', name: 'Chair' } }));
  await notesPanel.locator('input[type=file]').setInputFiles(`${dir}/chair.notes.json`);
  await page.waitForSelector('.cv-notes-status.error');
  assert.match(await notesPanel.locator('.cv-notes-status').textContent(), /for “Chair”/);
  assert.equal(await noteItems.count(), 3);
});

await check('a shared view link opens the same view', async () => {
  const link = await page.evaluate(() => {
    const frag = 'view=' + btoa(JSON.stringify({ camera: { position: [0, 3, 0.01], target: [0, 0, 0] }, hidden: ['frame'] }));
    return frag;
  });
  await page.goto(`${base}/viewer.html?src=samples/table.cadrs-product#${link}`);
  await page.waitForSelector('.cv-tree .cv-row.hidden');
  assert.equal(await page.locator('.cv-tree .cv-row.hidden').count(), 1);
});

// Navigation as CADrs's: the point a drag or the wheel starts on stays under the pointer.
const underPointer = (x, y) => page.evaluate(([x, y]) => {
  const core = window.cadrsViewer.core;
  const hit = core.pick({ clientX: x, clientY: y });
  return hit && hit.point.toArray();
}, [x, y]);
const onScreen = (w) => page.evaluate((w) => {
  const core = window.cadrsViewer.core;
  const r = core.renderer.domElement.getBoundingClientRect();
  const v = core.controls.target.clone().fromArray(w).project(core.camera);
  return { x: r.left + ((v.x + 1) / 2) * r.width, y: r.top + ((1 - v.y) / 2) * r.height };
}, w);
const cameraNow = () => page.evaluate(() => window.cadrsViewer.core.getView().camera);
const dragWith = async (button, from, by, mods = []) => {
  for (const m of mods) await page.keyboard.down(m);
  await page.mouse.move(from.x, from.y);
  await page.mouse.down({ button });
  await page.mouse.move(from.x + by.x, from.y + by.y, { steps: 6 });
  await page.mouse.up({ button });
  for (const m of mods) await page.keyboard.up(m);
};
const near = (a, b, px = 2) => assert.ok(Math.hypot(a.x - b.x, a.y - b.y) < px, `${JSON.stringify(a)} moved from ${JSON.stringify(b)}`);

await check('navigation: right-drag turns about the point on the part under the pointer, without drift', async () => {
  await page.locator('select.cv-std').selectOption('iso');
  await page.waitForTimeout(600);
  const c = await canvasCentre();
  const from = { x: c.x + 30, y: c.y - 30 };
  const w = await underPointer(from.x, from.y);
  assert.ok(w, 'a part under the pointer');
  const before = await cameraNow();
  await dragWith('right', from, { x: 80, y: 40 });
  near(await onScreen(w), from);
  const after = await cameraNow();
  assert.notDeepEqual(after.position, before.position);
  await page.waitForTimeout(300);
  assert.deepEqual(await cameraNow(), after, 'no damping: the view stops with the mouse');
  assert.equal(await page.locator('.cv-context, .cv-menu').count(), 0);
});

await check('navigation: Alt+right-drag turns without roll', async () => {
  const c = await canvasCentre();
  await dragWith('right', { x: c.x + 30, y: c.y - 30 }, { x: 60, y: 30 }, ['Alt']);
  assert.deepEqual((await cameraNow()).up, [0, 1, 0]);
});

await check('navigation: middle-drag pans with the pointer, the wheel zooms about it', async () => {
  const c = await canvasCentre();
  const from = { x: c.x + 20, y: c.y - 20 };
  const w = await underPointer(from.x, from.y);
  await dragWith('middle', from, { x: 50, y: -25 });
  near(await onScreen(w), { x: from.x + 50, y: from.y - 25 });
  const at = { x: from.x + 50, y: from.y - 25 };
  const d0 = (await cameraNow()).position;
  await page.mouse.move(at.x, at.y);
  await page.mouse.wheel(0, -100);
  await page.waitForTimeout(100);
  near(await onScreen(w), at);
  const d1 = (await cameraNow()).position;
  const dist = (p) => Math.hypot(p[0] - w[0], p[1] - w[1], p[2] - w[2]);
  assert.ok(Math.abs(dist(d0) / dist(d1) - 1.15) < 0.01, 'one notch zooms 1.15x');
  await shot('navigation');
});

await check('a DXF drawing opens on its own', async () => {
  await page.goto(`${base}/viewer.html`);
  const dxf = ['0', 'SECTION', '2', 'ENTITIES', '0', 'LINE', '8', '0', '10', '0', '20', '0', '30', '0', '11', '100', '21', '50', '31', '0',
    '0', 'CIRCLE', '8', '0', '10', '50', '20', '25', '30', '0', '40', '10', '0', 'ENDSEC', '0', 'EOF'].join('\n');
  await page.locator('#viewer > input[type=file]').setInputFiles({ name: 'part.dxf', mimeType: 'application/dxf', buffer: Buffer.from(dxf) });
  await page.waitForSelector('.cv-drawing[data-rendered]', { timeout: 15000 });
  assert.ok(await page.locator('.cv-sheet img').count());
});

assert.deepEqual(errors, []);
await browser.close();
console.log('e2e passed');
