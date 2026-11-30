/** A very small WebAssembly encoder: just the instructions the compiler emits. */

export const I32 = 0x7f;

export class Code {
  readonly bytes: number[] = [];

  private op(code: number, ...immediates: number[]): this {
    this.bytes.push(code);
    for (const value of immediates) unsigned(this.bytes, value);
    return this;
  }

  get(local: number): this { return this.op(0x20, local); }
  set(local: number): this { return this.op(0x21, local); }
  tee(local: number): this { return this.op(0x22, local); }
  load8(offset: number): this { return this.op(0x2d, 0, offset); }
  load16(offset: number): this { return this.op(0x2f, 1, offset); }
  load32(offset: number): this { return this.op(0x28, 2, offset); }
  store8(offset: number): this { return this.op(0x3a, 0, offset); }
  store32(offset: number): this { return this.op(0x36, 2, offset); }
  eqz(): this { return this.op(0x45); }
  eq(): this { return this.op(0x46); }
  ltS(): this { return this.op(0x48); }
  geS(): this { return this.op(0x4e); }
  add(): this { return this.op(0x6a); }
  and(): this { return this.op(0x71); }
  or(): this { return this.op(0x72); }
  xor(): this { return this.op(0x73); }
  shl(): this { return this.op(0x74); }
  shrU(): this { return this.op(0x76); }
  block(): this { this.bytes.push(0x02, 0x40); return this; }
  loop(): this { this.bytes.push(0x03, 0x40); return this; }
  if(): this { this.bytes.push(0x04, 0x40); return this; }
  ifValue(): this { this.bytes.push(0x04, I32); return this; }
  else(): this { return this.op(0x05); }
  end(): this { return this.op(0x0b); }
  br(depth: number): this { return this.op(0x0c, depth); }
  brIf(depth: number): this { return this.op(0x0d, depth); }

  constant(value: number): this {
    this.bytes.push(0x41);
    signed(this.bytes, value);
    return this;
  }
}

export function unsigned(out: number[], value: number): void {
  let v = value >>> 0;
  do {
    const byte = v & 0x7f;
    v >>>= 7;
    out.push(v === 0 ? byte : byte | 0x80);
  } while (v !== 0);
}

export function signed(out: number[], value: number): void {
  let v = value | 0;
  for (;;) {
    const byte = v & 0x7f;
    v >>= 7;
    if ((v === 0 && (byte & 0x40) === 0) || (v === -1 && (byte & 0x40) !== 0)) {
      out.push(byte);
      return;
    }
    out.push(byte | 0x80);
  }
}

export interface WasmFunction {
  name: string;
  params: number;
  returnsValue: boolean;
  /** i32 locals after the parameters. */
  locals: number;
  code: Code;
}

function section(out: number[], id: number, body: number[]): void {
  out.push(id);
  unsigned(out, body.length);
  for (const b of body) out.push(b);
}

function name(out: number[], text: string): void {
  unsigned(out, text.length);
  for (let i = 0; i < text.length; i++) out.push(text.charCodeAt(i));
}

/** Encodes a module that exports every function and one memory named `memory`. */
export function encodeModule(functions: WasmFunction[], memoryPages: number): Uint8Array<ArrayBuffer> {
  const out: number[] = [0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00];
  const types: number[] = [];
  unsigned(types, functions.length);
  for (const f of functions) {
    types.push(0x60);
    unsigned(types, f.params);
    for (let i = 0; i < f.params; i++) types.push(I32);
    if (f.returnsValue) types.push(0x01, I32);
    else types.push(0x00);
  }
  section(out, 1, types);

  const decls: number[] = [];
  unsigned(decls, functions.length);
  functions.forEach((_, i) => unsigned(decls, i));
  section(out, 3, decls);

  const memory: number[] = [0x01, 0x00];
  unsigned(memory, memoryPages);
  section(out, 5, memory);

  const exports: number[] = [];
  unsigned(exports, functions.length + 1);
  name(exports, 'memory');
  exports.push(0x02, 0x00);
  functions.forEach((f, i) => {
    name(exports, f.name);
    exports.push(0x00);
    unsigned(exports, i);
  });
  section(out, 7, exports);

  const bodies: number[] = [];
  unsigned(bodies, functions.length);
  for (const f of functions) {
    const body: number[] = [];
    unsigned(body, 1);
    unsigned(body, f.locals);
    body.push(I32);
    for (const b of f.code.bytes) body.push(b);
    body.push(0x0b);
    unsigned(bodies, body.length);
    for (const b of body) bodies.push(b);
  }
  section(out, 10, bodies);
  return Uint8Array.from(out);
}
