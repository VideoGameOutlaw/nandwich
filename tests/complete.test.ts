import test from 'node:test';
import assert from 'node:assert/strict';
import { labelsIn, suggest } from '../src/ui/complete.ts';

const names = (line: string, labels: string[] = []): string[] => suggest(line, labels).list.map((s) => s.text);

test('mnemonics complete at the start of a line and after a label', () => {
  assert.deepEqual(names('  pu'), ['PUSH']);
  assert.deepEqual(names('loop: rd'), ['RDSP']);
  assert.deepEqual(names('.b'), ['.byte']);
});

test('operands offer only what fits their position', () => {
  assert.deepEqual(names('CALL ha', ['hanoi', 'R']), ['hanoi']);
  assert.deepEqual(names('MOV R0, hanoi', ['hanoi2']), []);
  assert.equal(names('MOV r', ['rest']).length, 8);
  assert.deepEqual(names('LI R0, ta', ['table']), ['table']);
});

test('comments, strings and finished words stay quiet', () => {
  assert.deepEqual(names('; pu'), []);
  assert.deepEqual(names("LI R0, 'p"), []);
  assert.deepEqual(names('PUSH'), []);
});

test('labels are found in the text as typed', () => {
  assert.deepEqual(labelsIn('start:\n  loop: INC R0\n; not: this\nJMP sta'), ['start', 'loop']);
});
