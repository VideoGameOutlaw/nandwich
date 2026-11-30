import { Circuit, type Netlist, type Wire } from './gates.ts';
import {
  andAll,
  cla4,
  decoder3to8,
  decrementer,
  dff,
  incrementer,
  mux4,
  mux8,
  orAll,
  registerBit,
  zeroDetect,
} from './chips.ts';
import { CONTROL, DISPLAY_BYTES, type AluOp } from './isa.ts';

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
  /** Columns when the children are an array of similar cells. */
  columns?: number;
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
  sp: Wire[];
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

export interface Datapath {
  netlist: Netlist;
  wires: CpuWires;
  blocks: BlockInfo;
  buses: WireBus[];
}

function bus(id: string, label: string, wires: Wire[]): WireBus {
  return { id, label, wires };
}

/** Joins a computed value onto a wire that was declared before its driver. */
function drive(c: Circuit, value: Wire, out: Wire): void {
  const n = c.not(value);
  c.nand(n, n, out);
}

/**
 * Builds the whole computer. Every block is a contiguous range of gates, so
 * the schematic can be derived from the netlist without any extra markup.
 */
export function buildDatapath(): Datapath {
  const c = new Circuit();
  const stack: BlockInfo[] = [];

  function block<T>(
    id: string,
    label: string,
    make: () => T,
    options: { columns?: number; ports?: WireBus[] } = {},
  ): T {
    const info: BlockInfo = {
      id,
      label,
      kind: 'gates',
      gateStart: c.gates,
      gateEnd: c.gates,
      children: [],
      inputs: options.ports ?? [],
      outputs: [],
    };
    if (options.columns !== undefined) info.columns = options.columns;
    stack[stack.length - 1]?.children.push(info);
    stack.push(info);
    const result = make();
    stack.pop();
    info.gateEnd = c.gates;
    if (info.children.length > 0) info.kind = 'group';
    if (stack.length === 0) root = info;
    return result;
  }
  let root: BlockInfo | undefined;

  const wiresN = (n: number): Wire[] => Array.from({ length: n }, () => c.newWire());
  const clk = c.input();
  const instr = wiresN(16);
  const memDataIn = wiresN(8);
  const inputPort = wiresN(8);
  const zero = c.constant(0);
  const one = c.constant(1);
  const clkBar = c.newWire();
  const opcode = instr.slice(11, 16);
  const rdAddr = instr.slice(8, 11);
  const rsAddr = instr.slice(5, 8);
  const imm = instr.slice(0, 8);
  const wdata = wiresN(8);
  const pcD = wiresN(8);

  const built = block('cpu', 'Nandwich CPU', () => {
    c.rawNand(clk, clk, clkBar);

    const control = block('control', 'Control unit', () => {
      const lines = block('decoder', 'Opcode decoder', () => {
        const lits = block('literals', 'Literals', () =>
          [...opcode, imm[0]!, imm[1]!].map((w) => ({ t: w, f: c.not(w) })),
        );
        const out: Wire[] = [];
        for (let part = 0; part < 4; part++) {
          block(`lines${part}`, `Lines ${part * 8} to ${part * 8 + 7}`, () => {
            const high = c.and(
              part & 1 ? lits[3]!.t : lits[3]!.f,
              part & 2 ? lits[4]!.t : lits[4]!.f,
            );
            for (let n = 0; n < 8; n++) {
              const low = [0, 1, 2].map((i) => ((n >> i) & 1 ? lits[i]!.t : lits[i]!.f));
              out.push(andAll(c, [...low, high]));
            }
          });
        }
        block('stack-lines', 'Stack function', () => {
          const ext = out.pop()!;
          for (let fn = 0; fn < 4; fn++) {
            out.push(andAll(c, [fn & 1 ? lits[5]!.t : lits[5]!.f, fn & 2 ? lits[6]!.t : lits[6]!.f, ext]));
          }
        });
        return { out, lits };
      });
      const sig = (pred: (spec: (typeof CONTROL)[number]) => boolean): Wire => {
        const active = lines.out.filter((_, i) => pred(CONTROL[i]!));
        return active.length === 0 ? zero : orAll(c, active);
      };
      const alu = new Map<AluOp, Wire>();
      block('alu-control', 'ALU control', () => {
        const names: AluOp[] = ['add', 'sub', 'and', 'or', 'xor', 'shl', 'shr', 'passB', 'not', 'inc', 'dec'];
        for (const name of names) alu.set(name, sig((s) => s.aluOp === name));
      });
      const s1 = block('write-control', 'Write control', () => ({
        regWrite: sig((s) => s.regWrite),
        flagWrite: sig((s) => s.flagWrite),
        memWrite: sig((s) => s.memWrite),
        memRead: sig((s) => s.memRead),
        haltSet: sig((s) => s.halt),
        outWrite: sig((s) => s.outWrite),
      }));
      const s2 = block('mux-control', 'Mux selects', () => ({
        aluSrcImm: sig((s) => s.aluSrcImm),
        wb0: sig((s) => (s.wbSel & 1) !== 0),
        wb1: sig((s) => (s.wbSel & 2) !== 0),
        addrImm: sig((s) => s.addrImm),
        addrRd: sig((s) => s.addrRd),
        storeFromRd: sig((s) => s.storeFromRd),
        spPush: sig((s) => s.stack === 'push'),
        spPop: sig((s) => s.stack === 'pop'),
        spSet: sig((s) => s.stack === 'set'),
        spRead: sig((s) => s.spRead),
        storePc: sig((s) => s.storePc),
        jmp: sig((s) => s.branch === 'jmp'),
        jz: sig((s) => s.branch === 'jz'),
        jnz: sig((s) => s.branch === 'jnz'),
        jc: sig((s) => s.branch === 'jc'),
        jnc: sig((s) => s.branch === 'jnc'),
        call: sig((s) => s.branch === 'call'),
        ret: sig((s) => s.branch === 'ret'),
      }));
      return { lines: lines.out, lits: lines.lits, alu, ...s1, ...s2 };
    });

    const rf = block('regfile', 'Register file', () => {
      const writeLines = block('write-decoder', 'Write decoder', () =>
        decoder3to8(c, rdAddr).map((w) => c.and(w, control.regWrite)),
      );
      const regs = block(
        'registers',
        'Registers',
        () =>
          writeLines.map((load, i) =>
            block(`reg${i}`, `R${i}`, () =>
              wdata.map((bit, k) =>
                block(`reg${i}b${k}`, `R${i}[${k}]`, () => registerBit(c, clk, clkBar, bit, load), {
                  ports: [bus('d', 'D', [bit]), bus('load', 'load', [load])],
                }),
              ), { columns: 2 }),
          ),
        { columns: 2 },
      );
      const port = (id: string, label: string, sel: Wire[]): Wire[] =>
        block(id, label, () =>
          Array.from({ length: 8 }, (_, bit) =>
            block(`${id}${bit}`, `Bit ${bit}`, () => mux8(c, sel, regs.map((r) => r[bit]!)), {
              ports: regs.map((r, i) => bus(`r${i}`, `R${i}`, [r[bit]!])),
            }),
          ), { columns: 2 });
      return { regs, rdVal: port('read-a', 'Read port A', rdAddr), rsVal: port('read-b', 'Read port B', rsAddr) };
    });
    const { regs, rdVal, rsVal } = rf;

    const adder = (id: string, label: string, a: Wire[], b: () => Wire[], cin: Wire) =>
      block(id, label, () => {
        const bw = b();
        const low = block(`${id}-lo`, 'Lookahead 3:0', () => cla4(c, a.slice(0, 4), bw.slice(0, 4), cin));
        const high = block(`${id}-hi`, 'Lookahead 7:4', () => cla4(c, a.slice(4), bw.slice(4), low.carry));
        return { sum: [...low.sum, ...high.sum], carry: high.carry, mid: low.carry };
      });

    const alu = block('alu', 'ALU', () => {
      const bIn = block('operand-b', 'Operand B', () => {
        const ns = c.not(control.aluSrcImm);
        return imm.map((bit, i) => c.nand(c.nand(rsVal[i]!, ns), c.nand(bit, control.aluSrcImm)));
      });
      const add = adder('cla', 'Carry-lookahead adder', rdVal, () => bIn, zero);
      const sub = adder(
        'sub',
        'Subtractor',
        rdVal,
        () => block('sub-not', 'Invert B', () => bIn.map((b) => c.not(b))),
        one,
      );
      const inc = block('inc', 'Increment', () => incrementer(c, rdVal));
      const dec = block('dec', 'Decrement', () => {
        const r = decrementer(c, rdVal);
        return { sum: r.sum, carry: c.not(r.carry) };
      });
      const logic = block('logic', 'Logic unit', () =>
        rdVal.map((a, i) =>
          block(`logic${i}`, `Bit ${i}`, () => ({
            and: c.and(a, bIn[i]!),
            or: c.or(a, bIn[i]!),
            xor: c.xor(a, bIn[i]!),
            not: c.not(a),
          }), { ports: [bus('a', 'A', [a]), bus('b', 'B', [bIn[i]!])] }),
        ), { columns: 2 });
      const at = (name: AluOp): Wire => control.alu.get(name)!;
      const ops: Array<{ name: AluOp; bits: Wire[]; carry?: Wire }> = [
        { name: 'add', bits: add.sum, carry: add.carry },
        { name: 'sub', bits: sub.sum, carry: sub.carry },
        { name: 'and', bits: logic.map((l) => l.and) },
        { name: 'or', bits: logic.map((l) => l.or) },
        { name: 'xor', bits: logic.map((l) => l.xor) },
        { name: 'shl', bits: [zero, ...rdVal.slice(0, 7)], carry: rdVal[7]! },
        { name: 'shr', bits: [...rdVal.slice(1, 8), zero], carry: rdVal[0]! },
        { name: 'passB', bits: bIn },
        { name: 'not', bits: logic.map((l) => l.not) },
        { name: 'inc', bits: inc.sum, carry: inc.carry },
        { name: 'dec', bits: dec.sum, carry: dec.carry },
      ];
      const result = block('result-mux', 'Result mux', () =>
        Array.from({ length: 8 }, (_, bit) =>
          block(`result${bit}`, `Bit ${bit}`, () =>
            orAll(c, ops.map((op) => c.and(op.bits[bit]!, at(op.name)))), {
            ports: ops.map((op) => bus(`in-${op.name}`, op.name, [op.bits[bit]!])),
          }),
        ), { columns: 2 });
      const carry = block('carry-mux', 'Carry select', () =>
        orAll(c, ops.filter((op) => op.carry !== undefined).map((op) => c.and(op.carry!, at(op.name)))),
      );
      const z = block('zero-detect', 'Zero detect', () => zeroDetect(c, result));
      return { bIn, logic, add, sub, inc, dec, result, carry, z };
    });

    const flags = block('flags', 'Flags', () =>
      (['Z', 'N', 'C'] as const).map((name, i) => {
        const d = [alu.z, alu.result[7]!, alu.carry][i]!;
        return block(`flag${name}`, name, () => registerBit(c, clk, clkBar, d, control.flagWrite), {
          ports: [bus('d', 'D', [d]), bus('load', 'load', [control.flagWrite])],
        });
      }), { columns: 1 });
    const [zFlag, nFlag, cFlag] = flags as [Wire, Wire, Wire];

    const pc = block('pc', 'Program counter', () => {
      const q = block('pc-register', 'PC register', () =>
        pcD.map((d, i) =>
          block(`pcb${i}`, `PC[${i}]`, () => dff(c, d, clk, clkBar), { ports: [bus('d', 'D', [d])] }),
        ), { columns: 2 });
      const plus = block('incrementer', 'PC incrementer', () => incrementer(c, q).sum);
      const haltQ = block('halt', 'Halt latch', () => {
        const haltD = c.newWire();
        const hq = dff(c, haltD, clk, clkBar);
        drive(c, c.or(hq, control.haltSet), haltD);
        return hq;
      });
      const taken = block('branch-control', 'Branch control', () =>
        orAll(c, [
          control.jmp,
          control.call,
          c.and(control.jz, zFlag),
          c.and(control.jnz, c.not(zFlag)),
          c.and(control.jc, cFlag),
          c.and(control.jnc, c.not(cFlag)),
        ]),
      );
      block('next-pc', 'Next-PC mux', () => {
        for (let i = 0; i < 8; i++) {
          block(`next${i}`, `Bit ${i}`, () => {
            const normal = c.mux(taken, plus[i]!, imm[i]!);
            const next = c.mux(control.ret, normal, memDataIn[i]!);
            drive(c, c.mux(haltQ, next, q[i]!), pcD[i]!);
          }, {
            ports: [
              bus('plus', 'PC + 1', [plus[i]!]),
              bus('target', 'target', [imm[i]!]),
              bus('ret', 'popped', [memDataIn[i]!]),
              bus('hold', 'PC', [q[i]!]),
            ],
          });
        }
      }, { columns: 2 });
      return { q, plus, haltQ };
    });

    const sp = block('stack', 'Stack pointer', () => {
      const d = wiresN(8);
      const load = wiresN(1)[0]!;
      const q = block('sp-register', 'SP register', () =>
        d.map((bit, i) =>
          block(`spb${i}`, `SP[${i}]`, () => registerBit(c, clk, clkBar, bit, load), {
            ports: [bus('d', 'D', [bit]), bus('load', 'load', [load])],
          }),
        ), { columns: 2 });
      const up = block('sp-inc', 'SP + 1', () => incrementer(c, q).sum);
      const down = block('sp-dec', 'SP - 1', () => decrementer(c, q).sum);
      block('sp-next', 'Next SP', () => {
        block('sp-load', 'SP load', () => drive(c, orAll(c, [control.spPush, control.spPop, control.spSet]), load));
        for (let i = 0; i < 8; i++) {
          block(`spn${i}`, `Bit ${i}`, () => {
            const step = c.mux(control.spPush, up[i]!, down[i]!);
            drive(c, c.mux(control.spSet, step, rdVal[i]!), d[i]!);
          });
        }
      });
      return { q, down };
    });

    const mem = block('buses', 'Address, data and writeback', () => {
      const useSp = block('sp-select', 'Use SP', () => c.or(control.spPush, control.spPop));
      const addr = block('mem-address', 'Memory address', () =>
        Array.from({ length: 8 }, (_, i) =>
          block(`addr${i}`, `A${i}`, () => {
            const base = c.mux(control.addrRd, rsVal[i]!, rdVal[i]!);
            const direct = c.mux(control.addrImm, base, imm[i]!);
            const stackAddr = c.mux(control.spPush, sp.q[i]!, sp.down[i]!);
            return c.mux(useSp, direct, stackAddr);
          }),
        ), { columns: 2 });
      const data = block('mem-data', 'Store data', () =>
        Array.from({ length: 8 }, (_, i) =>
          block(`store${i}`, `D${i}`, () =>
            c.mux(control.storePc, c.mux(control.storeFromRd, rsVal[i]!, rdVal[i]!), pc.plus[i]!)),
        ), { columns: 2 });
      block('writeback', 'Writeback', () => {
        for (let i = 0; i < 8; i++) {
          block(`wb${i}`, `W${i}`, () => {
            const portBit = c.mux(control.spRead, inputPort[i]!, sp.q[i]!);
            const value = mux4(c, [control.wb0, control.wb1], [alu.result[i]!, memDataIn[i]!, imm[i]!, portBit]);
            drive(c, value, wdata[i]!);
          });
        }
      }, { columns: 2 });
      return { addr, data };
    });

    return { control, regs, rdVal, rsVal, alu, zFlag, nFlag, cFlag, pc, sp, mem };
  });

  const { control, regs, rdVal, rsVal, alu, zFlag, nFlag, cFlag, pc, sp, mem } = built;
  root!.children.push({
    id: 'memory',
    label: 'RAM, display, teletype',
    kind: 'memory',
    gateStart: 0,
    gateEnd: 0,
    children: [],
    inputs: [bus('mem-addr', 'address', mem.addr), bus('mem-data-out', 'data in', mem.data)],
    outputs: [bus('mem-data-in', 'data out', memDataIn)],
  });

  const wires: CpuWires = {
    clk,
    instr,
    memDataIn,
    inputPort,
    pc: pc.q,
    sp: sp.q,
    memAddr: mem.addr,
    memDataOut: mem.data,
    memWrite: control.memWrite,
    memRead: control.memRead,
    outData: rdVal,
    outWrite: control.outWrite,
    halted: pc.haltQ,
    z: zFlag,
    n: nFlag,
    c: cFlag,
    regs,
    rdVal,
    rsVal,
    aluResult: alu.result,
    wdata,
    display: new Uint8Array(DISPLAY_BYTES),
  };

  // Display names. Earlier entries win when a wire belongs to several buses.
  const single = (id: string, label: string, w: Wire): WireBus => bus(id, label, [w]);
  const buses: WireBus[] = [
    single('clk', 'clk', clk),
    single('clkn', 'clk̅', clkBar),
    bus('op-bus', 'op', opcode),
    bus('rd-field', 'rd', rdAddr),
    bus('imm-bus', 'imm', imm),
    bus('rd-bus', 'rd value', rdVal),
    bus('rs-bus', 'rs value', rsVal),
    bus('alu-bus', 'result', alu.result),
    bus('addr-bus', 'address', mem.addr),
    bus('data-bus', 'store', mem.data),
    bus('wb-bus', 'write', wdata),
    bus('mem-bus', 'mem read', memDataIn),
    bus('in-bus', 'input', inputPort),
    bus('pc-bus', 'PC', pc.q),
    bus('pcd-bus', 'next PC', pcD),
    bus('pc1-bus', 'PC + 1', pc.plus),
    bus('sp-bus', 'SP', sp.q),
    bus('sp1-bus', 'SP - 1', sp.down),
    bus('flag-bus', 'Z N C', [zFlag, nFlag, cFlag]),
    bus('b-bus', 'B', alu.bIn),
    bus('add-bus', 'sum', [...alu.add.sum, alu.add.carry]),
    bus('sub-bus', 'diff', [...alu.sub.sum, alu.sub.carry]),
    single('add-mid', 'c4', alu.add.mid),
    single('sub-mid', 'c4', alu.sub.mid),
    bus('and-bus', 'and', alu.logic.map((l) => l.and)),
    bus('or-bus', 'or', alu.logic.map((l) => l.or)),
    bus('xor-bus', 'xor', alu.logic.map((l) => l.xor)),
    bus('not-bus', 'not', alu.logic.map((l) => l.not)),
    bus('inc-bus', 'inc', [...alu.inc.sum, alu.inc.carry]),
    bus('dec-bus', 'dec', [...alu.dec.sum, alu.dec.carry]),
    single('z-in', 'zero', alu.z),
    single('c-in', 'carry', alu.carry),
    single('halt', 'halted', pc.haltQ),
    ...regs.map((r, i) => bus(`r${i}-bus`, `R${i}`, r)),
    ...[...control.alu].map(([name, w]) => single(`op-${name}`, name, w)),
    ...(
      [
        'regWrite', 'flagWrite', 'memWrite', 'memRead', 'haltSet', 'outWrite', 'aluSrcImm', 'wb0', 'wb1',
        'addrImm', 'addrRd', 'storeFromRd', 'spPush', 'spPop', 'spSet', 'spRead', 'storePc',
        'jmp', 'jz', 'jnz', 'jc', 'jnc', 'call', 'ret',
      ] as const
    ).map((name) => single(`s-${name}`, name, control[name])),
    bus('not-op', 'not op', control.lits.slice(0, 5).map((l) => l.f)),
    bus('not-fn', 'not fn', control.lits.slice(5).map((l) => l.f)),
    bus('line-bus', 'line', control.lines),
    bus('instr-bus', 'instruction', instr),
  ];

  return { netlist: c.build(), wires, blocks: root!, buses };
}
