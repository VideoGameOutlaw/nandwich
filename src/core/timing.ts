import type { GateCpu } from './cpu.ts';
import type { Gate, Wire } from './gates.ts';
import { INPUT_ADDR, TELETYPE_ADDR } from './isa.ts';

/** The device models answer this many NAND delays after their address moves. */
export const DEVICE_DELAY = 4;

export interface ClockTrace {
  /** Event k: at `time[k]` wire `wire[k]` became `value[k]`. Sorted by time. */
  time: Int32Array;
  wire: Int32Array;
  value: Uint8Array;
  /** Event that caused this one, or -1 for the clock edges. */
  cause: Int32Array;
  initial: Uint8Array;
  final: Uint8Array;
  /** Delay at which the clock falls, after everything has settled. */
  fallAt: number;
  end: number;
  /** Last change after the rising edge. */
  settleAt: number;
  /** Combinational wires that switched more often than their result needed. */
  glitches: Wire[];
  /** Every transition beyond the needed ones, over the whole clock. */
  wasted: number;
  /** Gates whose switching decided the settling time, in order. */
  criticalEvents: number[];
}

/**
 * Replays one clock with every NAND taking exactly one unit of delay. All
 * gates that see a change at time t update together at t + 1, so unequal path
 * lengths produce real glitches. The machine itself is not modified.
 */
export function traceClock(cpu: GateCpu): ClockTrace {
  const net = cpu.netlist;
  const w = cpu.wires;
  const values = Uint8Array.from(net.values);
  const initial = Uint8Array.from(values);
  const ram = Uint8Array.from(cpu.memory.ram);
  const program = cpu.programWords();
  const time: number[] = [];
  const wire: number[] = [];
  const value: number[] = [];
  const cause: number[] = [];
  const lastEvent = new Int32Array(net.wireCount).fill(-1);

  const word = (wires: readonly Wire[]): number => {
    let out = 0;
    wires.forEach((x, i) => {
      if (values[x]) out |= 1 << i;
    });
    return out;
  };
  // What the edge writes is sampled before it, as in `GateCpu.step`.
  const write = values[w.memWrite] === 1;
  const address = word(w.memAddr);
  const data = word(w.memDataOut);
  const running = values[w.halted] === 0;

  const isPc = new Uint8Array(net.wireCount);
  const isAddress = new Uint8Array(net.wireCount);
  for (const x of w.pc) isPc[x] = 1;
  for (const x of w.memAddr) isAddress[x] = 1;
  const answers = new Map<number, Array<{ device: 'code' | 'data'; cause: number }>>();
  const ask = (at: number, device: 'code' | 'data', why: number): void => {
    const list = answers.get(at + DEVICE_DELAY) ?? [];
    list.push({ device, cause: why });
    answers.set(at + DEVICE_DELAY, list);
  };

  let now = 0;
  let dirty = new Map<Gate, number>();
  const change = (x: Wire, v: number, why: number): void => {
    if (values[x] === v) return;
    values[x] = v;
    const k = time.length;
    time.push(now);
    wire.push(x);
    value.push(v);
    cause.push(why);
    lastEvent[x] = k;
    for (const g of net.consumers(x)) dirty.set(g, k);
    if (isPc[x]) ask(now, 'code', k);
    if (isAddress[x]) ask(now, 'data', k);
  };
  const settle = (limit: number): void => {
    while (dirty.size > 0 || answers.size > 0) {
      now++;
      if (now > limit) throw new Error('clock did not settle');
      const batch = dirty;
      dirty = new Map();
      // Decide every gate from the old values before applying any of them.
      const updates: Array<[Wire, number, number]> = [];
      for (const [g, why] of batch) {
        const v = values[net.gateA(g)]! & values[net.gateB(g)]! ? 0 : 1;
        if (values[net.gateOut(g)] !== v) updates.push([net.gateOut(g), v, why]);
      }
      const due = answers.get(now);
      answers.delete(now);
      for (const { device, cause: why } of due ?? []) {
        if (device === 'code') {
          const v = program[word(w.pc)] ?? 0;
          w.instr.forEach((x, i) => updates.push([x, (v >> i) & 1, why]));
        } else {
          const a = word(w.memAddr);
          const v = a === INPUT_ADDR ? cpu.memory.inputPort : ram[a]!;
          w.memDataIn.forEach((x, i) => updates.push([x, (v >> i) & 1, why]));
        }
      }
      for (const [x, v, why] of updates) change(x, v, why);
    }
  };

  let settleAt = 0;
  let fallAt = 0;
  if (running) {
    if (write && address !== TELETYPE_ADDR) ram[address] = data;
    change(w.clk, 1, -1);
    // The write is visible to a read of the same address after the edge.
    if (write) ask(0, 'data', 0);
    settle(2000);
    settleAt = time[time.length - 1] ?? 0;
    fallAt = settleAt + 6;
    now = fallAt;
    change(w.clk, 0, -1);
    settle(4000);
  }
  const end = (time[time.length - 1] ?? 0) + 4;

  const counts = new Int32Array(net.wireCount);
  for (const x of wire) counts[x] = counts[x]! + 1;
  const glitches: Wire[] = [];
  let wasted = 0;
  for (let x = 0; x < net.wireCount; x++) {
    const g = net.driver[x]!;
    if (g < 0 || net.raw[g] === 1) continue;
    const needed = initial[x] === values[x] ? 0 : 1;
    if (counts[x]! > needed) {
      glitches.push(x);
      wasted += counts[x]! - needed;
    }
  }
  const criticalEvents: number[] = [];
  let k = -1;
  for (let i = time.length - 1; i >= 0; i--) {
    if (time[i]! <= settleAt) {
      k = i;
      break;
    }
  }
  while (k >= 0) {
    criticalEvents.push(k);
    k = cause[k]!;
  }
  criticalEvents.reverse();

  return {
    time: Int32Array.from(time),
    wire: Int32Array.from(wire),
    value: Uint8Array.from(value),
    cause: Int32Array.from(cause),
    initial,
    final: Uint8Array.from(values),
    fallAt,
    end,
    settleAt,
    glitches,
    wasted,
    criticalEvents,
  };
}

/** Wire values and the time since each last switched, at a moment of a trace. */
export function valuesAt(trace: ClockTrace, at: number, values: Uint8Array, age: Uint8Array): void {
  values.set(trace.initial);
  age.fill(255);
  for (let k = 0; k < trace.time.length && trace.time[k]! <= at; k++) {
    const x = trace.wire[k]!;
    values[x] = trace.value[k]!;
    age[x] = Math.min(254, Math.floor(at) - trace.time[k]!);
  }
}

/** A bus as a step function of time: the value from each change onwards. */
export function busHistory(trace: ClockTrace, wires: readonly Wire[]): Array<{ time: number; value: number }> {
  const index = new Map(wires.map((x, i) => [x, i]));
  let value = 0;
  wires.forEach((x, i) => {
    if (trace.initial[x]) value |= 1 << i;
  });
  const out = [{ time: 0, value }];
  for (let k = 0; k < trace.time.length; k++) {
    const bit = index.get(trace.wire[k]!);
    if (bit === undefined) continue;
    value = trace.value[k] ? value | (1 << bit) : value & ~(1 << bit);
    const last = out[out.length - 1]!;
    if (last.time === trace.time[k] && out.length > 1) last.value = value;
    else out.push({ time: trace.time[k]!, value });
  }
  return out;
}
