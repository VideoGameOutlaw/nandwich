export const OP = {
  NOP: 0,
  LI: 1,
  LD: 2,
  ST: 3,
  LDA: 4,
  STA: 5,
  MOV: 6,
  ADD: 7,
  ADDI: 8,
  SUB: 9,
  SUBI: 10,
  AND: 11,
  OR: 12,
  XOR: 13,
  SHL: 14,
  SHR: 15,
  CMP: 16,
  CMPI: 17,
  NOT: 18,
  INC: 19,
  DEC: 20,
  JMP: 21,
  JZ: 22,
  JNZ: 23,
  JC: 24,
  JNC: 25,
  CALL: 26,
  RET: 27,
  IN: 28,
  OUT: 29,
  HLT: 30,
} as const;

export type Opcode = (typeof OP)[keyof typeof OP];

export type AluOp =
  | 'none'
  | 'add'
  | 'sub'
  | 'and'
  | 'or'
  | 'xor'
  | 'shl'
  | 'shr'
  | 'passB'
  | 'passA'
  | 'not'
  | 'inc'
  | 'dec';

export type WbSel = 0 | 1 | 2 | 3;
export type BranchKind = 'none' | 'jmp' | 'jz' | 'jnz' | 'jc' | 'jnc' | 'call' | 'ret';

export interface ControlSpec {
  regWrite: boolean;
  memWrite: boolean;
  memRead: boolean;
  flagWrite: boolean;
  halt: boolean;
  outWrite: boolean;
  raLoad: boolean;
  aluSrcImm: boolean;
  wbSel: WbSel;
  aluOp: AluOp;
  addrImm: boolean;
  addrRd: boolean;
  storeFromRd: boolean;
  branch: BranchKind;
}

const NONE: ControlSpec = {
  regWrite: false,
  memWrite: false,
  memRead: false,
  flagWrite: false,
  halt: false,
  outWrite: false,
  raLoad: false,
  aluSrcImm: false,
  wbSel: 0,
  aluOp: 'none',
  addrImm: false,
  addrRd: false,
  storeFromRd: false,
  branch: 'none',
};

function spec(patch: Partial<ControlSpec>): ControlSpec {
  return { ...NONE, ...patch };
}

export const CONTROL: readonly ControlSpec[] = [
  spec({}),
  spec({ regWrite: true, wbSel: 2 }),
  spec({ regWrite: true, wbSel: 1, memRead: true, addrRd: false }),
  spec({ memWrite: true, addrRd: true }),
  spec({ regWrite: true, wbSel: 1, memRead: true, addrImm: true }),
  spec({ memWrite: true, addrImm: true, storeFromRd: true }),
  spec({ regWrite: true, aluOp: 'passB' }),
  spec({ regWrite: true, aluOp: 'add', flagWrite: true }),
  spec({ regWrite: true, aluOp: 'add', aluSrcImm: true, flagWrite: true }),
  spec({ regWrite: true, aluOp: 'sub', flagWrite: true }),
  spec({ regWrite: true, aluOp: 'sub', aluSrcImm: true, flagWrite: true }),
  spec({ regWrite: true, aluOp: 'and', flagWrite: true }),
  spec({ regWrite: true, aluOp: 'or', flagWrite: true }),
  spec({ regWrite: true, aluOp: 'xor', flagWrite: true }),
  spec({ regWrite: true, aluOp: 'shl', flagWrite: true }),
  spec({ regWrite: true, aluOp: 'shr', flagWrite: true }),
  spec({ aluOp: 'sub', flagWrite: true }),
  spec({ aluOp: 'sub', aluSrcImm: true, flagWrite: true }),
  spec({ regWrite: true, aluOp: 'not', flagWrite: true }),
  spec({ regWrite: true, aluOp: 'inc', flagWrite: true }),
  spec({ regWrite: true, aluOp: 'dec', flagWrite: true }),
  spec({ branch: 'jmp' }),
  spec({ branch: 'jz' }),
  spec({ branch: 'jnz' }),
  spec({ branch: 'jc' }),
  spec({ branch: 'jnc' }),
  spec({ branch: 'call', raLoad: true }),
  spec({ branch: 'ret' }),
  spec({ regWrite: true, wbSel: 3 }),
  spec({ outWrite: true }),
  spec({ halt: true }),
  spec({}),
];

export interface Decoded {
  op: number;
  rd: number;
  rs: number;
  imm: number;
  raw: number;
}

export function encodeR(op: number, rd: number, rs: number): number {
  return ((op & 31) << 11) | ((rd & 7) << 8) | ((rs & 7) << 5);
}

export function encodeI(op: number, rd: number, imm: number): number {
  return ((op & 31) << 11) | ((rd & 7) << 8) | (imm & 255);
}

export function encodeReg(op: number, rd: number): number {
  return ((op & 31) << 11) | ((rd & 7) << 8);
}

export function encodeImm8(op: number, imm: number): number {
  return ((op & 31) << 11) | (imm & 255);
}

export function decode(raw: number): Decoded {
  const word = raw & 0xffff;
  return {
    op: (word >> 11) & 31,
    rd: (word >> 8) & 7,
    rs: (word >> 5) & 7,
    imm: word & 255,
    raw: word,
  };
}

export const REGISTER_NAMES: readonly string[] = ['R0', 'R1', 'R2', 'R3', 'R4', 'R5', 'R6', 'R7'];

export const OPCODE_NAMES: readonly string[] = [
  'NOP',
  'LI',
  'LD',
  'ST',
  'LDA',
  'STA',
  'MOV',
  'ADD',
  'ADDI',
  'SUB',
  'SUBI',
  'AND',
  'OR',
  'XOR',
  'SHL',
  'SHR',
  'CMP',
  'CMPI',
  'NOT',
  'INC',
  'DEC',
  'JMP',
  'JZ',
  'JNZ',
  'JC',
  'JNC',
  'CALL',
  'RET',
  'IN',
  'OUT',
  'HLT',
  'RESERVED',
];

export const MEMORY_SIZE = 256;
export const DISPLAY_BASE = 0x80;
export const DISPLAY_BYTES = 32;
export const TELETYPE_ADDR = 0xe0;
export const INPUT_ADDR = 0xe1;
