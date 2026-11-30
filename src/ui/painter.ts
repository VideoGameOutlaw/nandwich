import type { GateCpu } from '../core/cpu.ts';
import { GATE_H, GATE_W, PIN, type Drawing } from '../layout/drawing.ts';

export interface Palette {
  paper: string;
  panel: string;
  panelStrong: string;
  ink: string;
  ink2: string;
  line: string;
  high: string;
  low: string;
  hot: string;
  path: string;
  gateFill: string;
  grid: string;
}

export const LIGHT: Palette = {
  paper: '#edf5ea',
  panel: '#f7fcf5',
  panelStrong: '#e3efe1',
  ink: '#173e2b',
  ink2: '#4b705d',
  line: '#a8c0b1',
  high: '#d6401a',
  low: '#7f9f8f',
  hot: '#d99a00',
  path: '#2457d6',
  gateFill: '#fbfef9',
  grid: 'rgba(23, 62, 43, 0.065)',
};

export const DARK: Palette = {
  paper: '#151917',
  panel: '#1b211e',
  panelStrong: '#222b26',
  ink: '#d6e7dc',
  ink2: '#8fb3a0',
  line: '#3b4c43',
  high: '#ff6a3d',
  low: '#587565',
  hot: '#ffc93d',
  path: '#79a2ff',
  gateFill: '#202722',
  grid: 'rgba(214, 231, 220, 0.05)',
};

/** Values shown instead of the live netlist while a clock is replayed. */
export interface Overlay {
  values: Uint8Array;
  /** Ticks since the wire last switched, 255 when it has not. */
  age: Uint8Array;
  /** Wires on the highlighted path, or null. */
  path: ReadonlySet<number> | null;
}

const HOT_TICKS = 3;

/** State bits: 1 = high, 2 = switched recently, 4 = on the marked path. */
function netState(wires: readonly number[], values: Uint8Array, overlay: Overlay | null): number {
  let state = 0;
  for (const w of wires) {
    if (values[w]) state |= 1;
    if (overlay) {
      if (overlay.age[w]! < HOT_TICKS) state |= 2;
      if (overlay.path?.has(w)) state |= 4;
    }
  }
  return state;
}

/**
 * Cached vector paths and bitmap for one drawing. Geometry never changes, so
 * each net's segments are built once; only the paths that depend on wire
 * values are rebuilt, and only when one of those values changes.
 */
export class Sheet {
  readonly drawing: Drawing;
  private readonly states: Uint8Array;
  private readonly gateStates: Uint8Array;
  private fresh = false;
  private static bodies: Path2D | null = null;
  private gates: Path2D | null = null;
  private bitmap: HTMLCanvasElement | null = null;
  private bitmapScale = 0;
  private bitmapKey = '';
  bitmapStale = true;

  constructor(drawing: Drawing) {
    this.drawing = drawing;
    this.states = new Uint8Array(drawing.nets.length);
    this.gateStates = new Uint8Array(drawing.gates.length);
  }

  /** Refreshes the value-dependent paths. Returns true when something changed. */
  update(cpu: GateCpu, overlay: Overlay | null): boolean {
    const values = overlay?.values ?? cpu.netlist.values;
    let changed = !this.fresh;
    const { nets, gates } = this.drawing;
    for (let i = 0; i < nets.length; i++) {
      const s = netState(nets[i]!.wires, values, overlay);
      if (s !== this.states[i]) {
        this.states[i] = s;
        changed = true;
      }
    }
    for (let i = 0; i < gates.length; i++) {
      const out = cpu.netlist.gateOut(gates[i]!.gate);
      const s = netState([out], values, overlay);
      if (s !== this.gateStates[i]) {
        this.gateStates[i] = s;
        changed = true;
      }
    }
    if (!changed) return false;
    this.fresh = true;
    this.bitmapStale = true;
    return true;
  }

  /**
   * Paints in local units; `u` is device-independent pixels per unit. Every
   * wire is axis aligned, so wires are filled rectangles, which every canvas
   * backend batches; stroking one long path is far slower.
   */
  paint(ctx: CanvasRenderingContext2D, p: Palette, u: number): void {
    const { nets, gates } = this.drawing;
    const { states, gateStates } = this;
    const px = 1 / u;
    const thin = Math.min(2.6, Math.max(1.1, 0.8 * px));
    const thick = Math.max(3.2, Math.min(1.6 * px, 9));
    const layer = (mask: number, want: number, color: string, scale: number): void => {
      ctx.fillStyle = color;
      for (let i = 0; i < nets.length; i++) {
        if ((states[i]! & mask) !== want) continue;
        const net = nets[i]!;
        wires(ctx, net.segments, (net.wires.length > 1 ? thick : thin) * scale);
        if (u > 0.1) junctions(ctx, net.dots, net.wires.length > 1 ? 4.5 : 2.6);
      }
    };
    layer(1, 0, p.low, 1);
    layer(1, 1, p.high, 1);
    layer(4, 4, p.path, 2.6);
    layer(2, 2, p.hot, 1.8);
    if (gates.length === 0) return;
    if (u < 0.22) {
      for (let i = 0; i < gates.length; i++) {
        const g = gates[i]!;
        const s = gateStates[i]!;
        ctx.fillStyle = s & 2 ? p.hot : s & 4 ? p.path : s & 1 ? p.high : p.ink2;
        ctx.fillRect(g.x + PIN, g.y, GATE_W + 4, GATE_H);
      }
      return;
    }
    if (!this.gates) {
      this.gates = new Path2D();
      Sheet.bodies ??= gateShape();
      for (const g of gates) this.gates.addPath(Sheet.bodies, new DOMMatrix([1, 0, 0, 1, g.x, g.y]));
    }
    ctx.fillStyle = p.gateFill;
    ctx.fill(this.gates);
    ctx.strokeStyle = p.ink;
    ctx.lineWidth = Math.min(2, Math.max(1.3, 0.8 * px));
    ctx.stroke(this.gates);
    for (let i = 0; i < gates.length; i++) {
      const s = gateStates[i]!;
      if (s === 0) continue;
      const g = gates[i]!;
      ctx.fillStyle = s & 2 ? p.hot : s & 4 ? p.path : p.high;
      ctx.globalAlpha = s & 6 ? 0.8 : 0.34;
      ctx.fillRect(g.x + PIN + 3, g.y + 5, GATE_W - 12, GATE_H - 10);
    }
    ctx.globalAlpha = 1;
  }

  texts(ctx: CanvasRenderingContext2D, p: Palette, u: number, size: number): void {
    if (u * size < 4.6) return;
    ctx.font = `${size}px ui-monospace, "SFMono-Regular", Menlo, Consolas, monospace`;
    ctx.textBaseline = 'middle';
    ctx.fillStyle = p.ink2;
    for (const t of this.drawing.texts) {
      ctx.textAlign = t.align;
      ctx.fillText(t.text, t.x, t.y);
    }
  }

  /** Scale ladder step for a cached bitmap, so zooming reuses it. */
  private static step(scale: number): number {
    return Math.pow(2, Math.ceil(Math.log2(scale) * 2) / 2);
  }

  needsBitmap(u: number, dpr: number, key: string): boolean {
    return !this.bitmap || this.bitmapStale || this.bitmapKey !== key || this.bitmapScale !== Sheet.step(u * dpr);
  }

  get hasBitmap(): boolean {
    return this.bitmap !== null;
  }

  renderBitmap(p: Palette, u: number, dpr: number, key: string): void {
    const scale = Sheet.step(u * dpr);
    const w = Math.max(1, Math.ceil(this.drawing.width * scale));
    const h = Math.max(1, Math.ceil(this.drawing.height * scale));
    this.bitmap ??= document.createElement('canvas');
    if (this.bitmap.width !== w || this.bitmap.height !== h) {
      this.bitmap.width = w;
      this.bitmap.height = h;
    }
    const ctx = this.bitmap.getContext('2d', { willReadFrequently: true });
    if (!ctx) return;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, w, h);
    ctx.setTransform(scale, 0, 0, scale, 0, 0);
    this.paint(ctx, p, scale / dpr);
    this.texts(ctx, p, scale / dpr, 8);
    this.bitmapScale = scale;
    this.bitmapKey = key;
    this.bitmapStale = false;
  }

  drawBitmap(ctx: CanvasRenderingContext2D): void {
    if (this.bitmap) {
      ctx.drawImage(this.bitmap, 0, 0, this.bitmap.width / this.bitmapScale, this.bitmap.height / this.bitmapScale);
    }
  }

  /** Nearest net or gate to a point in local units. */
  pick(x: number, y: number, slack: number): { net: number; gate: number } {
    const { gates, nets } = this.drawing;
    for (let i = 0; i < gates.length; i++) {
      const g = gates[i]!;
      if (x >= g.x + PIN && x <= g.x + PIN + GATE_W + 6 && y >= g.y && y <= g.y + GATE_H) {
        return { net: -1, gate: i };
      }
    }
    let best = -1;
    let bestDistance = slack;
    for (let i = 0; i < nets.length; i++) {
      const s = nets[i]!.segments;
      for (let k = 0; k < s.length; k += 4) {
        const x1 = Math.min(s[k]!, s[k + 2]!);
        const x2 = Math.max(s[k]!, s[k + 2]!);
        const y1 = Math.min(s[k + 1]!, s[k + 3]!);
        const y2 = Math.max(s[k + 1]!, s[k + 3]!);
        const dx = Math.max(x1 - x, 0, x - x2);
        const dy = Math.max(y1 - y, 0, y - y2);
        const d = Math.hypot(dx, dy);
        if (d < bestDistance) {
          bestDistance = d;
          best = i;
        }
      }
    }
    return { net: best, gate: -1 };
  }
}

function wires(ctx: CanvasRenderingContext2D, s: Float32Array, w: number): void {
  const half = w / 2;
  for (let i = 0; i < s.length; i += 4) {
    const x = Math.min(s[i]!, s[i + 2]!);
    const y = Math.min(s[i + 1]!, s[i + 3]!);
    ctx.fillRect(x - half, y - half, Math.abs(s[i + 2]! - s[i]!) + w, Math.abs(s[i + 3]! - s[i + 1]!) + w);
  }
}

function junctions(ctx: CanvasRenderingContext2D, d: Float32Array, r: number): void {
  if (d.length === 0) return;
  ctx.beginPath();
  for (let i = 0; i < d.length; i += 2) {
    ctx.moveTo(d[i]! + r, d[i + 1]!);
    ctx.arc(d[i]!, d[i + 1]!, r, 0, Math.PI * 2);
  }
  ctx.fill();
}

/** The distinctive-shape NAND symbol: flat back, round front, bubble. */
function gateShape(): Path2D {
  const path = new Path2D();
  const flat = PIN + GATE_W - GATE_H / 2;
  path.moveTo(PIN, 0);
  path.lineTo(flat, 0);
  path.arc(flat, GATE_H / 2, GATE_H / 2, -Math.PI / 2, Math.PI / 2);
  path.lineTo(PIN, GATE_H);
  path.closePath();
  path.moveTo(PIN + GATE_W + 6, GATE_H / 2);
  path.arc(PIN + GATE_W + 3, GATE_H / 2, 3, 0, Math.PI * 2);
  return path;
}

