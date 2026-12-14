import { call } from './api';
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

const admin = <T>(method: string, path: string, body?: unknown) =>
  call<T>(`/api/admin${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', 'X-CPQ-Admin': '1' },
    body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
  });

interface Me { signedIn: boolean; email: string | null; super: boolean; needsSetup: boolean; priceListId: string }
interface Quote {
  id: string; createdAt: string; status: 'requested' | 'sent' | 'accepted'; expired: boolean; productName: string; quantity: number;
  customerName: string; customerEmail: string; note: string | null; language: string; currency: string; gross: number; missing: string[];
  validUntil: string; sentAt: string | null; acceptedAt: string | null; editedAt: string | null; canEdit: boolean;
}
type Unit = 'each' | 'm2' | 'fixed' | 'order';
interface QuoteLine { code: string; label: string; unit: Unit; factor: number; unitAmount: number; vatPercent: number; net?: number }
interface QuotePrice { currency: string; lines: QuoteLine[]; missing: string[]; net: number; discount: number; vat: number; gross: number }
interface QuoteDetail {
  id: string; status: Quote['status']; expired: boolean; createdAt: string; productId: string; productName: string; partNumber: string | null;
  options: [string, string][]; note: string | null; customerName: string; customerEmail: string; quantity: number; language: string; price: QuotePrice;
  validUntil: string; message: string | null; sentAt: string | null; acceptedAt: string | null; editedAt: string | null; editedBy: string | null; canEdit: boolean;
}
interface LabelItem { target: string; what: string; package: Record<string, string>; edits: Record<string, string> }
interface LabelSheet { productId: string; version: string; canEdit: boolean; defaultLanguage: string; languages: string[]; items: LabelItem[]; orphans: { target: string; edits: Record<string, string> }[] }
interface Product { id: string; name: string; published: string | null; owners: string[]; canEdit: boolean; versions: { version: string; status: string; createdAt: string; files: number; bytes: number; quotes: number }[] }
interface PriceLine { code: string; label: string | null; amount: number; unit: 'each' | 'm2' | 'fixed'; vatPercent: number; editable?: boolean }
interface Discount { label?: string; percent?: number; amount?: number; minNet: number }
interface PriceList { id: string; name: string; currency: string; lines: PriceLine[]; discounts: Discount[]; canEditList?: boolean }
interface Extra { code: string; label: string; productId: string | null; always: boolean; editable?: boolean }
interface User { email: string; super: boolean; active: boolean; createdAt: string }
type Settings = Record<string, string> & { defaultVatPercent?: number };

const root = document.getElementById('admin')!;
let me: Me;

function decimals(currency: string): number {
  try { return new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions().maximumFractionDigits ?? 2; } catch { return 2; }
}
const major = (minor: number, currency: string) => (minor / 10 ** decimals(currency)).toFixed(decimals(currency));
function minor(typed: string, currency: string): number {
  const n = Number(typed.replace(/[\s ]/g, '').replace(',', '.'));
  if (!Number.isFinite(n)) throw new Error(`${typed} is not an amount.`);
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
  route();
}

function signInPage(): void {
  const email = input({ type: 'email', autocomplete: 'username', required: true });
  const password = input({ type: 'password', autocomplete: me.needsSetup ? 'new-password' : 'current-password', required: true, minlength: '12' });
  const token = input({ type: 'password', autocomplete: 'off', required: true });
  const form = el('form', { class: 'signin' },
    el('h1', {}, me.needsSetup ? 'Create the first admin' : 'Sign in'),
    ...(me.needsSetup ? [el('p', {}, 'Enter the setup token itself, not the sha256 hash that is in config.php.'), el('label', {}, 'Setup token', token)] : []),
    el('label', {}, 'Email', email),
    el('label', {}, me.needsSetup ? 'Password (at least 12 characters)' : 'Password', password),
    el('button', { type: 'submit' }, me.needsSetup ? 'Create and sign in' : 'Sign in'));
  form.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    try {
      await admin('POST', me.needsSetup ? '/setup' : '/login',
        { email: email.value, password: password.value, ...(me.needsSetup ? { token: token.value } : {}) });
      location.reload();
    } catch (e) { flash(form, (e as Error).message); }
  });
  root.replaceChildren(form);
}

const pages: Record<string, [string, (main: HTMLElement) => Promise<void>]> = {
  quotes: ['Quotes', quotesPage],
  products: ['Products', productsPage],
  prices: ['Prices', pricesPage],
  extras: ['Extras', extrasPage],
  settings: ['Settings', settingsPage],
  users: ['Users', usersPage],
};

/** Disables every field and button in a box, for what the signed-in user may only read. */
function readOnly(box: HTMLElement): void {
  box.querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement | HTMLButtonElement>('input, select, textarea, button').forEach((f) => { f.disabled = true; });
}

async function route(): Promise<void> {
  const editing = /^#quote\/([A-Za-z0-9]+)$/.exec(location.hash)?.[1];
  const name = editing ? 'quotes' : location.hash.slice(1) in pages ? location.hash.slice(1) : 'quotes';
  const signOut = el('button', { type: 'button', class: 'link' }, 'Sign out');
  signOut.addEventListener('click', async () => { await admin('POST', '/logout'); location.reload(); });
  const nav = el('nav', {}, ...Object.entries(pages).map(([k, [label]]) => el('a', { href: `#${k}`, class: k === name ? 'current' : undefined }, label)),
    el('span', { class: 'who' }, `${me.email ?? ''}${me.super ? ' (super admin)' : ''}`), signOut);
  const main = el('section', {}, 'Loading…');
  root.replaceChildren(nav, main);
  try { await (editing ? quoteEditPage(main, editing) : pages[name][1](main)); } catch (e) { main.replaceChildren(); flash(main, (e as Error).message); }
}

async function quotesPage(main: HTMLElement): Promise<void> {
  const quotes = await admin<Quote[]>('GET', '/quotes');
  const status = (q: Quote) => q.status === 'accepted' ? `Accepted ${q.acceptedAt?.slice(0, 10)}` : q.expired ? 'Expired' : q.status === 'sent' ? `Sent, valid until ${q.validUntil}` : 'Waiting for you';
  const rows = quotes.map((q) => {
    const actions = el('td', {}, el('a', { href: `/api/admin/quotes/${q.id}/pdf`, target: '_blank' }, 'PDF'));
    if (q.status !== 'accepted' && q.canEdit) {
      actions.append(' ', el('a', { href: `#quote/${q.id}` }, 'Edit'));
      const send = el('button', { type: 'button' }, q.status === 'sent' ? 'Send again' : 'Send to customer');
      send.addEventListener('click', async () => {
        if (!confirm(`Email quote ${q.id} to ${q.customerEmail}?`)) return;
        try { await admin('POST', `/quotes/${q.id}/send`); route(); } catch (e) { flash(main, (e as Error).message); }
      });
      actions.append(' ', send);
    }
    return el('tr', { class: q.status },
      el('td', {}, q.createdAt.slice(0, 16).replace('T', ' ')),
      el('td', {}, q.id, el('div', { class: 'hint' }, LANGUAGES[q.language] ?? q.language)),
      el('td', {}, q.customerName, el('br'), el('a', { href: `mailto:${q.customerEmail}` }, q.customerEmail), ...(q.note ? [el('div', { class: 'note' }, q.note)] : [])),
      el('td', {}, `${q.quantity} × ${q.productName}`),
      el('td', { class: 'n' }, money(q.gross, q.currency), ...(q.missing.length ? [el('div', { class: 'error' }, `Not priced: ${q.missing.join(', ')}`)] : [])),
      el('td', {}, status(q), ...(q.editedAt ? [el('div', { class: 'hint' }, `Edited ${q.editedAt.slice(0, 10)}`)] : [])),
      actions);
  });
  main.replaceChildren(el('h1', {}, 'Quotes'), quotes.length
    ? el('table', {}, el('thead', {}, el('tr', {}, ...['Date (UTC)', 'Quote', 'Customer', 'Product', 'Total', 'Status', ''].map((h) => el('th', {}, h)))), el('tbody', {}, ...rows))
    : el('p', {}, 'No quotes yet.'));
}

const LANGUAGES: Record<string, string> = { en: 'English', fi: 'Finnish' };

const UNITS: [Unit, string][] = [['each', 'pcs per product'], ['m2', 'm² per product'], ['fixed', 'once per product'], ['order', 'once per order']];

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
  const back = el('a', { href: '#quotes' }, '← Quotes');
  if (q.status === 'accepted') {
    main.replaceChildren(back, el('h1', {}, `Quote ${q.id}`), el('p', {}, `The customer accepted this quote on ${q.acceptedAt?.slice(0, 10)}; it cannot be changed.`));
    return;
  }
  if (!q.canEdit) {
    main.replaceChildren(back, el('h1', {}, `Quote ${q.id}`), el('p', {}, `Only the owners of ${q.productName} or a super admin can change this quote. `,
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
    return { code, label, unit: tr.querySelector('select')!.value as Unit, factor: f, unitAmount: minor(amount || '0', cur), vatPercent: v };
  };
  const readLines = () => [...lines.rows].map(readLine);

  const refresh = () => {
    let t;
    let ls: QuoteLine[];
    try {
      ls = readLines();
      const qty = Math.max(1, Math.floor(Number(quantity.value) || 1));
      [...lines.rows].forEach((tr, i) => {
        const l = ls[i];
        tr.querySelector('.amount')!.textContent = Number.isFinite(l.factor) ? money(Math.round(l.unitAmount * l.factor) * (l.unit === 'order' ? 1 : qty), cur) : '';
      });
      t = previewTotals(ls, qty, minor(discount.value || '0', cur));
    } catch { totals.replaceChildren(el('tr', {}, el('td', { class: 'error' }, 'Check the amounts.'))); return; }
    const row = (k: string, v: number, strong = false) => el('tr', {}, el('th', {}, k), el('td', { class: 'n' }, strong ? el('strong', {}, money(v, cur)) : money(v, cur)));
    totals.replaceChildren(row('Subtotal', t.net), ...(t.discount ? [row('Discount', -t.discount)] : []), row('Total excluding VAT', t.net - t.discount), row('VAT', t.vat), row('Total', t.gross, true));
    const priced = new Set(ls.map((l) => l.code));
    const open = missing.filter((c) => !priced.has(c));
    missingBox.replaceChildren(...(open.length ? [el('span', { class: 'error' }, 'Not priced: '), ...open.flatMap((c) => {
      const price = el('button', { type: 'button' }, `Price ${c}`);
      price.addEventListener('click', () => { lineRow({ code: c, label: c, unit: 'each', factor: 1, unitAmount: 0, vatPercent: lines.rows.length ? readLine(lines.rows[0]).vatPercent : 25.5 }); refresh(); });
      const drop = el('button', { type: 'button', class: 'link', title: `Leave ${c} off the quote` }, '✕');
      drop.addEventListener('click', () => { missing = missing.filter((m) => m !== c); refresh(); });
      return [price, drop, ' '];
    })] : []));
  };

  const lineRow = (l: QuoteLine) => {
    const unit = el('select', {}, ...UNITS.map(([v, t]) => el('option', { value: v }, t))) as HTMLSelectElement;
    unit.value = l.unit;
    const remove = el('button', { type: 'button', class: 'link', title: 'Remove' }, '✕');
    const tr = el('tr', {},
      el('td', {}, input({ value: l.code, class: 'code', maxlength: '64' })),
      el('td', {}, input({ value: l.label, required: true, maxlength: '255' })),
      el('td', {}, input({ value: String(l.factor), class: 'n', inputmode: 'decimal', required: true })),
      el('td', {}, unit),
      el('td', {}, input({ value: major(l.unitAmount, cur), class: 'n', inputmode: 'decimal', required: true })),
      el('td', {}, input({ value: String(l.vatPercent), class: 'n', inputmode: 'decimal', required: true })),
      el('td', { class: 'n amount' }),
      el('td', {}, remove));
    remove.addEventListener('click', () => { tr.remove(); refresh(); });
    lines.append(tr);
  };
  q.price.lines.forEach(lineRow);
  const add = el('button', { type: 'button' }, 'Add line');
  add.addEventListener('click', () => { lineRow({ code: '', label: '', unit: 'order', factor: 1, unitAmount: 0, vatPercent: q.price.lines[0]?.vatPercent ?? 25.5 }); refresh(); });

  const save = el('button', { type: 'submit', class: 'primary', value: 'save' }, 'Save');
  const saveSend = el('button', { type: 'submit', value: 'send' }, 'Save and send to customer');
  const form = el('form', { class: 'quote-edit' },
    back,
    el('h1', {}, `Quote ${q.id}`),
    el('p', { class: 'hint' }, `Requested ${q.createdAt.slice(0, 16).replace('T', ' ')} UTC, in ${LANGUAGES[q.language] ?? q.language}. `,
      q.status === 'sent' ? `Sent ${q.sentAt?.slice(0, 10)}: saving gives the customer a new accept link, and the one they have stops working. Send it again after saving.` : 'Not sent to the customer yet.',
      ...(q.editedAt ? [` Last edited ${q.editedAt.slice(0, 16).replace('T', ' ')} by ${q.editedBy}.`] : []), ' ',
      el('a', { href: `/api/admin/quotes/${q.id}/pdf`, target: '_blank' }, 'Current PDF')),
    el('div', { class: 'pair-grid' },
      el('label', {}, 'Customer name', name), el('label', {}, 'Customer email', email)),
    ...(q.note ? [el('p', { class: 'note' }, `Customer's message: ${q.note}`)] : []),
    el('h2', {}, `${q.productName}${q.partNumber ? ` (${q.partNumber})` : ''}`),
    el('table', { class: 'options' }, el('tbody', {}, ...q.options.map(([k, v]) => el('tr', {}, el('th', {}, k), el('td', {}, v))))),
    el('p', { class: 'hint' }, 'The configuration comes from the customer\'s choices and the 3D model; to change it, the customer requests a new quote.'),
    el('label', { class: 'inline' }, 'Quantity ', quantity),
    el('h2', {}, 'Price lines'),
    el('table', { class: 'lines' }, el('thead', {}, el('tr', {}, ...['Code', 'Description', 'Quantity', 'Unit', `Unit price (${cur})`, 'VAT %', 'Amount', ''].map((h) => el('th', {}, h)))), lines),
    add, missingBox,
    el('label', { class: 'inline' }, `Discount (${cur}) `, discount),
    totals,
    el('label', {}, 'Valid until ', validUntil),
    el('label', {}, 'Message to the customer, on the PDF and in the email', message),
    el('p', {}, save, ' ', saveSend));
  form.addEventListener('input', refresh);
  form.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const send = (ev as SubmitEvent).submitter === saveSend;
    try {
      const ls = readLines();
      ls.forEach((l, i) => { if (!Number.isFinite(l.factor) || !Number.isFinite(l.vatPercent)) throw new Error(`Line ${i + 1}: quantity and VAT must be numbers.`); });
      if (send && !confirm(`Save and email quote ${q.id} to ${email.value}?`)) return;
      await admin('PUT', `/quotes/${q.id}`, {
        customerName: name.value, customerEmail: email.value, quantity: Number(quantity.value), lines: ls,
        discount: minor(discount.value || '0', cur), missing, validUntil: validUntil.value, message: message.value,
      });
      if (send) await admin('POST', `/quotes/${q.id}/send`);
      if (send) { location.hash = '#quotes'; return; }
      await quoteEditPage(main, id);
      flash(main, 'Saved. The PDF is printed again.', true);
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
  const pick = el('select', {}, ...langs.map((l) => el('option', { value: l }, l))) as HTMLSelectElement;
  pick.value = lang;
  pick.addEventListener('change', () => labelsEditor(box, productId, pick.value));
  const newLang = input({ placeholder: 'e.g. sv', size: '5', pattern: '[a-z]{2}(-[A-Z]{2})?' });
  const addLang = el('button', { type: 'button' }, 'Add language');
  addLang.addEventListener('click', () => { if (/^[a-z]{2}(-[A-Z]{2})?$/.test(newLang.value)) labelsEditor(box, productId, newLang.value); else flash(box, 'A language is a code like sv or en-GB.'); });

  const fields = new Map<string, HTMLInputElement>();
  const rows = sheet.items.map((it) => {
    const fromPackage = it.package[lang];
    const shown = fromPackage ?? it.package[sheet.defaultLanguage] ?? Object.values(it.package)[0] ?? '';
    const f = input({ value: it.edits[lang] ?? '', placeholder: shown, maxlength: '255' });
    fields.set(it.target, f);
    return el('tr', {}, el('td', {}, it.what), el('td', {}, fromPackage ?? el('span', { class: 'hint' }, `${shown} (no ${lang} label in the package)`)), el('td', {}, f));
  });
  const orphans = sheet.orphans.map((o) => {
    const drop = el('button', { type: 'button' }, 'Remove');
    drop.addEventListener('click', async () => {
      try {
        for (const l of Object.keys(o.edits)) await admin('PUT', `/products/${encodeURIComponent(productId)}/labels`, { target: o.target, language: l, text: '' });
        await labelsEditor(box, productId, lang);
      } catch (e) { flash(box, (e as Error).message); }
    });
    return el('li', {}, el('code', {}, o.target), ` ${Object.entries(o.edits).map(([l, t]) => `${l}: ${t}`).join(', ')} `, drop);
  });
  const form = el('form', { class: 'labels' },
    el('p', {}, 'Language ', pick, ' ', newLang, ' ', addLang),
    el('p', { class: 'hint' }, `From package version ${sheet.version}. Your label wins over the package's and stays when a new version is uploaded; leave it empty to use the package's.`),
    el('table', {}, el('thead', {}, el('tr', {}, ...['', 'From CADrs', `Your label (${lang})`].map((h) => el('th', {}, h)))), el('tbody', {}, ...rows)),
    ...(orphans.length ? [el('p', { class: 'hint' }, 'Edits for options this package no longer has:'), el('ul', {}, ...orphans)] : []),
    el('p', {}, el('button', { type: 'submit', class: 'primary' }, 'Save labels')));
  form.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    try {
      await admin('PUT', `/products/${encodeURIComponent(productId)}/labels`, { language: lang, labels: Object.fromEntries([...fields].map(([t, f]) => [t, f.value])) });
      await labelsEditor(box, productId, lang);
      flash(box, 'Labels saved.', true);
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
    return el('label', { class: 'check' }, c, ` ${u.email}${u.active ? '' : ' (deactivated)'}`);
  });
  const form = el('form', { class: 'owners' }, el('p', { class: 'hint' }, 'Owners upload, publish and delete versions, and edit the labels, prices and extras of this product. Everyone else only sees it.'),
    ...boxes, el('p', {}, el('button', { type: 'submit', class: 'primary' }, 'Save owners')));
  form.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    try {
      await admin('PUT', `/products/${encodeURIComponent(p.id)}/owners`, { owners: [...form.querySelectorAll<HTMLInputElement>('input:checked')].map((c) => c.value) });
      done();
    } catch (e) { flash(form, (e as Error).message); }
  });
  box.replaceChildren(form);
}

async function productsPage(main: HTMLElement): Promise<void> {
  const [products, users] = await Promise.all([admin<Product[]>('GET', '/products'), admin<User[]>('GET', '/users')]);
  const progress = el('p', { role: 'status' });
  const owners = el('span', { class: 'owner-picks' }, ...users.filter((u) => u.active && u.email !== me.email).map((u) =>
    el('label', { class: 'check' }, input({ type: 'checkbox', value: u.email }), ` ${u.email}`)));
  const publish = input({ type: 'checkbox', checked: true });
  const zip = input({ type: 'file', accept: '.cadrs-product,.zip' });
  const folder = input({ type: 'file' });
  folder.setAttribute('webkitdirectory', '');
  const upload = async (read: () => Promise<PackageFiles>) => {
    try {
      progress.textContent = 'Reading the package…';
      const pkg = await read();
      const extra = [...owners.querySelectorAll<HTMLInputElement>('input:checked')].map((c) => c.value).join(',');
      const start = await admin<{ product: string; version: string; needed: string[] }>('POST', `/packages${extra ? `?owners=${encodeURIComponent(extra)}` : ''}`, pkg.manifest);
      const rel = `/packages/${encodeURIComponent(start.product)}/${encodeURIComponent(start.version)}`;
      for (const [i, path] of start.needed.entries()) {
        progress.textContent = `Sending ${i + 1} of ${start.needed.length}: ${path}`;
        const bytes = await pkg.read(path);
        const res = await fetch(`/api/admin${rel}/files/${path.split('/').map(encodeURIComponent).join('/')}`,
          { method: 'PUT', headers: { 'X-CPQ-Admin': '1' }, body: bytes });
        if (!res.ok) {
          const error = (await res.json().catch(() => ({}))).error
            ?? `the server refused it (HTTP ${res.status})${bytes.size > 4_000_000 ? `; at ${(bytes.size / 1e6).toFixed(1)} MB it is likely over the hotel's request limit` : ''}`;
          throw new Error(`${path}: ${error}`);
        }
      }
      if (publish.checked) await admin('POST', `${rel}/publish`);
      progress.textContent = '';
      await productsPage(main);
      flash(main, `${start.product} ${start.version} uploaded${publish.checked ? ' and published' : ''}; ${start.needed.length} files sent.`, true);
    } catch (e) { progress.textContent = ''; flash(main, (e as Error).message); }
  };
  zip.addEventListener('change', () => zip.files?.[0] && upload(() => fromZip(zip.files![0])));
  folder.addEventListener('change', () => folder.files?.length && upload(() => fromFolder(folder.files!)));

  const list = products.map((p) => {
    const labels = el('div');
    const editLabels = el('button', { type: 'button' }, p.canEdit ? 'Edit labels' : 'View labels');
    editLabels.addEventListener('click', () => labelsEditor(labels, p.id).catch((e) => flash(labels, (e as Error).message)));
    const editOwners = el('button', { type: 'button' }, 'Edit owners');
    editOwners.addEventListener('click', () => ownersEditor(labels, p, users, () => productsPage(main)));
    return el('div', { class: 'product' },
      el('h2', {}, `${p.name} `, el('small', {}, p.id), ' ', p.published ? el('a', { href: `/?product=${encodeURIComponent(p.id)}`, target: '_blank' }, 'open page') : 'not published', ' ',
        editLabels, ' ', p.canEdit ? editOwners : ''),
      el('p', { class: 'hint' }, `Owners: ${p.owners.join(', ') || 'none (super admins only)'}${p.canEdit ? '' : '. You can see this product but not change it.'}`),
      labels,
      el('table', {}, el('thead', {}, el('tr', {}, ...['Version', 'Uploaded (UTC)', 'Files', 'Size', 'Status', ''].map((h) => el('th', {}, h)))),
        el('tbody', {}, ...p.versions.map((v) => {
          const action = el('td', {});
          if (v.version === p.published) action.append('Published');
          else if (!p.canEdit) action.append(v.status === 'ready' ? '' : 'Uploading');
          else if (v.status === 'ready') {
            const b = el('button', { type: 'button' }, 'Publish');
            b.addEventListener('click', async () => {
              try { await admin('POST', `/packages/${encodeURIComponent(p.id)}/${encodeURIComponent(v.version)}/publish`); productsPage(main); } catch (e) { flash(main, (e as Error).message); }
            });
            action.append(b);
          } else action.append('Upload again to finish');
          if (v.version !== p.published && p.canEdit) {
            if (v.quotes > 0) action.append(' ', el('span', { class: 'hint' }, `kept: ${v.quotes} ${v.quotes === 1 ? 'quote' : 'quotes'}`));
            else {
              const d = el('button', { type: 'button' }, 'Delete');
              d.addEventListener('click', async () => {
                if (!confirm(`Delete version ${v.version} of ${p.name}? Its files that no other version uses are removed from the server.`)) return;
                try {
                  const r = await admin<{ removedFiles: number }>('POST', `/packages/${encodeURIComponent(p.id)}/${encodeURIComponent(v.version)}/delete`);
                  await productsPage(main);
                  flash(main, `${p.name} ${v.version} deleted; ${r.removedFiles} files removed.`, true);
                } catch (e) { flash(main, (e as Error).message); }
              });
              action.append(' ', d);
            }
          }
          return el('tr', {}, el('td', {}, el('code', {}, v.version)), el('td', {}, v.createdAt.slice(0, 16).replace('T', ' ')),
            el('td', { class: 'n' }, String(v.files)), el('td', { class: 'n' }, `${(v.bytes / 1e6).toFixed(1)} MB`), el('td', {}, v.status), action);
        }))));
  });
  main.replaceChildren(el('h1', {}, 'Products'),
    el('fieldset', { class: 'upload' }, el('legend', {}, 'Upload a package from CADrs'),
      el('label', {}, '.cadrs-product file ', zip), el('label', {}, 'or a folder with product.json ', folder),
      el('label', {}, publish, ' Publish when uploaded'),
      ...(owners.childElementCount ? [el('div', {}, 'A new product is yours; also owned by: ', owners)] : []), progress,
      el('p', { class: 'hint' }, 'An interrupted upload continues where it stopped when you pick the same package again. A new version of an existing product needs you to be one of its owners.')),
    ...(list.length ? list : [el('p', {}, 'No products yet.')]));
}

async function pricesPage(main: HTMLElement): Promise<void> {
  const list = await admin<PriceList>('GET', `/price-lists/${me.priceListId}`);
  const settings = await admin<Settings>('GET', '/settings');
  const name = input({ value: list.name || 'Default' });
  const currency = input({ value: list.currency, maxlength: '3', size: '4', pattern: '[A-Za-z]{3}', required: true });
  const linesBody = el('tbody');
  const discBody = el('tbody');
  const cur = () => currency.value.toUpperCase();

  const lineRow = (l: Partial<PriceLine> = {}) => {
    const unit = el('select', {}, ...[['each', 'each'], ['m2', 'per m²'], ['fixed', 'once per product']].map(([v, t]) => el('option', { value: v }, t))) as HTMLSelectElement;
    unit.value = l.unit ?? 'each';
    const tr = el('tr', {},
      el('td', {}, input({ value: l.code ?? '', class: 'code', required: true })),
      el('td', {}, input({ value: l.label ?? '' })),
      el('td', {}, unit),
      el('td', {}, input({ value: l.amount === undefined ? '' : major(l.amount, list.currency), class: 'n', inputmode: 'decimal', required: true })),
      el('td', {}, input({ value: String(l.vatPercent ?? settings.defaultVatPercent ?? 25.5), class: 'n', inputmode: 'decimal', size: '5' })),
      removeCell());
    if (l.editable === false) {
      readOnly(tr);
      tr.title = 'This code also prices a product you do not own, or every product: a super admin changes it.';
    }
    linesBody.append(tr);
  };
  const discRow = (d: Partial<Discount> = {}) => {
    const kind = el('select', {}, el('option', { value: 'percent' }, '%'), el('option', { value: 'amount' }, 'amount')) as HTMLSelectElement;
    kind.value = d.amount !== undefined ? 'amount' : 'percent';
    discBody.append(el('tr', {},
      el('td', {}, input({ value: d.label ?? '' })),
      el('td', {}, el('div', { class: 'pair' }, input({ value: d.amount !== undefined ? major(d.amount, list.currency) : String(d.percent ?? ''), class: 'n', inputmode: 'decimal', required: true }), kind)),
      el('td', {}, input({ value: major(d.minNet ?? 0, list.currency), class: 'n', inputmode: 'decimal' })),
      removeCell()));
  };
  list.lines.forEach((l) => lineRow(l));
  list.discounts.forEach((d) => discRow(d));
  const listLocked = list.canEditList === false;
  const addLine = el('button', { type: 'button' }, 'Add price line');
  addLine.addEventListener('click', () => lineRow());
  const addDisc = el('button', { type: 'button' }, 'Add discount');
  addDisc.addEventListener('click', () => discRow());

  const form = el('form', {},
    el('h1', {}, 'Prices'),
    el('p', { class: 'hint' }, 'A BOM row is priced by its priceCode (or part number); BASE is added once per product; extras use their own code. Amounts exclude VAT.'),
    el('label', {}, 'Name ', name), ' ', el('label', {}, 'Currency ', currency),
    el('table', {}, el('thead', {}, el('tr', {}, ...['Code', 'Label', 'Unit', 'Amount', 'VAT %', ''].map((h) => el('th', {}, h)))), linesBody), addLine,
    el('h2', {}, 'Discounts'),
    el('p', { class: 'hint' }, 'Applied when the order total excluding VAT reaches the minimum. Several that apply add up.'),
    el('table', {}, el('thead', {}, el('tr', {}, ...['Label', 'Discount', 'Minimum order', ''].map((h) => el('th', {}, h)))), discBody), addDisc,
    ...(listLocked ? [el('p', { class: 'hint' }, 'The name, currency and discounts are changed by a super admin. You can change the price lines of codes only your products use, and add new codes; greyed lines also price other products.')] : []),
    el('p', {}, el('button', { type: 'submit', class: 'primary' }, 'Save prices')));
  if (listLocked) {
    [name, currency, addDisc].forEach((f) => { f.disabled = true; });
    readOnly(discBody);
  }
  form.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    try {
      const c = cur();
      const lines = [...linesBody.rows].map((tr) => {
        const [code, label, amount, vat] = [...tr.querySelectorAll('input')].map((i) => i.value.trim());
        return { code, label, unit: tr.querySelector('select')!.value, amount: minor(amount, c), vatPercent: Number(vat.replace(',', '.')) };
      });
      const discounts = [...discBody.rows].map((tr) => {
        const [label, value, min] = [...tr.querySelectorAll('input')].map((i) => i.value.trim());
        const kind = tr.querySelector('select')!.value;
        return { label, minNet: minor(min || '0', c), ...(kind === 'amount' ? { amount: minor(value, c) } : { percent: Number(value.replace(',', '.')) }) };
      });
      await admin('PUT', `/price-lists/${me.priceListId}`, { name: name.value, currency: c, lines, discounts });
      await pricesPage(main);
      flash(main, 'Prices saved.', true);
    } catch (e) { flash(form, (e as Error).message); }
  });
  main.replaceChildren(form);
}

function removeCell(): HTMLElement {
  const b = el('button', { type: 'button', class: 'link', title: 'Remove' }, '✕');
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
    const product = el('select', {}, ...(me.super || locked ? [el('option', { value: '' }, 'All products')] : []),
      ...choices.map((p) => el('option', { value: p.id }, p.name))) as HTMLSelectElement;
    product.value = x.productId ?? '';
    const always = el('select', { class: 'always' }, el('option', { value: '' }, 'Customer chooses'), el('option', { value: '1' }, 'Always included')) as HTMLSelectElement;
    always.value = x.always ? '1' : '';
    const line = x.code ? priced.get(x.code) : undefined;
    body.append(el('tr', {},
      el('td', {}, input({ value: x.code ?? '', class: 'code', required: true })),
      el('td', {}, input({ value: x.label ?? '', required: true })),
      el('td', {}, product),
      el('td', {}, always),
      el('td', {}, x.code ? (line ? money(line.amount, prices.currency) : el('span', { class: 'error' }, 'no price line: not shown')) : ''),
      removeCell()));
    if (locked) readOnly(body.lastElementChild as HTMLElement);
  };
  extras.forEach((x) => row(x));
  const add = el('button', { type: 'button' }, 'Add extra');
  add.addEventListener('click', () => row());
  const form = el('form', {},
    el('h1', {}, 'Extras'),
    el('p', { class: 'hint' }, 'Commercial options the customer can add, such as delivery or assembly. Each is priced by the price line with the same code; one without a price line is not offered. An always included extra is added to every quote of the product it is offered on, and the customer cannot leave it out.'),
    ...(me.super ? [] : [el('p', { class: 'hint' }, 'You change the extras of products you own. Extras on all products, and those of other owners\' products, are greyed: a super admin changes them.')]),
    el('table', {}, el('thead', {}, el('tr', {}, ...['Code', 'Label for the customer', 'Offered on', 'In the quote', 'Price', ''].map((h) => el('th', {}, h)))), body), add,
    el('p', {}, el('button', { type: 'submit', class: 'primary' }, 'Save extras')));
  form.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    try {
      const list = [...body.rows].map((tr) => {
        const [code, label] = [...tr.querySelectorAll('input')].map((i) => i.value.trim());
        return { code, label, productId: tr.querySelector('select')!.value || null, always: tr.querySelector<HTMLSelectElement>('select.always')!.value === '1' };
      });
      await admin('PUT', '/options', list);
      await extrasPage(main);
      flash(main, 'Extras saved.', true);
    } catch (e) { flash(form, (e as Error).message); }
  });
  main.replaceChildren(form);
}

async function settingsPage(main: HTMLElement): Promise<void> {
  const s = await admin<Settings>('GET', '/settings');
  const field = (key: string, label: string, attrs: Attrs = {}) => el('label', {}, label, input({ name: key, value: s[key] ?? '', ...attrs }));
  const area = (key: string, label: string) => { const t = el('textarea', { name: key, rows: '3' }) as HTMLTextAreaElement; t.value = s[key] ?? ''; return el('label', {}, label, t); };
  const auto = input({ type: 'checkbox', name: 'autoSendQuotes', checked: s.autoSendQuotes === '1' });
  const select = (key: string, choices: [string, string][], value: string | undefined) => {
    const box = el('select', { name: key }) as HTMLSelectElement;
    box.append(...choices.map(([v, label]) => el('option', { value: v }, label)));
    box.value = value ?? choices[0][0];
    return box;
  };
  const form = el('form', { class: 'settings' },
    el('h1', {}, 'Settings'),
    el('h2', {}, 'Seller, on the quote PDF'),
    field('sellerName', 'Company name'), area('sellerAddress', 'Address'), field('sellerEmail', 'Email', { type: 'email' }),
    field('sellerPhone', 'Phone'), field('sellerVatId', 'VAT ID'),
    el('h2', {}, 'Quotes'),
    field('orderHandlerEmail', 'Order handler email: gets every quote request and acceptance', { type: 'email' }),
    el('label', {}, 'Order handler email language', select('orderHandlerLanguage', [['en', 'English'], ['fi', 'Finnish']], s.orderHandlerLanguage)),
    field('quoteValidDays', 'Valid for (days)', { type: 'number', min: '1' }),
    el('label', { class: 'check' }, auto, ' Email the quote to the customer at once (otherwise you check and send it from Quotes; quotes with unpriced items always wait)'),
    area('quoteTerms', 'Terms printed on the quote'),
    area('quoteTermsFi', 'Terms on Finnish quotes (empty: the terms above)'),
    el('p', {}, el('button', { type: 'submit', class: 'primary' }, 'Save settings')));
  form.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const data: Record<string, string | boolean> = {};
    for (const f of form.querySelectorAll<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>('[name]')) data[f.name] = f instanceof HTMLInputElement && f.type === 'checkbox' ? f.checked : f.value;
    try { await admin('PUT', '/settings', data); flash(form, 'Settings saved.', true); } catch (e) { flash(form, (e as Error).message); }
  });
  if (!me.super) {
    readOnly(form);
    form.insertBefore(el('p', { class: 'hint' }, 'Settings are shared by every product; a super admin changes them.'), form.children[1]);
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
      const active = el('button', { type: 'button' }, u.active ? 'Deactivate' : 'Activate');
      active.addEventListener('click', () => update({ email: u.email, active: !u.active }, `${u.email} ${u.active ? 'deactivated' : 'activated'}.`));
      const sup = el('button', { type: 'button' }, u.super ? 'Make user' : 'Make super admin');
      sup.addEventListener('click', () => update({ email: u.email, super: !u.super }, `${u.email} is now ${u.super ? 'a user' : 'a super admin'}.`));
      const reset = el('button', { type: 'button' }, 'Set password');
      reset.addEventListener('click', () => {
        const pw = input({ type: 'password', autocomplete: 'new-password', minlength: '12', required: true, placeholder: 'at least 12 characters' });
        const f = el('form', { class: 'pair' }, pw, el('button', { type: 'submit' }, 'Save'));
        f.addEventListener('submit', (ev) => { ev.preventDefault(); update({ email: u.email, password: pw.value }, `New password set for ${u.email}; tell it to them.`); });
        reset.replaceWith(f);
        pw.focus();
      });
      actions.append(active, ' ', sup, ' ', reset);
    }
    return el('tr', { class: u.active ? '' : 'inactive' },
      el('td', {}, u.email), el('td', {}, u.super ? 'Super admin' : 'User'), el('td', {}, u.active ? 'Active' : 'Deactivated'),
      el('td', {}, owned(u.email).join(', ')), actions);
  });

  const email = input({ type: 'email', required: true, autocomplete: 'off' });
  const password = input({ type: 'password', required: true, minlength: '12', autocomplete: 'new-password' });
  const sup = input({ type: 'checkbox' });
  const add = el('form', { class: 'settings' }, el('h2', {}, 'Add a user'),
    el('label', {}, 'Email', email), el('label', {}, 'Password (at least 12 characters; tell it to them)', password),
    el('label', { class: 'check' }, sup, ' Super admin: manages users and settings, and changes every product'),
    el('p', {}, el('button', { type: 'submit', class: 'primary' }, 'Add user')));
  add.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    try { await admin('POST', '/users', { email: email.value, password: password.value, super: sup.checked }); await usersPage(main); flash(main, `${email.value} added.`, true); } catch (e) { flash(add, (e as Error).message); }
  });

  const current = input({ type: 'password', required: true, autocomplete: 'current-password' });
  const fresh = input({ type: 'password', required: true, minlength: '12', autocomplete: 'new-password' });
  const mine = el('form', { class: 'settings' }, el('h2', {}, 'Change my password'),
    el('label', {}, 'Current password', current), el('label', {}, 'New password (at least 12 characters)', fresh),
    el('p', {}, el('button', { type: 'submit', class: 'primary' }, 'Change password')));
  mine.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    try { await admin('POST', '/account/password', { current: current.value, password: fresh.value }); current.value = ''; fresh.value = ''; flash(mine, 'Password changed; your other sessions are signed out.', true); } catch (e) { flash(mine, (e as Error).message); }
  });

  main.replaceChildren(el('h1', {}, 'Users'),
    el('p', { class: 'hint' }, 'Everyone sees every product, quote and price. A product\'s owners change it: versions, labels, its extras, and prices only it uses; and they edit and send its quotes. Super admins change everything, including users, settings, discounts and shared prices and extras.'),
    el('table', {}, el('thead', {}, el('tr', {}, ...['Email', 'Role', 'Status', 'Owns', ''].map((h) => el('th', {}, h)))), el('tbody', {}, ...rows)),
    ...(me.super ? [add] : []), mine);
}

start().catch((e) => { root.textContent = `The admin page could not start: ${(e as Error).message}`; });
