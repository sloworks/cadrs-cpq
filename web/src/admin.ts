import { call } from './api';
import { fromFolder, fromZip, type PackageFiles } from './package-reader';

/** Admin pages: sign-in, quotes, products (package upload and publish), prices, extras, settings. */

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

interface Me { signedIn: boolean; email: string | null; needsSetup: boolean; priceListId: string }
interface Quote {
  id: string; createdAt: string; status: 'requested' | 'sent' | 'accepted'; expired: boolean; productName: string; quantity: number;
  customerName: string; customerEmail: string; note: string | null; currency: string; gross: number; missing: string[];
  validUntil: string; sentAt: string | null; acceptedAt: string | null;
}
interface Product { id: string; name: string; published: string | null; versions: { version: string; status: string; createdAt: string; files: number; bytes: number }[] }
interface PriceLine { code: string; label: string | null; amount: number; unit: 'each' | 'm2' | 'fixed'; vatPercent: number }
interface Discount { label?: string; percent?: number; amount?: number; minNet: number }
interface PriceList { id: string; name: string; currency: string; lines: PriceLine[]; discounts: Discount[] }
interface Extra { code: string; label: string; productId: string | null }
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
    ...(me.needsSetup ? [el('p', {}, 'Enter the setup token whose sha256 is adminTokenSha256 in config.php.'), el('label', {}, 'Setup token', token)] : []),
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
};

async function route(): Promise<void> {
  const name = location.hash.slice(1) in pages ? location.hash.slice(1) : 'quotes';
  const signOut = el('button', { type: 'button', class: 'link' }, 'Sign out');
  signOut.addEventListener('click', async () => { await admin('POST', '/logout'); location.reload(); });
  const nav = el('nav', {}, ...Object.entries(pages).map(([k, [label]]) => el('a', { href: `#${k}`, class: k === name ? 'current' : undefined }, label)),
    el('span', { class: 'who' }, me.email ?? ''), signOut);
  const main = el('section', {}, 'Loading…');
  root.replaceChildren(nav, main);
  try { await pages[name][1](main); } catch (e) { main.replaceChildren(); flash(main, (e as Error).message); }
}

async function quotesPage(main: HTMLElement): Promise<void> {
  const quotes = await admin<Quote[]>('GET', '/quotes');
  const status = (q: Quote) => q.status === 'accepted' ? `Accepted ${q.acceptedAt?.slice(0, 10)}` : q.expired ? 'Expired' : q.status === 'sent' ? `Sent, valid until ${q.validUntil}` : 'Waiting for you';
  const rows = quotes.map((q) => {
    const actions = el('td', {}, el('a', { href: `/api/admin/quotes/${q.id}/pdf`, target: '_blank' }, 'PDF'));
    if (q.status !== 'accepted') {
      const send = el('button', { type: 'button' }, q.status === 'sent' ? 'Send again' : 'Send to customer');
      send.addEventListener('click', async () => {
        if (!confirm(`Email quote ${q.id} to ${q.customerEmail}?`)) return;
        try { await admin('POST', `/quotes/${q.id}/send`); route(); } catch (e) { flash(main, (e as Error).message); }
      });
      actions.append(' ', send);
    }
    return el('tr', { class: q.status },
      el('td', {}, q.createdAt.slice(0, 16).replace('T', ' ')),
      el('td', {}, q.id),
      el('td', {}, q.customerName, el('br'), el('a', { href: `mailto:${q.customerEmail}` }, q.customerEmail), ...(q.note ? [el('div', { class: 'note' }, q.note)] : [])),
      el('td', {}, `${q.quantity} × ${q.productName}`),
      el('td', { class: 'n' }, money(q.gross, q.currency), ...(q.missing.length ? [el('div', { class: 'error' }, `Not priced: ${q.missing.join(', ')}`)] : [])),
      el('td', {}, status(q)),
      actions);
  });
  main.replaceChildren(el('h1', {}, 'Quotes'), quotes.length
    ? el('table', {}, el('thead', {}, el('tr', {}, ...['Date (UTC)', 'Quote', 'Customer', 'Product', 'Total', 'Status', ''].map((h) => el('th', {}, h)))), el('tbody', {}, ...rows))
    : el('p', {}, 'No quotes yet.'));
}

async function productsPage(main: HTMLElement): Promise<void> {
  const products = await admin<Product[]>('GET', '/products');
  const progress = el('p', { role: 'status' });
  const publish = input({ type: 'checkbox', checked: true });
  const zip = input({ type: 'file', accept: '.cadrs-product,.zip' });
  const folder = input({ type: 'file' });
  folder.setAttribute('webkitdirectory', '');
  const upload = async (read: () => Promise<PackageFiles>) => {
    try {
      progress.textContent = 'Reading the package…';
      const pkg = await read();
      const start = await admin<{ product: string; version: string; needed: string[] }>('POST', '/packages', pkg.manifest);
      const rel = `/packages/${encodeURIComponent(start.product)}/${encodeURIComponent(start.version)}`;
      for (const [i, path] of start.needed.entries()) {
        progress.textContent = `Sending ${i + 1} of ${start.needed.length}: ${path}`;
        const res = await fetch(`/api/admin${rel}/files/${path.split('/').map(encodeURIComponent).join('/')}`,
          { method: 'PUT', headers: { 'X-CPQ-Admin': '1' }, body: await pkg.read(path) });
        if (!res.ok) throw new Error(`${path}: ${(await res.json().catch(() => ({}))).error ?? res.status}`);
      }
      if (publish.checked) await admin('POST', `${rel}/publish`);
      progress.textContent = '';
      await productsPage(main);
      flash(main, `${start.product} ${start.version} uploaded${publish.checked ? ' and published' : ''}; ${start.needed.length} files sent.`, true);
    } catch (e) { progress.textContent = ''; flash(main, (e as Error).message); }
  };
  zip.addEventListener('change', () => zip.files?.[0] && upload(() => fromZip(zip.files![0])));
  folder.addEventListener('change', () => folder.files?.length && upload(() => fromFolder(folder.files!)));

  const list = products.map((p) => el('div', { class: 'product' },
    el('h2', {}, `${p.name} `, el('small', {}, p.id), ' ', p.published ? el('a', { href: `/?product=${encodeURIComponent(p.id)}`, target: '_blank' }, 'open page') : 'not published'),
    el('table', {}, el('thead', {}, el('tr', {}, ...['Version', 'Uploaded (UTC)', 'Files', 'Size', 'Status', ''].map((h) => el('th', {}, h)))),
      el('tbody', {}, ...p.versions.map((v) => {
        const action = el('td', {});
        if (v.version === p.published) action.append('Published');
        else if (v.status === 'ready') {
          const b = el('button', { type: 'button' }, 'Publish');
          b.addEventListener('click', async () => {
            try { await admin('POST', `/packages/${encodeURIComponent(p.id)}/${encodeURIComponent(v.version)}/publish`); productsPage(main); } catch (e) { flash(main, (e as Error).message); }
          });
          action.append(b);
        } else action.append('Upload again to finish');
        return el('tr', {}, el('td', {}, el('code', {}, v.version)), el('td', {}, v.createdAt.slice(0, 16).replace('T', ' ')),
          el('td', { class: 'n' }, String(v.files)), el('td', { class: 'n' }, `${(v.bytes / 1e6).toFixed(1)} MB`), el('td', {}, v.status), action);
      })))));
  main.replaceChildren(el('h1', {}, 'Products'),
    el('fieldset', { class: 'upload' }, el('legend', {}, 'Upload a package from CADrs'),
      el('label', {}, '.cadrs-product file ', zip), el('label', {}, 'or a folder with product.json ', folder),
      el('label', {}, publish, ' Publish when uploaded'), progress,
      el('p', { class: 'hint' }, 'An interrupted upload continues where it stopped when you pick the same package again.')),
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
    el('p', {}, el('button', { type: 'submit', class: 'primary' }, 'Save prices')));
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
    const product = el('select', {}, el('option', { value: '' }, 'All products'), ...products.map((p) => el('option', { value: p.id }, p.name))) as HTMLSelectElement;
    product.value = x.productId ?? '';
    const line = x.code ? priced.get(x.code) : undefined;
    body.append(el('tr', {},
      el('td', {}, input({ value: x.code ?? '', class: 'code', required: true })),
      el('td', {}, input({ value: x.label ?? '', required: true })),
      el('td', {}, product),
      el('td', {}, x.code ? (line ? money(line.amount, prices.currency) : el('span', { class: 'error' }, 'no price line: not shown')) : ''),
      removeCell()));
  };
  extras.forEach((x) => row(x));
  const add = el('button', { type: 'button' }, 'Add extra');
  add.addEventListener('click', () => row());
  const form = el('form', {},
    el('h1', {}, 'Extras'),
    el('p', { class: 'hint' }, 'Commercial options the customer can add, such as delivery or assembly. Each is priced by the price line with the same code; one without a price line is not offered.'),
    el('table', {}, el('thead', {}, el('tr', {}, ...['Code', 'Label for the customer', 'Offered on', 'Price', ''].map((h) => el('th', {}, h)))), body), add,
    el('p', {}, el('button', { type: 'submit', class: 'primary' }, 'Save extras')));
  form.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    try {
      const list = [...body.rows].map((tr) => {
        const [code, label] = [...tr.querySelectorAll('input')].map((i) => i.value.trim());
        return { code, label, productId: tr.querySelector('select')!.value || null };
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
  const form = el('form', { class: 'settings' },
    el('h1', {}, 'Settings'),
    el('h2', {}, 'Seller, on the quote PDF'),
    field('sellerName', 'Company name'), area('sellerAddress', 'Address'), field('sellerEmail', 'Email', { type: 'email' }),
    field('sellerPhone', 'Phone'), field('sellerVatId', 'VAT ID'),
    el('h2', {}, 'Quotes'),
    field('orderHandlerEmail', 'Order handler email: gets every quote request and acceptance', { type: 'email' }),
    field('quoteValidDays', 'Valid for (days)', { type: 'number', min: '1' }),
    el('label', { class: 'check' }, auto, ' Email the quote to the customer at once (otherwise you check and send it from Quotes; quotes with unpriced items always wait)'),
    area('quoteTerms', 'Terms printed on the quote'),
    el('p', {}, el('button', { type: 'submit', class: 'primary' }, 'Save settings')));
  form.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const data: Record<string, string | boolean> = {};
    for (const f of form.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('[name]')) data[f.name] = f instanceof HTMLInputElement && f.type === 'checkbox' ? f.checked : f.value;
    try { await admin('PUT', '/settings', data); flash(form, 'Settings saved.', true); } catch (e) { flash(form, (e as Error).message); }
  });
  main.replaceChildren(form);
}

start().catch((e) => { root.textContent = `The admin page could not start: ${(e as Error).message}`; });
