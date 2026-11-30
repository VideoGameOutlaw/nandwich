import {
  OP,
  STACK_FN,
  encodeI,
  encodeImm8,
  encodeR,
  encodeReg,
  encodeStack,
} from './isa.ts';

export interface Diagnostic {
  line: number;
  column: number;
  message: string;
}

export interface AssembleResult {
  code: Uint16Array;
  data: Uint8Array;
  symbols: Map<string, number>;
  diagnostics: Diagnostic[];
  lineForWord: Int32Array;
  words: number;
}

interface Operand {
  text: string;
  column: number;
}

interface ParsedLine {
  line: number;
  labels: string[];
  segment: 'code' | 'data';
  kind: 'empty' | 'directive' | 'instruction';
  directive?: string;
  directiveArg?: string;
  directiveColumn?: number;
  mnemonic?: string;
  column?: number;
  operands?: Operand[];
}

const IDENT_START = /[A-Za-z_.]/;
const IDENT_BODY = /[A-Za-z0-9_.]/;

function stripComment(text: string): string {
  let quote = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (quote) {
      if (ch === '\\') i++;
      else if (ch === "'") quote = false;
      continue;
    }
    if (ch === "'") quote = true;
    else if (ch === ';') return text.slice(0, i);
    else if (ch === '/' && text[i + 1] === '/') return text.slice(0, i);
  }
  return text;
}

function splitOperands(text: string, column: number): Operand[] {
  const out: Operand[] = [];
  let depth = 0;
  let quote = false;
  let start = 0;
  const push = (end: number): void => {
    const raw = text.slice(start, end);
    const lead = raw.length - raw.trimStart().length;
    const trimmed = raw.trim();
    if (trimmed.length > 0 || out.length > 0 || end < text.length) {
      out.push({ text: trimmed, column: column + start + lead });
    }
    start = end + 1;
  };
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (quote) {
      if (ch === '\\') i++;
      else if (ch === "'") quote = false;
      continue;
    }
    if (ch === "'") quote = true;
    else if (ch === '[' || ch === '(') depth++;
    else if (ch === ']' || ch === ')') depth--;
    else if (ch === ',' && depth === 0) push(i);
  }
  push(text.length);
  return out;
}

function parseLine(raw: string, line: number, diagnostics: Diagnostic[]): ParsedLine {
  const noComment = stripComment(raw);
  let text = noComment;
  let columnOffset = 1;
  const labels: string[] = [];

  for (;;) {
    const leading = text.length - text.trimStart().length;
    text = text.trimStart();
    columnOffset += leading;
    if (text.length === 0) break;
    if (!IDENT_START.test(text[0]!)) break;
    let i = 1;
    while (i < text.length && IDENT_BODY.test(text[i]!)) i++;
    if (text[i] !== ':') break;
    labels.push(text.slice(0, i));
    text = text.slice(i + 1);
    columnOffset += i + 1;
  }

  text = text.trim();
  if (labels.length > 0 && text.length === 0) {
    return { line, labels, segment: 'code', kind: 'empty' };
  }
  if (text.length === 0) return { line, labels, segment: 'code', kind: 'empty' };

  if (text[0] === '.') {
    const match = /^\.([A-Za-z]+)\b(.*)$/.exec(text);
    if (!match) {
      diagnostics.push({ line, column: columnOffset, message: 'invalid directive' });
      return { line, labels, segment: 'code', kind: 'empty' };
    }
    const rest = match[2]!;
    const lead = rest.length - rest.trimStart().length;
    return {
      line,
      labels,
      segment: 'code',
      kind: 'directive',
      directive: match[1]!.toLowerCase(),
      directiveArg: rest.trim(),
      directiveColumn: columnOffset + text.length - rest.length + lead,
    };
  }

  let i = 0;
  while (i < text.length && /[A-Za-z]/.test(text[i]!)) i++;
  const mnemonic = text.slice(0, i).toUpperCase();
  const rest = text.slice(i);
  const lead = rest.length - rest.trimStart().length;
  const operands = splitOperands(rest.trimStart(), columnOffset + i + lead);
  return { line, labels, segment: 'code', kind: 'instruction', mnemonic, column: columnOffset, operands };
}

class ExprError extends Error {
  readonly column: number;
  constructor(column: number, message: string) {
    super(message);
    this.column = column;
  }
}

interface Token {
  kind: 'number' | 'ident' | 'op' | 'lparen' | 'rparen' | 'eof';
  text: string;
  value: number;
  column: number;
}

function lexExpr(text: string, baseColumn: number): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  const fail = (column: number, message: string): never => {
    throw new ExprError(column, message);
  };
  while (i < text.length) {
    const ch = text[i]!;
    if (ch === ' ' || ch === '\t') {
      i++;
      continue;
    }
    const column = baseColumn + i;
    if (ch >= '0' && ch <= '9') {
      let j = i;
      let value = 0;
      if (ch === '0' && (text[i + 1] === 'x' || text[i + 1] === 'X')) {
        j = i + 2;
        const start = j;
        while (j < text.length && /[0-9a-fA-F]/.test(text[j]!)) j++;
        if (j === start) fail(column, 'hex literal has no digits');
        value = parseInt(text.slice(start, j), 16);
      } else if (ch === '0' && (text[i + 1] === 'b' || text[i + 1] === 'B')) {
        j = i + 2;
        const start = j;
        while (j < text.length && /[01]/.test(text[j]!)) j++;
        if (j === start) fail(column, 'binary literal has no digits');
        value = parseInt(text.slice(start, j), 2);
      } else {
        while (j < text.length && /[0-9]/.test(text[j]!)) j++;
        value = parseInt(text.slice(i, j), 10);
      }
      tokens.push({ kind: 'number', text: text.slice(i, j), value, column });
      i = j;
      continue;
    }
    if (ch === "'") {
      let j = i + 1;
      let value = 0;
      if (j >= text.length) fail(column, 'unterminated character literal');
      if (text[j] === '\\') {
        j++;
        if (text[j] === undefined) fail(column, 'unterminated character literal');
        const esc = text[j]!;
        const map: Record<string, number> = {
          n: 10,
          t: 9,
          r: 13,
          '0': 0,
          '\\': 92,
          "'": 39,
          '"': 34,
        };
        if (esc === 'x') {
          const hex = text.slice(j + 1, j + 3);
          if (!/^[0-9a-fA-F]{2}$/.test(hex)) fail(column, 'expected two hex digits after \\x');
          value = parseInt(hex, 16);
          j += 3;
        } else if (esc in map) {
          value = map[esc]!;
          j++;
        } else {
          fail(column, `unknown escape \\${esc}`);
        }
      } else {
        value = text.charCodeAt(j);
        j++;
      }
      if (text[j] !== "'") fail(column, 'unterminated character literal');
      j++;
      tokens.push({ kind: 'number', text: text.slice(i, j), value, column });
      i = j;
      continue;
    }
    if (IDENT_START.test(ch)) {
      let j = i + 1;
      while (j < text.length && IDENT_BODY.test(text[j]!)) j++;
      tokens.push({ kind: 'ident', text: text.slice(i, j), value: 0, column });
      i = j;
      continue;
    }
    if (ch === '(') {
      tokens.push({ kind: 'lparen', text: ch, value: 0, column });
      i++;
      continue;
    }
    if (ch === ')') {
      tokens.push({ kind: 'rparen', text: ch, value: 0, column });
      i++;
      continue;
    }
    const two = text.slice(i, i + 2);
    if (two === '<<' || two === '>>') {
      tokens.push({ kind: 'op', text: two, value: 0, column });
      i += 2;
      continue;
    }
    if ('+-*/%&|^~'.includes(ch)) {
      tokens.push({ kind: 'op', text: ch, value: 0, column });
      i++;
      continue;
    }
    fail(column, `unexpected character '${ch}'`);
  }
  tokens.push({ kind: 'eof', text: '', value: 0, column: baseColumn + text.length });
  return tokens;
}

const PRECEDENCE: Record<string, number> = {
  '|': 1,
  '^': 2,
  '&': 3,
  '<<': 4,
  '>>': 4,
  '+': 5,
  '-': 5,
  '*': 6,
  '/': 6,
  '%': 6,
};

class ExprParser {
  private readonly tokens: Token[];
  private pos = 0;
  private readonly symbols: Map<string, number>;

  constructor(text: string, baseColumn: number, symbols: Map<string, number>) {
    this.tokens = lexExpr(text, baseColumn);
    this.symbols = symbols;
  }

  parse(): number {
    const value = this.parseBinary(1);
    const token = this.peek();
    if (token.kind !== 'eof') throw new ExprError(token.column, `unexpected '${token.text}'`);
    return value;
  }

  private peek(): Token {
    return this.tokens[this.pos]!;
  }

  private next(): Token {
    const t = this.tokens[this.pos]!;
    this.pos++;
    return t;
  }

  private parseBinary(minPrec: number): number {
    let left = this.parseUnary();
    for (;;) {
      const token = this.peek();
      if (token.kind !== 'op') break;
      const prec = PRECEDENCE[token.text];
      if (prec === undefined || prec < minPrec) break;
      this.next();
      const right = this.parseBinary(prec + 1);
      left = this.apply(token.text, left, right, token.column);
    }
    return left;
  }

  private parseUnary(): number {
    const token = this.peek();
    if (token.kind === 'op' && (token.text === '-' || token.text === '+' || token.text === '~')) {
      this.next();
      const value = this.parseUnary();
      if (token.text === '-') return -value;
      if (token.text === '~') return ~value;
      return value;
    }
    return this.parsePrimary();
  }

  private parsePrimary(): number {
    const token = this.next();
    if (token.kind === 'eof') throw new ExprError(token.column, 'expected a value');
    if (token.kind === 'number') return token.value;
    if (token.kind === 'ident') {
      const value = this.symbols.get(token.text);
      if (value === undefined) {
        throw new ExprError(token.column, `unknown symbol '${token.text}'`);
      }
      return value;
    }
    if (token.kind === 'lparen') {
      const value = this.parseBinary(1);
      const close = this.next();
      if (close.kind !== 'rparen') throw new ExprError(close.column, "expected ')'");
      return value;
    }
    throw new ExprError(token.column, `unexpected '${token.text}'`);
  }

  private apply(op: string, a: number, b: number, column: number): number {
    switch (op) {
      case '|':
        return a | b;
      case '^':
        return a ^ b;
      case '&':
        return a & b;
      case '<<':
        return a << b;
      case '>>':
        return a >> b;
      case '+':
        return a + b;
      case '-':
        return a - b;
      case '*':
        return a * b;
      case '/':
        if (b === 0) throw new ExprError(column, 'division by zero');
        return Math.trunc(a / b);
      case '%':
        if (b === 0) throw new ExprError(column, 'division by zero');
        return a % b;
      default:
        throw new ExprError(column, `unexpected operator '${op}'`);
    }
  }
}

function evalExpression(
  operand: Operand,
  symbols: Map<string, number>,
  diagnostics: Diagnostic[],
  line: number,
): number {
  try {
    return new ExprParser(operand.text, operand.column, symbols).parse();
  } catch (err) {
    if (err instanceof ExprError) {
      diagnostics.push({ line, column: err.column, message: err.message });
      return 0;
    }
    throw err;
  }
}

function parseRegister(operand: Operand, diagnostics: Diagnostic[], line: number): number {
  const match = /^R([0-7])$/i.exec(operand.text);
  if (!match) {
    diagnostics.push({
      line,
      column: operand.column,
      message: `expected register R0-R7, got '${operand.text}'`,
    });
    return 0;
  }
  return Number(match[1]);
}

function parseMemoryRegister(
  operand: Operand,
  diagnostics: Diagnostic[],
  line: number,
): number {
  const match = /^\[\s*(R[0-7])\s*\]$/i.exec(operand.text);
  if (!match) {
    diagnostics.push({
      line,
      column: operand.column,
      message: `expected [R0]-[R7], got '${operand.text}'`,
    });
    return 0;
  }
  return Number(match[1]!.slice(1));
}

function checkRange(
  value: number,
  min: number,
  max: number,
  operand: Operand,
  diagnostics: Diagnostic[],
  line: number,
): number {
  if (value < min || value > max) {
    diagnostics.push({
      line,
      column: operand.column,
      message: `value ${value} out of range ${min}..${max}`,
    });
    return 0;
  }
  return value;
}

function requireOperands(
  parsed: ParsedLine,
  count: number,
  diagnostics: Diagnostic[],
): Operand[] {
  const operands = parsed.operands ?? [];
  if (operands.length !== count) {
    diagnostics.push({
      line: parsed.line,
      column: parsed.column ?? 1,
      message: `${parsed.mnemonic} expects ${count} operand${count === 1 ? '' : 's'}, got ${operands.length}`,
    });
    while (operands.length < count) operands.push({ text: '0', column: 1 });
  }
  return operands;
}

export function assemble(source: string): AssembleResult {
  const diagnostics: Diagnostic[] = [];
  const rawLines = source.split(/\r?\n/);
  const parsed = rawLines.map((raw, i) => parseLine(raw, i + 1, diagnostics));

  const symbols = new Map<string, number>();
  const lineForWord = new Int32Array(256).fill(-1);
  let codeAddr = 0;
  let dataAddr = 0;
  let segment: 'code' | 'data' = 'code';
  let words = 0;

  for (const item of parsed) {
    for (const label of item.labels) {
      if (symbols.has(label)) {
        diagnostics.push({ line: item.line, column: 1, message: `duplicate label '${label}'` });
      } else {
        symbols.set(label, segment === 'code' ? codeAddr : dataAddr);
      }
    }
    if (item.kind === 'empty') continue;
    if (item.kind === 'directive') {
      const arg = item.directiveArg ?? '';
      const col = item.directiveColumn ?? 1;
      if (item.directive === 'org' || item.directive === 'data') {
        let value = 0;
        try {
          value = new ExprParser(arg, col, symbols).parse();
        } catch (err) {
          if (err instanceof ExprError) {
            diagnostics.push({
              line: item.line,
              column: err.column,
              message: `.${item.directive}: ${err.message}`,
            });
          } else throw err;
        }
        if (value < 0 || value > 255) {
          diagnostics.push({
            line: item.line,
            column: col,
            message: `.${item.directive} address ${value} out of range 0..255`,
          });
          value = 0;
        }
        if (item.directive === 'org') {
          codeAddr = value;
          segment = 'code';
        } else {
          dataAddr = value;
          segment = 'data';
        }
      } else if (item.directive === 'byte') {
        if (segment !== 'data') {
          diagnostics.push({
            line: item.line,
            column: 1,
            message: '.byte must appear after a .data directive',
          });
        }
        const values = splitOperands(arg, col);
        if (values.length === 0) {
          diagnostics.push({ line: item.line, column: col, message: '.byte needs at least one value' });
        }
        dataAddr += values.length;
        if (dataAddr > 256) {
          diagnostics.push({ line: item.line, column: 1, message: 'data exceeds 256 bytes' });
          dataAddr = 256;
        }
      } else if (item.directive === 'word') {
        if (segment !== 'code') {
          diagnostics.push({
            line: item.line,
            column: 1,
            message: '.word must appear in the code section',
          });
        }
        const values = splitOperands(arg, col);
        if (values.length === 0) {
          diagnostics.push({ line: item.line, column: col, message: '.word needs at least one value' });
        }
        for (let i = 0; i < values.length; i++) {
          if (codeAddr >= 256) {
            diagnostics.push({ line: item.line, column: values[i]!.column, message: 'code exceeds 256 instructions' });
            break;
          }
          lineForWord[codeAddr] = item.line;
          codeAddr++;
          words = Math.max(words, codeAddr);
        }
      } else {
        diagnostics.push({
          line: item.line,
          column: 1,
          message: `unknown directive .${item.directive}`,
        });
      }
      continue;
    }
    if (segment === 'data') {
      diagnostics.push({
        line: item.line,
        column: item.column ?? 1,
        message: 'instructions must not appear in a data section',
      });
    }
    if (codeAddr >= 256) {
      diagnostics.push({ line: item.line, column: 1, message: 'code exceeds 256 instructions' });
    } else {
      lineForWord[codeAddr] = item.line;
      codeAddr++;
      words = Math.max(words, codeAddr);
    }
  }

  const code = new Uint16Array(256);
  const data = new Uint8Array(256);
  codeAddr = 0;
  dataAddr = 0;
  segment = 'code';

  for (const item of parsed) {
    if (item.kind === 'empty') continue;
    if (item.kind === 'directive') {
      const arg = item.directiveArg ?? '';
      const col = item.directiveColumn ?? 1;
      if (item.directive === 'org') {
        let value = 0;
        try {
          value = new ExprParser(arg, col, symbols).parse();
        } catch {
          value = 0;
        }
        codeAddr = value >= 0 && value < 256 ? value : 0;
        segment = 'code';
      } else if (item.directive === 'data') {
        let value = 0;
        try {
          value = new ExprParser(arg, col, symbols).parse();
        } catch {
          value = 0;
        }
        dataAddr = value >= 0 && value < 256 ? value : 0;
        segment = 'data';
      } else if (item.directive === 'byte' && segment === 'data') {
        const values = splitOperands(arg, col);
        for (const operand of values) {
          const value = evalExpression(operand, symbols, diagnostics, item.line);
          if (value < -128 || value > 255) {
            diagnostics.push({
              line: item.line,
              column: operand.column,
              message: `byte value ${value} out of range -128..255`,
            });
          }
          if (dataAddr < 256) data[dataAddr] = value & 255;
          dataAddr++;
        }
      } else if (item.directive === 'word' && segment === 'code') {
        const values = splitOperands(arg, col);
        for (const operand of values) {
          const value = evalExpression(operand, symbols, diagnostics, item.line);
          if (value < -32768 || value > 65535) {
            diagnostics.push({
              line: item.line,
              column: operand.column,
              message: `word value ${value} out of range -32768..65535`,
            });
          }
          if (codeAddr < 256) code[codeAddr] = value & 0xffff;
          codeAddr++;
        }
      }
      continue;
    }

    const mnemonic = item.mnemonic ?? '';
    let value = 0;
    const stackFn = (STACK_FN as Record<string, number>)[mnemonic];
    const op = stackFn !== undefined ? OP.EXT : mnemonic === 'EXT' ? undefined : (OP as Record<string, number>)[mnemonic];
    if (op === undefined) {
      diagnostics.push({
        line: item.line,
        column: item.column ?? 1,
        message: `unknown mnemonic '${mnemonic}'`,
      });
      if (codeAddr < 256) codeAddr++;
      continue;
    }

    switch (mnemonic) {
      case 'NOP':
      case 'RET':
      case 'HLT': {
        if ((item.operands ?? []).length !== 0) {
          diagnostics.push({
            line: item.line,
            column: item.column ?? 1,
            message: `${mnemonic} takes no operands`,
          });
        }
        value = encodeReg(op, 0);
        break;
      }
      case 'LI':
      case 'LDA':
      case 'ADDI':
      case 'SUBI':
      case 'CMPI': {
        const ops = requireOperands(item, 2, diagnostics);
        const rd = parseRegister(ops[0]!, diagnostics, item.line);
        const imm = checkRange(
          evalExpression(ops[1]!, symbols, diagnostics, item.line),
          -128,
          255,
          ops[1]!,
          diagnostics,
          item.line,
        );
        value = encodeI(op, rd, imm);
        break;
      }
      case 'STA': {
        const ops = requireOperands(item, 2, diagnostics);
        const rs = parseRegister(ops[0]!, diagnostics, item.line);
        const imm = checkRange(
          evalExpression(ops[1]!, symbols, diagnostics, item.line),
          0,
          255,
          ops[1]!,
          diagnostics,
          item.line,
        );
        value = encodeI(op, rs, imm);
        break;
      }
      case 'LD': {
        const ops = requireOperands(item, 2, diagnostics);
        const rd = parseRegister(ops[0]!, diagnostics, item.line);
        const rs = parseMemoryRegister(ops[1]!, diagnostics, item.line);
        value = encodeR(op, rd, rs);
        break;
      }
      case 'ST': {
        const ops = requireOperands(item, 2, diagnostics);
        const rs = parseRegister(ops[0]!, diagnostics, item.line);
        const rd = parseMemoryRegister(ops[1]!, diagnostics, item.line);
        value = encodeR(op, rd, rs);
        break;
      }
      case 'MOV':
      case 'ADD':
      case 'SUB':
      case 'AND':
      case 'OR':
      case 'XOR':
      case 'CMP': {
        const ops = requireOperands(item, 2, diagnostics);
        const rd = parseRegister(ops[0]!, diagnostics, item.line);
        const rs = parseRegister(ops[1]!, diagnostics, item.line);
        value = encodeR(op, rd, rs);
        break;
      }
      case 'SHL':
      case 'SHR':
      case 'NOT':
      case 'INC':
      case 'DEC':
      case 'IN':
      case 'OUT': {
        const ops = requireOperands(item, 1, diagnostics);
        const rd = parseRegister(ops[0]!, diagnostics, item.line);
        value = encodeReg(op, rd);
        break;
      }
      case 'PUSH':
      case 'POP':
      case 'RDSP':
      case 'WRSP': {
        const ops = requireOperands(item, 1, diagnostics);
        value = encodeStack(stackFn!, parseRegister(ops[0]!, diagnostics, item.line));
        break;
      }
      case 'JMP':
      case 'JZ':
      case 'JNZ':
      case 'JC':
      case 'JNC':
      case 'CALL': {
        const ops = requireOperands(item, 1, diagnostics);
        const target = checkRange(
          evalExpression(ops[0]!, symbols, diagnostics, item.line),
          0,
          255,
          ops[0]!,
          diagnostics,
          item.line,
        );
        value = encodeImm8(op, target);
        break;
      }
      default:
        diagnostics.push({
          line: item.line,
          column: item.column ?? 1,
          message: `mnemonic '${mnemonic}' is not implemented`,
        });
    }

    if (codeAddr < 256) code[codeAddr] = value & 0xffff;
    codeAddr++;
  }

  return { code, data, symbols, diagnostics, lineForWord, words };
}
