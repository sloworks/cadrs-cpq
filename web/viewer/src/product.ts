import {
  bomPath, checkManifest, combinationLabel, labelText, modelPath, normaliseBom,
  type Bom, type BomFile, type DrawingEntry, type Manifest, type ManifestCombination,
} from './format';
import { contentHash } from './notes';
import { readJson, type PackageSource } from './source';

export interface Configuration {
  key: string;
  label: string;
  combination: ManifestCombination;
}

/** An opened package: its manifest and the files of each configuration, read on demand. */
export class Product {
  readonly name: string;
  readonly configurations: Configuration[];
  private boms = new Map<string, Promise<Bom>>();

  /**
   * @param version content hash of `product.json`, which changes whenever the package is
   *   republished; notes record it.
   */
  private constructor(readonly source: PackageSource, readonly manifest: Manifest, readonly lang: string, readonly version: string) {
    this.name = labelText(manifest.label, manifest.name, lang);
    this.configurations = (manifest.combinations ?? []).map((c) => ({ key: c.key, label: combinationLabel(manifest, c, lang), combination: c }));
  }

  static async open(source: PackageSource, lang = 'en'): Promise<Product> {
    const bytes = await source.read('product.json');
    if (!bytes) throw new Error(`${source.name} has no product.json, so it is not a CADrs product package.`);
    let raw: unknown;
    try {
      raw = JSON.parse(new TextDecoder().decode(bytes));
    } catch {
      throw new Error(`${source.name}: product.json is not valid JSON.`);
    }
    return new Product(source, checkManifest(raw), lang, contentHash(bytes));
  }

  /** Key for settings saved per product: the studio id survives republishing. */
  get id(): string {
    return this.manifest.studio?.id ?? this.manifest.name;
  }

  configuration(key: string): Configuration | undefined {
    return this.configurations.find((c) => c.key === key);
  }

  async model(key: string): Promise<Uint8Array> {
    const c = this.configuration(key);
    if (!c) throw new Error(`No configuration ${key}.`);
    const bytes = await this.source.read(modelPath(c.combination));
    if (!bytes) throw new Error(`The package has no model for ${c.label}.`);
    return bytes;
  }

  bom(key: string): Promise<Bom> {
    let p = this.boms.get(key);
    if (!p) {
      const c = this.configuration(key);
      if (!c) return Promise.reject(new Error(`No configuration ${key}.`));
      p = (c.combination.bom ? Promise.resolve(null) : readJson<BomFile>(this.source, bomPath(c.combination)))
        .then((file) => normaliseBom(c.combination, file, this.manifest));
      this.boms.set(key, p);
      p.catch(() => this.boms.delete(key));
    }
    return p;
  }

  /** Drawings listed in product.json, plus any under `drawings/` the source can list. */
  drawings(): DrawingEntry[] {
    const out = [...(this.manifest.drawings ?? [])];
    for (const p of this.source.list?.() ?? []) {
      if (p.startsWith('drawings/') && /\.(pdf|dxf|svg|png|jpe?g)$/i.test(p) && !out.some((d) => d.file === p)) {
        out.push({ name: p.slice('drawings/'.length).replace(/\.[^.]+$/, ''), file: p });
      }
    }
    return out;
  }

  async preview(): Promise<Blob | null> {
    const bytes = await this.source.read('preview.png');
    return bytes ? new Blob([bytes as BlobPart], { type: 'image/png' }) : null;
  }
}
