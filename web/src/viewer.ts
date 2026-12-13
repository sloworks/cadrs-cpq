import { CPQ_PANELS, ViewerApp } from '../viewer/src/ui';

/**
 * The product page's 3D view: the CADrs viewer with the product page's panel settings, driven by
 * the option pickers. Keeps the last model on screen until the next one has loaded.
 */
export class Viewer {
  readonly app: ViewerApp;
  private latest = '';
  private cache = new Map<string, Promise<ArrayBuffer>>();

  constructor(host: HTMLElement) {
    this.app = new ViewerApp(host, { panels: CPQ_PANELS, ground: true });
    this.app.core.controls.maxPolarAngle = Math.PI / 2 - 0.05;
  }

  async show(url: string): Promise<void> {
    this.latest = url;
    let p = this.cache.get(url);
    if (!p) {
      p = fetch(url).then((r) => {
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        return r.arrayBuffer();
      });
      this.cache.set(url, p);
      p.catch(() => this.cache.delete(url));
    }
    const glb = await p;
    if (this.latest !== url) return; // a newer choice arrived while loading
    await this.app.showModel(glb);
  }

  /** PNG of the current view, for the quote. */
  snapshot(): string {
    return this.app.snapshot();
  }
}
