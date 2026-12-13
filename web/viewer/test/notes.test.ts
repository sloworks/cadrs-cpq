import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  checkNotes, contentHash, isNotesFile, mergeNotes, noteState, notesFileName, NotesError, partPrint,
  type Note, type NotesFile,
} from '../src/notes';

const view = { camera: { position: [1, 1, 1] as [number, number, number], target: [0, 0, 0] as [number, number, number] } };

function note(id: string, number: number, extra: Partial<Note> = {}): Note {
  return { id, number, created: '2026-12-13T10:00:00Z', text: id, view, ...extra };
}

const file: NotesFile = {
  format: 'cadrs-notes', version: 1, product: { id: 'table', name: 'Table', version: 'v1' },
  notes: [
    note('a', 1, { part: 'leg-1', partPrint: 'p', point: [0, 0.1, 0], marks: [
      { kind: 'arrow', from: [0, 0], to: [0.1, 0.1], color: 'blue' },
      { kind: 'text', at: [0.2, 0], text: 'here' },
      { kind: 'freehand', points: [[0, 0], [0.1, 0], [0.1, 0.1]] },
    ] }),
    { id: 's', number: 2, created: '2026-12-13T11:00:00Z', text: 'sheet', sheet: { drawing: 'drawings/table.pdf', page: 1, point: [0.5, 0.5] } },
  ],
};

test('a notes file round-trips through checkNotes', () => {
  const back = checkNotes(JSON.parse(JSON.stringify(file)));
  assert.deepEqual(back, file);
});

test('checkNotes refuses other files and drops broken notes and marks', () => {
  assert.throws(() => checkNotes({ format: 'cadrs-product' }), NotesError);
  assert.throws(() => checkNotes({ ...file, version: 2 }), /version 2/);
  assert.throws(() => checkNotes({ ...file, product: undefined }), /product/);
  const back = checkNotes({
    ...file,
    notes: [
      { id: 'x', number: 1, created: '', text: 'no view or sheet' },
      note('y', 2, { point: [0, Number.NaN, 0] as never, marks: [{ kind: 'arrow', from: [0, 0] } as never, { kind: 'freehand', points: [[0, 0]] }, { kind: 'text', at: [0, 0], text: 'ok', color: 'pink' as never }] }),
      'junk',
    ],
  });
  assert.equal(back.notes.length, 1);
  assert.equal(back.notes[0].point, undefined);
  assert.deepEqual(back.notes[0].marks, [{ kind: 'text', at: [0, 0], text: 'ok' }]);
});

test('merging keeps the latest edit and renumbers clashes', () => {
  const mine = [note('a', 1), note('b', 2)];
  const theirs = [note('a', 1, { text: 'edited', updated: '2026-12-14T00:00:00Z' }), note('c', 2)];
  const out = mergeNotes(mine, theirs);
  assert.deepEqual(out.map((n) => [n.id, n.number, n.text]), [['a', 1, 'edited'], ['b', 2, 'b'], ['c', 3, 'c']]);
  const older = mergeNotes(out, [note('a', 1, { text: 'old' })]);
  assert.equal(older[0].text, 'edited');
});

test('notes file names follow the model file', () => {
  assert.equal(notesFileName('table.cadrs-product'), 'table.notes.json');
  assert.equal(notesFileName('table'), 'table.notes.json');
  assert.equal(notesFileName('Big Table.zip'), 'Big Table.notes.json');
  assert.ok(isNotesFile('table.NOTES.json'));
  assert.ok(!isNotesFile('product.json'));
});

test('content hash and part print are stable and change with the input', () => {
  const a = contentHash(new TextEncoder().encode('{"a":1}'));
  assert.equal(a, contentHash(new TextEncoder().encode('{"a":1}')));
  assert.notEqual(a, contentHash(new TextEncoder().encode('{"a":2}')));
  assert.match(a, /^[0-9a-f]{14}$/);
  assert.equal(partPrint(12, [0.7, 0.03, 0.05], 'LEG'), '12:7000x300x500:LEG');
  assert.equal(partPrint(12, [0.70001, 0.03, 0.05]), '12:7000x300x500');
});

test('a note is outdated on a new version only when its part, configuration or drawing changed', () => {
  const now = {
    version: 'v2', configurations: ['c1', 'c2'], configuration: 'c1', drawings: ['drawings/table.pdf'],
    print: (id: string) => (id === 'leg-1' ? 'p' : id === 'top' ? 'changed' : null),
  };
  const n = (extra: Partial<Note>) => note('n', 1, { version: 'v1', configuration: 'c1', ...extra });
  assert.equal(noteState(n({ part: 'leg-1', partPrint: 'p' }), now), 'current');
  assert.equal(noteState(n({ part: 'top', partPrint: 'p' }), now), 'outdated');
  assert.equal(noteState(n({ part: 'gone', partPrint: 'p' }), now), 'outdated');
  assert.equal(noteState(n({ part: 'top', partPrint: 'p', version: 'v2' }), now), 'current');
  assert.equal(noteState(n({ configuration: 'c9' }), now), 'outdated');
  assert.equal(noteState(n({ configuration: 'c2', part: 'top' }), now), 'elsewhere');
  assert.equal(noteState({ ...file.notes[1], version: 'v1' }, now), 'current');
  assert.equal(noteState({ ...file.notes[1], version: 'v1', sheet: { drawing: 'drawings/old.pdf', page: 1 } }, now), 'outdated');
});
