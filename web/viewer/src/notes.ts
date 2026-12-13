/**
 * The notes file (`<model>.notes.json`): markup and comments kept beside a `.cadrs-product`,
 * never inside it. Pure data, no DOM or three.js, so a server store can reuse it later.
 */
import type { ViewState, Vec3 } from './format';

export const NOTES_FORMAT = 'cadrs-notes';
export const NOTES_VERSION = 1;

/** A point in the plane of a view or a sheet. */
export type Point2 = [number, number];

export type MarkColor = 'red' | 'blue' | 'black';

export type Mark =
  | { kind: 'arrow'; from: Point2; to: Point2; color?: MarkColor }
  | { kind: 'text'; at: Point2; text: string; color?: MarkColor }
  | { kind: 'freehand'; points: Point2[]; color?: MarkColor };

export interface Reply {
  author?: string;
  created: string;
  text: string;
}

/**
 * One comment with its marks. 3D notes carry `view`; marks on it are in view units: x and y from the
 * view's centre divided by its height, y down. Sheet notes carry `sheet`; marks are fractions of
 * the sheet's width and height from its top left.
 */
export interface Note {
  id: string;
  number: number;
  author?: string;
  created: string;
  updated?: string;
  text: string;
  resolved?: boolean;
  replies?: Reply[];
  /** `Product.version` when the note was made. */
  version?: string;
  configuration?: string;
  /** The part the note is pinned to. */
  part?: string;
  /** `partPrint` of that part when the note was made, to spot a changed part. */
  partPrint?: string;
  /** The pin: in the part's own frame when `part` is set, else model coordinates (metres). */
  point?: Vec3;
  view?: ViewState;
  sheet?: { drawing: string; page: number; point?: Point2 };
  marks?: Mark[];
}

export interface NotesFile {
  format: typeof NOTES_FORMAT;
  version: number;
  product: { id: string; name: string; version?: string };
  notes: Note[];
}

export class NotesError extends Error {}

const MAX_NOTES = 2000;
const MAX_MARKS = 200;
const MAX_POINTS = 5000;
const MAX_TEXT = 10_000;

/** Checks a parsed notes file and drops what it cannot use; throws when it is not one. */
export function checkNotes(raw: unknown): NotesFile {
  const o = raw as NotesFile;
  if (!o || typeof o !== 'object' || o.format !== NOTES_FORMAT) throw new NotesError('Not a CADrs notes file.');
  if (typeof o.version !== 'number' || o.version > NOTES_VERSION) {
    throw new NotesError(`These notes are format version ${o.version}; this viewer reads up to ${NOTES_VERSION}. Update the viewer.`);
  }
  if (!o.product || typeof o.product.id !== 'string') throw new NotesError('The notes file does not name its product.');
  if (!Array.isArray(o.notes)) throw new NotesError('The notes file has no notes list.');
  const notes: Note[] = [];
  for (const n of o.notes.slice(0, MAX_NOTES)) {
    const note = checkNote(n);
    if (note) notes.push(note);
  }
  return { format: NOTES_FORMAT, version: NOTES_VERSION, product: { id: o.product.id, name: str(o.product.name) ?? o.product.id, version: str(o.product.version) }, notes };
}

function checkNote(n: Note): Note | null {
  if (!n || typeof n !== 'object' || typeof n.id !== 'string' || !n.id) return null;
  const out: Note = {
    id: n.id.slice(0, 100),
    number: Number.isInteger(n.number) && n.number > 0 ? n.number : 0,
    created: str(n.created) ?? '',
    text: str(n.text, MAX_TEXT) ?? '',
  };
  for (const k of ['author', 'updated', 'version', 'configuration', 'part', 'partPrint'] as const) {
    const v = str(n[k], 500);
    if (v !== undefined) out[k] = v;
  }
  if (n.resolved === true) out.resolved = true;
  if (Array.isArray(n.replies)) {
    out.replies = n.replies.slice(0, 500).filter((r) => r && typeof r.text === 'string')
      .map((r) => ({ author: str(r.author, 500), created: str(r.created) ?? '', text: r.text.slice(0, MAX_TEXT) }));
  }
  if (vec3(n.point)) out.point = n.point;
  if (n.view && vec3(n.view.camera?.position) && vec3(n.view.camera?.target)) out.view = n.view;
  if (n.sheet && typeof n.sheet.drawing === 'string' && Number.isInteger(n.sheet.page)) {
    out.sheet = { drawing: n.sheet.drawing, page: n.sheet.page };
    if (point2(n.sheet.point)) out.sheet.point = n.sheet.point;
  }
  if (!out.view && !out.sheet) return null;
  if (Array.isArray(n.marks)) out.marks = n.marks.slice(0, MAX_MARKS).map(checkMark).filter((m): m is Mark => !!m);
  return out;
}

function checkMark(m: Mark): Mark | null {
  if (!m || typeof m !== 'object') return null;
  const color = (['red', 'blue', 'black'] as const).find((c) => c === m.color);
  const c = color ? { color } : {};
  if (m.kind === 'arrow' && point2(m.from) && point2(m.to)) return { kind: 'arrow', from: m.from, to: m.to, ...c };
  if (m.kind === 'text' && point2(m.at) && typeof m.text === 'string') return { kind: 'text', at: m.at, text: m.text.slice(0, 1000), ...c };
  if (m.kind === 'freehand' && Array.isArray(m.points)) {
    const points = m.points.slice(0, MAX_POINTS).filter(point2);
    return points.length >= 2 ? { kind: 'freehand', points, ...c } : null;
  }
  return null;
}

function str(v: unknown, max = 100): string | undefined {
  return typeof v === 'string' ? v.slice(0, max) : undefined;
}

function vec3(v: unknown): v is Vec3 {
  return Array.isArray(v) && v.length === 3 && v.every((x) => typeof x === 'number' && Number.isFinite(x));
}

function point2(v: unknown): v is Point2 {
  return Array.isArray(v) && v.length === 2 && v.every((x) => typeof x === 'number' && Number.isFinite(x));
}

/**
 * Joins two note lists by id: a note in both keeps the later `updated` (else `created`), new ones
 * are added. Numbers stay unique: a clashing incoming note gets the next free one.
 */
export function mergeNotes(mine: Note[], incoming: Note[]): Note[] {
  const byId = new Map(mine.map((n) => [n.id, n]));
  for (const n of incoming) {
    const have = byId.get(n.id);
    if (!have || stamp(n) > stamp(have)) byId.set(n.id, n);
  }
  const out = [...byId.values()].sort((a, b) => a.number - b.number || a.created.localeCompare(b.created));
  const used = new Set<number>();
  let next = Math.max(0, ...out.map((n) => n.number)) + 1;
  return out.map((n) => {
    if (n.number > 0 && !used.has(n.number)) {
      used.add(n.number);
      return n;
    }
    const m = { ...n, number: next++ };
    used.add(m.number);
    return m;
  });
}

function stamp(n: Note): string {
  return n.updated ?? n.created;
}

/** `table.cadrs-product` → `table.notes.json`. */
export function notesFileName(modelName: string): string {
  const base = modelName.replace(/\/+$/, '').split('/').pop() || 'model';
  return `${base.replace(/\.(cadrs-product|zip|json)$/i, '') || 'model'}.notes.json`;
}

export function isNotesFile(name: string): boolean {
  return /\.notes\.json$/i.test(name);
}

/** Short content hash (53-bit cyrb53, hex) of a file's bytes: the package version notes record. */
export function contentHash(bytes: Uint8Array): string {
  let h1 = 0xdeadbeef, h2 = 0x41c6ce57;
  for (let i = 0; i < bytes.length; i++) {
    const c = bytes[i];
    h1 = Math.imul(h1 ^ c, 2654435761);
    h2 = Math.imul(h2 ^ c, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(16).padStart(14, '0');
}

/**
 * What identifies a part's shape across versions: triangle count, size to 0.1 mm and part number.
 * `size` is in metres.
 */
export function partPrint(triangles: number, size: Vec3, partNumber?: string): string {
  const s = size.map((v) => Math.round(v * 10_000)).join('x');
  return `${triangles}:${s}${partNumber ? `:${partNumber}` : ''}`;
}

export type NoteState = 'current' | 'outdated' | 'elsewhere';

/**
 * Whether a note still fits the opened package. `outdated`: made on another version and its
 * configuration, part or drawing is gone or its part changed shape. `elsewhere`: on another
 * configuration than the one shown, so its part cannot be checked yet.
 */
export function noteState(
  note: Note,
  now: { version: string; configurations: string[]; configuration: string; drawings: string[]; print(part: string): string | null },
): NoteState {
  const same = !!note.version && note.version === now.version;
  if (note.sheet) return same || now.drawings.includes(note.sheet.drawing) ? 'current' : 'outdated';
  if (note.configuration && !now.configurations.includes(note.configuration)) return 'outdated';
  if (note.configuration && note.configuration !== now.configuration) return 'elsewhere';
  if (same || !note.part) return 'current';
  const print = now.print(note.part);
  return print && (!note.partPrint || print === note.partPrint) ? 'current' : 'outdated';
}

export function newId(): string {
  const r = globalThis.crypto?.randomUUID?.();
  return r ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}
