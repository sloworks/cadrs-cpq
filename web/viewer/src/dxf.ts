import DxfParser, { type IDxf, type IEntity, type IPoint } from 'dxf-parser';

/**
 * A DXF drawing as SVG, for the drawing view: lines, polylines with bulges, circles, arcs,
 * ellipses, splines, text, solids, block inserts and dimension blocks, the entities CADrs's
 * DXF export writes. Model space only; colours by true colour or ACI, ACI 7 drawn black.
 */
export function dxfToSvg(text: string): string {
  let dxf: IDxf | null;
  try {
    dxf = new DxfParser().parseSync(text);
  } catch (e) {
    throw new Error(`The DXF file could not be read: ${(e as Error).message}`);
  }
  if (!dxf) throw new Error('The DXF file is empty.');
  const r = new Renderer(dxf);
  const body = dxf.entities.filter((e) => !e.inPaperSpace).map((e) => r.entity(e, IDENTITY, 0)).join('');
  const b = r.bounds;
  if (!Number.isFinite(b.minX)) throw new Error('The DXF file has nothing to draw.');
  const w = b.maxX - b.minX, h = b.maxY - b.minY;
  const pad = Math.max(w, h) * 0.02 || 1;
  // y up in DXF: the root group flips it, so the view box runs over -y.
  const vb = [b.minX - pad, -b.maxY - pad, w + 2 * pad, h + 2 * pad].map((v) => +v.toFixed(4));
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${vb.join(' ')}" width="${vb[2]}mm" height="${vb[3]}mm">`
    + `<rect x="${vb[0]}" y="${vb[1]}" width="${vb[2]}" height="${vb[3]}" fill="#fff"/>`
    + `<g transform="scale(1,-1)" fill="none" stroke-linecap="round" stroke-linejoin="round">${body}</g></svg>`;
}

type M = [number, number, number, number, number, number];
const IDENTITY: M = [1, 0, 0, 1, 0, 0];

function mul(a: M, b: M): M {
  return [a[0] * b[0] + a[2] * b[1], a[1] * b[0] + a[3] * b[1], a[0] * b[2] + a[2] * b[3], a[1] * b[2] + a[3] * b[3],
    a[0] * b[4] + a[2] * b[5] + a[4], a[1] * b[4] + a[3] * b[5] + a[5]];
}

const n = (v: number) => +v.toFixed(4);
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** AutoCAD colour index 1-9; others fall back to the line colour. */
const ACI: Record<number, string> = { 1: '#ff0000', 2: '#c8b400', 3: '#00a000', 4: '#00a0a0', 5: '#0000ff', 6: '#c000c0', 7: '#000', 8: '#808080', 9: '#c0c0c0' };

class Renderer {
  bounds = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
  constructor(private dxf: IDxf) {}

  private grow(m: M, x: number, y: number, r = 0): void {
    const px = m[0] * x + m[2] * y + m[4], py = m[1] * x + m[3] * y + m[5];
    const s = r * Math.hypot(m[0], m[1]);
    const b = this.bounds;
    b.minX = Math.min(b.minX, px - s);
    b.maxX = Math.max(b.maxX, px + s);
    b.minY = Math.min(b.minY, py - s);
    b.maxY = Math.max(b.maxY, py + s);
  }

  private style(e: IEntity, fill = false): string {
    const c = e.color !== undefined && e.color !== null && e.colorIndex !== 7 && e.colorIndex !== 256
      ? `#${e.color.toString(16).padStart(6, '0')}`
      : ACI[e.colorIndex] ?? '#000';
    const lw = e.lineweight > 0 ? e.lineweight / 100 : 0.25;
    return fill ? ` fill="${c}" stroke="none"` : ` stroke="${c}" stroke-width="${lw}"`;
  }

  entity(e: IEntity, m: M, depth: number): string {
    if (e.visible === false) return '';
    const a = e as unknown as Record<string, any>;
    switch (e.type) {
      case 'LINE': {
        const [p, q] = a.vertices as IPoint[];
        this.grow(m, p.x, p.y);
        this.grow(m, q.x, q.y);
        return `<line x1="${n(p.x)}" y1="${n(p.y)}" x2="${n(q.x)}" y2="${n(q.y)}"${this.style(e)}/>`;
      }
      case 'LWPOLYLINE':
      case 'POLYLINE': {
        const vs = (a.vertices as (IPoint & { bulge?: number })[]).filter((v) => v && Number.isFinite(v.x));
        if (vs.length < 2) return '';
        const closed = !!a.shape;
        let d = `M${n(vs[0].x)} ${n(vs[0].y)}`;
        const count = closed ? vs.length : vs.length - 1;
        for (let i = 0; i < count; i++) {
          const p = vs[i], q = vs[(i + 1) % vs.length];
          this.grow(m, p.x, p.y);
          this.grow(m, q.x, q.y);
          const bulge = p.bulge ?? 0;
          if (Math.abs(bulge) < 1e-9) {
            d += `L${n(q.x)} ${n(q.y)}`;
          } else {
            const chord = Math.hypot(q.x - p.x, q.y - p.y);
            const theta = 4 * Math.atan(Math.abs(bulge));
            const rad = chord / (2 * Math.sin(theta / 2));
            this.grow(m, (p.x + q.x) / 2, (p.y + q.y) / 2, rad);
            d += `A${n(rad)} ${n(rad)} 0 ${theta > Math.PI ? 1 : 0} ${bulge > 0 ? 1 : 0} ${n(q.x)} ${n(q.y)}`;
          }
        }
        if (closed) d += 'Z';
        return `<path d="${d}"${this.style(e)}/>`;
      }
      case 'CIRCLE': {
        this.grow(m, a.center.x, a.center.y, a.radius);
        return `<circle cx="${n(a.center.x)}" cy="${n(a.center.y)}" r="${n(a.radius)}"${this.style(e)}/>`;
      }
      case 'ARC': {
        const { center: c, radius: rad } = a;
        const s = a.startAngle as number;
        let end = a.endAngle as number;
        while (end <= s) end += Math.PI * 2;
        const p = [c.x + rad * Math.cos(s), c.y + rad * Math.sin(s)], q = [c.x + rad * Math.cos(end), c.y + rad * Math.sin(end)];
        this.grow(m, c.x, c.y, rad);
        return `<path d="M${n(p[0])} ${n(p[1])}A${n(rad)} ${n(rad)} 0 ${end - s > Math.PI ? 1 : 0} 1 ${n(q[0])} ${n(q[1])}"${this.style(e)}/>`;
      }
      case 'ELLIPSE': {
        const c = a.center as IPoint, ax = a.majorAxisEndPoint as IPoint, ratio = a.axisRatio as number;
        let s = a.startAngle ?? 0, end = a.endAngle ?? Math.PI * 2;
        while (end <= s) end += Math.PI * 2;
        const pts: string[] = [];
        const steps = Math.max(16, Math.ceil(((end - s) / (Math.PI * 2)) * 96));
        for (let i = 0; i <= steps; i++) {
          const t = s + ((end - s) * i) / steps;
          const x = c.x + ax.x * Math.cos(t) - ax.y * ratio * Math.sin(t);
          const y = c.y + ax.y * Math.cos(t) + ax.x * ratio * Math.sin(t);
          this.grow(m, x, y);
          pts.push(`${n(x)},${n(y)}`);
        }
        return `<polyline points="${pts.join(' ')}"${this.style(e)}/>`;
      }
      case 'SPLINE': {
        const pts = splinePoints(a);
        if (pts.length < 2) return '';
        for (const [x, y] of pts) this.grow(m, x, y);
        return `<polyline points="${pts.map(([x, y]) => `${n(x)},${n(y)}`).join(' ')}"${this.style(e)}/>`;
      }
      case 'SOLID': {
        const p = (a.points as IPoint[]).filter(Boolean);
        if (p.length < 3) return '';
        // DXF corner order is 1, 2, 4, 3.
        const order = p.length === 4 ? [p[0], p[1], p[3], p[2]] : p;
        for (const v of order) this.grow(m, v.x, v.y);
        return `<polygon points="${order.map((v) => `${n(v.x)},${n(v.y)}`).join(' ')}"${this.style(e, true)}/>`;
      }
      case 'POINT': {
        this.grow(m, a.position.x, a.position.y);
        return `<circle cx="${n(a.position.x)}" cy="${n(a.position.y)}" r="0.3"${this.style(e, true)}/>`;
      }
      case 'TEXT': {
        const h = a.textHeight ?? 2.5;
        const at = (a.halign ?? 0) !== 0 && a.endPoint ? a.endPoint : a.startPoint;
        if (!at) return '';
        this.grow(m, at.x, at.y, h * String(a.text ?? '').length * 0.6);
        const anchor = ({ 1: 'middle', 2: 'end', 4: 'middle' } as Record<number, string>)[a.halign] ?? 'start';
        return this.text(e, at, a.rotation ?? 0, h, [String(a.text ?? '')], anchor, (a.valign ?? 0) === 3 ? 'hanging' : (a.valign ?? 0) === 2 ? 'middle' : 'auto');
      }
      case 'MTEXT': {
        const h = a.height ?? 2.5;
        const lines = mtextLines(String(a.text ?? ''));
        const att = (a.attachmentPoint ?? 1) as number;
        const anchor = ['start', 'middle', 'end'][(att - 1) % 3];
        const base = ['hanging', 'middle', 'auto'][Math.floor((att - 1) / 3)];
        const rot = a.rotation ?? (a.directionVector ? (Math.atan2(a.directionVector.y, a.directionVector.x) * 180) / Math.PI : 0);
        this.grow(m, a.position.x, a.position.y, h * Math.max(...lines.map((l) => l.length), 1) * 0.6 + h * lines.length);
        return this.text(e, a.position, rot, h, lines, anchor, base);
      }
      case 'INSERT':
      case 'DIMENSION': {
        const block = this.dxf.blocks?.[a.block ?? a.name];
        if (!block || depth > 8) return '';
        const base = block.position ?? { x: 0, y: 0 };
        let local: M = IDENTITY;
        if (e.type === 'INSERT') {
          const rot = ((a.rotation ?? 0) * Math.PI) / 180;
          const sx = a.xScale ?? 1, sy = a.yScale ?? 1;
          const c = Math.cos(rot), s = Math.sin(rot);
          local = [c * sx, s * sx, -s * sy, c * sy, a.position.x, a.position.y];
        }
        local = mul(local, [1, 0, 0, 1, -base.x, -base.y]);
        const inner = mul(m, local);
        const body = (block.entities ?? []).map((x) => this.entity(x, inner, depth + 1)).join('');
        return `<g transform="matrix(${local.map(n).join(' ')})">${body}</g>`;
      }
      default:
        return '';
    }
  }

  private text(e: IEntity, at: IPoint, rotDeg: number, h: number, lines: string[], anchor: string, baseline: string): string {
    // The root group flips y, so text is flipped back about its own anchor.
    const tspans = lines.map((l, i) => `<tspan x="0" dy="${i ? n(h * 1.4) : 0}">${esc(l)}</tspan>`).join('');
    return `<text transform="translate(${n(at.x)} ${n(at.y)}) rotate(${n(rotDeg)}) scale(1 -1)" font-family="Arial, Helvetica, sans-serif" `
      + `font-size="${n(h * 1.25)}" text-anchor="${anchor}" dominant-baseline="${baseline}"${this.style(e, true)}>${tspans}</text>`;
  }
}

/** MTEXT without its formatting codes, split at paragraph breaks. */
export function mtextLines(s: string): string[] {
  return s
    .replace(/\\[Pp]/g, '\n')
    .replace(/\\[AaCcFfHhQqTtWw][^;]*;/g, '')
    .replace(/\\[LlOoKk]/g, '')
    .replace(/\\S([^;]*?)[#^/]([^;]*);/g, '$1/$2')
    .replace(/\\~/g, ' ')
    .replace(/\\\\/g, '\\')
    .replace(/[{}]/g, '')
    .replace(/%%[cC]/g, 'Ø').replace(/%%[dD]/g, '°').replace(/%%[pP]/g, '±')
    .split('\n');
}

/** Points along a spline: de Boor over its knots, or its fit points when it has no control points. */
function splinePoints(a: Record<string, any>): [number, number][] {
  const ctrl = (a.controlPoints ?? []) as IPoint[];
  const knots = (a.knotValues ?? []) as number[];
  const p = (a.degreeOfSplineCurve ?? 3) as number;
  if (ctrl.length <= p || knots.length !== ctrl.length + p + 1) return ((a.fitPoints ?? ctrl) as IPoint[]).map((v) => [v.x, v.y]);
  const t0 = knots[p], t1 = knots[knots.length - p - 1];
  const out: [number, number][] = [];
  const steps = Math.max(24, ctrl.length * 8);
  for (let i = 0; i <= steps; i++) {
    const t = Math.min(t0 + ((t1 - t0) * i) / steps, t1 - 1e-12 * (t1 - t0 || 1));
    let k = p;
    while (k < ctrl.length - 1 && t >= knots[k + 1]) k++;
    const d = Array.from({ length: p + 1 }, (_, j) => [ctrl[j + k - p].x, ctrl[j + k - p].y]);
    for (let r = 1; r <= p; r++) {
      for (let j = p; j >= r; j--) {
        const den = knots[j + 1 + k - r] - knots[j + k - p];
        const al = den ? (t - knots[j + k - p]) / den : 0;
        d[j] = [(1 - al) * d[j - 1][0] + al * d[j][0], (1 - al) * d[j - 1][1] + al * d[j][1]];
      }
    }
    out.push([d[p][0], d[p][1]]);
  }
  return out;
}
