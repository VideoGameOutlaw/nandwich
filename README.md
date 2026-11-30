# Nandwich

[Open the live demo](https://videogameoutlaw.github.io/nandwich/)

Nandwich is a working 8-bit computer built in the browser from two-input NAND gates, with a zoomable schematic that opens from the CPU block diagram down to the individual gates while a program runs.

> Built by DeepSeek V4.1 Flash, directed and reviewed by Claude Opus 5.5, and published as an experiment.

![Nandwich running the bitmap sample at the top level](docs/hero.png)

## What is here

- A gate-level 8-bit CPU: 8 registers, an 8-bit ALU, a program counter, a control unit, and a 256-byte address space.
- A NAND netlist simulator with typed arrays, a levelised first pass, and an event queue for incremental settling.
- Real NAND D flip-flops for the CPU registers, PC, return register and flags. RAM, display and teletype are device models, not gates.
- A two-pass assembler with labels, expressions, `.org`, `.data`, `.byte`, `.word`, and diagnostics with line and column.
- A disassembler and round-trip tests.
- A small behavioural reference emulator, differential-tested against the gate CPU on 2,000 random programs and 500 straight-line random programs.
- Sample programs: Fibonacci, prime sieve, multiply/divide, bubble sort, bitmap animation, Game of Life, a teletype string, and a maze walker.
- A Canvas 2D semantic-zoom schematic with live wire colours, hover values, breadcrumbs, and a nine-step guided tour.
- Shareable URL state with validation and clamping.

The gate CPU is measured at 3,661 NAND gates with a critical path of 70 NAND delays. The gate count and path length are shown in the interface and can be inspected per block.

### More views

![ALU close-up](docs/alu.png)

![NAND gate close-up](docs/nand.png)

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

`npm run test:browser` uses Playwright with Chromium at the pinned version. It expects the browser binaries to be installed in the Playwright cache. It starts the Vite dev server on port 5253.

To regenerate the screenshots in `docs/`:

```sh
node scripts/shots.mjs
```

## Controls

- Space: run or pause.
- `]`: step one instruction.
- `.`: step one clock.
- `R`: reset.
- `T`: guided tour.
- Drag the schematic to pan. Scroll or pinch to zoom. Click a block to fly into it. Click the same block again to zoom further.
- Hover a wire or a gate to see its name or gate number and current value.
- The breadcrumb at the top left walks back up the hierarchy.
- The speed slider runs from 1 Hz to maximum. Maximum runs as many cycles as fit in a short frame budget.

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
| 26 | `CALL` | `CALL imm8` | `RA = pc + 1`, `pc = imm8` |
| 27 | `RET` | none | `pc = RA` |
| 28 | `IN` | `IN rd` | `rd = input port` |
| 29 | `OUT` | `OUT rs` | write `rs` to the teletype |
| 30 | `HLT` | none | halt |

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

### The gate simulator

Every built-in gate is a two-input NAND. The circuit builder records gate inputs, outputs, and a depth for each wire. Depth is one plus the larger input depth, so the longest NAND chain gives the critical path. Flip-flop internals are deliberately excluded from that path because they are clocked state, not combinational logic.

The netlist stores gates and wires in typed arrays. A compact fanout table maps each wire to its consumers. Initial evaluation walks gates in level order once, then the simulator switches to an event queue: only gates whose inputs changed are re-evaluated. This is what keeps a few thousand gates responsive while the clock runs.

The D flip-flop is nine two-input NANDs: an input inverter, a gated master latch, and a gated slave latch. One clock inverter is shared by the register file. The master is transparent while the clock is low; the rising edge makes the master opaque and the slave transparent, so the value is captured once. The register file, program counter, return register and flags all use this primitive. Seed wires give every latch a valid defined state at reset.

### The CPU

The datapath is built in the same circuit builder as the gates. The register file has eight 8-bit registers, a 3-to-8 write decoder, and two 8:1 read multiplexers. The ALU computes add, subtract, and/or/xor, shift, pass, not, increment and decrement in parallel, then selects the result with a one-hot mux. Addition uses two 4-bit carry-lookahead blocks; subtraction feeds inverted B and a carry-in of one.

The control unit decodes the five opcode bits into 32 lines, then builds each control signal from those lines according to a single control table shared by the gate CPU and the reference emulator. Branch decisions combine the decoded branch line with the live Z or C flag. The program counter selects `PC + 1`, the instruction immediate, or the return register.

Each simulator step drives the clock low, settles the combinational network, applies synchronous RAM writes from the pre-edge address and data, drives the clock high, settles the edge, then drives it low again. Instruction fetch and memory reads are external device models; the registers, ALU, control, PC and buses are gates.

### Testing

The behavioural emulator is intentionally small and independent of the gate wiring. It shares the ISA table but follows the instruction semantics directly. The differential test runs 2,000 deterministic random programs for 64 steps each and 500 straight-line random programs for 96 steps each, comparing registers, PC, RA, flags, halt state, every memory byte, and teletype output after every run.

Unit tests check the adders exhaustively against ordinary integer arithmetic, the multiplexers and decoders against their truth tables, the D flip-flop against a clock sequence, assembler round trips, hash validation, and the expected output of every sample program.

## Project layout

```
src/core/       gates, chips, ISA, assembler, disassembler, emulator, CPU, samples
src/ui/         schematic, editor, URL hash
src/main.ts     application wiring
tests/          Node unit and differential tests
e2e/            Playwright browser tests
scripts/        screenshot generator
docs/           screenshots
```

## Limitations

- The data width is 8 bits and the address width is 8 bits. Instruction memory holds 256 words.
- `CALL` uses one return-address register and no instruction reads it back, so a subroutine cannot itself use `CALL`.
- There is no stack, interrupt, timer or serial protocol beyond the teletype output byte.
- RAM, instruction fetch, display and teletype are device models backed by typed arrays. They are not built from NAND gates. The registers, PC, ALU, control unit, decoders and buses are gate-level.
- The CPU is single-cycle, so its clock is limited by the 70-delay critical path and by JavaScript simulation speed. The maximum speed setting runs a time-budgeted number of cycles per frame; it is not a real-time clock.
- In Node on the development machine, the bitmap sample measured about 10,700 gate-level cycles per second, with one instruction per clock. A browser will be slower or faster depending on the machine. This number is a measurement, not a promise.
- The Game of Life sample uses a straightforward neighbour count and takes about 147,000 instructions per generation. It is correct but slow at low clock speeds.
- The schematic gate layout is generated automatically from gate levels. It is a readable gate-level view, not a hand-routed PCB.
- The renderer uses Canvas 2D and does not require WebGL2. If Canvas 2D is unavailable, the schematic reports the problem; the CPU and side panels still run.
- The mobile layout uses a collapsible bottom sheet. The gate view is usable at 360 px but is primarily designed for a desktop-sized window.

## License

MIT. Copyright (c) 2026 VideoGameOutlaw. See `LICENSE`.
