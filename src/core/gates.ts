export type Wire = number;
export type Gate = number;

export interface NetlistStats {
  gates: number;
  wires: number;
  criticalPath: number;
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

  rawNand(a: Wire, b: Wire, out?: Wire): Wire {
    const o = out ?? this.newWire();
    this.ga.push(a);
    this.gb.push(b);
    this.go.push(o);
    return o;
  }

  nand(a: Wire, b: Wire, out?: Wire): Wire {
    const o = this.rawNand(a, b, out);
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
    const depths = Int32Array.from(this.depths);
    return new Netlist(gA, gB, gO, wireCount, seeds, seedValues, depths);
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
  readonly levels: Int32Array;
  readonly driver: Int32Array;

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
    depths: Int32Array,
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

    const levels = new Int32Array(this.gateCount);
    let maxPath = 0;
    for (let w = 0; w < wireCount; w++) {
      const d = depths[w] ?? 0;
      if (d > maxPath) maxPath = d;
    }
    for (let g = 0; g < this.gateCount; g++) {
      const da = depths[this.inA[g]!] ?? 0;
      const db = depths[this.inB[g]!] ?? 0;
      levels[g] = 1 + (da > db ? da : db);
    }
    this.criticalPath = maxPath;
    this.levels = levels;
    this.driver = new Int32Array(wireCount).fill(-1);
    for (let g = 0; g < this.gateCount; g++) this.driver[this.out[g]!] = g;
    this.order = new Int32Array(this.gateCount);
    for (let g = 0; g < this.gateCount; g++) this.order[g] = g;
    this.order.sort((x, y) => levels[x]! - levels[y]!);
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
