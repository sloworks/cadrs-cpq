import { DrawingView, drawingKind } from './drawings';
import { createNotes } from './markup';
import { isNotesFile } from './notes';
import { Product } from './product';
import { FileMapSource, sourceFromUrl, ZipSource, type PackageSource } from './source';
import { button, h, viewFromHash, ViewerApp } from './ui';

/**
 * The standalone page: opens a `.cadrs-product` file by drag-and-drop, file picker or `?src=<url>`,
 * DXF drawings on their own, and notes files beside a model. Nothing is uploaded. A dropped unzipped
 * package folder still opens, for developers, but the page does not offer it.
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
  notes: createNotes,
  onViewLink: (frag) => history.replaceState(null, '', `#${frag}`),
});

(window as unknown as { cadrsViewer: ViewerApp }).cadrsViewer = app;

const picker = h('input', { type: 'file', accept: '.cadrs-product,.zip,.dxf,.json', multiple: '', hidden: '' }) as HTMLInputElement;
const message = h('p', 'cv-drop-msg');
const drop = h('div', 'cv-drop',
  h('h1', {}, 'CADrs viewer'),
  h('p', {}, 'Drop a .cadrs-product file here, or a DXF drawing.'),
  h('p', 'cv-muted', 'Got notes for it? Drop the .notes.json file with it.'),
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
  if (drawingKind(file.name) === 'dxf') {
    drop.hidden = true;
    document.title = `${file.name} · CADrs viewer`;
    await app.openDrawing(bytes, file.name);
    return;
  }
  await openSource(new ZipSource(file.name, bytes));
}

/** A model or drawing and any notes files, in one pick or drop: the model opens first. */
async function openFiles(files: File[]): Promise<void> {
  const notes = files.filter((f) => isNotesFile(f.name));
  const other = files.find((f) => !isNotesFile(f.name));
  if (other) await openFile(other);
  for (const f of notes) {
    try {
      await app.notes!.openFile(f.name, await f.text());
    } catch (e) {
      if (!app.product) throw e;
      app.notes!.showError(e);
    }
  }
  if (notes.length && !app.product) message.textContent = 'Notes read. Now open the model they belong to.';
}

picker.addEventListener('change', () => {
  const files = [...(picker.files ?? [])];
  picker.value = '';
  if (files.length) openFiles(files).catch(showError);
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
    const files = [...(e.dataTransfer?.files ?? [])];
    if (files.length) await openFiles(files);
  } catch (err) {
    showError(err);
  }
});

const src = params.get('src');
if (src) sourceFromUrl(src).then(openSource).catch(showError);
