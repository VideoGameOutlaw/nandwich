import test from 'node:test';
import assert from 'node:assert/strict';
import { Emulator, alu, decodeTeletype } from '../src/core/emulator.ts';
import { assemble } from '../src/core/assembler.ts';
import { SAMPLES } from '../src/core/programs.ts';

function run(source: string, steps: number, inputPort = 0): Emulator {
  const asm = assemble(source);
  assert.deepEqual(asm.diagnostics, []);
  const emu = new Emulator(asm.code, asm.data);
  emu.inputPort = inputPort;
  for (let i = 0; i < steps && !emu.halted; i++) emu.step();
  return emu;
}

function sample(id: string): Emulator {
  const program = SAMPLES.find((s) => s.id === id);
  assert.ok(program, `sample ${id}`);
  const asm = assemble(program.source);
  assert.deepEqual(asm.diagnostics, []);
  const emu = new Emulator(asm.code, asm.data);
  const steps = id === 'life' ? 160000 : id === 'bitmap' || id === 'maze' ? 12000 : 8000;
  for (let i = 0; i < steps && !emu.halted; i++) emu.step();
  return emu;
}

test('ALU arithmetic and flags match known values', () => {
  assert.deepEqual(alu('add', 255, 1), { result: 0, carry: 1, z: 1, n: 0 });
  assert.deepEqual(alu('sub', 5, 7), { result: 254, carry: 0, z: 0, n: 1 });
  assert.deepEqual(alu('sub', 7, 5), { result: 2, carry: 1, z: 0, n: 0 });
  assert.deepEqual(alu('shl', 0x80, 0), { result: 0, carry: 1, z: 1, n: 0 });
  assert.deepEqual(alu('shr', 3, 0), { result: 1, carry: 1, z: 0, n: 0 });
  assert.deepEqual(alu('and', 0b1100, 0b1010), { result: 0b1000, carry: 0, z: 0, n: 0 });
  assert.deepEqual(alu('or', 0b1100, 0b1010), { result: 0b1110, carry: 0, z: 0, n: 0 });
  assert.deepEqual(alu('xor', 0b1100, 0b1010), { result: 0b0110, carry: 0, z: 0, n: 0 });
  assert.deepEqual(alu('not', 0x0f, 0), { result: 0xf0, carry: 0, z: 0, n: 1 });
  assert.deepEqual(alu('inc', 255, 0), { result: 0, carry: 1, z: 1, n: 0 });
  assert.deepEqual(alu('dec', 0, 0), { result: 255, carry: 0, z: 0, n: 1 });
});

test('Fibonacci sample prints ten hex values', () => {
  const emu = sample('fibonacci');
  assert.equal(emu.halted, true);
  assert.equal(decodeTeletype(emu.teletype), '00 01 01 02 03 05 08 0D 15 22 ');
});

test('prime sieve finds every prime below 128', () => {
  const emu = sample('primes');
  assert.equal(emu.halted, true);
  const expected = '02 03 05 07 0B 0D 11 13 17 1D 1F 25 29 2B 2F 35 3B 3D 43 47 49 4F 53 59 61 65 67 6B 6D 71 7F ';
  assert.equal(decodeTeletype(emu.teletype), expected);
});

test('multiply and divide sample produces known results', () => {
  const emu = sample('multdiv');
  assert.equal(emu.halted, true);
  assert.equal(decodeTeletype(emu.teletype), '8F\n0D 00\n');
});

test('bubble sort sorts RAM in place', () => {
  const emu = sample('bubble');
  assert.equal(emu.halted, true);
  assert.deepEqual(Array.from(emu.mem.slice(0, 10)), [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
  assert.equal(decodeTeletype(emu.teletype), '00 01 02 03 04 05 06 07 08 09 ');
});

test('teletype sample prints its string', () => {
  const emu = sample('teletype');
  assert.equal(emu.halted, true);
  assert.equal(decodeTeletype(emu.teletype), 'NANDWICH - NAND GATES\n');
});

test('bitmap animation lights the display', () => {
  const emu = sample('bitmap');
  const display = Array.from(emu.mem.slice(0x80, 0xa0));
  assert.equal(display.filter((v) => v !== 0).length, 32);
});

test('maze walker lights the maze and the moving row', () => {
  const emu = sample('maze');
  const display = Array.from(emu.mem.slice(0x80, 0xa0));
  assert.equal(display.filter((v) => v !== 0).length, 32);
  assert.deepEqual(display.slice(0, 16), [0xff, 0xff, 0x81, 0x01, 0xbd, 0x01, 0x81, 0x01, 0x81, 0x7d, 0x99, 0x01, 0x81, 0x01, 0x81, 0xf9]);
});

test('Game of Life completes a generation and mirrors it to the display', () => {
  const emu = sample('life');
  assert.equal(emu.halted, false);
  assert.deepEqual(Array.from(emu.mem.slice(0x80, 0xa0)), Array.from(emu.mem.slice(0, 0x20)));
  assert.ok(Array.from(emu.mem.slice(0x80, 0xa0)).some((v) => v !== 0));
});

test('loads, stores, and the memory map follow the ISA', () => {
  const emu = run(
    `
.data 0
.byte 0x42
.org 0
LI R0, 0
LD R1, [R0]
LDA R2, 0
STA R1, 5
LI R0, 6
ST R2, [R0]
LI R3, 0x41
OUT R3
LI R0, 0x80
LI R4, 0xFF
ST R4, [R0]
HLT
`,
    50,
  );
  assert.equal(emu.halted, true);
  assert.equal(emu.mem[5], 0x42);
  assert.equal(emu.mem[6], 0x42);
  assert.equal(emu.mem[0x80], 0xff);
  assert.deepEqual(emu.teletype, [0x41]);
});

test('input port is read by IN', () => {
  const emu = run('IN R0\nHLT\n', 10, 0x5a);
  assert.equal(emu.regs[0], 0x5a);
});

test('branch conditions use Z and C', () => {
  const emu = run(
    `
LI R0, 5
LI R1, 5
CMP R0, R1
JZ equal
LI R2, 1
JMP end
equal:
LI R2, 2
end:
CMPI R0, 3
JC above
LI R3, 1
JMP done
above:
LI R3, 2
done:
HLT
`,
    50,
  );
  assert.equal(emu.regs[2], 2);
  assert.equal(emu.regs[3], 2);
});

test('halt freezes architectural state and reset restores data', () => {
  const asm = assemble('LI R0, 7\nHLT\n');
  const emu = new Emulator(asm.code, asm.data);
  for (let i = 0; i < 10; i++) emu.step();
  assert.equal(emu.regs[0], 7);
  assert.equal(emu.halted, true);
  assert.equal(emu.pc, 2);
  const before = emu.pc;
  emu.step();
  assert.equal(emu.pc, before);
  emu.reset();
  assert.equal(emu.regs[0], 0);
  assert.equal(emu.halted, false);
  assert.equal(emu.pc, 0);
});

test('teletype decoding handles newlines, tabs and backspace', () => {
  assert.equal(decodeTeletype([65, 10, 66, 9, 67, 8, 68]), 'A\nB    D');
});
