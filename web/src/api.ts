import type { ExplodeStep } from '../viewer/src/format';
import { language, t } from './i18n';

export interface Row { id: string; label: string }
export interface Input {
  id: string; label: string; type: 'value' | 'list' | 'checkbox';
  kind?: 'length' | 'angle' | 'number'; unit?: string;
  default?: number | string | boolean; min?: number; max?: number; step?: number;
  allowed?: number[]; rows?: Row[];
}
/** A condition of CADrs's rules list, as docs/package-format.md writes it. */
export type Condition =
  | { always: true }
  | { input: string; op: string; value?: number | string | boolean; expression?: string }
  | { feature: string; suppressed: boolean }
  | { all: Condition[] } | { any: Condition[] } | { not: Condition };
export interface RestrictRule {
  name: string; when: Condition; message: string | null;
  then: { restrict: string; min?: number; max?: number; allowed?: (number | string)[] };
}
export interface ProductConfig {
  product: { id: string; version: string; name: string };
  inputs: Input[];
  rules: RestrictRule[];
  /** Pre-built combinations that have a model: every input's value. */
  combinations: { key: string; values: Values }[];
  currency: string | null;
  /** Commercial options (delivery, assembly); amount in minor units per product; `always` ones are in every quote. */
  options: { code: string; label: string; amount: number; always: boolean }[];
  /** The room's starting colours when Settings offers the room, else null (docs/room.md). */
  room?: { floorColor: string; wallColor: string } | null;
  /** Whether the page lists the price lines; false leaves the check's lines empty. */
  priceLines?: boolean;
}
/** A combination's floor plane in its GLB's frame (docs/room.md). */
export interface Floor { origin: [number, number, number]; normal: [number, number, number]; xAxis: [number, number, number] }
export interface BomRow { partNumber?: string | null; name?: string; description?: string; quantity?: number; material?: string; areaM2?: number; lengthM?: number }
export interface Price {
  currency: string; net: number; discount: number; vat: number; gross: number; missing: string[];
  lines: { code: string; label: string; net: number }[];
  /** Each discount that applies to this product, category or order size; their amounts add up to `discount`. */
  discounts?: { label: string | null; percent?: number; amount: number }[];
}
export interface CheckResult {
  ok: boolean; key: string; messages: string[]; values: Record<string, unknown>;
  bom?: { partNumber: string | null; description: string | null; bom: BomRow[] } | null;
  modelUrl?: string | null; price?: Price; extras?: string[];
  /** The exploded view's steps for this model, empty without one. */
  explode?: ExplodeStep[];
  floor?: Floor | null;
}
export type Values = Record<string, number | string | boolean>;

/** An error the server or the hotel in front of it returned; `refused` when the reply was not the API's JSON. */
export class ApiError extends Error {
  constructor(message: string, readonly status: number, readonly refused: boolean, readonly data?: unknown) {
    super(message);
  }
}

/** Fetches the API's JSON; the server answers refusals in the page's language (Accept-Language). */
export async function call<T>(url: string, init?: RequestInit): Promise<T> {
  const headers = new Headers(init?.headers);
  headers.set('Accept-Language', language());
  const res = await fetch(url, { ...init, headers });
  let data: { error?: string } | undefined;
  try {
    data = await res.json();
  } catch {
    // The hotel answers an oversize body with its own HTML page (a 404 from WordPress on sloworks.fi), not the API's JSON.
    const large = typeof init?.body === 'string' ? init.body.length > 1_000_000 : init?.body instanceof Blob && init.body.size > 1_000_000;
    throw new ApiError(res.status === 413 || (res.status === 404 && large)
      ? t('api.tooLarge', { status: res.status })
      : t('api.notReached', { url, status: res.status }), res.status, true);
  }
  if (!res.ok) throw new ApiError(data?.error ?? `HTTP ${res.status}`, res.status, false, data);
  return data as T;
}

/** Published products and the categories that hold them, in order. */
export interface Catalog { categories: { id: string; name: string; products: string[] }[]; products: { id: string; name: string }[] }

export const api = {
  products: (lang: string) => call<Catalog>(`/api/products?lang=${encodeURIComponent(lang)}`),
  product: (id: string, lang: string) => call<ProductConfig>(`/api/products/${encodeURIComponent(id)}?lang=${encodeURIComponent(lang)}`),
  check: (id: string, values: Values, quantity: number, extras: string[]) =>
    call<CheckResult>(`/api/products/${encodeURIComponent(id)}/check`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ values, quantity, extras }),
    }),
  roomCheck: (items: { product: string; values: Values; quantity: number; extras: string[] }[]) =>
    call<{ items: { product: string; ok: boolean; messages: string[]; price: Price | null }[]; total: { currency: string; net: number; discount: number; vat: number; gross: number } | null }>('/api/room/check', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ items }),
    }),
  roomQuote: (body: { room: unknown; items: unknown[]; name: string; email: string; note: string; language: string; image: string | null }) =>
    call<{ id: string; status: 'requested' | 'sent'; validUntil: string; price: Price }>('/api/room/quotes', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    }),
  quote: (id: string, body: { values: Values; quantity: number; extras: string[]; name: string; email: string; note: string; language: string; image: string | null }) =>
    call<{ id: string; status: 'requested' | 'sent'; validUntil: string; price: Price }>(`/api/products/${encodeURIComponent(id)}/quotes`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    }),
};

/** Same key scheme as Cpq\Core\Configurator::key (docs/package-format.md). */
/** Whether a combination has these values, numbers equal up to rounding as in CADrs. */
export function sameValues(combination: Values, values: Values): boolean {
  return Object.entries(combination).every(([id, v]) => {
    const mine = values[id];
    if (typeof v === 'number' && typeof mine === 'number') return Math.abs(v - mine) <= 1e-9 * Math.max(Math.abs(v), 1);
    return v === mine;
  });
}
