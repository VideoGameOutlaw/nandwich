import { OP, STACK_FN, decode, MEMORY_SIZE, TELETYPE_ADDR, INPUT_ADDR } from './isa.ts';

export type AluOperation =
  | 'add'
  | 'sub'
  | 'and'
  | 'or'
  | 'xor'
  | 'shl'
  | 'shr'
  | 'passA'
  | 'passB'
  | 'not'
  | 'inc'
  | 'dec';

export interface AluResult {
  result: number;
  carry: number;
  z: number;
  n: number;
}

/** Reference implementation of the ALU's arithmetic and flag semantics. */
export function alu(op: AluOperation, a: number, b: number): AluResult {
  let result = 0;
  let carry = 0;
  switch (op) {
    case 'add': {
      const raw = a + b;
      result = raw & 255;
      carry = (raw >> 8) & 1;
      break;
    }
    case 'sub': {
      result = (a - b) & 255;
      carry = a >= b ? 1 : 0;
      break;
    }
    case 'and':
      result = a & b;
      break;
    case 'or':
      result = a | b;
      break;
    case 'xor':
      result = a ^ b;
      break;
    case 'shl':
      result = (a << 1) & 255;
      carry = (a >> 7) & 1;
      break;
    case 'shr':
      result = a >> 1;
      carry = a & 1;
      break;
    case 'passA':
      result = a;
      break;
    case 'passB':
      result = b;
      break;
    case 'not':
      result = ~a & 255;
      break;
    case 'inc': {
      const raw = a + 1;
      result = raw & 255;
      carry = (raw >> 8) & 1;
      break;
    }
    case 'dec': {
      result = (a - 1) & 255;
      carry = a >= 1 ? 1 : 0;
      break;
    }
  }
  return { result, carry, z: result === 0 ? 1 : 0, n: (result >> 7) & 1 };
}

export interface ArchitecturalState {
  regs: number[];
  pc: number;
  sp: number;
  z: number;
  n: number;
  c: number;
  halted: boolean;
  mem: Uint8Array;
  teletype: number[];
}

export interface MemoryDevice {
  read(addr: number): number;
  write(addr: number, value: number): void;
}

function makeMemory(mem: Uint8Array, teletype: number[], inputPort: () => number): MemoryDevice {
  return {
    read(addr: number): number {
      if (addr === INPUT_ADDR) return inputPort() & 255;
      return mem[addr] ?? 0;
    },
    write(addr: number, value: number): void {
      const a = addr & 255;
      if (a === TELETYPE_ADDR) {
        teletype.push(value & 255);
        if (teletype.length > 4096) teletype.splice(0, teletype.length - 4096);
        return;
      }
      mem[a] = value & 255;
    },
  };
}

/**
 * Behavioural reference emulator. The gate CPU is checked against this on
 * randomly generated programs, so both share the same ISA table.
 */
export class Emulator {
  readonly regs = new Uint8Array(8);
  readonly mem = new Uint8Array(MEMORY_SIZE);
  readonly teletype: number[] = [];
  private readonly initialData: Uint8Array;
  private readonly initialMem: Uint8Array;
  pc = 0;
  sp = 0;
  z = 0;
  n = 0;
  c = 0;
  halted = false;
  inputPort = 0;
  private readonly code: Uint16Array;
  private readonly device: MemoryDevice;

  constructor(code: Uint16Array | number[], data?: Uint8Array | number[]) {
    this.code = Uint16Array.from(code as ArrayLike<number>);
    this.initialData = Uint8Array.from((data ?? []) as ArrayLike<number>);
    this.initialMem = new Uint8Array(MEMORY_SIZE);
    this.initialMem.set(this.initialData.subarray(0, MEMORY_SIZE));
    this.device = makeMemory(this.mem, this.teletype, () => this.inputPort);
    this.reset();
  }

  reset(): void {
    this.regs.fill(0);
    this.mem.fill(0);
    this.mem.set(this.initialMem);
    this.teletype.length = 0;
    this.pc = 0;
    this.sp = 0;
    this.z = 0;
    this.n = 0;
    this.c = 0;
    this.halted = false;
  }

  step(): void {
    if (this.halted) return;
    const raw = this.code[this.pc] ?? 0;
    const instruction = decode(raw);
    const nextPc = (this.pc + 1) & 255;
    const rd = instruction.rd;
    const rs = instruction.rs;
    const imm = instruction.imm;
    const a = this.regs[rd] ?? 0;
    const b = this.regs[rs] ?? 0;

    const setFlags = (op: AluOperation, lhs: number, rhs: number): number => {
      const r = alu(op, lhs, rhs);
      this.z = r.z;
      this.n = r.n;
      this.c = r.carry;
      return r.result;
    };

    switch (instruction.op) {
      case OP.NOP:
        break;
      case OP.LI:
        this.regs[rd] = imm;
        break;
      case OP.LD:
        this.regs[rd] = this.device.read(b);
        break;
      case OP.ST:
        this.device.write(a, b);
        break;
      case OP.LDA:
        this.regs[rd] = this.device.read(imm);
        break;
      case OP.STA:
        this.device.write(imm, a);
        break;
      case OP.MOV:
        this.regs[rd] = b;
        break;
      case OP.ADD:
        this.regs[rd] = setFlags('add', a, b);
        break;
      case OP.ADDI:
        this.regs[rd] = setFlags('add', a, imm);
        break;
      case OP.SUB:
        this.regs[rd] = setFlags('sub', a, b);
        break;
      case OP.SUBI:
        this.regs[rd] = setFlags('sub', a, imm);
        break;
      case OP.AND:
        this.regs[rd] = setFlags('and', a, b);
        break;
      case OP.OR:
        this.regs[rd] = setFlags('or', a, b);
        break;
      case OP.XOR:
        this.regs[rd] = setFlags('xor', a, b);
        break;
      case OP.SHL:
        this.regs[rd] = setFlags('shl', a, 0);
        break;
      case OP.SHR:
        this.regs[rd] = setFlags('shr', a, 0);
        break;
      case OP.CMP:
        setFlags('sub', a, b);
        break;
      case OP.CMPI:
        setFlags('sub', a, imm);
        break;
      case OP.NOT:
        this.regs[rd] = setFlags('not', a, 0);
        break;
      case OP.INC:
        this.regs[rd] = setFlags('inc', a, 0);
        break;
      case OP.DEC:
        this.regs[rd] = setFlags('dec', a, 0);
        break;
      case OP.JMP:
        this.pc = imm;
        return;
      case OP.JZ:
        this.pc = this.z === 1 ? imm : nextPc;
        return;
      case OP.JNZ:
        this.pc = this.z === 0 ? imm : nextPc;
        return;
      case OP.JC:
        this.pc = this.c === 1 ? imm : nextPc;
        return;
      case OP.JNC:
        this.pc = this.c === 0 ? imm : nextPc;
        return;
      case OP.CALL:
        this.push(nextPc);
        this.pc = imm;
        return;
      case OP.RET:
        this.pc = this.pop();
        return;
      case OP.IN:
        this.regs[rd] = this.inputPort & 255;
        break;
      case OP.OUT:
        this.device.write(TELETYPE_ADDR, a);
        break;
      case OP.HLT:
        this.pc = nextPc;
        this.halted = true;
        return;
      case OP.EXT:
        if ((imm & 3) === STACK_FN.PUSH) this.push(a);
        else if ((imm & 3) === STACK_FN.POP) this.regs[rd] = this.pop();
        else if ((imm & 3) === STACK_FN.RDSP) this.regs[rd] = this.sp;
        else this.sp = a;
        break;
      default:
        break;
    }
    this.pc = nextPc;
  }

  private push(value: number): void {
    this.sp = (this.sp - 1) & 255;
    this.device.write(this.sp, value);
  }

  private pop(): number {
    const value = this.device.read(this.sp);
    this.sp = (this.sp + 1) & 255;
    return value;
  }

  state(): ArchitecturalState {
    return {
      regs: Array.from(this.regs),
      pc: this.pc,
      sp: this.sp,
      z: this.z,
      n: this.n,
      c: this.c,
      halted: this.halted,
      mem: Uint8Array.from(this.mem),
      teletype: this.teletype.slice(),
    };
  }

}

export function decodeTeletype(bytes: readonly number[]): string {
  let out = '';
  for (const byte of bytes) {
    if (byte === 10) out += '\n';
    else if (byte === 13) {
      if (!out.endsWith('\n')) out += '\n';
    } else if (byte === 9) out += '    ';
    else if (byte === 8) out = out.slice(0, -1);
    else if (byte >= 32 && byte < 127) out += String.fromCharCode(byte);
  }
  return out;
}
