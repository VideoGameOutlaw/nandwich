import type { Netlist, Wire } from './gates.ts';
import type { CpuWires } from './datapath.ts';
import type { GateCpu } from './cpu.ts';
import { INPUT_ADDR, TELETYPE_ADDR } from './isa.ts';
import { Code, encodeModule } from './wasm.ts';

// Linear memory map of the generated module.
const RAM = 0;
const PROGRAM = 256;
const BREAKS = 768;
const INPUT = 1024;
const TTY_COUNT = 1028;
const STATE = 1280;
const TTY = 2048;
const TTY_CAPACITY = 4096;
const WIRES = 8192;

interface Exports {
  memory: WebAssembly.Memory;
  run(cycles: number): number;
  probe(): void;
}

type Step = { kind: 'gate'; gate: number } | { kind: 'fetch' } | { kind: 'read' };

/**
 * Levelises the combinational gates together with the two asynchronous device
 * reads, so one pass over the list settles the machine for one clock.
 */
export function schedule(net: Netlist, w: CpuWires): Step[] {
  const steps: Step[] = [{ kind: 'fetch' }];
  const known = new Uint8Array(net.wireCount);
  const mark = (wire: Wire): void => {
    known[wire] = 1;
  };
  for (const ff of net.flipFlops) mark(ff.q);
  for (const wire of net.constants.keys()) mark(wire);
  for (const wire of [...w.instr, ...w.inputPort, w.clk]) mark(wire);
  let waiting = Array.from(net.topological);
  let readDone = false;
  while (waiting.length > 0 || !readDone) {
    const later: number[] = [];
    for (const g of waiting) {
      if (known[net.gateA(g)] && known[net.gateB(g)]) {
        steps.push({ kind: 'gate', gate: g });
        mark(net.gateOut(g));
      } else later.push(g);
    }
    if (!readDone && w.memAddr.every((wire) => known[wire])) {
      steps.push({ kind: 'read' });
      w.memDataIn.forEach(mark);
      readDone = true;
    } else if (later.length === waiting.length) {
      throw new Error('netlist cannot be levelised');
    }
    waiting = later;
  }
  return steps;
}

/** Generates the module: `run` executes clocks, `probe` exposes every wire. */
export function emit(net: Netlist, w: CpuWires): Uint8Array<ArrayBuffer> {
  const steps = schedule(net, w);
  // Locals: 0 is the cycle budget, then scratch, then one local per wire.
  const DONE = 1;
  const PC = 2;
  const TMP = 3;
  const FIRST = 4;
  const local = (wire: Wire): number => FIRST + wire;

  const prologue = (code: Code): void => {
    net.flipFlops.forEach((ff, i) => code.constant(0).load8(STATE + i).set(local(ff.q)));
    for (const [wire, value] of net.constants) code.constant(value).set(local(wire));
    w.inputPort.forEach((wire, i) =>
      code.constant(0).load8(INPUT).constant(i).shrU().constant(1).and().set(local(wire)),
    );
  };
  const pack = (code: Code, wires: Wire[]): void => {
    wires.forEach((wire, i) => {
      code.get(local(wire));
      if (i > 0) code.constant(i).shl().or();
    });
  };
  const unpack = (code: Code, wires: Wire[]): void => {
    wires.forEach((wire, i) => {
      code.get(TMP);
      if (i > 0) code.constant(i).shrU();
      code.constant(1).and().set(local(wire));
    });
  };
  const settle = (code: Code): void => {
    for (const step of steps) {
      if (step.kind === 'fetch') {
        code.get(PC).constant(1).shl().load16(PROGRAM).set(TMP);
        unpack(code, w.instr);
      } else if (step.kind === 'read') {
        pack(code, w.memAddr);
        code.tee(TMP).constant(INPUT_ADDR).eq().ifValue();
        code.constant(0).load8(INPUT).else().get(TMP).load8(RAM).end().set(TMP);
        unpack(code, w.memDataIn);
      } else {
        const a = net.gateA(step.gate);
        const b = net.gateB(step.gate);
        code.get(local(a));
        if (a !== b) code.get(local(b)).and();
        code.constant(1).xor().set(local(net.gateOut(step.gate)));
      }
    }
  };
  const teletype = (code: Code, value: () => void): void => {
    code.constant(0).load32(TTY_COUNT).tee(TMP);
    value();
    code.store8(TTY);
    code.constant(0).get(TMP).constant(1).add().store32(TTY_COUNT);
  };

  const run = new Code();
  prologue(run);
  run.block().loop();
  run.get(DONE).get(0).geS().brIf(1);
  run.get(local(w.halted)).brIf(1);
  // A full teletype buffer hands control back so nothing is lost.
  run.constant(0).load32(TTY_COUNT).constant(TTY_CAPACITY - 2).geS().brIf(1);
  pack(run, w.pc);
  run.set(PC);
  // The first instruction always runs, so resuming from a breakpoint works.
  run.get(DONE).eqz().eqz().get(PC).load8(BREAKS).and().brIf(1);
  settle(run);
  run.get(local(w.memWrite)).if();
  pack(run, w.memAddr);
  run.tee(TMP).constant(TELETYPE_ADDR).eq().if();
  teletype(run, () => pack(run, w.memDataOut));
  run.else().get(TMP);
  pack(run, w.memDataOut);
  run.store8(RAM).end().end();
  run.get(local(w.outWrite)).if();
  teletype(run, () => pack(run, w.outData));
  run.end();
  // Every flip-flop samples D before any of them changes Q.
  for (const ff of net.flipFlops) run.get(local(ff.d));
  for (let i = net.flipFlops.length - 1; i >= 0; i--) run.set(local(net.flipFlops[i]!.q));
  run.get(DONE).constant(1).add().set(DONE);
  run.br(0).end().end();
  net.flipFlops.forEach((ff, i) => run.constant(0).get(local(ff.q)).store8(STATE + i));
  run.get(DONE);

  const probe = new Code();
  prologue(probe);
  pack(probe, w.pc);
  probe.set(PC);
  settle(probe);
  for (let wire = 0; wire < net.wireCount; wire++) {
    probe.constant(0).get(local(wire)).store8(WIRES + wire);
  }

  const locals = FIRST + net.wireCount;
  return encodeModule(
    [
      { name: 'run', params: 1, returnsValue: true, locals, code: run },
      { name: 'probe', params: 0, returnsValue: false, locals: locals + 1, code: probe },
    ],
    1 + Math.ceil((WIRES + net.wireCount) / 65536),
  );
}

/** The netlist translated to straight-line WebAssembly. */
export class CompiledCpu {
  private readonly net: Netlist;
  private readonly wires: CpuWires;
  private readonly api: Exports;
  private readonly bytes: Uint8Array;
  private readonly view: DataView;
  private readonly settled: Uint8Array;
  readonly moduleSize: number;

  private constructor(net: Netlist, wires: CpuWires, api: Exports, size: number) {
    this.net = net;
    this.wires = wires;
    this.api = api;
    this.bytes = new Uint8Array(api.memory.buffer);
    this.view = new DataView(api.memory.buffer);
    this.settled = new Uint8Array(net.wireCount);
    this.moduleSize = size;
  }

  static async create(net: Netlist, wires: CpuWires): Promise<CompiledCpu> {
    const binary = emit(net, wires);
    const { instance } = await WebAssembly.instantiate(binary);
    return new CompiledCpu(net, wires, instance.exports as unknown as Exports, binary.length);
  }

  run(cpu: GateCpu, cycles: number, breakpoints?: Uint8Array): number {
    const { bytes, view, net } = this;
    bytes.set(cpu.memory.ram, RAM);
    const program = cpu.programWords();
    for (let i = 0; i < 256; i++) view.setUint16(PROGRAM + i * 2, program[i] ?? 0, true);
    bytes.fill(0, BREAKS, BREAKS + 256);
    if (breakpoints) for (let i = 0; i < 256; i++) bytes[BREAKS + i] = breakpoints[i] ? 1 : 0;
    bytes[INPUT] = cpu.memory.inputPort;
    net.flipFlops.forEach((ff, i) => {
      bytes[STATE + i] = net.values[ff.q]!;
    });
    let done = 0;
    for (;;) {
      view.setInt32(TTY_COUNT, 0, true);
      done += this.api.run(cycles - done);
      const count = view.getInt32(TTY_COUNT, true);
      for (let i = 0; i < count; i++) cpu.memory.write(TELETYPE_ADDR, bytes[TTY + i]!);
      if (count < TTY_CAPACITY - 2 || done >= cycles) break;
    }
    cpu.memory.ram.set(bytes.subarray(RAM, RAM + 256));
    this.api.probe();
    this.settled.set(bytes.subarray(WIRES, WIRES + net.wireCount));
    this.fillClockedGates();
    net.loadValues(this.settled);
    return done;
  }

  /** Latch internals with the clock low: master open, slave holding. */
  private fillClockedGates(): void {
    const { net, settled } = this;
    settled[this.wires.clk] = 0;
    for (let g = 0; g < net.gateCount; g++) {
      if (net.raw[g] === 1 && net.gateA(g) === this.wires.clk && net.gateB(g) === this.wires.clk) {
        settled[net.gateOut(g)] = 1;
      }
    }
    for (const ff of net.flipFlops) {
      const d = settled[ff.d]!;
      const q = settled[ff.q]!;
      const put = (k: number, value: number): void => {
        settled[net.gateOut(ff.gate + k)] = value;
      };
      put(0, 1 - d);
      put(1, 1 - d);
      put(2, d);
      put(3, d);
      put(4, 1 - d);
      put(5, 1);
      put(6, 1);
      put(7, q);
      put(8, 1 - q);
    }
  }
}
