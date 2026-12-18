import { api, ApiError, sameValues, type Catalog, type CheckResult, type Input, type ProductConfig, type Values } from './api';
import { chooseLanguage, day, languageSwitch, t, useLanguage } from './i18n';
import { RoomView } from './room';
import { RECTANGLE_LIMITS, rectangleRoom } from './room-layout';
import { Viewer } from './viewer';

const root = document.getElementById('cpq')!;
const params = new URLSearchParams(location.search);
// A page's data-product pins one product; otherwise ?product= or the first published one, with a switch.
const pinned = root.dataset.product;
// Also sets <html lang>, which the viewer reads its language from.
const lang = useLanguage(chooseLanguage(root.dataset.lang ?? document.documentElement.lang));

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Record<string, string> = {}, ...kids: (Node | string)[]) => {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  e.append(...kids);
  return e;
};

function money(minor: number, currency: string): string {
  const f = new Intl.NumberFormat(lang, { style: 'currency', currency });
  return f.format(minor / 10 ** (f.resolvedOptions().maximumFractionDigits ?? 2));
}

/** The server's unit as the page's language writes it. */
const unit = (u: string) => (u === 'deg' ? t('unit.deg') : u);

async function start(): Promise<void> {
  const catalog = pinned ? { categories: [], products: [] } : await api.products(lang).catch(() => ({ categories: [], products: [] }));
  const productId = pinned ?? params.get('product') ?? catalog.categories[0]?.products[0] ?? catalog.products[0]?.id ?? 'table-basic';
  const cfg = await api.product(productId, lang);
  document.title = cfg.product.name;
  const values: Values = {};
  for (const i of cfg.inputs) values[i.id] = i.default ?? (i.type === 'checkbox' ? false : i.type === 'list' ? i.rows![0].id : (i.allowed?.[0] ?? i.min!));
  let quantity = 1;
  const extras = new Set<string>();
  let last: CheckResult | null = null;

  root.replaceChildren();
  const viewerHost = el('div', { class: 'viewer' });
  const options = el('form', { class: 'options' });
  const status = el('p', { class: 'status', role: 'status' });
  const priceBox = el('div', { class: 'price' });
  const bomBox = el('details', { class: 'bom' });
  const quoteForm = el('form', { class: 'quote' });
  const stage = el('div', { class: 'stage' }, viewerHost);
  root.append(el('header', { class: 'top' }, el('h1', {}, cfg.product.name), languageSwitch()), catalogNav(catalog, productId), el('div', { class: 'layout' }, stage, el('div', { class: 'panel' }, options, status, priceBox, bomBox, quoteForm)));
  const viewer = new Viewer(viewerHost);
  const room = cfg.room ? roomMode(stage, cfg.room, () => last) : null;

  const controls = new Map<string, HTMLElement>();
  for (const input of cfg.inputs) {
    const field = el('fieldset', {}, el('legend', {}, input.label + (input.unit ? ` (${unit(input.unit)})` : '')));
    field.append(control(input, values, () => update()));
    controls.set(input.id, field);
    options.append(field);
  }
  if (cfg.options.length && cfg.currency) {
    const field = el('fieldset', { class: 'extras' }, el('legend', {}, t('cfg.extras')));
    for (const o of cfg.options) {
      const c = el('input', { type: 'checkbox', value: o.code }) as HTMLInputElement;
      if (o.always) {
        c.checked = c.disabled = true;
        field.append(el('label', {}, c, ` ${o.label} `, el('span', { class: 'sub' }, t('cfg.included', { price: money(o.amount, cfg.currency) }))));
        continue;
      }
      c.addEventListener('change', () => { if (c.checked) extras.add(o.code); else extras.delete(o.code); update(); });
      field.append(el('label', {}, c, ` ${o.label} `, el('span', { class: 'sub' }, `+${money(o.amount, cfg.currency)}`)));
    }
    options.append(field);
  }
  options.append(el('label', { class: 'qty' }, `${t('cfg.quantity')} `, (() => {
    const q = el('input', { type: 'number', min: '1', value: '1' });
    q.addEventListener('change', () => { quantity = Math.max(1, +q.value || 1); update(); });
    return q;
  })()));

  // Grey out list choices that have no pre-built model with the other current values.
  function markAvailability(): void {
    for (const input of cfg.inputs) {
      if (input.type !== 'list') continue;
      for (const row of input.rows!) {
        const want = { ...values, [input.id]: row.id };
        const radio = controls.get(input.id)!.querySelector<HTMLInputElement>(`input[value="${CSS.escape(row.id)}"]`)!;
        radio.parentElement!.classList.toggle('unavailable', !cfg.combinations.some((c) => sameValues(c.values, want)));
      }
    }
  }

  let seq = 0;
  async function update(): Promise<void> {
    markAvailability();
    const mine = ++seq;
    status.textContent = '';
    try {
      const r = await api.check(cfg.product.id, values, quantity, [...extras]);
      if (mine !== seq) return;
      last = r;
      if (!r.ok) {
        status.textContent = r.messages.join(' ');
        priceBox.replaceChildren();
        bomBox.replaceChildren();
        return;
      }
      if (r.modelUrl) viewer.show(r.modelUrl, r.explode ?? []).catch(() => (status.textContent = t('cfg.modelFailed')));
      room?.show(r);
      renderPrice(r);
      renderBom(r);
    } catch (e) {
      status.textContent = (e as Error).message;
    }
  }

  function renderPrice(r: CheckResult): void {
    const p = r.price;
    if (!p) { priceBox.replaceChildren(el('p', {}, t('cfg.priceOnRequest'))); return; }
    const c = p.currency;
    const named = p.discounts ?? [];
    const listed = named.length > 0 && named.reduce((s, d) => s + d.amount, 0) === p.discount;
    priceBox.replaceChildren(
      el('div', { class: 'total' }, money(p.gross, c)),
      el('div', { class: 'sub' }, t('cfg.netVat', { net: money(p.net - p.discount, c), vat: money(p.vat, c) })
        + (p.discount && !listed ? ` ${t('cfg.discount', { discount: money(p.discount, c) })}` : '')),
      ...(p.discount && listed ? [el('ul', { class: 'discounts' },
        el('li', {}, t('cfg.beforeDiscounts', { net: money(p.net, c) })),
        ...named.map((d) => el('li', {}, el('span', {}, (d.label || t('cfg.discountLabel')) + (d.percent !== undefined ? ` −${d.percent.toLocaleString(lang)} %` : '')),
          ' ', el('strong', {}, `−${money(d.amount, c)}`))))] : []),
    );
  }

  function renderBom(r: CheckResult): void {
    if (!r.bom) { bomBox.replaceChildren(); return; }
    // A part without a part number shows its name; append() wrote undefined as "undefined".
    const rows = r.bom.bom.map((b) => el('tr', {}, el('td', {}, b.partNumber || b.name || ''), el('td', {}, b.description ?? ''), el('td', { class: 'n' }, String(b.quantity ?? 1))));
    bomBox.replaceChildren(el('summary', {}, t('cfg.parts', { partNumber: r.bom.partNumber || cfg.product.name })), el('table', {}, el('tbody', {}, ...rows)));
  }

  const name = el('input', { name: 'name', required: '', autocomplete: 'name', placeholder: t('cfg.name') });
  const email = el('input', { name: 'email', type: 'email', required: '', autocomplete: 'email', placeholder: t('cfg.email') });
  const note = el('textarea', { name: 'note', rows: '2', placeholder: t('cfg.message') }) as HTMLTextAreaElement;
  const send = el('button', { type: 'submit' }, t('cfg.askQuote'));
  const quoteMsg = el('p', { role: 'status' });
  quoteForm.append(el('h2', {}, t('cfg.quote')), name, email, note, send, quoteMsg);
  quoteForm.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    if (!last?.ok) return;
    send.setAttribute('disabled', '');
    try {
      const body = { values, quantity, extras: [...extras], name: name.value, email: email.value, note: note.value, language: lang, image: viewer.snapshot() };
      let q;
      try {
        q = await api.quote(cfg.product.id, body);
      } catch (e) {
        // A refused body is most likely the picture: the quote goes without it rather than not at all.
        if (!(e instanceof ApiError && e.refused && body.image)) throw e;
        q = await api.quote(cfg.product.id, { ...body, image: null });
      }
      quoteMsg.textContent = q.status === 'sent'
        ? t('cfg.quoteSent', { id: q.id, email: email.value, date: day(q.validUntil) })
        : t('cfg.quoteRequested', { id: q.id, email: email.value });
    } catch (e) {
      quoteMsg.textContent = (e as Error).message;
    } finally {
      send.removeAttribute('disabled');
    }
  });

  update();
}

/**
 * The room on top of the product's 3D view (docs/room.md): a toggle on the view, and while open the
 * room's size, colours and the turn buttons. The room is made on first open.
 */
function roomMode(stage: HTMLElement, start: { floorColor: string; wallColor: string }, current: () => CheckResult | null): { show(r: CheckResult): void } {
  const ITEM = 'i1';
  let view: RoomView | null = null;
  const canvasHost = el('div', { class: 'room-canvas' });
  const msg = el('p', { class: 'room-msg', role: 'status' });
  const number = (min: number, max: number, value: number, label: string) => {
    const s = el('select', { 'aria-label': label }) as HTMLSelectElement;
    for (let v = min; v <= max; v++) s.append(el('option', { value: String(v) }, String(v)));
    s.value = String(value);
    return s;
  };
  const width = number(...RECTANGLE_LIMITS.width, 5, t('cfg.roomWidth'));
  const length = number(...RECTANGLE_LIMITS.length, 6, t('cfg.roomLength'));
  const floor = el('input', { type: 'color', value: start.floorColor }) as HTMLInputElement;
  const walls = el('input', { type: 'color', value: start.wallColor }) as HTMLInputElement;
  const shape = () => rectangleRoom(+width.value, +length.value, floor.value, walls.value);
  const turnLeft = el('button', { type: 'button', title: 'Q' }, '⟲ ', t('cfg.roomTurnLeft'));
  const turnRight = el('button', { type: 'button', title: 'E' }, t('cfg.roomTurnRight'), ' ⟳');
  const bar = el('div', { class: 'room-bar' },
    el('label', {}, `${t('cfg.roomWidth')} `, width), el('label', {}, `${t('cfg.roomLength')} `, length),
    el('label', {}, `${t('cfg.roomFloor')} `, floor), el('label', {}, `${t('cfg.roomWalls')} `, walls),
    turnLeft, turnRight);
  const box = el('div', { class: 'room', hidden: '' }, canvasHost, bar, el('p', { class: 'room-hint' }, t('cfg.roomHint')), msg);
  const toggle = el('button', { type: 'button', class: 'room-toggle', 'aria-pressed': 'false' }, t('cfg.roomOpen'));
  stage.append(box, toggle);

  const report = () => { msg.textContent = view?.misfits.size ? t('cfg.roomNoFit') : ''; };
  const load = (r: CheckResult | null) => {
    if (!view || !r?.ok || !r.modelUrl) return;
    view.setModel(ITEM, r.modelUrl, r.floor ?? null).catch(() => (msg.textContent = t('cfg.modelFailed')));
  };
  for (const c of [floor, walls]) c.addEventListener('input', () => view?.setRoom(shape()));
  for (const c of [width, length]) c.addEventListener('input', () => { view?.setRoom(shape()); view?.frameRoom(); });
  for (const [b, deg] of [[turnLeft, 15], [turnRight, -15]] as const) {
    b.addEventListener('click', (e) => {
      if (view && !view.turn((e as MouseEvent).shiftKey ? deg * 6 : deg)) msg.textContent = t('cfg.roomNoTurn');
    });
  }
  toggle.addEventListener('click', () => {
    const open = box.hidden;
    box.hidden = !open;
    toggle.textContent = open ? t('cfg.roomClose') : t('cfg.roomOpen');
    toggle.setAttribute('aria-pressed', String(open));
    if (open && !view) {
      view = new RoomView(canvasHost, shape());
      view.addEventListener('change', report);
      load(current());
    }
  });
  return { show: (r) => load(r) };
}

function control(input: Input, values: Values, changed: () => void): HTMLElement {
  if (input.type === 'checkbox') {
    const c = el('input', { type: 'checkbox' }) as HTMLInputElement;
    c.checked = !!values[input.id];
    c.addEventListener('change', () => { values[input.id] = c.checked; changed(); });
    return el('label', {}, c, ' ', input.label);
  }
  if (input.type === 'list') {
    const wrap = el('div', { class: 'choices' });
    for (const row of input.rows!) {
      const r = el('input', { type: 'radio', name: input.id, value: row.id }) as HTMLInputElement;
      r.checked = values[input.id] === row.id;
      r.addEventListener('change', () => { values[input.id] = row.id; changed(); });
      wrap.append(el('label', {}, r, row.label));
    }
    return wrap;
  }
  if (input.allowed) {
    const s = el('select') as HTMLSelectElement;
    for (const a of input.allowed) s.append(el('option', { value: String(a) }, String(a)));
    s.value = String(values[input.id]);
    s.addEventListener('change', () => { values[input.id] = +s.value; changed(); });
    return s;
  }
  const range = el('input', { type: 'range', min: String(input.min), max: String(input.max), step: String(input.step), value: String(values[input.id]) }) as HTMLInputElement;
  const out = el('output', {}, String(values[input.id]));
  range.addEventListener('input', () => { out.textContent = range.value; });
  range.addEventListener('change', () => { values[input.id] = +range.value; changed(); });
  return el('div', { class: 'range' }, range, out);
}

start().catch((e) => { root.textContent = t('cfg.startFailed', { error: (e as Error).message }); });

const productQuery = (product: string, category: string) => String(new URLSearchParams({ ...Object.fromEntries(params), product, category }));

/** Category tabs and the chosen category's products; picking a product reloads the page on it. */
function catalogNav(catalog: Catalog, current: string): HTMLElement | string {
  if (catalog.products.length < 2 && catalog.categories.length < 2) return '';
  const names = new Map(catalog.products.map((p) => [p.id, p.name]));
  const wanted = params.get('category');
  let open = catalog.categories.find((c) => c.id === wanted && c.products.includes(current))
    ?? catalog.categories.find((c) => c.products.includes(current)) ?? catalog.categories[0];
  const tabs = el('div', { class: 'categories', role: 'tablist' });
  const items = el('div', { class: 'catalog-products' });
  const render = () => {
    tabs.replaceChildren(...catalog.categories.map((c) => {
      const b = el('button', { type: 'button', role: 'tab', class: c === open ? 'on' : '', 'aria-selected': String(c === open) }, c.name);
      b.addEventListener('click', () => {
        // A category of one product opens it at once.
        if (c.products.length === 1 && c.products[0] !== current) location.search = productQuery(c.products[0], c.id);
        else { open = c; render(); }
      });
      return b;
    }));
    items.replaceChildren(...(open && open.products.length > 1 ? open.products : []).map((id) => {
      const a = el('a', { href: `?${productQuery(id, open!.id)}`, class: id === current ? 'on' : '' }, names.get(id) ?? id);
      if (id === current) a.setAttribute('aria-current', 'page');
      return a;
    }));
  };
  render();
  return el('nav', { class: 'catalog', 'aria-label': t('cfg.chooseProduct') }, tabs, items);
}
