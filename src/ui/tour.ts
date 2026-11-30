/** Stops of the guided tour: what to say and which block to fly to. */
export const TOUR: Array<{
  title: string;
  text: string;
  node: string;
  gate?: boolean;
  fit?: boolean;
}> = [
  {
    title: 'One gate',
    text: 'Everything here is a two-input NAND. Its output is low only when both inputs are high.',
    node: 'lines0',
    gate: true,
  },
  {
    title: 'Invert and combine',
    text: 'Tie the inputs together and a NAND becomes NOT. AND, OR and XOR are a handful of NANDs each.',
    node: 'logic0',
  },
  {
    title: 'Add with carries',
    text: 'A full adder sums three bits. Two 4-bit lookahead blocks compute every carry from generate and propagate terms.',
    node: 'cla-lo',
  },
  {
    title: 'The ALU',
    text: 'The arithmetic unit adds, subtracts, shifts and compares. Z, N and C are captured in three flip-flops.',
    node: 'alu',
  },
  {
    title: 'State',
    text: 'Each register bit is a positive-edge D flip-flop of nine NANDs. The wire along the bottom feeds the old value back when load is low.',
    node: 'reg0b0',
  },
  {
    title: 'Decode',
    text: 'Five opcode bits become thirty-two decode lines. The control unit turns them into write enables and mux selects.',
    node: 'decoder',
  },
  {
    title: 'Program counter',
    text: 'One 16-bit instruction is fetched per clock. Branches load a new address; RET loads the address it pops from memory.',
    node: 'pc',
  },
  {
    title: 'The stack',
    text: 'SP is a register with its own incrementer and decrementer. CALL and PUSH write below it, RET and POP read it back, so calls nest.',
    node: 'stack',
  },
  {
    title: 'Memory',
    text: '256 bytes of RAM, the 16x16 display and the teletype share one address space. Writes happen on the clock edge.',
    node: 'memory',
  },
  {
    title: 'The whole machine',
    text: 'That is Nandwich: a few thousand NANDs, one clock, executing the program in the editor through real gates.',
    node: 'cpu',
    fit: true,
  },
];
