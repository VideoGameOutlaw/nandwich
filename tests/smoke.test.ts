import test from 'node:test';
import assert from 'node:assert/strict';
import { GateCpu } from '../src/core/cpu.ts';
import { Emulator } from '../src/core/emulator.ts';
import { assemble } from '../src/core/assembler.ts';

test('gate cpu can add', () => {
  const asm = assemble(`
    LI R0, 5
    LI R1, 7
    ADD R0, R1
    HLT
  `);
  assert.equal(asm.diagnostics.length, 0);
  const cpu = new GateCpu();
  cpu.loadProgram(asm.code, asm.data);
  for (let i = 0; i < 10 && !cpu.isHalted(); i++) cpu.step();
  const st = cpu.state();
  assert.deepEqual(st.regs.slice(0, 2), [12, 7]);
  assert.equal(st.pc, 4);
  assert.equal(st.halted, true);

  const emu = new Emulator(asm.code, asm.data);
  for (let i = 0; i < 10 && !emu.halted; i++) emu.step();
  assert.deepEqual(Array.from(emu.regs).slice(0, 2), [12, 7]);
  assert.equal(emu.pc, st.pc);
  assert.equal(emu.halted, st.halted);
});
