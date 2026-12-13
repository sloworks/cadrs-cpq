/**
 * Reads a `.cadrs-product` file (a ZIP) or a picked folder in the browser and builds the upload
 * manifest the same way as Cpq\Infra\PackageSource: product.json with `files` (path, size, sha256).
 */
export interface PackageFiles {
  manifest: string;
  read(path: string): Promise<Blob>;
}

async function sha256(data: ArrayBuffer): Promise<string> {
  const h = new Uint8Array(await crypto.subtle.digest('SHA-256', data));
  return Array.from(h, (b) => b.toString(16).padStart(2, '0')).join('');
}

/** product.json's own text with `files` added last, so the server computes the same version as the upload tool. */
async function build(productJson: string, paths: string[], read: (p: string) => Promise<Blob>): Promise<string> {
  const files = [];
  for (const path of paths.sort()) {
    const data = await (await read(path)).arrayBuffer();
    files.push({ path, size: data.byteLength, sha256: await sha256(data) });
  }
  const text = productJson.trimEnd();
  if (!text.endsWith('}')) throw new Error('product.json is not a JSON object.');
  const body = text.slice(0, -1).trimEnd();
  return `${body}${body.endsWith('{') ? '' : ','}"files":${JSON.stringify(files)}}`;
}

export async function fromFolder(list: FileList): Promise<PackageFiles> {
  const byPath = new Map<string, File>();
  for (const f of Array.from(list)) {
    // webkitRelativePath starts with the picked folder's own name.
    byPath.set(f.webkitRelativePath.split('/').slice(1).join('/'), f);
  }
  const product = byPath.get('product.json');
  if (!product) throw new Error('The folder has no product.json.');
  const read = async (p: string) => { const f = byPath.get(p); if (!f) throw new Error(`The package has no ${p}.`); return f; };
  const paths = [...byPath.keys()].filter((p) => p !== 'product.json');
  return { manifest: await build(await product.text(), paths, read), read };
}

interface Entry { name: string; method: number; compressed: number; offset: number }

/** ZIP without ZIP64: stored or deflated entries, as CADrs writes them. */
export async function fromZip(file: File): Promise<PackageFiles> {
  const buf = await file.arrayBuffer();
  const v = new DataView(buf);
  let eocd = -1;
  for (let i = buf.byteLength - 22; i >= Math.max(0, buf.byteLength - 65557); i--) {
    if (v.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error(`${file.name} is not a .cadrs-product file.`);
  const count = v.getUint16(eocd + 10, true);
  let p = v.getUint32(eocd + 16, true);
  const entries = new Map<string, Entry>();
  const dec = new TextDecoder();
  for (let i = 0; i < count; i++) {
    if (v.getUint32(p, true) !== 0x02014b50) throw new Error('The package\'s ZIP directory is damaged.');
    const nameLen = v.getUint16(p + 28, true), extraLen = v.getUint16(p + 30, true), commentLen = v.getUint16(p + 32, true);
    const name = dec.decode(new Uint8Array(buf, p + 46, nameLen));
    if (!name.endsWith('/')) {
      entries.set(name, { name, method: v.getUint16(p + 10, true), compressed: v.getUint32(p + 20, true), offset: v.getUint32(p + 42, true) });
    }
    p += 46 + nameLen + extraLen + commentLen;
  }
  const read = async (path: string): Promise<Blob> => {
    const e = entries.get(path);
    if (!e) throw new Error(`The package has no ${path}.`);
    const start = e.offset + 30 + v.getUint16(e.offset + 26, true) + v.getUint16(e.offset + 28, true);
    const raw = new Blob([new Uint8Array(buf, start, e.compressed)]);
    if (e.method === 0) return raw;
    if (e.method !== 8) throw new Error(`${path}: unsupported ZIP compression ${e.method}.`);
    return new Response(raw.stream().pipeThrough(new DecompressionStream('deflate-raw'))).blob();
  };
  const product = await (await read('product.json')).text();
  return { manifest: await build(product, [...entries.keys()].filter((n) => n !== 'product.json'), read), read };
}
