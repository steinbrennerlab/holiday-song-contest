'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { compute, html } = require('../docs/heatmap.js');

const song = (title, submitter, votes) =>
  ({ title, submitter, supporters: Object.entries(votes).map(([name, points]) => ({ name, points })) });

test('adds up the points between players and finds every tied highlight', () => {
  const m = compute([
    song('A1', 'Ana', { Ben: 5, 'cleo ': 2 }), song('A2', 'Ana', { Ben: 1 }),
    song('B1', 'Ben', { Ana: 3, Cleo: 6 }), song('C1', 'Cleo', { Ana: 2, Cleo: 9 }),
  ], ['Ana', 'Ben', 'Cleo']);
  assert.deepEqual(m.cells.map((r) => r.map((c) => c.points)), [[0, 3, 2], [6, 0, 0], [2, 6, 9]]);
  assert.deepEqual(m.cells[1][0].songs, [{ title: 'A1', points: 5 }, { title: 'A2', points: 1 }]);
  assert.equal(m.max, 6, 'points for your own song do not count');
  assert.deepEqual(m.fans, [{ from: 'Ben', to: 'Ana', points: 6 }, { from: 'Cleo', to: 'Ben', points: 6 }]);
  assert.deepEqual(m.matches, [{ a: 'Ben', b: 'Ana', gave: 6, got: 3 }]);
});

test('lists an even match once, and a one-way pair never', () => {
  const m = compute([song('A', 'Ana', { Ben: 4, Cleo: 5 }), song('B', 'Ben', { Ana: 4 }), song('C', 'Cleo', {})],
    ['Ana', 'Ben', 'Cleo']);
  assert.deepEqual(m.matches, [{ a: 'Ana', b: 'Ben', gave: 4, got: 4 }]);
});

test('escapes names and titles, and shows nothing without votes', () => {
  const names = ['<i>', 'Ben', 'Cleo'];
  const out = html([song('<b>x</b>', '<i>', { Ben: 1 })], names);
  assert.ok(!out.includes('<i>') && !out.includes('<b>x</b>'));
  assert.equal(html([song('A', 'Ben', {})], names), '');
});
