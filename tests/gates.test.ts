import test from 'node:test';
import assert from 'node:assert/strict';
import { Circuit } from '../src/core/gates.ts';
import { dff, register } from '../src/core/chips.ts';

function nandCircuit(): { net: ReturnType<Circuit['build']>; a: number; b: number; out: number } {
  const c = new Circuit();
  const a = c.input();
  const b = c.input();
  const out = c.nand(a, b);
  return { net: c.build(), a, b, out };
}

test('NAND truth table and event propagation', () => {
  const { net, a, b, out } = nandCircuit();
  net.reset();
  const cases: Array<[number, number, number]> = [
    [0, 0, 1],
    [0, 1, 1],
    [1, 0, 1],
    [1, 1, 0],
  ];
  for (const [av, bv, expected] of cases) {
    net.setInput(a, av as 0 | 1);
    net.setInput(b, bv as 0 | 1);
    net.settle();
    assert.equal(net.read(out), expected, `NAND(${av},${bv})`);
  }
});

test('XOR built from NAND matches its truth table', () => {
  const c = new Circuit();
  const a = c.input();
  const b = c.input();
  const out = c.xor(a, b);
  const net = c.build();
  net.reset();
  for (let av = 0; av < 2; av++) {
    for (let bv = 0; bv < 2; bv++) {
      net.setInput(a, av as 0 | 1);
      net.setInput(b, bv as 0 | 1);
      net.settle();
      assert.equal(net.read(out), av ^ bv);
    }
  }
});

test('D flip-flop captures on the rising edge and holds', () => {
  const c = new Circuit();
  const d = c.input();
  const clk = c.input();
  const clkBar = c.nand(clk, clk);
  const q = dff(c, d, clk, clkBar);
  const net = c.build();
  net.reset();
  net.setInput(clk, 0);
  net.setInput(d, 1);
  net.settle();
  assert.equal(net.read(q), 0, 'low clock does not pass through');

  net.setInput(clk, 1);
  net.settle();
  assert.equal(net.read(q), 1, 'rising edge captures one');

  net.setInput(d, 0);
  net.settle();
  assert.equal(net.read(q), 1, 'clock high holds');

  net.setInput(clk, 0);
  net.settle();
  net.setInput(clk, 1);
  net.settle();
  assert.equal(net.read(q), 0, 'next rising edge captures zero');

  net.reset();
  net.setInput(clk, 0);
  net.settle();
  assert.equal(net.read(q), 0, 'reset clears the flip-flop');
});

test('load-enabled register holds when load is low', () => {
  const c = new Circuit();
  const clk = c.input();
  const clkBar = c.nand(clk, clk);
  const load = c.input();
  const d = [c.input(), c.input()];
  const q = register(c, clk, clkBar, d, load);
  const net = c.build();
  net.reset();
  net.setInput(clk, 0);
  net.setInput(load, 1);
  net.setInput(d[0]!, 1);
  net.setInput(d[1]!, 0);
  net.settle();
  net.setInput(clk, 1);
  net.settle();
  assert.deepEqual([net.read(q[0]!), net.read(q[1]!)], [1, 0]);

  net.setInput(clk, 0);
  net.setInput(load, 0);
  net.setInput(d[0]!, 0);
  net.setInput(d[1]!, 1);
  net.settle();
  net.setInput(clk, 1);
  net.settle();
  assert.deepEqual([net.read(q[0]!), net.read(q[1]!)], [1, 0], 'load low holds the old value');
});

test('netlist reset restores seeded flip-flop state', () => {
  const c = new Circuit();
  const clk = c.input();
  const clkBar = c.nand(clk, clk);
  const d = c.input();
  const q = dff(c, d, clk, clkBar);
  const net = c.build();
  net.reset();
  net.setInput(d, 1);
  net.setInput(clk, 1);
  net.settle();
  assert.equal(net.read(q), 1);
  net.reset();
  net.setInput(clk, 0);
  net.settle();
  assert.equal(net.read(q), 0);
});

test('gate count and critical path are tracked', () => {
  const c = new Circuit();
  const a = c.input();
  const b = c.input();
  const n = c.nand(a, b);
  const x = c.xor(n, a);
  const net = c.build();
  assert.ok(net.gateCount >= 5);
  assert.ok(net.criticalPath >= 2);
  assert.equal(typeof x, 'number');
});
