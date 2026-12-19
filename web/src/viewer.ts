import type { ExplodeStep } from '../viewer/src/format';
import { CPQ_PANELS, ViewerApp } from '../viewer/src/ui';
import { fetchModel, type Progress } from './loading';

/** Data URL budget for the quote picture: the hotel refuses request bodies from about 5 MB (docs/deploy.md). */
export const SNAPSHOT_MAX_CHARS = 700_000;

/**
 * The product page's 3D view: the CADrs viewer with the product page's panel settings, driven by
 * the option pickers. Keeps the last model on screen until the next one has loaded.
 */
export class Viewer {
  readonly app: ViewerApp;
  private latest = '';
  private shown = '';
  private cache = new Map<string, Promise<ArrayBuffer>>();

  constructor(host: HTMLElement) {
    this.app = new ViewerApp(host, { panels: CPQ_PANELS, ground: true, exposure: 0.62, lang: document.documentElement.lang });
  }

  async show(url: string, explode: ExplodeStep[] = [], progress: Progress = () => {}, preparing: () => void = () => {}): Promise<void> {
    this.latest = url;
    let p = this.cache.get(url);
    if (!p) {
      p = fetchModel(url, progress);
      this.cache.set(url, p);
      p.catch(() => this.cache.delete(url));
    }
    if (this.shown === url) return; // already on screen, e.g. after a language switch
    const glb = await p;
    if (this.latest !== url) return; // a newer choice arrived while loading
    preparing();
    await this.app.showModel(glb, undefined, explode);
    this.shown = url;
  }

  /**
   * JPEG data URL for the quote PDF: the model in CADrs's dimetric view, framed whole, whatever the
   * customer's camera is doing. At most `maxChars` long, lowering quality, then size, until it fits;
   * null when there is no model or it cannot fit.
   */
  snapshot(maxChars = SNAPSHOT_MAX_CHARS): string | null {
    const src = this.app.picture({ view: 'dimetric', width: 1200, height: 800 });
    return src && fitJpeg(src, maxChars);
  }
}

export function fitJpeg(src: HTMLCanvasElement, maxChars: number): string | null {
  for (let width = src.width; width >= 300; width = Math.round(width * 0.75)) {
    const out = document.createElement('canvas');
    out.width = width;
    out.height = Math.round(src.height * (width / src.width));
    out.getContext('2d')!.drawImage(src, 0, 0, out.width, out.height);
    for (const quality of [0.85, 0.7, 0.55]) {
      const url = out.toDataURL('image/jpeg', quality);
      if (url.length <= maxChars) return url;
    }
  }
  return null;
}
