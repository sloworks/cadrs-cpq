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
  keyInputs: string[];
  builtKeys: string[];
  currency: string | null;
}
export interface BomRow { partNumber: string; description?: string; quantity?: number; material?: string; areaM2?: number }
export interface Price {
  currency: string; net: number; discount: number; vat: number; gross: number; missing: string[];
  lines: { code: string; label: string; net: number }[];
}
export interface CheckResult {
  ok: boolean; key: string; messages: string[]; values: Record<string, unknown>;
  bom?: { partNumber: string; description: string; bom: BomRow[] } | null;
  modelUrl?: string | null; price?: Price;
}
export type Values = Record<string, number | string | boolean>;

async function call<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  const data = await res.json();
  if (!res.ok) throw Object.assign(new Error(data.error ?? `HTTP ${res.status}`), { data });
  return data as T;
}

export const api = {
  product: (id: string, lang: string) => call<ProductConfig>(`/api/products/${encodeURIComponent(id)}?lang=${encodeURIComponent(lang)}`),
  check: (id: string, values: Values, quantity: number) =>
    call<CheckResult>(`/api/products/${encodeURIComponent(id)}/check`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ values, quantity }),
    }),
  quote: (id: string, body: { values: Values; quantity: number; name: string; email: string; language: string }) =>
    call<{ id: string; status: string; price: Price }>(`/api/products/${encodeURIComponent(id)}/quotes`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    }),
};

/** Same key scheme as Cpq\Core\Configurator::key (docs/package-format.md). */
export function combinationKey(keyInputs: string[], values: Values): string {
  return keyInputs.map((id) => {
    const v = values[id];
    if (typeof v === 'boolean') return v ? '1' : '0';
    if (typeof v === 'number') return Number.isInteger(v) ? String(v) : String(+v.toFixed(6));
    return String(v);
  }).join('_');
}
