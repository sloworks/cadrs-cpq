/**
 * Drawing sheets: PDF (through pdf.js) and DXF (drawn as SVG), both loaded only when such a
 * drawing opens, and SVG, PNG and JPEG, with
 * wheel zoom, drag pan and page buttons. Only the standalone page imports this, so the CPQ
 * bundle stays without pdf.js.
 */

export type DrawingKind = 'pdf' | 'dxf' | 'svg' | 'png' | 'jpg';

export function drawingKind(path: string): DrawingKind | null {
  const ext = path.split(/[?#]/)[0].split('.').pop()?.toLowerCase();
  if (ext === 'pdf' || ext === 'dxf' || ext === 'svg' || ext === 'png') return ext;
  if (ext === 'jpg' || ext === 'jpeg') return 'jpg';
  return null;
}

const MIME: Record<DrawingKind, string> = { pdf: 'application/pdf', dxf: 'image/svg+xml', svg: 'image/svg+xml', png: 'image/png', jpg: 'image/jpeg' };
const MAX_PX = 8192;

type PdfDoc = import('pdfjs-dist').PDFDocumentProxy;

export class DrawingView {
  readonly el: HTMLElement;
  /** The sheet at zoom 1; markup layers go inside it and move with it. */
  readonly sheet: HTMLElement;
  /** Turns drag-to-pan off while a markup tool draws on the sheet. */
  panLocked = false;
  private listeners: (() => void)[] = [];
  private bar: HTMLElement;
  private pageLabel: HTMLElement;
  private pdf: PdfDoc | null = null;
  private image: HTMLImageElement | null = null;
  page = 1;
  /** Sheet size at zoom 1, CSS pixels. */
  private base = { w: 1, h: 1 };
  private zoom = 1;
  private pan = { x: 0, y: 0 };
  private renderTimer = 0;
  private renderTask: { cancel(): void } | null = null;
  private url = '';

  constructor(private onClose: () => void) {
    this.el = h('div', 'cv-drawing');
    this.sheet = h('div', 'cv-sheet');
    const viewport = h('div', 'cv-drawing-viewport');
    viewport.append(this.sheet);
    this.pageLabel = h('span', 'cv-page');
    this.bar = h('div', 'cv-drawing-bar');
    const btn = (label: string, title: string, fn: () => void) => {
      const b = h('button', '') as HTMLButtonElement;
      b.type = 'button';
      b.textContent = label;
      b.title = title;
      b.addEventListener('click', fn);
      return b;
    };
    this.bar.append(
      btn('← 3D model', 'Back to the 3D model', () => this.onClose()),
      btn('‹', 'Previous sheet', () => this.goto(this.page - 1)),
      this.pageLabel,
      btn('›', 'Next sheet', () => this.goto(this.page + 1)),
      btn('Fit', 'Fit the sheet', () => this.fit()),
      btn('+', 'Zoom in', () => this.zoomAt(1.25)),
      btn('−', 'Zoom out', () => this.zoomAt(0.8)),
    );
    this.el.append(this.bar, viewport);

    viewport.addEventListener('wheel', (e) => {
      e.preventDefault();
      const r = viewport.getBoundingClientRect();
      this.zoomAt(Math.exp(-e.deltaY * 0.0015), e.clientX - r.left, e.clientY - r.top);
    }, { passive: false });
    let drag: { x: number; y: number } | null = null;
    viewport.addEventListener('pointerdown', (e) => {
      if (this.panLocked) return;
      drag = { x: e.clientX - this.pan.x, y: e.clientY - this.pan.y };
      viewport.setPointerCapture(e.pointerId);
    });
    viewport.addEventListener('pointermove', (e) => {
      if (!drag) return;
      this.pan = { x: e.clientX - drag.x, y: e.clientY - drag.y };
      this.place();
    });
    viewport.addEventListener('pointerup', () => (drag = null));
    viewport.addEventListener('dblclick', () => this.fit());
  }

  async open(bytes: Uint8Array, kind: DrawingKind): Promise<void> {
    this.close();
    if (kind === 'pdf') {
      const pdfjs = await import('pdfjs-dist');
      pdfjs.GlobalWorkerOptions.workerSrc = new URL('./pdf.worker.min.mjs', import.meta.url).href;
      this.pdf = await pdfjs.getDocument({ data: bytes.slice() }).promise;
    } else {
      if (kind === 'dxf') {
        const { dxfToSvg } = await import('./dxf');
        bytes = new TextEncoder().encode(dxfToSvg(new TextDecoder().decode(bytes)));
      }
      this.url = URL.createObjectURL(new Blob([bytes as BlobPart], { type: MIME[kind] }));
      const img = new Image();
      img.src = this.url;
      await img.decode();
      this.image = img;
      this.el.dataset.rendered = '1';
    }
    await this.goto(1);
  }

  close(): void {
    this.renderTask?.cancel();
    this.pdf?.loadingTask.destroy();
    this.pdf = null;
    this.image = null;
    if (this.url) URL.revokeObjectURL(this.url);
    this.url = '';
    this.sheet.querySelector(':scope > .cv-sheet-img')?.remove();
  }

  /** Sheet size at zoom 1, CSS pixels. */
  get size(): { w: number; h: number } {
    return { ...this.base };
  }

  /** Calls `fn` when the sheet shown changes. */
  onSheet(fn: () => void): void {
    this.listeners.push(fn);
  }

  get pages(): number {
    return this.pdf?.numPages ?? (this.image ? 1 : 0);
  }

  async goto(n: number): Promise<void> {
    if (n < 1 || n > this.pages) return;
    this.page = n;
    this.pageLabel.textContent = `Sheet ${n} of ${this.pages}`;
    if (this.pdf) {
      const page = await this.pdf.getPage(n);
      const vp = page.getViewport({ scale: 1 });
      this.base = { w: vp.width, h: vp.height };
    } else if (this.image) {
      this.base = { w: this.image.naturalWidth || 1000, h: this.image.naturalHeight || 700 };
      this.image.className = 'cv-sheet-img';
      this.sheet.querySelector(':scope > .cv-sheet-img')?.remove();
      this.sheet.prepend(this.image);
    }
    this.fit();
    for (const fn of this.listeners) fn();
  }

  fit(): void {
    const vp = this.sheet.parentElement!.getBoundingClientRect();
    const w = vp.width || 800, hgt = vp.height || 600;
    this.zoom = Math.min((w - 32) / this.base.w, (hgt - 32) / this.base.h);
    this.pan = { x: (w - this.base.w * this.zoom) / 2, y: (hgt - this.base.h * this.zoom) / 2 };
    this.place();
  }

  private zoomAt(f: number, x?: number, y?: number): void {
    const vp = this.sheet.parentElement!.getBoundingClientRect();
    x ??= vp.width / 2;
    y ??= vp.height / 2;
    const z = Math.min(Math.max(this.zoom * f, 0.05), 40);
    const k = z / this.zoom;
    this.pan = { x: x - (x - this.pan.x) * k, y: y - (y - this.pan.y) * k };
    this.zoom = z;
    this.place();
  }

  private place(): void {
    // Sized rather than scaled, so SVG redraws sharp at every zoom.
    Object.assign(this.sheet.style, {
      width: `${this.base.w * this.zoom}px`, height: `${this.base.h * this.zoom}px`,
      transform: `translate(${this.pan.x}px, ${this.pan.y}px)`,
    });
    this.sheet.style.setProperty('--cv-zoom', String(this.zoom));
    if (this.pdf) {
      clearTimeout(this.renderTimer);
      this.renderTimer = window.setTimeout(() => this.renderPdf(), 120);
    }
  }

  /** Renders the PDF page at the current zoom, so lines stay sharp when zoomed in. */
  private async renderPdf(): Promise<void> {
    if (!this.pdf) return;
    const page = await this.pdf.getPage(this.page);
    const scale = Math.min(this.zoom * (window.devicePixelRatio || 1), MAX_PX / Math.max(this.base.w, this.base.h));
    const viewport = page.getViewport({ scale });
    const canvas = document.createElement('canvas');
    canvas.width = Math.ceil(viewport.width);
    canvas.height = Math.ceil(viewport.height);
    canvas.className = 'cv-sheet-img';
    this.renderTask?.cancel();
    const task = page.render({ canvas, canvasContext: canvas.getContext('2d')!, viewport, background: 'white' });
    this.renderTask = task;
    try {
      await task.promise;
    } catch {
      return; // cancelled by a newer zoom
    }
    this.sheet.querySelector(':scope > .cv-sheet-img')?.remove();
    this.sheet.prepend(canvas);
    this.el.dataset.rendered = String(this.page);
  }
}

function h(tag: string, cls: string): HTMLElement {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  return e;
}
