import { call } from './api';
import { chooseLanguage, day, languageSwitch, supported, t, useLanguage } from './i18n';

/** The customer's quote page, opened from the link in the quote email: view, download and accept. */
interface View {
  id: string; productName: string; quantity: number; customerName: string; status: 'requested' | 'sent' | 'accepted';
  validUntil: string; expired: boolean; acceptedAt: string | null; currency: string; gross: number; net: number; vat: number; language: string;
  /** A room quote's layout, which the product page opens again. */
  room?: unknown;
}

const root = document.getElementById('quote')!;
const params = new URLSearchParams(location.search);
const id = params.get('id') ?? '';
const token = params.get('t') ?? '';
useLanguage(chooseLanguage());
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

function render(q: View): void {
  // The link was made in the quote's language; ?lang= or the switch can change it.
  const lang = useLanguage(supported(params.get('lang')) ?? supported(q.language) ?? chooseLanguage());
  document.title = `${t('quote.title')} ${q.id}`;
  const pdf = el('a', { href: `/api/quotes/${encodeURIComponent(q.id)}/pdf?t=${encodeURIComponent(token)}`, target: '_blank' }, t('quote.download'));
  const body: (Node | string)[] = [
    el('header', { class: 'top' }, el('h1', {}, `${t('quote.title')} ${q.id}`), languageSwitch()),
    el('p', {}, t('quote.for', { name: q.customerName, quantity: q.quantity, product: q.productName })),
    el('p', { class: 'total' }, money(q.gross, q.currency, lang)),
    el('p', { class: 'sub' }, t('cfg.netVat', { net: money(q.net, q.currency, lang), vat: money(q.vat, q.currency, lang) })),
    el('p', {}, pdf),
  ];
  if (q.room) body.push(el('p', {}, el('a', { href: `/?${new URLSearchParams({ room: q.id, t: token, lang })}` }, t('quote.openRoom'))));
  if (q.status === 'accepted') {
    body.push(el('p', { class: 'ok' }, t('quote.accepted', { date: day(q.acceptedAt) })));
  } else if (q.expired) {
    body.push(el('p', { class: 'error' }, t('quote.expired', { date: day(q.validUntil) })));
  } else {
    const agree = el('input', { type: 'checkbox', required: '' });
    const button = el('button', { type: 'submit' }, t('quote.button'));
    const msg = el('p', { role: 'status', class: 'error' });
    const form = el('form', { class: 'accept' },
      el('p', {}, t('quote.valid', { date: day(q.validUntil) })),
      el('label', {}, agree, ` ${t('quote.agree')}`), button, msg);
    form.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      button.setAttribute('disabled', '');
      try {
        render(await call<View>(`/api/quotes/${encodeURIComponent(id)}/accept`, {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ t: token }),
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

call<View>(`/api/quotes/${encodeURIComponent(id)}?t=${encodeURIComponent(token)}`)
  .then(render)
  .catch((e) => { root.replaceChildren(el('header', { class: 'top' }, el('h1', {}, t('quote.title')), languageSwitch()), el('p', { class: 'error' }, (e as Error).message)); });
