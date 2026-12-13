import { call } from './api';

/** The customer's quote page, opened from the link in the quote email: view, download and accept. */
interface View {
  id: string; productName: string; quantity: number; customerName: string; status: 'requested' | 'sent' | 'accepted';
  validUntil: string; expired: boolean; acceptedAt: string | null; currency: string; gross: number; net: number; vat: number;
}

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
const money = (minor: number, currency: string) => new Intl.NumberFormat('en', { style: 'currency', currency }).format(minor / 10 ** (new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions().maximumFractionDigits ?? 2));

function render(q: View): void {
  document.title = `Quote ${q.id}`;
  const pdf = el('a', { href: `/api/quotes/${encodeURIComponent(q.id)}/pdf?t=${encodeURIComponent(t)}`, target: '_blank' }, 'Download the quote (PDF)');
  const body: (Node | string)[] = [
    el('h1', {}, `Quote ${q.id}`),
    el('p', {}, `For ${q.customerName}: ${q.quantity} × ${q.productName}`),
    el('p', { class: 'total' }, money(q.gross, q.currency)),
    el('p', { class: 'sub' }, `${money(q.net, q.currency)} + VAT ${money(q.vat, q.currency)}`),
    el('p', {}, pdf),
  ];
  if (q.status === 'accepted') {
    body.push(el('p', { class: 'ok' }, `You accepted this quote on ${q.acceptedAt?.slice(0, 10)}. Thank you! We will confirm your order by email.`));
  } else if (q.expired) {
    body.push(el('p', { class: 'error' }, `This quote was valid until ${q.validUntil}. Reply to the quote email and we'll send you a new one.`));
  } else {
    const agree = el('input', { type: 'checkbox', required: '' });
    const button = el('button', { type: 'submit' }, 'Accept and order');
    const msg = el('p', { role: 'status', class: 'error' });
    const form = el('form', { class: 'accept' },
      el('p', {}, `Valid until ${q.validUntil}. Check the PDF, then accept to order. We will confirm the order and delivery by email.`),
      el('label', {}, agree, ' I accept this quote and its terms, and order the products in it.'), button, msg);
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
