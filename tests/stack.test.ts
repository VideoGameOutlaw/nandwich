import test from 'node:test';
import assert from 'node:assert/strict';
import { GateCpu } from '../src/core/cpu.ts';
import { assemble } from '../src/core/assembler.ts';
import { disassemble } from '../src/core/disassembler.ts';

function boot(source: string): GateCpu {
  const asm = assemble(source);
  assert.deepEqual(asm.diagnostics, []);
  const cpu = new GateCpu();
  cpu.loadProgram(asm.code, asm.data);
  for (let i = 0; i < 500 && !cpu.isHalted(); i++) cpu.step();
  return cpu;
}

test('PUSH and POP reverse a sequence and leave SP where it was', () => {
  const cpu = boot('LI R0, 1\nLI R1, 2\nLI R2, 3\nPUSH R0\nPUSH R1\nPUSH R2\nPOP R3\nPOP R4\nPOP R5\nHLT');
  assert.deepEqual(cpu.readRegs().slice(3, 6), [3, 2, 1]);
  assert.equal(cpu.readSp(), 0);
  assert.deepEqual(Array.from(cpu.memory.ram.slice(0xfd)), [3, 2, 1]);
});

test('CALL pushes the return address and nested calls return in order', () => {
  const cpu = boot('CALL a\nHLT\na:\nCALL b\nOUT R0\nRET\nb:\nCALL c\nINC R0\nRET\nc:\nLI R0, 65\nRET');
  assert.deepEqual(cpu.memory.teletype, [66]);
  assert.equal(cpu.isHalted(), true);
  assert.equal(cpu.readPc(), 2);
  assert.equal(cpu.memory.ram[0xff], 1);
  assert.equal(cpu.memory.ram[0xfe], 3);
  assert.equal(cpu.memory.ram[0xfd], 6);
});

test('WRSP and RDSP move the stack pointer without touching flags', () => {
  const cpu = boot('LI R0, 0x80\nCMPI R0, 0x80\nWRSP R0\nPUSH R0\nRDSP R1\nHLT');
  assert.equal(cpu.readSp(), 0x7f);
  assert.equal(cpu.readRegs()[1], 0x7f);
  assert.equal(cpu.readFlags().z, 1);
  assert.equal(cpu.memory.ram[0x7f], 0x80);
});

test('a PUSH landing on the teletype address prints', () => {
  const cpu = boot("LI R0, 0xE1\nWRSP R0\nLI R1, 'x'\nPUSH R1\nHLT");
  assert.deepEqual(cpu.memory.teletype, [120]);
});

test('stack instructions encode and disassemble', () => {
  const asm = assemble('PUSH R3\nPOP R4\nRDSP R5\nWRSP R6');
  assert.deepEqual(Array.from(asm.code.slice(0, 4)), [0xfb00, 0xfc01, 0xfd02, 0xfe03]);
  assert.deepEqual(Array.from(asm.code.slice(0, 4), disassemble), ['PUSH R3', 'POP R4', 'RDSP R5', 'WRSP R6']);
  assert.equal(disassemble(0xfb10), '.word 0xfb10');
});

test('EXT is not a mnemonic', () => {
  assert.match(assemble('EXT R0').diagnostics[0]!.message, /unknown mnemonic/);
});
