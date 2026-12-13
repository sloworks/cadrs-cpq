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
  /** Commercial options (delivery, assembly); amount in minor units per product. */
  options: { code: string; label: string; amount: number }[];
}
export interface BomRow { partNumber: string; description?: string; quantity?: number; material?: string; areaM2?: number }
export interface Price {
  currency: string; net: number; discount: number; vat: number; gross: number; missing: string[];
  lines: { code: string; label: string; net: number }[];
}
export interface CheckResult {
  ok: boolean; key: string; messages: string[]; values: Record<string, unknown>;
  bom?: { partNumber: string; description: string; bom: BomRow[] } | null;
  modelUrl?: string | null; price?: Price; extras?: string[];
}
export type Values = Record<string, number | string | boolean>;

export async function call<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  const data = await res.json();
  if (!res.ok) throw Object.assign(new Error(data.error ?? `HTTP ${res.status}`), { data });
  return data as T;
}

export const api = {
  product: (id: string, lang: string) => call<ProductConfig>(`/api/products/${encodeURIComponent(id)}?lang=${encodeURIComponent(lang)}`),
  check: (id: string, values: Values, quantity: number, extras: string[]) =>
    call<CheckResult>(`/api/products/${encodeURIComponent(id)}/check`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ values, quantity, extras }),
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
