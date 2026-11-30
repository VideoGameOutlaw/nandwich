export type Wire = number;
export type Gate = number;

export interface NetlistStats {
  gates: number;
  wires: number;
  criticalPath: number;
}

/** One nine-NAND D flip-flop: its data and output wires and its first gate. */
export interface FlipFlop {
  d: Wire;
  q: Wire;
  gate: Gate;
}

export interface NetlistMeta {
  /** 1 for gates built with `rawNand`, whose delay is not combinational. */
  raw: Uint8Array;
  flipFlops: FlipFlop[];
  constants: Map<Wire, 0 | 1>;
}

/**
 * Mutable circuit builder. Gates are two-input NANDs only. `rawNand` is used
 * inside primitives whose internal delays are not part of the combinational
 * critical path (flip-flop latches); `nand` maintains the path depth.
 */
export class Circuit {
  private readonly ga: number[] = [];
  private readonly gb: number[] = [];
  private readonly go: number[] = [];
  private readonly depths: number[] = [0];
  private readonly seedWires: number[] = [];
  private readonly seedValues: number[] = [];
  private readonly rawFlags: number[] = [];
  private readonly flipFlops: FlipFlop[] = [];
  private readonly constants = new Map<Wire, 0 | 1>();
  private wireCount = 0;

  get gates(): number {
    return this.ga.length;
  }

  newWire(): Wire {
    const w = this.wireCount++;
    this.depths.push(0);
    return w;
  }

  input(): Wire {
    return this.newWire();
  }

  seed(wire: Wire, value: 0 | 1): void {
    this.seedWires.push(wire);
    this.seedValues.push(value);
  }

  /** A wire tied permanently to 0 or 1. */
  constant(value: 0 | 1): Wire {
    const w = this.newWire();
    this.constants.set(w, value);
    if (value === 1) this.seed(w, 1);
    return w;
  }

  /** Records that the nine gates starting at `gate` are one flip-flop. */
  flipFlop(d: Wire, q: Wire, gate: Gate): void {
    this.flipFlops.push({ d, q, gate });
  }

  rawNand(a: Wire, b: Wire, out?: Wire): Wire {
    const o = out ?? this.newWire();
    this.ga.push(a);
    this.gb.push(b);
    this.go.push(o);
    this.rawFlags.push(1);
    return o;
  }

  nand(a: Wire, b: Wire, out?: Wire): Wire {
    const o = this.rawNand(a, b, out);
    this.rawFlags[this.rawFlags.length - 1] = 0;
    const da = this.depths[a] ?? 0;
    const db = this.depths[b] ?? 0;
    this.depths[o] = 1 + (da > db ? da : db);
    return o;
  }

  not(a: Wire): Wire {
    return this.nand(a, a);
  }

  and(a: Wire, b: Wire): Wire {
    const n = this.nand(a, b);
    return this.not(n);
  }

  or(a: Wire, b: Wire): Wire {
    const na = this.not(a);
    const nb = this.not(b);
    return this.nand(na, nb);
  }

  xor(a: Wire, b: Wire): Wire {
    const n = this.nand(a, b);
    const x = this.nand(a, n);
    const y = this.nand(b, n);
    return this.nand(x, y);
  }

  mux(sel: Wire, when0: Wire, when1: Wire): Wire {
    const ns = this.not(sel);
    const a = this.nand(when0, ns);
    const b = this.nand(when1, sel);
    return this.nand(a, b);
  }

  wireDepth(w: Wire): number {
    return this.depths[w] ?? 0;
  }

  build(): Netlist {
    const gates = this.ga.length;
    const wireCount = this.wireCount;
    const gA = Int32Array.from(this.ga);
    const gB = Int32Array.from(this.gb);
    const gO = Int32Array.from(this.go);
    const seeds = Int32Array.from(this.seedWires);
    const seedValues = Int32Array.from(this.seedValues);
    return new Netlist(gA, gB, gO, wireCount, seeds, seedValues, {
      raw: Uint8Array.from(this.rawFlags),
      flipFlops: this.flipFlops.slice(),
      constants: new Map(this.constants),
    });
  }
}

export interface WireTrace {
  wire: Wire;
  value: 0 | 1;
}

/**
 * Event-driven NAND netlist. A gate is queued only when one of its inputs
 * changes, so a clock cycle costs work proportional to switching activity,
 * not to the whole netlist. The first settle after reset runs one levelised
 * pass before switching to the event queue.
 */
export class Netlist {
  readonly gateCount: number;
  readonly wireCount: number;
  readonly criticalPath: number;
  readonly values: Uint8Array;
  /** Combinational depth of every gate; flip-flop internals are level 0. */
  readonly levels: Int32Array;
  readonly driver: Int32Array;
  readonly raw: Uint8Array;
  readonly flipFlops: readonly FlipFlop[];
  readonly constants: ReadonlyMap<Wire, 0 | 1>;
  /** Combinational gates, each after every gate that drives it. */
  readonly topological: Int32Array;

  private readonly inA: Int32Array;
  private readonly inB: Int32Array;
  private readonly out: Int32Array;
  private readonly seeds: Int32Array;
  private readonly seedValues: Int32Array;
  private readonly fanStart: Int32Array;
  private readonly fanList: Int32Array;
  private readonly queue: Int32Array;
  private readonly queued: Uint8Array;
  private readonly order: Int32Array;
  private head = 0;
  private tail = 0;
  private events = 0;

  constructor(
    inA: Int32Array,
    inB: Int32Array,
    out: Int32Array,
    wireCount: number,
    seeds: Int32Array,
    seedValues: Int32Array,
    meta: NetlistMeta,
  ) {
    this.gateCount = inA.length;
    this.wireCount = wireCount;
    this.inA = inA;
    this.inB = inB;
    this.out = out;
    this.seeds = seeds;
    this.seedValues = seedValues;
    this.values = new Uint8Array(wireCount);
    this.queue = new Int32Array(this.gateCount + 1);
    this.queued = new Uint8Array(this.gateCount);

    const counts = new Int32Array(wireCount + 1);
    for (let g = 0; g < this.gateCount; g++) {
      const ia = this.inA[g]!;
      const ib = this.inB[g]!;
      counts[ia] = (counts[ia] ?? 0) + 1;
      counts[ib] = (counts[ib] ?? 0) + 1;
    }
    let sum = 0;
    for (let w = 0; w < wireCount; w++) {
      const c = counts[w]!;
      counts[w] = sum;
      sum += c;
    }
    counts[wireCount] = sum;
    const fill = counts.slice(0, wireCount);
    const list = new Int32Array(sum);
    for (let g = 0; g < this.gateCount; g++) {
      const a = this.inA[g]!;
      const b = this.inB[g]!;
      list[fill[a]!++] = g;
      list[fill[b]!++] = g;
    }
    this.fanStart = counts;
    this.fanList = list;

    this.raw = meta.raw;
    this.flipFlops = meta.flipFlops;
    this.constants = meta.constants;
    this.driver = new Int32Array(wireCount).fill(-1);
    for (let g = 0; g < this.gateCount; g++) this.driver[this.out[g]!] = g;

    // Kahn's algorithm over the combinational gates. Flip-flop gates are raw,
    // so their outputs count as sources at depth zero.
    const levels = new Int32Array(this.gateCount);
    const pending = new Uint8Array(this.gateCount);
    const isComb = (w: Wire): boolean => {
      const d = this.driver[w]!;
      return d >= 0 && this.raw[d] === 0;
    };
    const ready: number[] = [];
    let combCount = 0;
    for (let g = 0; g < this.gateCount; g++) {
      if (this.raw[g] === 1) continue;
      combCount++;
      pending[g] = (isComb(inA[g]!) ? 1 : 0) + (isComb(inB[g]!) ? 1 : 0);
      if (pending[g] === 0) ready.push(g);
    }
    let maxPath = 0;
    for (let i = 0; i < ready.length; i++) {
      const g = ready[i]!;
      const da = isComb(inA[g]!) ? levels[this.driver[inA[g]!]!]! : 0;
      const db = isComb(inB[g]!) ? levels[this.driver[inB[g]!]!]! : 0;
      const level = 1 + Math.max(da, db);
      levels[g] = level;
      if (level > maxPath) maxPath = level;
      const o = out[g]!;
      for (let k = counts[o]!; k < counts[o + 1]!; k++) {
        const next = list[k]!;
        if (this.raw[next] === 1) continue;
        pending[next] = pending[next]! - 1;
        if (pending[next] === 0) ready.push(next);
      }
    }
    if (ready.length !== combCount) throw new Error('combinational loop in netlist');
    this.topological = Int32Array.from(ready);
    this.criticalPath = maxPath;
    this.levels = levels;
    const rawGates: number[] = [];
    for (let g = 0; g < this.gateCount; g++) if (this.raw[g] === 1) rawGates.push(g);
    this.order = Int32Array.from([...rawGates, ...ready]);
  }

  reset(): void {
    this.values.fill(0);
    for (let i = 0; i < this.seeds.length; i++) {
      this.values[this.seeds[i]!] = this.seedValues[i]!;
    }
    this.head = 0;
    this.tail = 0;
    this.events = 0;
    this.queued.fill(0);
    this.queue.fill(0);
    for (let k = 0; k < this.gateCount; k++) {
      const g = this.order[k]!;
      const value = (~(this.values[this.inA[g]!]! & this.values[this.inB[g]!]!)) & 1;
      this.values[this.out[g]!] = value;
    }
    for (let g = 0; g < this.gateCount; g++) this.enqueue(g);
    this.settle();
  }

  setInput(wire: Wire, value: 0 | 1): void {
    if (wire < 0 || wire >= this.wireCount) throw new Error(`wire ${wire} out of range`);
    if (this.values[wire] === value) return;
    this.values[wire] = value;
    const start = this.fanStart[wire]!;
    const end = this.fanStart[wire + 1]!;
    for (let i = start; i < end; i++) this.enqueue(this.fanList[i]!);
  }

  read(wire: Wire): 0 | 1 {
    return (this.values[wire] ?? 0) as 0 | 1;
  }

  /** Replaces every wire value with an already settled set. */
  loadValues(values: Uint8Array): void {
    if (values.length !== this.wireCount) throw new Error('wire value count mismatch');
    this.values.set(values);
    this.head = 0;
    this.tail = 0;
    this.queued.fill(0);
  }

  /** Gates that read a wire, as a range of `fanout`. */
  consumers(wire: Wire): Int32Array {
    return this.fanList.subarray(this.fanStart[wire]!, this.fanStart[wire + 1]!);
  }

  /** The longest combinational chain of gates, from source to sink. */
  longestPath(): Gate[] {
    let end = -1;
    for (let g = 0; g < this.gateCount; g++) {
      if (this.raw[g] === 0 && (end < 0 || this.levels[g]! > this.levels[end]!)) end = g;
    }
    const path: Gate[] = [];
    while (end >= 0) {
      path.push(end);
      const want = this.levels[end]! - 1;
      const da = this.driver[this.inA[end]!]!;
      const db = this.driver[this.inB[end]!]!;
      if (want <= 0) break;
      if (da >= 0 && this.raw[da] === 0 && this.levels[da] === want) end = da;
      else end = db;
    }
    return path.reverse();
  }

  gateA(g: Gate): Wire {
    return this.inA[g]!;
  }

  gateB(g: Gate): Wire {
    return this.inB[g]!;
  }

  gateOut(g: Gate): Wire {
    return this.out[g]!;
  }

  settle(): void {
    const queue = this.queue;
    const queued = this.queued;
    const cap = queue.length;
    this.events = 0;
    while (this.head !== this.tail) {
      const g = queue[this.head]!;
      this.head = (this.head + 1) % cap;
      queued[g] = 0;
      const o = this.out[g]!;
      const next = (~(this.values[this.inA[g]!]! & this.values[this.inB[g]!]!)) & 1;
      if (this.values[o] !== next) {
        this.values[o] = next;
        const start = this.fanStart[o]!;
        const end = this.fanStart[o + 1]!;
        for (let i = start; i < end; i++) this.enqueue(this.fanList[i]!);
      }
      this.events++;
      if (this.events > this.gateCount * 500 + 100000) {
        throw new Error('netlist did not settle (oscillation or short circuit)');
      }
    }
  }

  private enqueue(g: Gate): void {
    if (this.queued[g] === 1) return;
    this.queued[g] = 1;
    this.queue[this.tail] = g;
    this.tail = (this.tail + 1) % this.queue.length;
    if (this.tail === this.head) throw new Error('event queue overflow');
  }

  stats(): NetlistStats {
    return { gates: this.gateCount, wires: this.wireCount, criticalPath: this.criticalPath };
  }
}
