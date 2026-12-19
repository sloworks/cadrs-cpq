import * as THREE from 'three';
import { ViewerCore, type PictureOptions, type StandardView, type TreeNode } from './core';
import { bomCsv, decodeView, encodeView, formatNumber, labelText, type Bom, type BomLine, type DrawingEntry, type ExplodeStep, type PartInfo, type ViewState } from './format';
import type { Notes } from './markup';
import { Measure, type MeasureMode } from './measure';
import { browserPlatform, type Platform } from './platform';
import type { Product } from './product';
import { columnName, setLanguage, t } from './i18n';

/** Which parts of the interface a host shows. */
export interface Panels {
  tree: boolean;
  bom: boolean;
  properties: boolean;
  configurations: boolean;
  views: boolean;
  section: boolean;
  explode: boolean;
  measure: boolean;
  visibility: boolean;
  drawings: boolean;
  /** Markup and comments, saved in a notes file beside the model. */
  notes: boolean;
  /** The explode slider panel; the toolbar's Explode button comes with `explode`. */
  explodeSlider: boolean;
  snapshot: boolean;
}

export const ALL_PANELS: Panels = {
  tree: true, bom: true, properties: true, configurations: true, views: true,
  section: true, explode: true, measure: true, visibility: true, drawings: true, notes: true,
  explodeSlider: true, snapshot: true,
};

/** The product page: the model with navigation and explode, no side panels. */
export const CPQ_PANELS: Panels = {
  tree: false, bom: false, properties: false, configurations: false, views: false,
  section: false, explode: true, measure: false, visibility: false, drawings: false, notes: false,
  explodeSlider: false, snapshot: false,
};

/** The drawing viewer, injected by hosts that show drawings so others leave pdf.js out. */
export interface DrawingViewer {
  readonly el: HTMLElement;
  open(bytes: Uint8Array, kind: string): Promise<void>;
  close(): void;
  /** The rest is for markup on sheets; a viewer without it takes no sheet notes. */
  readonly sheet?: HTMLElement;
  readonly page?: number;
  /** Sheet size at zoom 1, CSS pixels. */
  readonly size?: { w: number; h: number };
  panLocked?: boolean;
  goto?(page: number): Promise<void>;
  onSheet?(fn: () => void): void;
}

export interface AppOptions {
  panels?: Partial<Panels>;
  platform?: Platform;
  lang?: string;
  ground?: boolean;
  exposure?: number;
  /** Every rotate turns without roll (CADrs's "Keep the camera up"). */
  keepUp?: boolean;
  drawings?: { kind(path: string): string | null; create(onClose: () => void): DrawingViewer };
  /**
   * Markup and comments (`createNotes` in `markup.ts`), injected like `drawings` so hosts without
   * notes leave that code out of their bundle.
   */
  notes?: (app: ViewerApp, panel: HTMLElement, platform: Platform) => Notes;
  /** Called when the shown view changes, for hosts that keep it in the URL. */
  onViewLink?: (fragment: string) => void;
}

/**
 * The viewer with its panels around a {@link ViewerCore}: the standalone page shows them all,
 * other hosts pick. Everything reads the package through {@link Product}.
 */
export class ViewerApp {
  readonly core: ViewerCore;
  readonly measure: Measure;
  readonly el: HTMLElement;
  product: Product | null = null;
  configuration = '';
  bom: Bom | null = null;
  notes: Notes | null = null;
  /** The drawing shown in place of the 3D view, with its path in the package. */
  drawing: { view: DrawingViewer; path: string } | null = null;
  private panels: Panels;
  private platform: Platform;
  private stage: HTMLElement;
  private side: HTMLElement;
  private right: HTMLElement;
  private bottom: HTMLElement;
  private toolbar: HTMLElement;
  private configSelect: HTMLSelectElement;
  private sections = new Map<string, HTMLElement>();
  private treeRows = new Map<string, HTMLElement[]>();
  private bomRows: { line: BomLine; tr: HTMLElement; parts: string[] }[] = [];
  private drawingView: DrawingViewer | null = null;
  private busy: HTMLElement;
  private seq = 0;

  constructor(host: HTMLElement, private opts: AppOptions = {}) {
    setLanguage(opts.lang);
    this.panels = { ...ALL_PANELS, ...opts.panels };
    if (!opts.drawings) this.panels.drawings = false;
    if (!opts.notes) this.panels.notes = false;
    this.platform = opts.platform ?? browserPlatform;
    this.el = h('div', 'cv-app');
    this.toolbar = h('div', 'cv-toolbar');
    this.side = h('aside', 'cv-side');
    this.stage = h('div', 'cv-stage');
    this.right = h('aside', 'cv-right');
    this.bottom = h('section', 'cv-bottom');
    this.busy = h('div', 'cv-busy', t('busy'));
    this.busy.hidden = true;
    const middle = h('div', 'cv-middle', this.stage, this.bottom);
    this.el.append(this.toolbar, h('div', 'cv-body', this.side, middle, this.right));
    host.append(this.el);

    this.core = new ViewerCore(this.stage, { ground: opts.ground, keepUp: opts.keepUp, exposure: opts.exposure });
    this.stage.append(this.busy);
    this.measure = new Measure(this.core, () => this.renderMeasure());
    this.configSelect = h('select', 'cv-config') as HTMLSelectElement;
    this.configSelect.title = t('configuration');
    this.configSelect.hidden = true;
    this.configSelect.addEventListener('change', () => this.showConfiguration(this.configSelect.value));

    this.buildToolbar();
    this.buildPanels();
    this.core.on('selection', () => this.selectionChanged());
    this.core.on('visibility', () => this.markTree());
    this.core.on('section', () => this.renderSection());
    this.core.on('explode', () => this.syncExplode());
    this.stage.addEventListener('keydown', (e) => this.onKey(e));
    this.stage.tabIndex = 0;
  }

  /** Writes the toolbar again in another language; the model and camera stay. */
  relabel(lang: string): void {
    setLanguage(lang);
    this.busy.textContent = t('busy');
    this.configSelect.title = t('configuration');
    this.toolbar.replaceChildren();
    this.buildToolbar();
  }

  /** Opens a package at `configuration` (default the first) and `view` (default fit all). */
  async open(product: Product, configuration?: string, view?: ViewState): Promise<void> {
    this.product = product;
    this.closeDrawing();
    this.configSelect.replaceChildren(...product.configurations.map((c) => h('option', { value: c.key }, c.label)));
    this.configSelect.hidden = product.configurations.length < 2 || !this.panels.configurations;
    const key = view?.configuration ?? configuration ?? product.configurations[0].key;
    await this.showConfiguration(product.configuration(key) ? key : product.configurations[0].key);
    this.renderViews();
    this.renderDrawings();
    if (view) this.core.setView(view, false);
    this.notes?.productOpened();
  }

  /** Swaps the model; camera, section, selection and hidden parts stay where part ids match. */
  async showConfiguration(key: string): Promise<void> {
    if (!this.product) return;
    const mine = ++this.seq;
    this.busy.hidden = false;
    try {
      const [bytes, bom] = await Promise.all([this.product.model(key), this.product.bom(key)]);
      if (mine !== this.seq) return;
      this.configuration = key;
      this.configSelect.value = key;
      this.bom = bom;
      this.measure.hints = bom.parts;
      await this.core.load(bytes, bom.explode);
      this.renderTree();
      this.renderBom();
      this.renderProperties();
    } finally {
      if (mine === this.seq) this.busy.hidden = true;
    }
  }

  // ---- toolbar ----

  private buildToolbar(): void {
    const c = this.core;
    const views = h('select', 'cv-std') as HTMLSelectElement;
    views.title = t('stdView');
    views.append(h('option', { value: '' }, t('view')), ...(['front', 'back', 'top', 'bottom', 'left', 'right', 'iso', 'dimetric'] as StandardView[])
      .map((v) => h('option', { value: v }, t(`std.${v}`))));
    views.addEventListener('change', () => {
      if (views.value) c.setStandardView(views.value as StandardView);
      views.value = '';
    });
    const proj = button(t('perspective'), t('perspectiveTip'), () => {
      c.setProjection(c.projection === 'perspective' ? 'orthographic' : 'perspective');
      proj.textContent = c.projection === 'perspective' ? t('perspective') : t('orthographic');
    }, 'cv-proj');
    this.toolbar.append(
      h('span', 'cv-title'),
      this.configSelect,
      button(t('fit'), t('fitTip'), () => c.fit(), 'cv-fit'),
      button(t('fitSelection'), t('fitSelectionTip'), () => c.fitSelection(), 'cv-fit-sel'),
      views, proj,
    );
    if (this.panels.visibility) {
      this.toolbar.append(
        button(t('hide'), t('hideTip'), () => c.setHidden([...c.selection], true)),
        button(t('isolate'), t('isolateTip'), () => c.isolate(c.isolated ? null : [...c.selection])),
        button(t('showAll'), t('showAllTip'), () => c.showAll()),
        button(t('swapHidden'), t('swapHiddenTip'), () => c.swapHidden()),
      );
    }
    if (this.panels.explode) {
      const ex = button(t('explode'), t('explodeTip'), () => c.setExplode(c.explode > 0.5 ? 0 : 1, true, true), 'cv-explode');
      c.on('explode', () => {
        ex.textContent = c.explode > 0.5 ? t('assemble') : t('explode');
        ex.classList.toggle('cv-exploded', c.explode > 0.5);
      });
      this.toolbar.append(ex);
    }
    if (this.panels.snapshot) {
      this.toolbar.append(button(t('snapshot'), t('snapshotTip'), async () => {
        const blob = await (await fetch(c.snapshot())).blob();
        this.platform.saveFile(`${this.product?.name ?? 'model'}.png`, blob);
      }));
    }
  }

  // ---- embedding: hosts without a package file ----

  /**
   * Shows a model the host fetched itself (the CPQ serves one GLB per combination). Camera,
   * section, selection and hidden parts carry over by part id, as with configurations.
   */
  /** `explode`: the exploded view's steps, over the BOM's. */
  async showModel(glb: ArrayBuffer | Uint8Array, bom?: Bom, explode?: ExplodeStep[]): Promise<void> {
    this.bom = bom ?? null;
    this.measure.hints = bom?.parts ?? {};
    await this.core.load(glb, explode ?? bom?.explode ?? []);
    this.renderTree();
    this.renderBom();
    this.renderProperties();
  }

  /** Calls `fn` with the selected part ids whenever the selection changes. */
  onSelection(fn: (ids: string[]) => void): void {
    this.core.on('selection', () => fn([...this.core.selection]));
  }

  /** PNG data URL of the current view, for a quote. */
  snapshot(): string {
    return this.core.snapshot();
  }

  /** The model from a fixed view, framed whole; the user's view stays as it is. */
  picture(opts?: PictureOptions): HTMLCanvasElement | null {
    return this.core.picture(opts);
  }

  private setTitle(): void {
    const t = this.toolbar.querySelector('.cv-title')!;
    t.textContent = this.product?.name ?? '';
  }

  // ---- panels ----

  private section(where: HTMLElement, id: string, title: string, open = true): HTMLElement {
    const body = h('div', 'cv-panel-body');
    const d = h('details', { class: `cv-panel cv-${id}` }, h('summary', {}, title), body) as HTMLDetailsElement;
    d.open = open;
    where.append(d);
    this.sections.set(id, body);
    return body;
  }

  private buildPanels(): void {
    const p = this.panels;
    if (p.tree) this.section(this.side, 'tree', t('panel.tree'));
    if (p.views) this.section(this.side, 'views', t('panel.views'));
    if (p.drawings) this.section(this.side, 'drawings', t('panel.drawings'));
    if (p.properties) this.section(this.right, 'properties', t('panel.properties'));
    if (p.notes) this.notes = this.opts.notes!(this, this.section(this.right, 'notes', t('panel.notes'), false), this.platform);
    if (p.section) this.buildSectionPanel(this.section(this.right, 'section', t('panel.section'), false));
    if (p.explode && p.explodeSlider) this.buildExplodePanel(this.section(this.right, 'explode', t('panel.explode'), false));
    if (p.measure) this.buildMeasurePanel(this.section(this.right, 'measure', t('panel.measure'), false));
    if (p.bom) this.section(this.bottom, 'bom', t('panel.bom'));
    this.side.hidden = !this.side.children.length;
    this.right.hidden = !this.right.children.length;
    this.bottom.hidden = !this.bottom.children.length;
  }

  private renderTree(): void {
    this.setTitle();
    const body = this.sections.get('tree');
    if (!body) return;
    this.treeRows.clear();
    const list = h('ul', 'cv-tree');
    const add = (node: TreeNode, into: HTMLElement, depth: number) => {
      const ids = partIds(node);
      if (!ids.length) return;
      const eye = button('', t('hideOrShow'), (e) => {
        e.stopPropagation();
        const shown = ids.some((id) => !this.core.hidden.has(id));
        this.core.setHidden(ids, shown);
      });
      eye.className = 'cv-eye';
      const label = h('span', 'cv-name', this.partName(node.part?.id) ?? node.name);
      const row = h('div', 'cv-row', eye, label);
      row.style.paddingLeft = `${depth * 14 + 4}px`;
      row.dataset.ids = ids.join('\n');
      row.addEventListener('click', (e) => this.core.select(ids, e.ctrlKey || e.metaKey ? 'toggle' : e.shiftKey ? 'add' : 'set'));
      row.addEventListener('dblclick', () => this.core.fitSelection());
      const li = h('li', {}, row);
      into.append(li);
      for (const id of ids) {
        const rows = this.treeRows.get(id) ?? [];
        rows.push(row);
        this.treeRows.set(id, rows);
      }
      if (node.children.length) {
        const ul = h('ul', {});
        li.append(ul);
        for (const ch of node.children) add(ch, ul, depth + 1);
      }
    };
    for (const ch of this.core.tree?.children ?? []) add(ch, list, 0);
    body.replaceChildren(list);
    this.markTree();
  }

  private markTree(): void {
    for (const row of new Set([...this.treeRows.values()].flat())) {
      const ids = row.dataset.ids!.split('\n');
      row.classList.toggle('hidden', ids.every((id) => !this.core.isVisible(id) || this.core.isGhost(id)));
      row.classList.toggle('selected', ids.every((id) => this.core.selection.has(id)));
    }
  }

  private partName(id?: string): string | undefined {
    return id ? this.bom?.parts[id]?.name : undefined;
  }

  /** The part ids a BOM line covers: listed in the file, else model nodes of the same name. */
  private lineParts(line: BomLine): string[] {
    if (line.parts.length) return line.parts.filter((id) => this.core.parts.has(id));
    if (!line.name) return [];
    const want = line.name.toLowerCase();
    return [...this.core.parts.values()].filter((p) => p.name.toLowerCase() === want || p.id.toLowerCase() === want).map((p) => p.id);
  }

  private renderBom(): void {
    const body = this.sections.get('bom');
    if (!body || !this.bom) return;
    const bom = this.bom;
    this.bomRows = [];
    const head = h('tr', {}, ...bom.columns.map((c) => h('th', {}, columnName(c))));
    const rows = bom.rows.map((line) => {
      const tr = h('tr', {}, ...bom.columns.map((c) => {
        const v = line.cells[c];
        return h('td', typeof v === 'number' ? 'n' : '', v === undefined ? '' : String(v));
      }));
      const parts = this.lineParts(line);
      if (parts.length) {
        tr.classList.add('linked');
        tr.addEventListener('click', (e) => this.core.select(parts, e.ctrlKey || e.metaKey ? 'toggle' : e.shiftKey ? 'add' : 'set'));
      }
      this.bomRows.push({ line, tr, parts });
      return tr;
    });
    const props = Object.entries(bom.properties).map(([k, v]) => h('span', 'cv-prop', h('b', {}, `${columnName(k)}: `), String(v)));
    const csv = button(t('exportCsv'), t('exportCsvTip'), () => {
      const name = `${this.product?.name ?? 'bom'} ${this.configSelect.selectedOptions[0]?.textContent ?? ''}`.trim();
      this.platform.saveFile(`${name}.csv`, new Blob(['﻿' + bomCsv(bom)], { type: 'text/csv' }));
    });
    body.replaceChildren(h('div', 'cv-bom-head', ...props, csv), h('div', 'cv-scroll', h('table', 'cv-bom', h('thead', {}, head), h('tbody', {}, ...rows))));
    this.markBom();
  }

  private markBom(): void {
    for (const r of this.bomRows) r.tr.classList.toggle('selected', r.parts.length > 0 && r.parts.every((id) => this.core.selection.has(id)));
  }

  private selectionChanged(): void {
    this.markTree();
    this.markBom();
    this.renderProperties();
    const first = [...this.core.selection][0];
    this.treeRows.get(first)?.[0]?.scrollIntoView({ block: 'nearest' });
  }

  /** What is known about one part: the file's part entry, else its BOM line's cells. */
  private info(id: string): PartInfo & { cells?: Record<string, unknown> } {
    const fromFile = this.bom?.parts[id];
    const line = this.bomRows.find((r) => r.parts.includes(id))?.line;
    return { ...(fromFile ?? {}), cells: line?.cells };
  }

  private renderProperties(): void {
    const body = this.sections.get('properties');
    if (!body) return;
    const ids = [...this.core.selection];
    const dl = h('dl', 'cv-props');
    const row = (k: string, v: string | number | boolean | undefined | null) => {
      if (v === undefined || v === null || v === '') return;
      dl.append(h('dt', {}, k), h('dd', {}, String(v)));
    };
    const box = new THREE.Box3();
    for (const id of ids) for (const m of this.core.parts.get(id)!.meshes) box.expandByObject(m);
    const size = box.isEmpty() ? null : box.getSize(new THREE.Vector3()).multiplyScalar(this.core.units.scale);
    const sizeText = size ? `${formatNumber(size.x, 1)} × ${formatNumber(size.y, 1)} × ${formatNumber(size.z, 1)} ${this.core.units.name}` : undefined;
    if (!ids.length) {
      body.replaceChildren(h('p', 'cv-muted', t('selectPart')));
      return;
    }
    if (ids.length === 1) {
      const part = this.core.parts.get(ids[0])!;
      const info = this.info(part.id);
      const cells = info.cells ?? {};
      row(columnName('Name'), info.name ?? part.name);
      row(columnName('Part number'), info.partNumber ?? (cells['Part number'] as string));
      row(columnName('Material'), info.material ?? (cells.Material as string));
      row(t('prop.mass'), info.mass !== undefined ? `${formatNumber(info.mass, 3)} kg` : cells['Mass (kg)'] !== undefined ? `${cells['Mass (kg)']} kg` : undefined);
      row(t('prop.volume'), info.volume !== undefined ? `${formatNumber(info.volume / 1000, 2)} cm³` : undefined);
      row(t('prop.size'), sizeText);
      for (const [k, v] of Object.entries(info.properties ?? {})) {
        row(columnName(k), typeof v === 'object' ? `${v.value}${v.unit ? ` ${v.unit}` : ''}` : v);
      }
      if (!info.properties) {
        for (const [k, v] of Object.entries(cells)) if (!['Name', 'Part number', 'Material', 'Mass (kg)', 'Quantity'].includes(k)) row(columnName(k), v as string);
      }
      row(t('prop.id'), part.id);
    } else {
      row(t('prop.selected'), t('prop.parts', { n: ids.length }));
      const masses = ids.map((id) => this.info(id).mass);
      if (masses.every((m) => m !== undefined)) row(t('prop.totalMass'), `${formatNumber(masses.reduce((a, b) => a! + b!, 0)!, 3)} kg`);
      const mats = new Set(ids.map((id) => this.info(id).material ?? this.info(id).cells?.Material));
      if (mats.size === 1 && [...mats][0]) row(columnName('Material'), String([...mats][0]));
      row(t('prop.overallSize'), sizeText);
    }
    body.replaceChildren(dl);
  }

  // ---- section ----

  private buildSectionPanel(body: HTMLElement): void {
    const s = this.core.section;
    const list = h('div', 'cv-cuts');
    const face = button(t('cut.face'), t('cut.faceTip'), () => {
      this.core.setTool({
        click: (hit) => {
          if (!hit) return;
          const n = hit.normal.clone();
          s.add(n, hit.point.clone().addScaledVector(n, -this.core.pixelSize(hit.point)));
          this.core.setTool(null);
        },
        cancel: () => {},
      });
    });
    body.append(h('div', 'cv-buttons',
      button('X', t('cut.across', { axis: 'X' }), () => s.add('x')), button('Y', t('cut.across', { axis: 'Y' }), () => s.add('y')),
      button('Z', t('cut.across', { axis: 'Z' }), () => s.add('z')), face, button(t('clear'), t('cut.clearTip'), () => s.clear())), list);
  }

  private renderSection(): void {
    const list = this.sections.get('section')?.querySelector('.cv-cuts');
    if (!list) return;
    const s = this.core.section;
    if (list.children.length === s.cuts.length) {
      // Same cuts: keep the sliders so a drag is not interrupted.
      s.cuts.forEach((c, i) => ((list.children[i].querySelector('input[type=range]') as HTMLInputElement).value = String(c.offset)));
      return;
    }
    list.replaceChildren(...s.cuts.map((c, i) => {
      const [lo, hi] = s.range(i);
      const slider = h('input', { type: 'range', min: String(lo), max: String(hi), step: String((hi - lo) / 500), value: String(c.offset) }) as HTMLInputElement;
      slider.addEventListener('input', () => s.update(i, { offset: +slider.value }));
      const n = c.normal;
      const name = Math.abs(n.x) > 0.999 ? 'X' : Math.abs(n.y) > 0.999 ? 'Y' : Math.abs(n.z) > 0.999 ? 'Z' : t('cut.face');
      return h('div', 'cv-cut', h('span', {}, name), slider,
        button(t('cut.flip'), t('cut.flipTip'), () => s.update(i, { flip: !s.cuts[i].flip })),
        button('×', t('cut.remove'), () => s.remove(i)));
    }));
  }

  // ---- explode ----

  private explodeSlider: HTMLInputElement | null = null;

  private buildExplodePanel(body: HTMLElement): void {
    const slider = h('input', { type: 'range', min: '0', max: '1', step: '0.001', value: '0' }) as HTMLInputElement;
    slider.addEventListener('input', () => this.core.setExplode(+slider.value));
    this.explodeSlider = slider;
    body.append(slider, h('div', 'cv-buttons',
      button(t('assemble'), t('assembleTip'), () => this.core.setExplode(0, true, true)),
      button(t('explode'), t('explodeFullTip'), () => this.core.setExplode(1, true, true))));
  }

  private syncExplode(): void {
    if (this.explodeSlider && document.activeElement !== this.explodeSlider) this.explodeSlider.value = String(this.core.explode);
  }

  // ---- measure ----

  private buildMeasurePanel(body: HTMLElement): void {
    const modes: [MeasureMode, string, string][] = [
      ['distance', t('m.distance'), t('m.distanceTip')],
      ['edge', t('m.edge'), t('m.edgeTip')],
      ['angle', t('m.angle'), t('m.angleTip')],
      ['parts', t('m.parts'), t('m.partsTip')],
    ];
    const bar = h('div', 'cv-buttons cv-modes');
    for (const [mode, label, title] of modes) {
      const b = button(label, title, () => {
        if (this.measure.active && this.measure.mode === mode) this.measure.stop();
        else this.measure.start(mode);
        this.renderMeasure();
      });
      b.dataset.mode = mode;
      bar.append(b);
    }
    body.append(bar, h('ol', 'cv-results'), h('div', 'cv-buttons', button(t('clear'), t('m.clearTip'), () => this.measure.clear())));
    this.renderMeasure();
  }

  private renderMeasure(): void {
    const body = this.sections.get('measure');
    if (!body) return;
    for (const b of body.querySelectorAll<HTMLElement>('.cv-modes button')) b.classList.toggle('on', this.measure.active && this.measure.mode === b.dataset.mode);
    body.querySelector('.cv-results')!.replaceChildren(...this.measure.results.map((r) => h('li', {}, r.text)));
  }

  // ---- named views ----

  private userViews(): ViewState[] {
    if (!this.product) return [];
    try {
      return JSON.parse(this.platform.load(`views:${this.product.id}`) ?? '[]') as ViewState[];
    } catch {
      return [];
    }
  }

  private saveUserViews(v: ViewState[]): void {
    if (this.product) this.platform.save(`views:${this.product.id}`, JSON.stringify(v));
  }

  /** The current view with the configuration, for saving or sharing. */
  currentView(name?: string): ViewState {
    return { name, ...this.core.getView(), configuration: this.configuration };
  }

  async applyView(v: ViewState, animate = true): Promise<void> {
    if (v.configuration && v.configuration !== this.configuration && this.product?.configuration(v.configuration)) {
      await this.showConfiguration(v.configuration);
    }
    this.core.setView(v, animate);
  }

  private renderViews(): void {
    const body = this.sections.get('views');
    if (!body || !this.product) return;
    const fileViews = this.product.manifest.namedViews ?? [];
    const mine = this.userViews();
    const item = (v: ViewState, i: number | null) => {
      const li = h('li', {}, button(v.name ?? t('view'), t('v.show'), () => this.applyView(v)));
      li.firstElementChild!.className = 'cv-link';
      if (i !== null) {
        li.append(button('×', t('v.delete'), () => {
          const next = this.userViews();
          next.splice(i, 1);
          this.saveUserViews(next);
          this.renderViews();
        }));
      }
      return li;
    };
    const name = h('input', { placeholder: t('v.name'), 'aria-label': t('v.name') }) as HTMLInputElement;
    const add = button(t('v.save'), t('v.saveTip'), () => {
      const v = this.currentView(name.value.trim() || t('v.numbered', { n: mine.length + 1 }));
      this.saveUserViews([...this.userViews(), v]);
      name.value = '';
      this.renderViews();
    });
    const share = button(t('v.copyLink'), t('v.copyLinkTip'), async () => {
      const frag = `view=${encodeView(this.currentView())}`;
      this.opts.onViewLink?.(frag);
      const url = `${location.href.split('#')[0]}#${frag}`;
      try {
        await this.platform.copyText(url);
        share.textContent = t('v.copied');
      } catch {
        share.textContent = t('v.inAddressBar');
      }
      setTimeout(() => (share.textContent = t('v.copyLink')), 1500);
    });
    body.replaceChildren(
      ...(fileViews.length ? [h('h4', {}, t('v.fromFile')), h('ul', 'cv-views', ...fileViews.map((v) => item(v, null)))] : []),
      h('h4', {}, t('v.yours')),
      mine.length ? h('ul', 'cv-views', ...mine.map((v, i) => item(v, i))) : h('p', 'cv-muted', t('v.none')),
      h('div', 'cv-buttons', name, add, share),
    );
  }

  // ---- drawings ----

  private renderDrawings(): void {
    const body = this.sections.get('drawings');
    if (!body || !this.product) return;
    const list = this.product.drawings();
    const lang = this.product.lang;
    body.replaceChildren(list.length
      ? h('ul', 'cv-views', ...list.map((d) => h('li', {}, button(labelText(d.label, d.name, lang), t('d.open'), () => this.openDrawingEntry(d)))))
      : h('p', 'cv-muted', t('d.none')));
    for (const b of body.querySelectorAll('button')) b.className = 'cv-link';
    this.sections.get('drawings')!.parentElement!.hidden = !list.length;
  }

  private async openDrawingEntry(d: DrawingEntry): Promise<void> {
    await this.openDrawingFile(d.file);
  }

  /** Opens a drawing of the package at sheet `page`; already shown, it only turns the page. */
  async openDrawingFile(path: string, page = 1): Promise<void> {
    if (this.drawing?.path !== path) {
      const bytes = await this.product?.source.read(path);
      if (!bytes) throw new Error(t('noFile', { path }));
      await this.openDrawing(bytes, path);
    }
    if (this.drawing?.view.page !== page) await this.drawing?.view.goto?.(page);
  }

  /** Shows a drawing in place of the 3D view; `path` gives its type by extension. */
  async openDrawing(bytes: Uint8Array, path: string): Promise<void> {
    const kind = this.opts.drawings?.kind(path);
    if (!kind || !this.opts.drawings) throw new Error(`${path} is not a drawing this viewer shows (PDF, DXF).`);
    if (!this.drawingView) {
      this.drawingView = this.opts.drawings.create(() => this.closeDrawing());
      this.stage.append(this.drawingView.el);
    }
    this.drawingView.el.hidden = false;
    this.el.classList.add('cv-showing-drawing');
    this.drawing = { view: this.drawingView, path };
    this.el.classList.toggle('cv-no-model', !this.core.hasModel);
    await this.drawingView.open(bytes, kind);
    this.core.emit('drawing');
  }

  closeDrawing(): void {
    if (!this.drawingView) return;
    this.drawingView.close();
    this.drawingView.el.hidden = true;
    this.el.classList.remove('cv-showing-drawing', 'cv-no-model');
    if (this.drawing) {
      this.drawing = null;
      this.core.emit('drawing');
    }
  }

  // ---- keys ----

  private onKey(e: KeyboardEvent): void {
    const c = this.core;
    if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
    if (e.key === 'Escape') {
      if (this.notes?.cancelTool()) return;
      if (c.tool) c.setTool(null);
      else c.select([]);
      this.renderMeasure();
    } else if (e.key === 'f' || e.key === 'F') c.fit();
    else if (e.key === 'H' && e.shiftKey) c.showAll();
    else if (e.key === 'h') c.setHidden([...c.selection], true);
    else if (e.key === 'i') c.isolate(c.isolated ? null : [...c.selection]);
    else return;
    e.preventDefault();
  }
}

/** Reads `#view=…` from a URL fragment. */
export function viewFromHash(hash: string): ViewState | null {
  const m = /(?:^#|&)view=([^&]+)/.exec(hash);
  return m ? decodeView(m[1]) : null;
}

function partIds(node: TreeNode): string[] {
  const out: string[] = [];
  const walk = (n: TreeNode) => {
    if (n.part) out.push(n.part.id);
    n.children.forEach(walk);
  };
  walk(node);
  return out;
}

type Attrs = Record<string, string> | string;

export function h(tag: string, attrs: Attrs = {}, ...kids: (Node | string)[]): HTMLElement {
  const e = document.createElement(tag);
  if (typeof attrs === 'string') {
    if (attrs) e.className = attrs;
  } else {
    for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  }
  e.append(...kids);
  return e;
}

/** `cls`: a class a host page can style the button by, e.g. as an icon. */
export function button(label: string, title: string, fn: (e: MouseEvent) => void, cls?: string): HTMLButtonElement {
  const b = h('button', cls ? { type: 'button', title, class: cls } : { type: 'button', title }, label) as HTMLButtonElement;
  b.addEventListener('click', fn);
  return b;
}
