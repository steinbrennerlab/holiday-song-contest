// Runs the real apps-script/Code.gs against a fake spreadsheet through a whole contest.
// Run with: node --test tests/backend.test.js
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { loadBackend } = require('../tools/fake-gas');

const yt = (id) => `https://www.youtube.com/watch?v=${id}`;
const vid = (p, i) => `${p}${i}`.padEnd(11, 'x'); // e.g. "A1xxxxxxxxx", a valid-looking id

function freshContest() {
  const b = loadBackend();
  b.get(); // the first request creates the tabs
  return b;
}

function ok(res) {
  assert.equal(res.ok, true, res.error);
  return res;
}

const song = (p, i, title) => ({ url: yt(vid(p, i)), title: title || `${p} song ${i}`, artist: `${p} artist` });

/** Four players with three songs each (Dmitri has only two). */
function runSubmissions(b) {
  ok(b.post({ action: 'submit', name: 'Adam', songs: [song('A', 1, 'Fairytale of New York'), song('A', 2), song('A', 3)] }));
  ok(b.post({ action: 'submit', name: 'Beth Ann', songs: [
    { url: `https://youtu.be/${vid('B', 1)}?si=xyz`, title: '=HYPERLINK("x")', artist: '+Formula Artist' },
    song('B', 2), song('B', 3)] }));
  ok(b.post({ action: 'submit', name: 'Cara', songs: [
    { url: `https://music.youtube.com/watch?v=${vid('C', 1)}&list=RD`, title: '1999', artist: 'Prince' },
    song('C', 2), song('C', 3)] }));
  ok(b.post({ action: 'submit', name: 'Dmitri', songs: [
    { url: `https://www.youtube.com/shorts/${vid('D', 1)}`, title: 'Ñoño ünicode ✓', artist: 'D artist' }, song('D', 2)] }));
}

/** Each player's song ids, by slot. */
function idsOf(b, name) {
  return ok(b.post({ action: 'lookup', name })).entry.songs.map((s) => s.id);
}

test('the first request creates the tabs and default settings', () => {
  const b = loadBackend();
  assert.equal(b.ss.getSheetByName('Settings'), null);
  const s = ok(b.get());
  for (const t of ['Settings', 'Songs', 'Checks', 'Votes']) assert.ok(b.ss.getSheetByName(t), t);
  assert.equal(s.phase, 1);
  assert.equal(s.perPerson, 3);
  assert.equal(s.budget, 20);
  assert.equal(s.maxPerSong, 5);
  b.context.setup(); // a second run adds nothing
  assert.equal(b.ss.getSheetByName('Settings').rows.length, 11);
});

test('an empty tab with old columns is relabelled; one with data is not touched', () => {
  const b = loadBackend({
    Settings: [['key', 'value', 'notes'], ['phase', 1, '']],
    Songs: [['id', 'created', 'updated', 'name', 'note', 'name_key', 'code_hash']],
    Checks: [['updated', 'name', 'name_key', 'known']],
    Votes: [['updated', 'name', 'name_key', 'own_song', 'ballot'], ['x', 'y', 'z', '', 'w']],
  });
  ok(b.post({ action: 'submit', name: 'Adam', songs: [song('A', 1)] }));
  assert.deepEqual(b.ss.getSheetByName('Songs').rows[0].slice(0, 6), ['id', 'created', 'updated', 'name', 'name_key', 'slot']);
  ok(b.post({ action: 'submit', name: 'Beth', songs: [song('B', 1)] }));
  const [adamSong] = idsOf(b, 'Adam');
  b.setSetting('phase', 4);
  assert.match(b.post({ action: 'vote', name: 'Beth', points: { [adamSong]: 1 } }).error, /older version/);
});

test('phase 1: three songs, partial entries, edits, duplicates, nothing leaks', () => {
  const b = freshContest();
  runSubmissions(b);

  const raw = JSON.stringify(b.ss.getSheetByName('Songs').rows);
  for (const plain of ['Adam', 'Beth Ann', 'Dmitri']) assert.ok(!raw.includes(plain), plain);
  assert.ok(!raw.includes('#FORMULA!'));

  const s = ok(b.get());
  assert.equal(s.songCount, 11);
  assert.deepEqual(s.submitters, [
    { name: 'Adam', count: 3 }, { name: 'Beth Ann', count: 3 }, { name: 'Cara', count: 3 }, { name: 'Dmitri', count: 2 }]);
  assert.equal(s.songs, undefined);

  // Refusals
  assert.match(b.post({ action: 'submit', name: ' adam ', songs: [song('Z', 1)] }).error, /already songs under/);
  assert.match(b.post({ action: 'submit', name: 'Eve', songs: [song('A', 1)] }).error, /Song 1: That song is already/);
  assert.match(b.post({ action: 'submit', name: 'Eve', songs: [song('Z', 1), song('Z', 1)] }).error, /Song 2: You entered the same song twice/);
  assert.match(b.post({ action: 'submit', name: 'Eve', songs: [song('Z', 1), { url: 'https://vimeo.com/1', title: 't', artist: 'a' }] }).error, /Song 2: That doesn't look like a YouTube link/);
  assert.match(b.post({ action: 'submit', name: 'Eve', songs: [{ url: yt(vid('Z', 1)), title: '', artist: 'a' }] }).error, /Song 1: Please fill in the song title/);
  assert.match(b.post({ action: 'submit', name: 'Eve', songs: [] }).error, /at least one song/);
  assert.match(b.post({ action: 'submit', name: 'Eve', songs: [song('Z', 1), song('Z', 2), song('Z', 3), song('Z', 4)] }).error, /can enter up to 3 songs/);

  // Lookup by name (case/space-insensitive), slots in order
  const cara = ok(b.post({ action: 'lookup', name: '  CARA ' })).entry;
  assert.equal(cara.name, 'Cara');
  assert.deepEqual(cara.songs.map((x) => [x.slot, x.title]), [[1, '1999'], [2, 'C song 2'], [3, 'C song 3']]);
  assert.equal(cara.songs[0].n, undefined);
  assert.equal(ok(b.post({ action: 'lookup', name: 'Nobody' })).entry, null);

  // Dmitri adds his third song; Cara blanks her second (removes it) and keeps the others' ids.
  ok(b.post({ action: 'edit', name: 'dmitri', songs: [song('D', 1, 'Ñoño ünicode ✓'), song('D', 2), song('D', 3)] }));
  assert.equal(ok(b.post({ action: 'lookup', name: 'Dmitri' })).entry.songs.length, 3);
  const before = idsOf(b, 'Cara');
  ok(b.post({ action: 'edit', name: 'Cara', songs: [{ url: yt(vid('C', 1)), title: '1999 (Edit)', artist: 'Prince' }, null, song('C', 3)] }));
  const after = ok(b.post({ action: 'lookup', name: 'Cara' })).entry.songs;
  assert.deepEqual(after.map((x) => x.id), [before[0], before[2]]);
  assert.equal(after[0].title, '1999 (Edit)');
  assert.equal(after[0].orig.title, '1999 (Edit)');
  // Swapping a video between your own slots is fine
  ok(b.post({ action: 'edit', name: 'Cara', songs: [song('C', 3), null, { url: yt(vid('C', 1)), title: '1999', artist: 'Prince' }] }));
  assert.match(b.post({ action: 'edit', name: 'Nobody', songs: [song('Z', 1)] }).error, /No songs are entered under "Nobody"/);

  // Renaming: all of a player's songs move; can't take someone else's name.
  assert.match(b.post({ action: 'edit', name: 'Dmitri', newName: 'Adam', songs: [song('D', 1)] }).error, /already entered songs under/);
  ok(b.post({ action: 'edit', name: 'Dmitri', newName: 'Dmitri K', songs: [song('D', 1, 'Ñoño ünicode ✓'), song('D', 2), song('D', 3)] }));
  assert.equal(ok(b.post({ action: 'lookup', name: 'dmitri k' })).entry.songs.length, 3);
  assert.equal(ok(b.post({ action: 'lookup', name: 'Dmitri' })).entry, null);

  // Formula-looking text survives round trip as text.
  const beth = ok(b.post({ action: 'lookup', name: 'Beth Ann' })).entry.songs[0];
  assert.equal(beth.title, '=HYPERLINK("x")');
  assert.equal(beth.artist, '+Formula Artist');
});

test('full contest: familiarity, swap, vote, reveal', () => {
  const b = freshContest();
  runSubmissions(b);
  const A = idsOf(b, 'Adam'), B = idsOf(b, 'Beth Ann'), C = idsOf(b, 'Cara'), D = idsOf(b, 'Dmitri');

  // Phase 2: songs appear in a stable shuffled order, without names; players are listed.
  b.setSetting('phase', 'familiarity');
  let s = ok(b.get());
  assert.equal(s.songs.length, 11);
  assert.deepEqual(s.songs.map((x) => x.n), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
  assert.deepEqual(s.players, ['Adam', 'Beth Ann', 'Cara', 'Dmitri']);
  assert.ok(!JSON.stringify(s.songs).includes('Adam'));
  assert.deepEqual(ok(b.get()).songs.map((x) => x.id), s.songs.map((x) => x.id), 'order is stable');
  assert.match(b.post({ action: 'submit', name: 'Late', songs: [song('Z', 1)] }).error, /closed/);
  assert.match(b.post({ action: 'edit', name: 'Adam', songs: [song('Z', 1)] }).error, /closed/);

  // Only players with songs can check in; the name is stored as submitted.
  assert.match(b.post({ action: 'check', name: 'Guest', known: [] }).error, /No songs are entered under "Guest"/);
  ok(b.post({ action: 'check', name: 'adam', known: [A[0], D[0]] }));          // own A[0] doesn't count
  ok(b.post({ action: 'check', name: 'Beth Ann', known: [A[0], C[1]] }));
  ok(b.post({ action: 'check', name: 'Cara', known: [C[0]] }));
  ok(b.post({ action: 'check', name: 'CARA', known: [A[0], 'bogus', A[0]] })); // replaces Cara's
  s = ok(b.get());
  assert.deepEqual(s.checkedIn, ['Adam', 'Beth Ann', 'Cara']);
  assert.equal(s.songs[0].known, undefined, 'counts hidden until phase 3');

  // Phase 3: counts visible; Adam swaps one song.
  b.setSetting('phase', 3);
  s = ok(b.get());
  const known = Object.fromEntries(s.songs.map((x) => [x.id, x.known.count]));
  assert.equal(s.checkers, 3);
  assert.equal(known[A[0]], 2);
  assert.equal(known[D[0]], 1);
  assert.equal(known[C[0]], 0);
  assert.equal(known[C[1]], 1);
  const adam = ok(b.post({ action: 'lookup', name: 'Adam' })).entry;
  assert.deepEqual(adam.songs.map((x) => x.known), [2, 0, 0]);
  assert.ok(adam.songs.every((x) => x.n >= 1));

  assert.match(b.post({ action: 'edit', name: 'Adam', songs: [song('Z', 1)] }).error, /closed/);
  assert.match(b.post({ action: 'swap', name: 'Adam', id: B[0], ...song('Z', 1) }).error, /isn't one of yours/);
  assert.match(b.post({ action: 'swap', name: 'Adam', id: A[0], ...song('D', 1) }).error, /already in the contest/);
  const sw = ok(b.post({ action: 'swap', name: 'Adam', id: A[0], url: yt(vid('E', 5)), title: 'Deep Cut', artist: 'Obscure Band' }));
  assert.equal(sw.song.swapped, true);
  assert.equal(sw.song.orig.title, 'Fairytale of New York');
  s = ok(b.get());
  const swapped = s.songs.find((x) => x.id === A[0]);
  assert.equal(swapped.swapped, true);
  assert.equal(swapped.title, 'Deep Cut');
  // Swapping back to the original undoes the swap.
  ok(b.post({ action: 'swap', name: 'Cara', id: C[0], url: yt(vid('F', 6)), title: 'Other', artist: 'X' }));
  const back = ok(b.post({ action: 'swap', name: 'Cara', id: C[0], url: yt(vid('C', 1)), title: '1999', artist: 'Prince' }));
  assert.equal(back.song.swapped, false);

  // Phase 4: voting.
  b.setSetting('phase', 4);
  s = ok(b.get());
  assert.equal(s.songs.find((x) => x.id === A[0]).title, 'Deep Cut');
  assert.equal(s.songs[0].swapped, undefined, 'swap marks hidden while voting');
  b.setSetting('points_budget', 10);
  assert.match(b.post({ action: 'vote', name: 'Guest', points: { [B[0]]: 1 } }).error, /No songs are entered under "Guest"/);
  assert.match(b.post({ action: 'vote', name: 'Adam', points: { [B[0]]: 6 } }).error, /at most 5 points/);
  assert.match(b.post({ action: 'vote', name: 'Adam', points: { [B[0]]: 5, [C[0]]: 5, [D[0]]: 1 } }).error, /only have 10/);
  assert.match(b.post({ action: 'vote', name: 'Adam', points: { [B[0]]: 1.5 } }).error, /whole numbers/);
  assert.match(b.post({ action: 'vote', name: 'Adam', points: {} }).error, /at least one/);
  assert.match(b.post({ action: 'vote', name: 'adam', points: { [A[2]]: 3 } }).error, /own songs/);

  assert.match(b.post({ action: 'vote', name: 'Adam', points: { [B[0]]: 1 }, guesses: { [B[0]]: 'Zed' } }).error,
    /"Zed" is not one of the players/);

  // Guesses: own songs and the voter's own name are dropped; names match however they are typed.
  const g = ok(b.post({ action: 'vote', name: 'Adam', points: { [C[0]]: 5, [D[0]]: 5 },
    guesses: { [B[0]]: 'beth  ann', [C[0]]: 'Dmitri', [A[1]]: 'Cara', [D[0]]: 'Adam', [D[1]]: '' } }));
  assert.equal(g.guessed, 2);
  ok(b.post({ action: 'vote', name: 'Beth Ann', points: { [A[0]]: 5, [A[1]]: 2 },
    guesses: { [A[1]]: 'Adam', [C[1]]: 'Cara', [C[0]]: 'Dmitri' } }));
  ok(b.post({ action: 'vote', name: 'Cara', points: { [A[0]]: 5, [D[0]]: 5 } }));
  ok(b.post({ action: 'vote', name: 'Dmitri', points: { [A[0]]: 1 } }));
  ok(b.post({ action: 'vote', name: 'dmitri', points: { [A[0]]: 4, [C[2]]: 2 } })); // replaces
  assert.deepEqual(ok(b.get()).voted, ['Adam', 'Beth Ann', 'Cara', 'Dmitri'], 'names are stored as submitted');
  assert.ok(!JSON.stringify(b.ss.getSheetByName('Votes').rows).includes(A[0]), 'ballots are encoded');

  // Phase 5: reveal.
  b.setSetting('phase', 'reveal');
  s = ok(b.get());
  const r = s.results;
  assert.equal(s.songs, undefined);
  const byId = Object.fromEntries(r.songs.map((x) => [x.id, x]));
  assert.equal(byId[A[0]].points, 14);   // 5 Beth + 5 Cara + 4 dmitri
  assert.equal(byId[A[0]].voters, 3);
  assert.equal(byId[A[0]].rank, 1);
  assert.equal(byId[A[0]].submitter, 'Adam');
  assert.equal(byId[A[0]].known, 2);
  assert.equal(byId[A[0]].swapped, true);
  assert.equal(byId[D[0]].points, 10);
  assert.equal(byId[D[0]].title, 'Ñoño ünicode ✓');
  assert.equal(byId[C[0]].points, 5);
  assert.equal(byId[B[0]].points, 0);
  assert.equal(byId[A[0]].key, undefined, 'no name keys in results');

  assert.deepEqual(r.players.map((p) => [p.name, p.points, p.rank]),
    [['Adam', 16, 1], ['Dmitri', 10, 2], ['Cara', 7, 3], ['Beth Ann', 0, 4]]);
  assert.equal(r.players[0].songs.length, 3);
  assert.deepEqual(r.voters, ['Adam', 'Beth Ann', 'Cara', 'Dmitri']);

  // Guessing: Adam got Beth Ann's song right and Cara's wrong; Beth Ann got two of three right.
  assert.deepEqual(r.guessing.map((x) => [x.name, x.right, x.made, x.possible, x.rank]),
    [['Beth Ann', 2, 3, 8, 1], ['Adam', 1, 2, 8, 2]]);
  assert.equal(byId[B[0]].guessedRight, 1);
  assert.deepEqual(byId[B[0]].guessedRightBy, ['Adam']);
  assert.equal(byId[C[0]].guessers, 2);
  assert.equal(byId[C[0]].guessedRight, 0);
  assert.deepEqual(byId[C[0]].topGuess, { name: 'Dmitri', count: 2, right: false });
  assert.equal(byId[A[1]].guessers, 1, "Adam's guess on his own song is dropped");
  assert.equal(byId[D[0]].guessers, 0);
  assert.equal(byId[B[1]].topGuess, null);
});

test('ties share a rank', () => {
  const b = freshContest();
  runSubmissions(b);
  const A = idsOf(b, 'Adam'), C = idsOf(b, 'Cara'), D = idsOf(b, 'Dmitri');
  b.setSetting('phase', 4);
  ok(b.post({ action: 'vote', name: 'Beth Ann', points: { [A[0]]: 3, [C[0]]: 3, [D[0]]: 1 } }));
  b.setSetting('phase', 5);
  const ranks = ok(b.get()).results.songs.slice(0, 4).map((x) => [x.points, x.rank]);
  assert.deepEqual(ranks, [[3, 1], [3, 1], [1, 3], [0, 4]]);
});

test('title and artist alone: the backend finds the YouTube video', () => {
  const b = freshContest();
  const r = ok(b.post({ action: 'find', title: 'Last Christmas', artist: 'Wham!' }));
  assert.equal(r.results.length, 1);
  assert.match(r.results[0].video, /^[A-Za-z0-9_-]{11}$/);

  // No video and no link: the server searches by itself.
  ok(b.post({ action: 'submit', name: 'Ana', songs: [{ title: 'Last Christmas', artist: 'Wham!' }] }));
  const ana = ok(b.post({ action: 'lookup', name: 'Ana' })).entry.songs[0];
  assert.equal(ana.video, r.results[0].video);
  // The same song from someone else is refused, because the search finds the same video.
  assert.match(b.post({ action: 'submit', name: 'Ben', songs: [{ title: 'last christmas', artist: 'wham!' }] }).error,
    /Song 1: That song is already in the contest/);
  // A video the player picked on the page ("Not this one") is used as given.
  ok(b.post({ action: 'submit', name: 'Ben', songs: [{ title: 'Last Christmas', artist: 'Wham!', video: 'Zz_Other-01' }] }));
  assert.equal(ok(b.post({ action: 'lookup', name: 'Ben' })).entry.songs[0].video, 'Zz_Other-01');
  // The search is closed outside phases 1 and 3.
  b.setSetting('phase', 2);
  assert.match(b.post({ action: 'find', title: 'x', artist: 'y' }).error, /closed/);
});

test('no YouTube results, and YouTube errors, give a clear message', () => {
  const b = loadBackend(undefined, { search: () => [] });
  b.get();
  assert.match(b.post({ action: 'submit', name: 'Ana', songs: [{ title: 'zzz', artist: 'qqq' }] }).error,
    /could not find this song on YouTube/);
  const broken = loadBackend(undefined, { search: () => { throw new Error('quota exceeded'); } });
  broken.get();
  assert.match(broken.post({ action: 'find', title: 'a', artist: 'b' }).error, /YouTube search did not work.*quota exceeded/);
});

test('playlists.py can save the playlist links with the host key', () => {
  const b = freshContest();
  const key = b.ss.getSheetByName('Settings').rows.find((r) => r[0] === 'host_key')[1];
  assert.match(key, /^[A-Z2-9]{16}$/);
  assert.ok(!JSON.stringify(ok(b.get())).includes(key), 'the key is never sent to the site');
  const sp = 'https://open.spotify.com/playlist/37i9dQZF1DX0Yxoavh5qJV';
  const yt = 'https://music.youtube.com/playlist?list=PLabc_123-x';
  assert.match(b.post({ action: 'setPlaylists', hostKey: 'WRONG', spotifyUrl: sp }).error, /host key is wrong/);
  assert.match(b.post({ action: 'setPlaylists', hostKey: key, spotifyUrl: 'https://evil.example/x' }).error, /not a link to a Spotify playlist/);
  ok(b.post({ action: 'setPlaylists', hostKey: key, spotifyUrl: sp, youtubePlaylistUrl: yt }));
  const s = ok(b.get());
  assert.equal(s.spotifyUrl, sp);
  assert.equal(s.youtubePlaylistUrl, yt);
  // A sheet made before host_key existed gets a clear message.
  const old = loadBackend({
    Settings: [['key', 'value', 'notes'], ['phase', 1, '']],
    Songs: [['id']], Checks: [['updated']], Votes: [['updated']],
  });
  assert.match(old.post({ action: 'setPlaylists', hostKey: 'x', spotifyUrl: sp }).error, /no host_key yet/);
});

test('songs_per_person can be changed', () => {
  const b = freshContest();
  b.setSetting('songs_per_person', 1);
  assert.match(b.post({ action: 'submit', name: 'Eve', songs: [song('Z', 1), song('Z', 2)] }).error, /up to 1 songs/);
  ok(b.post({ action: 'submit', name: 'Eve', songs: [song('Z', 1)] }));
  assert.match(b.post({ action: 'submit', name: 'Fay', songs: [{ url: 'nope', title: 't', artist: 'a' }] }).error, /^That doesn't look/);
});

test('resetContest archives tabs and starts over', () => {
  const b = freshContest();
  runSubmissions(b);
  b.setSetting('phase', 4);
  b.context.resetContest();
  const s = ok(b.get());
  assert.equal(s.phase, 1);
  assert.equal(s.songCount, 0);
  assert.ok(b.ss.getSheets().some((sh) => /^Songs \d{4}-/.test(sh.name)));
});

test('video id parsing', () => {
  const b = freshContest();
  const v = b.context.videoId_;
  assert.equal(v('https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=10s'), 'dQw4w9WgXcQ');
  assert.equal(v('https://m.youtube.com/watch?feature=share&v=dQw4w9WgXcQ'), 'dQw4w9WgXcQ');
  assert.equal(v('youtu.be/dQw4w9WgXcQ'), 'dQw4w9WgXcQ');
  assert.equal(v('https://www.youtube.com/embed/dQw4w9WgXcQ'), 'dQw4w9WgXcQ');
  assert.equal(v('https://youtube.com/live/dQw4w9WgXcQ?si=1'), 'dQw4w9WgXcQ');
  assert.equal(v('dQw4w9WgXcQ'), 'dQw4w9WgXcQ');
  assert.equal(v('https://www.youtube.com/playlist?list=PL123'), '');
});
