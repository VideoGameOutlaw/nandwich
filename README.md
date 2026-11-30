# Nandwich

[Open the live demo](https://videogameoutlaw.github.io/nandwich/)

Nandwich is a working 8-bit computer built in the browser from two-input NAND gates, with a zoomable schematic that opens from the CPU block diagram down to the individual gates while a program runs.

> Built by DeepSeek V4.1 Flash and Claude Opus 5.5, published as an experiment.

![Nandwich running the bitmap sample at the top level](docs/hero.png)

## What is here

- A gate-level 8-bit CPU: 8 registers, an 8-bit ALU, a program counter, a stack pointer, a control unit, and a 256-byte address space.
- A hardware stack: `CALL`, `RET`, `PUSH` and `POP` use a stack pointer register with its own incrementer and decrementer built from gates, so calls nest and programs recurse.
- Two simulators for the same netlist: an event-driven one, and one that compiles the netlist to WebAssembly with a small encoder written for this project.
- Real NAND D flip-flops for the registers, PC, stack pointer, flags and halt latch. RAM, display and teletype are device models, not gates.
- A schematic drawn from the netlist by a layered layout with orthogonal wires, junction dots, named ports and bus spines. The whole machine is one drawing at one scale, from the CPU down to a single NAND.
- A timing view that replays one clock with every NAND taking one unit of delay, showing glitches, waveforms and the critical path.
- An assembler with line and column diagnostics, a disassembler, and an editor with error underlines, completion and breakpoints.
- A behavioural reference emulator, differential-tested against both gate engines.
- Ten sample programs, including recursive Towers of Hanoi and doubly recursive Fibonacci.
- A ten-step guided tour and shareable URL state with validation and clamping.

The CPU is 3,755 NAND gates, including 84 flip-flops. Its critical path is 58 NAND delays. Both numbers come from the netlist and are shown in the interface.

### More views

![The 4-bit carry-lookahead block](docs/adder.png)

![One register bit: load mux, master latch and slave latch](docs/flipflop.png)

![One clock in the timing view, with glitches in amber and the critical path in blue](docs/timing.png)

![The ALU](docs/alu.png)

![Mobile layout](docs/mobile.png)

## Run it

```sh
npm install
npm run dev
```

Open the Vite URL. The app starts with the bitmap sample running on the 16×16 display, so the schematic and wires are live immediately.

```sh
npm test          # Node test runner, TypeScript directly
npm run build     # typecheck and production build
npm run test:browser
```

`node scripts/bench.mjs` measures both simulators.

`npm run test:browser` uses Playwright with Chromium at the pinned version. It expects the browser binaries to be installed in the Playwright cache. It starts the Vite dev server on port 5253.

To regenerate the screenshots in `docs/`:

```sh
node scripts/shots.mjs
```

## Controls

- Space: run or pause.
- `]`: step one instruction.
- `.`: step one clock.
- `G`: timing view for the next clock. Left and right arrows on its waveforms move one NAND delay.
- `R`: reset.
- `T`: guided tour.
- Drag the schematic to pan. Scroll or pinch to zoom. Click a block to fly into it. Click a block inside it to go deeper.
- Hover a wire or a gate to see its name or gate number and current value.
- Click a line number, or press F9 in the editor, to toggle a breakpoint.
- Completion opens while typing a mnemonic, register or label; Ctrl+Space reopens it, Enter or Tab accepts.
- `#b=cla-lo` in the URL opens a block by its id.
- The breadcrumb at the top left walks back up the hierarchy.
- The speed slider runs from 1 Hz to maximum. Maximum runs as many cycles as fit in a short frame budget, using the compiled simulator.

This is a single-cycle CPU: one clock is one instruction, so “step instruction” and “step clock” advance the same unit. The two buttons are kept because they name the two ways people usually inspect a CPU.

## ISA

Instructions are 16 bits. The opcode is bits 15–11, `rd` is bits 10–8. I-type instructions use bits 7–0 as an 8-bit immediate. R-type instructions use bits 7–5 as `rs`.

```
15..11  10..8  7..5  4..0
opcode  rd     rs    unused
opcode  rd     imm8
```

Registers are `R0`–`R7`. All are general purpose; there is no hardwired zero register. `IN`, `OUT` and `STA` name a single register that is encoded in the `rd` field even when the mnemonic calls it `rs`; the assembler handles that mapping.

| Opcode | Mnemonic | Form | Operation |
| --- | --- | --- | --- |
| 0 | `NOP` | none | do nothing |
| 1 | `LI` | `LI rd, imm8` | `rd = imm8` |
| 2 | `LD` | `LD rd, [rs]` | `rd = mem[rs]` |
| 3 | `ST` | `ST rs, [rd]` | `mem[rd] = rs` |
| 4 | `LDA` | `LDA rd, imm8` | `rd = mem[imm8]` |
| 5 | `STA` | `STA rs, imm8` | `mem[imm8] = rs` |
| 6 | `MOV` | `MOV rd, rs` | `rd = rs` |
| 7 | `ADD` | `ADD rd, rs` | `rd = rd + rs`, flags |
| 8 | `ADDI` | `ADDI rd, imm8` | `rd = rd + imm8`, flags |
| 9 | `SUB` | `SUB rd, rs` | `rd = rd - rs`, flags |
| 10 | `SUBI` | `SUBI rd, imm8` | `rd = rd - imm8`, flags |
| 11 | `AND` | `AND rd, rs` | `rd = rd & rs`, flags |
| 12 | `OR` | `OR rd, rs` | `rd = rd \| rs`, flags |
| 13 | `XOR` | `XOR rd, rs` | `rd = rd ^ rs`, flags |
| 14 | `SHL` | `SHL rd` | `rd = rd << 1`, flags |
| 15 | `SHR` | `SHR rd` | `rd = rd >> 1`, flags |
| 16 | `CMP` | `CMP rd, rs` | compute `rd - rs`, set flags only |
| 17 | `CMPI` | `CMPI rd, imm8` | compute `rd - imm8`, set flags only |
| 18 | `NOT` | `NOT rd` | `rd = ~rd`, flags |
| 19 | `INC` | `INC rd` | `rd = rd + 1`, flags |
| 20 | `DEC` | `DEC rd` | `rd = rd - 1`, flags |
| 21 | `JMP` | `JMP imm8` | `pc = imm8` |
| 22 | `JZ` | `JZ imm8` | branch if `Z = 1` |
| 23 | `JNZ` | `JNZ imm8` | branch if `Z = 0` |
| 24 | `JC` | `JC imm8` | branch if `C = 1` |
| 25 | `JNC` | `JNC imm8` | branch if `C = 0` |
| 26 | `CALL` | `CALL imm8` | `SP = SP - 1`, `mem[SP] = pc + 1`, `pc = imm8` |
| 27 | `RET` | none | `pc = mem[SP]`, `SP = SP + 1` |
| 28 | `IN` | `IN rd` | `rd = input port` |
| 29 | `OUT` | `OUT rs` | write `rs` to the teletype |
| 30 | `HLT` | none | halt |
| 31, fn 0 | `PUSH` | `PUSH rs` | `SP = SP - 1`, `mem[SP] = rs` |
| 31, fn 1 | `POP` | `POP rd` | `rd = mem[SP]`, `SP = SP + 1` |
| 31, fn 2 | `RDSP` | `RDSP rd` | `rd = SP` |
| 31, fn 3 | `WRSP` | `WRSP rs` | `SP = rs` |

Opcode 31 holds the stack instructions; bits 1–0 select the function and the register is in the `rd` field. `SP` is 0 after reset, so the first push writes `0xFF`. A stack that starts there has 30 bytes before it reaches the input port and teletype addresses; `WRSP` moves it, and the recursive samples start it at `0x80`. There is no overflow check.

Flags:

- `Z`: result is zero.
- `N`: bit 7 of the result.
- `C`: carry out for addition, no-borrow for subtraction, shifted-out bit for shifts. Logic operations clear it.

Memory is a 256-byte address space:

| Range | Use |
| --- | --- |
| `0x00`–`0x7F` | general RAM |
| `0x80`–`0x9F` | 16×16 display, two bytes per row, bit 0 is the leftmost pixel |
| `0xA0`–`0xDF` | general RAM |
| `0xE0` | teletype write |
| `0xE1` | input port read |
| `0xE2`–`0xFF` | general RAM |

Instruction memory is separate: 256 words.

Assembler expressions support decimal, `0x` hex, `0b` binary, character literals, labels, parentheses, unary `+ - ~`, and `* / % + - << >> & ^ |`. Comments are `;` or `//`.

Assembler directives:

- `.org n`: set the code word address and switch to the code section.
- `.data n`: set the data byte address and switch to the data section.
- `.byte a, b, ...`: emit bytes in the data section.
- `.word a, b, ...`: emit 16-bit words in the code section.

Sample data must be switched back to code with `.org` before instructions.

## How it works

### The netlist

Every gate is a two-input NAND. The builder records each gate's inputs and output and whether it belongs to a flip-flop. Building the netlist levelises the combinational gates with Kahn's algorithm, treating flip-flop outputs and device inputs as depth zero; the largest level is the critical path. A combinational loop is rejected.

The D flip-flop is nine NANDs: an input inverter, a gated master latch and a gated slave latch. The master is transparent while the clock is low; the rising edge closes the master and opens the slave. Seed wires give every latch a defined state at reset.

### The event-driven simulator

Values, gates and fanout are typed arrays. A gate is queued only when one of its inputs changes, so the cost of a clock follows switching activity. It simulates the flip-flops as the gates they are, including both clock edges, and it knows the value of every wire at all times. It runs when stepping and at low clock rates, and it is the reference the compiled engine is tested against.

### The compiled simulator

At load, the netlist is translated to one WebAssembly function by an encoder in `src/core/wasm.ts`. There is no `eval` and no toolchain. Each wire becomes a local, and each NAND becomes `(a & b) ^ 1` in level order. The instruction fetch and the memory read are scheduled into the same list, as soon as the address they need is ready, so one straight pass settles a clock. Every flip-flop collapses to its D and Q wires: all D values are read before any Q is written. Writes, teletype output, breakpoints and halt are handled in the loop.

A second exported function, `probe`, evaluates the same list once and stores every wire. After each burst those values, plus the latch internals that follow from them, are copied into the event-driven netlist. The schematic therefore always shows real values, and the two engines can be exchanged between any two clocks.

Measured with `node scripts/bench.mjs` on the development machine (Node 22, per CPU second, machine under heavy load):

| Sample | Event-driven | Compiled | Ratio |
| --- | --- | --- | --- |
| Bitmap | 10,115 clocks/s | 774,390 clocks/s | 77 |
| Game of Life | 10,152 clocks/s | 818,563 clocks/s | 81 |
| Maze | 11,314 clocks/s | 644,084 clocks/s | 57 |

Both columns execute one instruction per clock. The compiled figure includes copying state in and out every 5,000 clocks and is reached after the engine's optimising tier has compiled the function.

### The layout

The builder nests blocks as it adds gates, and each block is a contiguous range, so the schematic needs no separate description. Each block of gates is drawn in six steps, all in `src/layout/layered.ts`:

1. Cycles are cut, preferring wires that leave a flip-flop. Cross-coupled NAND pairs are merged first and drawn as the usual latch symbol.
2. Gates are layered by longest path and pulled towards their readers.
3. Each net gets one dummy per layer it passes, so its branches share one trunk.
4. Crossings are reduced by barycentre sweeps and adjacent exchange, keeping the best order seen.
5. Vertical positions are the least-squares fit to the neighbours under separation constraints, solved by pool-adjacent-violators.
6. The gap between layers is a routing channel. Each net takes one vertical track by the left-edge algorithm, constrained so that two wires never meet head on.

Wires that enter a block are grouped by bus name into a thick spine with one tap per bit and one named port on the block edge. The next level up uses the same algorithm with blocks as nodes and buses as nets; arrays of identical cells use shared rails and gutters, and the top level is a hand-chosen set of columns with routed channels.

Geometry is computed once. A block is repainted only when one of its wires changes value, into a cached bitmap when it is small on screen, with a per-frame time budget for refreshing bitmaps.

### The timing view

`src/core/timing.ts` replays the next clock without touching the machine. Every gate that sees a change at time t updates at t + 1, so paths of different length produce real glitches. The memory models answer four delays after their address changes. Each event remembers the event that caused it; following those links back from the last change gives the critical path of that clock, and the levelised netlist gives the longest path possible. The clock falls after everything has settled.

### The CPU

The register file has eight 8-bit registers, a write decoder and two 8:1 read multiplexers. The ALU computes add, subtract, logic, shift, increment and decrement in parallel and selects one with a one-hot mux. Addition uses two 4-bit carry-lookahead blocks. AND and OR terms are balanced trees.

The control unit decodes the opcode into 31 lines plus four stack functions and derives every control signal from a single table. `PUSH` and `CALL` use `SP - 1` as both the memory address and the next `SP`; `POP` and `RET` use `SP` as the address and load `SP + 1`. Each needs one memory access, so the machine stays single-cycle. `RET` loads the PC straight from the memory data bus.

### Testing

The behavioural emulator follows instruction semantics directly and shares only the ISA constants with the gates. The differential tests compare registers, PC, SP, flags, halt state, every memory byte and the teletype:

- 2,000 random programs and 500 straight-line programs, event-driven gates against the emulator;
- 400 random programs in four random-length bursts, compiled engine against the event-driven engine on all 3,790 wires, and both against the emulator;
- 100 programs that switch engine every five clocks;
- the input port address `0xE1`, read directly and indirectly, in all three.

The Game of Life sample is compared with a plain implementation of the rules for twelve generations of its own pattern and four generations each of six random grids, in RAM and on the display.

The timing replay must end on exactly the wire values a normal step produces, for up to 150 clocks of each of four samples. Layout tests check that every gate is drawn once without overlap, that every wire is orthogonal, connected in one piece and reaches all of its pins, and that fewer than 0.1% of wire segments share a line with another net. Other tests cover the adders exhaustively, the assembler, the stack instructions, completion, URL validation and the output of every halting sample.

## Project layout

```
src/core/       gates, datapath, both simulators, timing, ISA, assembler, emulator, samples
src/layout/     layered layout, block drawings, floorplan
src/ui/         schematic, painter, timing panel, editor, URL hash
src/main.ts     application wiring
tests/          Node unit and differential tests
e2e/            Playwright browser tests
scripts/        screenshots and benchmark
docs/           screenshots
```

## Limitations

- The data width is 8 bits and the address width is 8 bits. Instruction memory holds 256 words.
- The stack has no bounds check; it shares memory with data and wraps at zero. There are no interrupts, timers or serial protocol beyond the teletype byte.
- RAM, instruction fetch, display and teletype are device models backed by typed arrays. They are not built from NAND gates. The registers, PC, ALU, control unit, decoders and buses are gate-level.
- The CPU is single-cycle, so its clock is bounded by the 58-delay critical path. That figure counts gates between flip-flops; the memory models are outside it. The timing view gives every NAND the same delay and ignores wire length and fanout.
- The compiled engine treats a flip-flop as one step. Latch behaviour inside a clock exists only in the event-driven engine and the timing view.
- Browser speed was not benchmarked beyond the live readout in the corner of the schematic. A browser will be slower or faster than the table depending on the machine.
- Drawing was measured only in headless Chromium with software rendering, on a machine with a load average above 200: the script part of a frame took about 2 ms inside the lookahead block (43 to 48 frames per second), 6 ms across the ALU (30), and 13 to 18 ms for the whole machine (26). 60 frames per second on a GPU is the design target but has not been verified.
- A few wide blocks, such as the decoder quarters and the lookahead blocks, still have dozens of crossings. Long wires can take small steps where the least-squares fit is rounded to the grid.
- The Game of Life sample uses a straightforward neighbour count on a bounded grid and takes about 143,700 instructions per generation.
- The renderer uses Canvas 2D and does not require WebGL2. If Canvas 2D is unavailable, the schematic reports the problem; the CPU and side panels still run. If WebAssembly is unavailable, everything runs on the event-driven engine.
- The mobile layout uses a collapsible bottom sheet. The gate view is usable at 360 px but is primarily designed for a desktop-sized window.

## License

MIT. Copyright (c) 2026 VideoGameOutlaw. See `LICENSE`.
