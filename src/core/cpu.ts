import { Circuit, Netlist, type Wire } from './gates.ts';
import {
  claAdder,
  decoder3to8,
  decoder5to32,
  dff,
  incrementer,
  mux4,
  mux8,
  not,
  orAll,
  register,
  registerAlways,
  zeroDetect,
} from './chips.ts';
import {
  CONTROL,
  DISPLAY_BASE,
  DISPLAY_BYTES,
  INPUT_ADDR,
  MEMORY_SIZE,
  OP,
  TELETYPE_ADDR,
  decode,
  type AluOp,
} from './isa.ts';
import type { ArchitecturalState } from './emulator.ts';

export interface WireBus {
  id: string;
  label: string;
  wires: Wire[];
}

export type BlockKind = 'group' | 'gates' | 'memory';

export interface BlockInfo {
  id: string;
  label: string;
  kind: BlockKind;
  gateStart: number;
  gateEnd: number;
  children: BlockInfo[];
  inputs: WireBus[];
  outputs: WireBus[];
}

export interface CpuWires {
  clk: Wire;
  instr: Wire[];
  memDataIn: Wire[];
  inputPort: Wire[];
  pc: Wire[];
  ra: Wire[];
  memAddr: Wire[];
  memDataOut: Wire[];
  memWrite: Wire;
  memRead: Wire;
  outData: Wire[];
  outWrite: Wire;
  halted: Wire;
  z: Wire;
  n: Wire;
  c: Wire;
  regs: Wire[][];
  rdVal: Wire[];
  rsVal: Wire[];
  aluResult: Wire[];
  wdata: Wire[];
  display: Uint8Array;
}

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

function bus(id: string, label: string, wires: Wire[]): WireBus {
  return { id, label, wires };
}

function readBus(net: Netlist, wires: Wire[]): number {
  let value = 0;
  for (let i = 0; i < wires.length; i++) {
    if (net.read(wires[i]!)) value |= 1 << i;
  }
  return value;
}

function drive(c: Circuit, value: Wire, out: Wire): void {
  const n = c.not(value);
  c.nand(n, n, out);
}

interface ControlWires {
  lines: Wire[];
  regWrite: Wire;
  memWrite: Wire;
  memRead: Wire;
  flagWrite: Wire;
  haltSet: Wire;
  outWrite: Wire;
  raLoad: Wire;
  aluSrcImm: Wire;
  wb0: Wire;
  wb1: Wire;
  addrImm: Wire;
  addrRd: Wire;
  storeFromRd: Wire;
  jmp: Wire;
  jz: Wire;
  jnz: Wire;
  jc: Wire;
  jnc: Wire;
  call: Wire;
  ret: Wire;
  alu: Map<AluOp, Wire>;
}

export class GateCpu {
  readonly netlist: Netlist;
  readonly wires: CpuWires;
  readonly blocks: BlockInfo;
  readonly buses: WireBus[];
  readonly memory = new DeviceMemory();
  private code = new Uint16Array(256);
  private initialData = new Uint8Array(256);
  private clock = 0;

  constructor() {
    const built = build();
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
    this.netlist.settle();
  }

  setInputPort(value: number): void {
    this.memory.inputPort = value & 255;
    this.sync();
    this.netlist.settle();
  }

  step(): void {
    if (this.isHalted()) {
      this.sync();
      this.netlist.settle();
      return;
    }
    this.netlist.setInput(this.wires.clk, 0);
    this.sync();
    this.netlist.settle();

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
    this.netlist.settle();
  }

  cyclic(instructions: number): void {
    for (let i = 0; i < instructions; i++) {
      if (this.isHalted()) break;
      this.step();
    }
  }

  private sync(): void {
    const pc = readBus(this.netlist, this.wires.pc);
    const word = this.code[pc] ?? 0;
    for (let i = 0; i < 16; i++) {
      this.netlist.setInput(this.wires.instr[i]!, ((word >> i) & 1) as 0 | 1);
    }
    const addr = readBus(this.netlist, this.wires.memAddr);
    const data = this.memory.read(addr);
    for (let i = 0; i < 8; i++) {
      this.netlist.setInput(this.wires.memDataIn[i]!, ((data >> i) & 1) as 0 | 1);
      this.netlist.setInput(this.wires.inputPort[i]!, ((this.memory.inputPort >> i) & 1) as 0 | 1);
    }
  }

  readRegs(): number[] {
    return this.wires.regs.map((r) => readBus(this.netlist, r));
  }

  readPc(): number {
    return readBus(this.netlist, this.wires.pc);
  }

  readRa(): number {
    return readBus(this.netlist, this.wires.ra);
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
      ra: this.readRa(),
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

interface Built {
  netlist: Netlist;
  wires: CpuWires;
  blocks: BlockInfo;
  buses: WireBus[];
}

function build(): Built {
  const c = new Circuit();
  const childBlocks: BlockInfo[] = [];

  const clk = c.input();
  const instr = Array.from({ length: 16 }, () => c.input());
  const memDataIn = Array.from({ length: 8 }, () => c.input());
  const inputPort = Array.from({ length: 8 }, () => c.input());

  const zero = c.newWire();
  const one = c.newWire();
  c.seed(one, 1);
  const clkBar = c.newWire();
  c.rawNand(clk, clk, clkBar);

  const decoderStart = c.gates;
  const opcode = instr.slice(11, 16);
  const lines = decoder5to32(c, opcode);
  const decoderEnd = c.gates;
  const decoderBlock: BlockInfo = {
    id: 'decoder',
    label: 'Opcode decoder',
    kind: 'gates',
    gateStart: decoderStart,
    gateEnd: decoderEnd,
    children: [],
    inputs: [bus('opcode', 'opcode[4:0]', opcode)],
    outputs: [bus('lines', 'decode lines', lines)],
  };

  const rdAddr = instr.slice(8, 11);
  const rsAddr = instr.slice(5, 8);
  const imm = instr.slice(0, 8);

  const controlStart = c.gates;
  const sig = (pred: (spec: (typeof CONTROL)[number]) => boolean): Wire => {
    const active = lines.filter((_, i) => pred(CONTROL[i]!));
    return active.length === 0 ? zero : orAll(c, active);
  };
  const aluNames: AluOp[] = [
    'add',
    'sub',
    'and',
    'or',
    'xor',
    'shl',
    'shr',
    'passB',
    'passA',
    'not',
    'inc',
    'dec',
  ];
  const alu = new Map<AluOp, Wire>();
  for (const name of aluNames) alu.set(name, sig((spec) => spec.aluOp === name));
  const control: ControlWires = {
    lines,
    regWrite: sig((s) => s.regWrite),
    memWrite: sig((s) => s.memWrite),
    memRead: sig((s) => s.memRead),
    flagWrite: sig((s) => s.flagWrite),
    haltSet: sig((s) => s.halt),
    outWrite: sig((s) => s.outWrite),
    raLoad: sig((s) => s.raLoad),
    aluSrcImm: sig((s) => s.aluSrcImm),
    wb0: sig((s) => (s.wbSel & 1) !== 0),
    wb1: sig((s) => (s.wbSel & 2) !== 0),
    addrImm: sig((s) => s.addrImm),
    addrRd: sig((s) => s.addrRd),
    storeFromRd: sig((s) => s.storeFromRd),
    jmp: sig((s) => s.branch === 'jmp'),
    jz: sig((s) => s.branch === 'jz'),
    jnz: sig((s) => s.branch === 'jnz'),
    jc: sig((s) => s.branch === 'jc'),
    jnc: sig((s) => s.branch === 'jnc'),
    call: sig((s) => s.branch === 'call'),
    ret: sig((s) => s.branch === 'ret'),
    alu,
  };
  const controlEnd = c.gates;
  const aluControlBlock: BlockInfo = {
    id: 'alu-control',
    label: 'ALU control',
    kind: 'gates',
    gateStart: controlStart,
    gateEnd: controlEnd,
    children: [],
    inputs: [bus('opcode-lines', 'decode lines', lines)],
    outputs: [
      bus('reg-write', 'reg write', [control.regWrite]),
      bus('mem-write', 'mem write', [control.memWrite]),
      bus('flags-write', 'flag write', [control.flagWrite]),
    ],
  };

  const wdata = Array.from({ length: 8 }, () => c.newWire());
  const regStart = c.gates;
  const writeLines = decoder3to8(c, rdAddr);
  const regs: Wire[][] = [];
  const registerChildren: BlockInfo[] = [];
  for (let i = 0; i < 8; i++) {
    const start = c.gates;
    const load = c.and(writeLines[i]!, control.regWrite);
    const q = register(c, clk, clkBar, wdata, load);
    regs.push(q);
    const end = c.gates;
    registerChildren.push({
      id: `reg${i}`,
      label: `R${i}`,
      kind: 'gates',
      gateStart: start,
      gateEnd: end,
      children: [],
      inputs: [
        bus(`reg${i}-d`, 'write data', wdata),
        bus(`reg${i}-we`, 'write enable', [load]),
      ],
      outputs: [bus(`reg${i}-q`, `R${i} value`, q)],
    });
  }
  const readAStart = c.gates;
  const rdVal = Array.from({ length: 8 }, (_, bit) =>
    mux8(c, rdAddr, regs.map((r) => r[bit]!)),
  );
  const readAEnd = c.gates;
  const readBStart = c.gates;
  const rsVal = Array.from({ length: 8 }, (_, bit) =>
    mux8(c, rsAddr, regs.map((r) => r[bit]!)),
  );
  const readBEnd = c.gates;
  const regEnd = c.gates;
  const regFileBlock: BlockInfo = {
    id: 'regfile',
    label: 'Register file',
    kind: 'group',
    gateStart: regStart,
    gateEnd: regEnd,
    children: [
      ...registerChildren,
      {
        id: 'read-a',
        label: 'Read port A',
        kind: 'gates',
        gateStart: readAStart,
        gateEnd: readAEnd,
        children: [],
        inputs: [bus('read-a-sel', 'rd', rdAddr)],
        outputs: [bus('read-a-out', 'rd value', rdVal)],
      },
      {
        id: 'read-b',
        label: 'Read port B',
        kind: 'gates',
        gateStart: readBStart,
        gateEnd: readBEnd,
        children: [],
        inputs: [bus('read-b-sel', 'rs', rsAddr)],
        outputs: [bus('read-b-out', 'rs value', rsVal)],
      },
    ],
    inputs: [
      bus('write-addr', 'write address', rdAddr),
      bus('write-data', 'write data', wdata),
      bus('write-enable', 'write enable', [control.regWrite]),
    ],
    outputs: [bus('rd', 'rd value', rdVal), bus('rs', 'rs value', rsVal)],
  };
  childBlocks.push(regFileBlock);

  const aluStart = c.gates;
  const bIn = imm.map((bit, i) => c.mux(control.aluSrcImm, rsVal[i]!, bit));
  const addStart = c.gates;
  const add = claAdder(c, rdVal, bIn, zero);
  const addEnd = c.gates;

  const notB = bIn.map((bit) => c.not(bit));
  const sub = claAdder(c, rdVal, notB, one);
  const ones = Array.from({ length: 8 }, () => one);
  const dec = claAdder(c, rdVal, ones, zero);
  const inc = incrementer(c, rdVal);

  const logicStart = c.gates;
  const andBits = rdVal.map((bit, i) => c.and(bit, bIn[i]!));
  const orBits = rdVal.map((bit, i) => c.or(bit, bIn[i]!));
  const xorBits = rdVal.map((bit, i) => c.xor(bit, bIn[i]!));
  const notBits = rdVal.map((bit) => c.not(bit));
  const logicEnd = c.gates;

  const shlBits = [zero, ...rdVal.slice(0, 7)];
  const shrBits = [...rdVal.slice(1, 8), zero];
  const passA = rdVal;
  const passB = bIn;

  const aluStartMux = c.gates;
  const aluOps: Array<{ sel: Wire; bits: Wire[]; carry?: Wire }> = [
    { sel: alu.get('add')!, bits: add.sum, carry: add.carry },
    { sel: alu.get('sub')!, bits: sub.sum, carry: sub.carry },
    { sel: alu.get('and')!, bits: andBits },
    { sel: alu.get('or')!, bits: orBits },
    { sel: alu.get('xor')!, bits: xorBits },
    { sel: alu.get('shl')!, bits: shlBits, carry: rdVal[7]! },
    { sel: alu.get('shr')!, bits: shrBits, carry: rdVal[0]! },
    { sel: alu.get('passB')!, bits: passB },
    { sel: alu.get('passA')!, bits: passA },
    { sel: alu.get('not')!, bits: notBits },
    { sel: alu.get('inc')!, bits: inc.sum, carry: inc.carry },
    { sel: alu.get('dec')!, bits: dec.sum, carry: dec.carry },
  ];
  const aluResult = Array.from({ length: 8 }, (_, bit) => {
    const terms = aluOps.map((op) => c.and(op.sel, op.bits[bit]!));
    return orAll(c, terms);
  });
  const carryTerms = aluOps
    .filter((op) => op.carry !== undefined)
    .map((op) => c.and(op.sel, op.carry!));
  const carryOut = carryTerms.length === 0 ? zero : orAll(c, carryTerms);
  const zAlu = zeroDetect(c, aluResult);
  const nAlu = aluResult[7]!;
  const aluEnd = c.gates;
  const aluBlock: BlockInfo = {
    id: 'alu',
    label: 'ALU',
    kind: 'group',
    gateStart: aluStart,
    gateEnd: aluEnd,
    children: [
      {
        id: 'cla',
        label: 'Carry-lookahead adder',
        kind: 'gates',
        gateStart: addStart,
        gateEnd: addEnd,
        children: [],
        inputs: [bus('alu-a', 'A', rdVal), bus('alu-b', 'B', bIn)],
        outputs: [bus('alu-sum', 'sum', add.sum), bus('alu-carry', 'carry', [add.carry])],
      },
      {
        id: 'logic',
        label: 'Logic unit',
        kind: 'gates',
        gateStart: logicStart,
        gateEnd: logicEnd,
        children: [],
        inputs: [bus('logic-a', 'A', rdVal), bus('logic-b', 'B', bIn)],
        outputs: [bus('logic-out', 'logic result', [...andBits, ...orBits])],
      },
      {
        id: 'result-mux',
        label: 'Result mux',
        kind: 'gates',
        gateStart: aluStartMux,
        gateEnd: aluEnd,
        children: [],
        inputs: [bus('op-select', 'operation', [...alu.values()])],
        outputs: [bus('alu-result', 'result', aluResult)],
      },
    ],
    inputs: [bus('alu-a', 'A', rdVal), bus('alu-b', 'B', bIn)],
    outputs: [
      bus('alu-result', 'result', aluResult),
      bus('alu-flags', 'Z N C', [zAlu, nAlu, carryOut]),
    ],
  };
  childBlocks.push(aluBlock);

  const flagsStart = c.gates;
  const zFlag = register(c, clk, clkBar, [zAlu], control.flagWrite)[0]!;
  const nFlag = register(c, clk, clkBar, [nAlu], control.flagWrite)[0]!;
  const cFlag = register(c, clk, clkBar, [carryOut], control.flagWrite)[0]!;
  const flagsEnd = c.gates;
  const flagsBlock: BlockInfo = {
    id: 'flags',
    label: 'Flags',
    kind: 'gates',
    gateStart: flagsStart,
    gateEnd: flagsEnd,
    children: [],
    inputs: [bus('flag-in', 'Z N C in', [zAlu, nAlu, carryOut])],
    outputs: [bus('flag-out', 'Z N C', [zFlag, nFlag, cFlag])],
  };

  const wbStart = c.gates;
  const wbInputs: Wire[][] = [aluResult, memDataIn, imm, inputPort];
  for (let bit = 0; bit < 8; bit++) {
    const selected = mux4(c, [control.wb0, control.wb1], wbInputs.map((b) => b[bit]!));
    drive(c, selected, wdata[bit]!);
  }
  const wbEnd = c.gates;

  const pcStart = c.gates;
  const pcD = Array.from({ length: 8 }, () => c.newWire());
  const pcQ = registerAlways(c, clk, clkBar, pcD);
  const incStart = c.gates;
  const pcPlus1 = incrementer(c, pcQ);
  const incEnd = c.gates;
  const raStart = c.gates;
  const raQ = register(c, clk, clkBar, pcPlus1.sum, control.raLoad);
  const raEnd = c.gates;
  const haltStart = c.gates;
  const haltD = c.newWire();
  const haltQ = dff(c, haltD, clk, clkBar);
  const haltNext = c.or(haltQ, control.haltSet);
  drive(c, haltNext, haltD);
  const haltEnd = c.gates;

  const notZ = c.not(zFlag);
  const notC = c.not(cFlag);
  const branchStart = c.gates;
  const branchTaken = orAll(c, [
    control.jmp,
    control.call,
    c.and(control.jz, zFlag),
    c.and(control.jnz, notZ),
    c.and(control.jc, cFlag),
    c.and(control.jnc, notC),
  ]);
  const normal = pcPlus1.sum.map((bit, i) => c.mux(branchTaken, bit, imm[i]!));
  const pcNext = normal.map((bit, i) => c.mux(control.ret, bit, raQ[i]!));
  const pcKeep = pcNext.map((bit, i) => c.mux(haltQ, bit, pcQ[i]!));
  for (let bit = 0; bit < 8; bit++) drive(c, pcKeep[bit]!, pcD[bit]!);
  const branchEnd = c.gates;

  const pcMuxBlock: BlockInfo = {
    id: 'next-pc',
    label: 'Next-PC mux',
    kind: 'gates',
    gateStart: branchStart,
    gateEnd: branchEnd,
    children: [],
    inputs: [bus('branch-in', 'target / return', [...imm, ...raQ])],
    outputs: [bus('pc-next', 'next PC', pcKeep)],
  };
  const pcBlock: BlockInfo = {
    id: 'pc',
    label: 'Program counter',
    kind: 'group',
    gateStart: pcStart,
    gateEnd: branchEnd,
    children: [
      {
        id: 'incrementer',
        label: 'PC incrementer',
        kind: 'gates',
        gateStart: incStart,
        gateEnd: incEnd,
        children: [],
        inputs: [bus('pc-in', 'PC', pcQ)],
        outputs: [bus('pc-plus', 'PC + 1', pcPlus1.sum)],
      },
      {
        id: 'pc-register',
        label: 'PC register',
        kind: 'gates',
        gateStart: pcStart,
        gateEnd: pcStart + 8 * 10,
        children: [],
        inputs: [bus('pc-d', 'next PC', pcD)],
        outputs: [bus('pc-q', 'PC', pcQ)],
      },
      {
        id: 'ra-register',
        label: 'Return register',
        kind: 'gates',
        gateStart: raStart,
        gateEnd: raEnd,
        children: [],
        inputs: [bus('ra-d', 'return address', pcPlus1.sum)],
        outputs: [bus('ra-q', 'RA', raQ)],
      },
      {
        id: 'halt',
        label: 'Halt latch',
        kind: 'gates',
        gateStart: haltStart,
        gateEnd: haltEnd,
        children: [],
        inputs: [],
        outputs: [bus('halt-q', 'halted', [haltQ])],
      },
      pcMuxBlock,
    ],
    inputs: [bus('pc-in', 'PC', pcQ)],
    outputs: [bus('pc-out', 'PC', pcQ), bus('ra-out', 'RA', raQ)],
  };
  childBlocks.push(pcBlock);

  const memAddrStart = c.gates;
  const addrBase = Array.from({ length: 8 }, (_, bit) =>
    c.mux(control.addrRd, rsVal[bit]!, rdVal[bit]!),
  );
  const memAddr = Array.from({ length: 8 }, (_, bit) =>
    c.mux(control.addrImm, addrBase[bit]!, imm[bit]!),
  );
  const memDataOut = Array.from({ length: 8 }, (_, bit) =>
    c.mux(control.storeFromRd, rsVal[bit]!, rdVal[bit]!),
  );
  const outData = rdVal;
  const memAddrEnd = c.gates;
  const busBlock: BlockInfo = {
    id: 'buses',
    label: 'Address and data buses',
    kind: 'gates',
    gateStart: memAddrStart,
    gateEnd: memAddrEnd,
    children: [],
    inputs: [bus('addr-a', 'rd', rdVal), bus('addr-b', 'rs', rsVal), bus('addr-i', 'imm', imm)],
    outputs: [bus('mem-addr', 'address', memAddr), bus('mem-data', 'data out', memDataOut)],
  };
  childBlocks.push(busBlock);

  const controlBlock: BlockInfo = {
    id: 'control',
    label: 'Control unit',
    kind: 'group',
    gateStart: Math.min(decoderStart, controlStart, branchStart),
    gateEnd: Math.max(decoderEnd, controlEnd, branchEnd),
    children: [
      decoderBlock,
      aluControlBlock,
      {
        id: 'branch-control',
        label: 'Branch control',
        kind: 'gates',
        gateStart: branchStart - 2,
        gateEnd: branchEnd,
        children: [],
        inputs: [bus('flag-in', 'Z N C', [zFlag, nFlag, cFlag])],
        outputs: [bus('branch-taken', 'branch taken', [branchTaken])],
      },
      flagsBlock,
    ],
    inputs: [bus('instr', 'instruction', instr)],
    outputs: [bus('controls', 'control lines', [...alu.values(), control.regWrite])],
  };

  const memoryBlock: BlockInfo = {
    id: 'memory',
    label: 'RAM, display, teletype',
    kind: 'memory',
    gateStart: 0,
    gateEnd: 0,
    children: [],
    inputs: [bus('mem-addr', 'address', memAddr), bus('mem-data-out', 'data in', memDataOut)],
    outputs: [bus('mem-data-in', 'data out', memDataIn), bus('display', 'display', [])],
  };

  const cpuChildren = [controlBlock, regFileBlock, aluBlock, pcBlock, busBlock, memoryBlock];
  const cpuBlock: BlockInfo = {
    id: 'cpu',
    label: 'Nandwich CPU',
    kind: 'group',
    gateStart: 0,
    gateEnd: c.gates,
    children: cpuChildren,
    inputs: [bus('instr', 'instruction', instr), bus('mem-in', 'memory data', memDataIn)],
    outputs: [
      bus('pc', 'PC', pcQ),
      bus('addr', 'address', memAddr),
      bus('data', 'data out', memDataOut),
      bus('display', 'display', []),
    ],
  };

  const netlist = c.build();
  const wires: CpuWires = {
    clk,
    instr,
    memDataIn,
    inputPort,
    pc: pcQ,
    ra: raQ,
    memAddr,
    memDataOut,
    memWrite: control.memWrite,
    memRead: control.memRead,
    outData,
    outWrite: control.outWrite,
    halted: haltQ,
    z: zFlag,
    n: nFlag,
    c: cFlag,
    regs,
    rdVal,
    rsVal,
    aluResult,
    wdata,
    display: new Uint8Array(DISPLAY_BYTES),
  };

  const buses: WireBus[] = [
    bus('instr-bus', 'instruction', instr),
    bus('rd-bus', 'rd value', rdVal),
    bus('rs-bus', 'rs value', rsVal),
    bus('alu-bus', 'ALU result', aluResult),
    bus('addr-bus', 'address', memAddr),
    bus('data-bus', 'write data', memDataOut),
    bus('mem-bus', 'memory read', memDataIn),
    bus('pc-bus', 'PC', pcQ),
    bus('ra-bus', 'return address', raQ),
    bus('flag-bus', 'Z N C', [zFlag, nFlag, cFlag]),
  ];

  return { netlist, wires, blocks: cpuBlock, buses };
}

export { OP, decode };
