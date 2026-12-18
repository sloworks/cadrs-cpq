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

/** One configured product: the page's, or one placed in the room. */
interface Conf { cfg: ProductConfig; values: Values; quantity: number; extras: Set<string>; last: CheckResult | null }

function newConf(cfg: ProductConfig, from?: Conf): Conf {
  if (from) return { cfg, values: { ...from.values }, quantity: from.quantity, extras: new Set(from.extras), last: from.last };
  const values: Values = {};
  for (const i of cfg.inputs) values[i.id] = i.default ?? (i.type === 'checkbox' ? false : i.type === 'list' ? i.rows![0].id : (i.allowed?.[0] ?? i.min!));
  return { cfg, values, quantity: 1, extras: new Set(), last: null };
}

async function start(): Promise<void> {
  const catalog = pinned ? { categories: [], products: [] } : await api.products(lang).catch(() => ({ categories: [], products: [] }));
  const productId = pinned ?? params.get('product') ?? catalog.categories[0]?.products[0] ?? catalog.products[0]?.id ?? 'table-basic';
  const configs = new Map<string, Promise<ProductConfig>>();
  const getConfig = (id: string) => {
    let p = configs.get(id);
    if (!p) { p = api.product(id, lang); configs.set(id, p); p.catch(() => configs.delete(id)); }
    return p;
  };
  const first = await getConfig(productId);
  document.title = first.product.name;
  /** The configuration the panel edits. */
  let conf = newConf(first);

  root.replaceChildren();
  const viewerHost = el('div', { class: 'viewer' });
  const title = el('h1', {}, first.product.name);
  const options = el('form', { class: 'options' });
  const status = el('p', { class: 'status', role: 'status' });
  const priceBox = el('div', { class: 'price' });
  const roomPrice = el('div', { class: 'room-price', hidden: '' });
  const bomBox = el('details', { class: 'bom' });
  const quoteForm = el('form', { class: 'quote' });
  const nav = catalogNav(catalog, productId);
  const stage = el('div', { class: 'stage' }, viewerHost);
  root.append(el('header', { class: 'top' }, title, languageSwitch()), nav, el('div', { class: 'layout' }, stage, el('div', { class: 'panel' }, options, status, priceBox, roomPrice, bomBox, quoteForm)));
  const viewer = new Viewer(viewerHost);
  const room = first.room ? roomMode(stage, first.room, {
    catalog: pinned ? [{ id: first.product.id, name: first.product.name }] : catalog.products.length ? catalog.products : [{ id: first.product.id, name: first.product.name }],
    getConfig, newConf, check: (c) => update(c), current: () => conf,
    select: (c) => { conf = c; showPanel(); },
    opened: (open) => { if (nav instanceof HTMLElement) nav.hidden = open; roomPrice.hidden = !open; quoteHint.hidden = !open; },
    priceBox: roomPrice,
  }) : null;

  /** Builds the option pickers for `conf`, and shows its last check or runs one. */
  function showPanel(): void {
    const c = conf;
    title.textContent = c.cfg.product.name;
    document.title = c.cfg.product.name;
    options.replaceChildren();
    const controls = new Map<string, HTMLElement>();
    for (const input of c.cfg.inputs) {
      const field = el('fieldset', {}, el('legend', {}, input.label + (input.unit ? ` (${unit(input.unit)})` : '')));
      field.append(control(input, c.values, () => { markAvailability(c, controls); update(c); }));
      controls.set(input.id, field);
      options.append(field);
    }
    if (c.cfg.options.length && c.cfg.currency) {
      const field = el('fieldset', { class: 'extras' }, el('legend', {}, t('cfg.extras')));
      for (const o of c.cfg.options) {
        const box = el('input', { type: 'checkbox', value: o.code }) as HTMLInputElement;
        if (o.always) {
          box.checked = box.disabled = true;
          field.append(el('label', {}, box, ` ${o.label} `, el('span', { class: 'sub' }, t('cfg.included', { price: money(o.amount, c.cfg.currency) }))));
          continue;
        }
        box.checked = c.extras.has(o.code);
        box.addEventListener('change', () => { if (box.checked) c.extras.add(o.code); else c.extras.delete(o.code); update(c); });
        field.append(el('label', {}, box, ` ${o.label} `, el('span', { class: 'sub' }, `+${money(o.amount, c.cfg.currency)}`)));
      }
      options.append(field);
    }
    const q = el('input', { type: 'number', min: '1', value: String(c.quantity) }) as HTMLInputElement;
    q.addEventListener('change', () => { c.quantity = Math.max(1, +q.value || 1); update(c); });
    options.append(el('label', { class: 'qty' }, `${t('cfg.quantity')} `, q));
    markAvailability(c, controls);
    if (c.last) show(c, c.last); else update(c);
  }

  // Grey out list choices that have no pre-built model with the other current values.
  function markAvailability(c: Conf, controls: Map<string, HTMLElement>): void {
    for (const input of c.cfg.inputs) {
      if (input.type !== 'list') continue;
      for (const row of input.rows!) {
        const want = { ...c.values, [input.id]: row.id };
        const radio = controls.get(input.id)!.querySelector<HTMLInputElement>(`input[value="${CSS.escape(row.id)}"]`)!;
        radio.parentElement!.classList.toggle('unavailable', !c.cfg.combinations.some((k) => sameValues(k.values, want)));
      }
    }
  }

  const seqs = new WeakMap<Conf, number>();
  /** Checks `c` with the server; the panel and the 3D view follow when it is the one being edited. */
  async function update(c: Conf): Promise<void> {
    const mine = (seqs.get(c) ?? 0) + 1;
    seqs.set(c, mine);
    if (c === conf) status.textContent = '';
    try {
      const r = await api.check(c.cfg.product.id, c.values, c.quantity, [...c.extras]);
      if (seqs.get(c) !== mine) return;
      c.last = r;
      if (c === conf) show(c, r);
      room?.changed(c);
    } catch (e) {
      if (c === conf) status.textContent = (e as Error).message;
    }
  }

  function show(c: Conf, r: CheckResult): void {
    if (!r.ok) {
      status.textContent = r.messages.join(' ');
      priceBox.replaceChildren();
      bomBox.replaceChildren();
      return;
    }
    status.textContent = '';
    if (r.modelUrl) viewer.show(r.modelUrl, r.explode ?? []).catch(() => (status.textContent = t('cfg.modelFailed')));
    renderPrice(r);
    renderBom(c, r);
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

  function renderBom(c: Conf, r: CheckResult): void {
    if (!r.bom) { bomBox.replaceChildren(); return; }
    // A part without a part number shows its name; append() wrote undefined as "undefined".
    const rows = r.bom.bom.map((b) => el('tr', {}, el('td', {}, b.partNumber || b.name || ''), el('td', {}, b.description ?? ''), el('td', { class: 'n' }, String(b.quantity ?? 1))));
    bomBox.replaceChildren(el('summary', {}, t('cfg.parts', { partNumber: r.bom.partNumber || c.cfg.product.name })), el('table', {}, el('tbody', {}, ...rows)));
  }

  const name = el('input', { name: 'name', required: '', autocomplete: 'name', placeholder: t('cfg.name') });
  const email = el('input', { name: 'email', type: 'email', required: '', autocomplete: 'email', placeholder: t('cfg.email') });
  const note = el('textarea', { name: 'note', rows: '2', placeholder: t('cfg.message') }) as HTMLTextAreaElement;
  const send = el('button', { type: 'submit' }, t('cfg.askQuote'));
  const quoteMsg = el('p', { role: 'status' });
  const quoteHint = el('p', { class: 'sub', hidden: '' }, t('cfg.roomQuoteHint'));
  quoteForm.append(el('h2', {}, t('cfg.quote')), quoteHint, name, email, note, send, quoteMsg);
  quoteForm.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const c = conf;
    if (!c.last?.ok) return;
    send.setAttribute('disabled', '');
    try {
      const body = { values: c.values, quantity: c.quantity, extras: [...c.extras], name: name.value, email: email.value, note: note.value, language: lang, image: viewer.snapshot() };
      let q;
      try {
        q = await api.quote(c.cfg.product.id, body);
      } catch (e) {
        // A refused body is most likely the picture: the quote goes without it rather than not at all.
        if (!(e instanceof ApiError && e.refused && body.image)) throw e;
        q = await api.quote(c.cfg.product.id, { ...body, image: null });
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

  showPanel();
}

interface RoomHost {
  /** Products the customer can add: the catalogue's, or the pinned one. */
  catalog: { id: string; name: string }[];
  getConfig(id: string): Promise<ProductConfig>;
  newConf(cfg: ProductConfig, from?: Conf): Conf;
  check(c: Conf): Promise<void>;
  /** The configuration the panel edits. */
  current(): Conf;
  /** Makes `c` the one the panel edits. */
  select(c: Conf): void;
  opened(open: boolean): void;
  priceBox: HTMLElement;
}

/**
 * The room on top of the product's 3D view (docs/room.md): a toggle on the view, and while open the
 * room's size and colours, adding, copying, turning and removing products, and the room's price.
 * The page's product is the room's first; selecting a product in the room hands it to the panel.
 */
function roomMode(stage: HTMLElement, start: { floorColor: string; wallColor: string }, host: RoomHost): { changed(c: Conf): void } {
  let view: RoomView | null = null;
  const items = new Map<string, Conf>();
  let next = 1;
  const idOf = (c: Conf) => [...items].find(([, v]) => v === c)?.[0] ?? null;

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
  const add = el('select', { 'aria-label': t('cfg.roomAdd') }, el('option', { value: '' }, `+ ${t('cfg.roomAdd')}`),
    ...host.catalog.map((p) => el('option', { value: p.id }, p.name))) as HTMLSelectElement;
  const copy = el('button', { type: 'button' }, t('cfg.roomCopy'));
  const remove = el('button', { type: 'button', title: 'Delete' }, t('cfg.roomRemove'));
  const turnLeft = el('button', { type: 'button', title: 'Q' }, '⟲ ', t('cfg.roomTurnLeft'));
  const turnRight = el('button', { type: 'button', title: 'E' }, t('cfg.roomTurnRight'), ' ⟳');
  const bar = el('div', { class: 'room-bar' },
    el('label', {}, `${t('cfg.roomWidth')} `, width), el('label', {}, `${t('cfg.roomLength')} `, length),
    el('label', {}, `${t('cfg.roomFloor')} `, floor), el('label', {}, `${t('cfg.roomWalls')} `, walls),
    add, copy, remove, turnLeft, turnRight);
  const box = el('div', { class: 'room', hidden: '' }, canvasHost, bar, el('p', { class: 'room-hint' }, t('cfg.roomHint')), msg);
  const toggle = el('button', { type: 'button', class: 'room-toggle', 'aria-pressed': 'false' }, t('cfg.roomOpen'));
  stage.append(box, toggle);

  const say = (text: string) => { msg.textContent = text; };
  const report = () => say(view?.misfits.size ? t('cfg.roomNoFit') : '');
  const selectedConf = () => (view?.selected ? items.get(view.selected) ?? null : null);
  const buttons = () => { for (const b of [copy, remove, turnLeft, turnRight]) b.disabled = !view?.selected; };

  /** Puts `c` in the room near `near`; takes it out again when there is no free place. */
  async function place(id: string, c: Conf, near?: { x: number; z: number; rotation: number }): Promise<void> {
    const r = c.last;
    if (!view || !r?.ok || !r.modelUrl) return;
    try {
      const known = view.items.has(id);
      const ok = await view.setModel(id, r.modelUrl, r.floor ?? null, near);
      if (!ok && !known) {
        items.delete(id);
        say(t('cfg.roomFull'));
        refreshPrice();
      }
    } catch {
      say(t('cfg.modelFailed'));
    }
  }

  async function addConf(c: Conf, near?: { x: number; z: number; rotation: number }): Promise<void> {
    const id = `i${next++}`;
    items.set(id, c);
    // Without a check yet, the panel checks it and the answer comes back through changed().
    host.select(c);
    if (c.last) await place(id, c, near);
    refreshPrice();
  }

  add.addEventListener('change', async () => {
    const pid = add.value;
    add.value = '';
    if (!pid) return;
    try { await addConf(host.newConf(await host.getConfig(pid))); } catch (e) { say((e as Error).message); }
  });
  copy.addEventListener('click', () => {
    const id = view?.selected, c = id ? items.get(id) : null;
    if (!view || !id || !c) return;
    const at = view.placeOf(id)!;
    addConf(host.newConf(c.cfg, c), { x: at.x + 0.3, z: at.z + 0.3, rotation: at.rotation });
  });
  const removeSelected = () => {
    const id = view?.selected;
    if (!view || !id) return;
    items.delete(id);
    view.remove(id);
    const rest = [...items.values()];
    if (rest.length) {
      const last = [...items.keys()].pop()!;
      view.select(last);
    }
    refreshPrice();
  };
  remove.addEventListener('click', removeSelected);
  for (const [b, deg] of [[turnLeft, 15], [turnRight, -15]] as const) {
    b.addEventListener('click', (e) => {
      if (view && !view.turn((e as MouseEvent).shiftKey ? deg * 6 : deg)) say(t('cfg.roomNoTurn'));
    });
  }
  for (const c of [floor, walls]) c.addEventListener('input', () => view?.setRoom(shape()));
  for (const c of [width, length]) c.addEventListener('input', () => { view?.setRoom(shape()); view?.frameRoom(); });

  toggle.addEventListener('click', () => {
    const open = box.hidden !== false;
    box.hidden = !open;
    toggle.textContent = open ? t('cfg.roomClose') : t('cfg.roomOpen');
    toggle.setAttribute('aria-pressed', String(open));
    host.opened(open);
    if (open && !view) {
      view = new RoomView(canvasHost, shape());
      view.addEventListener('change', report);
      view.addEventListener('delete', removeSelected);
      view.addEventListener('select', () => {
        buttons();
        renderPrice();
        const c = selectedConf();
        if (c && c !== host.current()) host.select(c);
      });
      buttons();
      addConf(host.current());
    }
    if (open) refreshPrice();
  });

  // ---- the room's price ----

  let priced: Awaited<ReturnType<typeof api.roomCheck>> | null = null;
  let seq = 0;
  async function refreshPrice(): Promise<void> {
    const mine = ++seq;
    const list = [...items.values()];
    try {
      const r = list.length ? await api.roomCheck(list.map((c) => ({ product: c.cfg.product.id, values: c.values, quantity: c.quantity, extras: [...c.extras] }))) : { items: [], total: null };
      if (mine !== seq) return;
      priced = r;
      renderPrice();
    } catch (e) {
      say((e as Error).message);
    }
  }

  function renderPrice(): void {
    const box = host.priceBox;
    const list = [...items];
    if (!list.length) { box.replaceChildren(el('h2', {}, t('cfg.roomPrice')), el('p', { class: 'sub' }, t('cfg.roomEmpty'))); return; }
    const rows = list.map(([id, c], i) => {
      const p = priced?.items[i]?.price;
      const row = el('li', { class: id === view?.selected ? 'on' : '' },
        el('button', { type: 'button', class: 'link' }, `${c.cfg.product.name}${c.quantity > 1 ? ` × ${c.quantity}` : ''}`),
        el('span', {}, p ? money(p.gross, p.currency) : priced?.items[i]?.ok === false ? '–' : t('cfg.priceOnRequest')));
      row.querySelector('button')!.addEventListener('click', () => view?.select(id));
      return row;
    });
    const total = priced?.total;
    box.replaceChildren(el('h2', {}, t('cfg.roomPrice')), el('ul', {}, ...rows),
      total ? el('div', { class: 'total' }, money(total.gross, total.currency)) : el('p', { class: 'sub' }, t('cfg.roomNoTotal')),
      ...(total ? [el('div', { class: 'sub' }, t('cfg.netVat', { net: money(total.net - total.discount, total.currency), vat: money(total.vat, total.currency) }))] : []));
  }

  return {
    changed(c) {
      const id = idOf(c);
      if (!id) return;
      place(id, c);
      refreshPrice();
    },
  };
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
