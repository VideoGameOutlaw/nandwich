import test from 'node:test';
import assert from 'node:assert/strict';
import { GateCpu } from '../src/core/cpu.ts';
import { Emulator } from '../src/core/emulator.ts';

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function compare(cpu: GateCpu, emu: Emulator, label: string): void {
  const c = cpu.state();
  const e = emu.state();
  assert.equal(c.pc, e.pc, `${label}: pc`);
  assert.equal(c.sp, e.sp, `${label}: sp`);
  assert.equal(c.z, e.z, `${label}: z`);
  assert.equal(c.n, e.n, `${label}: n`);
  assert.equal(c.c, e.c, `${label}: c`);
  assert.equal(c.halted, e.halted, `${label}: halted`);
  assert.deepEqual(c.regs, e.regs, `${label}: registers`);
  assert.deepEqual(c.teletype, e.teletype, `${label}: teletype`);
  for (let i = 0; i < 256; i++) {
    if (c.mem[i] !== e.mem[i]) {
      assert.fail(`${label}: memory byte ${i.toString(16)} is ${c.mem[i]}, expected ${e.mem[i]}`);
    }
  }
}

function randomCode(rnd: () => number, length: number, straightLine: boolean): Uint16Array {
  const code = new Uint16Array(256);
  for (let i = 0; i < length; i++) {
    let op = Math.floor(rnd() * 32);
    if (straightLine && ((op >= 21 && op <= 27) || op >= 30)) op = Math.floor(rnd() * 21);
    const rd = Math.floor(rnd() * 8);
    const rs = Math.floor(rnd() * 8);
    const imm = Math.floor(rnd() * 256);
    code[i] = (op << 11) | (rd << 8) | (rs << 5) | (imm & 31);
    // Jumps stay inside the program instead of landing in a run of NOPs.
    const isJump = op >= 21 && op <= 26;
    if (op === 1 || op === 4 || op === 5 || op === 8 || op === 10 || op === 17 || (op >= 21 && op <= 26) || op === 28 || op === 29) {
      code[i] = (op << 11) | (rd << 8) | (isJump ? imm % length : imm);
    }
  }
  return code;
}

test('two thousand random programs match the reference emulator', () => {
  const cpu = new GateCpu();
  for (let p = 0; p < 2000; p++) {
    const rnd = mulberry32(0x9e3779b9 ^ (p * 0x85ebca6b));
    const length = 16 + Math.floor(rnd() * 48);
    const code = randomCode(rnd, length, false);
    const data = new Uint8Array(256);
    for (let i = 0; i < 96; i++) data[i] = Math.floor(rnd() * 256);
    cpu.loadProgram(code, data);
    const emu = new Emulator(code, data);
    emu.inputPort = Math.floor(rnd() * 256);
    cpu.setInputPort(emu.inputPort);
    for (let s = 0; s < 64; s++) {
      cpu.step();
      emu.step();
    }
    compare(cpu, emu, `program ${p}`);
  }
});

test('0xE1 reads the input port in the emulator and in both engines', async () => {
  // LI R0, 5; STA R0, 0xE1; LDA R1, 0xE1; LI R2, 0xE1; LD R3, [R2]; HLT
  const code = [0x0805, 0x28e1, 0x21e1, 0x0ae1, 0x1340, 0xf000];
  for (const fast of [false, true]) {
    const cpu = new GateCpu();
    await cpu.compile();
    cpu.loadProgram(code);
    cpu.setInputPort(0x5a);
    const emu = new Emulator(code);
    emu.inputPort = 0x5a;
    for (let i = 0; i < 6; i++) emu.step();
    if (fast) cpu.runFast(6);
    else for (let i = 0; i < 6; i++) cpu.step();
    assert.equal(emu.regs[1], 0x5a);
    assert.equal(emu.regs[3], 0x5a);
    assert.equal(emu.mem[0xe1], 5);
    compare(cpu, emu, fast ? 'compiled port' : 'event port');
  }
});

test('five hundred straight-line programs exercise the datapath', () => {
  const cpu = new GateCpu();
  for (let p = 0; p < 500; p++) {
    const rnd = mulberry32(0x1234567 + p * 2654435761);
    const length = 32 + Math.floor(rnd() * 64);
    const code = randomCode(rnd, length, true);
    code[length - 1] = 30 << 11;
    const data = new Uint8Array(256);
    for (let i = 0; i < 128; i++) data[i] = Math.floor(rnd() * 256);
    cpu.loadProgram(code, data);
    const emu = new Emulator(code, data);
    for (let s = 0; s < 96; s++) {
      cpu.step();
      emu.step();
    }
    compare(cpu, emu, `straight ${p}`);
  }
});

test('the compiled engine agrees with the event-driven one on every wire', async () => {
  const slow = new GateCpu();
  const fast = new GateCpu();
  await fast.compile();
  for (let p = 0; p < 400; p++) {
    const rnd = mulberry32(0x51ed27 + p * 2246822519);
    const code = randomCode(rnd, 16 + Math.floor(rnd() * 48), false);
    const data = new Uint8Array(256);
    for (let i = 0; i < 256; i++) data[i] = Math.floor(rnd() * 256);
    const port = Math.floor(rnd() * 256);
    for (const cpu of [slow, fast]) {
      cpu.loadProgram(code, data);
      cpu.setInputPort(port);
    }
    const emu = new Emulator(code, data);
    emu.inputPort = port;
    for (let burst = 0; burst < 4; burst++) {
      const n = 1 + Math.floor(rnd() * 40);
      let expected = 0;
      for (let i = 0; i < n; i++) {
        if (!slow.isHalted()) expected++;
        slow.step();
        emu.step();
      }
      assert.equal(fast.runFast(n), expected, `program ${p} cycle count`);
      for (let w = 0; w < slow.netlist.wireCount; w++) {
        if (slow.netlist.values[w] !== fast.netlist.values[w]) {
          assert.fail(`program ${p} burst ${burst}: wire ${w} differs`);
        }
      }
    }
    compare(fast, emu, `compiled ${p}`);
    compare(slow, emu, `event ${p}`);
  }
});

test('engines can be swapped in the middle of a program', async () => {
  const cpu = new GateCpu();
  await cpu.compile();
  for (let p = 0; p < 100; p++) {
    const rnd = mulberry32(0xabcdef + p * 40503);
    const code = randomCode(rnd, 64, false);
    cpu.loadProgram(code);
    const emu = new Emulator(code);
    for (let i = 0; i < 12; i++) {
      if (i % 2 === 0) for (let k = 0; k < 5; k++) cpu.step();
      else cpu.runFast(5);
      for (let k = 0; k < 5; k++) emu.step();
    }
    compare(cpu, emu, `mixed ${p}`);
  }
});

test('the compiled engine stops before a breakpoint and resumes past it', async () => {
  const cpu = new GateCpu();
  await cpu.compile();
  // INC R0; JMP 0
  cpu.loadProgram([19 << 11, 21 << 11]);
  const breaks = new Uint8Array(256);
  breaks[0] = 1;
  assert.equal(cpu.runFast(100, breaks), 2);
  assert.equal(cpu.readPc(), 0);
  assert.equal(cpu.readRegs()[0], 1);
  assert.equal(cpu.runFast(100, breaks), 2);
  assert.equal(cpu.readRegs()[0], 2);
});

test('a full teletype buffer does not lose or reorder output', async () => {
  const cpu = new GateCpu();
  await cpu.compile();
  // loop: INC R0; OUT R0; JMP loop
  cpu.loadProgram([19 << 11, 29 << 11, 21 << 11]);
  assert.equal(cpu.runFast(30_000), 30_000);
  const tail = cpu.memory.teletype;
  assert.equal(tail.length, 4096);
  assert.equal(tail[4095], 10_000 & 255);
  for (let i = 1; i < tail.length; i++) assert.equal(tail[i], (tail[i - 1]! + 1) & 255);
});
