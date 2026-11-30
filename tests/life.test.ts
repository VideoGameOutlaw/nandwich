import test from 'node:test';
import assert from 'node:assert/strict';
import { GateCpu } from '../src/core/cpu.ts';
import { assemble } from '../src/core/assembler.ts';
import { SAMPLES } from '../src/core/programs.ts';

const SIZE = 16;

/** Conway's rules on a bounded grid: cells outside are dead. */
function nextGeneration(grid: boolean[][]): boolean[][] {
  return grid.map((row, y) =>
    row.map((alive, x) => {
      let n = 0;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          if ((dx !== 0 || dy !== 0) && grid[y + dy]?.[x + dx]) n++;
        }
      }
      return n === 3 || (alive && n === 2);
    }),
  );
}

function read(bytes: Uint8Array): boolean[][] {
  return Array.from({ length: SIZE }, (_, y) =>
    Array.from({ length: SIZE }, (_, x) => ((bytes[y * 2 + (x >> 3)]! >> (x & 7)) & 1) === 1),
  );
}

function picture(grid: boolean[][]): string {
  return grid.map((row) => row.map((c) => (c ? '#' : '.')).join('')).join('\n');
}

/** Runs compiled gates until the program jumps back to its first instruction. */
function generation(cpu: GateCpu): number {
  const breaks = new Uint8Array(256);
  breaks[0] = 1;
  const clocks = cpu.runFast(2_000_000, breaks);
  assert.equal(cpu.readPc(), 0, 'the generation did not finish');
  return clocks;
}

async function boot(patch?: (data: Uint8Array) => void): Promise<GateCpu> {
  const asm = assemble(SAMPLES.find((s) => s.id === 'life')!.source);
  assert.deepEqual(asm.diagnostics, []);
  patch?.(asm.data);
  const cpu = new GateCpu();
  await cpu.compile();
  cpu.loadProgram(asm.code, asm.data);
  return cpu;
}

test('the Life sample follows the rules for twelve generations', async () => {
  const cpu = await boot();
  let grid = read(cpu.memory.ram);
  assert.equal(grid.flat().filter(Boolean).length, 8, 'a glider and a blinker');
  for (let g = 1; g <= 12; g++) {
    generation(cpu);
    grid = nextGeneration(grid);
    assert.equal(picture(read(cpu.memory.ram)), picture(grid), `generation ${g}`);
    assert.equal(picture(read(cpu.displayBytes())), picture(grid), `display ${g}`);
  }
});

test('Life agrees with the reference from random soups, edges included', async () => {
  let seed = 1;
  for (let soup = 0; soup < 6; soup++) {
    const cpu = await boot((data) => {
      for (let i = 0; i < 32; i++) {
        seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
        data[i] = (seed >>> 16) & 255;
      }
    });
    let grid = read(cpu.memory.ram);
    for (let g = 1; g <= 4; g++) {
      generation(cpu);
      grid = nextGeneration(grid);
      assert.equal(picture(read(cpu.memory.ram)), picture(grid), `soup ${soup} generation ${g}`);
    }
  }
});
