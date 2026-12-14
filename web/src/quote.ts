import { call } from './api';

/** The customer's quote page, opened from the link in the quote email: view, download and accept. */
interface View {
  id: string; productName: string; quantity: number; customerName: string; status: 'requested' | 'sent' | 'accepted';
  validUntil: string; expired: boolean; acceptedAt: string | null; currency: string; gross: number; net: number; vat: number; language: 'en' | 'fi';
}

const TEXT = {
  en: {
    quote: 'Quote', download: 'Download the quote (PDF)', for: 'For', vat: 'VAT',
    accepted: (d: string) => `You accepted this quote on ${d}. Thank you! We will confirm your order by email.`,
    expired: (d: string) => `This quote was valid until ${d}. Reply to the quote email and we'll send you a new one.`,
    valid: (d: string) => `Valid until ${d}. Check the PDF, then accept to order. We will confirm the order and delivery by email.`,
    agree: ' I accept this quote and its terms, and order the products in it.', button: 'Accept and order',
  },
  fi: {
    quote: 'Tarjous', download: 'Lataa tarjous (PDF)', for: 'Asiakas', vat: 'ALV',
    accepted: (d: string) => `Hyväksyit tarjouksen ${d}. Kiitos! Vahvistamme tilauksen sähköpostilla.`,
    expired: (d: string) => `Tarjous oli voimassa ${d} asti. Vastaa tarjouksen sähköpostiin, niin lähetämme uuden.`,
    valid: (d: string) => `Voimassa ${d} asti. Tarkista PDF ja tilaa hyväksymällä tarjous. Vahvistamme tilauksen ja toimituksen sähköpostilla.`,
    agree: ' Hyväksyn tarjouksen ja sen ehdot ja tilaan siinä olevat tuotteet.', button: 'Hyväksy ja tilaa',
  },
};

const root = document.getElementById('quote')!;
const params = new URLSearchParams(location.search);
const id = params.get('id') ?? '';
const t = params.get('t') ?? '';
const el = <K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Record<string, string> = {}, ...kids: (Node | string)[]) => {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  e.append(...kids);
  return e;
};
const money = (minor: number, currency: string, lang: string) => {
  const f = new Intl.NumberFormat(lang, { style: 'currency', currency });
  return f.format(minor / 10 ** (f.resolvedOptions().maximumFractionDigits ?? 2));
};
/** Y-m-d as en 2026-12-14, fi 14.12.2026, the same as the PDF. */
const day = (ymd: string | null | undefined, lang: string) => {
  const d = (ymd ?? '').slice(0, 10);
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(d);
  return lang === 'fi' && m ? `${+m[3]}.${+m[2]}.${m[1]}` : d;
};

function render(q: View): void {
  const lang = q.language === 'fi' ? 'fi' : 'en';
  const tx = TEXT[lang];
  document.documentElement.lang = lang;
  document.title = `${tx.quote} ${q.id}`;
  const pdf = el('a', { href: `/api/quotes/${encodeURIComponent(q.id)}/pdf?t=${encodeURIComponent(t)}`, target: '_blank' }, tx.download);
  const body: (Node | string)[] = [
    el('h1', {}, `${tx.quote} ${q.id}`),
    el('p', {}, `${tx.for} ${q.customerName}: ${q.quantity} × ${q.productName}`),
    el('p', { class: 'total' }, money(q.gross, q.currency, lang)),
    el('p', { class: 'sub' }, `${money(q.net, q.currency, lang)} + ${tx.vat} ${money(q.vat, q.currency, lang)}`),
    el('p', {}, pdf),
  ];
  if (q.status === 'accepted') {
    body.push(el('p', { class: 'ok' }, tx.accepted(day(q.acceptedAt, lang))));
  } else if (q.expired) {
    body.push(el('p', { class: 'error' }, tx.expired(day(q.validUntil, lang))));
  } else {
    const agree = el('input', { type: 'checkbox', required: '' });
    const button = el('button', { type: 'submit' }, tx.button);
    const msg = el('p', { role: 'status', class: 'error' });
    const form = el('form', { class: 'accept' },
      el('p', {}, tx.valid(day(q.validUntil, lang))),
      el('label', {}, agree, tx.agree), button, msg);
    form.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      button.setAttribute('disabled', '');
      try {
        render(await call<View>(`/api/quotes/${encodeURIComponent(id)}/accept`, {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ t }),
        }));
      } catch (e) {
        msg.textContent = (e as Error).message;
        button.removeAttribute('disabled');
      }
    });
    body.push(form);
  }
  root.replaceChildren(...body);
}

call<View>(`/api/quotes/${encodeURIComponent(id)}?t=${encodeURIComponent(t)}`)
  .then(render)
  .catch((e) => { root.replaceChildren(el('h1', {}, 'Quote'), el('p', { class: 'error' }, (e as Error).message)); });
