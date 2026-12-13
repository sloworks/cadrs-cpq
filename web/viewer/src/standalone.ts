import { DrawingView, drawingKind } from './drawings';
import { Product } from './product';
import { FileMapSource, sourceFromUrl, ZipSource, type PackageSource } from './source';
import { button, h, viewFromHash, ViewerApp } from './ui';

/**
 * The standalone page: opens a `.cadrs-product` file or folder by drag-and-drop, file picker or
 * `?src=<url>`, and drawings (PDF, SVG, PNG, JPEG) on their own. Nothing is uploaded.
 */
const root = document.getElementById('viewer')!;
const params = new URLSearchParams(location.search);
const lang = params.get('lang') ?? 'en';

const app = new ViewerApp(root, {
  lang,
  drawings: {
    kind: drawingKind,
    create: (onClose) => new DrawingView(() => {
      onClose();
      if (!app.core.hasModel) drop.hidden = false;
    }),
  },
  onViewLink: (frag) => history.replaceState(null, '', `#${frag}`),
});

(window as unknown as { cadrsViewer: ViewerApp }).cadrsViewer = app;

const picker = h('input', { type: 'file', accept: '.cadrs-product,.zip,.pdf,.dxf,.svg,.png,.jpg,.jpeg', hidden: '' }) as HTMLInputElement;
const message = h('p', 'cv-drop-msg');
const drop = h('div', 'cv-drop',
  h('h1', {}, 'CADrs viewer'),
  h('p', {}, 'Drop a .cadrs-product file or its folder here, or a drawing (PDF, DXF, SVG, PNG).'),
  button('Choose a file', 'Open a file from this computer', () => picker.click()),
  h('p', 'cv-muted', 'The file is opened in your browser and is not uploaded anywhere.'),
  message,
);
root.append(drop, picker);
const toolbar = root.querySelector('.cv-toolbar')!;
toolbar.prepend(button('Open…', 'Open another file', () => picker.click()));

function showError(e: unknown): void {
  drop.hidden = false;
  message.textContent = e instanceof Error ? e.message : String(e);
  message.classList.add('error');
}

async function openSource(src: PackageSource): Promise<void> {
  message.textContent = '';
  const product = await Product.open(src, lang);
  document.title = `${product.name} · CADrs viewer`;
  drop.hidden = true;
  await app.open(product, params.get('configuration') ?? undefined, viewFromHash(location.hash) ?? undefined);
}

async function openFile(file: File): Promise<void> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (drawingKind(file.name)) {
    drop.hidden = true;
    document.title = `${file.name} · CADrs viewer`;
    await app.openDrawing(bytes, file.name);
    return;
  }
  await openSource(new ZipSource(file.name, bytes));
}

picker.addEventListener('change', () => {
  const f = picker.files?.[0];
  if (f) openFile(f).catch(showError);
  picker.value = '';
});

/** Every file under a dropped folder, by its path inside it. */
async function readEntry(entry: FileSystemEntry, prefix: string, out: Map<string, Blob>): Promise<void> {
  if (entry.isFile) {
    const file = await new Promise<File>((res, rej) => (entry as FileSystemFileEntry).file(res, rej));
    out.set(prefix + entry.name, file);
    return;
  }
  const reader = (entry as FileSystemDirectoryEntry).createReader();
  for (let guard = 0; guard < 1000; guard++) {
    const batch = await new Promise<FileSystemEntry[]>((res, rej) => reader.readEntries(res, rej));
    if (!batch.length) break;
    for (const e of batch) await readEntry(e, `${prefix}${entry.name}/`, out);
  }
}

document.addEventListener('dragover', (e) => {
  e.preventDefault();
  root.classList.add('dragging');
});
document.addEventListener('dragleave', () => root.classList.remove('dragging'));
document.addEventListener('drop', async (e) => {
  e.preventDefault();
  root.classList.remove('dragging');
  try {
    const item = e.dataTransfer?.items?.[0];
    const entry = item?.webkitGetAsEntry?.();
    if (entry?.isDirectory) {
      const files = new Map<string, Blob>();
      await readEntry(entry, '', files);
      await openSource(new FileMapSource(entry.name, files));
      return;
    }
    const file = e.dataTransfer?.files?.[0];
    if (file) await openFile(file);
  } catch (err) {
    showError(err);
  }
});

const src = params.get('src');
if (src) sourceFromUrl(src).then(openSource).catch(showError);
