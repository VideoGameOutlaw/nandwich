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

test('the blocks partition every NAND without gaps or overlap', () => {
  const cpu = new GateCpu();
  let at = 1; // gate 0 is the shared clock inverter
  for (const block of cpu.blocks.children) {
    if (block.kind === 'memory') continue;
    assert.equal(block.gateStart, at, block.id);
    at = block.gateEnd;
    const walk = (b: typeof block): void => {
      if (b.children.length === 0) return;
      let inner = b.gateStart;
      for (const child of b.children) {
        assert.equal(child.gateStart, inner, child.id);
        inner = child.gateEnd;
        walk(child);
      }
      assert.equal(inner, b.gateEnd, b.id);
    };
    walk(block);
  }
  assert.equal(at, cpu.netlist.gateCount);
  assert.equal(cpu.netlist.flipFlops.length, 64 + 3 + 8 + 8 + 1);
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
    assert.equal(c.sp, e.sp, `${sample.id} ra`);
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
