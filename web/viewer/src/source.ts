import { unzipSync } from 'fflate';
import { t } from './i18n';

/**
 * Where a package's files come from. The viewer reads files only through this, so a desktop
 * shell can supply its own.
 */
export interface PackageSource {
  /** Shown in the title bar and used to key saved views. */
  readonly name: string;
  /** The file's bytes, or null when the package has no such entry. */
  read(path: string): Promise<Uint8Array | null>;
  /** Every entry's path, where the source can list them (not a web folder). */
  list?(): string[];
}

export async function readJson<T>(src: PackageSource, path: string): Promise<T | null> {
  const bytes = await src.read(path);
  if (!bytes) return null;
  return JSON.parse(new TextDecoder().decode(bytes)) as T;
}

/** The single-file `.cadrs-product` ZIP, unpacked in memory. */
export class ZipSource implements PackageSource {
  private files: Record<string, Uint8Array>;
  constructor(readonly name: string, zip: Uint8Array) {
    let files: Record<string, Uint8Array>;
    try {
      files = unzipSync(zip);
    } catch {
      throw new Error(t('s.notZip', { name }));
    }
    // A package zipped with its folder around it ("table/product.json") reads the same.
    const manifest = Object.keys(files).filter((p) => p === 'product.json' || p.endsWith('/product.json'))
      .sort((a, b) => a.length - b.length)[0];
    const prefix = manifest ? manifest.slice(0, -'product.json'.length) : '';
    this.files = {};
    for (const [p, data] of Object.entries(files)) if (p.startsWith(prefix)) this.files[p.slice(prefix.length)] = data;
  }
  async read(path: string): Promise<Uint8Array | null> {
    return this.files[path] ?? null;
  }
  list(): string[] {
    return Object.keys(this.files);
  }
}

/** The package as files on a web server: `base` is the URL of the folder holding `product.json`. */
export class UrlSource implements PackageSource {
  readonly name: string;
  constructor(private base: string, name?: string) {
    if (!this.base.endsWith('/')) this.base += '/';
    this.name = name ?? decodeURIComponent(new URL(this.base, location.href).pathname.split('/').filter(Boolean).pop() ?? 'product');
  }
  async read(path: string): Promise<Uint8Array | null> {
    const res = await fetch(new URL(path, new URL(this.base, location.href)).href);
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`${path}: HTTP ${res.status}`);
    return new Uint8Array(await res.arrayBuffer());
  }
}

/** Files picked or dropped as a folder, keyed by their path inside it. */
export class FileMapSource implements PackageSource {
  private files = new Map<string, Blob>();
  constructor(readonly name: string, files: Map<string, Blob>) {
    const manifest = [...files.keys()].filter((p) => p === 'product.json' || p.endsWith('/product.json'))
      .sort((a, b) => a.length - b.length)[0];
    const prefix = manifest ? manifest.slice(0, -'product.json'.length) : '';
    for (const [p, f] of files) if (p.startsWith(prefix)) this.files.set(p.slice(prefix.length), f);
  }
  async read(path: string): Promise<Uint8Array | null> {
    const f = this.files.get(path);
    return f ? new Uint8Array(await f.arrayBuffer()) : null;
  }
  list(): string[] {
    return [...this.files.keys()];
  }
}

/** Opens a URL: a `.cadrs-product`/`.zip` file, a `product.json`, or the folder holding it. */
export async function sourceFromUrl(url: string): Promise<PackageSource> {
  const clean = url.split(/[?#]/)[0];
  if (/\.(cadrs-product|zip)$/i.test(clean)) {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
    return new ZipSource(decodeURIComponent(clean.split('/').pop()!), new Uint8Array(await res.arrayBuffer()));
  }
  return new UrlSource(clean.endsWith('product.json') ? clean.slice(0, -'product.json'.length) : clean);
}
