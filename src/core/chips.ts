import { Circuit, type Wire } from './gates.ts';

export interface AdderResult {
  sum: Wire[];
  carry: Wire;
}

export function not(c: Circuit, a: Wire): Wire {
  return c.not(a);
}

export function and(c: Circuit, a: Wire, b: Wire): Wire {
  return c.and(a, b);
}

export function or(c: Circuit, a: Wire, b: Wire): Wire {
  return c.or(a, b);
}

export function xor(c: Circuit, a: Wire, b: Wire): Wire {
  return c.xor(a, b);
}

/** Balanced tree, so n terms cost about log2(n) levels rather than n. */
function tree(wires: Wire[], join: (a: Wire, b: Wire) => Wire, name: string): Wire {
  if (wires.length === 0) throw new Error(`${name} needs at least one wire`);
  let layer = wires.slice();
  while (layer.length > 1) {
    const next: Wire[] = [];
    for (let i = 0; i + 1 < layer.length; i += 2) next.push(join(layer[i]!, layer[i + 1]!));
    if (layer.length % 2 === 1) next.push(layer[layer.length - 1]!);
    layer = next;
  }
  return layer[0]!;
}

export function andAll(c: Circuit, wires: Wire[]): Wire {
  return tree(wires, (a, b) => c.and(a, b), 'andAll');
}

export function orAll(c: Circuit, wires: Wire[]): Wire {
  return tree(wires, (a, b) => c.or(a, b), 'orAll');
}

export function halfAdder(c: Circuit, a: Wire, b: Wire): AdderResult {
  return {
    sum: [c.xor(a, b)],
    carry: c.and(a, b),
  };
}

export function fullAdder(c: Circuit, a: Wire, b: Wire, cin: Wire): AdderResult {
  const axb = c.xor(a, b);
  const sum = c.xor(axb, cin);
  const carry = c.or(c.and(a, b), c.and(axb, cin));
  return { sum: [sum], carry };
}

/** Ripple-carry adder. Kept for the library and its equivalence tests. */
export function rippleAdder(c: Circuit, a: Wire[], b: Wire[], cin: Wire): AdderResult {
  let carry = cin;
  const sum: Wire[] = [];
  for (let i = 0; i < a.length; i++) {
    const r = fullAdder(c, a[i]!, b[i]!, carry);
    sum.push(r.sum[0]!);
    carry = r.carry;
  }
  return { sum, carry };
}

export interface Cla4 {
  sum: Wire[];
  carry: Wire;
  groupGenerate: Wire;
  groupPropagate: Wire;
}

/**
 * Four-bit carry-lookahead block. Carries are expressed directly from
 * generate/propagate terms rather than chained through each full adder.
 */
export function cla4(c: Circuit, a: Wire[], b: Wire[], cin: Wire): Cla4 {
  const p: Wire[] = [];
  const g: Wire[] = [];
  for (let i = 0; i < 4; i++) {
    p.push(c.xor(a[i]!, b[i]!));
    g.push(c.and(a[i]!, b[i]!));
  }

  const c1 = c.or(g[0]!, c.and(p[0]!, cin));
  const c2 = orAll(c, [g[1]!, c.and(p[1]!, g[0]!), andAll(c, [p[1]!, p[0]!, cin])]);
  const c3 = orAll(c, [
    g[2]!,
    c.and(p[2]!, g[1]!),
    andAll(c, [p[2]!, p[1]!, g[0]!]),
    andAll(c, [p[2]!, p[1]!, p[0]!, cin]),
  ]);
  const groupGenerate = orAll(c, [
    g[3]!,
    c.and(p[3]!, g[2]!),
    andAll(c, [p[3]!, p[2]!, g[1]!]),
    andAll(c, [p[3]!, p[2]!, p[1]!, g[0]!]),
  ]);
  const groupPropagate = andAll(c, [p[3]!, p[2]!, p[1]!, p[0]!]);
  const c4 = c.or(groupGenerate, c.and(groupPropagate, cin));

  return {
    sum: [c.xor(p[0]!, cin), c.xor(p[1]!, c1), c.xor(p[2]!, c2), c.xor(p[3]!, c3)],
    carry: c4,
    groupGenerate,
    groupPropagate,
  };
}

/** Two 4-bit lookahead blocks; the second uses the first block's carry. */
/** Subtract one: the borrow ripples while the lower bits are all zero. */
export function decrementer(c: Circuit, a: Wire[]): AdderResult {
  const sum: Wire[] = [c.not(a[0]!)];
  let borrow: Wire = sum[0]!;
  for (let i = 1; i < a.length; i++) {
    const n = c.not(a[i]!);
    sum.push(c.xor(a[i]!, borrow));
    borrow = c.and(n, borrow);
  }
  return { sum, carry: borrow };
}

export function claAdder(c: Circuit, a: Wire[], b: Wire[], cin: Wire): AdderResult {
  if (a.length !== 8 || b.length !== 8) throw new Error('claAdder expects 8-bit operands');
  const low = cla4(c, a.slice(0, 4), b.slice(0, 4), cin);
  const high = cla4(c, a.slice(4, 8), b.slice(4, 8), low.carry);
  return { sum: [...low.sum, ...high.sum], carry: high.carry };
}

export function incrementer(c: Circuit, a: Wire[]): AdderResult {
  let carry: Wire = a[0]!;
  const sum: Wire[] = [c.not(a[0]!)];
  for (let i = 1; i < a.length; i++) {
    sum.push(c.xor(a[i]!, carry));
    carry = c.and(a[i]!, carry);
  }
  return { sum, carry };
}

export function zeroDetect(c: Circuit, bits: Wire[]): Wire {
  const n = bits.map((b) => c.not(b));
  return andAll(c, n);
}

export function decoder3to8(c: Circuit, sel: Wire[]): Wire[] {
  const lit: Wire[] = [];
  for (let i = 0; i < 3; i++) {
    lit.push(sel[i]!);
    lit.push(c.not(sel[i]!));
  }
  const out: Wire[] = [];
  for (let n = 0; n < 8; n++) {
    const a = (n & 1) === 0 ? lit[1]! : lit[0]!;
    const b = (n & 2) === 0 ? lit[3]! : lit[2]!;
    const d = (n & 4) === 0 ? lit[5]! : lit[4]!;
    out.push(andAll(c, [a, b, d]));
  }
  return out;
}

export function decoder5to32(c: Circuit, sel: Wire[]): Wire[] {
  const lit: Wire[] = [];
  for (let i = 0; i < 5; i++) {
    lit.push(sel[i]!);
    lit.push(c.not(sel[i]!));
  }
  const out: Wire[] = [];
  for (let n = 0; n < 32; n++) {
    const terms: Wire[] = [];
    for (let i = 0; i < 5; i++) {
      terms.push(((n >> i) & 1) === 0 ? lit[i * 2 + 1]! : lit[i * 2]!);
    }
    out.push(andAll(c, terms));
  }
  return out;
}

export function muxN(c: Circuit, sel: Wire[], inputs: Wire[]): Wire {
  if (inputs.length !== 1 << sel.length) throw new Error('muxN size mismatch');
  let layer = inputs.slice();
  for (const s of sel) {
    const next: Wire[] = [];
    for (let i = 0; i < layer.length; i += 2) {
      next.push(c.mux(s, layer[i]!, layer[i + 1]!));
    }
    layer = next;
  }
  return layer[0]!;
}

export function mux8(c: Circuit, sel: Wire[], inputs: Wire[]): Wire {
  if (inputs.length !== 8) throw new Error('mux8 expects eight inputs');
  return muxN(c, sel, inputs);
}

export function mux4(c: Circuit, sel: Wire[], inputs: Wire[]): Wire {
  if (inputs.length !== 4) throw new Error('mux4 expects four inputs');
  return muxN(c, sel, inputs);
}

/**
 * Positive-edge triggered D flip-flop made from nine two-input NANDs, plus a
 * clock inverter shared by the whole register file. The master latch is
 * transparent while the clock is low; the slave latch captures the master
 * state on the rising edge.
 */
export function dff(c: Circuit, d: Wire, clk: Wire, clkBar: Wire): Wire {
  const first = c.gates;
  const dBar = c.rawNand(d, d);
  const sMaster = c.rawNand(d, clkBar);
  const rMaster = c.rawNand(dBar, clkBar);
  const qMaster = c.newWire();
  const qbMaster = c.newWire();
  c.rawNand(sMaster, qbMaster, qMaster);
  c.rawNand(rMaster, qMaster, qbMaster);

  const sSlave = c.rawNand(qMaster, clk);
  const rSlave = c.rawNand(qbMaster, clk);
  const qSlave = c.newWire();
  const qbSlave = c.newWire();
  c.rawNand(sSlave, qbSlave, qSlave);
  c.rawNand(rSlave, qSlave, qbSlave);

  c.flipFlop(d, qSlave, first);
  c.seed(qMaster, 0);
  c.seed(qbMaster, 1);
  c.seed(qSlave, 0);
  c.seed(qbSlave, 1);
  return qSlave;
}

/** Edge-triggered register. When load is 0 the stored value feeds back. */
export function register(
  c: Circuit,
  clk: Wire,
  clkBar: Wire,
  d: Wire[],
  load: Wire,
): Wire[] {
  return d.map((bit) => registerBit(c, clk, clkBar, bit, load));
}

export function registerBit(c: Circuit, clk: Wire, clkBar: Wire, bit: Wire, load: Wire): Wire {
  const dIn = c.newWire();
  const q = dff(c, dIn, clk, clkBar);
  const ns = c.not(load);
  const a = c.nand(q, ns);
  const b = c.nand(bit, load);
  c.nand(a, b, dIn);
  return q;
}

/** Register that captures every rising edge. */
export function registerAlways(c: Circuit, clk: Wire, clkBar: Wire, d: Wire[]): Wire[] {
  return d.map((bit) => dff(c, bit, clk, clkBar));
}
