import { t } from './i18n';

/** Bytes received so far; the total is unknown when the server sends it compressed. */
export type Progress = (received: number) => void;

/** Fetches a model, reporting the bytes received as they arrive. */
export async function fetchModel(url: string, progress: Progress): Promise<ArrayBuffer> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  if (!res.body) return res.arrayBuffer();
  const reader = res.body.getReader();
  const parts: Uint8Array[] = [];
  let received = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(value);
    received += value.byteLength;
    progress(received);
  }
  const out = new Uint8Array(received);
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.byteLength; }
  return out.buffer;
}

/**
 * "Loading 3D model…" over the 3D view while any model loads, with the megabytes received, then
 * "Preparing 3D model…" while it is unpacked.
 */
export class LoadingBadge {
  readonly element = document.createElement('div');
  private loads = new Map<number, number | null>();
  private next = 0;
  private timer = 0;

  constructor() {
    this.element.className = 'model-loading';
    this.element.setAttribute('role', 'status');
    this.element.hidden = true;
  }

  /** Runs `load` with the badge shown; `load` gets a progress callback and a call for the unpacking step. */
  async track<T>(load: (progress: Progress, preparing: () => void) => Promise<T>): Promise<T> {
    const id = this.next++;
    this.loads.set(id, 0);
    this.render();
    try {
      return await load((received) => { this.loads.set(id, received); this.render(); }, () => { this.loads.set(id, null); this.render(); });
    } finally {
      this.loads.delete(id);
      this.render();
    }
  }

  private render(): void {
    // Shown after 300 ms only, so a cached or small model does not flash the badge.
    if (this.loads.size === 0) { clearTimeout(this.timer); this.timer = 0; this.element.hidden = true; return; }
    if (this.element.hidden && !this.timer) this.timer = window.setTimeout(() => { this.timer = 0; if (this.loads.size) this.element.hidden = false; }, 300);
    const received = [...this.loads.values()];
    const bytes = received.reduce<number>((sum, r) => sum + (r ?? 0), 0);
    this.element.textContent = received.every((r) => r === null)
      ? t('cfg.modelPreparing')
      : t('cfg.modelLoading', { mb: (bytes / 1e6).toFixed(1) });
  }
}
