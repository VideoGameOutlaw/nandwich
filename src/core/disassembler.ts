import { OPCODE_NAMES, REGISTER_NAMES, STACK_NAMES, decode } from './isa.ts';

const R = (n: number): string => REGISTER_NAMES[n] ?? 'R0';
const H = (n: number): string => `0x${(n & 255).toString(16).padStart(2, '0')}`;

export function disassemble(word: number): string {
  const { op, rd, rs, imm } = decode(word);
  const name = OPCODE_NAMES[op] ?? 'RESERVED';
  switch (op) {
    case 0:
    case 27:
    case 30:
      return name;
    case 1:
    case 4:
    case 8:
    case 10:
    case 17:
      return `${name} ${R(rd)}, ${H(imm)}`;
    case 5:
      return `STA ${R(rd)}, ${H(imm)}`;
    case 2:
      return `LD ${R(rd)}, [${R(rs)}]`;
    case 3:
      return `ST ${R(rs)}, [${R(rd)}]`;
    case 6:
    case 7:
    case 9:
    case 11:
    case 12:
    case 13:
    case 16:
      return `${name} ${R(rd)}, ${R(rs)}`;
    case 14:
    case 15:
    case 18:
    case 19:
    case 20:
    case 28:
      return `${name} ${R(rd)}`;
    case 29:
      return `OUT ${R(rd)}`;
    case 21:
    case 22:
    case 23:
    case 24:
    case 25:
    case 26:
      return `${name} ${H(imm)}`;
    case 31:
      // Unused bits must be zero or the word would not reassemble to itself.
      if ((imm & 0xfc) === 0) return `${STACK_NAMES[imm & 3]!} ${R(rd)}`;
      return `.word 0x${(word & 0xffff).toString(16).padStart(4, '0')}`;
    default:
      return `.word 0x${(word & 0xffff).toString(16).padStart(4, '0')}`;
  }
}

export function disassembleProgram(code: ArrayLike<number>): string[] {
  const out: string[] = [];
  for (let i = 0; i < code.length; i++) {
    const word = code[i] ?? 0;
    if (word === 0 && i > 0) {
      let allZero = true;
      for (let j = i; j < code.length; j++) if ((code[j] ?? 0) !== 0) allZero = false;
      if (allZero) break;
    }
    out.push(disassemble(word));
  }
  return out;
}
