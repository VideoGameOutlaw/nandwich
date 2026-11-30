/**
 * Layered (Sugiyama) layout with orthogonal routing.
 *
 *   1. cycles are broken, preferring wires that leave a flip-flop;
 *   2. nodes are layered by longest path, then pulled towards their readers;
 *   3. every net gets one dummy per layer it crosses, so branches share a trunk;
 *   4. crossings are reduced with barycentre sweeps, keeping the best order;
 *   5. y coordinates are the least-squares fit to the neighbours under the
 *      separation constraints, solved exactly by pool-adjacent-violators;
 *   6. the gap between two layers is a routing channel, and each net takes
 *      one vertical track in it by the left-edge algorithm.
 */

export interface PortSpec {
  x: number;
  y: number;
}

export interface NodeSpec {
  w: number;
  h: number;
  inputs: PortSpec[];
  outputs: PortSpec[];
  /** Flip-flop outputs: feedback is cut here first. */
  state?: boolean;
  /** Port columns pinned to the left or right edge. */
  side?: 'left' | 'right';
  /** Input pins may be swapped to avoid a crossing (NAND is symmetric). */
  swappable?: boolean;
  /** Explicit column, used by hand-made floorplans. */
  layer?: number;
}

export interface NetSpec {
  source: { node: number; port: number };
  sinks: Array<{ node: number; port: number }>;
  /** Lane height a wire needs where it passes a layer. */
  lane?: number;
}

export interface LayoutResult {
  width: number;
  height: number;
  x: Float64Array;
  y: Float64Array;
  /** For swappable nodes: 1 when inputs 0 and 1 trade places. */
  swapped: Uint8Array;
  /** Per net: x1, y1, x2, y2 for every segment. */
  segments: number[][];
  /** Per net: x, y for every junction. */
  dots: number[][];
  crossings: number;
  layers: number;
}

export interface LayoutOptions {
  nodeGap: number;
  track: number;
  channelMargin: number;
  sweeps?: number;
}

interface Item {
  /** Real node index, or -1 for a dummy. */
  node: number;
  net: number;
  layer: number;
  h: number;
  y: number;
}

interface End {
  item: number;
  /** Offset of the pin from the item's y. */
  dy: number;
  /** Index into `sinks` of a swappable pin, for the pin swap step. */
  sink: number;
}

const GRID = 4;

export function layoutLayered(nodes: NodeSpec[], nets: NetSpec[], options: LayoutOptions): LayoutResult {
  const n = nodes.length;
  const feedback = findFeedback(nodes, nets);
  const layer = assignLayers(nodes, nets, feedback);
  let layerCount = 0;
  for (let i = 0; i < n; i++) layerCount = Math.max(layerCount, layer[i]! + 1);

  const items: Item[] = nodes.map((node, i) => ({ node: i, net: -1, layer: layer[i]!, h: node.h, y: 0 }));
  const rows: number[][] = Array.from({ length: layerCount }, () => []);
  for (let i = 0; i < n; i++) rows[layer[i]!]!.push(i);

  // channel k lies left of layer k. Each net has left and right ends there.
  const channels: Array<Map<number, { left: End[]; right: End[] }>> = Array.from(
    { length: layerCount + 1 },
    () => new Map(),
  );
  const endsAt = (channel: number, net: number): { left: End[]; right: End[] } => {
    const map = channels[channel]!;
    let ends = map.get(net);
    if (!ends) {
      ends = { left: [], right: [] };
      map.set(net, ends);
    }
    return ends;
  };
  nets.forEach((net, k) => {
    const s = layer[net.source.node]!;
    const out = nodes[net.source.node]!.outputs[net.source.port]!;
    const sourceEnd: End = { item: net.source.node, dy: out.y, sink: -1 };
    let first = s;
    let last = s;
    net.sinks.forEach((sink) => {
      const t = layer[sink.node]!;
      first = Math.min(first, t - 1);
      last = Math.max(last, t - 1);
    });
    endsAt(s + 1, k).left.push(sourceEnd);
    const lane = (at: number): number => {
      items.push({ node: -1, net: k, layer: at, h: net.lane ?? GRID * 2, y: 0 });
      rows[at]!.push(items.length - 1);
      return items.length - 1;
    };
    for (let at = s + 1; at <= last; at++) {
      const id = lane(at);
      endsAt(at, k).right.push({ item: id, dy: 0, sink: -1 });
      endsAt(at + 1, k).left.push({ item: id, dy: 0, sink: -1 });
    }
    for (let at = s; at > first; at--) {
      const id = lane(at);
      endsAt(at + 1, k).left.push({ item: id, dy: 0, sink: -1 });
      endsAt(at, k).right.push({ item: id, dy: 0, sink: -1 });
    }
    net.sinks.forEach((sink, i) => {
      const port = nodes[sink.node]!.inputs[sink.port]!;
      endsAt(layer[sink.node]!, k).right.push({ item: sink.node, dy: port.y, sink: i });
    });
  });

  const order = reduceCrossings(items, rows, channels, options.sweeps ?? 24);
  placeRows(items, order.rows, channels, options.nodeGap);
  const swapped = swapPins(nodes, nets, items, channels);
  placeRows(items, order.rows, channels, options.nodeGap);

  // Horizontal extent of every layer and channel.
  const layerWidth = new Float64Array(layerCount);
  for (let i = 0; i < n; i++) layerWidth[layer[i]!] = Math.max(layerWidth[layer[i]!]!, nodes[i]!.w);
  const layerX = new Float64Array(layerCount);
  const x = new Float64Array(n);
  const segments: number[][] = nets.map(() => []);
  const dots: number[][] = nets.map(() => []);
  const tracks = channels.map((channel) => assignTracks(channel, items));
  let cursor = 0;
  const channelX = new Float64Array(layerCount + 1);
  for (let k = 0; k <= layerCount; k++) {
    channelX[k] = cursor;
    const count = tracks[k]!.count;
    if (count > 0 || (k > 0 && k < layerCount)) cursor += options.channelMargin * 2 + count * options.track;
    if (k < layerCount) {
      layerX[k] = cursor;
      cursor += layerWidth[k]!;
    }
  }
  for (let i = 0; i < n; i++) {
    const node = nodes[i]!;
    const slack = layerWidth[layer[i]!]! - node.w;
    x[i] = layerX[layer[i]!]! + (node.side === 'left' ? 0 : node.side === 'right' ? slack : slack / 2);
  }

  for (let k = 0; k <= layerCount; k++) {
    for (const [netIndex, ends] of channels[k]!) {
      const track = tracks[k]!.track.get(netIndex) ?? 0;
      const tx = channelX[k]! + options.channelMargin + (track + 0.5) * options.track;
      const out = segments[netIndex]!;
      const net = nets[netIndex]!;
      const at = new Map<number, number>();
      const mark = (y: number, bit: number): void => {
        at.set(y, (at.get(y) ?? 0) | bit);
      };
      let min = Infinity;
      let max = -Infinity;
      const both: Array<{ end: End; left: boolean }> = [
        ...ends.left.map((end) => ({ end, left: true })),
        ...ends.right.map((end) => ({ end, left: false })),
      ];
      for (const { end, left } of both) {
        const item = items[end.item]!;
        const y = item.y + end.dy;
        min = Math.min(min, y);
        max = Math.max(max, y);
        mark(y, left ? 1 : 2);
        let px: number;
        if (item.node < 0) {
          px = layerX[item.layer]! + (left ? layerWidth[item.layer]! : 0);
          if (left) out.push(layerX[item.layer]!, y, px, y);
        } else if (left) {
          px = x[item.node]! + nodes[item.node]!.outputs[net.source.port]!.x;
        } else {
          px = x[item.node]! + nodes[item.node]!.inputs[net.sinks[end.sink]!.port]!.x;
        }
        if (px !== tx) out.push(Math.min(px, tx), y, Math.max(px, tx), y);
      }
      if (max > min) out.push(tx, min, tx, max);
      for (const [y, bits] of at) {
        const degree = (bits & 1) + ((bits >> 1) & 1) + (y > min ? 1 : 0) + (y < max ? 1 : 0);
        if (degree >= 3) dots[netIndex]!.push(tx, y);
      }
    }
  }

  let top = Infinity;
  let bottom = -Infinity;
  for (const item of items) {
    top = Math.min(top, item.y);
    bottom = Math.max(bottom, item.y + item.h);
  }
  if (items.length === 0) top = bottom = 0;
  const y = new Float64Array(n);
  for (let i = 0; i < n; i++) y[i] = items[i]!.y - top;
  for (const list of segments) for (let i = 1; i < list.length; i += 2) list[i] = list[i]! - top;
  for (const list of dots) for (let i = 1; i < list.length; i += 2) list[i] = list[i]! - top;
  return {
    width: cursor,
    height: bottom - top,
    x,
    y,
    swapped,
    segments,
    dots,
    crossings: order.crossings,
    layers: layerCount,
  };
}

/** Marks net sinks that point backwards. Key: net * 65536 + sink index. */
export function findFeedback(nodes: NodeSpec[], nets: NetSpec[]): Set<number> {
  const out: Array<Array<{ to: number; key: number }>> = nodes.map(() => []);
  nets.forEach((net, k) =>
    net.sinks.forEach((sink, i) => out[net.source.node]!.push({ to: sink.node, key: k * 65536 + i })),
  );
  const feedback = new Set<number>();
  const reaches = (from: number, goal: number): boolean => {
    const seen = new Set([from]);
    const todo = [from];
    while (todo.length > 0) {
      const at = todo.pop()!;
      if (at === goal) return true;
      for (const e of out[at]!) {
        if (feedback.has(e.key) || seen.has(e.to)) continue;
        seen.add(e.to);
        todo.push(e.to);
      }
    }
    return false;
  };
  nodes.forEach((node, i) => {
    if (!node.state) return;
    for (const e of out[i]!) if (reaches(e.to, i)) feedback.add(e.key);
  });
  // Explicit columns decide for themselves; everything else by depth-first search.
  const colour = new Uint8Array(nodes.length);
  const visit = (at: number): void => {
    colour[at] = 1;
    for (const e of out[at]!) {
      if (feedback.has(e.key)) continue;
      if (colour[e.to] === 1) feedback.add(e.key);
      else if (colour[e.to] === 0) visit(e.to);
    }
    colour[at] = 2;
  };
  for (const i of nodes.keys()) if (nodes[i]!.side === 'left' && colour[i] === 0) visit(i);
  for (const i of nodes.keys()) if (colour[i] === 0) visit(i);
  return feedback;
}

function assignLayers(nodes: NodeSpec[], nets: NetSpec[], feedback: Set<number>): Int32Array {
  const n = nodes.length;
  const layer = new Int32Array(n);
  if (nodes.some((node) => node.layer !== undefined)) {
    let max = 0;
    nodes.forEach((node) => (max = Math.max(max, node.layer ?? 0)));
    nodes.forEach((node, i) => {
      layer[i] = node.layer ?? (node.side === 'right' ? max : 0);
    });
    return layer;
  }
  const edges: Array<[number, number]> = [];
  nets.forEach((net, k) =>
    net.sinks.forEach((sink, i) => {
      if (!feedback.has(k * 65536 + i)) edges.push([net.source.node, sink.node]);
    }),
  );
  const hasLeft = nodes.some((node) => node.side === 'left');
  for (let i = 0; i < n; i++) layer[i] = hasLeft && nodes[i]!.side !== 'left' ? 1 : 0;
  for (let changed = true, guard = 0; changed && guard <= n + 2; guard++) {
    changed = false;
    for (const [a, b] of edges) {
      if (layer[b]! < layer[a]! + 1) {
        layer[b] = layer[a]! + 1;
        changed = true;
      }
    }
  }
  // Pull nodes right, next to their first reader, when that shortens wires.
  const inDegree = new Int32Array(n);
  const readers: number[][] = nodes.map(() => []);
  for (const [a, b] of edges) {
    inDegree[b] = inDegree[b]! + 1;
    readers[a]!.push(b);
  }
  const byDepth = [...nodes.keys()].sort((a, b) => layer[b]! - layer[a]!);
  for (let pass = 0; pass < 2; pass++) {
    for (const i of byDepth) {
      const node = nodes[i]!;
      if (node.side || readers[i]!.length === 0 || inDegree[i]! > Math.max(1, readers[i]!.length)) continue;
      let nearest = Infinity;
      for (const r of readers[i]!) if (nodes[r]!.side !== 'right') nearest = Math.min(nearest, layer[r]!);
      if (nearest !== Infinity && nearest - 1 > layer[i]!) layer[i] = nearest - 1;
    }
  }
  let max = 0;
  for (let i = 0; i < n; i++) if (nodes[i]!.side !== 'right') max = Math.max(max, layer[i]!);
  for (let i = 0; i < n; i++) if (nodes[i]!.side === 'right') layer[i] = max + 1;
  // Squeeze out layers that ended up empty.
  const used = [...new Set(layer)].sort((a, b) => a - b);
  const compact = new Map(used.map((l, i) => [l, i]));
  for (let i = 0; i < n; i++) layer[i] = compact.get(layer[i]!)!;
  return layer;
}

type Channel = Map<number, { left: End[]; right: End[] }>;

interface Link {
  left: number;
  right: number;
  ly: number;
  ry: number;
}

function linksOf(channel: Channel, items: Item[]): Link[] {
  const links: Link[] = [];
  for (const ends of channel.values()) {
    for (const l of ends.left) {
      for (const r of ends.right) {
        // A net that turns around has two left or two right ends; those do not cross.
        if (items[l.item]!.node >= 0 && items[r.item]!.node < 0 && ends.left.length > 1) continue;
        links.push({
          left: l.item,
          right: r.item,
          ly: l.dy / Math.max(1, items[l.item]!.h),
          ry: r.dy / Math.max(1, items[r.item]!.h),
        });
      }
    }
  }
  return links;
}

function countCrossings(links: Link[], position: Float64Array): number {
  const sorted = links
    .map((l) => ({ a: position[l.left]! + l.ly, b: position[l.right]! + l.ry }))
    .sort((p, q) => p.a - q.a || p.b - q.b);
  const ranks = [...new Set(sorted.map((s) => s.b))].sort((a, b) => a - b);
  const rank = new Map(ranks.map((v, i) => [v, i + 1]));
  const tree = new Int32Array(ranks.length + 2);
  let total = 0;
  let seen = 0;
  for (let i = 0; i < sorted.length; ) {
    let j = i;
    while (j < sorted.length && sorted[j]!.a === sorted[i]!.a) {
      let below = 0;
      for (let k = rank.get(sorted[j]!.b)!; k > 0; k -= k & -k) below += tree[k]!;
      total += seen - below;
      j++;
    }
    for (; i < j; i++) {
      for (let k = rank.get(sorted[i]!.b)!; k < tree.length; k += k & -k) tree[k] = tree[k]! + 1;
      seen++;
    }
  }
  return total;
}

function reduceCrossings(
  items: Item[],
  rows: number[][],
  channels: Channel[],
  sweeps: number,
): { rows: number[][]; crossings: number } {
  const links = channels.map((c) => linksOf(c, items));
  const position = new Float64Array(items.length);
  const setRow = (row: number[]): void => row.forEach((id, i) => (position[id] = i));
  const total = (): number => links.reduce((sum, l) => sum + countCrossings(l, position), 0);
  const sortRow = (row: number[], list: Link[], useLeft: boolean): void => {
    const sum = new Map<number, number>();
    const count = new Map<number, number>();
    for (const l of list) {
      const me = useLeft ? l.right : l.left;
      const at = useLeft ? position[l.left]! + l.ly - l.ry * 0.5 : position[l.right]! + l.ry - l.ly * 0.5;
      sum.set(me, (sum.get(me) ?? 0) + at);
      count.set(me, (count.get(me) ?? 0) + 1);
    }
    const key = new Map<number, number>();
    for (const id of row) key.set(id, count.has(id) ? sum.get(id)! / count.get(id)! : position[id]!);
    row.sort((a, b) => key.get(a)! - key.get(b)! || position[a]! - position[b]!);
    setRow(row);
  };
  rows.forEach(setRow);
  let best = rows.map((r) => r.slice());
  let bestCount = total();
  for (let sweep = 0; sweep < sweeps && bestCount > 0; sweep++) {
    if (sweep % 2 === 0) for (let k = 1; k < rows.length; k++) sortRow(rows[k]!, links[k]!, true);
    else for (let k = rows.length - 2; k >= 0; k--) sortRow(rows[k]!, links[k + 1]!, false);
    const count = total();
    if (count < bestCount) {
      bestCount = count;
      best = rows.map((r) => r.slice());
    }
  }
  // Adjacent exchange, which escapes the ties that barycentres cannot see.
  best.forEach(setRow);
  if (items.length < 700) {
    for (let pass = 0; pass < 3; pass++) {
      let improved = false;
      for (let k = 0; k < best.length; k++) {
        const row = best[k]!;
        const near = [...links[k]!, ...links[k + 1]!];
        const touching = new Map<number, Link[]>();
        for (const l of near) {
          for (const id of [l.left, l.right]) {
            if (items[id]!.layer !== k) continue;
            const list = touching.get(id);
            if (list) list.push(l);
            else touching.set(id, [l]);
          }
        }
        const local = (a: number, b: number): number => {
          const mine = new Set([...(touching.get(a) ?? []), ...(touching.get(b) ?? [])]);
          const leftSide: Link[] = [];
          const rightSide: Link[] = [];
          for (const l of mine) (items[l.right]!.layer === k ? leftSide : rightSide).push(l);
          return countCrossings(leftSide, position) + countCrossings(rightSide, position);
        };
        for (let i = 0; i + 1 < row.length; i++) {
          const a = row[i]!;
          const b = row[i + 1]!;
          const before = local(a, b);
          if (before === 0) continue;
          position[a] = i + 1;
          position[b] = i;
          if (local(a, b) < before) {
            row[i] = b;
            row[i + 1] = a;
            improved = true;
          } else {
            position[a] = i;
            position[b] = i + 1;
          }
        }
      }
      if (!improved) break;
    }
  }
  return { rows: best, crossings: total() };
}

/**
 * Least squares positions for one row: minimise the weighted distance to the
 * targets subject to `y[i + 1] >= y[i] + gap[i]` (pool adjacent violators).
 */
export function fitRow(target: number[], weight: number[], gap: number[]): number[] {
  const n = target.length;
  const offset = new Array<number>(n).fill(0);
  for (let i = 1; i < n; i++) offset[i] = offset[i - 1]! + gap[i - 1]!;
  const value: number[] = [];
  const mass: number[] = [];
  const size: number[] = [];
  for (let i = 0; i < n; i++) {
    value.push(target[i]! - offset[i]!);
    mass.push(weight[i]!);
    size.push(1);
    while (value.length > 1 && value[value.length - 2]! > value[value.length - 1]!) {
      const v = value.pop()!;
      const m = mass.pop()!;
      const s = size.pop()!;
      const last = value.length - 1;
      value[last] = (value[last]! * mass[last]! + v * m) / (mass[last]! + m);
      mass[last] = mass[last]! + m;
      size[last] = size[last]! + s;
    }
  }
  const y: number[] = [];
  for (let b = 0; b < value.length; b++) {
    for (let k = 0; k < size[b]!; k++) y.push(value[b]! + offset[y.length]!);
  }
  return y;
}

function placeRows(items: Item[], rows: number[][], channels: Channel[], nodeGap: number): void {
  const gapBetween = (a: Item, b: Item): number => {
    const both = a.node < 0 && b.node < 0;
    return a.h + (both ? 0 : a.node < 0 || b.node < 0 ? nodeGap / 2 : nodeGap);
  };
  for (const row of rows) {
    let y = 0;
    row.forEach((id, i) => {
      if (i > 0) y += gapBetween(items[row[i - 1]!]!, items[id]!);
      items[id]!.y = y;
    });
    for (const id of row) items[id]!.y -= y / 2;
  }
  // Neighbours of each item: [other item, own pin offset, other pin offset].
  const near: Array<{ left: Array<[number, number, number, number]>; right: Array<[number, number, number, number]> }> =
    items.map(() => ({ left: [], right: [] }));
  for (const channel of channels) {
    for (const ends of channel.values()) {
      const w = 1 / Math.max(1, ends.right.length);
      for (const l of ends.left) {
        for (const r of ends.right) {
          const straight = items[l.item]!.node < 0 && items[r.item]!.node < 0 ? 8 : items[l.item]!.node < 0 || items[r.item]!.node < 0 ? 2 : 1;
          near[l.item]!.right.push([r.item, l.dy, r.dy, w * straight]);
          near[r.item]!.left.push([l.item, r.dy, l.dy, w * straight]);
        }
      }
    }
  }
  const fit = (row: number[], useLeft: boolean, useRight: boolean): void => {
    const target: number[] = [];
    const weight: number[] = [];
    const gap: number[] = [];
    row.forEach((id, i) => {
      const item = items[id]!;
      let sum = 0;
      let mass = 0;
      for (const list of [useLeft ? near[id]!.left : [], useRight ? near[id]!.right : []]) {
        for (const [other, mine, theirs, w] of list) {
          sum += w * (items[other]!.y + theirs - mine);
          mass += w;
        }
      }
      target.push(mass > 0 ? sum / mass : item.y);
      weight.push(Math.max(0.05, mass));
      if (i + 1 < row.length) gap.push(gapBetween(item, items[row[i + 1]!]!));
    });
    fitRow(target, weight, gap).forEach((y, i) => (items[row[i]!]!.y = y));
  };
  for (let pass = 0; pass < 26; pass++) {
    const mixed = pass >= 18;
    if (pass % 2 === 0) for (let k = 0; k < rows.length; k++) fit(rows[k]!, true, mixed);
    else for (let k = rows.length - 1; k >= 0; k--) fit(rows[k]!, mixed, true);
  }
  for (const row of rows) {
    let floor = -Infinity;
    row.forEach((id, i) => {
      const item = items[id]!;
      item.y = Math.max(Math.round(item.y / GRID) * GRID, floor);
      if (i + 1 < row.length) floor = item.y + Math.ceil(gapBetween(item, items[row[i + 1]!]!) / GRID) * GRID;
    });
  }
}

/** Puts the higher source on the higher pin of a symmetric gate. */
function swapPins(nodes: NodeSpec[], nets: NetSpec[], items: Item[], channels: Channel[]): Uint8Array {
  const swapped = new Uint8Array(nodes.length);
  const pins = new Map<number, Array<{ end: End; from: number; port: number }>>();
  for (const channel of channels) {
    for (const [k, ends] of channel) {
      let from = 0;
      for (const l of ends.left) from += items[l.item]!.y + l.dy;
      from /= Math.max(1, ends.left.length);
      for (const r of ends.right) {
        if (r.sink < 0 || !nodes[r.item]?.swappable) continue;
        const list = pins.get(r.item) ?? [];
        list.push({ end: r, from, port: nets[k]!.sinks[r.sink]!.port });
        pins.set(r.item, list);
      }
    }
  }
  for (const [node, list] of pins) {
    if (list.length !== 2) continue;
    const [a, b] = list as [(typeof list)[0], (typeof list)[0]];
    if ((a.from - b.from) * (a.end.dy - b.end.dy) < 0) {
      const dy = a.end.dy;
      a.end.dy = b.end.dy;
      b.end.dy = dy;
      swapped[node] = 1;
    }
  }
  return swapped;
}

interface Interval {
  net: number;
  min: number;
  max: number;
  down: boolean;
  left: number[];
  right: number[];
}

/** Left-edge channel routing with constraints for wires that meet head on. */
function assignTracks(channel: Channel, items: Item[]): { track: Map<number, number>; count: number } {
  const list: Interval[] = [];
  const result = new Map<number, number>();
  for (const [net, ends] of channel) {
    const left = ends.left.map((e) => items[e.item]!.y + e.dy);
    const right = ends.right.map((e) => items[e.item]!.y + e.dy);
    const all = [...left, ...right];
    const min = Math.min(...all);
    const max = Math.max(...all);
    if (max === min) continue;
    const mean = (v: number[]): number => (v.length === 0 ? 0 : v.reduce((a, b) => a + b, 0) / v.length);
    list.push({ net, min, max, down: mean(right) >= mean(left), left, right });
  }
  list.sort((a, b) => Number(b.down) - Number(a.down) || (a.down ? b.min - a.min : a.min - b.min));
  // before[j] holds i when net i must sit on a track left of net j.
  const before: Array<Set<number>> = list.map(() => new Set());
  const atRight = new Map<number, number>();
  list.forEach((net, j) => net.right.forEach((y) => atRight.set(y, j)));
  list.forEach((net, i) =>
    net.left.forEach((y) => {
      const j = atRight.get(y);
      if (j !== undefined && j !== i) before[j]!.add(i);
    }),
  );
  const tracks: Interval[][] = [];
  const place: number[] = list.map(() => -1);
  const pending = new Set(list.keys());
  while (pending.size > 0) {
    let pick = -1;
    for (const j of pending) {
      if ([...before[j]!].every((i) => !pending.has(i))) {
        pick = j;
        break;
      }
    }
    if (pick < 0) pick = [...pending][0]!; // cyclic constraint: accept the overlap
    pending.delete(pick);
    const net = list[pick]!;
    let t = 0;
    for (const i of before[pick]!) t = Math.max(t, place[i]! + 1);
    while (tracks[t]?.some((o) => net.min < o.max + GRID * 2 && o.min < net.max + GRID * 2)) t++;
    while (tracks.length <= t) tracks.push([]);
    tracks[t]!.push(net);
    place[pick] = t;
    result.set(net.net, t);
  }
  return { track: result, count: tracks.length };
}
