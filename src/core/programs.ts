export interface Sample {
  id: string;
  name: string;
  blurb: string;
  source: string;
  suggestedHz: number;
}

const PRINT_HEX = `
printhex:
  MOV R5, R3
  SHR R5
  SHR R5
  SHR R5
  SHR R5
  CMPI R5, 10
  JC ph_hi_alpha
  ADDI R5, 48
  JMP ph_hi_out
ph_hi_alpha:
  ADDI R5, 55
ph_hi_out:
  OUT R5
  MOV R5, R3
  LI R6, 15
  AND R5, R6
  CMPI R5, 10
  JC ph_lo_alpha
  ADDI R5, 48
  JMP ph_lo_out
ph_lo_alpha:
  ADDI R5, 55
ph_lo_out:
  OUT R5
  RET
`;

const FIBONACCI = `
; Fibonacci numbers in hex.
LI R0, 0
LI R1, 1
LI R2, 10
loop:
  MOV R3, R0
  CALL printhex
  LI R4, 32
  OUT R4
  MOV R4, R0
  ADD R0, R1
  MOV R1, R4
  DEC R2
  JNZ loop
HLT
${PRINT_HEX}
`;

const PRIMES = `
; Primes below 128 (sieve).
LI R0, 2
LI R2, 128
outer:
  CMP R0, R2
  JC done
  LD R3, [R0]
  CMPI R3, 0
  JNZ skip
  MOV R3, R0
  CALL printhex
  LI R5, 32
  OUT R5
  MOV R1, R0
  ADD R1, R0
mark:
  CMP R1, R2
  JC skip
  LI R5, 1
  ST R5, [R1]
  ADD R1, R0
  JMP mark
skip:
  INC R0
  JMP outer
done:
HLT
${PRINT_HEX}
`;

const MULT_DIV = `
; Multiply and divide demo.
LI R0, 13
LI R1, 11
LI R2, 0
MOV R3, R0
mul:
  CMPI R1, 0
  JZ mul_done
  ADD R2, R3
  DEC R1
  JMP mul
mul_done:
  MOV R3, R2
  CALL printhex
  LI R4, 10
  OUT R4
  LI R0, 143
  LI R1, 11
  LI R2, 0
div:
  CMP R0, R1
  JNC div_done
  SUB R0, R1
  INC R2
  JMP div
div_done:
  MOV R3, R2
  CALL printhex
  LI R4, 32
  OUT R4
  MOV R3, R0
  CALL printhex
  LI R4, 10
  OUT R4
HLT
${PRINT_HEX}
.data 0
.byte 9, 3, 7, 1, 8, 2, 6, 0, 5, 4
`;

const BUBBLE = `
; Sort ten bytes, then print.
LI R0, 0
LI R1, 10
outer:
  LI R2, 0
  LI R3, 0
  MOV R4, R1
  DEC R4
  SUB R4, R0
inner:
  CMP R2, R4
  JC inner_done
  LD R5, [R2]
  MOV R6, R2
  INC R6
  LD R7, [R6]
  CMP R7, R5
  JC no_swap
  ST R7, [R2]
  ST R5, [R6]
  LI R3, 1
no_swap:
  INC R2
  JMP inner
inner_done:
  CMPI R3, 0
  JZ done
  INC R0
  JMP outer
done:
  LI R0, 0
print_loop:
  CMPI R0, 10
  JZ halt
  LD R3, [R0]
  CALL printhex
  LI R4, 32
  OUT R4
  INC R0
  JMP print_loop
halt:
HLT
${PRINT_HEX}
.data 0
.byte 9, 3, 7, 1, 8, 2, 6, 0, 5, 4
`;

const TELETYPE = `
; Print a string.
LI R0, 0
LI R1, 22
loop:
  LD R2, [R0]
  OUT R2
  INC R0
  DEC R1
  JNZ loop
HLT
.org 0
.data 0
.byte 78, 65, 78, 68, 87, 73, 67, 72, 32, 45, 32, 78, 65, 78, 68, 32, 71, 65, 84, 69, 83, 10
`;

const BITMAP = `
; Diagonal bits on 16x16.
LI R0, 0
; Frame loop: one bit per byte.
frame_loop:
  LI R1, 0
draw:
  LI R3, 0x80
  MOV R2, R1
  ADD R2, R0
  LI R4, 7
  AND R2, R4
shift:
  CMPI R2, 0
  JZ put
  SHR R3
  DEC R2
  JMP shift
put:
  MOV R2, R1
  LI R4, 0x80
  ADD R2, R4
  ST R3, [R2]
  INC R1
  CMPI R1, 32
  JNZ draw
  INC R0
  JMP frame_loop
`;

const LIFE = `
; Conway's Life, 16x16.
; Buffers 0x00 and 0x20.
life:
  LI R4, 0
init_display:
  LD R5, [R4]
  MOV R6, R4
  LI R7, 0x80
  ADD R6, R7
  ST R5, [R6]
  INC R4
  CMPI R4, 32
  JNZ init_display
  LI R0, 0
row:
  LI R1, 0
cell:
  LI R2, 0
  CALL neighbours
  MOV R4, R0
  SHL R4
  MOV R5, R1
  SHR R5
  SHR R5
  SHR R5
  ADD R4, R5
  LD R5, [R4]
  MOV R6, R1
  LI R7, 7
  AND R6, R7
alive_shift:
  CMPI R6, 0
  JZ alive_done
  SHR R5
  DEC R6
  JMP alive_shift
alive_done:
  LI R6, 1
  AND R5, R6
  CMPI R5, 0
  JZ was_dead
  CMPI R3, 2
  JZ born
  CMPI R3, 3
  JZ born
  LI R4, 0
  JMP write_cell
was_dead:
  CMPI R3, 3
  JZ born
  LI R4, 0
  JMP write_cell
born:
  LI R4, 1
write_cell:
  MOV R5, R0
  SHL R5
  MOV R6, R1
  SHR R6
  SHR R6
  SHR R6
  ADD R5, R6
  LI R6, 0x20
  ADD R5, R6
  LD R6, [R5]
  MOV R7, R1
  LI R3, 7
  AND R7, R3
  LI R3, 1
mask_shift:
  CMPI R7, 0
  JZ mask_done
  SHL R3
  DEC R7
  JMP mask_shift
mask_done:
  CMPI R4, 0
  JZ clear_bit
  OR R6, R3
  JMP store_cell
clear_bit:
  NOT R3
  AND R6, R3
store_cell:
  ST R6, [R5]
  INC R1
  CMPI R1, 16
  JNZ cell
  INC R0
  CMPI R0, 16
  JNZ row
  LI R4, 0
copy:
  MOV R5, R4
  LI R6, 0x20
  ADD R5, R6
  LD R6, [R5]
  ST R6, [R4]
  MOV R5, R4
  LI R7, 0x80
  ADD R5, R7
  ST R6, [R5]
  INC R4
  CMPI R4, 32
  JNZ copy
  JMP life

neighbours:
  LI R3, 0
  LI R4, 0x50
  ST R3, [R4]
  LI R4, 0
nloop:
  CMPI R4, 8
  JZ ndone
  MOV R5, R4
  LI R6, 0x40
  ADD R5, R6
  LD R6, [R5]
  DEC R6
  MOV R5, R1
  ADD R5, R6
  CMPI R5, 16
  JC nnext
  LI R6, 0x51
  ST R5, [R6]
  MOV R5, R4
  LI R6, 0x48
  ADD R5, R6
  LD R6, [R5]
  DEC R6
  MOV R5, R0
  ADD R5, R6
  CMPI R5, 16
  JC nnext
  MOV R6, R5
  SHL R6
  LI R7, 0x51
  LD R5, [R7]
  MOV R7, R5
  SHR R7
  SHR R7
  SHR R7
  ADD R6, R7
  ADD R6, R2
  LD R7, [R6]
  LI R6, 7
  AND R5, R6
nshift:
  CMPI R5, 0
  JZ ndigit
  SHR R7
  DEC R5
  JMP nshift
ndigit:
  LI R6, 1
  AND R7, R6
  LI R6, 0x50
  LD R5, [R6]
  ADD R5, R7
  ST R5, [R6]
nnext:
  INC R4
  JMP nloop
ndone:
  LI R6, 0x50
  LD R3, [R6]
  RET

.data 0
; glider at upper left
.byte 0, 0, 0, 0, 2, 0, 4, 0, 7, 0, 0, 0, 0, 0, 0, 0
; blinker at middle right
.byte 0, 0, 0, 0x70, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0
; second buffer
.byte 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0
.byte 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0
; dx bias, dy bias
.byte 0, 1, 2, 0, 2, 0, 1, 2
.byte 0, 0, 0, 1, 1, 2, 2, 2
`;

const MAZE = `
; Maze walker on row 8.
LI R0, 0
copy:
  LD R1, [R0]
  MOV R2, R0
  LI R3, 0x80
  ADD R2, R3
  ST R1, [R2]
  INC R0
  CMPI R0, 32
  JNZ copy
  LI R4, 0
walk:
  LI R5, 16
  LD R6, [R5]
  LI R7, 0x90
  ST R6, [R7]
  INC R5
  LD R6, [R5]
  INC R7
  ST R6, [R7]
  MOV R6, R4
  SHR R6
  SHR R6
  SHR R6
  LI R7, 0x90
  ADD R6, R7
  LI R7, 0xFF
  ST R7, [R6]
  INC R4
  LI R7, 15
  AND R4, R7
  LI R6, 0
delay:
  INC R6
  CMPI R6, 0
  JNZ delay
  JMP walk

.data 0
; maze rows, two bytes per row
.byte 0xFF, 0xFF, 0x81, 0x01, 0xBD, 0x01, 0x81, 0x01
.byte 0x81, 0x7D, 0x99, 0x01, 0x81, 0x01, 0x81, 0xF9
.byte 0x81, 0x01, 0x85, 0x01, 0xB5, 0x01, 0x81, 0x01
.byte 0x81, 0x7F, 0x81, 0x01, 0x83, 0x01, 0xFF, 0xFF
`;

const RECFIB = `
; Doubly recursive Fibonacci.
; fib(R0) returns in R1.
LI R7, 0x80
WRSP R7       ; stack below 0x80
LI R4, 0
next:
  MOV R0, R4
  CALL fib
  MOV R3, R1
  CALL printhex
  LI R5, ' '
  OUT R5
  INC R4
  CMPI R4, 12
  JNC next
HLT
fib:
  CMPI R0, 2
  JC fib_rec
  MOV R1, R0  ; fib(0)=0, fib(1)=1
  RET
fib_rec:
  DEC R0
  PUSH R0     ; keep n - 1
  CALL fib
  POP R0
  PUSH R1     ; keep fib(n - 1)
  DEC R0
  CALL fib
  POP R2
  ADD R1, R2
  RET
${PRINT_HEX}
`;

const HANOI = `
; Towers of Hanoi, four discs.
; R0 count, R1 from, R2 to, R3 via.
LI R7, 0x80
WRSP R7       ; stack below 0x80
LI R0, 4
LI R1, 'A'
LI R2, 'C'
LI R3, 'B'
CALL hanoi
HLT
hanoi:
  CMPI R0, 0
  JNZ hanoi_go
  RET
hanoi_go:
  PUSH R0
  PUSH R1
  PUSH R2
  PUSH R3
  DEC R0
  MOV R4, R2  ; swap to and via
  MOV R2, R3
  MOV R3, R4
  CALL hanoi
  POP R3
  POP R2
  POP R1
  POP R0
  OUT R1      ; move one disc
  LI R5, '>'
  OUT R5
  OUT R2
  LI R5, ' '
  OUT R5
  PUSH R0
  PUSH R1
  PUSH R2
  PUSH R3
  DEC R0
  MOV R4, R1  ; swap from and via
  MOV R1, R3
  MOV R3, R4
  CALL hanoi
  POP R3
  POP R2
  POP R1
  POP R0
  RET
`;

export const SAMPLES: readonly Sample[] = [
  {
    id: 'fibonacci',
    name: 'Fibonacci',
    blurb: 'Ten Fibonacci numbers printed in hex.',
    source: FIBONACCI,
    suggestedHz: 24,
  },
  {
    id: 'primes',
    name: 'Prime sieve',
    blurb: 'Sieve of Eratosthenes over 128 bytes of RAM.',
    source: PRIMES,
    suggestedHz: 64,
  },
  {
    id: 'multdiv',
    name: 'Multiply / divide',
    blurb: 'Repeated addition and subtraction with hex output.',
    source: MULT_DIV,
    suggestedHz: 48,
  },
  {
    id: 'bubble',
    name: 'Bubble sort',
    blurb: 'Sorts ten bytes in place, then prints them.',
    source: BUBBLE,
    suggestedHz: 64,
  },
  {
    id: 'bitmap',
    name: 'Bitmap animation',
    blurb: 'A diagonal of pixels sweeps the 16x16 display.',
    source: BITMAP,
    suggestedHz: 4000,
  },
  {
    id: 'life',
    name: 'Game of Life',
    blurb: 'Conway\'s rules on a 16x16 bounded grid.',
    source: LIFE,
    suggestedHz: 20000,
  },
  {
    id: 'hanoi',
    name: 'Towers of Hanoi',
    blurb: 'Recursive CALL with PUSH and POP on the hardware stack.',
    source: HANOI,
    suggestedHz: 200,
  },
  {
    id: 'recfib',
    name: 'Recursive Fibonacci',
    blurb: 'Doubly recursive, with nested CALLs.',
    source: RECFIB,
    suggestedHz: 2000,
  },
  {
    id: 'teletype',
    name: 'Teletype',
    blurb: 'Prints a short string through the output port.',
    source: TELETYPE,
    suggestedHz: 30,
  },
  {
    id: 'maze',
    name: 'Maze walker',
    blurb: 'A moving bar explores a fixed maze.',
    source: MAZE,
    suggestedHz: 8000,
  },
];

export function sampleById(id: string): Sample {
  return SAMPLES.find((s) => s.id === id) ?? SAMPLES[0]!;
}

export const DEFAULT_SAMPLE = 'bitmap';
