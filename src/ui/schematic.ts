import type { BlockInfo, GateCpu } from '../core/cpu.ts';
import { Drafter, type Drawing } from '../layout/drawing.ts';
import { DARK, LIGHT, Sheet, type Overlay, type Palette } from './painter.ts';

export type { Overlay } from './painter.ts';

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface SceneNode {
  info: BlockInfo;
  rect: Rect;
  /** World units per drawing unit. */
  scale: number;
  depth: number;
  parent: SceneNode | null;
  children: SceneNode[];
  drawing: Drawing;
  sheet: Sheet;
  gateCount: number;
}

export interface HoverInfo {
  x: number;
  y: number;
  text: string;
}

const WORLD_WIDTH = 1240;
/** Time spent per frame on refreshing cached bitmaps. */
const BITMAP_BUDGET_MS = 4;

function inside(r: Rect, x: number, y: number): boolean {
  return x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h;
}

export class Schematic {
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private readonly cpu: GateCpu;
  private readonly root: SceneNode;
  private readonly nodeById = new Map<string, SceneNode>();
  private readonly busNames = new Map<number, { label: string; bit: number; width: number }>();
  private palette: Palette = LIGHT;
  private paletteKey = 'light';
  private width = 1;
  private height = 1;
  private dpr = 1;
  private zoom = 0.5;
  private cx = 0;
  private cy = 0;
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
  private readonly reduceMotion =
    typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
  private focused: SceneNode;
  private highlighted: { node: SceneNode; gate: number } | null = null;
  private overlay: Overlay | null = null;
  private budgetEnd = 0;
  private bitmapsPending = false;
  private labels: Array<{ node: SceneNode; px: number }> = [];
  /** Rolling mean of the time spent drawing a frame. */
  frameMs = 0;
  private moveHandler: ((hover: HoverInfo | null) => void) | null = null;
  private focusHandler: ((path: SceneNode[]) => void) | null = null;

  constructor(canvas: HTMLCanvasElement, cpu: GateCpu) {
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas 2D is not available');
    this.canvas = canvas;
    this.ctx = ctx;
    this.cpu = cpu;
    const w = cpu.wires;
    const drafter = new Drafter(cpu.netlist, {
      buses: cpu.buses,
      deviceReads: new Set([
        ...w.memAddr, ...w.memDataOut, ...w.outData, ...w.pc, w.memWrite, w.memRead, w.outWrite, w.halted,
      ]),
    });
    for (const b of cpu.buses) {
      b.wires.forEach((wire, bit) => {
        if (!this.busNames.has(wire)) this.busNames.set(wire, { label: b.label, bit, width: b.wires.length });
      });
    }
    const drawing = drafter.draw(cpu.blocks);
    this.root = this.makeScene(drawing, 0, 0, WORLD_WIDTH / drawing.width, 0, null);
    this.focused = this.root;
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
    this.palette = theme === 'dark' ? DARK : LIGHT;
    this.paletteKey = theme;
    this.requestRender();
  }

  setRunning(running: boolean): void {
    this.running = running;
    if (running) this.ensureLoop();
    else this.requestRender();
  }

  /** Shows recorded values instead of the live netlist; null returns to live. */
  setOverlay(overlay: Overlay | null): void {
    this.overlay = overlay;
    this.requestRender();
  }

  requestRender(): void {
    this.dirty = true;
    this.ensureLoop();
  }

  cameraState(): { x: number; y: number; zoom: number } {
    // A link copied during a flight should open at its destination.
    if (this.animating) return { x: this.animTo.x, y: this.animTo.y, zoom: this.animTo.z };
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

  hasNode(id: string): boolean {
    return this.nodeById.has(id);
  }

  focusNode(id: string, animate = true): void {
    const node = this.nodeById.get(id);
    if (!node) return;
    this.focused = node;
    this.highlighted = null;
    this.userInteracted = true;
    this.clearHover();
    this.fitRect(node.rect, node.depth === 0 ? 26 : 44, animate && !this.reduceMotion);
    this.emitFocus();
  }

  focusGate(id: string, gateIndex = 0): void {
    let node = this.nodeById.get(id);
    while (node && node.children.length > 0) node = node.children[0];
    if (!node) return;
    const item = node.drawing.gates[Math.min(gateIndex, node.drawing.gates.length - 1)];
    if (!item) {
      this.focusNode(id);
      return;
    }
    this.focused = node;
    this.highlighted = { node, gate: item.gate };
    this.userInteracted = true;
    this.flyTo(
      node.rect.x + (item.x + 24) * node.scale,
      node.rect.y + (item.y + 12) * node.scale,
      this.clampZoom(2.6 / node.scale),
      !this.reduceMotion,
    );
    this.emitFocus();
  }

  focusParent(): void {
    if (this.focused.parent) this.focusNode(this.focused.parent.info.id);
  }

  fitAll(animate = true): void {
    this.focused = this.root;
    this.highlighted = null;
    this.clearHover();
    this.fitRect(this.root.rect, this.width < 700 ? 8 : 30, animate && !this.reduceMotion);
    this.emitFocus();
  }

  zoomBy(factor: number): void {
    this.setZoomAnchored(this.zoom * factor, this.width / 2, this.height / 2);
    this.requestRender();
  }

  private emitFocus(): void {
    this.focusHandler?.(this.focusPath());
  }

  private makeScene(
    drawing: Drawing,
    x: number,
    y: number,
    scale: number,
    depth: number,
    parent: SceneNode | null,
  ): SceneNode {
    const node: SceneNode = {
      info: drawing.info,
      rect: { x, y, w: drawing.width * scale, h: drawing.height * scale },
      scale,
      depth,
      parent,
      children: [],
      drawing,
      sheet: new Sheet(drawing),
      gateCount: Math.max(0, drawing.info.gateEnd - drawing.info.gateStart),
    };
    this.nodeById.set(drawing.info.id, node);
    for (const child of drawing.children) {
      node.children.push(
        this.makeScene(child.drawing, x + child.x * scale, y + child.y * scale, scale, depth + 1, node),
      );
    }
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
      this.fitRect(this.root.rect, this.width < 700 ? 8 : 30, false);
    } else if (!this.userInteracted && this.focused === this.root) {
      this.fitRect(this.root.rect, this.width < 700 ? 8 : 30, false);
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
      this.animating = false;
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
        // Re-anchor, so the next event adds only its own movement.
        this.pinch = { distance, cx, cy, zoom: this.zoom };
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
        if (!this.drag.moved && event.type === 'pointerup') this.clickAt(p.x, p.y);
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
    this.animating = false;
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
    if (this.running || this.animating || this.dirty || this.bitmapsPending) {
      this.render();
      this.dirty = false;
    }
    if (this.running || this.animating || this.bitmapsPending) this.raf = requestAnimationFrame(this.tick);
    else this.raf = 0;
  };

  private clickAt(sx: number, sy: number): void {
    const world = this.screenToWorld(sx, sy);
    const chain = this.chainAt(world.x, world.y);
    if (chain.length === 0) {
      if (this.focused.parent) this.focusParent();
      else this.fitAll();
      return;
    }
    const at = chain.indexOf(this.focused);
    const next = at >= 0 ? chain[at + 1] : chain[Math.min(this.focused.depth, chain.length - 1)];
    if (next) {
      this.focusNode(next.info.id);
    } else {
      this.setZoomAnchored(this.zoom * 1.8, sx, sy);
      this.requestRender();
    }
  }

  /** Blocks under a point, outermost first. */
  private chainAt(wx: number, wy: number): SceneNode[] {
    if (!inside(this.root.rect, wx, wy)) return [];
    const chain = [this.root];
    for (;;) {
      const next = chain[chain.length - 1]!.children.find((c) => inside(c.rect, wx, wy));
      if (!next) return chain;
      chain.push(next);
    }
  }

  private render(): void {
    const start = performance.now();
    const ctx = this.ctx;
    this.budgetEnd = start + BITMAP_BUDGET_MS;
    this.bitmapsPending = false;
    this.labels = [];
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.fillStyle = this.palette.paper;
    ctx.fillRect(0, 0, this.width, this.height);
    this.drawGrid();
    this.drawNode(this.root);
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    this.drawLabels();
    this.drawHighlight();
    this.frameMs = this.frameMs * 0.9 + (performance.now() - start) * 0.1;
    this.canvas.dataset.frameMs = this.frameMs.toFixed(2);
  }

  private drawNode(node: SceneNode): void {
    if (!this.rectVisible(node.rect, 10)) return;
    const ctx = this.ctx;
    const p = this.palette;
    const u = node.scale * this.zoom;
    const w = node.rect.w * this.zoom;
    const h = node.rect.h * this.zoom;
    const o = this.worldToScreen(node.rect.x, node.rect.y);
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    if (node.depth > 0) {
      ctx.fillStyle = node.depth % 2 === 1 ? p.panelStrong : p.panel;
      ctx.fillRect(o.x, o.y, w, h);
      ctx.strokeStyle = node.depth === 1 ? p.ink2 : p.line;
      ctx.lineWidth = 1;
      ctx.strokeRect(o.x, o.y, w, h);
    }
    if (w < 5) return;
    ctx.setTransform(this.dpr * u, 0, 0, this.dpr * u, this.dpr * o.x, this.dpr * o.y);
    if (node.info.kind === 'memory') this.drawMemory(node, u);
    const leaf = node.children.length === 0 && node.drawing.gates.length > 0;
    node.sheet.update(this.cpu, this.overlay);
    if (leaf && (u < 0.55 || Math.max(w, h) < 360)) {
      const key = this.paletteKey;
      if (node.sheet.needsBitmap(u, this.dpr, key)) {
        if (performance.now() < this.budgetEnd) {
          node.sheet.renderBitmap(p, u, this.dpr, key);
        } else this.bitmapsPending = true;
      }
      node.sheet.drawBitmap(ctx);
    } else {
      node.sheet.paint(ctx, p, u);
      node.sheet.texts(ctx, p, u, leaf ? 8 : Math.min(22, Math.max(12, node.drawing.header * 0.35)));
    }
    for (const child of node.children) this.drawNode(child);
    if (node.depth > 0 && w > 34) this.labels.push({ node, px: w });
  }

  /** Block titles keep a readable size and are drawn over the artwork. */
  private drawLabels(): void {
    const ctx = this.ctx;
    const p = this.palette;
    ctx.textBaseline = 'middle';
    for (const { node, px } of this.labels) {
      const header = node.drawing.header * node.scale * this.zoom;
      const title = node.info.label.toUpperCase();
      const roomy = node.depth === 1 || header >= 8;
      if (!roomy || px < title.length * 4.2) continue;
      const limit = node.depth === 1 ? 14 : 11;
      const fs = Math.max(6.5, Math.min(limit, Math.max(header * 0.5, node.depth === 1 ? 10 : 0), (px * 0.86) / (title.length * 0.62)));
      const o = this.worldToScreen(node.rect.x, node.rect.y);
      const y = o.y + Math.max(fs * 0.9, Math.min(header * 0.5, 16));
      ctx.font = `600 ${fs}px ui-monospace, "SFMono-Regular", Menlo, Consolas, monospace`;
      const tw = ctx.measureText(title).width;
      ctx.fillStyle = node.depth % 2 === 1 ? p.panelStrong : p.panel;
      ctx.globalAlpha = 0.86;
      ctx.fillRect(o.x + 2, y - fs * 0.72, tw + 8, fs * 1.44);
      ctx.globalAlpha = 1;
      ctx.fillStyle = node.depth === 1 ? p.ink : p.ink2;
      ctx.textAlign = 'left';
      ctx.fillText(title, o.x + 6, y);
      const count = node.gateCount > 0 ? `${node.gateCount.toLocaleString()} NAND` : '256 B';
      ctx.font = `${fs * 0.82}px ui-monospace, "SFMono-Regular", Menlo, Consolas, monospace`;
      if (px > tw + count.length * fs * 0.6 + 34) {
        ctx.fillStyle = p.ink2;
        ctx.textAlign = 'right';
        ctx.fillText(count, o.x + px - 6, y);
      }
    }
  }

  private drawHighlight(): void {
    if (!this.highlighted) return;
    const { node, gate } = this.highlighted;
    const item = node.drawing.gates.find((g) => g.gate === gate);
    if (!item) return;
    const at = this.worldToScreen(
      node.rect.x + (item.x + 24) * node.scale,
      node.rect.y + (item.y + 12) * node.scale,
    );
    const r = 30 * node.scale * this.zoom;
    const ctx = this.ctx;
    ctx.strokeStyle = this.palette.high;
    ctx.lineWidth = 1.7;
    ctx.beginPath();
    ctx.arc(at.x, at.y, r, 0, Math.PI * 2);
    ctx.stroke();
    ctx.font = '600 11px ui-monospace, "SFMono-Regular", Menlo, Consolas, monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = this.palette.high;
    ctx.fillText(`NAND #${gate}`, at.x, at.y - r - 10);
  }

  private drawMemory(node: SceneNode, u: number): void {
    const ctx = this.ctx;
    const p = this.palette;
    const { width } = node.drawing;
    const ram = this.cpu.memory.ram;
    const px = 1 / u;
    const side = width - 480;
    const left = 240;
    const cell = side / 16;
    const gridLines = (top: number): void => {
      ctx.strokeStyle = p.line;
      ctx.lineWidth = 0.6 * px;
      ctx.beginPath();
      for (let i = 0; i <= 16; i++) {
        ctx.moveTo(left + i * cell, top);
        ctx.lineTo(left + i * cell, top + side);
        ctx.moveTo(left, top + i * cell);
        ctx.lineTo(left + side, top + i * cell);
      }
      ctx.stroke();
    };
    const screenTop = 300;
    const heatTop = screenTop + side + 240;
    ctx.fillStyle = p.paper;
    ctx.fillRect(left, screenTop, side, side);
    ctx.fillRect(left, heatTop, side, side);
    ctx.fillStyle = p.high;
    for (let y = 0; y < 16; y++) {
      for (let x = 0; x < 16; x++) {
        const byte = ram[0x80 + y * 2 + (x >> 3)] ?? 0;
        if ((byte >> (x & 7)) & 1) ctx.fillRect(left + x * cell, screenTop + y * cell, cell, cell);
      }
    }
    gridLines(screenTop);
    const hex = cell * u > 13;
    if (hex) {
      ctx.font = `${cell * 0.5}px ui-monospace, Menlo, Consolas, monospace`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
    }
    for (let addr = 0; addr < 256; addr++) {
      const value = ram[addr] ?? 0;
      const x = left + (addr & 15) * cell;
      const y = heatTop + (addr >> 4) * cell;
      if (value !== 0) {
        ctx.globalAlpha = 0.1 + (value / 255) * 0.5;
        ctx.fillStyle = p.high;
        ctx.fillRect(x, y, cell, cell);
        ctx.globalAlpha = 1;
      }
      if (hex) {
        ctx.fillStyle = value === 0 ? p.line : p.ink;
        ctx.fillText(value.toString(16).toUpperCase().padStart(2, '0'), x + cell / 2, y + cell / 2);
      }
    }
    gridLines(heatTop);
    const mark = (wires: readonly number[], color: string, inset: number): void => {
      const a = this.busValue(wires);
      ctx.strokeStyle = color;
      ctx.lineWidth = 2 * px;
      ctx.strokeRect(
        left + (a & 15) * cell + inset * px,
        heatTop + (a >> 4) * cell + inset * px,
        cell - inset * 2 * px,
        cell - inset * 2 * px,
      );
    };
    mark(this.cpu.wires.sp, p.path, 1);
    mark(this.cpu.wires.memAddr, p.ink, 0);
    if (side * u > 130) {
      ctx.font = `${10 * px}px ui-monospace, Menlo, Consolas, monospace`;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'alphabetic';
      ctx.fillStyle = p.ink2;
      ctx.fillText('16 x 16 display', left, screenTop - 4 * px);
      ctx.fillText('RAM: address (black), SP (blue)', left, heatTop - 4 * px);
    }
  }

  private busValue(wires: readonly number[]): number {
    const values = this.overlay?.values ?? this.cpu.netlist.values;
    let out = 0;
    wires.forEach((w, i) => {
      if (values[w]) out |= 1 << i;
    });
    return out;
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

  private rectVisible(r: Rect, margin: number): boolean {
    const a = this.worldToScreen(r.x, r.y);
    const b = this.worldToScreen(r.x + r.w, r.y + r.h);
    return b.x >= -margin && b.y >= -margin && a.x <= this.width + margin && a.y <= this.height + margin;
  }

  private wireName(wire: number): string {
    const name = this.busNames.get(wire);
    if (!name) return `wire ${wire}`;
    return name.width > 1 ? `${name.label}[${name.bit}]` : name.label;
  }

  private hoverAt(sx: number, sy: number): void {
    const world = this.screenToWorld(sx, sy);
    const chain = this.chainAt(world.x, world.y);
    const node = chain[chain.length - 1];
    if (!node) {
      this.moveHandler?.(null);
      return;
    }
    const u = node.scale * this.zoom;
    const x = (world.x - node.rect.x) / node.scale;
    const y = (world.y - node.rect.y) / node.scale;
    const net = this.cpu.netlist;
    const values = this.overlay?.values ?? net.values;
    let text = node.depth === 0 ? '' : `${node.info.label}${node.gateCount > 0 ? `, ${node.gateCount} gates` : ''}`;
    if (u > 0.05) {
      const hit = node.sheet.pick(x, y, 6 / u);
      if (hit.gate >= 0) {
        const g = node.drawing.gates[hit.gate]!.gate;
        const a = net.gateA(g);
        const b = net.gateB(g);
        text = `NAND #${g}  level ${net.levels[g]}  ${values[a]},${values[b]} -> ${values[net.gateOut(g)]}`;
      } else if (hit.net >= 0) {
        const wires = node.drawing.nets[hit.net]!.wires;
        if (wires.length === 1) {
          text = `${this.wireName(wires[0]!)} = ${values[wires[0]!]}`;
        } else {
          const value = this.busValue(wires);
          const digits = Math.ceil(wires.length / 4);
          text = `${this.busNames.get(wires[0]!)?.label ?? 'bus'} = 0x${value.toString(16).toUpperCase().padStart(digits, '0')} (${wires.length} wires)`;
        }
      }
    }
    this.moveHandler?.(text ? { x: sx, y: sy, text } : null);
  }
}
