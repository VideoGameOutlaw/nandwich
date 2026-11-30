import test from 'node:test';
import assert from 'node:assert/strict';
import { GateCpu } from '../src/core/cpu.ts';
import { assemble } from '../src/core/assembler.ts';
import { decodeTeletype } from '../src/core/emulator.ts';
import { SAMPLES } from '../src/core/programs.ts';

function source(id: string): string {
  const sample = SAMPLES.find((s) => s.id === id);
  assert.ok(sample, `sample ${id}`);
  return sample.source;
}

function load(id: string): GateCpu {
  const asm = assemble(source(id));
  assert.deepEqual(asm.diagnostics, []);
  const cpu = new GateCpu();
  cpu.loadProgram(asm.code, asm.data);
  return cpu;
}

function run(cpu: GateCpu, maxSteps: number): void {
  for (let i = 0; i < maxSteps && !cpu.isHalted(); i++) cpu.step();
}

test('halting samples reach their expected output through the gates', () => {
  const cases: Array<{ id: string; expected: string }> = [
    { id: 'fibonacci', expected: '00 01 01 02 03 05 08 0D 15 22 ' },
    {
      id: 'primes',
      expected:
        '02 03 05 07 0B 0D 11 13 17 1D 1F 25 29 2B 2F 35 3B 3D 43 47 49 4F 53 59 61 65 67 6B 6D 71 7F ',
    },
    { id: 'multdiv', expected: '8F\n0D 00\n' },
    { id: 'bubble', expected: '00 01 02 03 04 05 06 07 08 09 ' },
    { id: 'recfib', expected: '00 01 01 02 03 05 08 0D 15 22 37 59 ' },
    {
      id: 'hanoi',
      expected:
        'A>B A>C B>C A>B C>A C>B A>B A>C B>C B>A C>A B>C A>B A>C B>C ',
    },
    { id: 'teletype', expected: 'NANDWICH - NAND GATES\n' },
  ];
  for (const item of cases) {
    const cpu = load(item.id);
    run(cpu, 12000);
    assert.equal(cpu.isHalted(), true, `${item.id} halted`);
    assert.equal(decodeTeletype(cpu.memory.teletype), item.expected, item.id);
    if (item.id === 'bubble') {
      assert.deepEqual(Array.from(cpu.memory.ram.slice(0, 10)), [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
    }
  }
});

test('display samples light the 16x16 display through the gates', () => {
  const bitmap = load('bitmap');
  run(bitmap, 12000);
  assert.equal(bitmap.isHalted(), false);
  assert.equal(Array.from(bitmap.memory.ram.slice(0x80, 0xa0)).filter((v) => v !== 0).length, 32);

  const maze = load('maze');
  run(maze, 12000);
  assert.equal(maze.isHalted(), false);
  const mazeDisplay = Array.from(maze.memory.ram.slice(0x80, 0x90));
  assert.deepEqual(mazeDisplay, [0xff, 0xff, 0x81, 0x01, 0xbd, 0x01, 0x81, 0x01, 0x81, 0x7d, 0x99, 0x01, 0x81, 0x01, 0x81, 0xf9]);

  const life = load('life');
  run(life, 2000);
  assert.equal(life.isHalted(), false);
  assert.deepEqual(Array.from(life.memory.ram.slice(0x80, 0xa0)), Array.from(life.memory.ram.slice(0, 0x20)));
  assert.ok(Array.from(life.memory.ram.slice(0x80, 0xa0)).some((v) => v !== 0));
});
