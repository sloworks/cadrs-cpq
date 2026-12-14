import { api, ApiError, sameValues, type CheckResult, type Input, type ProductConfig, type Values } from './api';
import { Viewer } from './viewer';

const root = document.getElementById('cpq')!;
const params = new URLSearchParams(location.search);
const productId = params.get('product') ?? root.dataset.product ?? 'table-basic';
const lang = params.get('lang') ?? document.documentElement.lang ?? 'en';

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Record<string, string> = {}, ...kids: (Node | string)[]) => {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  e.append(...kids);
  return e;
};

function money(minor: number, currency: string): string {
  return new Intl.NumberFormat(lang, { style: 'currency', currency }).format(minor / 100);
}

async function start(): Promise<void> {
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
  root.append(el('h1', {}, cfg.product.name), el('div', { class: 'layout' }, viewerHost, el('div', { class: 'panel' }, options, status, priceBox, bomBox, quoteForm)));
  const viewer = new Viewer(viewerHost);

  const controls = new Map<string, HTMLElement>();
  for (const input of cfg.inputs) {
    const field = el('fieldset', {}, el('legend', {}, input.label + (input.unit ? ` (${input.unit})` : '')));
    field.append(control(input, values, () => update()));
    controls.set(input.id, field);
    options.append(field);
  }
  if (cfg.options.length && cfg.currency) {
    const field = el('fieldset', { class: 'extras' }, el('legend', {}, 'Extras'));
    for (const o of cfg.options) {
      const c = el('input', { type: 'checkbox', value: o.code }) as HTMLInputElement;
      if (o.always) {
        c.checked = c.disabled = true;
        field.append(el('label', {}, c, ` ${o.label} `, el('span', { class: 'sub' }, `${money(o.amount, cfg.currency)}, included`)));
        continue;
      }
      c.addEventListener('change', () => { if (c.checked) extras.add(o.code); else extras.delete(o.code); update(); });
      field.append(el('label', {}, c, ` ${o.label} `, el('span', { class: 'sub' }, `+${money(o.amount, cfg.currency)}`)));
    }
    options.append(field);
  }
  options.append(el('label', { class: 'qty' }, 'Quantity ', (() => {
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
      if (r.modelUrl) viewer.show(r.modelUrl).catch(() => (status.textContent = 'The 3D model could not be loaded.'));
      renderPrice(r);
      renderBom(r);
    } catch (e) {
      status.textContent = (e as Error).message;
    }
  }

  function renderPrice(r: CheckResult): void {
    const p = r.price;
    if (!p) { priceBox.replaceChildren(el('p', {}, 'Price on request.')); return; }
    const c = p.currency;
    priceBox.replaceChildren(
      el('div', { class: 'total' }, money(p.gross, c)),
      el('div', { class: 'sub' }, `${money(p.net - p.discount, c)} + VAT ${money(p.vat, c)}` + (p.discount ? ` (discount ${money(p.discount, c)})` : '')),
    );
  }

  function renderBom(r: CheckResult): void {
    if (!r.bom) { bomBox.replaceChildren(); return; }
    const rows = r.bom.bom.map((b) => el('tr', {}, el('td', {}, b.partNumber), el('td', {}, b.description ?? ''), el('td', { class: 'n' }, String(b.quantity ?? 1))));
    bomBox.replaceChildren(el('summary', {}, `${r.bom.partNumber}: parts`), el('table', {}, el('tbody', {}, ...rows)));
  }

  const name = el('input', { name: 'name', required: '', autocomplete: 'name', placeholder: 'Name' });
  const email = el('input', { name: 'email', type: 'email', required: '', autocomplete: 'email', placeholder: 'Email' });
  const note = el('textarea', { name: 'note', rows: '2', placeholder: 'Message (optional)' }) as HTMLTextAreaElement;
  const send = el('button', { type: 'submit' }, 'Ask for a quote');
  const quoteMsg = el('p', { role: 'status' });
  quoteForm.append(el('h2', {}, 'Quote'), name, email, note, send, quoteMsg);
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
        ? `Thank you. Quote ${q.id} is on its way to ${email.value}. You can accept it online until ${q.validUntil}.`
        : `Thank you. We have your request ${q.id} and will email the quote to ${email.value}.`;
    } catch (e) {
      quoteMsg.textContent = (e as Error).message;
    } finally {
      send.removeAttribute('disabled');
    }
  });

  update();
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

start().catch((e) => { root.textContent = `The configurator could not start: ${(e as Error).message}`; });
