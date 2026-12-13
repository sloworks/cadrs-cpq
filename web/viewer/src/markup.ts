import * as THREE from 'three';
import type { Platform } from './platform';
import {
  checkNotes, mergeNotes, newId, noteState, notesFileName, NotesError, NOTES_FORMAT, NOTES_VERSION, partPrint,
  type Mark, type MarkColor, type Note, type NotesFile, type NoteState, type Point2,
} from './notes';
import type { Tool } from './core';
import { button, h, type ViewerApp } from './ui';

/**
 * Markup and comments: pins on parts, points and sheets; arrows, text and freehand marks drawn on a
 * 3D view or a drawing sheet. Kept in a notes file the user saves and opens beside the model; the
 * browser keeps a working copy per product so a reload loses nothing.
 */

type ToolName = 'pin' | 'arrow' | 'text' | 'pen';

const COLORS: Record<MarkColor, string> = { red: '#e03131', blue: '#1c7ed6', black: '#1d1d1b' };
const SVG = 'http://www.w3.org/2000/svg';

/** Where a note's marks are drawn: the 3D view or one drawing sheet. */
interface Surface {
  svg: SVGSVGElement;
  /** Holds pins and the text box; positioned like the svg. */
  layer: HTMLElement;
  /** Surface point to svg user units. */
  toSvg(p: Point2): Point2;
  fromEvent(e: { clientX: number; clientY: number }): Point2;
  /** Size of one mark unit (stroke, arrow head) in svg user units. */
  unit: number;
}

interface Draft {
  note: Note;
  sheet: boolean;
}

export function createNotes(app: ViewerApp, panel: HTMLElement, platform: Platform): Notes {
  return new Notes(app, panel, platform);
}

/**
 * Events: `change` whenever the notes change, for a host that keeps them elsewhere (a server later).
 */
export class Notes extends EventTarget {
  notes: Note[] = [];
  /** Changes not yet saved to a notes file. */
  unsaved = false;
  private draft: Draft | null = null;
  private tool: ToolName | null = null;
  private color: MarkColor = 'red';
  /** The note whose marks are on screen. */
  private shown: Note | null = null;
  private showResolved = true;
  /** A notes file opened before its model. */
  private pending: NotesFile | null = null;
  private view: Surface;
  private sheetSurface: Surface | null = null;
  private stroke: { points: Point2[]; el: SVGElement; surface: Surface } | null = null;
  private arrow: { from: Point2; el: SVGElement; surface: Surface } | null = null;
  private textBox: HTMLInputElement | null = null;
  private listEl: HTMLElement;
  private draftEl: HTMLElement;
  private statusEl: HTMLElement;
  private toolButtons = new Map<ToolName, HTMLButtonElement>();
  private pinTool: Tool | null = null;
  private pins = new Map<Note, HTMLElement>();
  private author: HTMLInputElement;
  private picker: HTMLInputElement;

  constructor(private app: ViewerApp, private panel: HTMLElement, private platform: Platform) {
    super();
    const core = app.core;
    const stage = core.host;
    const svg = svgEl('svg', { class: 'cv-markup' }) as SVGSVGElement;
    const layer = h('div', 'cv-notes-layer');
    stage.append(svg, layer);
    this.view = {
      svg, layer, unit: 1,
      toSvg: ([x, y]) => {
        const r = stage.getBoundingClientRect();
        return [r.width / 2 + x * r.height, r.height / 2 + y * r.height];
      },
      fromEvent: (e) => {
        const r = stage.getBoundingClientRect();
        return [(e.clientX - r.left - r.width / 2) / r.height, (e.clientY - r.top - r.height / 2) / r.height];
      },
    };
    this.bindDrawing(this.view);

    core.on('render', () => {
      this.placePins();
      if (this.shown?.view || this.draft?.note.view) this.drawMarks();
    });
    core.on('model', () => this.refresh());
    core.on('visibility', () => this.placePins());
    core.on('drawing', () => this.drawingChanged());
    core.controls.addEventListener('start', () => {
      if (this.shown?.view && this.shown !== this.draft?.note) this.show(null);
    });

    this.author = h('input', { placeholder: 'Your name', 'aria-label': 'Your name', class: 'cv-author' }) as HTMLInputElement;
    this.author.value = platform.load('author') ?? '';
    this.author.addEventListener('change', () => platform.save('author', this.author.value.trim()));

    this.picker = h('input', { type: 'file', accept: '.json', hidden: '' }) as HTMLInputElement;
    this.picker.addEventListener('change', async () => {
      const f = this.picker.files?.[0];
      this.picker.value = '';
      if (f) await this.openFile(f.name, await f.text()).catch((e) => this.showError(e));
    });

    const tools = h('div', 'cv-buttons cv-note-tools');
    const toolList: [ToolName, string, string][] = [
      ['pin', 'Pin', 'Click a part or a point on a sheet to pin a comment'],
      ['arrow', 'Arrow', 'Drag to draw an arrow'],
      ['text', 'Text', 'Click to write text on the view'],
      ['pen', 'Pen', 'Draw freehand'],
    ];
    for (const [name, label, title] of toolList) {
      const b = button(label, title, () => this.setTool(this.tool === name ? null : name));
      this.toolButtons.set(name, b);
      tools.append(b);
    }
    const colors = h('select', { 'aria-label': 'Colour', title: 'Colour of new marks' }) as HTMLSelectElement;
    colors.append(...(Object.keys(COLORS) as MarkColor[]).map((c) => h('option', { value: c }, c[0].toUpperCase() + c.slice(1))));
    colors.addEventListener('change', () => (this.color = colors.value as MarkColor));
    tools.append(colors);

    this.draftEl = h('div', 'cv-note-draft');
    this.draftEl.hidden = true;
    this.listEl = h('ol', 'cv-note-list');
    this.statusEl = h('p', 'cv-muted cv-notes-status');
    const resolved = h('label', 'cv-check', h('input', { type: 'checkbox', checked: '' }), ' Show resolved');
    resolved.querySelector('input')!.addEventListener('change', (e) => {
      this.showResolved = (e.target as HTMLInputElement).checked;
      this.refresh();
    });
    panel.append(
      h('div', 'cv-buttons', this.author),
      tools,
      this.draftEl,
      this.listEl,
      h('div', 'cv-buttons',
        button('Save notes', 'Download the notes file to keep or send with the model', () => this.save()),
        button('Open notes', 'Open a notes file made for this model', () => this.picker.click()),
        resolved),
      this.statusEl,
      this.picker,
    );
    this.refresh();
  }

  // ---- files ----

  /** Everything as a notes file. */
  toFile(): NotesFile {
    const p = this.app.product;
    return {
      format: NOTES_FORMAT, version: NOTES_VERSION,
      product: { id: p?.id ?? this.pending?.product.id ?? '', name: p?.name ?? '', version: p?.version },
      notes: this.notes,
    };
  }

  save(): void {
    const p = this.app.product;
    if (!p) return;
    const json = JSON.stringify(this.toFile(), null, 1);
    this.platform.saveFile(notesFileName(p.source.name), new Blob([json], { type: 'application/json' }));
    this.unsaved = false;
    this.changed();
  }

  /** Opens a notes file's text; before a model is open it waits for one. */
  async openFile(name: string, text: string): Promise<void> {
    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch {
      throw new NotesError(`${name} is not a notes file (not JSON).`);
    }
    this.load(checkNotes(raw));
    this.panel.closest('details')?.setAttribute('open', '');
  }

  /** Adds a notes file's notes to these; a note in both keeps its latest edit. */
  load(file: NotesFile): void {
    const p = this.app.product;
    if (!p) {
      this.pending = file;
      return;
    }
    if (file.product.id && file.product.id !== p.id) {
      throw new NotesError(`These notes are for “${file.product.name}”, not “${p.name}”.`);
    }
    const before = JSON.stringify(this.notes);
    const had = this.notes.length > 0;
    this.notes = mergeNotes(this.notes, file.notes);
    // Notes that came only from the file are saved already; a merge with notes made here is not.
    if (!had) this.unsaved = false;
    else if (JSON.stringify(this.notes) !== before) this.unsaved = true;
    this.changed();
    this.setStatus(`Opened ${file.notes.length} note${file.notes.length === 1 ? '' : 's'}.`);
  }

  /** Called by the app once a package is open. */
  productOpened(): void {
    this.cancelDraft();
    this.show(null);
    const p = this.app.product!;
    this.notes = [];
    this.unsaved = false;
    try {
      const kept = JSON.parse(this.platform.load(`notes:${p.id}`) ?? 'null') as { file: unknown; unsaved: boolean } | null;
      if (kept) {
        this.notes = checkNotes(kept.file).notes;
        this.unsaved = !!kept.unsaved;
      }
    } catch {
      // A damaged working copy is dropped; the notes file is the real copy.
    }
    const pending = this.pending;
    this.pending = null;
    if (pending) {
      try {
        this.load(pending);
      } catch (e) {
        this.showError(e);
      }
    }
    this.refresh();
  }

  private changed(): void {
    const p = this.app.product;
    if (p) this.platform.save(`notes:${p.id}`, JSON.stringify({ file: this.toFile(), unsaved: this.unsaved }));
    this.statusEl.classList.remove('error');
    this.refresh();
    this.dispatchEvent(new Event('change'));
  }

  // ---- tools and drafts ----

  /** Stops the active tool; true when there was one, so Escape does nothing else. */
  cancelTool(): boolean {
    if (!this.tool && !this.draft) return false;
    if (this.tool) this.setTool(null);
    else this.cancelDraft();
    return true;
  }

  private setTool(tool: ToolName | null): void {
    const core = this.app.core;
    this.commitText();
    if (tool && !this.app.product && !this.app.drawing) return;
    this.tool = tool;
    if (tool && !this.draft) this.startDraft();
    for (const [name, b] of this.toolButtons) b.classList.toggle('on', name === tool);
    const onSheet = !!this.draft?.sheet;
    const drawing = tool === 'arrow' || tool === 'text' || tool === 'pen' || (tool === 'pin' && onSheet);
    this.view.svg.classList.toggle('active', drawing && !onSheet);
    this.sheetSurface?.svg.classList.toggle('active', drawing && onSheet);
    if (this.app.drawing) this.app.drawing.view.panLocked = drawing && onSheet;
    if (tool === 'pin' && !onSheet) {
      this.pinTool = {
        click: (hit) => {
          if (!hit || !this.draft) return;
          this.pinPart(hit.part.id, hit.point);
          this.setTool(null);
        },
        cancel: () => {},
      };
      core.setTool(this.pinTool);
    } else if (this.pinTool) {
      if (core.tool === this.pinTool) core.setTool(null);
      this.pinTool = null;
    }
  }

  private startDraft(): void {
    const app = this.app;
    const sheet = !!app.drawing;
    const note: Note = {
      id: newId(),
      number: Math.max(0, ...this.notes.map((n) => n.number)) + 1,
      author: this.author.value.trim() || undefined,
      created: new Date().toISOString(),
      text: '',
      version: app.product?.version,
      marks: [],
    };
    if (sheet) note.sheet = { drawing: app.drawing!.path, page: app.drawing!.view.page ?? 1 };
    else {
      note.view = app.currentView();
      note.configuration = app.configuration || undefined;
      const sel = [...app.core.selection];
      if (sel.length === 1) this.pinPart(sel[0], null, note);
    }
    this.draft = { note, sheet };
    this.show(null);
    if (!sheet) app.core.controls.enabled = false;
    const text = h('textarea', { placeholder: 'Comment', rows: '3', 'aria-label': 'Comment' }) as HTMLTextAreaElement;
    this.draftEl.replaceChildren(
      h('div', 'cv-note-head', `New note #${note.number}`, h('span', 'cv-muted', sheet ? ` on sheet ${note.sheet!.page}` : ' on this view')),
      text,
      h('div', 'cv-buttons',
        button('Add note', 'Save this note', () => this.finishDraft(text.value)),
        button('Cancel', 'Drop this note', () => this.cancelDraft())),
      h('p', 'cv-muted', sheet ? 'Draw on the sheet with the tools above.' : 'The view stays still while you draw; add or cancel to move it again.'),
    );
    this.draftEl.hidden = false;
    this.drawMarks();
  }

  private finishDraft(text: string): void {
    const d = this.draft;
    if (!d) return;
    this.commitText();
    d.note.text = text.trim();
    if (!d.note.text && !d.note.marks?.length && !d.note.point && !d.note.sheet?.point) {
      this.setStatus('Write a comment or draw something first.', true);
      return;
    }
    if (!d.note.marks?.length) delete d.note.marks;
    this.notes.push(d.note);
    this.endDraft();
    this.unsaved = true;
    this.shown = d.note;
    this.changed();
    this.drawMarks();
  }

  private cancelDraft(): void {
    if (!this.draft) return;
    this.endDraft();
    this.drawMarks();
    this.placePins();
  }

  private endDraft(): void {
    this.draft = null;
    this.setTool(null);
    this.app.core.controls.enabled = true;
    this.draftEl.hidden = true;
    this.draftEl.replaceChildren();
  }

  /** Pins the draft (or `note`) to a part, at `world` or with no point. */
  private pinPart(id: string, world: THREE.Vector3 | null, note = this.draft?.note): void {
    const part = this.app.core.parts.get(id);
    if (!note || !part) return;
    note.part = id;
    note.partPrint = this.print(id) ?? undefined;
    if (world) note.point = part.object.worldToLocal(world.clone()).toArray() as Note['point'];
    this.placePins();
  }

  private addMark(m: Mark): void {
    const d = this.draft;
    if (!d) return;
    (d.note.marks ??= []).push(m);
    this.drawMarks();
  }

  /** Pointer handling for drawing on a surface. */
  private bindDrawing(s: Surface): void {
    s.svg.addEventListener('pointerdown', (e) => {
      if (!this.draft || e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      const p = s.fromEvent(e);
      if (this.tool === 'pen') {
        const el = svgEl('polyline', { class: 'cv-mark' });
        s.svg.append(el);
        this.stroke = { points: [p], el, surface: s };
        s.svg.setPointerCapture(e.pointerId);
      } else if (this.tool === 'arrow') {
        const el = svgEl('g', {});
        s.svg.append(el);
        this.arrow = { from: p, el, surface: s };
        s.svg.setPointerCapture(e.pointerId);
      } else if (this.tool === 'text') {
        this.openTextBox(s, p);
      } else if (this.tool === 'pin' && this.draft.sheet) {
        this.draft.note.sheet!.point = p;
        this.setTool(null);
        this.placePins();
      }
    });
    s.svg.addEventListener('pointermove', (e) => {
      const p = s.fromEvent(e);
      if (this.stroke?.surface === s) {
        const last = this.stroke.points[this.stroke.points.length - 1];
        const [ax, ay] = s.toSvg(last), [bx, by] = s.toSvg(p);
        if (Math.hypot(bx - ax, by - ay) < 2 * s.unit) return;
        this.stroke.points.push(p);
        this.stroke.el.setAttribute('points', this.stroke.points.map((q) => s.toSvg(q).join(',')).join(' '));
        styleMark(this.stroke.el, this.color, s.unit, false);
      } else if (this.arrow?.surface === s) {
        drawArrow(this.arrow.el as SVGGElement, s.toSvg(this.arrow.from), s.toSvg(p), this.color, s.unit);
      }
    });
    s.svg.addEventListener('pointerup', (e) => {
      const p = s.fromEvent(e);
      if (this.stroke?.surface === s) {
        const pts = this.stroke.points;
        this.stroke.el.remove();
        this.stroke = null;
        if (pts.length >= 2) this.addMark({ kind: 'freehand', points: pts.map(round4), color: this.color });
      } else if (this.arrow?.surface === s) {
        const from = this.arrow.from;
        this.arrow.el.remove();
        this.arrow = null;
        const [ax, ay] = s.toSvg(from), [bx, by] = s.toSvg(p);
        if (Math.hypot(bx - ax, by - ay) < 6 * s.unit) return;
        this.addMark({ kind: 'arrow', from: round4(from), to: round4(p), color: this.color });
        // An arrow pointing at a part pins the note there, over a pin taken from the selection.
        if (s === this.view && this.draft && !this.draft.note.point) {
          const hit = this.app.core.pick(e);
          if (hit) this.pinPart(hit.part.id, hit.point);
        }
      }
    });
  }

  private openTextBox(s: Surface, p: Point2): void {
    this.commitText();
    // The layer's own pixels are the svg's user units on both surfaces.
    const [x, y] = s.toSvg(p);
    const box = h('input', { class: 'cv-note-text', placeholder: 'Text', 'aria-label': 'Text on the view' }) as HTMLInputElement;
    box.style.left = `${x}px`;
    box.style.top = `${y}px`;
    box.style.color = COLORS[this.color];
    box.dataset.x = String(p[0]);
    box.dataset.y = String(p[1]);
    box.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter') this.commitText();
      else if (e.key === 'Escape') {
        box.remove();
        this.textBox = null;
      }
    });
    box.addEventListener('blur', () => setTimeout(() => this.commitText(), 0));
    s.layer.append(box);
    this.textBox = box;
    setTimeout(() => box.focus(), 0);
  }

  private commitText(): void {
    const box = this.textBox;
    if (!box) return;
    this.textBox = null;
    const text = box.value.trim();
    box.remove();
    if (text) this.addMark({ kind: 'text', at: round4([+box.dataset.x!, +box.dataset.y!]), text, color: this.color });
  }

  // ---- showing ----

  /** Puts a note on screen: its view or sheet, then its marks. */
  async open(note: Note): Promise<void> {
    if (this.draft) this.cancelDraft();
    const app = this.app;
    if (note.sheet) {
      if (!app.product) return;
      await app.openDrawingFile(note.sheet.drawing, note.sheet.page);
    } else if (note.view) {
      app.closeDrawing();
      await app.applyView({ ...note.view, configuration: note.configuration ?? note.view.configuration }, false);
    }
    this.show(note);
  }

  private show(note: Note | null): void {
    this.shown = note;
    this.drawMarks();
    this.placePins();
    for (const li of this.listEl.children) li.classList.toggle('shown', (li as HTMLElement).dataset.id === note?.id);
  }

  /** Draws the shown note's and the draft's marks on their surfaces. */
  private drawMarks(): void {
    for (const s of [this.view, this.sheetSurface]) {
      if (!s) continue;
      for (const el of [...s.svg.querySelectorAll('.cv-note-marks')]) el.remove();
      for (const note of [this.shown, this.draft?.note]) {
        if (!note?.marks?.length || !this.onSurface(note, s)) continue;
        const g = svgEl('g', { class: 'cv-note-marks' });
        for (const m of note.marks) g.append(markEl(m, s));
        s.svg.append(g);
      }
    }
  }

  private onSurface(note: Note, s: Surface): boolean {
    const d = this.app.drawing;
    if (s === this.view) return !!note.view && !d;
    return !!note.sheet && !!d && note.sheet.drawing === d.path && note.sheet.page === (d.view.page ?? 1);
  }

  /** Numbered pins at each note's part or point. */
  private placePins(): void {
    const core = this.app.core;
    const notes = this.visibleNotes();
    const draft = this.draft?.note;
    const all = draft ? [...notes, draft] : notes;
    const r = core.host.getBoundingClientRect();
    const pins: HTMLElement[] = [];
    if (!this.app.drawing) {
      for (const n of all) {
        if (!n.view || !n.part || (n.configuration && n.configuration !== this.app.configuration)) continue;
        const part = core.parts.get(n.part);
        if (!part || !core.isVisible(part.id) || core.isGhost(part.id)) continue;
        const world = n.point
          ? part.object.localToWorld(new THREE.Vector3(...n.point))
          : part.meshes.reduce((b, m) => b.expandByObject(m), new THREE.Box3()).getCenter(new THREE.Vector3());
        const at = core.toScreen(world);
        if (!at || at.x < 0 || at.y < 0 || at.x > r.width || at.y > r.height) continue;
        const pin = this.pinEl(n);
        pin.style.transform = `translate(${at.x}px, ${at.y}px)`;
        if (pin.parentElement !== this.view.layer) this.view.layer.append(pin);
        pins.push(pin);
      }
    }
    const s = this.sheetSurface;
    if (s) {
      for (const n of all) {
        if (!n.sheet?.point || !this.onSurface(n, s)) continue;
        const pin = this.pinEl(n);
        pin.style.left = `${n.sheet.point[0] * 100}%`;
        pin.style.top = `${n.sheet.point[1] * 100}%`;
        if (pin.parentElement !== s.layer) s.layer.append(pin);
        pins.push(pin);
      }
    }
    // Pins are kept between frames so a click is not lost to a redraw.
    for (const [n, el] of this.pins) if (!pins.includes(el)) el.remove();
  }

  private pinEl(n: Note): HTMLElement {
    let pin = this.pins.get(n);
    if (!pin) {
      pin = h('button', { type: 'button', title: n.text || `Note ${n.number}` }, String(n.number));
      if (n !== this.draft?.note) pin.addEventListener('click', () => this.open(n));
      pin.addEventListener('pointerdown', (e) => e.stopPropagation());
      this.pins.set(n, pin);
    }
    pin.className = `cv-pin ${this.state(n)}${n.resolved ? ' resolved' : ''}${n === this.shown ? ' shown' : ''}${n === this.draft?.note ? ' draft' : ''}`;
    return pin;
  }

  private visibleNotes(): Note[] {
    return this.notes.filter((n) => this.showResolved || !n.resolved);
  }

  private drawingChanged(): void {
    const d = this.app.drawing;
    if (this.draft && this.draft.sheet !== !!d) this.cancelDraft();
    if (this.shown && ((this.shown.sheet && !d) || (this.shown.view && d))) this.show(null);
    if (d?.view.sheet && !d.view.sheet.querySelector('.cv-sheet-notes')) {
      const view = d.view;
      const svg = svgEl('svg', { class: 'cv-markup', preserveAspectRatio: 'none' }) as SVGSVGElement;
      const layer = h('div', 'cv-notes-layer');
      const wrap = h('div', 'cv-sheet-notes');
      wrap.append(svg, layer);
      view.sheet!.append(wrap);
      const size = () => view.size ?? { w: 1, h: 1 };
      const sync = () => {
        const { w, h: ht } = size();
        svg.setAttribute('viewBox', `0 0 ${w} ${ht}`);
        surface.unit = Math.max(w, ht) / 900;
      };
      const surface: Surface = {
        svg, layer, unit: 1,
        toSvg: ([x, y]) => [x * size().w, y * size().h],
        fromEvent: (e) => {
          const r = svg.getBoundingClientRect();
          return [(e.clientX - r.left) / (r.width || 1), (e.clientY - r.top) / (r.height || 1)];
        },
      };
      this.sheetSurface = surface;
      this.bindDrawing(surface);
      sync();
      view.onSheet?.(() => {
        sync();
        if (this.draft?.sheet && this.draft.note.sheet!.page !== view.page) this.cancelDraft();
        if (this.shown?.sheet && this.shown.sheet.page !== view.page) this.shown = null;
        this.drawMarks();
        this.placePins();
      });
    }
    this.drawMarks();
    this.placePins();
  }

  // ---- state ----

  private print(id: string): string | null {
    const part = this.app.core.parts.get(id);
    if (!part) return null;
    let triangles = 0;
    const box = new THREE.Box3();
    for (const m of part.meshes) {
      const g = m.geometry;
      triangles += (g.index ? g.index.count : g.attributes.position.count) / 3;
      box.expandByObject(m);
    }
    const size = box.getSize(new THREE.Vector3()).toArray() as [number, number, number];
    return partPrint(triangles, size, this.app.bom?.parts[id]?.partNumber);
  }

  private state(n: Note): NoteState {
    const p = this.app.product;
    if (!p) return 'current';
    return noteState(n, {
      version: p.version,
      configurations: p.configurations.map((c) => c.key),
      configuration: this.app.configuration,
      drawings: p.drawings().map((d) => d.file),
      print: (id) => this.print(id),
    });
  }

  // ---- panel ----

  /** Shows a failure (a notes file that does not fit) under the notes list. */
  showError(e: unknown): void {
    this.setStatus(errorText(e), true);
  }

  private setStatus(text: string, error = false): void {
    this.statusEl.textContent = text;
    this.statusEl.classList.toggle('error', error);
  }

  private refresh(): void {
    for (const el of this.pins.values()) el.remove();
    this.pins.clear();
    const notes = this.visibleNotes();
    const p = this.app.product;
    const config = (key?: string) => (key && p?.configuration(key)?.label) || key || '';
    this.listEl.replaceChildren(...notes.map((n) => {
      const state = this.state(n);
      const where = n.sheet
        ? `${p?.drawings().find((d) => d.file === n.sheet!.drawing)?.name ?? n.sheet.drawing}, sheet ${n.sheet.page}`
        : (p && p.configurations.length > 1 ? config(n.configuration) : '');
      const head = h('div', 'cv-note-head',
        h('b', {}, `#${n.number}`), ` ${n.author ?? 'Anonymous'}`,
        h('span', 'cv-muted', ` · ${shortDate(n.created)}`),
        ...(state === 'outdated' ? [h('span', 'cv-tag outdated', 'outdated')] : []),
        ...(n.resolved ? [h('span', 'cv-tag', 'resolved')] : []));
      const li = h('li', { 'data-id': n.id, class: `cv-note ${state}${n.resolved ? ' resolved' : ''}${n === this.shown ? ' shown' : ''}` }, head);
      if (where) li.append(h('div', 'cv-muted cv-note-where', where));
      if (n.part) li.append(h('div', 'cv-muted cv-note-where', `Part: ${this.app.bom?.parts[n.part]?.name ?? this.app.core.parts.get(n.part)?.name ?? n.part}`));
      if (n.text) li.append(h('p', 'cv-note-body', n.text));
      for (const r of n.replies ?? []) li.append(h('p', 'cv-note-reply', h('b', {}, r.author ?? 'Anonymous'), h('span', 'cv-muted', ` · ${shortDate(r.created)}`), h('br'), r.text));
      const reply = h('input', { placeholder: 'Reply', 'aria-label': 'Reply' }) as HTMLInputElement;
      reply.addEventListener('keydown', (e) => {
        e.stopPropagation();
        if (e.key !== 'Enter' || !reply.value.trim()) return;
        (n.replies ??= []).push({ author: this.author.value.trim() || undefined, created: new Date().toISOString(), text: reply.value.trim() });
        this.touch(n);
      });
      li.append(h('div', 'cv-buttons',
        button('Show', 'Go to the view or sheet of this note', () => this.open(n)),
        button(n.resolved ? 'Reopen' : 'Resolve', n.resolved ? 'Mark as open again' : 'Mark as done', () => {
          if (n.resolved) delete n.resolved;
          else n.resolved = true;
          this.touch(n);
        }),
        button('Delete', 'Delete this note', () => {
          this.notes = this.notes.filter((x) => x !== n);
          if (this.shown === n) this.show(null);
          this.unsaved = true;
          this.changed();
        }),
        reply));
      head.addEventListener('click', () => this.open(n));
      return li;
    }));
    if (!notes.length) this.listEl.append(h('li', 'cv-muted', this.notes.length ? 'Every note is resolved.' : 'No notes yet. Pick a tool to add one.'));
    const count = `${this.notes.length} note${this.notes.length === 1 ? '' : 's'}`;
    if (!this.statusEl.classList.contains('error')) this.statusEl.textContent = this.unsaved ? `${count} · not saved to a notes file yet` : count;
    this.placePins();
  }

  private touch(n: Note): void {
    n.updated = new Date().toISOString();
    this.unsaved = true;
    this.changed();
  }
}

// ---- drawing marks ----

function svgEl(tag: string, attrs: Record<string, string>): SVGElement {
  const e = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  return e;
}

function styleMark(el: SVGElement, color: MarkColor, unit: number, fill: boolean): void {
  el.setAttribute('stroke', COLORS[color]);
  el.setAttribute('stroke-width', String(2.5 * unit));
  el.setAttribute('fill', fill ? COLORS[color] : 'none');
  el.setAttribute('stroke-linecap', 'round');
  el.setAttribute('stroke-linejoin', 'round');
}

function drawArrow(g: SVGGElement, [ax, ay]: Point2, [bx, by]: Point2, color: MarkColor, unit: number): void {
  const len = Math.hypot(bx - ax, by - ay) || 1;
  const ux = (bx - ax) / len, uy = (by - ay) / len;
  const head = Math.min(14 * unit, len * 0.6), wide = head * 0.45;
  const line = svgEl('line', { x1: String(ax), y1: String(ay), x2: String(bx - ux * head * 0.8), y2: String(by - uy * head * 0.8) });
  const tip = svgEl('polygon', {
    points: [[bx, by], [bx - ux * head - uy * wide, by - uy * head + ux * wide], [bx - ux * head + uy * wide, by - uy * head - ux * wide]].map((p) => p.join(',')).join(' '),
  });
  styleMark(line, color, unit, false);
  styleMark(tip, color, unit, true);
  g.replaceChildren(line, tip);
}

function markEl(m: Mark, s: Surface): SVGElement {
  const color = m.color ?? 'red';
  if (m.kind === 'arrow') {
    const g = svgEl('g', { class: 'cv-mark' }) as SVGGElement;
    drawArrow(g, s.toSvg(m.from), s.toSvg(m.to), color, s.unit);
    return g;
  }
  if (m.kind === 'freehand') {
    const el = svgEl('polyline', { class: 'cv-mark', points: m.points.map((p) => s.toSvg(p).join(',')).join(' ') });
    styleMark(el, color, s.unit, false);
    return el;
  }
  const [x, y] = s.toSvg(m.at);
  const el = svgEl('text', { class: 'cv-mark cv-mark-text', x: String(x), y: String(y), 'dominant-baseline': 'central', 'font-size': String(15 * s.unit) });
  el.setAttribute('fill', COLORS[color]);
  el.setAttribute('stroke-width', String(4 * s.unit));
  el.textContent = m.text;
  return el;
}

function round4(p: Point2): Point2 {
  return [Math.round(p[0] * 10_000) / 10_000, Math.round(p[1] * 10_000) / 10_000];
}

function shortDate(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
}

function errorText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

