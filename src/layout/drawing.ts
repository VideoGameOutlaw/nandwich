import type { BlockInfo, WireBus } from '../core/datapath.ts';
import type { Netlist, Wire } from '../core/gates.ts';
import { floorplan } from './floorplan.ts';
import { fitRow, layoutLayered, type NetSpec, type NodeSpec, type PortSpec } from './layered.ts';

/** A named connection on the edge of a block, carrying one or more wires. */
export interface Port {
  side: 'in' | 'out';
  label: string;
  wires: Wire[];
  x: number;
  y: number;
}

export interface DrawnNet {
  wires: Wire[];
  /** x1, y1, x2, y2 per segment. */
  segments: Float32Array;
  dots: Float32Array;
}

export interface DrawnGate {
  gate: number;
  x: number;
  y: number;
  /** Both inputs on the same wire: the NAND is used as an inverter. */
  tied: boolean;
}

export interface DrawnText {
  text: string;
  x: number;
  y: number;
  align: 'left' | 'right';
}

export interface Drawing {
  info: BlockInfo;
  width: number;
  height: number;
  header: number;
  nets: DrawnNet[];
  gates: DrawnGate[];
  texts: DrawnText[];
  ports: Port[];
  children: Array<{ drawing: Drawing; x: number; y: number }>;
  crossings: number;
  layers: number;
}

export const GATE_W = 26;
export const GATE_H = 24;
export const PIN = 8;
/** Pin stub, body, bubble and output stub. */
export const GATE_SPAN = PIN + GATE_W + 6 + PIN;
const LATCH_GAP = 32;

export interface NameTable {
  buses: readonly WireBus[];
  /** Wires read by the device models, which no gate consumes. */
  deviceReads: ReadonlySet<Wire>;
}

interface Name {
  key: string;
  label: string;
  bit: number;
  width: number;
}

export class Drafter {
  private readonly net: Netlist;
  private readonly names = new Map<Wire, Name>();
  private readonly device: ReadonlySet<Wire>;
  private readonly cache = new Map<string, Drawing>();

  constructor(net: Netlist, table: NameTable) {
    this.net = net;
    this.device = table.deviceReads;
    for (const b of table.buses) {
      b.wires.forEach((wire, bit) => {
        if (!this.names.has(wire)) {
          this.names.set(wire, { key: b.id, label: b.label, bit, width: b.wires.length });
        }
      });
    }
  }

  draw(info: BlockInfo): Drawing {
    const hit = this.cache.get(info.id);
    if (hit) return hit;
    const drawing =
      info.kind === 'gates'
        ? this.leaf(info)
        : info.kind === 'memory'
          ? this.memory(info)
          : info.columns !== undefined
            ? this.grid(info, info.columns)
            : info.id === 'cpu'
              ? this.root(info)
              : this.flow(info);
    this.cache.set(info.id, drawing);
    return drawing;
  }

  private nameOf(wire: Wire, block: BlockInfo): Name {
    for (const b of block.inputs) {
      const bit = b.wires.indexOf(wire);
      if (bit >= 0) return { key: b.id, label: b.label, bit, width: b.wires.length };
    }
    return this.names.get(wire) ?? { key: `w${wire}`, label: `n${wire}`, bit: 0, width: 1 };
  }

  /** Wires entering and leaving a range of gates. */
  private boundary(info: BlockInfo): { ins: Wire[]; outs: Wire[] } {
    if (info.kind === 'memory') {
      return {
        ins: info.inputs.flatMap((b) => b.wires),
        outs: info.outputs.flatMap((b) => b.wires),
      };
    }
    const { net } = this;
    const ins = new Set<Wire>();
    const outs = new Set<Wire>();
    const inside = (g: number): boolean => g >= info.gateStart && g < info.gateEnd;
    for (let g = info.gateStart; g < info.gateEnd; g++) {
      for (const w of [net.gateA(g), net.gateB(g)]) {
        if (!inside(net.driver[w]!) && !net.constants.has(w)) ins.add(w);
      }
      const o = net.gateOut(g);
      if (this.device.has(o) || net.consumers(o).some((k) => !inside(k))) outs.add(o);
    }
    return { ins: [...ins], outs: [...outs] };
  }

  private groupByName(wires: Wire[], block: BlockInfo): Array<{ label: string; wires: Wire[]; bits: number[] }> {
    const groups = new Map<string, { label: string; list: Array<{ wire: Wire; bit: number }>; width: number }>();
    for (const wire of wires) {
      const name = this.nameOf(wire, block);
      const g = groups.get(name.key) ?? { label: name.label, list: [], width: name.width };
      g.list.push({ wire, bit: name.bit });
      groups.set(name.key, g);
    }
    return [...groups.values()].map((g) => {
      g.list.sort((a, b) => a.bit - b.bit);
      const bits = g.list.map((e) => e.bit);
      const lo = bits[0]!;
      const hi = bits[bits.length - 1]!;
      const range = g.width === 1 ? '' : lo === hi ? `[${lo}]` : `[${hi}:${lo}]`;
      return { label: g.label + range, wires: g.list.map((e) => e.wire), bits };
    });
  }

  private leaf(info: BlockInfo): Drawing {
    const { net } = this;
    const nodes: NodeSpec[] = [];
    const source = new Map<Wire, { node: number; port: number }>();
    const reads = new Map<Wire, Array<{ node: number; port: number }>>();
    const read = (wire: Wire, node: number, port: number): void => {
      const list = reads.get(wire);
      if (list) list.push({ node, port });
      else reads.set(wire, [{ node, port }]);
    };
    const { ins, outs } = this.boundary(info);
    const inGroups = this.groupByName(ins, info);
    const outGroups = this.groupByName(outs, info);
    const pinNode = new Map<Wire, number>();
    for (const g of inGroups) {
      for (const wire of g.wires) {
        pinNode.set(wire, nodes.length);
        source.set(wire, { node: nodes.length, port: 0 });
        nodes.push({ w: 0, h: 8, inputs: [], outputs: [{ x: 0, y: 4 }], side: 'left' });
      }
    }

    const states = new Set(net.flipFlops.map((ff) => ff.gate + 7));
    const owner = new Map<number, number>();
    const placed: Array<{ node: number; gates: number[]; tied: boolean[] }> = [];
    for (let g = info.gateStart; g < info.gateEnd; g++) {
      if (owner.has(g)) continue;
      const node = nodes.length;
      const a = net.gateA(g);
      const b = net.gateB(g);
      const mate = [a, b].map((w) => net.driver[w]!).find((d) => {
        if (d <= g || d >= info.gateEnd) return false;
        return net.gateA(d) === net.gateOut(g) || net.gateB(d) === net.gateOut(g);
      });
      if (mate !== undefined) {
        const set = net.driver[a] === mate ? b : a;
        const ma = net.gateA(mate);
        const reset = net.driver[ma] === g ? net.gateB(mate) : ma;
        const low = GATE_H + LATCH_GAP;
        const span = 14 + GATE_SPAN + 14;
        nodes.push({
          w: span,
          h: low + GATE_H,
          inputs: [{ x: 14, y: 8 }, { x: 14, y: low + 16 }],
          outputs: [{ x: span, y: 12 }, { x: span, y: low + 12 }],
          state: states.has(g),
        });
        read(set, node, 0);
        read(reset, node, 1);
        source.set(net.gateOut(g), { node, port: 0 });
        source.set(net.gateOut(mate), { node, port: 1 });
        owner.set(g, node);
        owner.set(mate, node);
        placed.push({ node, gates: [g, mate], tied: [false, false] });
        continue;
      }
      const tied = a === b;
      const inputs: PortSpec[] = tied ? [{ x: 0, y: 12 }] : [{ x: 0, y: 8 }, { x: 0, y: 16 }];
      nodes.push({ w: GATE_SPAN, h: GATE_H, inputs, outputs: [{ x: GATE_SPAN, y: 12 }], swappable: !tied });
      read(a, node, 0);
      if (!tied) read(b, node, 1);
      source.set(net.gateOut(g), { node, port: 0 });
      owner.set(g, node);
      placed.push({ node, gates: [g], tied: [tied] });
    }
    const outNode = new Map<Wire, number>();
    for (const g of outGroups) {
      for (const wire of g.wires) {
        outNode.set(wire, nodes.length);
        read(wire, nodes.length, 0);
        nodes.push({ w: 0, h: 8, inputs: [{ x: 0, y: 4 }], outputs: [], side: 'right' });
      }
    }

    const nets: NetSpec[] = [];
    const netWires: Wire[] = [];
    const texts: DrawnText[] = [];
    const constantPins: Array<{ node: number; port: number; value: number }> = [];
    for (const [wire, sinks] of reads) {
      const from = source.get(wire);
      if (!from) {
        const value = net.constants.get(wire);
        for (const s of sinks) constantPins.push({ ...s, value: value ?? 0 });
        continue;
      }
      nets.push({ source: from, sinks });
      netWires.push(wire);
    }
    const r = layoutLayered(nodes, nets, { nodeGap: 16, track: 7, channelMargin: 4 });

    const header = 30;
    const left = this.edge(inGroups, (w) => r.y[pinNode.get(w)!]! + 4, 'in');
    const right = this.edge(outGroups, (w) => r.y[outNode.get(w)!]! + 4, 'out');
    const top = header + Math.max(0, -Math.min(left.top, right.top, 0));
    const width = Math.max(left.width + r.width + right.width, 120);
    const height = top + Math.max(r.height, left.bottom, right.bottom) + 14;
    const ox = left.width;
    const shift = (list: number[], dx: number): Float32Array =>
      Float32Array.from(list, (v, i) => v + (i % 2 === 0 ? dx : top));

    const drawn: DrawnNet[] = nets.map((_, i) => ({
      wires: [netWires[i]!],
      segments: shift(r.segments[i]!, ox),
      dots: shift(r.dots[i]!, ox),
    }));
    const gates: DrawnGate[] = [];
    // Wires end at the node edge; stubs carry them to the gate body.
    const stub = (wire: Wire, x1: number, x2: number, y: number): void => {
      drawn.push({ wires: [wire], segments: Float32Array.from([x1, y, x2, y]), dots: new Float32Array() });
    };
    for (const p of placed) {
      const x = ox + r.x[p.node]!;
      const y = top + r.y[p.node]!;
      if (p.gates.length === 1) {
        const g = p.gates[0]!;
        gates.push({ gate: g, x, y, tied: p.tied[0]! });
        stub(net.gateOut(g), x + GATE_SPAN - PIN, x + GATE_SPAN, y + 12);
        if (p.tied[0]) {
          drawn.push({
            wires: [net.gateA(g)],
            segments: Float32Array.from([
              x, y + 12, x + 3, y + 12,
              x + 3, y + 8, x + 3, y + 16,
              x + 3, y + 8, x + PIN, y + 8,
              x + 3, y + 16, x + PIN, y + 16,
            ]),
            dots: Float32Array.from([x + 3, y + 12]),
          });
        } else {
          const swap = r.swapped[p.node] === 1;
          stub(net.gateA(g), x, x + PIN, y + (swap ? 16 : 8));
          stub(net.gateB(g), x, x + PIN, y + (swap ? 8 : 16));
        }
        continue;
      }
      const low = GATE_H + LATCH_GAP;
      gates.push({ gate: p.gates[0]!, x: x + 14, y, tied: false });
      gates.push({ gate: p.gates[1]!, x: x + 14, y: y + low, tied: false });
      const end = x + 14 + GATE_SPAN;
      const pinWire = (g: number, mate: number): Wire =>
        net.driver[net.gateA(g)] === mate ? net.gateB(g) : net.gateA(g);
      stub(pinWire(p.gates[0]!, p.gates[1]!), x + 14, x + 14 + PIN, y + 8);
      stub(pinWire(p.gates[1]!, p.gates[0]!), x + 14, x + 14 + PIN, y + low + 16);
      const cross = (gate: number, outY: number, railY: number, railX: number, inY: number, riser: number): void => {
        drawn.push({
          wires: [net.gateOut(gate)],
          segments: Float32Array.from([
            end - PIN, y + outY, end + 14, y + outY,
            riser, y + outY, riser, y + railY,
            railX, y + railY, riser, y + railY,
            railX, y + railY, railX, y + inY,
            railX, y + inY, x + 14 + PIN, y + inY,
          ]),
          dots: Float32Array.from([riser, y + outY]),
        });
      };
      cross(p.gates[0]!, 12, GATE_H + 10, x + 4, low + 8, end + 4);
      cross(p.gates[1]!, low + 12, GATE_H + 22, x + 9, 16, end + 9);
    }
    for (const pin of constantPins) {
      const port = nodes[pin.node]!.inputs[pin.port]!;
      texts.push({
        text: String(pin.value),
        x: ox + r.x[pin.node]! + port.x - 2,
        y: top + r.y[pin.node]! + port.y,
        align: 'right',
      });
    }
    const ports: Port[] = [];
    for (const [edge, dx] of [[left, 0], [right, ox + r.width]] as const) {
      for (const n of edge.nets) {
        drawn.push({ wires: n.wires, segments: shift(n.segments, dx), dots: shift(n.dots, dx) });
      }
      for (const t of edge.texts) texts.push({ ...t, x: t.x + dx, y: t.y + top });
      for (const p of edge.ports) ports.push({ ...p, x: p.side === 'in' ? 0 : width, y: p.y + top });
    }
    // Short blocks are padded on the right; run the output wires to the edge.
    const slack = width - (left.width + r.width + right.width);
    if (slack > 0) {
      for (const p of ports) {
        if (p.side === 'out') {
          drawn.push({ wires: p.wires, segments: Float32Array.from([width - slack, p.y, width, p.y]), dots: new Float32Array() });
        }
      }
    }
    return {
      info, width, height, header, nets: drawn, gates, texts, ports, children: [],
      crossings: r.crossings, layers: r.layers,
    };
  }

  /**
   * The strip between a block edge and its pins: bus spines with one tap per
   * bit, and a named port on the edge for each bus.
   */
  private edge(
    groups: Array<{ label: string; wires: Wire[]; bits: number[] }>,
    yOf: (w: Wire) => number,
    side: 'in' | 'out',
  ): {
    width: number; top: number; bottom: number;
    nets: Array<{ wires: Wire[]; segments: number[]; dots: number[] }>;
    texts: DrawnText[];
    ports: Array<Omit<Port, 'x'>>;
  } {
    if (groups.length === 0) return { width: 16, top: 0, bottom: 0, nets: [], texts: [], ports: [] };
    const wide = groups
      .filter((g) => g.wires.length > 1)
      .map((g) => {
        const ys = g.wires.map(yOf);
        return { g, ys, min: Math.min(...ys), max: Math.max(...ys), at: 0, track: 0 };
      });
    const single = groups.filter((g) => g.wires.length === 1);
    // Labels must clear each other, so bus ports are fitted around the singles.
    const fixed = single.map((g) => yOf(g.wires[0]!));
    wide.sort((a, b) => a.min + a.max - b.min - b.max);
    const want = wide.map((w) => (w.min + w.max) / 2);
    const fitted = fitRow(want, want.map(() => 1), want.slice(1).map(() => 14));
    const taken = fixed.slice();
    wide.forEach((w, i) => {
      let y = Math.round(fitted[i]! / 4) * 4 + 2;
      for (let k = 0; k < 60 && taken.some((t) => Math.abs(t - y) < 11); k++) {
        y += 4;
      }
      taken.push(y);
      w.at = y;
    });
    const spans: Array<Array<[number, number]>> = [];
    for (const w of wide) {
      const min = Math.min(w.min, w.at) - 3;
      const max = Math.max(w.max, w.at) + 3;
      let t = 0;
      while (spans[t]?.some(([a, b]) => min < b && a < max)) t++;
      (spans[t] ??= []).push([min, max]);
      w.track = t;
    }
    const longest = Math.max(...groups.map((g) => g.label.length));
    const labelWidth = 10 + longest * 5;
    const tracks = Math.max(0, spans.length) * 9 + (spans.length > 0 ? 16 : 0);
    const width = labelWidth + tracks;
    const flip = (x: number): number => (side === 'in' ? x : width - x);
    const nets: Array<{ wires: Wire[]; segments: number[]; dots: number[] }> = [];
    const texts: DrawnText[] = [];
    const ports: Array<Omit<Port, 'x'>> = [];
    let top = 0;
    let bottom = 0;
    const label = (text: string, y: number): void => {
      texts.push({ text, x: flip(4), y: y - 5, align: side === 'in' ? 'left' : 'right' });
      top = Math.min(top, y - 10);
      bottom = Math.max(bottom, y + 4);
    };
    const line = (x1: number, y1: number, x2: number, y2: number): number[] => [flip(x1), y1, flip(x2), y2];
    for (const g of single) {
      const y = yOf(g.wires[0]!);
      nets.push({ wires: g.wires, segments: line(0, y, width, y), dots: [] });
      label(g.label, y);
      ports.push({ side, label: g.label, wires: g.wires, y });
    }
    for (const w of wide) {
      const x = labelWidth + w.track * 9 + 4;
      nets.push({
        wires: w.g.wires,
        segments: [
          ...line(0, w.at, x, w.at),
          ...line(x, Math.min(w.min, w.at), x, Math.max(w.max, w.at)),
        ],
        dots: w.at > w.min && w.at < w.max ? [flip(x), w.at] : [],
      });
      w.g.wires.forEach((wire, i) => {
        nets.push({ wires: [wire], segments: line(x, w.ys[i]!, width, w.ys[i]!), dots: [] });
        texts.push({
          text: String(w.g.bits[i]!),
          x: flip(width - 1),
          y: w.ys[i]! - 4,
          align: side === 'in' ? 'right' : 'left',
        });
      });
      label(w.g.label, w.at);
      ports.push({ side, label: w.g.label, wires: w.g.wires, y: w.at });
    }
    return { width, top, bottom, nets, texts, ports };
  }

  private memory(info: BlockInfo): Drawing {
    const ports: Port[] = [];
    const width = 2400;
    const height = 4760;
    info.inputs.forEach((b, i) => ports.push({ side: 'in', label: b.label, wires: b.wires, x: 0, y: 900 + i * 600 }));
    info.outputs.forEach((b) => ports.push({ side: 'out', label: b.label, wires: b.wires, x: width, y: 900 }));
    return {
      info, width, height, header: 60, nets: [], gates: [], texts: [], ports, children: [], crossings: 0, layers: 0,
    };
  }

  private root(info: BlockInfo): Drawing {
    const at = (id: string): Drawing => this.draw(info.children.find((c) => c.id === id)!);
    const driven = new Set(info.children.flatMap((c) => this.boundary(c).outs));
    const needed = new Set(info.children.flatMap((c) => this.boundary(c).ins));
    return floorplan(
      info,
      [
        [at('control'), at('pc'), at('stack'), at('buses')],
        [at('regfile'), at('alu')],
        [at('memory'), at('flags')],
      ],
      this.groupByName([...needed].filter((w) => !driven.has(w)), info),
    );
  }

  /** Child blocks as nodes, buses as nets: the same algorithm one level up. */
  private flow(info: BlockInfo): Drawing {
    const children = info.children.map((c) => this.draw(c));
    const { ins, outs } = this.boundary(info);
    const inGroups = this.groupByName(ins, info);
    const outGroups = this.groupByName(outs, info);
    const nodes: NodeSpec[] = [];
    const sources: Array<{ node: number; port: number; wires: Set<Wire>; list: Wire[] }> = [];
    const sinks: Array<{ node: number; port: number; wires: Set<Wire> }> = [];
    for (const g of inGroups) {
      sources.push({ node: nodes.length, port: 0, wires: new Set(g.wires), list: g.wires });
      nodes.push({ w: 10, h: 24, inputs: [], outputs: [{ x: 10, y: 12 }], side: 'left' });
    }
    const firstChild = nodes.length;
    for (const d of children) {
      const inputs = d.ports.filter((p) => p.side === 'in');
      const outputs = d.ports.filter((p) => p.side === 'out');
      const node = nodes.length;
      inputs.forEach((p, port) => sinks.push({ node, port, wires: new Set(p.wires) }));
      outputs.forEach((p, port) => sources.push({ node, port, wires: new Set(p.wires), list: p.wires }));
      nodes.push({
        w: d.width,
        h: d.height,
        inputs: inputs.map((p) => ({ x: p.x, y: p.y })),
        outputs: outputs.map((p) => ({ x: p.x, y: p.y })),
        state: d.info.id.endsWith('register') || d.info.id === 'registers' || d.info.id === 'halt',
      });
    }
    const firstOut = nodes.length;
    for (const g of outGroups) {
      sinks.push({ node: nodes.length, port: 0, wires: new Set(g.wires) });
      nodes.push({ w: 10, h: 24, inputs: [{ x: 0, y: 12 }], outputs: [], side: 'right' });
    }
    const nets: NetSpec[] = [];
    const netWires: Wire[][] = [];
    for (const s of sources) {
      const to = sinks.filter((k) => k.node !== s.node && s.list.some((w) => k.wires.has(w)));
      if (to.length === 0) continue;
      nets.push({ source: { node: s.node, port: s.port }, sinks: to, lane: 16 });
      netWires.push(s.list);
    }
    const r = layoutLayered(nodes, nets, { nodeGap: 60, track: 14, channelMargin: 14 });
    const label = (list: Array<{ label: string }>): number =>
      list.length === 0 ? 20 : 20 + Math.max(...list.map((g) => g.label.length)) * 8;
    const lw = label(inGroups);
    const rw = label(outGroups);
    const header = Math.max(44, Math.min(260, r.height * 0.065));
    const width = lw + r.width + rw;
    const height = header + r.height + 30;
    const drawn: DrawnNet[] = nets.map((_, i) => ({
      wires: netWires[i]!,
      segments: Float32Array.from(r.segments[i]!, (v, k) => v + (k % 2 === 0 ? lw : header)),
      dots: Float32Array.from(r.dots[i]!, (v, k) => v + (k % 2 === 0 ? lw : header)),
    }));
    const ports: Port[] = [];
    const texts: DrawnText[] = [];
    inGroups.forEach((g, i) => {
      const y = header + r.y[i]! + 12;
      ports.push({ side: 'in', label: g.label, wires: g.wires, x: 0, y });
      drawn.push({ wires: g.wires, segments: Float32Array.from([0, y, lw + 10, y]), dots: new Float32Array() });
      texts.push({ text: g.label, x: 6, y: y - 8, align: 'left' });
    });
    outGroups.forEach((g, i) => {
      const y = header + r.y[firstOut + i]! + 12;
      ports.push({ side: 'out', label: g.label, wires: g.wires, x: width, y });
      drawn.push({
        wires: g.wires,
        segments: Float32Array.from([lw + r.x[firstOut + i]!, y, width, y]),
        dots: new Float32Array(),
      });
      texts.push({ text: g.label, x: width - 6, y: y - 8, align: 'right' });
    });
    return {
      info, width, height, header, nets: drawn, gates: [], texts, ports,
      children: children.map((drawing, i) => ({
        drawing,
        x: lw + r.x[firstChild + i]!,
        y: header + r.y[firstChild + i]!,
      })),
      crossings: r.crossings, layers: r.layers,
    };
  }

  /** Arrays of cells: shared buses run along rails and drop into gutters. */
  private grid(info: BlockInfo, columns: number): Drawing {
    const cells = info.children.map((c) => this.draw(c));
    const { ins, outs } = this.boundary(info);
    const inGroups = this.groupByName(ins, info);
    const outGroups = this.groupByName(outs, info);
    const rows = Math.ceil(cells.length / columns);
    const rail = 16;
    const header = 34 + inGroups.length * rail + 14;
    const labelW = 20 + Math.max(0, ...inGroups.map((g) => g.label.length)) * 8;
    const outW = 20 + Math.max(0, ...outGroups.map((g) => g.label.length)) * 8;
    const inGutter = inGroups.length * 9 + 22;
    const outGutter = outGroups.length * 9 + 22;
    const colW: number[] = [];
    const rowH: number[] = [];
    cells.forEach((d, i) => {
      const c = i % columns;
      const r = Math.floor(i / columns);
      colW[c] = Math.max(colW[c] ?? 0, d.width);
      rowH[r] = Math.max(rowH[r] ?? 0, d.height);
    });
    const colX: number[] = [];
    let cx = labelW;
    for (let c = 0; c < columns; c++) {
      cx += inGutter;
      colX.push(cx);
      cx += colW[c]! + outGutter;
    }
    const rowY: number[] = [];
    let cy = header;
    for (let r = 0; r < rows; r++) {
      rowY.push(cy);
      cy += rowH[r]! + 28;
    }
    const width = cx + outW;
    const height = cy + outGroups.length * rail + 10;
    const nets: DrawnNet[] = [];
    const texts: DrawnText[] = [];
    const ports: Port[] = [];
    const children = cells.map((drawing, i) => ({
      drawing,
      x: colX[i % columns]!,
      y: rowY[Math.floor(i / columns)]!,
    }));
    inGroups.forEach((g, k) => {
      const railY = 34 + k * rail + 10;
      const set = new Set(g.wires);
      const segments: number[] = [];
      const dots: number[] = [];
      let far = 0;
      const drops: number[] = [];
      for (let c = 0; c < columns; c++) {
        const tx = colX[c]! - 12 - k * 9;
        const taps: number[] = [];
        children.forEach((child, i) => {
          if (i % columns !== c) return;
          for (const p of child.drawing.ports) {
            if (p.side === 'in' && p.wires.some((w) => set.has(w))) {
              taps.push(child.y + p.y);
              segments.push(tx, child.y + p.y, child.x, child.y + p.y);
            }
          }
        });
        if (taps.length === 0) continue;
        const low = Math.max(...taps);
        segments.push(tx, railY, tx, low);
        for (const y of taps) if (y < low) dots.push(tx, y);
        drops.push(tx);
        far = tx;
      }
      for (const tx of drops) if (tx < far) dots.push(tx, railY);
      segments.push(0, railY, far, railY);
      nets.push({ wires: g.wires, segments: Float32Array.from(segments), dots: Float32Array.from(dots) });
      texts.push({ text: g.label, x: 6, y: railY - 7, align: 'left' });
      ports.push({ side: 'in', label: g.label, wires: g.wires, x: 0, y: railY });
    });
    outGroups.forEach((g, k) => {
      const railY = cy + k * rail;
      const set = new Set(g.wires);
      const segments: number[] = [];
      const dots: number[] = [];
      const drops: number[] = [];
      children.forEach((child, i) => {
        const c = i % columns;
        for (const p of child.drawing.ports) {
          if (p.side !== 'out' || !p.wires.some((w) => set.has(w))) continue;
          const tx = colX[c]! + colW[c]! + 10 + k * 9;
          segments.push(child.x + child.drawing.width, child.y + p.y, tx, child.y + p.y, tx, child.y + p.y, tx, railY);
          if (Math.floor(i / columns) > 0 && i >= columns) dots.push(tx, child.y + p.y);
          if (!drops.includes(tx)) drops.push(tx);
        }
      });
      const first = Math.min(...drops);
      for (const tx of drops) if (tx > first) dots.push(tx, railY);
      segments.push(first, railY, width, railY);
      nets.push({ wires: g.wires, segments: Float32Array.from(segments), dots: Float32Array.from(dots) });
      texts.push({ text: g.label, x: width - 6, y: railY - 7, align: 'right' });
      ports.push({ side: 'out', label: g.label, wires: g.wires, x: width, y: railY });
    });
    return { info, width, height, header, nets, gates: [], texts, ports, children, crossings: 0, layers: 0 };
  }
}
