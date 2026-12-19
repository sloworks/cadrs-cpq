import { ApiError, call } from './api';
import { chooseLanguage, languageName, languageSwitch, t, useLanguage, type Key } from './i18n';
import { fromFolder, fromZip, type PackageFiles } from './package-reader';

/**
 * Admin pages: sign-in, quotes (with editing), products (package upload, publish, labels, owners), prices, extras, settings, users.
 * Controls a user may not use are disabled; the server checks the same rules (docs/admin-users.md).
 */

type Attrs = Record<string, string | boolean | undefined>;
const el = <K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Attrs = {}, ...kids: (Node | string)[]) => {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === true) e.setAttribute(k, '');
    else if (typeof v === 'string') e.setAttribute(k, v);
  }
  e.append(...kids);
  return e;
};
const input = (attrs: Attrs = {}) => el('input', attrs) as HTMLInputElement;

const admin = async <T>(method: string, path: string, body?: unknown): Promise<T> => {
  try {
    return await call<T>(`/api/admin${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', 'X-CPQ-Admin': '1' },
      body: body === undefined ? undefined : typeof body === 'string' || body instanceof Blob ? body : JSON.stringify(body),
    });
  } catch (e) {
    // A 401 on /login or /setup is a wrong password, not an ended session.
    if (e instanceof ApiError && e.status === 401 && me?.signedIn && path !== '/login' && path !== '/setup') signedOut(t('adm.sessionEnded'));
    throw e;
  }
};

/**
 * The largest request body the upload sends whole. sloworks.fi's hotel answers 413 to any body over
 * 1 MiB (measured 2026-12-19, docs/deploy.md), so anything bigger goes up in pieces of this size.
 */
const CHUNK = 512 * 1024;

/** Below this a 413 is not about the piece's size, so halving stops. */
const MIN_CHUNK = 64 * 1024;

/** Requests an upload keeps going at once; more mostly wait on the same connection. */
const PARALLEL = 4;

/** Runs `fn` when one of the PARALLEL slots is free. */
const slots = (() => {
  let free = PARALLEL;
  const waiting: (() => void)[] = [];
  return async <T>(fn: () => Promise<T>): Promise<T> => {
    if (free > 0) free--; else await new Promise<void>((r) => waiting.push(r));
    try { return await fn(); } finally { const next = waiting.shift(); if (next) next(); else free++; }
  };
})();

/** One upload request, tried three times unless the API refused it. */
const putPiece = async (id: string, at: number, piece: Blob): Promise<void> => {
  for (let attempt = 1; ; attempt++) {
    try {
      await slots(() => admin('PUT', `/uploads/${id}?offset=${at}`, piece));
      return;
    } catch (e) {
      // A refusal by the API (unknown upload, too big) or the hotel (413) won't change on a retry; a lost connection may.
      if (attempt >= 3 || (e instanceof ApiError && ((!e.refused && e.status < 500) || e.status === 413))) throw e;
      await new Promise((r) => setTimeout(r, attempt * 2000));
    }
  }
};

/**
 * Sends `body` to /uploads/{id} in pieces and returns the id. The first piece goes alone, halved on
 * a 413 down to MIN_CHUNK, and sets the size; the rest go PARALLEL at a time.
 */
const sendChunks = async (body: Blob, progress: (sent: number) => void): Promise<string> => {
  const id = [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, '0')).join('');
  let size = CHUNK;
  for (;;) {
    try {
      await putPiece(id, 0, body.slice(0, size));
      break;
    } catch (e) {
      if (!(e instanceof ApiError && e.status === 413 && size > MIN_CHUNK)) throw e;
      size /= 2;
    }
  }
  let sent = Math.min(size, body.size);
  progress(sent);
  const rest = [];
  for (let at = size; at < body.size; at += size) {
    const piece = body.slice(at, at + size);
    rest.push(putPiece(id, at, piece).then(() => progress(sent += piece.size)));
  }
  await Promise.all(rest);
  return id;
};

interface Me {
  signedIn: boolean; email: string | null; super: boolean; needsSetup: boolean; priceListId: string; languages: string[]; defaultLanguage: string;
  /** Settings › Sign-in: minutes without activity before sign-out, 0 for never. */
  idleMinutes: number;
}
interface Quote {
  id: string; createdAt: string; status: 'requested' | 'sent' | 'accepted'; expired: boolean; productId: string; productName: string; quantity: number;
  customerName: string; customerEmail: string; note: string | null; language: string; currency: string; gross: number; missing: string[];
  validUntil: string; sentAt: string | null; acceptedAt: string | null; editedAt: string | null; canEdit: boolean;
}
type Unit = 'each' | 'm2' | 'm' | 'fixed' | 'order';
interface QuoteLine { code: string; label: string; unit: Unit; factor: number; unitAmount: number; vatPercent: number; net?: number; group?: string; groupQuantity?: number; groupItem?: number }
interface QuotePrice { currency: string; lines: QuoteLine[]; missing: string[]; net: number; discount: number; vat: number; gross: number; discounts?: { label: string | null; percent?: number; amount: number }[] }
interface QuoteDetail {
  id: string; status: Quote['status']; expired: boolean; createdAt: string; productId: string; productName: string; partNumber: string | null;
  options: [string, string][]; note: string | null; customerName: string; customerEmail: string; quantity: number; language: string; price: QuotePrice;
  validUntil: string; message: string | null; sentAt: string | null; acceptedAt: string | null; editedAt: string | null; editedBy: string | null; canEdit: boolean;
}
interface LabelItem { target: string; kind: 'product' | 'input' | 'row'; parent?: string; package: Record<string, string>; edits: Record<string, string> }
interface LabelSheet { productId: string; version: string; canEdit: boolean; defaultLanguage: string; languages: string[]; items: LabelItem[]; orphans: { target: string; edits: Record<string, string> }[] }
interface Category { id: string; label: string; labels: Labels; products: string[] }
interface Product { id: string; name: string; published: string | null; hidden: boolean; priceLines: boolean; owners: string[]; categories: string[]; canEdit: boolean; versions: { version: string; status: string; createdAt: string; files: number; bytes: number; quotes: number }[] }
/** Labels by language; `label` is the default language's, kept for lists saved before languages. */
type Labels = Record<string, string>;
interface PriceLine { productId?: string | null; code: string; label: string | null; labels?: Labels; amount: number; unit: 'each' | 'm2' | 'm' | 'fixed'; vatPercent: number; editable?: boolean }
interface Discount { productId?: string | null; categoryId?: string | null; label?: string; labels?: Labels; percent?: number; amount?: number; minNet: number }
interface PriceList { id: string; currency: string; lines: PriceLine[]; discounts: Discount[]; canEditList?: boolean; products?: { id: string; name: string; codes: string[] }[] }
interface Extra { code: string; label: string; labels?: Labels; productId: string | null; always: boolean; hidden?: boolean; editable?: boolean }
interface User { email: string; super: boolean; active: boolean; createdAt: string }
type Settings = Record<string, string> & { defaultVatPercent?: number };

const root = document.getElementById('admin')!;
useLanguage(chooseLanguage());
let me: Me;

function decimals(currency: string): number {
  try { return new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions().maximumFractionDigits ?? 2; } catch { return 2; }
}
const major = (minor: number, currency: string) => (minor / 10 ** decimals(currency)).toFixed(decimals(currency));
function minor(typed: string, currency: string): number {
  const n = Number(typed.replace(/[\s ]/g, '').replace(',', '.'));
  if (!Number.isFinite(n)) throw new Error(t('adm.notAmount', { typed }));
  return Math.round(n * 10 ** decimals(currency));
}
const money = (m: number, c: string) => `${major(m, c)} ${c}`;

function flash(where: HTMLElement, text: string, ok = false): void {
  const p = el('p', { class: ok ? 'ok' : 'error', role: 'status' }, text);
  where.querySelector(':scope > .ok, :scope > .error')?.remove();
  where.prepend(p);
  if (ok) setTimeout(() => p.remove(), 4000);
}

async function start(): Promise<void> {
  me = await call<Me>('/api/admin/me');
  if (!me.signedIn) return signInPage();
  window.addEventListener('hashchange', route);
  watchIdle();
  route();
}

/** Shows the sign-in page in place of the admin pages, with why. */
function signedOut(why: string): void {
  if (!me.signedIn) return;
  me.signedIn = false;
  window.removeEventListener('hashchange', route);
  signInPage(why);
}

// Last input in any of this browser's admin tabs, so a tab left open does not sign out one in use.
const ACTIVITY_KEY = 'cpq-admin-activity';
const lastActivity = (): number => { try { return Number(localStorage.getItem(ACTIVITY_KEY)) || 0; } catch { return 0; } };

/**
 * Signs out after me.idleMinutes without input; the server also ends a session after that long without
 * requests, so input pings it while nothing is saved.
 */
function watchIdle(): void {
  const limit = me.idleMinutes * 60_000;
  if (!(limit > 0)) return;
  let mine = Date.now();
  let pinged = Date.now();
  const mark = () => {
    const now = Date.now();
    if (now - mine < 1000) return;
    mine = now;
    try { localStorage.setItem(ACTIVITY_KEY, String(now)); } catch { /* private mode: this tab's own time still counts */ }
    if (now - pinged >= Math.min(60_000, limit / 10)) {
      pinged = now;
      call<Me>('/api/admin/me').then((m) => { if (!m.signedIn) signedOut(t('adm.sessionEnded')); }).catch(() => {});
    }
  };
  for (const type of ['pointerdown', 'pointermove', 'keydown', 'wheel', 'touchstart']) window.addEventListener(type, mark, { capture: true, passive: true });
  try { localStorage.setItem(ACTIVITY_KEY, String(mine)); } catch { /* see mark */ }
  const check = () => {
    if (!me.signedIn) return;
    const left = Math.max(mine, lastActivity()) + limit - Date.now();
    if (left > 0) { setTimeout(check, Math.min(left + 250, 60_000)); return; }
    admin('POST', '/logout').catch(() => {});
    signedOut(t('adm.idleSignedOut', { minutes: me.idleMinutes }));
  };
  setTimeout(check, Math.min(limit, 60_000));
}

function signInPage(notice?: string): void {
  const email = input({ type: 'email', autocomplete: 'username', required: true });
  const password = input({ type: 'password', autocomplete: me.needsSetup ? 'new-password' : 'current-password', required: true, minlength: '12' });
  const token = input({ type: 'password', autocomplete: 'off', required: true });
  const form = el('form', { class: 'signin' },
    el('header', { class: 'top' }, el('h1', {}, t(me.needsSetup ? 'adm.setupTitle' : 'adm.signIn')), languageSwitch()),
    ...(me.needsSetup ? [el('p', {}, t('adm.setupHint')), el('label', {}, t('adm.setupToken'), token)] : []),
    el('label', {}, t('adm.email'), email),
    el('label', {}, t(me.needsSetup ? 'adm.newPassword' : 'adm.password'), password),
    el('button', { type: 'submit' }, t(me.needsSetup ? 'adm.createSignIn' : 'adm.signIn')));
  form.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    try {
      await admin('POST', me.needsSetup ? '/setup' : '/login',
        { email: email.value, password: password.value, ...(me.needsSetup ? { token: token.value } : {}) });
      location.reload();
    } catch (e) { flash(form, (e as Error).message); }
  });
  root.replaceChildren(form);
  if (notice) flash(form, notice);
}

const pages: Record<string, [Key, (main: HTMLElement) => Promise<void>]> = {
  quotes: ['adm.quotes', quotesPage],
  products: ['adm.products', productsPage],
  prices: ['adm.prices', pricesPage],
  extras: ['adm.extras', extrasPage],
  settings: ['adm.settings', settingsPage],
  users: ['adm.users', usersPage],
};

/** Disables every field and button in a box, for what the signed-in user may only read. */
function readOnly(box: HTMLElement): void {
  box.querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement | HTMLButtonElement>('input, select, textarea, button').forEach((f) => { f.disabled = true; });
}

async function route(): Promise<void> {
  const editing = /^#quote\/([A-Za-z0-9]+)$/.exec(location.hash)?.[1];
  const name = editing ? 'quotes' : location.hash.slice(1) in pages ? location.hash.slice(1) : 'quotes';
  const signOut = el('button', { type: 'button', class: 'link' }, t('adm.signOut'));
  signOut.addEventListener('click', async () => { await admin('POST', '/logout'); location.reload(); });
  const nav = el('nav', {}, ...Object.entries(pages).map(([k, [label]]) => el('a', { href: `#${k}`, class: k === name ? 'current' : undefined }, t(label))),
    el('span', { class: 'who' }, `${me.email ?? ''}${me.super ? ` (${t('adm.superAdminLower')})` : ''}`), signOut, languageSwitch());
  const main = el('section', {}, t('adm.loading'));
  root.replaceChildren(nav, main);
  try { await (editing ? quoteEditPage(main, editing) : pages[name][1](main)); } catch (e) { main.replaceChildren(); flash(main, (e as Error).message); }
}

async function quotesPage(main: HTMLElement): Promise<void> {
  const [quotes, categories] = await Promise.all([admin<Quote[]>('GET', '/quotes'), admin<Category[]>('GET', '/categories')]);
  const status = (q: Quote) => q.status === 'accepted' ? t('adm.statusAccepted', { date: q.acceptedAt?.slice(0, 10) ?? '' }) : q.expired ? t('adm.statusExpired')
    : q.status === 'sent' ? t('adm.statusSent', { date: q.validUntil }) : t('adm.statusWaiting');
  const rows = quotes.map((q) => {
    const actions = el('td', {}, el('a', { href: `/api/admin/quotes/${q.id}/pdf`, target: '_blank' }, 'PDF'));
    if (q.status !== 'accepted' && q.canEdit) {
      actions.append(' ', el('a', { href: `#quote/${q.id}` }, t('adm.edit')));
      const send = el('button', { type: 'button' }, t(q.status === 'sent' ? 'adm.sendAgain' : 'adm.sendToCustomer'));
      send.addEventListener('click', async () => {
        if (!confirm(t('adm.confirmSend', { id: q.id, email: q.customerEmail }))) return;
        try { await admin('POST', `/quotes/${q.id}/send`); route(); } catch (e) { flash(main, (e as Error).message); }
      });
      actions.append(' ', send);
    }
    return el('tr', { class: q.status },
      el('td', {}, q.createdAt.slice(0, 16).replace('T', ' ')),
      el('td', {}, q.id, el('div', { class: 'hint' }, languageName(q.language))),
      el('td', {}, q.customerName, el('br'), el('a', { href: `mailto:${q.customerEmail}` }, q.customerEmail), ...(q.note ? [el('div', { class: 'note' }, q.note)] : [])),
      el('td', {}, `${q.quantity} × ${q.productName}`),
      el('td', { class: 'n' }, money(q.gross, q.currency), ...(q.missing.length ? [el('div', { class: 'error' }, t('adm.notPriced', { items: q.missing.join(', ') }))] : [])),
      el('td', {}, status(q), ...(q.editedAt ? [el('div', { class: 'hint' }, t('adm.edited', { date: q.editedAt.slice(0, 10) }))] : [])),
      actions);
  });
  const filter = filterBar(categories, rows.map((tr, i) => {
    const q = quotes[i];
    return { el: tr, cats: categoriesOf(categories, q.productId), text: lower(q.id, q.customerName, q.customerEmail, q.productName, q.productId, q.note, status(q)) };
  }), 'adm.searchQuotes');
  main.replaceChildren(el('h1', {}, t('adm.quotes')), ...(quotes.length
    ? [filter.bar, el('table', {}, el('thead', {}, el('tr', {}, ...heads('adm.dateUtc', 'adm.quote', 'adm.customer', 'adm.product', 'adm.total', 'adm.status', ''))), el('tbody', {}, ...rows))]
    : [el('p', {}, t('adm.noQuotes'))]));
  filter.apply();
}

/** What the category tabs and search box of a list page hide or show; kept across pages. */
const view = { category: '', search: '' };
/** A sections or rows the filter shows or hides: its categories and its searchable text. */
interface Filterable { el: HTMLElement; cats: string[]; text: string }

/**
 * Category tabs and a search box over `items`, as on the customer page: the shown items are those in the
 * picked category whose text has every typed word. Call `apply` once the items are in place.
 */
function filterBar(categories: Category[], items: Filterable[], placeholder: Key): { bar: HTMLElement; apply: () => void } {
  if (!categories.some((c) => c.id === view.category)) view.category = '';
  const search = input({ type: 'search', placeholder: t(placeholder), value: view.search, 'aria-label': t('adm.search') });
  const tabs = el('div', { class: 'categories', role: 'tablist' });
  const count = el('span', { class: 'hint' });
  const apply = () => {
    const words = view.search.toLowerCase().split(/\s+/).filter(Boolean);
    let shown = 0;
    for (const it of items) {
      const ok = (view.category === '' || it.cats.includes(view.category)) && words.every((w) => it.text.includes(w));
      it.el.hidden = !ok;
      if (ok) shown++;
    }
    count.textContent = t('adm.shown', { shown, count: items.length });
  };
  const render = () => tabs.replaceChildren(...[{ id: '', label: t('adm.allCategories') }, ...categories].map((c) => {
    const b = el('button', { type: 'button', role: 'tab', class: c.id === view.category ? 'on' : '', 'aria-selected': String(c.id === view.category) }, c.label);
    b.addEventListener('click', () => { view.category = c.id; render(); apply(); });
    return b;
  }));
  search.addEventListener('input', () => { view.search = search.value; apply(); });
  render();
  return { bar: el('div', { class: 'filter-bar' }, ...(categories.length > 1 ? [tabs] : []), el('div', { class: 'filter-row' }, search, ' ', count)), apply };
}
const lower = (...parts: (string | null | undefined)[]) => parts.filter(Boolean).join(' ').toLowerCase();
/** Ids of the categories a product is in. */
const categoriesOf = (categories: Category[], productId: string) => categories.filter((c) => c.products.includes(productId)).map((c) => c.id);
/** Sections the admin opened, so a reload after a save keeps them open. */
const opened = new Set<string>();
function remembered(key: string, summary: HTMLElement, ...body: (Node | string)[]): HTMLDetailsElement {
  const d = el('details', { class: 'fold' }, summary, ...body) as HTMLDetailsElement;
  d.open = opened.has(key);
  d.addEventListener('toggle', () => { if (d.open) opened.add(key); else opened.delete(key); });
  return d;
}

/** Table header cells; '' is an empty one. */
const heads = (...keys: (Key | '')[]) => keys.map((k) => el('th', {}, k === '' ? '' : t(k)));

const UNITS: [Unit, Key][] = [['each', 'adm.unitEachProduct'], ['m2', 'adm.unitM2Product'], ['m', 'adm.unitMProduct'], ['fixed', 'adm.unitOnceProduct'], ['order', 'adm.unitOnceOrder']];

/** The browser's figures are a preview; the server prices the saved quote again. */
function previewTotals(lines: QuoteLine[], quantity: number, discount: number): { net: number; discount: number; vat: number; gross: number } {
  const nets = lines.map((l) => Math.round(l.unitAmount * l.factor) * (l.unit === 'order' ? 1 : quantity));
  const net = nets.reduce((a, b) => a + b, 0);
  const d = Math.max(0, Math.min(discount, net));
  const vat = Math.round(lines.reduce((sum, l, i) => sum + (net > 0 ? nets[i] - d * nets[i] / net : 0) * l.vatPercent / 100, 0));
  return { net, discount: d, vat, gross: net - d + vat };
}

async function quoteEditPage(main: HTMLElement, id: string): Promise<void> {
  const q = await admin<QuoteDetail>('GET', `/quotes/${id}`);
  const cur = q.price.currency;
  const back = el('a', { href: '#quotes' }, `← ${t('adm.quotes')}`);
  if (q.status === 'accepted') {
    main.replaceChildren(back, el('h1', {}, `${t('adm.quote')} ${q.id}`), el('p', {}, t('adm.acceptedLocked', { date: q.acceptedAt?.slice(0, 10) ?? '' })));
    return;
  }
  if (!q.canEdit) {
    main.replaceChildren(back, el('h1', {}, `${t('adm.quote')} ${q.id}`), el('p', {}, `${t('adm.quoteNotYours', { product: q.productName })} `,
      el('a', { href: `/api/admin/quotes/${q.id}/pdf`, target: '_blank' }, 'PDF')));
    return;
  }
  const name = input({ value: q.customerName, required: true });
  const email = input({ type: 'email', value: q.customerEmail, required: true });
  const quantity = input({ type: 'number', min: '1', max: '100000', step: '1', value: String(q.quantity), class: 'n', required: true });
  const discount = input({ value: major(q.price.discount, cur), class: 'n', inputmode: 'decimal' });
  const validUntil = input({ type: 'date', value: q.validUntil < new Date().toISOString().slice(0, 10) ? '' : q.validUntil, min: new Date().toISOString().slice(0, 10), required: true });
  const message = el('textarea', { rows: '3', maxlength: '4000' }) as HTMLTextAreaElement;
  message.value = q.message ?? '';
  const lines = el('tbody');
  const missingBox = el('p');
  const totals = el('table', { class: 'totals' });
  let missing = [...q.price.missing];

  const readLine = (tr: HTMLTableRowElement): QuoteLine => {
    const [code, label, factor, amount, vat] = [...tr.querySelectorAll('input')].map((i) => i.value.trim());
    const f = Number(factor.replace(',', '.'));
    const v = Number(vat.replace(',', '.'));
    // The row the customer sees for a product whose lines are hidden rides along unchanged.
    const group = tr.dataset.group ? JSON.parse(tr.dataset.group) as Pick<QuoteLine, 'group' | 'groupQuantity' | 'groupItem'> : {};
    return { code, label, unit: tr.querySelector('select')!.value as Unit, factor: f, unitAmount: minor(amount || '0', cur), vatPercent: v, ...group };
  };
  const readLines = () => [...lines.rows].map(readLine);

  const refresh = () => {
    let sums;
    let ls: QuoteLine[];
    try {
      ls = readLines();
      const qty = Math.max(1, Math.floor(Number(quantity.value) || 1));
      [...lines.rows].forEach((tr, i) => {
        const l = ls[i];
        tr.querySelector('.amount')!.textContent = Number.isFinite(l.factor) ? money(Math.round(l.unitAmount * l.factor) * (l.unit === 'order' ? 1 : qty), cur) : '';
      });
      sums = previewTotals(ls, qty, minor(discount.value || '0', cur));
    } catch { totals.replaceChildren(el('tr', {}, el('td', { class: 'error' }, t('adm.checkAmounts')))); return; }
    const row = (k: Key, v: number, strong = false) => el('tr', {}, el('th', {}, t(k)), el('td', { class: 'n' }, strong ? el('strong', {}, money(v, cur)) : money(v, cur)));
    totals.replaceChildren(row('adm.subtotal', sums.net), ...(sums.discount ? [row('adm.discount', -sums.discount)] : []), row('adm.totalExVat', sums.net - sums.discount),
      row('adm.vat', sums.vat), row('adm.total', sums.gross, true));
    const priced = new Set(ls.map((l) => l.code));
    const open = missing.filter((c) => !priced.has(c));
    missingBox.replaceChildren(...(open.length ? [el('span', { class: 'error' }, `${t('adm.notPricedLabel')} `), ...open.flatMap((c) => {
      const price = el('button', { type: 'button' }, t('adm.priceItem', { code: c }));
      price.addEventListener('click', () => { lineRow({ code: c, label: c, unit: 'each', factor: 1, unitAmount: 0, vatPercent: lines.rows.length ? readLine(lines.rows[0]).vatPercent : 25.5 }); refresh(); });
      const drop = el('button', { type: 'button', class: 'link', title: t('adm.leaveOff', { code: c }) }, '✕');
      drop.addEventListener('click', () => { missing = missing.filter((m) => m !== c); refresh(); });
      return [price, drop, ' '];
    })] : []));
  };

  const lineRow = (l: QuoteLine) => {
    const unit = el('select', {}, ...UNITS.map(([v, k]) => el('option', { value: v }, t(k)))) as HTMLSelectElement;
    unit.value = l.unit;
    const remove = el('button', { type: 'button', class: 'link', title: t('adm.remove') }, '✕');
    const tr = el('tr', {},
      el('td', {}, input({ value: l.code, class: 'code', maxlength: '64' })),
      el('td', {}, input({ value: l.label, required: true, maxlength: '255' })),
      el('td', {}, input({ value: String(l.factor), class: 'n', inputmode: 'decimal', required: true })),
      el('td', {}, unit),
      el('td', {}, input({ value: major(l.unitAmount, cur), class: 'n', inputmode: 'decimal', required: true })),
      el('td', {}, input({ value: String(l.vatPercent), class: 'n', inputmode: 'decimal', required: true })),
      el('td', { class: 'n amount' }),
      el('td', {}, remove));
    if (l.group) tr.dataset.group = JSON.stringify({ group: l.group, groupQuantity: l.groupQuantity, groupItem: l.groupItem });
    remove.addEventListener('click', () => { tr.remove(); refresh(); });
    lines.append(tr);
  };
  q.price.lines.forEach(lineRow);
  const add = el('button', { type: 'button' }, t('adm.addLine'));
  add.addEventListener('click', () => { lineRow({ code: '', label: '', unit: 'order', factor: 1, unitAmount: 0, vatPercent: q.price.lines[0]?.vatPercent ?? 25.5 }); refresh(); });

  const save = el('button', { type: 'submit', class: 'primary', value: 'save' }, t('adm.save'));
  const saveSend = el('button', { type: 'submit', value: 'send' }, t('adm.saveSend'));
  const form = el('form', { class: 'quote-edit' },
    back,
    el('h1', {}, `${t('adm.quote')} ${q.id}`),
    el('p', { class: 'hint' }, `${t('adm.requested', { at: q.createdAt.slice(0, 16).replace('T', ' '), language: languageName(q.language) })} `,
      q.status === 'sent' ? t('adm.sentNewLink', { date: q.sentAt?.slice(0, 10) ?? '' }) : t('adm.notSent'),
      ...(q.editedAt ? [` ${t('adm.lastEdited', { at: q.editedAt.slice(0, 16).replace('T', ' '), by: q.editedBy ?? '' })}`] : []), ' ',
      el('a', { href: `/api/admin/quotes/${q.id}/pdf`, target: '_blank' }, t('adm.currentPdf'))),
    el('div', { class: 'pair-grid' },
      el('label', {}, t('adm.customerName'), name), el('label', {}, t('adm.customerEmail'), email)),
    ...(q.note ? [el('p', { class: 'note' }, t('adm.customerMessage', { note: q.note }))] : []),
    el('h2', {}, `${q.productName}${q.partNumber ? ` (${q.partNumber})` : ''}`),
    el('table', { class: 'options' }, el('tbody', {}, ...q.options.map(([k, v]) => el('tr', {}, el('th', {}, k), el('td', {}, v))))),
    el('p', { class: 'hint' }, t('adm.configurationFixed')),
    el('label', { class: 'inline' }, `${t('adm.quantity')} `, quantity),
    el('h2', {}, t('adm.priceLines')),
    el('table', { class: 'lines' }, el('thead', {}, el('tr', {}, ...heads('adm.code', 'adm.description', 'adm.quantity', 'adm.unit'),
      el('th', {}, t('adm.unitPriceIn', { currency: cur })), ...heads('adm.vatPercent', 'adm.amount', ''))), lines),
    ...(q.price.lines.some((l) => l.group) ? [el('p', { class: 'hint' }, t('adm.groupedLines'))] : []),
    add, missingBox,
    el('label', { class: 'inline' }, `${t('adm.discountIn', { currency: cur })} `, discount),
    ...(q.price.discounts?.length ? [el('p', { class: 'hint' }, t('adm.discountsFrom', {
      list: q.price.discounts.map((d) => `${d.label || t('adm.discount')}${d.percent !== undefined ? ` −${d.percent} %` : ''} −${money(d.amount, cur)}`).join(', ') }))] : []),
    totals,
    el('label', {}, `${t('adm.validUntil')} `, validUntil),
    el('label', {}, t('adm.messageToCustomer'), message),
    el('p', {}, save, ' ', saveSend));
  form.addEventListener('input', refresh);
  form.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const send = (ev as SubmitEvent).submitter === saveSend;
    try {
      const ls = readLines();
      ls.forEach((l, i) => { if (!Number.isFinite(l.factor) || !Number.isFinite(l.vatPercent)) throw new Error(t('adm.lineNumbers', { n: i + 1 })); });
      if (send && !confirm(t('adm.confirmSaveSend', { id: q.id, email: email.value }))) return;
      await admin('PUT', `/quotes/${q.id}`, {
        customerName: name.value, customerEmail: email.value, quantity: Number(quantity.value), lines: ls,
        discount: minor(discount.value || '0', cur), missing, validUntil: validUntil.value, message: message.value,
      });
      if (send) await admin('POST', `/quotes/${q.id}/send`);
      if (send) { location.hash = '#quotes'; return; }
      await quoteEditPage(main, id);
      flash(main, t('adm.savedPdf'), true);
    } catch (e) { flash(form, (e as Error).message); }
  });
  main.replaceChildren(form);
  refresh();
}

/** Labels the customer reads: the package's from CADrs, unless the admin wrote one; an edit stays over new package versions. */
async function labelsEditor(box: HTMLElement, productId: string, language?: string): Promise<void> {
  const sheet = await admin<LabelSheet>('GET', `/products/${encodeURIComponent(productId)}/labels`);
  const lang = language ?? sheet.defaultLanguage;
  const langs = sheet.languages.includes(lang) ? sheet.languages : [...sheet.languages, lang];
  const pick = el('select', {}, ...langs.map((l) => el('option', { value: l }, `${languageName(l)} (${l})`))) as HTMLSelectElement;
  pick.value = lang;
  pick.addEventListener('change', () => labelsEditor(box, productId, pick.value));
  const newLang = input({ placeholder: t('adm.languageExample'), size: '5', pattern: '[a-z]{2}(-[A-Z]{2})?' });
  const addLang = el('button', { type: 'button' }, t('adm.addLanguage'));
  addLang.addEventListener('click', () => { if (/^[a-z]{2}(-[A-Z]{2})?$/.test(newLang.value)) labelsEditor(box, productId, newLang.value); else flash(box, t('adm.languageCode')); });

  const fields = new Map<string, HTMLInputElement>();
  const rows = sheet.items.map((it) => {
    const fromPackage = it.package[lang];
    const shown = fromPackage ?? it.package[sheet.defaultLanguage] ?? Object.values(it.package)[0] ?? '';
    const f = input({ value: it.edits[lang] ?? '', placeholder: shown, maxlength: '255' });
    fields.set(it.target, f);
    const what = it.kind === 'product' ? t('adm.productName') : it.kind === 'input' ? t('adm.option') : t('adm.choiceOf', { option: it.parent ?? '' });
    return el('tr', {}, el('td', {}, what), el('td', {}, fromPackage ?? el('span', { class: 'hint' }, t('adm.noPackageLabel', { label: shown, language: languageName(lang) }))), el('td', {}, f));
  });
  const orphans = sheet.orphans.map((o) => {
    const drop = el('button', { type: 'button' }, t('adm.remove'));
    drop.addEventListener('click', async () => {
      try {
        for (const l of Object.keys(o.edits)) await admin('PUT', `/products/${encodeURIComponent(productId)}/labels`, { target: o.target, language: l, text: '' });
        await labelsEditor(box, productId, lang);
      } catch (e) { flash(box, (e as Error).message); }
    });
    return el('li', {}, el('code', {}, o.target), ` ${Object.entries(o.edits).map(([l, text]) => `${l}: ${text}`).join(', ')} `, drop);
  });
  const form = el('form', { class: 'labels' },
    el('p', {}, `${t('adm.language')} `, pick, ' ', newLang, ' ', addLang),
    el('p', { class: 'hint' }, t('adm.labelsHint', { version: sheet.version })),
    el('table', {}, el('thead', {}, el('tr', {}, ...heads('', 'adm.fromCadrs'), el('th', {}, t('adm.yourLabel', { language: languageName(lang) })))), el('tbody', {}, ...rows)),
    ...(orphans.length ? [el('p', { class: 'hint' }, t('adm.orphans')), el('ul', {}, ...orphans)] : []),
    el('p', {}, el('button', { type: 'submit', class: 'primary' }, t('adm.saveLabels'))));
  form.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    try {
      await admin('PUT', `/products/${encodeURIComponent(productId)}/labels`, { language: lang, labels: Object.fromEntries([...fields].map(([target, f]) => [target, f.value])) });
      await labelsEditor(box, productId, lang);
      flash(box, t('adm.labelsSaved'), true);
    } catch (e) { flash(form, (e as Error).message); }
  });
  if (!sheet.canEdit) {
    readOnly(form);
    pick.disabled = false;
  }
  box.replaceChildren(form);
}

/** Owners of a product: they and super admins may change it. */
function ownersEditor(box: HTMLElement, p: Product, users: User[], done: () => void): void {
  const boxes = users.filter((u) => u.active || p.owners.includes(u.email)).map((u) => {
    const c = input({ type: 'checkbox', value: u.email, checked: p.owners.includes(u.email) });
    return el('label', { class: 'check' }, c, ` ${u.email}${u.active ? '' : ` (${t('adm.deactivatedLower')})`}`);
  });
  const form = el('form', { class: 'owners' }, el('p', { class: 'hint' }, t('adm.ownersHint')),
    ...boxes, el('p', {}, el('button', { type: 'submit', class: 'primary' }, t('adm.saveOwners'))));
  form.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    try {
      await admin('PUT', `/products/${encodeURIComponent(p.id)}/owners`, { owners: [...form.querySelectorAll<HTMLInputElement>('input:checked')].map((c) => c.value) });
      done();
    } catch (e) { flash(form, (e as Error).message); }
  });
  box.replaceChildren(form);
}

/** The categories table: a super admin renames, orders, adds and removes; others read it. */
function categoriesEditor(categories: Category[], reload: () => Promise<void>): HTMLElement {
  const body = el('tbody');
  const row = (c: Partial<Category> = {}) => {
    const up = el('button', { type: 'button', class: 'link', title: t('adm.moveUp') }, '↑');
    up.addEventListener('click', () => { const tr = up.closest('tr')!; if (tr.previousElementSibling) body.insertBefore(tr, tr.previousElementSibling); });
    const tr = el('tr', {}, ...labelCells(c.labels, c.label, true), el('td', { class: 'n' }, String(c.products?.length ?? 0)), el('td', {}, up), removeCell());
    tr.dataset.id = c.id ?? '';
    if (!me.super) readOnly(tr);
    body.append(tr);
  };
  categories.forEach((c) => row(c));
  const add = el('button', { type: 'button' }, t('adm.addCategory'));
  add.addEventListener('click', () => row());
  const form = el('form', { class: 'categories' },
    el('p', { class: 'hint' }, t('adm.categoriesHint')),
    el('table', {}, el('thead', {}, el('tr', {}, ...labelHeads('adm.categoryName'), ...heads('adm.productCount', '', ''))), body),
    ...(me.super ? [add, ' ', el('button', { type: 'submit', class: 'primary' }, t('adm.saveCategories'))] : []));
  form.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    try {
      await admin('PUT', '/categories', [...body.rows].map((tr) => ({ ...(tr.dataset.id ? { id: tr.dataset.id } : {}), labels: readLabels(tr) })));
      await reload();
      flash(document.querySelector('main')!, t('adm.categoriesSaved'), true);
    } catch (e) { flash(form, (e as Error).message); }
  });
  return el('details', { class: 'categories-box' }, el('summary', {}, t('adm.categories'), ' ', el('span', { class: 'hint' }, categories.map((c) => c.label).join(', '))), form);
}

/** A product's category checkboxes; saving refuses none. */
function productCategories(p: Product, categories: Category[]): HTMLElement {
  const box = el('span', { class: 'product-categories' }, `${t('adm.categories')}: `);
  for (const c of categories) {
    const cb = input({ type: 'checkbox', value: c.id, checked: p.categories.includes(c.id) });
    cb.disabled = !p.canEdit;
    cb.addEventListener('change', async () => {
      const ids = [...box.querySelectorAll<HTMLInputElement>('input:checked')].map((i) => i.value);
      try {
        p.categories = (await admin<{ categories: string[] }>('PUT', `/products/${encodeURIComponent(p.id)}/categories`, { categories: ids })).categories;
      } catch (e) {
        cb.checked = !cb.checked;
        flash(box, (e as Error).message);
      }
    });
    box.append(el('label', { class: 'check' }, cb, ` ${c.label}`), ' ');
  }
  return box;
}

async function productsPage(main: HTMLElement): Promise<void> {
  const [products, users, categories] = await Promise.all([admin<Product[]>('GET', '/products'), admin<User[]>('GET', '/users'), admin<Category[]>('GET', '/categories')]);
  const progress = el('p', { role: 'status' });
  const owners = el('span', { class: 'owner-picks' }, ...users.filter((u) => u.active && u.email !== me.email).map((u) =>
    el('label', { class: 'check' }, input({ type: 'checkbox', value: u.email }), ` ${u.email}`)));
  const publish = input({ type: 'checkbox', checked: true });
  const zip = input({ type: 'file', accept: '.cadrs-product,.zip' });
  const folder = input({ type: 'file' });
  folder.setAttribute('webkitdirectory', '');
  const upload = async (read: () => Promise<PackageFiles>) => {
    try {
      progress.textContent = t('adm.reading');
      const pkg = await read();
      const extra = [...owners.querySelectorAll<HTMLInputElement>('input:checked')].map((c) => c.value).join(',');
      const query = extra ? [`owners=${encodeURIComponent(extra)}`] : [];
      const manifest = new Blob([pkg.manifest]);
      // A body sent whole that still gets a 413 (a hotel stricter than CHUNK) goes again in pieces.
      const tooLarge = (e: unknown) => e instanceof ApiError && e.status === 413;
      let start: { product: string; version: string; needed: string[] };
      const startChunked = async () => admin<typeof start>('POST', `/packages?${[...query, `upload=${await sendChunks(manifest, () => {})}`].join('&')}`);
      try {
        start = manifest.size > CHUNK ? await startChunked()
          : await admin<typeof start>('POST', `/packages${query.length ? `?${query.join('&')}` : ''}`, pkg.manifest).catch((e) => {
            if (tooLarge(e)) return startChunked();
            throw e;
          });
      } catch (e) { throw new Error(`product.json: ${(e as Error).message}`); }
      const rel = `/packages/${encodeURIComponent(start.product)}/${encodeURIComponent(start.version)}`;
      let done = 0;
      const sendFile = async (path: string) => {
        progress.textContent = t('adm.sending', { n: done + 1, count: start.needed.length, path });
        const bytes = await pkg.read(path);
        const fileUrl = `${rel}/files/${path.split('/').map(encodeURIComponent).join('/')}`;
        const mb = (n: number) => (n / 1e6).toFixed(1);
        const putChunked = async () => {
          const id = await sendChunks(bytes, (sent) => {
            progress.textContent = t('adm.sendingPart', { n: done + 1, count: start.needed.length, path, sent: mb(sent), total: mb(bytes.size) });
          });
          await admin('PUT', `${fileUrl}?upload=${id}`);
        };
        try {
          if (bytes.size > CHUNK) await putChunked();
          else await slots(() => admin('PUT', fileUrl, bytes)).catch((e) => {
            if (tooLarge(e)) return putChunked();
            throw e;
          });
        } catch (e) { throw new Error(`${path}: ${(e as Error).message}`); }
        done++;
      };
      // Files go PARALLEL at a time (slots() caps the requests); a large file's pieces share the same slots.
      const queue = [...start.needed];
      await Promise.all(Array.from({ length: PARALLEL }, async () => {
        for (let path = queue.shift(); path !== undefined; path = queue.shift()) await sendFile(path);
      }));
      if (publish.checked) await admin('POST', `${rel}/publish`);
      progress.textContent = '';
      await productsPage(main);
      flash(main, t(publish.checked ? 'adm.uploadedInUse' : 'adm.uploaded', { product: start.product, version: start.version, count: start.needed.length }), true);
    } catch (e) { progress.textContent = ''; flash(main, (e as Error).message); }
  };
  zip.addEventListener('change', () => zip.files?.[0] && upload(() => fromZip(zip.files![0])));
  folder.addEventListener('change', () => folder.files?.length && upload(() => fromFolder(folder.files!)));

  const list = products.map((p) => {
    const labels = el('div');
    const editLabels = el('button', { type: 'button' }, t(p.canEdit ? 'adm.editLabels' : 'adm.viewLabels'));
    editLabels.addEventListener('click', () => labelsEditor(labels, p.id).catch((e) => flash(labels, (e as Error).message)));
    const editOwners = el('button', { type: 'button' }, t('adm.editOwners'));
    editOwners.addEventListener('click', () => ownersEditor(labels, p, users, () => productsPage(main)));
    const quotes = p.versions.reduce((n, v) => n + v.quotes, 0);
    const remove = el('button', { type: 'button', class: 'danger' }, t('adm.removeProduct'));
    remove.addEventListener('click', async () => {
      if (!confirm(t('adm.confirmRemoveProduct', { product: p.name, quotes }))) return;
      try {
        const r = await admin<{ quotes: number; removedFiles: number }>('POST', `/products/${encodeURIComponent(p.id)}/delete`);
        await productsPage(main);
        flash(main, t('adm.productRemoved', { product: p.name, quotes: r.quotes, count: r.removedFiles }), true);
      } catch (e) { flash(main, (e as Error).message); }
    });
    const catNames = categories.filter((c) => p.categories.includes(c.id)).map((c) => c.label).join(', ');
    // Unpublished keeps every version; customers neither see the product nor ask for quotes on it.
    const toggle = el('button', { type: 'button' }, t(p.hidden ? 'adm.publishProduct' : 'adm.unpublishProduct'));
    toggle.addEventListener('click', async () => {
      try {
        await admin('PUT', `/products/${encodeURIComponent(p.id)}/published`, { published: p.hidden });
        await productsPage(main);
        flash(main, t(p.hidden ? 'adm.productPublished' : 'adm.productUnpublished', { product: p.name }), true);
      } catch (e) { flash(main, (e as Error).message); }
    });
    const lineToggle = el('button', { type: 'button' }, t(p.priceLines ? 'adm.hidePriceLines' : 'adm.showPriceLines'));
    lineToggle.addEventListener('click', async () => {
      try {
        await admin('PUT', `/products/${encodeURIComponent(p.id)}/price-lines`, { shown: !p.priceLines });
        await productsPage(main);
        flash(main, t(p.priceLines ? 'adm.priceLinesHiddenSaved' : 'adm.priceLinesSaved', { product: p.name }), true);
      } catch (e) { flash(main, (e as Error).message); }
    });
    const state = p.hidden ? el('span', { class: 'badge off' }, t('adm.unpublished'))
      : p.published ? el('span', { class: 'badge on' }, t('adm.published')) : el('span', { class: 'badge off' }, t('adm.noVersionInUse'));
    return remembered(`product:${p.id}`, el('summary', {}, el('strong', {}, p.name), ' ', el('small', {}, p.id), ' ', state, ' ',
      el('span', { class: 'hint' }, catNames)),
      el('p', {}, p.published && !p.hidden ? el('a', { href: `/?product=${encodeURIComponent(p.id)}`, target: '_blank' }, t('adm.openPage'))
        : el('span', { class: 'hint' }, t(p.hidden ? 'adm.unpublishedHint' : 'adm.noVersionHint')), ' ',
        p.canEdit ? toggle : '', ' ', editLabels, ' ', p.canEdit ? editOwners : '', ' ', p.canEdit ? remove : ''),
      el('p', { class: 'hint' }, t('adm.ownersLine', { owners: p.owners.join(', ') || t('adm.noOwners') }) + (p.canEdit ? '' : ` ${t('adm.cannotChangeProduct')}`)),
      el('p', {}, productCategories(p, categories)),
      el('p', {}, el('span', { class: 'hint' }, t(p.priceLines ? 'adm.priceLinesShown' : 'adm.priceLinesHidden')), ' ', p.canEdit ? lineToggle : ''),
      labels,
      el('table', {}, el('thead', {}, el('tr', {}, ...heads('adm.version', 'adm.uploadedUtc', 'adm.files', 'adm.size', 'adm.status', ''))),
        el('tbody', {}, ...p.versions.map((v) => {
          const action = el('td', {});
          if (v.version === p.published) action.append(t('adm.inUse'));
          else if (!p.canEdit) action.append(v.status === 'ready' ? '' : t('adm.uploading'));
          else if (v.status === 'ready') {
            const b = el('button', { type: 'button' }, t('adm.useVersion'));
            b.addEventListener('click', async () => {
              try { await admin('POST', `/packages/${encodeURIComponent(p.id)}/${encodeURIComponent(v.version)}/publish`); productsPage(main); } catch (e) { flash(main, (e as Error).message); }
            });
            action.append(b);
          } else action.append(t('adm.uploadAgain'));
          if (v.version !== p.published && p.canEdit) {
            if (v.quotes > 0) action.append(' ', el('span', { class: 'hint' }, t(v.quotes === 1 ? 'adm.keptQuote' : 'adm.keptQuotes', { count: v.quotes })));
            else {
              const d = el('button', { type: 'button' }, t('adm.delete'));
              d.addEventListener('click', async () => {
                if (!confirm(t('adm.confirmDelete', { version: v.version, product: p.name }))) return;
                try {
                  const r = await admin<{ removedFiles: number }>('POST', `/packages/${encodeURIComponent(p.id)}/${encodeURIComponent(v.version)}/delete`);
                  await productsPage(main);
                  flash(main, t('adm.deleted', { product: p.name, version: v.version, count: r.removedFiles }), true);
                } catch (e) { flash(main, (e as Error).message); }
              });
              action.append(' ', d);
            }
          }
          return el('tr', {}, el('td', {}, el('code', {}, v.version)), el('td', {}, v.createdAt.slice(0, 16).replace('T', ' ')),
            el('td', { class: 'n' }, String(v.files)), el('td', { class: 'n' }, `${(v.bytes / 1e6).toFixed(1)} MB`), el('td', {}, v.status === 'ready' ? t('adm.ready') : t('adm.uploading')), action);
        }))));
  });
  const filter = filterBar(categories, list.map((d, i) => ({ el: d, cats: products[i].categories, text: lower(products[i].name, products[i].id) })), 'adm.searchProducts');
  main.replaceChildren(el('h1', {}, t('adm.products')),
    el('fieldset', { class: 'upload' }, el('legend', {}, t('adm.uploadLegend')),
      el('label', {}, `${t('adm.packageFile')} `, zip), el('label', {}, `${t('adm.packageFolder')} `, folder),
      el('label', {}, publish, ` ${t('adm.useWhenUploaded')}`),
      ...(owners.childElementCount ? [el('div', {}, `${t('adm.alsoOwnedBy')} `, owners)] : []), progress,
      el('p', { class: 'hint' }, `${t('adm.resumeHint')} ${t('adm.newVersionOwner')}`)),
    categoriesEditor(categories, () => productsPage(main)),
    ...(list.length ? [filter.bar, ...list] : [el('p', {}, t('adm.noProducts'))]));
  filter.apply();
}

/** One label input per language the CPQ writes in; a label saved before languages shows in the default language. */
function labelCells(labels: Labels | undefined, label: string | null | undefined, required = false): HTMLElement[] {
  const all: Labels = labels && Object.keys(labels).length ? labels : label ? { [me.defaultLanguage]: label } : {};
  return me.languages.map((l) => el('td', {}, input({ value: all[l] ?? '', class: 'label', 'data-lang': l, maxlength: '255',
    required: required && l === me.defaultLanguage, 'aria-label': `${t('adm.label')} (${languageName(l)})` })));
}
const labelHeads = (key: Key) => me.languages.map((l) => el('th', {}, `${t(key)} (${l.toUpperCase()})`));
const readLabels = (tr: HTMLTableRowElement): Labels =>
  Object.fromEntries([...tr.querySelectorAll<HTMLInputElement>('input.label')].map((i) => [i.dataset.lang!, i.value.trim()]));
const field = (tr: HTMLTableRowElement, cls: string) => tr.querySelector<HTMLInputElement>(`input.${cls}`)!.value.trim();

async function pricesPage(main: HTMLElement): Promise<void> {
  const [list, settings, extras, categories] = await Promise.all([admin<PriceList>('GET', `/price-lists/${me.priceListId}`), admin<Settings>('GET', '/settings'),
    admin<Extra[]>('GET', '/options'), admin<Category[]>('GET', '/categories')]);
  const discBody = el('tbody');
  const cur = () => list.currency;
  const extraCodes = new Set(extras.map((x) => x.code));

  const lineRow = (body: HTMLTableSectionElement, l: Partial<PriceLine> = {}) => {
    const units: [string, Key][] = [['each', 'adm.unitEach'], ['m2', 'adm.unitM2'], ['m', 'adm.unitM'], ['fixed', 'adm.unitOnceProduct']];
    const unit = el('select', {}, ...units.map(([v, k]) => el('option', { value: v }, t(k)))) as HTMLSelectElement;
    unit.value = l.unit ?? 'each';
    const tr = el('tr', {},
      el('td', {}, input({ value: l.code ?? '', class: 'code', required: true })),
      ...labelCells(l.labels, l.label),
      el('td', {}, unit),
      el('td', {}, input({ value: l.amount === undefined ? '' : major(l.amount, list.currency), class: 'n amount', inputmode: 'decimal', required: true })),
      el('td', {}, input({ value: String(l.vatPercent ?? settings.defaultVatPercent ?? 25.5), class: 'n vat', inputmode: 'decimal', size: '5' })),
      removeCell());
    if (l.editable === false) {
      readOnly(tr);
      tr.title = t('adm.priceCodeLocked');
    }
    body.append(tr);
    return tr;
  };

  // One section for the lines every product shares, then one per product with the codes its BOM uses.
  const products = [...(list.products ?? [])];
  for (const l of list.lines) {
    if (l.productId && !products.some((p) => p.id === l.productId)) products.push({ id: l.productId, name: l.productId, codes: [] });
  }
  const bodies: [string | null, HTMLTableSectionElement][] = [];
  const filterables: Filterable[] = [];
  const section = (productId: string | null, title: string, hint: string, codes: string[]) => {
    const body = el('tbody');
    body.dataset.product = productId ?? '';
    bodies.push([productId, body]);
    list.lines.filter((l) => (l.productId ?? null) === productId).forEach((l) => lineRow(body, l));
    const chips = el('p', { class: 'product-codes-row' });
    // Extras offered on this product (or, in the shared section, on every product) are priced here too.
    const ownExtras = extras.filter((x) => (x.productId ?? null) === productId).map((x) => x.code).sort();
    const wanted = [...new Set([...(productId ? ['BASE', ...[...codes].sort()] : []), ...ownExtras])];
    const summary = el('summary', {});
    const renderChips = () => {
      // A product's code is also priced by a line under All products.
      const have = new Set([...(productId ? [...bodies[0][1].rows] : []), ...body.rows].map((tr) => field(tr, 'code')));
      const missing = wanted.filter((c) => !have.has(c));
      summary.replaceChildren(el('strong', {}, title), ' ', el('span', { class: 'hint' }, t('adm.linesCount', { count: body.rows.length })),
        ...(missing.length ? [' ', el('span', { class: 'error' }, t('adm.missingCount', { count: missing.length }))] : []));
      if (!wanted.length) { chips.replaceChildren(); return; }
      const add = (c: string) => lineRow(body, { code: c, unit: c === 'BASE' || extraCodes.has(c) ? 'fixed' : 'each' });
      const all = el('button', { type: 'button', class: 'link' }, t('adm.addMissingCodes', { count: missing.length }));
      all.addEventListener('click', () => { missing.forEach(add); renderChips(); });
      chips.replaceChildren(el('span', { class: 'hint' }, `${t('adm.codesInBom')} `), ...wanted.map((c) => {
        if (have.has(c)) return el('span', { class: 'chip priced' }, `✓ ${c}`);
        const b = el('button', { type: 'button', class: 'chip' }, `+ ${c}`, ...(extraCodes.has(c) ? [el('small', {}, ` (${t('adm.extraChip')})`)] : []));
        b.addEventListener('click', () => { add(c); renderChips(); });
        return b;
      }), ...(missing.length > 1 ? [all] : []));
    };
    body.addEventListener('input', renderChips);
    body.addEventListener('click', (ev) => { if ((ev.target as HTMLElement).closest('button')) setTimeout(renderChips); });
    renderChips();
    const addLine = el('button', { type: 'button' }, t('adm.addPriceLine'));
    addLine.addEventListener('click', () => { lineRow(body); renderChips(); });
    const box = remembered(`prices:${productId ?? ''}`, summary, el('p', { class: 'hint' }, hint), chips,
      el('table', {}, el('thead', {}, el('tr', {}, ...heads('adm.code'), ...labelHeads('adm.label'), ...heads('adm.unit', 'adm.amount', 'adm.vatPercent', ''))), body), addLine);
    box.classList.add('price-section');
    if (productId) {
      const p = products.find((x) => x.id === productId);
      filterables.push({ el: box, cats: categoriesOf(categories, productId), text: lower(p?.name, productId, ...wanted, ...list.lines.filter((l) => l.productId === productId).map((l) => l.code)) });
    }
    return box;
  };
  const shared = section(null, t('adm.allProducts'), t('adm.allProductsHint'), []);
  const sections = products.map((p) => section(p.id, p.name, t('adm.productLinesHint'), p.codes));
  const filter = filterBar(categories, filterables, 'adm.searchPrices');

  const discRow = (d: Partial<Discount> = {}) => {
    const scope = el('select', { class: 'scope' }, el('option', { value: '' }, t('adm.allProducts')),
      el('optgroup', { label: t('adm.categories') }, ...categories.map((c) => el('option', { value: `c:${c.id}` }, c.label))),
      el('optgroup', { label: t('adm.products') }, ...products.map((p) => el('option', { value: `p:${p.id}` }, p.name)))) as HTMLSelectElement;
    const want = d.productId ? `p:${d.productId}` : d.categoryId ? `c:${d.categoryId}` : '';
    // A removed product or category still shows, so saving does not widen the discount to every product.
    if (want && ![...scope.options].some((o) => o.value === want)) scope.append(el('option', { value: want }, t('adm.removedScope', { id: want.slice(2) })));
    scope.value = want;
    const kind = el('select', {}, el('option', { value: 'percent' }, '%'), el('option', { value: 'amount' }, t('adm.amountKind'))) as HTMLSelectElement;
    kind.value = d.amount !== undefined ? 'amount' : 'percent';
    discBody.append(el('tr', {},
      el('td', {}, scope),
      ...labelCells(d.labels, d.label),
      el('td', {}, el('div', { class: 'pair' }, input({ value: d.amount !== undefined ? major(d.amount, list.currency) : String(d.percent ?? ''), class: 'n value', inputmode: 'decimal', required: true }), kind)),
      el('td', {}, input({ value: major(d.minNet ?? 0, list.currency), class: 'n min', inputmode: 'decimal' })),
      removeCell()));
  };
  list.discounts.forEach((d) => discRow(d));
  const listLocked = list.canEditList === false;
  const addDisc = el('button', { type: 'button' }, t('adm.addDiscount'));
  addDisc.addEventListener('click', () => discRow());

  const form = el('form', {},
    el('h1', {}, t('adm.prices')),
    el('p', { class: 'hint' }, t('adm.pricesHint')),
    el('p', {}, el('strong', {}, t('adm.amountsIn', { currency: list.currency }))),
    shared,
    el('h2', {}, t('adm.products')),
    filter.bar,
    ...sections,
    el('h2', {}, t('adm.discounts')),
    el('p', { class: 'hint' }, t('adm.discountsHint')),
    el('table', {}, el('thead', {}, el('tr', {}, ...heads('adm.appliesTo'), ...labelHeads('adm.label'), ...heads('adm.discount', 'adm.minimumOrder', ''))), discBody), addDisc,
    ...(listLocked ? [el('p', { class: 'hint' }, t('adm.pricesLockedHint'))] : []),
    el('p', {}, el('button', { type: 'submit', class: 'primary' }, t('adm.savePrices'))));
  if (listLocked) {
    addDisc.disabled = true;
    readOnly(discBody);
  }
  form.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    try {
      const c = cur();
      const lines = bodies.flatMap(([productId, body]) => [...body.rows].map((tr) => ({
        productId, code: field(tr, 'code'), labels: readLabels(tr), unit: tr.querySelector('select')!.value,
        amount: minor(field(tr, 'amount'), c), vatPercent: Number(field(tr, 'vat').replace(',', '.')),
      })));
      const discounts = [...discBody.rows].map((tr) => {
        const value = field(tr, 'value');
        const kind = tr.querySelector<HTMLSelectElement>('select:not(.scope)')!.value;
        const scope = tr.querySelector<HTMLSelectElement>('select.scope')!.value;
        return { productId: scope.startsWith('p:') ? scope.slice(2) : null, categoryId: scope.startsWith('c:') ? scope.slice(2) : null, labels: readLabels(tr), minNet: minor(field(tr, 'min') || '0', c), ...(kind === 'amount' ? { amount: minor(value, c) } : { percent: Number(value.replace(',', '.')) }) };
      });
      await admin('PUT', `/price-lists/${me.priceListId}`, { lines, discounts });
      await pricesPage(main);
      flash(main, t('adm.pricesSaved'), true);
    } catch (e) { flash(form, (e as Error).message); }
  });
  main.replaceChildren(form);
  filter.apply();
}

function removeCell(): HTMLElement {
  const b = el('button', { type: 'button', class: 'link', title: t('adm.remove') }, '✕');
  b.addEventListener('click', () => b.closest('tr')!.remove());
  return el('td', {}, b);
}

async function extrasPage(main: HTMLElement): Promise<void> {
  const [extras, products, prices] = await Promise.all([
    admin<Extra[]>('GET', '/options'), admin<Product[]>('GET', '/products'), admin<PriceList>('GET', `/price-lists/${me.priceListId}`)]);
  const priced = new Map(prices.lines.map((l) => [l.code, l]));
  const body = el('tbody');
  const row = (x: Partial<Extra> = {}) => {
    const locked = x.editable === false;
    // A user offers an extra only on a product they own; the server refuses the rest.
    const choices = products.filter((p) => locked || p.canEdit || p.id === x.productId);
    const product = el('select', { class: 'product' }, ...(me.super || locked ? [el('option', { value: '' }, t('adm.allProducts'))] : []),
      ...choices.map((p) => el('option', { value: p.id }, p.name))) as HTMLSelectElement;
    product.value = x.productId ?? '';
    const always = el('select', { class: 'always' }, el('option', { value: '' }, t('adm.customerChooses')), el('option', { value: '1' }, t('adm.alwaysIncluded'))) as HTMLSelectElement;
    always.value = x.always ? '1' : '';
    const shown = el('select', { class: 'shown' }, el('option', { value: '' }, t('adm.shownToCustomers')), el('option', { value: '1' }, t('adm.hiddenFromCustomers'))) as HTMLSelectElement;
    shown.value = x.hidden ? '1' : '';
    const line = x.code ? priced.get(x.code) : undefined;
    body.append(el('tr', {},
      el('td', {}, input({ value: x.code ?? '', class: 'code', required: true })),
      ...labelCells(x.labels, x.label, true),
      el('td', {}, product),
      el('td', {}, always),
      el('td', {}, shown),
      el('td', {}, x.code ? (line ? money(line.amount, prices.currency) : el('span', { class: 'error' }, t('adm.noPriceLine'))) : ''),
      removeCell()));
    if (locked) readOnly(body.lastElementChild as HTMLElement);
  };
  extras.forEach((x) => row(x));
  const add = el('button', { type: 'button' }, t('adm.addExtra'));
  add.addEventListener('click', () => row());
  const form = el('form', {},
    el('h1', {}, t('adm.extras')),
    el('p', { class: 'hint' }, t('adm.extrasHint')),
    ...(me.super ? [] : [el('p', { class: 'hint' }, t('adm.extrasOwnerHint'))]),
    el('table', {}, el('thead', {}, el('tr', {}, ...heads('adm.code'), ...labelHeads('adm.labelForCustomer'), ...heads('adm.offeredOn', 'adm.inQuote', 'adm.customers', 'adm.price', ''))), body), add,
    el('p', {}, el('button', { type: 'submit', class: 'primary' }, t('adm.saveExtras'))));
  form.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    try {
      const list = [...body.rows].map((tr) => ({
        code: field(tr, 'code'), labels: readLabels(tr),
        productId: tr.querySelector<HTMLSelectElement>('select.product')!.value || null, always: tr.querySelector<HTMLSelectElement>('select.always')!.value === '1',
        hidden: tr.querySelector<HTMLSelectElement>('select.shown')!.value === '1',
      }));
      await admin('PUT', '/options', list);
      await extrasPage(main);
      flash(main, t('adm.extrasSaved'), true);
    } catch (e) { flash(form, (e as Error).message); }
  });
  main.replaceChildren(form);
}

async function settingsPage(main: HTMLElement): Promise<void> {
  const s = await admin<Settings>('GET', '/settings');
  const field = (key: string, label: string, attrs: Attrs = {}) => el('label', {}, label, input({ name: key, value: s[key] ?? '', ...attrs }));
  const area = (key: string, label: string) => { const box = el('textarea', { name: key, rows: '3' }) as HTMLTextAreaElement; box.value = s[key] ?? ''; return el('label', {}, label, box); };
  const auto = input({ type: 'checkbox', name: 'sendQuotesAtOnce', checked: s.sendQuotesAtOnce === '1' });
  const select = (key: string, choices: [string, string][], value: string | undefined) => {
    const box = el('select', { name: key }) as HTMLSelectElement;
    box.append(...choices.map(([v, label]) => el('option', { value: v }, label)));
    box.value = value ?? choices[0][0];
    return box;
  };
  // quoteTerms<Lang> (quoteTermsFi) for every language but English, as the server's SettingsRepository::termsKey().
  const termsKey = (l: string) => `quoteTerms${l.charAt(0).toUpperCase()}${l.slice(1)}`;
  // Browser autofill can put a saved email into orderHandlerEmail unnoticed, and the order handler's mail then goes there.
  const form = el('form', { class: 'settings', autocomplete: 'off' },
    el('h1', {}, t('adm.settings')),
    el('h2', {}, t('adm.sellerHeading')),
    field('sellerName', t('adm.companyName')), area('sellerAddress', t('adm.address')), field('sellerEmail', t('adm.email'), { type: 'email', autocomplete: 'off' }),
    field('sellerPhone', t('adm.phone')), field('sellerVatId', t('adm.vatId')),
    el('h2', {}, t('adm.quotes')),
    field('orderHandlerEmail', t('adm.orderHandlerEmail'), { type: 'email', autocomplete: 'off' }),
    el('label', {}, t('adm.orderHandlerLanguage'), select('orderHandlerLanguage', me.languages.map((l) => [l, languageName(l)]), s.orderHandlerLanguage)),
    field('quoteValidDays', t('adm.validDays'), { type: 'number', min: '1' }),
    el('label', { class: 'check' }, auto, ` ${t('adm.autoSend')}`),
    area('quoteTerms', t('adm.terms')),
    ...me.languages.filter((l) => l !== 'en').map((l) => area(termsKey(l), t('adm.termsIn', { language: languageName(l) }))),
    el('h2', {}, t('adm.pricesHeading')),
    field('currency', t('adm.currency'), { maxlength: '3', size: '4', pattern: '[A-Za-z]{3}', required: true }),
    el('p', { class: 'hint' }, t('adm.currencyHint')),
    el('h2', {}, t('adm.signInHeading')),
    field('adminIdleMinutes', t('adm.idleMinutes'), { type: 'number', min: '0', max: '480' }),
    el('h2', {}, t('adm.roomHeading')),
    el('label', { class: 'check' }, input({ type: 'checkbox', name: 'roomEnabled', checked: s.roomEnabled === '1' }), ` ${t('adm.roomEnabled')}`),
    field('roomFloorColor', t('adm.roomFloorColor'), { type: 'color' }),
    field('roomWallColor', t('adm.roomWallColor'), { type: 'color' }),
    el('p', { class: 'hint' }, t('adm.roomHint')),
    el('p', {}, el('button', { type: 'submit', class: 'primary' }, t('adm.saveSettings'))));
  form.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const data: Record<string, string | boolean> = {};
    for (const f of form.querySelectorAll<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>('[name]')) data[f.name] = f instanceof HTMLInputElement && f.type === 'checkbox' ? f.checked : f.value;
    try { await admin('PUT', '/settings', data); flash(form, t('adm.settingsSaved'), true); } catch (e) { flash(form, (e as Error).message); }
  });
  if (!me.super) {
    readOnly(form);
    form.insertBefore(el('p', { class: 'hint' }, t('adm.settingsLocked')), form.children[1]);
  }
  main.replaceChildren(form);
}

async function usersPage(main: HTMLElement): Promise<void> {
  const users = await admin<User[]>('GET', '/users');
  const products = await admin<Product[]>('GET', '/products');
  const owned = (email: string) => products.filter((p) => p.owners.includes(email)).map((p) => p.name);
  const update = async (body: Record<string, unknown>, done: string) => {
    try { await admin('PUT', '/users', body); await usersPage(main); flash(main, done, true); } catch (e) { flash(main, (e as Error).message); }
  };
  const rows = users.map((u) => {
    const actions = el('td', {});
    if (me.super && u.email !== me.email) {
      const active = el('button', { type: 'button' }, t(u.active ? 'adm.deactivate' : 'adm.activate'));
      active.addEventListener('click', () => update({ email: u.email, active: !u.active }, t(u.active ? 'adm.userDeactivated' : 'adm.userActivated', { email: u.email })));
      const sup = el('button', { type: 'button' }, t(u.super ? 'adm.makeUser' : 'adm.makeSuper'));
      sup.addEventListener('click', () => update({ email: u.email, super: !u.super }, t(u.super ? 'adm.nowUser' : 'adm.nowSuper', { email: u.email })));
      const reset = el('button', { type: 'button' }, t('adm.setPassword'));
      reset.addEventListener('click', () => {
        const pw = input({ type: 'password', autocomplete: 'new-password', minlength: '12', required: true, placeholder: t('adm.atLeast12') });
        const f = el('form', { class: 'pair' }, pw, el('button', { type: 'submit' }, t('adm.save')));
        f.addEventListener('submit', (ev) => { ev.preventDefault(); update({ email: u.email, password: pw.value }, t('adm.passwordSetFor', { email: u.email })); });
        reset.replaceWith(f);
        pw.focus();
      });
      actions.append(active, ' ', sup, ' ', reset);
    }
    return el('tr', { class: u.active ? '' : 'inactive' },
      el('td', {}, u.email), el('td', {}, t(u.super ? 'adm.superAdmin' : 'adm.user')), el('td', {}, t(u.active ? 'adm.active' : 'adm.deactivated')),
      el('td', {}, owned(u.email).join(', ')), actions);
  });

  const email = input({ type: 'email', required: true, autocomplete: 'off' });
  const password = input({ type: 'password', required: true, minlength: '12', autocomplete: 'new-password' });
  const sup = input({ type: 'checkbox' });
  const add = el('form', { class: 'settings' }, el('h2', {}, t('adm.addUserTitle')),
    el('label', {}, t('adm.email'), email), el('label', {}, t('adm.newUserPassword'), password),
    el('label', { class: 'check' }, sup, ` ${t('adm.superAdminCheck')}`),
    el('p', {}, el('button', { type: 'submit', class: 'primary' }, t('adm.addUser'))));
  add.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    try { await admin('POST', '/users', { email: email.value, password: password.value, super: sup.checked }); await usersPage(main); flash(main, t('adm.userAdded', { email: email.value }), true); } catch (e) { flash(add, (e as Error).message); }
  });

  const current = input({ type: 'password', required: true, autocomplete: 'current-password' });
  const fresh = input({ type: 'password', required: true, minlength: '12', autocomplete: 'new-password' });
  const mine = el('form', { class: 'settings' }, el('h2', {}, t('adm.changeMyPassword')),
    el('label', {}, t('adm.currentPassword'), current), el('label', {}, t('adm.newPasswordMine'), fresh),
    el('p', {}, el('button', { type: 'submit', class: 'primary' }, t('adm.changePassword'))));
  mine.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    try { await admin('POST', '/account/password', { current: current.value, password: fresh.value }); current.value = ''; fresh.value = ''; flash(mine, t('adm.passwordChanged'), true); } catch (e) { flash(mine, (e as Error).message); }
  });

  main.replaceChildren(el('h1', {}, t('adm.users')),
    el('p', { class: 'hint' }, t('adm.usersHint')),
    el('table', {}, el('thead', {}, el('tr', {}, ...heads('adm.email', 'adm.role', 'adm.status', 'adm.owns', ''))), el('tbody', {}, ...rows)),
    ...(me.super ? [add] : []), mine);
}

start().catch((e) => { root.textContent = t('adm.startFailed', { error: (e as Error).message }); });
