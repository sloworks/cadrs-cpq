import { api, ApiError, call, sameValues, type Catalog, type CheckResult, type Input, type ProductConfig, type Values } from './api';
import { chooseLanguage, day, languageSwitch, rememberLanguage, switchTo, t, useLanguage, type Lang } from './i18n';
import { RoomView } from './room';
import { RECTANGLE_LIMITS, rectangleRoom, type Layout } from './room-layout';
import { fitJpeg, SNAPSHOT_MAX_CHARS, Viewer } from './viewer';
import { LoadingBadge } from './loading';
import { fold, textSizeControl, viewSizeButton } from './phone';

const root = document.getElementById('cpq')!;
const params = new URLSearchParams(location.search);
// A page's data-product pins one product; otherwise ?product= or the first published one, with a switch.
const pinned = root.dataset.product;
// Also sets <html lang>, which the viewer reads its language from.
let lang = useLanguage(chooseLanguage(root.dataset.lang ?? document.documentElement.lang));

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

/** Kept when the language changes, so the loaded model stays on screen. */
let kept: { viewerHost: HTMLElement; viewer: Viewer | null; loading: LoadingBadge } | null = null;
/** The product's choices, carried over a language change. */
let carry: { product: string; values: Values; quantity: number; extras: Set<string> } | null = null;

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
  if (carry?.product === first.product.id) conf = { ...conf, values: carry.values, quantity: carry.quantity, extras: carry.extras };
  carry = null;

  root.replaceChildren();
  kept ??= { viewerHost: el('div', { class: 'viewer' }), viewer: null, loading: new LoadingBadge() };
  const { viewerHost, loading } = kept;
  const title = el('h1', {}, first.product.name);
  const options = el('form', { class: 'options' });
  const status = el('p', { class: 'status', role: 'status' });
  const priceBox = el('div', { class: 'price' });
  const roomPrice = el('div', { class: 'room-price', hidden: '' });
  const bomBox = el('div', { class: 'bom' });
  const quoteForm = el('form', { class: 'quote' });
  // Drawn again for the product shown when the room closes.
  const nav = el('div', {}, catalogNav(catalog, productId));
  const stage = el('div', { class: 'stage' }, viewerHost, loading.element);
  // Folds and the price bar only show on phones (style.css); elsewhere the page reads as before.
  const optionsFold = fold('fold-options', t('cfg.options'), true);
  const extrasFold = fold('fold-extras', t('cfg.extras'), false);
  const priceFold = fold('fold-price', t('cfg.price'), false, priceBox, bomBox, roomPrice);
  const quoteFold = fold('fold-quote', t('cfg.quote'), false, quoteForm);
  const barLabel = el('span', { class: 'bar-label' });
  const barTotal = el('strong', { class: 'bar-total' });
  const barDetails = el('button', { type: 'button', 'aria-controls': priceFold.body.id, 'aria-expanded': 'false' }, t('cfg.details'));
  const barQuote = el('button', { type: 'button', class: 'primary' }, t('cfg.toQuote'));
  const priceBar = el('div', { class: 'price-bar' }, el('div', { class: 'bar-sum' }, barLabel, barTotal), barDetails, barQuote);
  priceFold.changed = (open) => barDetails.setAttribute('aria-expanded', String(open));
  barDetails.addEventListener('click', () => {
    priceFold.setOpen(!priceFold.isOpen());
    if (priceFold.isOpen()) priceFold.el.scrollIntoView({ block: 'start', behavior: 'smooth' });
  });
  barQuote.addEventListener('click', () => {
    quoteFold.setOpen(true);
    quoteFold.el.scrollIntoView({ block: 'start', behavior: 'smooth' });
    name.focus({ preventScroll: true });
  });
  let productTotal = '', roomTotal = '', roomOpen = false;
  const showTotal = () => {
    barLabel.textContent = roomOpen ? t('cfg.roomTotal') : t('cfg.total');
    barTotal.textContent = roomOpen ? roomTotal : productTotal;
  };
  root.append(el('header', { class: 'top' }, title, el('div', { class: 'top-tools' }, textSizeControl(), languageSwitch(relabel))), nav,
    el('div', { class: 'layout' }, stage, el('div', { class: 'panel' }, options, status, priceFold.el, quoteFold.el)), priceBar);
  const viewer = (kept.viewer ??= new Viewer(viewerHost));
  /** Writes the page again in `l` without loading it again; an open room still reloads, as it is not kept. */
  function relabel(l: Lang): void {
    if (room?.isOpen()) { switchTo(l); return; }
    carry = { product: conf.cfg.product.id, values: conf.values, quantity: conf.quantity, extras: conf.extras };
    lang = useLanguage(l);
    rememberLanguage(l);
    viewer.app.relabel(l);
    start().catch((e) => { root.textContent = t('cfg.startFailed', { error: (e as Error).message }); });
  }
  const room = first.room ? roomMode(stage, first.room, {
    catalog: pinned || !catalog.products.length ? { categories: [], products: [{ id: first.product.id, name: first.product.name }] } : catalog,
    getConfig, newConf, check: (c) => update(c), current: () => conf,
    select: (c) => { conf = c; showPanel(); },
    opened: (open) => {
      nav.hidden = open;
      if (!open) nav.replaceChildren(catalogNav(catalog, conf.cfg.product.id));
      roomPrice.hidden = !open;
      quoteHint.hidden = !open;
      roomOpen = open;
      showTotal();
    },
    total: (text) => { roomTotal = text; showTotal(); },
    priceBox: roomPrice,
  }, loading) : null;
  // A view of another shape frames its model (or room) again, else a taller view crops it at the sides.
  stage.append(viewSizeButton(stage, () => { if (room?.isOpen()) room.frame(); else viewer.app.core.fit(); }));

  /** Builds the option pickers for `conf`, and shows its last check or runs one. */
  function showPanel(): void {
    const c = conf;
    title.textContent = c.cfg.product.name;
    document.title = c.cfg.product.name;
    options.replaceChildren(optionsFold.el, extrasFold.el);
    optionsFold.body.replaceChildren();
    extrasFold.body.replaceChildren();
    extrasFold.el.hidden = true;
    const controls = new Map<string, HTMLElement>();
    for (const input of c.cfg.inputs) {
      const field = el('fieldset', {}, el('legend', {}, input.label + (input.unit ? ` (${unit(input.unit)})` : '')));
      field.append(control(input, c.values, () => { markAvailability(c, controls); update(c); }));
      controls.set(input.id, field);
      optionsFold.body.append(field);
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
      extrasFold.body.append(field);
      extrasFold.el.hidden = false;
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
      productTotal = '–';
      showTotal();
      return;
    }
    status.textContent = '';
    if (r.modelUrl) loading.track((progress, preparing) => viewer.show(r.modelUrl!, r.explode ?? [], progress, preparing)).catch(() => (status.textContent = t('cfg.modelFailed')));
    renderPrice(c, r);
    renderBom(c, r);
  }

  function renderPrice(conf: Conf, r: CheckResult): void {
    const p = r.price;
    productTotal = p ? money(p.gross, p.currency) : t('cfg.priceOnRequest');
    showTotal();
    if (!p) { priceBox.replaceChildren(el('p', {}, t('cfg.priceOnRequest'))); return; }
    const c = p.currency;
    const named = p.discounts ?? [];
    const listed = named.length > 0 && named.reduce((s, d) => s + d.amount, 0) === p.discount;
    // Only a server that knows the setting says true; an older src/ leaves it out and its lines stay hidden.
    const lines = conf.cfg.priceLines === true && p.lines.length
      ? [el('ul', { class: 'lines' }, ...p.lines.map((l) => el('li', {}, el('span', {}, l.label), ' ', el('span', { class: 'n' }, money(l.net, c)))))]
      : [];
    priceBox.replaceChildren(
      ...lines,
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
    // Hidden price lines leave the configuration's code without its parts.
    if (c.cfg.priceLines !== true || !r.bom.bom.length) {
      bomBox.replaceChildren(...(r.bom.partNumber ? [el('p', { class: 'code' }, r.bom.partNumber)] : []));
      return;
    }
    // A part without a part number shows its name; append() wrote undefined as "undefined".
    const rows = r.bom.bom.map((b) => el('tr', {}, el('td', {}, b.partNumber || b.name || ''), el('td', {}, b.description ?? ''), el('td', { class: 'n' }, String(b.quantity ?? 1))));
    bomBox.replaceChildren(el('details', {}, el('summary', {}, t('cfg.parts', { partNumber: r.bom.partNumber || c.cfg.product.name })), el('table', {}, el('tbody', {}, ...rows))));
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
    const inRoom = room?.isOpen() ? room.quoteBody() : null;
    if (room?.isOpen() && !inRoom) { quoteMsg.textContent = t('cfg.roomEmpty'); return; }
    if (!inRoom && !c.last?.ok) return;
    send.setAttribute('disabled', '');
    try {
      const who = { name: name.value, email: email.value, note: note.value, language: lang };
      // A refused body is most likely the picture: the quote goes without it rather than not at all.
      const withoutPicture = async <T>(image: string | null, post: (image: string | null) => Promise<T>): Promise<T> => {
        try {
          return await post(image);
        } catch (e) {
          if (!(e instanceof ApiError && e.refused && image)) throw e;
          return post(null);
        }
      };
      const q = inRoom
        ? await withoutPicture(room!.picture(), (image) => api.roomQuote({ ...inRoom, ...who, image }))
        : await withoutPicture(viewer.snapshot(), (image) => api.quote(c.cfg.product.id, { values: c.values, quantity: c.quantity, extras: [...c.extras], ...who, image }));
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

  // A room quote's link opens its room again (quote.html's "Open the room").
  const roomQuote = params.get('room'), roomToken = params.get('t');
  if (room && roomQuote && roomToken) {
    call<{ room: Layout | null }>(`/api/quotes/${encodeURIComponent(roomQuote)}?t=${encodeURIComponent(roomToken)}`)
      .then((q) => q.room && room.load(q.room))
      .catch((e) => { status.textContent = (e as Error).message; });
  }
}

interface RoomHost {
  /** Products the customer can add: the catalogue's, or the pinned one. */
  catalog: Catalog;
  getConfig(id: string): Promise<ProductConfig>;
  newConf(cfg: ProductConfig, from?: Conf): Conf;
  check(c: Conf): Promise<void>;
  /** The configuration the panel edits. */
  current(): Conf;
  /** Makes `c` the one the panel edits. */
  select(c: Conf): void;
  opened(open: boolean): void;
  /** The room's total as the phone's price bar shows it. */
  total(text: string): void;
  priceBox: HTMLElement;
}

/**
 * The room on top of the product's 3D view (docs/room.md): a toggle on the view, and while open the
 * room's size and colours, adding, copying, turning and removing products, and the room's price.
 * The page's product is the room's first; selecting a product in the room hands it to the panel.
 */
interface RoomMode {
  changed(c: Conf): void;
  isOpen(): boolean;
  /** The room and its products as a room quote sends them; null when the room is empty. */
  quoteBody(): { room: Layout['room']; items: { product: string; values: Values; quantity: number; extras: string[]; x: number; z: number; rotation: number }[] } | null;
  /** JPEG data URL of the room for the quote. */
  picture(): string | null;
  /** Opens the room with a saved layout's room and products in place of what it held. */
  load(layout: Layout): Promise<void>;
  /** Frames the whole room in the view again. */
  frame(): void;
}

function roomMode(stage: HTMLElement, start: { floorColor: string; wallColor: string }, host: RoomHost, loading: LoadingBadge): RoomMode {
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
  const floor = el('input', { type: 'color', value: start.floorColor, 'aria-label': t('cfg.roomFloor') }) as HTMLInputElement;
  const walls = el('input', { type: 'color', value: start.wallColor, 'aria-label': t('cfg.roomWalls') }) as HTMLInputElement;
  // On phones the words are read out but not shown, and the buttons show an icon (style.css .ico).
  const words = (text: string) => el('span', { class: 'txt' }, text);
  const shape = () => rectangleRoom(+width.value, +length.value, floor.value, walls.value);
  // Grouped by category, as the category tabs; a product in two categories is under both.
  const names = new Map(host.catalog.products.map((p) => [p.id, p.name]));
  const groups = host.catalog.categories.filter((c) => c.products.some((id) => names.has(id)));
  // A short list that opens with its categories folded, in place of a select that lists every product.
  const addButton = el('button', { type: 'button', class: 'ico ico-add', 'aria-expanded': 'false' }, words(`+ ${t('cfg.roomAdd')}`));
  const pick = (id: string) => {
    const b = el('button', { type: 'button', class: 'link' }, names.get(id) ?? id);
    b.addEventListener('click', () => { openAdd(false); addProduct(id); });
    return b;
  };
  const addList = el('div', { class: 'room-add-list', hidden: '' },
    ...(groups.length > 1
      ? groups.map((c) => el('details', {}, el('summary', {}, c.name), ...c.products.filter((id) => names.has(id)).map(pick)))
      : host.catalog.products.map((p) => pick(p.id))));
  const add = el('div', { class: 'room-add' }, addButton, addList);
  const openAdd = (open: boolean) => {
    addList.hidden = !open;
    addButton.setAttribute('aria-expanded', String(open));
    if (open) for (const d of addList.querySelectorAll('details')) d.open = false;
  };
  addButton.addEventListener('click', () => openAdd(addList.hidden !== false));
  document.addEventListener('pointerdown', (e) => { if (!add.contains(e.target as Node)) openAdd(false); });
  add.addEventListener('keydown', (e) => { if (e.key === 'Escape') { openAdd(false); addButton.focus(); } });
  const copy = el('button', { type: 'button', class: 'ico ico-copy' }, words(t('cfg.roomCopy')));
  const remove = el('button', { type: 'button', class: 'ico ico-remove', title: 'Delete' }, words(t('cfg.roomRemove')));
  const turnLeft = el('button', { type: 'button', class: 'ico ico-left', title: 'Q' }, words(`⟲ ${t('cfg.roomTurnLeft')}`));
  const turnRight = el('button', { type: 'button', class: 'ico ico-right', title: 'E' }, words(`${t('cfg.roomTurnRight')} ⟳`));
  const bar = el('div', { class: 'room-bar' },
    el('label', {}, words(`${t('cfg.roomWidth')} `), width), el('label', { class: 'by' }, words(`${t('cfg.roomLength')} `), length),
    el('label', { title: t('cfg.roomFloor') }, words(`${t('cfg.roomFloor')} `), floor), el('label', { title: t('cfg.roomWalls') }, words(`${t('cfg.roomWalls')} `), walls),
    add, copy, remove, turnLeft, turnRight);
  const box = el('div', { class: 'room', hidden: '' }, canvasHost, bar, el('p', { class: 'room-hint' }, t('cfg.roomHint')), msg);
  const toggle = el('button', { type: 'button', class: 'room-toggle', 'aria-pressed': 'false', title: t('cfg.roomOpen') }, t('cfg.roomOpen'));
  stage.append(box, toggle);

  const say = (text: string) => { msg.textContent = text; };
  const report = () => say(view?.misfits.size ? t('cfg.roomNoFit') : '');
  const selectedConf = () => (view?.selected ? items.get(view.selected) ?? null : null);
  const buttons = () => { for (const b of [copy, remove, turnLeft, turnRight]) b.disabled = !view?.selected; };

  type Near = { x: number; z: number; rotation: number };
  /** Where products not yet in the room should go once their model is known. */
  const wanted = new Map<string, Near>();

  /** Puts `c` in the room near where it is wanted; takes it out again when there is no free place. */
  async function place(id: string, c: Conf): Promise<void> {
    const r = c.last;
    if (!view || !r?.ok || !r.modelUrl) return;
    const near = wanted.get(id);
    wanted.delete(id);
    try {
      const known = view.items.has(id);
      const ok = await loading.track((progress, preparing) => view!.setModel(id, r.modelUrl!, r.floor ?? null, near, progress, preparing));
      if (!ok && !known) {
        items.delete(id);
        say(t('cfg.roomFull'));
        refreshPrice();
      }
    } catch {
      say(t('cfg.modelFailed'));
    }
  }

  async function addConf(c: Conf, near?: Near, select = true): Promise<void> {
    const id = `i${next++}`;
    items.set(id, c);
    if (near) wanted.set(id, near);
    // Without a check yet, the panel or host.check checks it and the answer comes back through changed().
    if (select) host.select(c);
    if (c.last) await place(id, c);
    else if (!select) await host.check(c);
    refreshPrice();
  }

  async function addProduct(pid: string): Promise<void> {
    try { await addConf(host.newConf(await host.getConfig(pid))); } catch (e) { say((e as Error).message); }
  }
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

  toggle.addEventListener('click', () => show(box.hidden !== false));

  function show(open: boolean, withCurrent = true): void {
    box.hidden = !open;
    toggle.textContent = toggle.title = open ? t('cfg.roomClose') : t('cfg.roomOpen');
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
      if (withCurrent) addConf(host.current());
    }
    if (open) refreshPrice();
  }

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
    if (!list.length) { host.total(''); box.replaceChildren(el('h2', {}, t('cfg.roomPrice')), el('p', { class: 'sub' }, t('cfg.roomEmpty'))); return; }
    const rows = list.map(([id, c], i) => {
      const p = priced?.items[i]?.price;
      const row = el('li', { class: id === view?.selected ? 'on' : '' },
        el('button', { type: 'button', class: 'link' }, `${c.cfg.product.name}${c.quantity > 1 ? ` × ${c.quantity}` : ''}`),
        el('span', {}, p ? money(p.gross, p.currency) : priced?.items[i]?.ok === false ? '–' : t('cfg.priceOnRequest')));
      row.querySelector('button')!.addEventListener('click', () => view?.select(id));
      return row;
    });
    const total = priced?.total;
    host.total(total ? money(total.gross, total.currency) : t('cfg.roomNoTotal'));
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
    isOpen: () => box.hidden === false,
    frame: () => view?.frameRoom(),
    quoteBody() {
      if (!view) return null;
      const list = [...items].flatMap(([id, c]) => {
        const at = view!.placeOf(id);
        return at ? [{ product: c.cfg.product.id, values: c.values, quantity: c.quantity, extras: [...c.extras], ...at }] : [];
      });
      return list.length ? { room: view.room, items: list } : null;
    },
    picture() {
      const src = view?.picture();
      return src ? fitJpeg(src, SNAPSHOT_MAX_CHARS) : null;
    },
    async load(layout) {
      const r = layout.room;
      if (r.shape?.kind === 'rectangle') { width.value = String(r.shape.width); length.value = String(r.shape.length); }
      floor.value = r.floorColor;
      walls.value = r.wallColor;
      show(true, false);
      view!.setRoom(shape());
      view!.frameRoom();
      for (const id of [...items.keys()]) { view!.remove(id); items.delete(id); }
      for (const it of layout.items) {
        try {
          const cfg = await host.getConfig(it.product);
          const c = host.newConf(cfg);
          for (const input of cfg.inputs) if (it.values[input.id] !== undefined) c.values[input.id] = it.values[input.id];
          c.quantity = Math.max(1, it.quantity | 0);
          for (const code of it.extras) if (cfg.options.some((o) => o.code === code)) c.extras.add(code);
          await addConf(c, { x: it.x, z: it.z, rotation: it.rotation }, false);
        } catch (e) {
          say((e as Error).message);
        }
      }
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
