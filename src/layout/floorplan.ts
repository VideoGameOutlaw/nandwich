import type { BlockInfo } from '../core/datapath.ts';
import type { Wire } from '../core/gates.ts';
import type { DrawnNet, DrawnText, Drawing, Port } from './drawing.ts';

const TRACK = 26;
const BUNDLE = 10;
const MARGIN = 70;
const ROW_GAP = 220;

interface Tap {
  channel: number;
  y: number;
  edge: number;
  source: boolean;
}

/**
 * The top level is a hand-chosen set of columns. Block inputs are on the left
 * and outputs on the right, so column i reads from channel i and drives
 * channel i + 1. A net takes one vertical track per channel it touches; its
 * tracks are joined by a rail above the columns.
 */
export function floorplan(
  info: BlockInfo,
  columns: Drawing[][],
  external: Array<{ label: string; wires: Wire[] }>,
): Drawing {
  const colW = columns.map((c) => Math.max(...c.map((d) => d.width)));
  type Net = { wires: Wire[]; set: Set<Wire>; taps: Tap[]; label: string; edge: boolean };
  const nets: Net[] = [];
  const everyInput = columns.flatMap((c) => c.flatMap((d) => d.ports.filter((p) => p.side === 'in')));
  const add = (label: string, wires: Wire[], edge: boolean): void => {
    const used = wires.filter((w) => everyInput.some((p) => p.wires.includes(w)));
    if (used.length > 0) nets.push({ wires, set: new Set(used), taps: [], label, edge });
  };
  for (const e of external) add(e.label, e.wires, true);
  for (const c of columns) for (const d of c) for (const p of d.ports) if (p.side === 'out') add(p.label, p.wires, false);

  // Vertical positions first; rails need the net count only.
  const rails = nets.length;
  const top = 320 + rails * BUNDLE + 120;
  const tallest = Math.max(...columns.map((c) => c.reduce((h, d) => h + d.height, 0) + ROW_GAP * (c.length - 1)));
  const y0 = columns.map((c) => {
    const h = c.reduce((sum, d) => sum + d.height, 0);
    const gap = c.length > 1 ? (tallest - h) / (c.length - 1) : 0;
    let y = top;
    return c.map((d) => {
      const at = y;
      y += d.height + Math.min(gap, 700);
      return at;
    });
  });
  columns.forEach((c, i) =>
    c.forEach((d, j) => {
      for (const p of d.ports) {
        for (const net of nets) {
          const mine = p.side === 'in' ? p.wires.some((w) => net.set.has(w)) : p.wires === net.wires;
          if (!mine) continue;
          const source = p.side === 'out';
          net.taps.push({ channel: source ? i + 1 : i, y: y0[i]![j]! + p.y, edge: p.side === 'in' ? -1 : 1, source });
        }
      }
    }),
  );
  // Short nets stay near the blocks: pack tracks channel by channel.
  const count = new Array<number>(columns.length + 1).fill(0);
  const track = new Map<Net, Map<number, number>>();
  const spans: Array<Array<Array<[number, number]>>> = count.map(() => []);
  const railOf = new Map<Net, number>();
  let rail = 0;
  for (const net of nets) {
    const used = [...new Set(net.taps.map((t) => t.channel))];
    if (net.edge && !used.includes(0)) used.push(0);
    if (used.length > 1 || net.edge) railOf.set(net, 320 + rail++ * BUNDLE);
    const mine = new Map<number, number>();
    for (const ch of used) {
      const ys = net.taps.filter((t) => t.channel === ch).map((t) => t.y);
      if (railOf.has(net)) ys.push(railOf.get(net)!);
      const lo = Math.min(...ys) - 8;
      const hi = Math.max(...ys) + 8;
      let t = 0;
      while (spans[ch]![t]?.some(([a, b]) => lo < b && a < hi)) t++;
      (spans[ch]![t] ??= []).push([lo, hi]);
      mine.set(ch, t);
      count[ch] = Math.max(count[ch]!, t + 1);
    }
    track.set(net, mine);
  }
  const channelX: number[] = [];
  const colX: number[] = [];
  let x = 260;
  for (let ch = 0; ch <= columns.length; ch++) {
    channelX.push(x + MARGIN);
    x += MARGIN * 2 + count[ch]! * TRACK;
    if (ch < columns.length) {
      colX.push(x);
      x += colW[ch]!;
    }
  }
  const width = x + 60;
  const height = top + tallest + 120;

  const drawn: DrawnNet[] = [];
  const texts: DrawnText[] = [];
  const ports: Port[] = [];
  for (const net of nets) {
    const segments: number[] = [];
    const dots: number[] = [];
    const mine = track.get(net)!;
    const railY = railOf.get(net);
    const xs: number[] = [];
    for (const [ch, t] of mine) {
      const tx = channelX[ch]! + t * TRACK;
      const ys: number[] = [];
      for (const tap of net.taps) {
        if (tap.channel !== ch) continue;
        ys.push(tap.y);
        const col = tap.source ? ch - 1 : ch;
        const edgeX = tap.source ? colX[col]! : colX[col]!;
        const d = columns[col]!.find((dd, j) => tap.y >= y0[col]![j]! && tap.y <= y0[col]![j]! + dd.height)!;
        segments.push(tx, tap.y, tap.source ? edgeX + d.width : edgeX, tap.y);
      }
      if (railY !== undefined) {
        ys.push(railY);
        xs.push(tx);
      }
      const lo = Math.min(...ys);
      const hi = Math.max(...ys);
      if (hi > lo) segments.push(tx, lo, tx, hi);
      for (const y of ys) if (y > lo && y < hi) dots.push(tx, y);
    }
    if (railY !== undefined) {
      if (net.edge) {
        xs.push(0);
        texts.push({ text: net.label, x: 20, y: railY - 12, align: 'left' });
        ports.push({ side: 'in', label: net.label, wires: net.wires, x: 0, y: railY });
      }
      const lo = Math.min(...xs);
      const hi = Math.max(...xs);
      segments.push(lo, railY, hi, railY);
      for (const px of xs) if (px > lo && px < hi) dots.push(px, railY);
    }
    drawn.push({ wires: net.wires, segments: Float32Array.from(segments), dots: Float32Array.from(dots) });
  }
  return {
    info, width, height, header: 320, nets: drawn, gates: [], texts, ports,
    children: columns.flatMap((c, i) => c.map((drawing, j) => ({ drawing, x: colX[i]!, y: y0[i]![j]! }))),
    crossings: 0, layers: 0,
  };
}
