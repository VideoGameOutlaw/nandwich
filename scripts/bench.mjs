// Clocks per CPU second of both engines: node scripts/bench.mjs
import { GateCpu } from '../src/core/cpu.ts';
import { assemble } from '../src/core/assembler.ts';
import { SAMPLES } from '../src/core/programs.ts';

const cpu = new GateCpu();
const t0 = performance.now();
await cpu.compile();
const { gates, criticalPath } = cpu.netlist.stats();
console.log(`${gates} gates, critical path ${criticalPath}, compiled in ${(performance.now() - t0).toFixed(0)} ms`);

function measure(run) {
  const start = performance.now();
  const cpuStart = process.cpuUsage().user;
  let n = 0;
  while (performance.now() - start < 2000) n += run();
  return Math.round(n / ((process.cpuUsage().user - cpuStart) / 1e6));
}

for (const id of ['bitmap', 'life', 'maze']) {
  const asm = assemble(SAMPLES.find((s) => s.id === id).source);
  cpu.loadProgram(asm.code, asm.data);
  const event = measure(() => {
    cpu.step();
    return 1;
  });
  cpu.reset();
  // Let the optimising tier take over before measuring.
  cpu.runFast(20000);
  await new Promise((r) => setTimeout(r, 1500));
  const compiled = measure(() => cpu.runFast(5000));
  console.log(`${id}: event-driven ${event}/s, compiled ${compiled}/s, ${(compiled / event).toFixed(0)}x`);
}
