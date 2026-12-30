import { test } from 'node:test';
import assert from 'node:assert/strict';
import { csvCell, toCsv } from '../csv.js';

test('a plain value is written as it is', () => {
  assert.equal(csvCell('India'), 'India');
  assert.equal(csvCell(42), '42');
});

test('a cell that would be read as a formula is defused', () => {
  assert.equal(csvCell('=cmd|calc'), "'=cmd|calc");
  assert.equal(csvCell('+91 999'), "'+91 999");
  assert.equal(csvCell('-5'), "'-5");
  assert.equal(csvCell('@here'), "'@here");
});

test('commas, quotes and newlines are quoted properly', () => {
  assert.equal(csvCell('a,b'), '"a,b"');
  assert.equal(csvCell('say "hi"'), '"say ""hi"""');
  assert.equal(csvCell('two\nlines'), '"two\nlines"');
});

test('empty values become empty cells', () => {
  assert.equal(csvCell(null), '');
  assert.equal(csvCell(undefined), '');
});

test('a whole table keeps its shape and its safety', () => {
  const csv = toCsv(['name', 'note'], [['India', 'fine'], ['=bad', 'a,b']]);
  assert.equal(csv, "name,note\r\nIndia,fine\r\n'=bad,\"a,b\"");
});
