import { t } from './i18n';
/**
 * The `.cadrs-product` format as the viewer reads it: CADrs's `product.json` version 1 plus the
 * optional viewer additions in `docs/viewer.md`. Everything here is pure data, no three.js.
 */

export type Vec3 = [number, number, number];
/** A plain string, or one string per language code. */
export type Label = string | Record<string, string>;
export type Scalar = string | number | boolean;

export interface ManifestInput {
  id: string;
  name: string;
  label?: Label;
  type: 'list' | 'checkbox' | 'value';
  unit?: string;
  default?: Scalar;
  options?: { id: string; name: string; label?: Label }[];
}

/** A BOM row as CADrs PR 29 writes it inline in a combination. */
export interface CadrsBomRow {
  name: string;
  part_number?: string | null;
  description?: string | null;
  material?: string | null;
  /** mm³ */
  volume?: number | null;
  /** kg */
  mass?: number | null;
  quantity?: number;
  parts?: string[];
}

/** `bom.json` in the shape of CADrs's get_bom (docs/package-format.md). */
export interface BomFile {
  properties?: Record<string, Scalar>;
  columns?: string[];
  rows?: { quantity?: number; cells?: Record<string, Scalar | null>; parts?: string[] }[];
  parts?: Record<string, PartInfo>;
  explode?: ExplodeStep[];
}

/** What the file says about one part, keyed by part id. */
export interface PartInfo {
  name?: string;
  partNumber?: string;
  material?: string;
  /** kg */
  mass?: number;
  /** mm³ */
  volume?: number;
  /** Custom properties, already without internal ones. */
  properties?: Record<string, Scalar | { value: Scalar; unit?: string }>;
  /** Exact circles for measuring, in model coordinates (metres). */
  circles?: { center: Vec3; normal: Vec3; radius: number }[];
}

/** A move along `direction` by `distance`, or a turn given by `rotate`. */
export interface ExplodeStep {
  parts: string[];
  /** Model coordinates; normalised by the viewer. */
  direction?: Vec3;
  /** Metres. */
  distance?: number;
  /** A turn about the axis through `point` (metres) along `axis` by `angle` (radians). */
  rotate?: { point: Vec3; axis: Vec3; angle: number };
  /** Steps with the same order move together, each group from where the earlier left its parts; default is the step's index. */
  order?: number;
}

export interface SectionState {
  /** Plane normal in model coordinates. */
  normal: Vec3;
  /** Signed distance of the plane from the origin along `normal`, metres. */
  offset: number;
  /** Keep the side the normal points away from. */
  flip?: boolean;
}

export interface CameraState {
  position: Vec3;
  target: Vec3;
  up?: Vec3;
  projection?: 'perspective' | 'orthographic';
  /** Orthographic: height of the view at the target, metres. */
  height?: number;
}

/** A named view: everything needed to put the screen back as it was. */
export interface ViewState {
  name?: string;
  camera: CameraState;
  configuration?: string;
  hidden?: string[];
  isolated?: string[] | null;
  section?: SectionState[];
  /** 0 assembled to 1 fully exploded. */
  explode?: number;
}

export interface ManifestCombination {
  key: string;
  label?: Label;
  values: Record<string, Scalar>;
  model?: string;
  bom?: CadrsBomRow[];
  parts?: Record<string, PartInfo>;
  explode?: ExplodeStep[];
}

export interface Manifest {
  format: string;
  version: number;
  name: string;
  label?: Label;
  generator?: string;
  document?: { id: string; name: string };
  studio?: { id: string; name: string };
  inputs?: ManifestInput[];
  rules?: unknown[];
  combinations?: ManifestCombination[];
  namedViews?: ViewState[];
  explode?: ExplodeStep[];
  /** Drawing sheets in the package (PDF, DXF). */
  drawings?: DrawingEntry[];
}

export interface DrawingEntry {
  name: string;
  /** Entry path in the package. */
  file: string;
  label?: Label;
}

export const FORMAT = 'cadrs-product';
/** The highest `version` this reader knows. */
export const VERSION = 1;

export class FormatError extends Error {}

export function checkManifest(m: unknown): Manifest {
  const o = m as Manifest;
  if (!o || typeof o !== 'object') throw new FormatError(t('f.notObject'));
  if (o.format !== FORMAT) throw new FormatError(t('f.format', { format: String(o.format) }));
  if (typeof o.version !== 'number' || o.version > VERSION) {
    throw new FormatError(t('f.version', { version: String(o.version), max: VERSION }));
  }
  if (!Array.isArray(o.combinations) || o.combinations.length === 0) {
    throw new FormatError(t('f.noConfigs'));
  }
  return o;
}

export function labelText(label: Label | undefined, fallback: string, lang = 'en'): string {
  if (!label) return fallback;
  if (typeof label === 'string') return label;
  return label[lang] ?? label.en ?? Object.values(label)[0] ?? fallback;
}

/** A combination's name in lists: its own label, else its input values ("Top Oak, Length 1200 mm"). */
export function combinationLabel(m: Manifest, c: ManifestCombination, lang = 'en'): string {
  if (c.label) return labelText(c.label, c.key, lang);
  const parts: string[] = [];
  for (const input of m.inputs ?? []) {
    if (!(input.id in c.values)) continue;
    const v = c.values[input.id];
    const name = labelText(input.label, input.name, lang);
    if (input.type === 'list') {
      const opt = input.options?.find((o) => o.id === v);
      parts.push(`${name} ${opt ? labelText(opt.label, opt.name, lang) : String(v)}`);
    } else if (input.type === 'checkbox') {
      parts.push(`${name} ${v ? 'on' : 'off'}`);
    } else {
      parts.push(`${name} ${formatNumber(Number(v))}${input.unit ? ` ${input.unit}` : ''}`);
    }
  }
  return parts.length ? parts.join(', ') : c.key;
}

/** The model entry: CADrs PR 29 names it; the CPQ's folder layout puts it under the key. */
export function modelPath(c: ManifestCombination): string {
  return c.model ?? `combinations/${c.key}/model.glb`;
}

export function bomPath(c: ManifestCombination): string {
  return `combinations/${c.key}/bom.json`;
}

export interface BomLine {
  quantity: number;
  cells: Record<string, Scalar>;
  /** Part ids the line covers; empty when the file does not say. */
  parts: string[];
  /** The name to match against model nodes when `parts` is empty. */
  name?: string;
}

export interface Bom {
  properties: Record<string, Scalar>;
  columns: string[];
  rows: BomLine[];
  parts: Record<string, PartInfo>;
  explode: ExplodeStep[];
}

/** Inline CADrs rows and get_bom's `bom.json` read into one shape. */
export function normaliseBom(c: ManifestCombination, file: BomFile | null, manifest?: Manifest): Bom {
  const parts = { ...(file?.parts ?? {}), ...(c.parts ?? {}) };
  const explode = c.explode ?? file?.explode ?? manifest?.explode ?? [];
  if (file?.rows) {
    const columns = (file.columns ?? []).filter((col) => col !== 'Quantity');
    return {
      properties: file.properties ?? {},
      columns: ['Quantity', ...columns],
      parts,
      explode,
      rows: file.rows.map((r) => {
        const cells: Record<string, Scalar> = {};
        for (const [k, v] of Object.entries(r.cells ?? {})) if (v !== null && v !== undefined) cells[k] = v;
        const quantity = r.quantity ?? 1;
        cells.Quantity = quantity;
        return { quantity, cells, parts: r.parts ?? [], name: String(cells.Name ?? cells.Description ?? '') || undefined };
      }),
    };
  }
  const rows = c.bom ?? [];
  const columns = ['Quantity', 'Name', 'Part number', 'Description', 'Material', 'Mass (kg)'];
  const out: BomLine[] = rows.map((r) => {
    const cells: Record<string, Scalar> = { Quantity: r.quantity ?? 1, Name: r.name };
    if (r.part_number) cells['Part number'] = r.part_number;
    if (r.description) cells.Description = r.description;
    if (r.material) cells.Material = r.material;
    if (typeof r.mass === 'number') cells['Mass (kg)'] = round(r.mass, 3);
    return { quantity: r.quantity ?? 1, cells, parts: r.parts ?? [], name: r.name };
  });
  return { properties: {}, columns: columns.filter((col) => out.some((r) => col in r.cells)), rows: out, parts, explode };
}

export function bomCsv(bom: Bom): string {
  const esc = (v: unknown) => {
    const s = v === undefined || v === null ? '' : String(v);
    return /[",\n;]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const lines = [bom.columns.map(esc).join(',')];
  for (const r of bom.rows) lines.push(bom.columns.map((c) => esc(r.cells[c])).join(','));
  return lines.join('\r\n') + '\r\n';
}

export function formatNumber(v: number, digits = 2): string {
  if (!Number.isFinite(v)) return '–';
  return String(round(v, digits));
}

export function round(v: number, digits: number): number {
  const f = 10 ** digits;
  return Math.round(v * f) / f;
}

/** View state in a URL fragment: base64url of its JSON. */
export function encodeView(v: ViewState): string {
  const bytes = new TextEncoder().encode(JSON.stringify(v));
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function decodeView(s: string): ViewState | null {
  try {
    const bin = atob(s.replace(/-/g, '+').replace(/_/g, '/'));
    const bytes = Uint8Array.from(bin, (ch) => ch.charCodeAt(0));
    const v = JSON.parse(new TextDecoder().decode(bytes)) as ViewState;
    return v && Array.isArray(v.camera?.position) && Array.isArray(v.camera?.target) ? v : null;
  } catch {
    return null;
  }
}
