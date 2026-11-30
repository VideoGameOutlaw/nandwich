import type { Netlist, Wire } from './gates.ts';
import { buildDatapath, type BlockInfo, type CpuWires, type WireBus } from './datapath.ts';
import { DISPLAY_BASE, DISPLAY_BYTES, INPUT_ADDR, MEMORY_SIZE, TELETYPE_ADDR } from './isa.ts';
import type { ArchitecturalState } from './emulator.ts';
import { CompiledCpu } from './compiled.ts';

export type { BlockInfo, BlockKind, CpuWires, WireBus } from './datapath.ts';

export class DeviceMemory {
  readonly ram = new Uint8Array(MEMORY_SIZE);
  readonly teletype: number[] = [];
  inputPort = 0;

  reset(initial: Uint8Array): void {
    this.ram.fill(0);
    this.ram.set(initial.subarray(0, MEMORY_SIZE));
    this.teletype.length = 0;
  }

  read(addr: number): number {
    const a = addr & 255;
    if (a === INPUT_ADDR) return this.inputPort & 255;
    return this.ram[a] ?? 0;
  }

  write(addr: number, value: number): void {
    const a = addr & 255;
    const v = value & 255;
    if (a === TELETYPE_ADDR) {
      this.teletype.push(v);
      if (this.teletype.length > 4096) this.teletype.splice(0, this.teletype.length - 4096);
      return;
    }
    this.ram[a] = v;
  }

  displayBytes(): Uint8Array {
    return this.ram.slice(DISPLAY_BASE, DISPLAY_BASE + DISPLAY_BYTES);
  }
}

function readBus(net: Netlist, wires: Wire[]): number {
  let value = 0;
  for (let i = 0; i < wires.length; i++) {
    if (net.read(wires[i]!)) value |= 1 << i;
  }
  return value;
}

export class GateCpu {
  readonly netlist: Netlist;
  readonly wires: CpuWires;
  readonly blocks: BlockInfo;
  readonly buses: WireBus[];
  readonly memory = new DeviceMemory();
  private code: Uint16Array = new Uint16Array(256);
  private initialData = new Uint8Array(256);
  private clock = 0;
  private compiled: CompiledCpu | null = null;

  constructor() {
    const built = buildDatapath();
    this.netlist = built.netlist;
    this.wires = built.wires;
    this.blocks = built.blocks;
    this.buses = built.buses;
    this.reset();
  }

  loadProgram(code: Uint16Array | number[], data?: Uint8Array | number[]): void {
    this.code = Uint16Array.from(code as ArrayLike<number>);
    this.initialData = Uint8Array.from((data ?? []) as ArrayLike<number>);
    this.reset();
  }

  reset(): void {
    this.netlist.reset();
    this.memory.reset(this.initialData);
    this.clock = 0;
    this.netlist.setInput(this.wires.clk, 0);
    this.sync();
  }

  setInputPort(value: number): void {
    this.memory.inputPort = value & 255;
    this.sync();
  }

  step(): void {
    if (this.isHalted()) {
      this.sync();
      return;
    }
    const write = this.netlist.read(this.wires.memWrite) === 1;
    const addr = readBus(this.netlist, this.wires.memAddr);
    const data = readBus(this.netlist, this.wires.memDataOut);
    const outWrite = this.netlist.read(this.wires.outWrite) === 1;
    const outData = readBus(this.netlist, this.wires.outData);

    this.clock = 1;
    this.netlist.setInput(this.wires.clk, 1);
    this.netlist.settle();
    if (write) this.memory.write(addr, data);
    if (outWrite) this.memory.write(TELETYPE_ADDR, outData);

    this.clock = 0;
    this.netlist.setInput(this.wires.clk, 0);
    this.netlist.settle();
    this.sync();
  }

  /** Compiles the netlist to WebAssembly. Until then `runFast` is unavailable. */
  async compile(): Promise<void> {
    this.compiled ??= await CompiledCpu.create(this.netlist, this.wires);
  }

  get canRunFast(): boolean {
    return this.compiled !== null;
  }

  /**
   * Runs up to `cycles` clocks in the compiled engine, then writes every wire
   * value back so the event-driven netlist carries on from the same state.
   * Stops early at HLT and before any address marked in `breakpoints`.
   */
  runFast(cycles: number, breakpoints?: Uint8Array): number {
    if (!this.compiled) throw new Error('compile() has not finished');
    return this.compiled.run(this, cycles, breakpoints);
  }

  programWords(): Uint16Array {
    return this.code;
  }

  cyclic(instructions: number): void {
    for (let i = 0; i < instructions; i++) {
      if (this.isHalted()) break;
      this.step();
    }
  }

  /** Instruction fetch, then the asynchronous memory read it asks for. */
  private sync(): void {
    const pc = readBus(this.netlist, this.wires.pc);
    const word = this.code[pc] ?? 0;
    for (let i = 0; i < 16; i++) {
      this.netlist.setInput(this.wires.instr[i]!, ((word >> i) & 1) as 0 | 1);
    }
    for (let i = 0; i < 8; i++) {
      this.netlist.setInput(this.wires.inputPort[i]!, ((this.memory.inputPort >> i) & 1) as 0 | 1);
    }
    this.netlist.settle();
    const data = this.memory.read(readBus(this.netlist, this.wires.memAddr));
    for (let i = 0; i < 8; i++) {
      this.netlist.setInput(this.wires.memDataIn[i]!, ((data >> i) & 1) as 0 | 1);
    }
    this.netlist.settle();
  }

  readRegs(): number[] {
    return this.wires.regs.map((r) => readBus(this.netlist, r));
  }

  readPc(): number {
    return readBus(this.netlist, this.wires.pc);
  }

  readSp(): number {
    return readBus(this.netlist, this.wires.sp);
  }

  readFlags(): { z: number; n: number; c: number } {
    return {
      z: this.netlist.read(this.wires.z),
      n: this.netlist.read(this.wires.n),
      c: this.netlist.read(this.wires.c),
    };
  }

  isHalted(): boolean {
    return this.netlist.read(this.wires.halted) === 1;
  }

  displayBytes(): Uint8Array {
    return this.memory.displayBytes();
  }

  state(): ArchitecturalState {
    const flags = this.readFlags();
    return {
      regs: this.readRegs(),
      pc: this.readPc(),
      sp: this.readSp(),
      z: flags.z,
      n: flags.n,
      c: flags.c,
      halted: this.isHalted(),
      mem: Uint8Array.from(this.memory.ram),
      teletype: this.memory.teletype.slice(),
    };
  }

  clockPhase(): number {
    return this.clock;
  }

  readWire(w: Wire): number {
    return this.netlist.read(w);
  }
}

