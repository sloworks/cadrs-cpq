import { t } from './i18n';

/** A section that folds on phones (style.css); elsewhere its header is hidden and its body always shows. */
export interface Fold {
  readonly el: HTMLElement;
  readonly body: HTMLElement;
  isOpen(): boolean;
  setOpen(open: boolean): void;
  /** Called after the header or setOpen opens or closes it. */
  changed?: (open: boolean) => void;
}

let folds = 0;

export function fold(cls: string, title: string, open: boolean, ...kids: Node[]): Fold {
  const id = `fold-${++folds}`;
  const head = document.createElement('button');
  head.type = 'button';
  head.className = 'fold-head';
  head.setAttribute('aria-controls', id);
  head.textContent = title;
  const body = document.createElement('div');
  body.className = 'fold-body';
  body.id = id;
  body.append(...kids);
  const el = document.createElement('div');
  el.className = `fold ${cls}`;
  el.append(head, body);
  const f: Fold = {
    el, body,
    isOpen: () => !el.classList.contains('closed'),
    setOpen(o) {
      el.classList.toggle('closed', !o);
      head.setAttribute('aria-expanded', String(o));
      f.changed?.(o);
    },
  };
  head.addEventListener('click', () => f.setOpen(!f.isOpen()));
  f.setOpen(open);
  return f;
}

/** Text scales on phones (style.css reads --cpq-text); the choice is kept in this browser. */
const TEXT_SIZES = [0.875, 1, 1.125, 1.25];
const TEXT_KEY = 'cpq.textSize';

export function textSizeControl(): HTMLElement {
  let i = TEXT_SIZES.indexOf(1);
  try {
    const saved = TEXT_SIZES.indexOf(Number(localStorage.getItem(TEXT_KEY)));
    if (saved >= 0) i = saved;
  } catch { /* storage blocked: default size */ }
  const smaller = button('A−', t('cfg.textSmaller'));
  const larger = button('A+', t('cfg.textLarger'));
  const apply = () => {
    document.documentElement.style.setProperty('--cpq-text', String(TEXT_SIZES[i]));
    smaller.disabled = i === 0;
    larger.disabled = i === TEXT_SIZES.length - 1;
  };
  const step = (by: number) => {
    i = Math.min(TEXT_SIZES.length - 1, Math.max(0, i + by));
    try { localStorage.setItem(TEXT_KEY, String(TEXT_SIZES[i])); } catch { /* kept for this page only */ }
    apply();
  };
  smaller.addEventListener('click', () => step(-1));
  larger.addEventListener('click', () => step(1));
  apply();
  const group = document.createElement('div');
  group.className = 'text-size';
  group.setAttribute('role', 'group');
  group.setAttribute('aria-label', t('cfg.textSize'));
  group.append(smaller, larger);
  return group;
}

/** The phone's button that makes the 3D view (and the room) taller and back; `resized` runs once the new size is laid out. */
export function viewSizeButton(stage: HTMLElement, resized: () => void): HTMLElement {
  const b = button('', t('cfg.viewBigger'));
  b.className = 'view-size';
  b.setAttribute('aria-pressed', 'false');
  b.addEventListener('click', () => {
    const big = stage.classList.toggle('big');
    b.setAttribute('aria-pressed', String(big));
    const label = big ? t('cfg.viewSmaller') : t('cfg.viewBigger');
    b.title = label;
    b.setAttribute('aria-label', label);
    stage.scrollIntoView({ block: 'start' });
    requestAnimationFrame(() => requestAnimationFrame(resized));
  });
  return b;
}

function button(text: string, label: string): HTMLButtonElement {
  const b = document.createElement('button');
  b.type = 'button';
  b.textContent = text;
  b.title = label;
  b.setAttribute('aria-label', label);
  return b;
}
