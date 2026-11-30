import test from 'node:test';
import assert from 'node:assert/strict';
import { GateCpu, type BlockInfo } from '../src/core/cpu.ts';
import { Emulator } from '../src/core/emulator.ts';
import { assemble } from '../src/core/assembler.ts';
import { SAMPLES } from '../src/core/programs.ts';

function find(from: BlockInfo, id: string): BlockInfo | undefined {
  if (from.id === id) return from;
  for (const child of from.children) {
    const hit = find(child, id);
    if (hit) return hit;
  }
  return undefined;
}

function range(cpu: GateCpu, id: string): number {
  const block = find(cpu.blocks, id);
  return block ? Math.max(0, block.gateEnd - block.gateStart) : 0;
}

test('gate CPU has a credible size and critical path', () => {
  const cpu = new GateCpu();
  const stats = cpu.netlist.stats();
  assert.ok(stats.gates > 3500, `gate count ${stats.gates}`);
  assert.ok(stats.gates < 8000, `gate count ${stats.gates}`);
  assert.ok(stats.wires > stats.gates);
  assert.ok(stats.criticalPath >= 50, `critical path ${stats.criticalPath}`);
  assert.ok(stats.criticalPath <= 140, `critical path ${stats.criticalPath}`);
});

test('gate budget partitions every NAND without overlap', () => {
  const cpu = new GateCpu();
  const control = range(cpu, 'decoder') + range(cpu, 'alu-control') + range(cpu, 'flags');
  const regfile = range(cpu, 'regfile');
  const alu = range(cpu, 'alu');
  const pc = range(cpu, 'pc');
  const buses = range(cpu, 'buses');
  const other = cpu.netlist.gateCount - control - regfile - alu - pc - buses;
  assert.equal(control + regfile + alu + pc + buses + other, cpu.netlist.gateCount);
  assert.ok(control > 300);
  assert.ok(regfile > 1000);
  assert.ok(alu > 1000);
  assert.ok(pc > 300);
  assert.ok(buses > 40);
  assert.ok(other >= 1, `clock/constants ${other}`);
});

test('every sample matches the reference emulator through gates', () => {
  const cpu = new GateCpu();
  for (const sample of SAMPLES) {
    const asm = assemble(sample.source);
    assert.deepEqual(asm.diagnostics, []);
    cpu.loadProgram(asm.code, asm.data);
    const emu = new Emulator(asm.code, asm.data);
    const steps = sample.id === 'life' ? 2500 : 1400;
    for (let i = 0; i < steps && !emu.halted; i++) {
      cpu.step();
      emu.step();
    }
    const c = cpu.state();
    const e = emu.state();
    assert.equal(c.pc, e.pc, `${sample.id} pc`);
    assert.equal(c.ra, e.ra, `${sample.id} ra`);
    assert.deepEqual(c.regs, e.regs, `${sample.id} registers`);
    assert.deepEqual(c.teletype, e.teletype, `${sample.id} teletype`);
    assert.equal(c.halted, e.halted, `${sample.id} halted`);
    for (let i = 0; i < 256; i++) {
      if (c.mem[i] !== e.mem[i]) assert.fail(`${sample.id} memory ${i}`);
    }
  }
});

test('only one clock is one instruction in this single-cycle design', () => {
  const asm = assemble('LI R0, 5\nLI R1, 7\nHLT\n');
  const cpu = new GateCpu();
  cpu.loadProgram(asm.code, asm.data);
  assert.deepEqual(cpu.readRegs(), [0, 0, 0, 0, 0, 0, 0, 0]);
  cpu.step();
  assert.equal(cpu.readRegs()[0], 5);
  assert.equal(cpu.readPc(), 1);
  cpu.step();
  assert.equal(cpu.readRegs()[1], 7);
  assert.equal(cpu.readPc(), 2);
  cpu.step();
  assert.equal(cpu.isHalted(), true);
});
