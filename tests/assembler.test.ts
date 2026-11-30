import test from 'node:test';
import assert from 'node:assert/strict';
import { assemble } from '../src/core/assembler.ts';
import { disassemble, disassembleProgram } from '../src/core/disassembler.ts';
import { encodeI, encodeImm8, encodeR, encodeReg, OP } from '../src/core/isa.ts';

test('encodes registers and immediates in the documented formats', () => {
  const r = assemble('LI R3, 0x2A\nADD R1, R2\nST R4, [R5]\nOUT R6\nHLT\n');
  assert.deepEqual(r.diagnostics, []);
  assert.equal(r.code[0], encodeI(OP.LI, 3, 0x2a));
  assert.equal(r.code[1], encodeR(OP.ADD, 1, 2));
  assert.equal(r.code[2], encodeR(OP.ST, 5, 4));
  assert.equal(r.code[3], encodeReg(OP.OUT, 6));
  assert.equal(r.code[4], encodeReg(OP.HLT, 0));
});

test('labels, expressions, .org, .data, .byte and .word work', () => {
  const source = `
.org 10
start: LI R0, 1 + 2 * 3
loop: ADDI R0, -1
      JNZ loop
      JMP start
.word 0xBEEF
.data 0x20
msg: .byte 'H', 'i', 10, 1 << 4
`;
  const r = assemble(source);
  assert.deepEqual(r.diagnostics, []);
  assert.equal(r.symbols.get('start'), 10);
  assert.equal(r.symbols.get('loop'), 11);
  assert.equal(r.symbols.get('msg'), 0x20);
  assert.equal(r.code[10], encodeI(OP.LI, 0, 7));
  assert.equal(r.code[11], encodeI(OP.ADDI, 0, 255));
  assert.equal(r.code[12], encodeImm8(OP.JNZ, 11));
  assert.equal(r.code[13], encodeImm8(OP.JMP, 10));
  assert.equal(r.code[14], 0xbeef);
  assert.deepEqual(Array.from(r.data.slice(0x20, 0x24)), [72, 105, 10, 16]);
  assert.equal(r.lineForWord[10], 3);
  assert.equal(r.lineForWord[11], 4);
});

test('forward code labels resolve in pass two', () => {
  const r = assemble('JMP done\nLI R0, 1\ndone: HLT\n');
  assert.deepEqual(r.diagnostics, []);
  assert.equal(r.code[0], encodeImm8(OP.JMP, 2));
  assert.equal(r.code[2], encodeReg(OP.HLT, 0));
});

test('reports bad registers, ranges, symbols and directives with positions', () => {
  const badRegister = assemble('LI R9, 1\n');
  assert.equal(badRegister.diagnostics[0]?.line, 1);
  assert.equal(badRegister.diagnostics[0]?.column, 4);
  assert.match(badRegister.diagnostics[0]?.message ?? '', /register R0-R7/);

  const outOfRange = assemble('LI R0, 999\n');
  assert.match(outOfRange.diagnostics[0]?.message ?? '', /out of range/);

  const missing = assemble('JMP nowhere\n');
  assert.match(missing.diagnostics[0]?.message ?? '', /unknown symbol/);

  const byteBeforeData = assemble('.byte 1\n');
  assert.match(byteBeforeData.diagnostics[0]?.message ?? '', /after a \.data/);

  const duplicate = assemble('x: NOP\nx: HLT\n');
  assert.match(duplicate.diagnostics[0]?.message ?? '', /duplicate label/);

  const badMnemonic = assemble('MOV R0, R1\nBOGUS R2\n');
  assert.equal(badMnemonic.diagnostics[0]?.line, 2);
  assert.match(badMnemonic.diagnostics[0]?.message ?? '', /unknown mnemonic/);
});

test('division and malformed expressions are reported, not thrown', () => {
  const div = assemble('LI R0, 1 / 0\n');
  assert.match(div.diagnostics[0]?.message ?? '', /division by zero/);
  const bad = assemble('LI R0, 1 +\n');
  assert.ok(bad.diagnostics.length > 0);
  const paren = assemble('LI R0, (1 + 2\n');
  assert.ok(paren.diagnostics.length > 0);
});

test('disassembler round-trips every implemented mnemonic', () => {
  const source = `
NOP
LI R1, 1
LD R2, [R3]
ST R4, [R5]
LDA R6, 0x10
STA R7, 0x11
MOV R1, R2
ADD R1, R2
ADDI R1, 2
SUB R1, R2
SUBI R1, 2
AND R1, R2
OR R1, R2
XOR R1, R2
SHL R1
SHR R1
CMP R1, R2
CMPI R1, 2
NOT R1
INC R1
DEC R1
JMP 0x20
JZ 0x21
JNZ 0x22
JC 0x23
JNC 0x24
CALL 0x25
RET
IN R1
OUT R2
HLT
`;
  const first = assemble(source);
  assert.deepEqual(first.diagnostics, []);
  const text = disassembleProgram(first.code.slice(0, first.words)).join('\n');
  const second = assemble(text);
  assert.deepEqual(second.diagnostics, []);
  for (let i = 0; i < first.words; i++) {
    assert.equal(second.code[i], first.code[i], `word ${i}: ${disassemble(first.code[i]!)}`);
  }
});

test('reserved words disassemble to .word and round-trip', () => {
  assert.equal(disassemble(0xffff), '.word 0xffff');
  const r = assemble('.word 0xffff\n');
  assert.deepEqual(r.diagnostics, []);
  assert.equal(r.code[0], 0xffff);
});

test('missing operands are errors and columns point at the fault', () => {
  for (const line of ['ADD R1,,R2', 'LI R0, 1,', 'LI R0, ']) {
    assert.ok(assemble(line).diagnostics.length > 0, line);
  }
  assert.ok(assemble('.data 0\n.byte 1,,2').diagnostics.length > 0);
  const bogus = assemble('      BOGUS R1').diagnostics[0]!;
  assert.deepEqual([bogus.line, bogus.column], [1, 7]);
  assert.equal(assemble('  ADD R0, R9').diagnostics[0]!.column, 11);
});
