import test from 'node:test';
import assert from 'node:assert/strict';
import { Circuit, type Wire } from '../src/core/gates.ts';
import {
  claAdder,
  decoder3to8,
  decoder5to32,
  fullAdder,
  incrementer,
  mux8,
  rippleAdder,
  zeroDetect,
} from '../src/core/chips.ts';

function inputs(c: Circuit, n: number): Wire[] {
  return Array.from({ length: n }, () => c.input());
}

function setBus(net: ReturnType<Circuit['build']>, wires: Wire[], value: number): void {
  for (let i = 0; i < wires.length; i++) {
    net.setInput(wires[i]!, ((value >> i) & 1) as 0 | 1);
  }
}

function readBus(net: ReturnType<Circuit['build']>, wires: Wire[]): number {
  let value = 0;
  for (let i = 0; i < wires.length; i++) if (net.read(wires[i]!)) value |= 1 << i;
  return value;
}

test('full adder truth table', () => {
  const c = new Circuit();
  const a = c.input();
  const b = c.input();
  const cin = c.input();
  const r = fullAdder(c, a, b, cin);
  const net = c.build();
  net.reset();
  for (let av = 0; av < 2; av++) {
    for (let bv = 0; bv < 2; bv++) {
      for (let cv = 0; cv < 2; cv++) {
        net.setInput(a, av as 0 | 1);
        net.setInput(b, bv as 0 | 1);
        net.setInput(cin, cv as 0 | 1);
        net.settle();
        const total = av + bv + cv;
        assert.equal(net.read(r.sum[0]!), total & 1);
        assert.equal(net.read(r.carry), total >> 1);
      }
    }
  }
});

test('ripple and carry-lookahead adders match arithmetic for all 8-bit operands', () => {
  const c = new Circuit();
  const a = inputs(c, 8);
  const b = inputs(c, 8);
  const cin = c.input();
  const ripple = rippleAdder(c, a, b, cin);
  const cla = claAdder(c, a, b, cin);
  const net = c.build();
  net.reset();
  net.setInput(cin, 0);
  for (let av = 0; av < 256; av++) {
    setBus(net, a, av);
    for (let bv = 0; bv < 256; bv++) {
      setBus(net, b, bv);
      net.settle();
      const sum = av + bv;
      assert.equal(readBus(net, ripple.sum), sum & 255, `ripple ${av}+${bv}`);
      assert.equal(net.read(ripple.carry), sum >> 8, `ripple carry ${av}+${bv}`);
      assert.equal(readBus(net, cla.sum), sum & 255, `cla ${av}+${bv}`);
      assert.equal(net.read(cla.carry), sum >> 8, `cla carry ${av}+${bv}`);
    }
  }
});

test('lookahead adder handles carry-in', () => {
  const c = new Circuit();
  const a = inputs(c, 8);
  const b = inputs(c, 8);
  const cin = c.input();
  const cla = claAdder(c, a, b, cin);
  const net = c.build();
  net.reset();
  net.setInput(cin, 1);
  for (let av = 0; av < 256; av += 7) {
    setBus(net, a, av);
    for (let bv = 0; bv < 256; bv += 11) {
      setBus(net, b, bv);
      net.settle();
      assert.equal(readBus(net, cla.sum), (av + bv + 1) & 255);
      assert.equal(net.read(cla.carry), (av + bv + 1) >> 8);
    }
  }
});

test('subtraction through the adder uses inverted B and carry-in', () => {
  const c = new Circuit();
  const a = inputs(c, 8);
  const b = inputs(c, 8);
  const notB = b.map((bit) => c.not(bit));
  const one = c.newWire();
  c.seed(one, 1);
  const diff = claAdder(c, a, notB, one);
  const net = c.build();
  net.reset();
  for (let av = 0; av < 256; av += 5) {
    setBus(net, a, av);
    for (let bv = 0; bv < 256; bv += 3) {
      setBus(net, b, bv);
      net.settle();
      assert.equal(readBus(net, diff.sum), (av - bv) & 255);
      assert.equal(net.read(diff.carry), av >= bv ? 1 : 0, 'no-borrow carry');
    }
  }
});

test('incrementer matches arithmetic for all 8-bit values', () => {
  const c = new Circuit();
  const a = inputs(c, 8);
  const inc = incrementer(c, a);
  const net = c.build();
  net.reset();
  for (let av = 0; av < 256; av++) {
    setBus(net, a, av);
    net.settle();
    assert.equal(readBus(net, inc.sum), (av + 1) & 255);
    assert.equal(net.read(inc.carry), av === 255 ? 1 : 0);
  }
});

test('8:1 mux selects every input', () => {
  const c = new Circuit();
  const sel = inputs(c, 3);
  const data = inputs(c, 8);
  const out = mux8(c, sel, data);
  const net = c.build();
  net.reset();
  for (let s = 0; s < 8; s++) {
    for (let v = 0; v < 8; v++) {
      setBus(net, sel, s);
      setBus(net, data, 1 << v);
      net.settle();
      assert.equal(net.read(out), s === v ? 1 : 0);
    }
  }
});

test('3-to-8 decoder is one-hot', () => {
  const c = new Circuit();
  const sel = inputs(c, 3);
  const out = decoder3to8(c, sel);
  const net = c.build();
  net.reset();
  for (let s = 0; s < 8; s++) {
    setBus(net, sel, s);
    net.settle();
    const active = out.map((wire) => net.read(wire));
    assert.equal(active.filter((v) => v === 1).length, 1);
    assert.equal(active[s], 1);
  }
});

test('5-to-32 decoder selects one opcode line', () => {
  const c = new Circuit();
  const sel = inputs(c, 5);
  const out = decoder5to32(c, sel);
  const net = c.build();
  net.reset();
  for (let s = 0; s < 32; s++) {
    setBus(net, sel, s);
    net.settle();
    assert.equal(out.reduce((count, wire) => count + net.read(wire), 0), 1);
    assert.equal(net.read(out[s]!), 1);
  }
});

test('zero detect is true only for zero', () => {
  const c = new Circuit();
  const bits = inputs(c, 8);
  const z = zeroDetect(c, bits);
  const net = c.build();
  net.reset();
  for (let v = 0; v < 256; v++) {
    setBus(net, bits, v);
    net.settle();
    assert.equal(net.read(z), v === 0 ? 1 : 0);
  }
});
