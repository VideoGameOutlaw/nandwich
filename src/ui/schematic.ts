import type { BlockInfo, GateCpu, WireBus } from '../core/cpu.ts';

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

interface GatePlacement {
  gate: number;
  rect: Rect;
  inA: { x: number; y: number };
  inB: { x: number; y: number };
  out: { x: number; y: number };
}

export interface SceneNode {
  info: BlockInfo;
  rect: Rect;
  depth: number;
  parent: SceneNode | null;
  children: SceneNode[];
  gates: GatePlacement[] | null;
}

export interface HoverInfo {
  x: number;
  y: number;
  text: string;
}

interface Palette {
  paper: string;
  panel: string;
  panelStrong: string;
  ink: string;
  ink2: string;
  line: string;
  high: string;
  low: string;
  gateFill: string;
  grid: string;
}

const LIGHT: Palette = {
  paper: '#edf5ea',
  panel: '#f7fcf5',
  panelStrong: '#e3efe1',
  ink: '#173e2b',
  ink2: '#4b705d',
  line: '#a8c0b1',
  high: '#d6401a',
  low: '#3d6a55',
  gateFill: '#fbfef9',
  grid: 'rgba(23, 62, 43, 0.065)',
};

const DARK: Palette = {
  paper: '#151917',
  panel: '#1b211e',
  panelStrong: '#222b26',
  ink: '#d6e7dc',
  ink2: '#8fb3a0',
  line: '#3b4c43',
  high: '#ff6a3d',
  low: '#6f9582',
  gateFill: '#202722',
  grid: 'rgba(214, 231, 220, 0.05)',
};

const ROOT_RECT: Rect = { x: 0, y: 0, w: 1240, h: 1040 };

const ROOT_LAYOUT: Record<string, Rect> = {
  control: { x: 40, y: 40, w: 520, h: 300 },
  regfile: { x: 600, y: 40, w: 600, h: 300 },
  pc: { x: 40, y: 380, w: 520, h: 320 },
  alu: { x: 600, y: 380, w: 600, h: 320 },
  buses: { x: 40, y: 740, w: 520, h: 260 },
  memory: { x: 600, y: 740, w: 600, h: 260 },
};

const GROUP_LAYOUTS: Record<string, Record<string, Rect>> = {
  control: {
    decoder: { x: 18, y: 50, w: 232, h: 100 },
    'alu-control': { x: 270, y: 50, w: 232, h: 100 },
    'branch-control': { x: 18, y: 180, w: 232, h: 100 },
    flags: { x: 270, y: 180, w: 232, h: 100 },
  },
  alu: {
    cla: { x: 18, y: 50, w: 270, h: 120 },
    logic: { x: 18, y: 190, w: 270, h: 110 },
    'result-mux': { x: 312, y: 50, w: 270, h: 250 },
    'subtract-inc': { x: 0, y: 0, w: 0, h: 0 },
  },
  pc: {
    'pc-register': { x: 16, y: 50, w: 230, h: 70 },
    incrementer: { x: 270, y: 50, w: 230, h: 70 },
    'ra-register': { x: 16, y: 140, w: 230, h: 70 },
    'next-pc': { x: 270, y: 140, w: 230, h: 70 },
    halt: { x: 16, y: 230, w: 230, h: 62 },
  },
};

function rect(x: number, y: number, w: number, h: number): Rect {
  return { x, y, w, h };
}

function inside(r: Rect, x: number, y: number): boolean {
  return x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h;
}

function inflate(r: Rect, amount: number): Rect {
  return { x: r.x - amount, y: r.y - amount, w: r.w + amount * 2, h: r.h + amount * 2 };
}

function distanceToSegment(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
): number {
  const dx = bx - ax;
  const dy = by - ay;
  const length = dx * dx + dy * dy;
  if (length === 0) return Math.hypot(px - ax, py - ay);
  let t = ((px - ax) * dx + (py - ay) * dy) / length;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

interface BusSegment {
  ax: number;
  ay: number;
  bx: number;
  by: number;
  bus: WireBus;
}

export class Schematic {
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private readonly cpu: GateCpu;
  private readonly root: SceneNode;
  private readonly nodeById = new Map<string, SceneNode>();
  private readonly byId = new Map<string, BlockInfo>();
  private palette: Palette = LIGHT;
  private theme: 'light' | 'dark' = 'light';
  private width = 1;
  private height = 1;
  private dpr = 1;
  private zoom = 0.5;
  private cx = ROOT_RECT.w / 2;
  private cy = ROOT_RECT.h / 2;
  private running = false;
  private dirty = true;
  private raf = 0;
  private animating = false;
  private animStart = 0;
  private animDuration = 700;
  private animFrom = { x: 0, y: 0, z: 1 };
  private animTo = { x: 0, y: 0, z: 1 };
  private drag: { id: number; x: number; y: number; sx: number; sy: number; moved: boolean } | null = null;
  private pointers = new Map<number, { x: number; y: number }>();
  private pinch: { distance: number; cx: number; cy: number; zoom: number } | null = null;
  private hasCamera = false;
  private userInteracted = false;
  private readonly reduceMotion = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
  private focused: SceneNode;
  private highlighted: { nodeId: string; gate: number } | null = null;
  private hoverBus: BusSegment[] = [];
  private hoverGates: Array<{ rect: Rect; text: string }> = [];
  private hoverWires: Array<{ ax: number; ay: number; bx: number; by: number; text: string }> = [];
  private hoverNode: Array<{ rect: Rect; text: string }> = [];
  private moveHandler: ((hover: HoverInfo | null) => void) | null = null;
  private focusHandler: ((path: SceneNode[]) => void) | null = null;

  constructor(canvas: HTMLCanvasElement, cpu: GateCpu) {
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas 2D is not available');
    this.canvas = canvas;
    this.ctx = ctx;
    this.cpu = cpu;
    this.root = this.makeScene(cpu.blocks, ROOT_RECT, 0, null);
    this.focused = this.root;
    this.index(this.root);
    this.resize();
    this.bind();
    const observer = new ResizeObserver(() => this.resize());
    observer.observe(canvas);
    this.fitAll(false);
    this.requestRender();
  }

  onHover(handler: (hover: HoverInfo | null) => void): void {
    this.moveHandler = handler;
  }

  onFocus(handler: (path: SceneNode[]) => void): void {
    this.focusHandler = handler;
  }

  setTheme(theme: 'light' | 'dark'): void {
    this.theme = theme;
    this.palette = theme === 'dark' ? DARK : LIGHT;
    this.requestRender();
  }

  setRunning(running: boolean): void {
    this.running = running;
    if (running) this.ensureLoop();
    else this.requestRender();
  }

  requestRender(): void {
    this.dirty = true;
    this.ensureLoop();
  }

  cameraState(): { x: number; y: number; zoom: number } {
    return { x: this.cx, y: this.cy, zoom: this.zoom };
  }

  setCamera(x: number, y: number, zoom: number): void {
    this.cx = x;
    this.cy = y;
    this.zoom = this.clampZoom(zoom);
    this.userInteracted = true;
    this.clearHover();
    this.requestRender();
  }

  private clearHover(): void {
    this.moveHandler?.(null);
  }

  focusPath(): SceneNode[] {
    const path: SceneNode[] = [];
    let node: SceneNode | null = this.focused;
    while (node) {
      path.unshift(node);
      node = node.parent;
    }
    return path;
  }

  focusNode(id: string, animate = true): void {
    const node = this.nodeById.get(id);
    if (!node) return;
    this.focused = node;
    this.highlighted = null;
    this.userInteracted = true;
    this.clearHover();
    this.fitRect(node.rect, node.depth === 0 ? 26 : 34, animate && !this.reduceMotion);
    this.emitFocus();
  }

  focusGate(id: string, gateIndex = 0): void {
    const node = this.nodeById.get(id);
    if (!node) return;
    const gates = this.ensureGates(node);
    if (gates.length === 0) {
      this.focusNode(id);
      return;
    }
    const item = gates[Math.min(gateIndex, gates.length - 1)]!;
    const target = {
      x: item.rect.x + item.rect.w / 2,
      y: item.rect.y + item.rect.h / 2,
      z: Math.max(16, this.zoom),
    };
    this.focused = node;
    this.highlighted = { nodeId: id, gate: item.gate };
    this.userInteracted = true;
    this.flyTo(target.x, target.y, target.z, !this.reduceMotion);
    this.emitFocus();
  }

  focusParent(): void {
    if (this.focused.parent) this.focusNode(this.focused.parent.info.id);
  }

  fitAll(animate = true): void {
    this.focused = this.root;
    this.highlighted = null;
    this.clearHover();
    this.fitRect(ROOT_RECT, this.width < 700 ? 8 : 30, animate && !this.reduceMotion);
    this.emitFocus();
  }

  zoomBy(factor: number): void {
    this.setZoomAnchored(this.zoom * factor, this.width / 2, this.height / 2);
    this.requestRender();
  }

  private emitFocus(): void {
    this.focusHandler?.(this.focusPath());
  }

  private index(node: SceneNode): void {
    this.nodeById.set(node.info.id, node);
    this.byId.set(node.info.id, node.info);
    for (const child of node.children) this.index(child);
  }

  private makeScene(info: BlockInfo, r: Rect, depth: number, parent: SceneNode | null): SceneNode {
    const node: SceneNode = { info, rect: r, depth, parent, children: [], gates: null };
    const layout = GROUP_LAYOUTS[info.id];
    const count = info.children.length;
    info.children.forEach((child, i) => {
      let cr: Rect;
      if (info.id === 'cpu' && ROOT_LAYOUT[child.id]) cr = ROOT_LAYOUT[child.id]!;
      else if (layout && layout[child.id] && layout[child.id]!.w > 0) cr = layout[child.id]!;
      else if (info.id === 'regfile') {
        if (i < 8) {
          const col = i % 4;
          const row = Math.floor(i / 4);
          cr = rect(r.x + 10 + col * 146, r.y + 46 + row * 68, 136, 60);
        } else {
          cr = rect(r.x + 10 + (i - 8) * 292, r.y + 198, 278, 88);
        }
      } else {
        const cols = Math.max(1, Math.ceil(Math.sqrt(count)));
        const rows = Math.max(1, Math.ceil(count / cols));
        const gap = 8;
        const w = (r.w - gap * (cols + 1)) / cols;
        const h = (r.h - 42 - gap * (rows + 1)) / rows;
        const col = i % cols;
        const row = Math.floor(i / cols);
        cr = rect(r.x + gap + col * (w + gap), r.y + 34 + gap + row * (h + gap), w, h);
      }
      if (layout && layout[child.id]) cr = layout[child.id]!;
      if (info.id !== 'cpu' && info.id !== 'regfile' && layout && layout[child.id]) {
        cr = {
          x: r.x + cr.x,
          y: r.y + cr.y,
          w: cr.w,
          h: cr.h,
        };
      }
      node.children.push(this.makeScene(child, cr, depth + 1, node));
    });
    return node;
  }

  private resize(): void {
    const rectCss = this.canvas.getBoundingClientRect();
    const width = Math.max(1, Math.floor(rectCss.width));
    const height = Math.max(1, Math.floor(rectCss.height));
    this.dpr = Math.min(2, window.devicePixelRatio || 1);
    this.width = width;
    this.height = height;
    this.canvas.width = Math.round(width * this.dpr);
    this.canvas.height = Math.round(height * this.dpr);
    // A page loaded in a hidden tab can report no size; wait for a real one.
    if (width < 50 || height < 50) return;
    if (!this.hasCamera) {
      this.hasCamera = true;
      this.fitRect(ROOT_RECT, this.width < 700 ? 8 : 30, false);
    } else if (!this.userInteracted && this.focused === this.root) {
      this.fitRect(ROOT_RECT, this.width < 700 ? 8 : 30, false);
    }
    this.requestRender();
  }

  private bind(): void {
    this.canvas.addEventListener('wheel', (event) => {
      event.preventDefault();
      this.userInteracted = true;
      const p = this.pointerPosition(event);
      const factor = Math.exp(-event.deltaY * 0.0014);
      this.setZoomAnchored(this.zoom * factor, p.x, p.y);
      this.requestRender();
    }, { passive: false });

    this.canvas.addEventListener('pointerdown', (event) => {
      this.userInteracted = true;
      this.canvas.setPointerCapture(event.pointerId);
      this.pointers.set(event.pointerId, this.pointerPosition(event));
      if (this.pointers.size === 2) {
        const values = [...this.pointers.values()];
        const a = values[0]!;
        const b = values[1]!;
        this.pinch = {
          distance: Math.hypot(a.x - b.x, a.y - b.y),
          cx: (a.x + b.x) / 2,
          cy: (a.y + b.y) / 2,
          zoom: this.zoom,
        };
        this.drag = null;
        return;
      }
      const p = this.pointerPosition(event);
      this.drag = { id: event.pointerId, x: p.x, y: p.y, sx: p.x, sy: p.y, moved: false };
    });

    this.canvas.addEventListener('pointermove', (event) => {
      const p = this.pointerPosition(event);
      if (this.pointers.has(event.pointerId)) this.pointers.set(event.pointerId, p);
      if (this.pinch && this.pointers.size === 2) {
        const values = [...this.pointers.values()];
        const a = values[0]!;
        const b = values[1]!;
        const distance = Math.hypot(a.x - b.x, a.y - b.y);
        const cx = (a.x + b.x) / 2;
        const cy = (a.y + b.y) / 2;
        const factor = distance / Math.max(1, this.pinch.distance);
        const worldBefore = this.screenToWorld(this.pinch.cx, this.pinch.cy);
        this.zoom = this.clampZoom(this.pinch.zoom * factor);
        this.cx = worldBefore.x - (this.pinch.cx - this.width / 2) / this.zoom;
        this.cy = worldBefore.y - (this.pinch.cy - this.height / 2) / this.zoom;
        this.cx += (this.pinch.cx - cx) / this.zoom;
        this.cy += (this.pinch.cy - cy) / this.zoom;
        this.requestRender();
        return;
      }
      if (this.drag && this.drag.id === event.pointerId) {
        const dx = p.x - this.drag.x;
        const dy = p.y - this.drag.y;
        if (Math.abs(p.x - this.drag.sx) + Math.abs(p.y - this.drag.sy) > 3) this.drag.moved = true;
        this.cx -= dx / this.zoom;
        this.cy -= dy / this.zoom;
        this.drag.x = p.x;
        this.drag.y = p.y;
        this.requestRender();
        return;
      }
      this.hoverAt(p.x, p.y);
    });

    const endPointer = (event: PointerEvent): void => {
      this.pointers.delete(event.pointerId);
      if (this.pointers.size < 2) this.pinch = null;
      if (this.drag && this.drag.id === event.pointerId) {
        const p = this.pointerPosition(event);
        if (!this.drag.moved) this.clickAt(p.x, p.y);
        this.drag = null;
      }
    };
    this.canvas.addEventListener('pointerup', endPointer);
    this.canvas.addEventListener('pointercancel', endPointer);

    this.canvas.addEventListener('dblclick', (event) => {
      this.userInteracted = true;
      const p = this.pointerPosition(event);
      this.setZoomAnchored(this.zoom * 1.8, p.x, p.y);
      this.requestRender();
    });

    this.canvas.addEventListener('keydown', (event) => {
      this.userInteracted = true;
      const step = 80 / this.zoom;
      if (event.key === 'ArrowLeft') this.cx -= step;
      else if (event.key === 'ArrowRight') this.cx += step;
      else if (event.key === 'ArrowUp') this.cy -= step;
      else if (event.key === 'ArrowDown') this.cy += step;
      else if (event.key === '+' || event.key === '=') this.setZoomAnchored(this.zoom * 1.25, this.width / 2, this.height / 2);
      else if (event.key === '-') this.setZoomAnchored(this.zoom / 1.25, this.width / 2, this.height / 2);
      else if (event.key === '0') this.fitAll();
      else return;
      event.preventDefault();
      this.requestRender();
    });
  }

  private pointerPosition(event: MouseEvent | PointerEvent): { x: number; y: number } {
    const r = this.canvas.getBoundingClientRect();
    return { x: event.clientX - r.left, y: event.clientY - r.top };
  }

  private clampZoom(z: number): number {
    return Math.max(0.08, Math.min(48, z));
  }

  private setZoomAnchored(z: number, sx: number, sy: number): void {
    const before = this.screenToWorld(sx, sy);
    this.zoom = this.clampZoom(z);
    this.cx = before.x - (sx - this.width / 2) / this.zoom;
    this.cy = before.y - (sy - this.height / 2) / this.zoom;
    this.clearHover();
  }

  private screenToWorld(sx: number, sy: number): { x: number; y: number } {
    return {
      x: (sx - this.width / 2) / this.zoom + this.cx,
      y: (sy - this.height / 2) / this.zoom + this.cy,
    };
  }

  private worldToScreen(wx: number, wy: number): { x: number; y: number } {
    return {
      x: (wx - this.cx) * this.zoom + this.width / 2,
      y: (wy - this.cy) * this.zoom + this.height / 2,
    };
  }

  private fitRect(r: Rect, padding: number, animate: boolean): void {
    const z = this.clampZoom(
      Math.min((this.width - padding * 2) / Math.max(1, r.w), (this.height - padding * 2) / Math.max(1, r.h)),
    );
    const cx = r.x + r.w / 2;
    const cy = r.y + r.h / 2;
    this.flyTo(cx, cy, z, animate);
  }

  private flyTo(cx: number, cy: number, z: number, animate: boolean): void {
    this.clearHover();
    if (!animate) {
      this.cx = cx;
      this.cy = cy;
      this.zoom = z;
      this.animating = false;
      this.requestRender();
      return;
    }
    this.animFrom = { x: this.cx, y: this.cy, z: this.zoom };
    this.animTo = { x: cx, y: cy, z: z };
    this.animStart = performance.now();
    this.animDuration = 650;
    this.animating = true;
    this.ensureLoop();
  }

  private ensureLoop(): void {
    if (this.raf !== 0) return;
    this.raf = requestAnimationFrame(this.tick);
  }

  private tick = (time: number): void => {
    if (this.animating) {
      const t = Math.min(1, (time - this.animStart) / this.animDuration);
      const e = t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
      this.cx = this.animFrom.x + (this.animTo.x - this.animFrom.x) * e;
      this.cy = this.animFrom.y + (this.animTo.y - this.animFrom.y) * e;
      this.zoom = this.animFrom.z * Math.pow(this.animTo.z / this.animFrom.z, e);
      this.dirty = true;
      if (t >= 1) this.animating = false;
    }
    if (this.running || this.animating || this.dirty) {
      this.render();
      this.dirty = false;
    }
    if (this.running || this.animating) this.raf = requestAnimationFrame(this.tick);
    else this.raf = 0;
  };

  private clickAt(sx: number, sy: number): void {
    const world = this.screenToWorld(sx, sy);
    const node = this.nodeAt(world.x, world.y);
    const bus = this.busAt(sx, sy);
    if (bus) return;
    if (!node) {
      if (this.focused.parent) this.focusNode(this.focused.parent.info.id);
      else this.fitAll();
      return;
    }
    if (node === this.focused && node.depth > 0) {
      this.setZoomAnchored(this.zoom * 1.8, sx, sy);
      this.requestRender();
      return;
    }
    this.focusNode(node.info.id);
  }

  private busAt(sx: number, sy: number): BusSegment | null {
    for (const b of this.hoverBus) {
      if (distanceToSegment(sx, sy, b.ax, b.ay, b.bx, b.by) < 7) return b;
    }
    return null;
  }

  private nodeAt(wx: number, wy: number): SceneNode | null {
    const start = this.focused;
    if (!inside(start.rect, wx, wy)) return null;
    const walk = (node: SceneNode): SceneNode => {
      const descend = node === this.focused || this.isExpanded(node);
      if (!descend || node.children.length === 0) return node;
      for (const child of node.children) {
        if (inside(child.rect, wx, wy)) return walk(child);
      }
      return node;
    };
    return walk(start);
  }

  private isExpanded(node: SceneNode): boolean {
    if (node.depth === 0) return false;
    if (node.children.length > 0) {
      if (node.depth === 1) return this.zoom >= 1.05;
      if (node.depth === 2) return this.zoom >= 2.1;
      return this.zoom >= 3.6;
    }
    if (this.hasGates(node)) return this.zoom >= 1.5;
    return false;
  }

  private hasGates(node: SceneNode): boolean {
    return node.info.gateEnd > node.info.gateStart;
  }

  private ensureGates(node: SceneNode): GatePlacement[] {
    if (node.gates) return node.gates;
    const net = this.cpu.netlist;
    const start = node.info.gateStart;
    const end = Math.min(node.info.gateEnd, net.gateCount);
    const count = Math.max(0, end - start);
    const r = node.rect;
    if (count === 0) {
      node.gates = [];
      return node.gates;
    }
    const maxRows = Math.max(3, Math.min(14, Math.floor((r.h - 26) / 9)));
    const byLevel = new Map<number, number[]>();
    for (let g = start; g < end; g++) {
      const level = Math.max(0, Math.min(24, net.levels[g] ?? 0));
      const list = byLevel.get(level);
      if (list) list.push(g);
      else byLevel.set(level, [g]);
    }
    const levels = [...byLevel.keys()].sort((a, b) => a - b);
    const chunks: number[][] = [];
    for (const level of levels) {
      const list = byLevel.get(level)!;
      for (let i = 0; i < list.length; i += maxRows) chunks.push(list.slice(i, i + maxRows));
    }
    const cols = Math.max(1, chunks.length);
    const colW = (r.w - 18) / cols;
    const rowH = (r.h - 26) / maxRows;
    const gw = Math.max(2.2, Math.min(colW * 0.66, 13));
    const gh = Math.max(1.6, Math.min(rowH * 0.58, 8.5));
    const placements: GatePlacement[] = [];
    chunks.forEach((chunk, col) => {
      chunk.forEach((gate, row) => {
        const x = r.x + 9 + col * colW + (colW - gw) / 2;
        const y = r.y + 20 + row * rowH + (rowH - gh) / 2;
        placements.push({
          gate,
          rect: { x, y, w: gw, h: gh },
          inA: { x, y: y + gh * 0.3 },
          inB: { x, y: y + gh * 0.7 },
          out: { x: x + gw, y: y + gh / 2 },
        });
      });
    });
    node.gates = placements;
    return placements;
  }

  private gateMap(node: SceneNode): Map<number, GatePlacement> {
    const map = new Map<number, GatePlacement>();
    for (const p of this.ensureGates(node)) map.set(p.gate, p);
    return map;
  }

  private render(): void {
    const ctx = this.ctx;
    const p = this.palette;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.fillStyle = p.paper;
    ctx.fillRect(0, 0, this.width, this.height);
    this.drawGrid();

    ctx.save();
    ctx.setTransform(
      this.dpr * this.zoom,
      0,
      0,
      this.dpr * this.zoom,
      this.dpr * (this.width / 2 - this.cx * this.zoom),
      this.dpr * (this.height / 2 - this.cy * this.zoom),
    );
    this.hoverBus = [];
    this.hoverGates = [];
    this.hoverWires = [];
    this.hoverNode = [];

    if (this.focused === this.root) {
      this.drawContainer(this.root, true);
      for (const child of this.root.children) this.drawNode(child);
      if (this.zoom >= 0.28 && this.zoom < 1.35) this.drawTopBuses();
    } else {
      this.drawNode(this.focused);
    }
    ctx.restore();

    this.drawScale();
  }

  private drawGrid(): void {
    const ctx = this.ctx;
    const p = this.palette;
    let spacing = 40;
    let screen = spacing * this.zoom;
    while (screen < 14) {
      spacing *= 2;
      screen = spacing * this.zoom;
    }
    while (screen > 70) {
      spacing /= 2;
      screen = spacing * this.zoom;
    }
    const originX = this.width / 2 - this.cx * this.zoom;
    const originY = this.height / 2 - this.cy * this.zoom;
    const startX = ((originX % screen) + screen) % screen;
    const startY = ((originY % screen) + screen) % screen;
    ctx.save();
    ctx.strokeStyle = p.grid;
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let x = startX; x < this.width; x += screen) {
      ctx.moveTo(Math.round(x) + 0.5, 0);
      ctx.lineTo(Math.round(x) + 0.5, this.height);
    }
    for (let y = startY; y < this.height; y += screen) {
      ctx.moveTo(0, Math.round(y) + 0.5);
      ctx.lineTo(this.width, Math.round(y) + 0.5);
    }
    ctx.stroke();
    ctx.restore();
  }

  private drawNode(node: SceneNode): void {
    if (!this.rectVisible(node.rect, 40)) return;
    const expanded = this.isExpanded(node);
    if (expanded && node.children.length > 0) {
      this.drawContainer(node, false);
      for (const child of node.children) this.drawNode(child);
      return;
    }
    if (this.hasGates(node) && this.zoom >= 1.5) {
      this.drawContainer(node, false);
      this.drawGates(node);
      return;
    }
    if (node.info.kind === 'memory' && this.zoom >= 1.5) {
      this.drawContainer(node, false);
      this.drawMemory(node);
      return;
    }
    this.drawSummary(node);
  }

  private rectVisible(r: Rect, margin: number): boolean {
    const a = this.worldToScreen(r.x, r.y);
    const b = this.worldToScreen(r.x + r.w, r.y + r.h);
    return b.x >= -margin && b.y >= -margin && a.x <= this.width + margin && a.y <= this.height + margin;
  }

  private gateCount(node: SceneNode): number {
    if (node.info.id === 'cpu') return this.cpu.netlist.gateCount;
    if (node.info.id === 'memory') return 0;
    if (node.info.id === 'control') {
      const pick = (id: string): number => {
        const child = node.children.find((c) => c.info.id === id);
        return child ? Math.max(0, child.info.gateEnd - child.info.gateStart) : 0;
      };
      return pick('decoder') + pick('alu-control') + pick('flags');
    }
    if (
      node.info.id === 'regfile' ||
      node.info.id === 'alu' ||
      node.info.id === 'pc' ||
      node.info.id === 'buses'
    ) {
      return Math.max(0, node.info.gateEnd - node.info.gateStart);
    }
    if (node.children.length > 0) {
      return node.children.reduce((sum, child) => sum + this.gateCount(child), 0);
    }
    return Math.max(0, node.info.gateEnd - node.info.gateStart);
  }

  private drawContainer(node: SceneNode, isRoot: boolean): void {
    const p = this.palette;
    const ctx = this.ctx;
    const r = node.rect;
    const lw = 1 / this.zoom;
    ctx.save();
    ctx.fillStyle = isRoot ? 'rgba(255,255,255,0)' : p.panel;
    ctx.strokeStyle = p.line;
    ctx.lineWidth = lw;
    if (isRoot) {
      ctx.setLineDash([6 / this.zoom, 5 / this.zoom]);
      ctx.strokeRect(r.x, r.y, r.w, r.h);
      ctx.setLineDash([]);
    } else {
      ctx.fillRect(r.x, r.y, r.w, r.h);
      ctx.strokeRect(r.x, r.y, r.w, r.h);
    }
    if (!isRoot) {
      const label = node.info.label;
      this.text(label.toUpperCase(), r.x + 8, r.y + 14, 9, p.ink2, 'left');
      const count = this.gateCount(node);
      if (count > 0) {
        this.text(`${count.toLocaleString()} NAND`, r.x + r.w - 8, r.y + 14, 8, p.ink2, 'right');
      }
      this.hoverNode.push({ rect: r, text: `${label} — ${count} gates` });
    }
    ctx.restore();
  }

  private shortLabel(node: SceneNode): string {
    switch (node.info.id) {
      case 'control':
        return 'CONTROL';
      case 'regfile':
        return 'REGISTERS';
      case 'alu':
        return 'ALU';
      case 'pc':
        return 'PC';
      case 'buses':
        return 'BUSES';
      case 'memory':
        return 'MEMORY';
      case 'cpu':
        return 'CPU';
      default:
        return node.info.label.split(/[ ,]/)[0]!.toUpperCase();
    }
  }

  private drawMiniCircuit(child: SceneNode, rect: Rect): void {
    const net = this.cpu.netlist;
    const placements = this.ensureGates(child);
    if (placements.length === 0) return;
    const start = child.info.gateStart;
    const end = Math.min(child.info.gateEnd, net.gateCount);
    const map = new Map<number, GatePlacement>();
    for (const p of placements) map.set(p.gate, p);
    const sx = (x: number): number => rect.x + ((x - child.rect.x) / Math.max(1, child.rect.w)) * rect.w;
    const sy = (y: number): number => rect.y + ((y - child.rect.y) / Math.max(1, child.rect.h)) * rect.h;
    const sw = (w: number): number => (w / Math.max(1, child.rect.w)) * rect.w;
    const sh = (h: number): number => (h / Math.max(1, child.rect.h)) * rect.h;
    const highWires = new Path2D();
    const lowWires = new Path2D();
    for (const p of placements) {
      const a = net.gateA(p.gate);
      const b = net.gateB(p.gate);
      for (const input of [
        { wire: a, point: p.inA },
        { wire: b, point: p.inB },
      ]) {
        const driver = net.driver[input.wire] ?? -1;
        if (driver < start || driver >= end) continue;
        const from = map.get(driver);
        if (!from) continue;
        const path = net.read(input.wire) ? highWires : lowWires;
        path.moveTo(sx(from.out.x), sy(from.out.y));
        path.lineTo(sx(input.point.x), sy(input.point.y));
      }
    }
    const highGates = new Path2D();
    const lowGates = new Path2D();
    for (const p of placements) {
      const x = sx(p.rect.x);
      const y = sy(p.rect.y);
      const w = Math.max(0.55 / this.zoom, sw(p.rect.w));
      const h = Math.max(0.55 / this.zoom, sh(p.rect.h));
      const path = net.read(net.gateOut(p.gate)) ? highGates : lowGates;
      path.moveTo(x, y);
      path.lineTo(x + w * 0.55, y);
      path.quadraticCurveTo(x + w * 1.45, y + h / 2, x + w * 0.55, y + h);
      path.lineTo(x, y + h);
      path.closePath();
    }
    const ctx = this.ctx;
    const p = this.palette;
    ctx.save();
    ctx.lineWidth = 0.55 / this.zoom;
    ctx.strokeStyle = p.high;
    ctx.globalAlpha = 0.62;
    ctx.stroke(highWires);
    ctx.strokeStyle = p.low;
    ctx.globalAlpha = 0.3;
    ctx.stroke(lowWires);
    ctx.fillStyle = p.high;
    ctx.globalAlpha = 0.9;
    ctx.fill(highGates);
    ctx.fillStyle = p.ink2;
    ctx.globalAlpha = 0.42;
    ctx.fill(lowGates);
    ctx.restore();
  }

  private drawSummary(node: SceneNode): void {
    const p = this.palette;
    const ctx = this.ctx;
    const r = node.rect;
    const lw = 1 / this.zoom;
    const count = this.gateCount(node);
    const screenW = r.w * this.zoom;
    ctx.save();
    ctx.fillStyle = p.panelStrong;
    ctx.strokeStyle = p.ink2;
    ctx.lineWidth = lw;
    ctx.fillRect(r.x, r.y, r.w, r.h);
    ctx.strokeRect(r.x, r.y, r.w, r.h);
    const compact = screenW < 140;
    const label = compact ? this.shortLabel(node) : node.info.label;
    const fs = Math.min(12, Math.max(5.5, screenW * 0.075));
    const subFs = Math.min(8.5, Math.max(5, screenW * 0.038));
    const labelY = r.y + (4 + fs * 0.55) / this.zoom;
    const subY = r.y + (4 + fs + subFs * 0.6 + 3) / this.zoom;
    this.text(label.toUpperCase(), r.x + 8, labelY, fs, p.ink, 'left');
    if (!compact) {
      const sub = node.info.kind === 'memory' ? '256 B RAM  ·  16×16' : `${count.toLocaleString()} NAND gates`;
      this.text(sub, r.x + 8, subY, subFs, p.ink2, 'left');
    }
    const headerPx = 4 + fs + (compact ? 0 : subFs + 3) + 8;
    const content = {
      x: r.x + 8,
      y: r.y + headerPx / this.zoom,
      w: Math.max(1, r.w - 16),
      h: Math.max(1, r.h - headerPx / this.zoom - 8),
    };
    if (node.children.length > 0) {
      let minX = Infinity;
      let minY = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;
      for (const child of node.children) {
        minX = Math.min(minX, child.rect.x);
        minY = Math.min(minY, child.rect.y);
        maxX = Math.max(maxX, child.rect.x + child.rect.w);
        maxY = Math.max(maxY, child.rect.y + child.rect.h);
      }
      const bw = Math.max(1, maxX - minX);
      const bh = Math.max(1, maxY - minY);
      for (const child of node.children) {
        const cx = content.x + ((child.rect.x - minX) / bw) * content.w;
        const cy = content.y + ((child.rect.y - minY) / bh) * content.h;
        const cw = (child.rect.w / bw) * content.w;
        const ch = (child.rect.h / bh) * content.h;
        ctx.save();
        ctx.globalAlpha = 0.55;
        ctx.fillStyle = p.panel;
        ctx.strokeStyle = p.line;
        ctx.lineWidth = 0.7 / this.zoom;
        ctx.fillRect(cx, cy, cw, ch);
        ctx.strokeRect(cx, cy, cw, ch);
        ctx.restore();
        const showLabel = cw * this.zoom > 40;
        const labelPx = showLabel ? 12 : 3;
        const inner = {
          x: cx + 2 / this.zoom,
          y: cy + labelPx / this.zoom,
          w: Math.max(1, cw - 4 / this.zoom),
          h: Math.max(1, ch - (labelPx + 3) / this.zoom),
        };
        const childCount = Math.max(0, child.info.gateEnd - child.info.gateStart);
        if (childCount > 0 && inner.w * this.zoom > 10 && inner.h * this.zoom > 8) {
          this.drawMiniCircuit(child, inner);
        }
        if (showLabel) {
          ctx.save();
          ctx.fillStyle = p.panel;
          ctx.fillRect(cx + 2 / this.zoom, cy + 2 / this.zoom, Math.min(cw - 4 / this.zoom, (child.info.label.length * 4.1) / this.zoom), 10 / this.zoom);
          ctx.restore();
          this.text(child.info.label.toUpperCase(), cx + 4, cy + 7 / this.zoom, 6.2, p.ink2, 'left');
        }
      }
    } else if (node.info.id === 'memory') {
      const size = Math.max(4, Math.min(content.h, content.w * 0.44));
      const displayX = content.x + content.w - size;
      const displayY = content.y;
      const heatX = content.x;
      const heatY = content.y;
      const cell = size / 16;
      ctx.save();
      for (let y = 0; y < 16; y++) {
        for (let x = 0; x < 16; x++) {
          const byte = this.cpu.memory.ram[0x80 + y * 2 + (x >> 3)] ?? 0;
          if ((byte >> (x & 7)) & 1) {
            ctx.fillStyle = p.high;
            ctx.fillRect(displayX + x * cell, displayY + y * cell, cell, cell);
          }
        }
      }
      for (let addr = 0; addr < 256; addr++) {
        const value = this.cpu.memory.ram[addr] ?? 0;
        if (value === 0) continue;
        const x = addr & 15;
        const y = addr >> 4;
        ctx.fillStyle = p.high;
        ctx.globalAlpha = 0.08 + (value / 255) * 0.55;
        ctx.fillRect(heatX + x * cell, heatY + y * cell, cell, cell);
      }
      ctx.globalAlpha = 0.6;
      ctx.strokeStyle = p.line;
      ctx.lineWidth = 0.5 / this.zoom;
      ctx.beginPath();
      for (let i = 0; i <= 16; i++) {
        ctx.moveTo(displayX + i * cell, displayY);
        ctx.lineTo(displayX + i * cell, displayY + size);
        ctx.moveTo(displayX, displayY + i * cell);
        ctx.lineTo(displayX + size, displayY + i * cell);
        ctx.moveTo(heatX + i * cell, heatY);
        ctx.lineTo(heatX + i * cell, heatY + size);
        ctx.moveTo(heatX, heatY + i * cell);
        ctx.lineTo(heatX + size, heatY + i * cell);
      }
      ctx.stroke();
      ctx.globalAlpha = 1;
      let address = 0;
      for (let i = 0; i < 8; i++) {
        if (this.cpu.netlist.read(this.cpu.wires.memAddr[i]!)) address |= 1 << i;
      }
      const ax = heatX + (address & 15) * cell;
      const ay = heatY + (address >> 4) * cell;
      ctx.strokeStyle = p.ink;
      ctx.lineWidth = 1.6 / this.zoom;
      ctx.strokeRect(ax - 0.5 / this.zoom, ay - 0.5 / this.zoom, cell + 1 / this.zoom, cell + 1 / this.zoom);
      const gap = displayX - (heatX + size);
      if (gap * this.zoom > 30) {
        this.text(
          `addr ${address.toString(16).toUpperCase().padStart(2, '0')}`,
          heatX + size + gap / 2,
          heatY + size / 2,
          7,
          p.ink2,
          'center',
        );
      }
      ctx.restore();
    } else if (node.info.id === 'buses') {
      const addressBus = this.cpu.buses.find((b) => b.id === 'addr-bus');
      const dataBus = this.cpu.buses.find((b) => b.id === 'data-bus');
      const groups: Array<{ bus: WireBus | undefined; prefix: string; top: number; height: number }> = [
        { bus: addressBus, prefix: 'A', top: content.y, height: content.h / 2 - 2 / this.zoom },
        { bus: dataBus, prefix: 'D', top: content.y + content.h / 2 + 2 / this.zoom, height: content.h / 2 - 2 / this.zoom },
      ];
      for (const group of groups) {
        if (!group.bus) continue;
        const lanes = group.bus.wires.length;
        for (let i = 0; i < lanes; i++) {
          const value = this.cpu.netlist.read(group.bus.wires[i]!);
          const y = group.top + ((i + 0.5) / lanes) * group.height;
          if ((group.height / lanes) * this.zoom >= 6) {
            this.text(`${group.prefix}${i}`, content.x + 3, y, 5.8, p.ink2, 'left');
          }
          ctx.save();
          ctx.strokeStyle = value ? p.high : p.low;
          ctx.globalAlpha = value ? 0.9 : 0.35;
          ctx.lineWidth = (value ? 1.2 : 0.7) / this.zoom;
          ctx.beginPath();
          ctx.moveTo(content.x + 17 / this.zoom, y);
          ctx.lineTo(content.x + content.w - 8, y);
          ctx.stroke();
          ctx.restore();
        }
      }
    }
    const pins = 6;
    ctx.strokeStyle = p.line;
    ctx.beginPath();
    for (let i = 0; i < pins; i++) {
      const yy = r.y + r.h * (i + 1) / (pins + 1);
      ctx.moveTo(r.x, yy);
      ctx.lineTo(r.x - 5, yy);
      ctx.moveTo(r.x + r.w, yy);
      ctx.lineTo(r.x + r.w + 5, yy);
    }
    ctx.stroke();
    this.hoverNode.push({ rect: r, text: `${label} — ${count} gates` });
    ctx.restore();
  }

  private drawGates(node: SceneNode): void {
    const ctx = this.ctx;
    const net = this.cpu.netlist;
    const placements = this.ensureGates(node);
    const map = this.gateMap(node);
    const start = node.info.gateStart;
    const end = Math.min(node.info.gateEnd, net.gateCount);
    const lw = 1 / this.zoom;

    for (const place of placements) {
      const g = place.gate;
      const a = net.gateA(g);
      const b = net.gateB(g);
      this.drawGateInput(map, place.inA, a, net.driver[a] ?? -1, start, end);
      this.drawGateInput(map, place.inB, b, net.driver[b] ?? -1, start, end);
    }

    for (const place of placements) {
      const g = place.gate;
      const a = net.gateA(g);
      const b = net.gateB(g);
      const out = net.gateOut(g);
      const av = net.read(a);
      const bv = net.read(b);
      const ov = net.read(out);
      const x = place.rect.x;
      const y = place.rect.y;
      const w = place.rect.w;
      const h = place.rect.h;
      ctx.save();
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(x + w * 0.54, y);
      ctx.quadraticCurveTo(x + w * 1.46, y + h / 2, x + w * 0.54, y + h);
      ctx.lineTo(x, y + h);
      ctx.closePath();
      ctx.fillStyle = this.palette.gateFill;
      ctx.fill();
      ctx.strokeStyle = this.palette.ink;
      ctx.lineWidth = lw * 0.9;
      ctx.stroke();
      const br = Math.max(h * 0.14, 0.35);
      ctx.beginPath();
      ctx.arc(x + w + br, y + h / 2, br, 0, Math.PI * 2);
      ctx.fillStyle = this.palette.gateFill;
      ctx.fill();
      ctx.strokeStyle = this.palette.ink;
      ctx.stroke();
      const color = ov ? this.palette.high : this.palette.low;
      ctx.strokeStyle = color;
      ctx.lineWidth = ov ? lw * 1.2 : lw * 0.7;
      ctx.beginPath();
      ctx.moveTo(x + w + br * 2, y + h / 2);
      ctx.lineTo(x + w + br * 2 + 2, y + h / 2);
      ctx.stroke();
      ctx.restore();
      if (this.zoom > 7) {
        this.text(`#${g}`, x + w / 2, y - 1.5, 5.5, this.palette.ink2, 'center');
      }
      if (this.highlighted && this.highlighted.nodeId === node.info.id && this.highlighted.gate === g) {
        ctx.save();
        ctx.strokeStyle = this.palette.high;
        ctx.lineWidth = 1.7 / this.zoom;
        ctx.beginPath();
        ctx.arc(x + w / 2, y + h / 2, Math.max(w, h) * 1.05 + 2.5 / this.zoom, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
        this.text('NAND', x + w / 2, y - 7 / this.zoom, 8, this.palette.high, 'center');
      }
      const sr = this.worldToScreen(place.rect.x, place.rect.y);
      const er = this.worldToScreen(place.rect.x + place.rect.w, place.rect.y + place.rect.h);
      this.hoverGates.push({
        rect: { x: sr.x, y: sr.y, w: er.x - sr.x, h: er.y - sr.y },
        text: `NAND #${g}  out ${ov}  inputs ${av},${bv}`,
      });
    }
  }

  private drawGateInput(
    map: Map<number, GatePlacement>,
    input: { x: number; y: number },
    wire: number,
    driver: number,
    start: number,
    end: number,
  ): void {
    const ctx = this.ctx;
    const net = this.cpu.netlist;
    const value = net.read(wire);
    const color = value ? this.palette.high : this.palette.low;
    const lw = value ? 1.25 / this.zoom : 0.7 / this.zoom;
    ctx.save();
    ctx.strokeStyle = color;
    ctx.lineWidth = lw;
    ctx.beginPath();
    if (driver >= start && driver < end && map.has(driver)) {
      const from = map.get(driver)!.out;
      const midX = (from.x + input.x) / 2;
      ctx.moveTo(from.x, from.y);
      ctx.lineTo(midX, from.y);
      ctx.lineTo(midX, input.y);
      ctx.lineTo(input.x, input.y);
      const a = this.worldToScreen(from.x, from.y);
      const b = this.worldToScreen(input.x, input.y);
      this.hoverWires.push({ ax: a.x, ay: a.y, bx: b.x, by: b.y, text: `wire ${wire} = ${value}` });
    } else {
      ctx.moveTo(input.x - 6, input.y);
      ctx.lineTo(input.x, input.y);
    }
    ctx.stroke();
    ctx.restore();
  }

  private drawMemory(node: SceneNode): void {
    const ctx = this.ctx;
    const p = this.palette;
    const r = node.rect;
    const ram = this.cpu.memory.ram;
    ctx.save();
    const cols = 16;
    const rows = 16;
    const pad = 10;
    const cw = (r.w - pad * 2) / cols;
    const ch = (r.h - 40) / rows;
    const fs = 8;
    for (let y = 0; y < rows; y++) {
      this.text(y.toString(16).toUpperCase().padStart(2, '0'), r.x + pad - 2, r.y + 28 + y * ch + ch / 2 + fs * 0.35, fs * 0.8, p.ink2, 'right');
      for (let x = 0; x < cols; x++) {
        const addr = y * cols + x;
        const v = ram[addr] ?? 0;
        const cellX = r.x + pad + x * cw;
        const cellY = r.y + 24 + y * ch;
        ctx.strokeStyle = v === 0 ? p.line : p.ink2;
        ctx.lineWidth = (v === 0 ? 0.4 : 0.8) / this.zoom;
        ctx.strokeRect(cellX, cellY, cw, ch);
        if (v !== 0) {
          this.text(v.toString(16).toUpperCase().padStart(2, '0'), cellX + cw / 2, cellY + ch / 2 + fs * 0.35, fs, p.high, 'center');
        }
      }
    }
    ctx.restore();
  }

  private drawTopBuses(): void {
    const net = this.cpu.netlist;
    const byId = new Map<string, WireBus>();
    for (const b of this.cpu.buses) byId.set(b.id, b);
    const routes: Array<{
      id: string;
      points: Array<[number, number]>;
      label: string;
      labelAt: [number, number];
      short?: boolean;
    }> = [
      { id: 'rd-bus', points: [[700, 340], [700, 380]], label: 'rd', labelAt: [700, 360] },
      { id: 'rs-bus', points: [[1000, 340], [1000, 380]], label: 'rs', labelAt: [1000, 360] },
      { id: 'alu-bus', points: [[850, 380], [850, 340]], label: 'result', labelAt: [850, 360] },
      { id: 'addr-bus', points: [[560, 850], [600, 850]], label: 'addr', labelAt: [580, 850], short: true },
      { id: 'data-bus', points: [[600, 920], [560, 920]], label: 'data', labelAt: [580, 920], short: true },
      {
        id: 'pc-bus',
        points: [[560, 540], [580, 540], [580, 800], [600, 800]],
        label: 'pc',
        labelAt: [580, 680],
        short: true,
      },
      {
        id: 'flag-bus',
        points: [[600, 450], [580, 450], [580, 360], [300, 360], [300, 340]],
        label: 'flags',
        labelAt: [430, 360],
      },
    ];
    for (const route of routes) {
      const bus = byId.get(route.id);
      if (!bus) continue;
      this.drawBus(bus, route.points, route.label, net, route.labelAt, route.short);
    }
  }

  private drawBus(
    bus: WireBus,
    points: Array<[number, number]>,
    label: string,
    net: GateCpu['netlist'],
    labelAt: [number, number],
    short = false,
  ): void {
    const ctx = this.ctx;
    const p = this.palette;
    const n = bus.wires.length;
    const gap = 1.9 / this.zoom;
    const span = (n - 1) * gap;
    let hex = 0;
    for (let i = 0; i < n; i++) if (net.read(bus.wires[i]!)) hex |= 1 << i;
    for (let i = 0; i < n; i++) {
      const value = net.read(bus.wires[i]!);
      const offset = -span / 2 + i * gap;
      ctx.beginPath();
      for (let s = 0; s < points.length - 1; s++) {
        const a = points[s]!;
        const b = points[s + 1]!;
        const dx = b[0] - a[0];
        const dy = b[1] - a[1];
        const len = Math.hypot(dx, dy) || 1;
        const nx = -dy / len;
        const ny = dx / len;
        ctx.moveTo(a[0] + nx * offset, a[1] + ny * offset);
        ctx.lineTo(b[0] + nx * offset, b[1] + ny * offset);
      }
      ctx.strokeStyle = value ? p.high : p.low;
      ctx.globalAlpha = value ? 0.95 : 0.38;
      ctx.lineWidth = (value ? 1.15 : 0.7) / this.zoom;
      ctx.stroke();
      ctx.globalAlpha = 1;
    }
    if (this.zoom >= 0.3 && this.width >= 700) {
      const valueText = n > 8 ? hex.toString(16).toUpperCase().padStart(4, '0') : hex.toString(16).toUpperCase().padStart(2, '0');
      const text = short ? label : `${label} ${valueText}`;
      const fs = 7.2 / this.zoom;
      ctx.save();
      ctx.font = `${fs}px ui-monospace, "SFMono-Regular", Menlo, Consolas, monospace`;
      const tw = ctx.measureText(text).width;
      ctx.fillStyle = p.paper;
      ctx.globalAlpha = 0.92;
      ctx.fillRect(labelAt[0] - tw / 2 - 2 / this.zoom, labelAt[1] - fs * 1.1, tw + 4 / this.zoom, fs * 1.9);
      ctx.globalAlpha = 1;
      ctx.fillStyle = p.ink2;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(text, labelAt[0], labelAt[1] - fs * 0.15);
      ctx.restore();
    }
    for (let s = 0; s < points.length - 1; s++) {
      const a = this.worldToScreen(points[s]![0], points[s]![1]);
      const b = this.worldToScreen(points[s + 1]![0], points[s + 1]![1]);
      this.hoverBus.push({ ax: a.x, ay: a.y, bx: b.x, by: b.y, bus });
    }
  }

  private text(
    text: string,
    x: number,
    y: number,
    size: number,
    color: string,
    align: CanvasTextAlign,
  ): void {
    const ctx = this.ctx;
    const fs = size / this.zoom;
    ctx.save();
    ctx.font = `${fs}px ui-monospace, "SFMono-Regular", Menlo, Consolas, monospace`;
    ctx.fillStyle = color;
    ctx.textAlign = align;
    ctx.textBaseline = 'middle';
    ctx.fillText(text, x, y);
    ctx.restore();
  }

  private drawScale(): void {
    const ctx = this.ctx;
    const p = this.palette;
    const worldUnits = 100;
    let screen = worldUnits * this.zoom;
    let units = worldUnits;
    while (screen < 55) {
      units *= 2;
      screen = units * this.zoom;
    }
    while (screen > 140) {
      units /= 2;
      screen = units * this.zoom;
    }
    const x = 18;
    const y = this.height - 22;
    ctx.save();
    ctx.strokeStyle = p.ink2;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x + screen, y);
    ctx.moveTo(x, y - 4);
    ctx.lineTo(x, y + 4);
    ctx.moveTo(x + screen, y - 4);
    ctx.lineTo(x + screen, y + 4);
    ctx.stroke();
    ctx.fillStyle = p.ink2;
    ctx.font = '9px ui-monospace, Menlo, Consolas, monospace';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'bottom';
    ctx.fillText(`${units} u`, x + screen + 6, y + 3);
    ctx.restore();
  }

  private hoverAt(sx: number, sy: number): void {
    for (const w of this.hoverWires) {
      if (distanceToSegment(sx, sy, w.ax, w.ay, w.bx, w.by) < 5) {
        this.moveHandler?.({ x: sx, y: sy, text: w.text });
        return;
      }
    }
    for (const g of this.hoverGates) {
      if (inside(g.rect, sx, sy)) {
        this.moveHandler?.({ x: sx, y: sy, text: g.text });
        return;
      }
    }
    for (const b of this.hoverBus) {
      if (distanceToSegment(sx, sy, b.ax, b.ay, b.bx, b.by) < 7) {
        let value = 0;
        for (let i = 0; i < b.bus.wires.length; i++) {
          if (this.cpu.netlist.read(b.bus.wires[i]!)) value |= 1 << i;
        }
        this.moveHandler?.({
          x: sx,
          y: sy,
          text: `${b.bus.label} 0x${value.toString(16).toUpperCase().padStart(b.bus.wires.length > 8 ? 4 : 2, '0')} (${b.bus.wires.length} wires)`,
        });
        return;
      }
    }
    for (const n of this.hoverNode) {
      if (inside(n.rect, sx, sy)) {
        this.moveHandler?.({ x: sx, y: sy, text: n.text });
        return;
      }
    }
    this.moveHandler?.(null);
  }
}
