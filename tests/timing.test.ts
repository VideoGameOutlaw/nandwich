import test from 'node:test';
import assert from 'node:assert/strict';
import { GateCpu } from '../src/core/cpu.ts';
import { assemble } from '../src/core/assembler.ts';
import { SAMPLES } from '../src/core/programs.ts';
import { busHistory, traceClock, valuesAt } from '../src/core/timing.ts';

test('a unit-delay replay ends on exactly the state a normal step reaches', () => {
  for (const id of ['hanoi', 'life', 'recfib', 'primes']) {
    const asm = assemble(SAMPLES.find((s) => s.id === id)!.source);
    const cpu = new GateCpu();
    cpu.loadProgram(asm.code, asm.data);
    for (let i = 0; i < 150 && !cpu.isHalted(); i++) {
      const before = Uint8Array.from(cpu.netlist.values);
      const trace = traceClock(cpu);
      assert.deepEqual(cpu.netlist.values, before, 'tracing must not disturb the machine');
      cpu.step();
      for (let w = 0; w < cpu.netlist.wireCount; w++) {
        if (trace.final[w] !== cpu.netlist.values[w]) assert.fail(`${id} clock ${i}: wire ${w}`);
      }
    }
  }
});

test('every switch is one NAND delay after the event that caused it', () => {
  const cpu = new GateCpu();
  // ADD R0, R1 with operands that ripple a carry.
  cpu.loadProgram(assemble('LI R0, 0x7F\nLI R1, 1\nADD R0, R1\nHLT').code);
  cpu.step();
  cpu.step();
  const trace = traceClock(cpu);
  const net = cpu.netlist;
  let gates = 0;
  for (let k = 0; k < trace.time.length; k++) {
    const c = trace.cause[k]!;
    const g = net.driver[trace.wire[k]!]!;
    if (c < 0 || g < 0) continue;
    gates++;
    assert.equal(trace.time[k]! - trace.time[c]!, 1);
    assert.ok(net.gateA(g) === trace.wire[c] || net.gateB(g) === trace.wire[c]);
  }
  assert.ok(gates > 100);
  // The register holds the sum, and its history really starts at the old value.
  const history = busHistory(trace, cpu.wires.regs[0]!);
  assert.equal(history[0]!.value, 0x7f);
  assert.equal(history[history.length - 1]!.value, 0x80);
});

test('settling never beats the marked path, and replaying to the end is final', () => {
  const cpu = new GateCpu();
  cpu.loadProgram(assemble('LI R0, 0xFF\nINC R0\nPUSH R0\nHLT').code);
  for (let i = 0; i < 3; i++) {
    const trace = traceClock(cpu);
    const path = trace.criticalEvents;
    assert.equal(trace.time[path[0]!], 0);
    assert.equal(trace.time[path[path.length - 1]!], trace.settleAt);
    const values = new Uint8Array(cpu.netlist.wireCount);
    const age = new Uint8Array(cpu.netlist.wireCount);
    valuesAt(trace, trace.end, values, age);
    assert.deepEqual(values, trace.final);
    cpu.step();
  }
});

test('a constant-zero hazard is reported as a glitch', () => {
  // XOR R0, R0 forces 0 from equal operands that change together: the result
  // is stable but the adders, which are not selected, still ripple.
  const cpu = new GateCpu();
  cpu.loadProgram(assemble('LI R0, 0xFF\nXOR R0, R0\nHLT').code);
  cpu.step();
  const trace = traceClock(cpu);
  assert.ok(trace.glitches.length > 0);
  for (const w of trace.glitches) {
    const n = trace.wire.filter((x) => x === w).length;
    assert.ok(n > (trace.initial[w] === trace.final[w] ? 0 : 1));
  }
  assert.ok(trace.wasted >= trace.glitches.length);
});

test('the static critical path is a chain of adjacent gates of rising level', () => {
  const net = new GateCpu().netlist;
  const path = net.longestPath();
  assert.equal(path.length, net.criticalPath);
  path.forEach((g, i) => {
    assert.equal(net.levels[g], i + 1);
    if (i > 0) {
      const from = net.gateOut(path[i - 1]!);
      assert.ok(net.gateA(g) === from || net.gateB(g) === from);
    }
  });
});
