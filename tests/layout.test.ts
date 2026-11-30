import test from 'node:test';
import assert from 'node:assert/strict';
import { GateCpu } from '../src/core/cpu.ts';
import { Drafter, GATE_H, GATE_SPAN, PIN, type Drawing } from '../src/layout/drawing.ts';
import { findFeedback, fitRow, layoutLayered, type NodeSpec } from '../src/layout/layered.ts';

const OPTIONS = { nodeGap: 16, track: 8, channelMargin: 4 };
const box = (): NodeSpec => ({ w: 40, h: 24, inputs: [{ x: 0, y: 8 }, { x: 0, y: 16 }], outputs: [{ x: 40, y: 12 }] });

function drawCpu(): { cpu: GateCpu; root: Drawing } {
  const cpu = new GateCpu();
  const w = cpu.wires;
  const drafter = new Drafter(cpu.netlist, {
    buses: cpu.buses,
    deviceReads: new Set([...w.memAddr, ...w.memDataOut, ...w.outData, ...w.pc, w.memWrite, w.memRead, w.outWrite, w.halted]),
  });
  return { cpu, root: drafter.draw(cpu.blocks) };
}

function leaves(d: Drawing): Drawing[] {
  return d.children.length === 0 ? [d] : d.children.flatMap((c) => leaves(c.drawing));
}

test('fitRow is the least-squares fit under separation', () => {
  assert.deepEqual(fitRow([0, 10, 20], [1, 1, 1], [5, 5]), [0, 10, 20]);
  // Two nodes that both want 10 sit symmetrically around it.
  assert.deepEqual(fitRow([10, 10], [1, 1], [8]), [6, 14]);
  // A heavy node barely moves.
  const [a, b] = fitRow([10, 10], [9, 1], [10]) as [number, number];
  assert.ok(Math.abs(a - 9) < 1e-9 && Math.abs(b - 19) < 1e-9);
});

test('a twisted pair of columns is untangled', () => {
  const nodes = Array.from({ length: 6 }, box);
  // 0,1,2 drive 5,4,3: fully reversed, so the naive order has three crossings.
  const nets = [0, 1, 2].map((i) => ({ source: { node: i, port: 0 }, sinks: [{ node: 5 - i, port: 0 }] }));
  assert.equal(layoutLayered(nodes, nets, OPTIONS).crossings, 0);
});

test('a feedback loop is cut at the state node only', () => {
  const nodes = [box(), box(), { ...box(), state: true }];
  const nets = [
    { source: { node: 0, port: 0 }, sinks: [{ node: 1, port: 0 }] },
    { source: { node: 1, port: 0 }, sinks: [{ node: 2, port: 0 }] },
    { source: { node: 2, port: 0 }, sinks: [{ node: 0, port: 0 }] },
  ];
  assert.deepEqual([...findFeedback(nodes, nets)], [2 * 65536]);
});

test('every gate is drawn exactly once, without overlaps', () => {
  const { cpu, root } = drawCpu();
  const seen = new Uint8Array(cpu.netlist.gateCount);
  for (const leaf of leaves(root)) {
    const { gates } = leaf;
    for (const g of gates) {
      assert.equal(seen[g.gate], 0);
      seen[g.gate] = 1;
      assert.ok(g.x >= 0 && g.y >= 0 && g.x + GATE_SPAN <= leaf.width && g.y + GATE_H <= leaf.height);
    }
    for (let i = 0; i < gates.length; i++) {
      for (let j = 0; j < i; j++) {
        const a = gates[i]!;
        const b = gates[j]!;
        const apart = Math.abs(a.x - b.x) >= GATE_SPAN || Math.abs(a.y - b.y) >= GATE_H;
        assert.ok(apart, `${leaf.info.id}: gates ${a.gate} and ${b.gate} overlap`);
      }
    }
  }
  // Only the shared clock inverter sits outside the blocks.
  assert.equal(seen.reduce((sum, v) => sum + v, 0), cpu.netlist.gateCount - 1);
});

test('every wire is orthogonal and connects all of its pins in one piece', () => {
  const { cpu, root } = drawCpu();
  const net = cpu.netlist;
  for (const leaf of leaves(root)) {
    const byWire = new Map<number, number[][]>();
    for (const n of leaf.nets) {
      for (let i = 0; i < n.segments.length; i += 4) {
        const s = Array.from(n.segments.subarray(i, i + 4));
        assert.ok(s[0] === s[2] || s[1] === s[3], `${leaf.info.id}: slanted wire`);
        if (n.wires.length > 1 || net.constants.has(n.wires[0]!)) continue;
        const list = byWire.get(n.wires[0]!) ?? [];
        list.push(s);
        byWire.set(n.wires[0]!, list);
      }
    }
    const touches = (s: number[], x: number, y: number): boolean =>
      x >= Math.min(s[0]!, s[2]!) - 0.01 && x <= Math.max(s[0]!, s[2]!) + 0.01 &&
      y >= Math.min(s[1]!, s[3]!) - 0.01 && y <= Math.max(s[1]!, s[3]!) + 0.01;
    const meet = (a: number[], b: number[]): boolean =>
      touches(a, b[0]!, b[1]!) || touches(a, b[2]!, b[3]!) || touches(b, a[0]!, a[1]!) || touches(b, a[2]!, a[3]!);
    const pins = new Map<number, Array<[number, number]>>();
    const pin = (wire: number, x: number, y: number): void => {
      pins.set(wire, [...(pins.get(wire) ?? []), [x, y]]);
    };
    for (const g of leaf.gates) pin(net.gateOut(g.gate), g.x + GATE_SPAN - PIN, g.y + 12);
    for (const [wire, list] of byWire) {
      // Flood from the first segment; everything must be reached.
      const reached = new Set([0]);
      const todo = [0];
      while (todo.length > 0) {
        const at = todo.pop()!;
        for (let j = 0; j < list.length; j++) {
          if (reached.has(j) || !meet(list[at]!, list[j]!)) continue;
          reached.add(j);
          todo.push(j);
        }
      }
      assert.equal(reached.size, list.length, `${leaf.info.id}: wire ${wire} is drawn in pieces`);
      for (const [x, y] of pins.get(wire) ?? []) {
        assert.ok(list.some((s) => touches(s, x, y)), `${leaf.info.id}: wire ${wire} misses its driver`);
      }
    }
    // Every gate input ends on a body edge with the right wire.
    for (const g of leaf.gates) {
      for (const wire of [net.gateA(g.gate), net.gateB(g.gate)]) {
        if (net.constants.has(wire)) continue;
        const list = byWire.get(wire) ?? [];
        const hit = [8, 16].some((dy) => list.some((s) => touches(s, g.x + PIN, g.y + dy)));
        assert.ok(hit, `${leaf.info.id}: gate ${g.gate} input ${wire} is not connected`);
      }
    }
  }
});

test('wires of different nets never run along the same line', () => {
  const { root } = drawCpu();
  let overlaps = 0;
  let total = 0;
  for (const leaf of leaves(root)) {
    const segs: Array<{ w: number; v: boolean; at: number; lo: number; hi: number }> = [];
    for (const n of leaf.nets) {
      if (n.wires.length > 1) continue;
      for (let i = 0; i < n.segments.length; i += 4) {
        const [x1, y1, x2, y2] = n.segments.subarray(i, i + 4) as unknown as [number, number, number, number];
        if (x1 === x2 && y1 === y2) continue;
        const v = x1 === x2;
        segs.push({ w: n.wires[0]!, v, at: v ? x1 : y1, lo: v ? Math.min(y1, y2) : Math.min(x1, x2), hi: v ? Math.max(y1, y2) : Math.max(x1, x2) });
      }
    }
    total += segs.length;
    segs.sort((a, b) => Number(a.v) - Number(b.v) || a.at - b.at || a.lo - b.lo);
    for (let i = 0; i < segs.length; i++) {
      for (let j = i + 1; j < segs.length; j++) {
        const a = segs[i]!;
        const b = segs[j]!;
        if (a.v !== b.v || a.at !== b.at || b.lo >= a.hi) break;
        if (a.w !== b.w) overlaps++;
      }
    }
  }
  assert.ok(total > 10_000);
  assert.ok(overlaps / total < 0.001, `${overlaps} of ${total} segments overlap another net`);
});
