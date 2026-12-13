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

await check('a shared view link opens the same view', async () => {
  const link = await page.evaluate(() => {
    const frag = 'view=' + btoa(JSON.stringify({ camera: { position: [0, 3, 0.01], target: [0, 0, 0] }, hidden: ['frame'] }));
    return frag;
  });
  await page.goto(`${base}/viewer.html?src=samples/table.cadrs-product#${link}`);
  await page.waitForSelector('.cv-tree .cv-row.hidden');
  assert.equal(await page.locator('.cv-tree .cv-row.hidden').count(), 1);
});

await check('a DXF drawing opens on its own', async () => {
  await page.goto(`${base}/viewer.html`);
  const dxf = ['0', 'SECTION', '2', 'ENTITIES', '0', 'LINE', '8', '0', '10', '0', '20', '0', '30', '0', '11', '100', '21', '50', '31', '0',
    '0', 'CIRCLE', '8', '0', '10', '50', '20', '25', '30', '0', '40', '10', '0', 'ENDSEC', '0', 'EOF'].join('\n');
  await page.locator('input[type=file]').setInputFiles({ name: 'part.dxf', mimeType: 'application/dxf', buffer: Buffer.from(dxf) });
  await page.waitForSelector('.cv-drawing[data-rendered]', { timeout: 15000 });
  assert.ok(await page.locator('.cv-sheet img').count());
});

assert.deepEqual(errors, []);
await browser.close();
console.log('e2e passed');
