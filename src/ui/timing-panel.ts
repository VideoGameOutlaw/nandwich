import type { GateCpu } from '../core/cpu.ts';
import type { Wire } from '../core/gates.ts';
import { busHistory, traceClock, valuesAt, type ClockTrace } from '../core/timing.ts';
import type { Schematic } from './schematic.ts';

type PathMode = 'clock' | 'longest' | 'off';

interface Row {
  label: string;
  wires: readonly Wire[];
  digits: number;
}

interface Hooks {
  stop(): void;
  nextClock(): void;
}

const TICKS_PER_SECOND = 14;
const LABEL_W = 74;

function need<T extends HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error(`missing element #${id}`);
  return node as T;
}

/** Replays one clock of the machine and shows it on the schematic. */
export class TimingPanel {
  private readonly cpu: GateCpu;
  private readonly scene: Schematic;
  private readonly hooks: Hooks;
  private readonly panel = need<HTMLElement>('timing-panel');
  private readonly canvas = need<HTMLCanvasElement>('timing-canvas');
  private readonly stats = need<HTMLElement>('timing-stats');
  private readonly playButton = need<HTMLButtonElement>('timing-play');
  private readonly pathButton = need<HTMLButtonElement>('timing-path');
  private readonly rows: Row[];
  private trace: ClockTrace | null = null;
  private history: Array<Array<{ time: number; value: number }>> = [];
  private readonly values: Uint8Array;
  private readonly age: Uint8Array;
  private at = 0;
  private playing = false;
  private last = 0;
  private raf = 0;
  private pathMode: PathMode = 'clock';
  private readonly longest: Set<Wire>;

  constructor(cpu: GateCpu, scene: Schematic, hooks: Hooks) {
    this.cpu = cpu;
    this.scene = scene;
    this.hooks = hooks;
    const w = cpu.wires;
    this.rows = [
      { label: 'clk', wires: [w.clk], digits: 0 },
      { label: 'PC', wires: w.pc, digits: 2 },
      { label: 'instr', wires: w.instr, digits: 4 },
      { label: 'rd value', wires: w.rdVal, digits: 2 },
      { label: 'rs value', wires: w.rsVal, digits: 2 },
      { label: 'result', wires: w.aluResult, digits: 2 },
      { label: 'address', wires: w.memAddr, digits: 2 },
      { label: 'mem read', wires: w.memDataIn, digits: 2 },
      { label: 'write', wires: w.wdata, digits: 2 },
    ];
    this.values = new Uint8Array(cpu.netlist.wireCount);
    this.age = new Uint8Array(cpu.netlist.wireCount);
    this.longest = new Set(cpu.netlist.longestPath().map((g) => cpu.netlist.gateOut(g)));
    this.playButton.addEventListener('click', () => this.setPlaying(!this.playing));
    need('timing-back').addEventListener('click', () => this.nudge(-1));
    need('timing-forward').addEventListener('click', () => this.nudge(1));
    need('timing-next').addEventListener('click', () => {
      this.hooks.nextClock();
      this.setPlaying(true);
    });
    need('timing-close').addEventListener('click', () => this.close());
    this.pathButton.addEventListener('click', () => {
      this.pathMode = this.pathMode === 'clock' ? 'longest' : this.pathMode === 'longest' ? 'off' : 'clock';
      this.show();
    });
    const seek = (event: PointerEvent): void => {
      if (!this.trace) return;
      const r = this.canvas.getBoundingClientRect();
      const t = ((event.clientX - r.left - LABEL_W) / Math.max(1, r.width - LABEL_W - 8)) * this.trace.end;
      this.setPlaying(false);
      this.seek(Math.round(t));
    };
    this.canvas.addEventListener('pointerdown', (event) => {
      this.canvas.setPointerCapture(event.pointerId);
      seek(event);
    });
    this.canvas.addEventListener('pointermove', (event) => {
      if (event.buttons !== 0) seek(event);
    });
    this.canvas.addEventListener('keydown', (event) => {
      if (event.key === 'ArrowLeft') this.nudge(-1);
      else if (event.key === 'ArrowRight') this.nudge(1);
      else if (event.key === 'Home') this.seek(0);
      else if (event.key === 'End') this.seek(this.trace?.end ?? 0);
      else return;
      event.preventDefault();
      event.stopPropagation();
    });
    new ResizeObserver(() => this.draw()).observe(this.canvas);
  }

  get isOpen(): boolean {
    return !this.panel.hidden;
  }

  toggle(): void {
    if (this.isOpen) this.close();
    else this.open();
  }

  open(): void {
    this.hooks.stop();
    this.panel.hidden = false;
    document.body.classList.add('timing-open');
    this.refresh();
    this.setPlaying(true);
  }

  close(): void {
    if (!this.isOpen) return;
    this.setPlaying(false);
    this.panel.hidden = true;
    document.body.classList.remove('timing-open');
    this.trace = null;
    this.scene.setOverlay(null);
  }

  /** Traces the clock the machine is about to execute. */
  refresh(): void {
    if (!this.isOpen) return;
    this.trace = traceClock(this.cpu);
    this.history = this.rows.map((row) => busHistory(this.trace!, row.wires));
    this.at = 0;
    this.show();
  }

  private nudge(by: number): void {
    this.setPlaying(false);
    this.seek(this.at + by);
  }

  private seek(at: number): void {
    if (!this.trace) return;
    this.at = Math.max(0, Math.min(this.trace.end, at));
    this.show();
  }

  private setPlaying(next: boolean): void {
    this.playing = next && this.trace !== null;
    if (this.playing && this.trace && this.at >= this.trace.end) this.at = 0;
    this.playButton.textContent = this.playing ? 'pause' : 'play';
    this.last = performance.now();
    if (this.playing && this.raf === 0) this.raf = requestAnimationFrame(this.tick);
  }

  private tick = (now: number): void => {
    this.raf = 0;
    if (!this.playing || !this.trace) return;
    const before = Math.floor(this.at);
    this.at = Math.min(this.trace.end, this.at + ((now - this.last) / 1000) * TICKS_PER_SECOND);
    this.last = now;
    if (Math.floor(this.at) !== before) this.show();
    if (this.at >= this.trace.end) this.setPlaying(false);
    else this.raf = requestAnimationFrame(this.tick);
  };

  private show(): void {
    const { trace } = this;
    if (!trace) return;
    valuesAt(trace, this.at, this.values, this.age);
    const path =
      this.pathMode === 'off'
        ? null
        : this.pathMode === 'longest'
          ? this.longest
          : new Set(trace.criticalEvents.map((k) => trace.wire[k]!));
    this.scene.setOverlay({ values: this.values, age: this.age, path });
    this.pathButton.textContent =
      this.pathMode === 'clock' ? 'path: this clock' : this.pathMode === 'longest' ? 'path: longest' : 'path: off';
    const t = Math.floor(this.at);
    this.stats.textContent =
      trace.time.length === 0
        ? 'halted: nothing switches'
        : `delay ${t} of ${trace.end} · settles at ${trace.settleAt} · ${trace.time.length.toLocaleString()} switches · ${trace.glitches.length} wires glitch`;
    this.draw();
  }

  private draw(): void {
    const { trace, canvas } = this;
    const box = canvas.getBoundingClientRect();
    if (!trace || box.width < 20) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = Math.round(box.width * dpr);
    canvas.height = Math.round(box.height * dpr);
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const css = getComputedStyle(document.documentElement);
    const color = (name: string): string => css.getPropertyValue(name).trim();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, box.width, box.height);
    const plot = box.width - LABEL_W - 8;
    const x = (t: number): number => LABEL_W + (t / trace.end) * plot;
    const histH = 24;
    const rowH = (box.height - histH - 14) / this.rows.length;
    ctx.font = `${Math.min(10, rowH * 0.72)}px ui-monospace, Menlo, Consolas, monospace`;
    ctx.textBaseline = 'middle';

    // Switches per delay, with those after the result was needed in amber.
    const perTick = new Int32Array(trace.end + 1);
    for (const t of trace.time) perTick[t] = perTick[t]! + 1;
    const peak = Math.max(1, ...perTick);
    ctx.fillStyle = color('--ink-2');
    ctx.textAlign = 'left';
    ctx.fillText('switches', 6, histH / 2 + 2);
    ctx.fillStyle = color('--hot');
    const w = Math.max(1, plot / trace.end - 1);
    for (let t = 0; t <= trace.end; t++) {
      const h = (perTick[t]! / peak) * (histH - 4);
      ctx.fillRect(x(t), histH - h, w, h);
    }

    this.rows.forEach((row, i) => {
      const top = histH + 6 + i * rowH;
      const y0 = top + 2;
      const y1 = top + rowH - 3;
      const mid = (y0 + y1) / 2;
      ctx.fillStyle = color('--ink-2');
      ctx.textAlign = 'left';
      ctx.fillText(row.label, 6, mid);
      const steps = this.history[i]!;
      ctx.lineWidth = 1;
      steps.forEach((step, k) => {
        const a = x(step.time);
        const b = x(steps[k + 1]?.time ?? trace.end);
        if (row.digits === 0) {
          ctx.strokeStyle = step.value ? color('--high') : color('--low');
          const y = step.value ? y0 : y1;
          ctx.beginPath();
          ctx.moveTo(a, steps[k - 1] ? (steps[k - 1]!.value ? y0 : y1) : y);
          ctx.lineTo(a, y);
          ctx.lineTo(b, y);
          ctx.stroke();
          return;
        }
        // A value that lasts a few delays is a glitch in passing: fill it.
        const brief = (steps[k + 1]?.time ?? trace.end) - step.time <= 3 && k < steps.length - 1;
        const cut = Math.min(3, (b - a) / 2);
        ctx.beginPath();
        ctx.moveTo(a, mid);
        ctx.lineTo(a + cut, y0);
        ctx.lineTo(b - cut, y0);
        ctx.lineTo(b, mid);
        ctx.lineTo(b - cut, y1);
        ctx.lineTo(a + cut, y1);
        ctx.closePath();
        if (brief) {
          ctx.fillStyle = color('--hot');
          ctx.globalAlpha = 0.75;
          ctx.fill();
          ctx.globalAlpha = 1;
        }
        ctx.strokeStyle = brief ? color('--hot') : color('--ink-2');
        ctx.stroke();
        const text = step.value.toString(16).toUpperCase().padStart(row.digits, '0');
        if (b - a > text.length * 6.5 + 6) {
          ctx.fillStyle = color('--ink');
          ctx.textAlign = 'center';
          ctx.fillText(text, (a + b) / 2, mid);
        }
      });
    });

    const line = (t: number, style: string, dash: number[]): void => {
      ctx.strokeStyle = style;
      ctx.setLineDash(dash);
      ctx.beginPath();
      ctx.moveTo(x(t), 0);
      ctx.lineTo(x(t), box.height);
      ctx.stroke();
      ctx.setLineDash([]);
    };
    if (trace.settleAt > 0) line(trace.settleAt, color('--path'), [3, 3]);
    ctx.lineWidth = 1.5;
    line(Math.floor(this.at), color('--high'), []);
    canvas.dataset.delay = String(Math.floor(this.at));
  }
}
