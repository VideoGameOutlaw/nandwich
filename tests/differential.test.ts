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
  assert.equal(c.ra, e.ra, `${label}: ra`);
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
    let op = Math.floor(rnd() * 31);
    if (straightLine && ((op >= 21 && op <= 27) || op === 30)) op = Math.floor(rnd() * 21);
    const rd = Math.floor(rnd() * 8);
    const rs = Math.floor(rnd() * 8);
    const imm = Math.floor(rnd() * 256);
    code[i] = (op << 11) | (rd << 8) | (rs << 5) | (imm & 31);
    if (op === 1 || op === 4 || op === 5 || op === 8 || op === 10 || op === 17 || (op >= 21 && op <= 26) || op === 28 || op === 29) {
      code[i] = (op << 11) | (rd << 8) | imm;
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
    for (let s = 0; s < 64; s++) {
      cpu.step();
      emu.step();
    }
    compare(cpu, emu, `program ${p}`);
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
