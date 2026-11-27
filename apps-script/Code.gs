/**
 * 2026 Song Contest: the backend, which runs as a Google Apps Script web app.
 *
 * To set it up, paste this file into a Google Sheet under Extensions > Apps Script, turn on the
 * YouTube Data API service, and choose Deploy > New deployment > Web app (Execute as: Me, Who has
 * access: Anyone). The script creates the tabs below the first time that the site loads. The
 * README has the full steps.
 *
 * Tabs:
 *   Settings  One setting per row (key and value). To move the contest to the next phase, the
 *             host changes the "phase" value.
 *   Songs     One row per song. Each player has up to songs_per_person songs, numbered by slot.
 *             The submitter's name is stored base64-encoded ("b64:...") so that the host doesn't
 *             see who picked which song by accident.
 *   Checks    One row per player, with the songs that they already knew (phase 2).
 *   Votes     One row per player, with their points for each song (phase 4, encoded).
 *
 * The site uses each player's name to find their songs, both for changes and swaps and to stop
 * players from ticking or voting for their own songs. Names match when they differ only in
 * capital letters, spaces or punctuation.
 *
 * The site sends GET ?action=state to read the contest, and POST requests with a JSON body such
 * as {action: "vote", ...}. The POST body is sent as text/plain, so that the browser doesn't send
 * a CORS preflight request, which Apps Script can't answer.
 */

var PHASES = ['submit', 'familiarity', 'swap', 'vote', 'reveal'];

var TABS = {
  Settings: ['key', 'value', 'notes'],
  Songs: ['id', 'created', 'updated', 'name', 'name_key', 'slot',
          'orig_title', 'orig_artist', 'orig_url', 'orig_video',
          'title', 'artist', 'url', 'video', 'swapped_at'],
  Checks: ['updated', 'name', 'name_key', 'known'],
  Votes: ['updated', 'name', 'name_key', 'ballot']
};

function defaultSettings_() {
  return [
    ['phase', 1, 'The current phase: 1 = submit, 2 = songs we know, 3 = swap, 4 = vote, 5 = reveal (uses reveal_step below).'],
    ['reveal_step', 0, 'During phase 5: 0 = voting closed (waiting), 1 = best guessers, 2 = most divisive, 3 = player totals, 4 (or yes) = full reveal & winning song.'],
    ['contest_title', '2026 Song Contest', 'Shown at the top of the site and used as the playlist name.'],
    ['notice', '', 'Optional line under the title, e.g. "Submissions close Sunday Dec 14".'],
    ['songs_per_person', 2, 'How many songs each player submits.'],
    ['points_budget', 25, 'How many points each voter can give out.'],
    ['max_per_song', 5, 'The most points that one voter can give to a single song.'],
    ['spotify_url', '', 'Spotify playlist link (from tools/playlists.py).'],
    ['youtube_playlist_url', '', 'YouTube Music playlist link (from tools/playlists.py).'],
    ['shuffle_seed', randomToken_(10), 'Sets the shuffled song order. Change it to reshuffle for everyone.'],
    ['host_key', randomToken_(16), 'A secret that tools/playlists.py uses to save the playlist links above. ' +
      'Copy it into tools/host.local.json on your computer, and do not share it.']
  ];
}

var LIMITS = { name: 40, title: 120, artist: 120 };

// ---------------------------------------------------------------------------------------------
// Entry points

function doGet(e) {
  var p = (e && e.parameter) || {};
  return respond_(handle_(p.action || 'state', p));
}

function doPost(e) {
  var body = {};
  try {
    body = JSON.parse((e && e.postData && e.postData.contents) || '{}');
  } catch (err) {
    return respond_({ ok: false, error: 'Could not read the request.' });
  }
  return respond_(handle_(body.action, body));
}

function respond_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

function UserError(message) { this.message = message; this.userError = true; }

function fail_(message) { throw new UserError(message); }

function handle_(action, body) {
  var writes = {
    submit: function (b) { return saveEntry_(b, true); },
    edit: function (b) { return saveEntry_(b, false); },
    swap: swap_, check: check_, vote: vote_, setPlaylists: setPlaylists_
  };
  var reads = { state: publicState_, lookup: lookup_, find: find_ };
  var lock = null;
  try {
    if (!writes[action] && !reads[action]) return { ok: false, error: 'Unknown action: ' + action };
    if (writes[action] || needsSetup_()) {
      lock = LockService.getScriptLock();
      lock.waitLock(20000);
      if (needsSetup_()) setup();
    }
    return (writes[action] || reads[action])(body || {});
  } catch (err) {
    if (err && err.userError) return { ok: false, error: err.message };
    return { ok: false, error: 'Server error: ' + (err && err.message ? err.message : err) };
  } finally {
    if (lock) lock.releaseLock();
  }
}

// ---------------------------------------------------------------------------------------------
// Setup. The script creates any missing tabs on the first request. The host can run
// resetContest() from the Apps Script editor to start a new contest next year.

function needsSetup_() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  return Object.keys(TABS).some(function (name) { return !ss.getSheetByName(name); });
}

/** Creates any missing tabs and default settings. The script calls this when a tab is missing, and it is safe to run again. */
function setup() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  Object.keys(TABS).forEach(function (name) {
    var sh = ss.getSheetByName(name);
    if (!sh) {
      sh = ss.insertSheet(name);
      sh.getRange(1, 1, 1, TABS[name].length).setValues([TABS[name]]);
      sh.setFrozenRows(1);
      sh.getRange(1, 1, 1, TABS[name].length).setFontWeight('bold');
    }
  });
  var settings = ss.getSheetByName('Settings');
  var have = {};
  settings.getDataRange().getValues().slice(1).forEach(function (r) { have[r[0]] = true; });
  defaultSettings_().forEach(function (row) {
    if (!have[row[0]]) settings.appendRow(row);
  });
  var first = ss.getSheetByName('Sheet1');
  if (first && ss.getSheets().length > 1 && first.getLastRow() === 0) ss.deleteSheet(first);
}

/**
 * Starts a fresh contest in the same sheet and deployment: renames this year's Songs, Checks
 * and Votes tabs with a date suffix, makes empty ones, sets phase 1 and a new shuffle seed.
 */
function resetContest() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var stamp = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd HHmm');
  ['Songs', 'Checks', 'Votes'].forEach(function (name) {
    var sh = ss.getSheetByName(name);
    if (sh) sh.setName(name + ' ' + stamp);
  });
  setup();
  setSetting_('phase', 1);
  setSetting_('reveal_step', 0);
  setSetting_('shuffle_seed', randomToken_(10));
  setSetting_('spotify_url', '');
  setSetting_('youtube_playlist_url', '');
}

// ---------------------------------------------------------------------------------------------
// Sheet helpers

function sheet_(name) {
  var sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(name);
  if (!sh) fail_('The "' + name + '" tab is missing. Reload the page to recreate it.');
  return sh;
}

/** Rows of a tab as objects keyed by header, each with its 1-based sheet row in _row. */
function readTab_(name) {
  var sh = sheet_(name);
  var values = sh.getDataRange().getValues();
  var headers = values[0] || [];
  var want = TABS[name];
  var hasData = values.slice(1).some(function (r) { return r.join('') !== ''; });
  if (name !== 'Settings' && headers.slice(0, want.length).join('|') !== want.join('|')) {
    // The tab has the column names from an older version of this script. If the tab has no
    // data yet, the script replaces the column names. If it has data, the host has to reset.
    if (hasData) fail_('The "' + name + '" tab has columns from an older version. Run resetContest() in the Apps Script editor.');
    var width = Math.max(headers.length, want.length);
    var row = want.slice();
    while (row.length < width) row.push('');
    sh.getRange(1, 1, 1, width).setValues([row]);
    return [];
  }
  var rows = [];
  for (var i = 1; i < values.length; i++) {
    var r = values[i];
    if (r.join('') === '') continue;
    var obj = { _row: i + 1 };
    headers.forEach(function (h, c) { if (h) obj[h] = readCell_(r[c]); });
    rows.push(obj);
  }
  return rows;
}

function writeRow_(name, obj, rowNumber) {
  var headers = TABS[name];
  var values = headers.map(function (h) { return cell_(obj[h]); });
  var sh = sheet_(name);
  var row = rowNumber || sh.getLastRow() + 1;
  if (row > sh.getMaxRows()) sh.insertRowsAfter(sh.getMaxRows(), 50);
  // Plain-text format, so a title like "1999" or "12/25" stays text instead of a number or date.
  var range = sh.getRange(row, 1, 1, headers.length);
  range.setNumberFormat('@');
  range.setValues([values]);
}

/** Text that Sheets would read as a formula gets a leading apostrophe. */
function cell_(v) {
  if (v === undefined || v === null) return '';
  if (typeof v === 'number') return v;
  var s = String(v);
  return /^[=+\-@]/.test(s) ? "'" + s : s;
}

function readCell_(v) {
  if (v instanceof Date) return v.toISOString();
  var s = v === undefined || v === null ? '' : String(v);
  return /^'[=+\-@]/.test(s) ? s.slice(1) : s;
}

function settings_() {
  var out = {};
  readTab_('Settings').forEach(function (r) { out[String(r.key).trim()] = r.value; });
  return out;
}

function setSetting_(key, value) {
  var rows = readTab_('Settings');
  for (var i = 0; i < rows.length; i++) {
    if (rows[i].key === key) {
      sheet_('Settings').getRange(rows[i]._row, 2).setValue(value);
      return;
    }
  }
  sheet_('Settings').appendRow([key, value, '']);
}

function phaseOf_(settings) {
  var raw = String(settings.phase === undefined ? '1' : settings.phase).trim().toLowerCase();
  var n = parseInt(raw, 10);
  if (n >= 1 && n <= 5) return n;
  var aliases = { submit: 1, submission: 1, submissions: 1, familiarity: 2, know: 2, known: 2,
                  check: 2, swap: 3, swaps: 3, vote: 4, voting: 4, listen: 4, reveal: 5, results: 5 };
  return aliases[raw] || 1;
}

function revealStep_(settings) {
  var raw = String(settings.reveal_step === undefined ? '0' : settings.reveal_step).trim().toLowerCase();
  if (!raw) return 0;
  var n = parseInt(raw, 10);
  if (!isNaN(n)) return Math.max(0, Math.min(4, n));
  var aliases = {
    wait: 0, waiting: 0, closed: 0, no: 0, false: 0, off: 0,
    guessers: 1, guessing: 1, detective: 1,
    divisive: 2,
    totals: 3, players: 3,
    all: 4, full: 4, yes: 4, true: 4, on: 4, open: 4, reveal: 4
  };
  return aliases[raw] || 0;
}

function intSetting_(settings, key, fallback, min, max) {
  var n = parseInt(settings[key], 10);
  if (isNaN(n)) n = fallback;
  return Math.max(min, Math.min(max, n));
}

function perPerson_(settings) { return intSetting_(settings, 'songs_per_person', 2, 1, 10); }

// ---------------------------------------------------------------------------------------------
// Encoding, hashing, ids

function encode_(s) {
  s = String(s || '');
  return s ? 'b64:' + Utilities.base64Encode(s, Utilities.Charset.UTF_8) : '';
}

function decode_(s) {
  s = String(s || '');
  if (s.indexOf('b64:') !== 0) return s;
  var bytes = Utilities.base64Decode(s.slice(4), Utilities.Charset.UTF_8);
  return Utilities.newBlob(bytes).getDataAsString('UTF-8');
}

function sha_(s) {
  var bytes = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, String(s), Utilities.Charset.UTF_8);
  return bytes.map(function (b) { return ((b + 256) % 256).toString(16).padStart(2, '0'); }).join('');
}

function normName_(name) {
  return String(name || '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, '');
}

/** Same for "Beth Ann", "beth ann" and "Beth-Ann"; hashed so the sheet doesn't show the name. */
function nameKey_(name) { return 'k:' + sha_('name|' + normName_(name)).slice(0, 20); }

function randomToken_(n) {
  var alphabet = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  var out = '';
  for (var i = 0; i < n; i++) out += alphabet.charAt(Math.floor(Math.random() * alphabet.length));
  return out;
}

function newId_() { return 's' + Utilities.getUuid().replace(/-/g, '').slice(0, 8); }

// ---------------------------------------------------------------------------------------------
// Validation

function text_(v, field, label, required) {
  var s = String(v === undefined || v === null ? '' : v).replace(/\s+/g, ' ').trim();
  if (required && !s) fail_('Please fill in ' + label + '.');
  if (s.length > LIMITS[field]) fail_(label.charAt(0).toUpperCase() + label.slice(1) +
                                     ' is too long (max ' + LIMITS[field] + ' characters).');
  return s;
}

function playerName_(v) {
  var name = text_(v, 'name', 'your nickname', true);
  if (!normName_(name)) fail_('Please use letters or numbers in your nickname.');
  return name;
}

/** Pulls the 11-character video id out of any common YouTube link form. */
function videoId_(url) {
  var s = String(url || '').trim();
  if (/^[A-Za-z0-9_-]{11}$/.test(s)) return s;
  var m = s.match(/(?:youtube(?:-nocookie)?\.com\/(?:.*[?&]v=|(?:embed|shorts|live|v)\/)|youtu\.be\/)([A-Za-z0-9_-]{11})/);
  return m ? m[1] : '';
}

/**
 * Checks one song and decides its YouTube video. The video comes from, in order: body.video
 * (the match that the player confirmed on the page), body.url (a link that they pasted), or a
 * YouTube search for the title and artist. label is "" or a prefix such as "Song 2: " that is
 * put in front of any error about this song.
 */
function songFields_(body, label) {
  label = label || '';
  var title = String(body.title || '').replace(/\s+/g, ' ').trim();
  var artist = String(body.artist || '').replace(/\s+/g, ' ').trim();
  if (!title) fail_(label + 'Please fill in the song title.');
  if (!artist) fail_(label + 'Please fill in the artist.');
  if (title.length > LIMITS.title) fail_(label + 'The title is too long (max ' + LIMITS.title + ' characters).');
  if (artist.length > LIMITS.artist) fail_(label + 'The artist is too long (max ' + LIMITS.artist + ' characters).');

  var video = '';
  if (/^[A-Za-z0-9_-]{11}$/.test(String(body.video || ''))) {
    video = String(body.video);
  } else if (String(body.url || '').trim()) {
    video = videoId_(body.url);
    if (!video) fail_(label + "That doesn't look like a YouTube link. Paste the address of the video page.");
  } else {
    var hits = findVideos_(artist + ' ' + title);
    if (!hits.length) {
      fail_(label + 'We could not find this song on YouTube. Check the title and artist, or paste a YouTube link.');
    }
    video = hits[0].video;
  }
  return { title: title, artist: artist, url: 'https://www.youtube.com/watch?v=' + video, video: video };
}

// ---------------------------------------------------------------------------------------------
// YouTube search (the YouTube Data API advanced service; see README for how to turn it on)

/** Up to 5 YouTube videos for a search, as [{video, title, channel}]. Results are cached for 6 hours. */
function findVideos_(query) {
  var q = String(query || '').replace(/\s+/g, ' ').trim().slice(0, 200);
  if (!q) return [];
  var cache = CacheService.getScriptCache();
  var key = 'yt:' + sha_(q.toLowerCase()).slice(0, 32);
  var hit = cache.get(key);
  if (hit) return JSON.parse(hit);
  if (typeof YouTube === 'undefined') {
    fail_('Finding songs on YouTube is not set up yet, so please paste a YouTube link. ' +
          '(Host: turn on the YouTube Data API service in Apps Script, as described in the README.)');
  }
  var res;
  try {
    res = YouTube.Search.list('snippet', { q: q, type: 'video', maxResults: 5, videoEmbeddable: 'true' });
  } catch (err) {
    fail_('The YouTube search did not work right now, so please paste a YouTube link. (' +
          (err && err.message ? err.message : err) + ')');
  }
  var out = ((res && res.items) || []).map(function (it) {
    return { video: it.id && it.id.videoId, title: unescapeHtml_(it.snippet.title), channel: unescapeHtml_(it.snippet.channelTitle) };
  }).filter(function (v) { return v.video; });
  cache.put(key, JSON.stringify(out), 21600);
  return out;
}

/**
 * Run this from the Apps Script editor to check the YouTube search. The first run asks for
 * permission to use YouTube. The Execution log then shows the videos that a test search found.
 */
function checkYouTube() {
  var res = YouTube.Search.list('snippet', { q: 'Wham Last Christmas', type: 'video', maxResults: 3 });
  (res.items || []).forEach(function (it) {
    Logger.log(it.id.videoId + '  ' + unescapeHtml_(it.snippet.title) + '  (' + it.snippet.channelTitle + ')');
  });
  Logger.log('The YouTube search works.');
}

/** YouTube returns titles with HTML entities such as &amp; and &#39;. */
function unescapeHtml_(s) {
  return String(s || '').replace(/&(amp|lt|gt|quot|#39|#34);/g, function (m, e) {
    return { amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'", '#34': '"' }[e];
  });
}

/** Phases 1 and 3: the YouTube videos that match a title and artist, for the player to confirm. */
function find_(body) {
  var settings = settings_();
  requirePhase_(phaseOf_(settings), [1, 3], 'Looking up songs');
  var title = String(body.title || '').trim();
  var artist = String(body.artist || '').trim();
  if (!title || !artist) fail_('Fill in both the title and the artist.');
  return { ok: true, results: findVideos_(artist + ' ' + title) };
}

function requirePhase_(phase, allowed, what) {
  if (allowed.indexOf(phase) < 0) fail_(what + ' is closed right now (the contest is in phase ' + phase + ').');
}

function checkVideoUnused_(others, video, label) {
  others.forEach(function (s) {
    if (s.video === video || s.orig_video === video) {
      fail_((label || '') + 'That song is already in the contest, so please pick a different one. ' +
            '(If it is a different song, "Not this one" will show other videos.)');
    }
  });
}

// ---------------------------------------------------------------------------------------------
// Players and song order

/** A stable shuffle everyone sees the same way, set by shuffle_seed. Adds n (1, 2, ...). */
function ordered_(songs, settings) {
  var seed = String(settings.shuffle_seed || 'seed');
  var keyed = songs.map(function (s) { return { s: s, k: sha_(seed + '|' + s.id) }; });
  keyed.sort(function (a, b) { return a.k < b.k ? -1 : a.k > b.k ? 1 : 0; });
  return keyed.map(function (x, i) { x.s.n = i + 1; return x.s; });
}

/** A player's songs, in slot order. */
function songsOf_(songs, name) {
  var key = nameKey_(name);
  return songs.filter(function (s) { return s.name_key === key; })
    .sort(function (a, b) { return Number(a.slot) - Number(b.slot); });
}

function noSongsMessage_(name) {
  return 'No songs are entered under "' + String(name || '').trim() +
    '". Use the exact nickname you submitted with (the players are listed on the page).';
}

/** One entry per player: [{name, key, count}], sorted by name. */
function players_(songs) {
  var byKey = {};
  songs.forEach(function (s) {
    if (!byKey[s.name_key]) byKey[s.name_key] = { name: decode_(s.name), key: s.name_key, count: 0 };
    byKey[s.name_key].count++;
  });
  return Object.keys(byKey).map(function (k) { return byKey[k]; })
    .sort(function (a, b) { return a.name.toLowerCase() < b.name.toLowerCase() ? -1 : 1; });
}

function parseJson_(s, fallback) {
  try { return s ? JSON.parse(s) : fallback; } catch (e) { return fallback; }
}

function sortedNames_(rows) {
  return rows.map(function (r) { return decode_(r.name); })
    .sort(function (a, b) { return a.toLowerCase() < b.toLowerCase() ? -1 : 1; });
}

// ---------------------------------------------------------------------------------------------
// Actions

function publicState_() {
  var settings = settings_();
  var phase = phaseOf_(settings);
  var songs = ordered_(readTab_('Songs'), settings);
  var players = players_(songs);
  var out = {
    ok: true,
    phase: phase,
    phaseName: PHASES[phase - 1],
    title: String(settings.contest_title || '2026 Song Contest'),
    notice: String(settings.notice || ''),
    perPerson: perPerson_(settings),
    budget: intSetting_(settings, 'points_budget', 25, 1, 1000),
    maxPerSong: intSetting_(settings, 'max_per_song', 5, 1, 1000),
    spotifyUrl: String(settings.spotify_url || ''),
    youtubePlaylistUrl: String(settings.youtube_playlist_url || ''),
    songCount: songs.length
  };
  out.maxPerSong = Math.min(out.maxPerSong, out.budget);

  if (phase === 1) {
    out.submitters = players.map(function (p) { return { name: p.name, count: p.count }; });
    return out;
  }
  if (phase === 5) {
    var step = revealStep_(settings);
    out.revealStep = step;
    if (step === 0) {
      out.votersCount = readTab_('Votes').length;
      out.checkersCount = readTab_('Checks').length;
      return out;
    }
    var full = tally_(songs, players);
    if (step >= 4) {
      out.results = full;
      return out;
    }
    var partial = { voters: full.voters, checkers: full.checkers, guessing: full.guessing };
    if (step >= 2) partial.divisive = full.divisive.filter(function (d) { return d.rank <= 3; });
    if (step >= 3) {
      partial.players = full.players.map(function (p) {
        return { name: p.name, points: p.points, rank: p.rank };
      });
    }
    out.results = partial;
    return out;
  }

  out.players = players.map(function (p) { return p.name; });
  out.songs = songs.map(function (s) {
    var p = { id: s.id, n: s.n, title: s.title, artist: s.artist, url: s.url, video: s.video };
    if (phase === 3 && s.swapped_at) {
      p.swapped = true;
      p.orig = { title: s.orig_title, artist: s.orig_artist, url: s.orig_url, video: s.orig_video };
    }
    return p;
  });

  var checks = readTab_('Checks');
  if (phase === 2) out.checkedIn = sortedNames_(checks);
  if (phase === 3) {
    var fam = familiarity_(songs, checks);
    out.checkers = checks.length;
    out.songs.forEach(function (p) { p.known = fam[p.id]; });
  }
  if (phase === 4) out.voted = sortedNames_(readTab_('Votes'));
  return out;
}

/** How many players said they already knew each song, not counting its own submitter. */
function familiarity_(songs, checks) {
  var byId = {};
  songs.forEach(function (s) { byId[s.id] = { count: 0, names: [], key: s.name_key }; });
  checks.forEach(function (c) {
    parseJson_(c.known, []).forEach(function (id) {
      var f = byId[id];
      if (!f || f.key === c.name_key) return;
      f.count++;
      f.names.push(decode_(c.name));
    });
  });
  Object.keys(byId).forEach(function (id) { delete byId[id].key; });
  return byId;
}

function songOut_(s, phase, fam) {
  var o = {
    id: s.id, slot: Number(s.slot), title: s.title, artist: s.artist, url: s.url, video: s.video,
    swapped: !!s.swapped_at,
    orig: { title: s.orig_title, artist: s.orig_artist, url: s.orig_url, video: s.orig_video }
  };
  if (phase >= 2) o.n = s.n;
  if (fam) o.known = fam[s.id].count;
  return o;
}

/** A player's own songs, found by name. entry is null for a name with no songs. */
function lookup_(body) {
  var settings = settings_();
  var phase = phaseOf_(settings);
  var all = ordered_(readTab_('Songs'), settings);
  var mine = songsOf_(all, playerName_(body.name));
  if (!mine.length) return { ok: true, phase: phase, entry: null };
  var fam = phase === 3 ? familiarity_(all, readTab_('Checks')) : null;
  return {
    ok: true, phase: phase,
    entry: {
      name: decode_(mine[0].name),
      per: perPerson_(settings),
      songs: mine.map(function (s) { return songOut_(s, phase, fam); })
    }
  };
}

/**
 * Phase 1: submit (isNew) or change a player's songs. body.songs is a list of up to
 * songs_per_person {url, title, artist} (blank slots allowed: a player can add songs later, and
 * blanking a slot removes that song). body.newName fixes the spelling of the name.
 */
function saveEntry_(body, isNew) {
  var settings = settings_();
  requirePhase_(phaseOf_(settings), [1], isNew ? 'Submitting' : 'Changing songs');
  var per = perPerson_(settings);
  var name = playerName_(body.name);
  var all = readTab_('Songs');
  var mine = songsOf_(all, name);
  if (isNew && mine.length) {
    fail_('There are already songs under "' + name + '". If they are your songs, use "Change your songs" with this ' +
          'nickname. If not, someone else is using it, so add your last initial or choose another nickname.');
  }
  if (!isNew && !mine.length) fail_(noSongsMessage_(name));

  var finalName = name;
  if (!isNew && body.newName !== undefined && String(body.newName).trim()) {
    finalName = playerName_(body.newName);
    if (nameKey_(finalName) !== nameKey_(name) && songsOf_(all, finalName).length) {
      fail_('Someone else has already entered songs under the nickname "' + finalName + '". Choose a different one.');
    }
  }

  var given = Array.isArray(body.songs) ? body.songs : [];
  if (given.length > per) fail_('Each player can enter up to ' + per + ' songs.');
  var slots = [];
  for (var i = 0; i < per; i++) {
    var g = given[i];
    var blank = !g || !(String(g.url || '').trim() || String(g.title || '').trim() || String(g.artist || '').trim());
    slots.push(blank ? null : songFields_(g, per > 1 ? 'Song ' + (i + 1) + ': ' : ''));
  }
  var filled = slots.filter(Boolean);
  if (!filled.length) fail_('Add at least one song.');

  var mineIds = {};
  mine.forEach(function (s) { mineIds[s.id] = true; });
  var others = all.filter(function (s) { return !mineIds[s.id]; });
  var seen = {};
  slots.forEach(function (s, idx) {
    if (!s) return;
    var label = per > 1 ? 'Song ' + (idx + 1) + ': ' : '';
    if (seen[s.video]) fail_(label + 'You entered the same song twice.');
    seen[s.video] = true;
    checkVideoUnused_(others, s.video, label);
  });

  var now = new Date().toISOString();
  var key = nameKey_(finalName);
  var enc = encode_(finalName);
  var bySlot = {};
  mine.forEach(function (s) { bySlot[String(s.slot)] = s; });
  var toDelete = [];
  slots.forEach(function (s, idx) {
    var existing = bySlot[String(idx + 1)];
    if (s) {
      var row = existing || { id: newId_(), created: now, slot: idx + 1 };
      row.updated = now; row.name = enc; row.name_key = key; row.slot = idx + 1;
      row.orig_title = s.title; row.orig_artist = s.artist; row.orig_url = s.url; row.orig_video = s.video;
      row.title = s.title; row.artist = s.artist; row.url = s.url; row.video = s.video; row.swapped_at = '';
      writeRow_('Songs', row, existing ? existing._row : null);
    } else if (existing) {
      toDelete.push(existing._row);
    }
  });
  // Rows from slots beyond songs_per_person (if it was lowered) just keep the new name.
  mine.forEach(function (s) {
    if (Number(s.slot) > per && enc !== s.name) {
      s.name = enc; s.name_key = key; s.updated = now;
      writeRow_('Songs', s, s._row);
    }
  });
  toDelete.sort(function (a, b) { return b - a; }).forEach(function (r) { sheet_('Songs').deleteRow(r); });
  return { ok: true, name: finalName, count: filled.length, per: per };
}

/** Phase 3: swap one of your songs for another (the original link undoes the swap). */
function swap_(body) {
  var settings = settings_();
  var phase = phaseOf_(settings);
  requirePhase_(phase, [3], 'Swapping');
  var name = playerName_(body.name);
  var all = ordered_(readTab_('Songs'), settings);
  var mine = songsOf_(all, name);
  if (!mine.length) fail_(noSongsMessage_(name));
  var s = mine.filter(function (x) { return x.id === body.id; })[0];
  if (!s) fail_("That song isn't one of yours.");
  var song = songFields_(body, '');
  checkVideoUnused_(all.filter(function (o) { return o.id !== s.id; }), song.video, '');
  var now = new Date().toISOString();
  s.swapped_at = song.video === s.orig_video ? '' : now;
  s.title = song.title; s.artist = song.artist; s.url = song.url; s.video = song.video;
  s.updated = now;
  writeRow_('Songs', s, s._row);
  return { ok: true, song: songOut_(s, phase, null) };
}

/**
 * For tools/playlists.py: saves the links to the Spotify and YouTube Music playlists in the
 * Settings tab, so that the host doesn't have to paste them. The request must include the
 * host_key from the Settings tab.
 */
function setPlaylists_(body) {
  var settings = settings_();
  var key = String(settings.host_key || '');
  if (!key) fail_('The Settings tab has no host_key yet. Run setup() once from the Apps Script editor to add it.');
  if (String(body.hostKey || '') !== key) fail_('The host key is wrong. Copy host_key from the Settings tab again.');
  var saved = {};
  if (body.spotifyUrl !== undefined) {
    var sp = String(body.spotifyUrl || '').trim();
    if (sp && !/^https:\/\/open\.spotify\.com\/playlist\/[A-Za-z0-9]+/.test(sp)) fail_('That is not a link to a Spotify playlist.');
    setSetting_('spotify_url', sp);
    saved.spotifyUrl = sp;
  }
  if (body.youtubePlaylistUrl !== undefined) {
    var yp = String(body.youtubePlaylistUrl || '').trim();
    if (yp && !/^https:\/\/(music|www)\.youtube\.com\/playlist\?list=[\w-]+/.test(yp)) fail_('That is not a link to a YouTube playlist.');
    setSetting_('youtube_playlist_url', yp);
    saved.youtubePlaylistUrl = yp;
  }
  return { ok: true, saved: saved };
}

function upsert_(tab, key, obj) {
  var rows = readTab_(tab);
  for (var i = 0; i < rows.length; i++) {
    if (rows[i].name_key === key) { writeRow_(tab, obj, rows[i]._row); return true; }
  }
  writeRow_(tab, obj);
  return false;
}

/** Phase 2: saves the list of songs that a player already knew. Only players who submitted songs can take part. */
function check_(body) {
  var settings = settings_();
  requirePhase_(phaseOf_(settings), [2], 'The "songs we know" check');
  var name = playerName_(body.name);
  var songs = readTab_('Songs');
  var mine = songsOf_(songs, name);
  if (!mine.length) fail_(noSongsMessage_(name));
  name = decode_(mine[0].name); // the spelling they submitted with
  var ids = {};
  songs.forEach(function (s) { ids[s.id] = true; });
  var known = (Array.isArray(body.known) ? body.known : []).filter(function (id, i, arr) {
    return ids[id] && arr.indexOf(id) === i;
  });
  var key = nameKey_(name);
  var replaced = upsert_('Checks', key, {
    updated: new Date().toISOString(), name: encode_(name), name_key: key, known: JSON.stringify(known)
  });
  return { ok: true, replaced: replaced, count: known.length };
}

function vote_(body) {
  var settings = settings_();
  requirePhase_(phaseOf_(settings), [4], 'Voting');
  var budget = intSetting_(settings, 'points_budget', 25, 1, 1000);
  var maxPer = Math.min(budget, intSetting_(settings, 'max_per_song', 5, 1, 1000));
  var name = playerName_(body.name);
  var songs = readTab_('Songs');
  var mine = songsOf_(songs, name);
  if (!mine.length) fail_(noSongsMessage_(name));
  name = decode_(mine[0].name); // the spelling that they submitted with
  var ids = {};
  songs.forEach(function (s) { ids[s.id] = true; });
  var own = {};
  mine.forEach(function (s) { own[s.id] = true; });

  var points = {};
  var total = 0;
  var given = body.points && typeof body.points === 'object' ? body.points : {};
  Object.keys(given).forEach(function (id) {
    var n = Number(given[id]);
    if (!ids[id] || !n) return;
    if (n < 0 || Math.floor(n) !== n) fail_('Points must be whole numbers.');
    if (n > maxPer) fail_('You can give at most ' + maxPer + ' points to one song.');
    if (own[id]) fail_("You can't give points to your own songs.");
    points[id] = n;
    total += n;
  });
  if (total > budget) fail_('That is ' + total + ' points; you only have ' + budget + '.');
  if (total === 0) fail_('Give at least one song some points.');

  // Guesses of who picked each song are optional. They are stored as name keys, so a guess
  // matches the submitter however the name was typed. Guesses on a player's own songs, and
  // guesses of the player's own name, are dropped, because the player already knows the answer.
  var key = nameKey_(name);
  var playerKeys = {};
  players_(songs).forEach(function (p) { playerKeys[p.key] = true; });
  var guesses = {};
  var guessed = body.guesses && typeof body.guesses === 'object' ? body.guesses : {};
  Object.keys(guessed).forEach(function (id) {
    var g = String(guessed[id] || '').trim();
    if (!ids[id] || !g || own[id]) return;
    var k = nameKey_(g);
    if (!playerKeys[k]) fail_('"' + g + '" is not one of the players.');
    if (k !== key) guesses[id] = k;
  });

  var replaced = upsert_('Votes', key, {
    updated: new Date().toISOString(), name: encode_(name), name_key: key,
    ballot: encode_(JSON.stringify({ points: points, guesses: guesses }))
  });
  return { ok: true, replaced: replaced, total: total, guessed: Object.keys(guesses).length };
}

// ---------------------------------------------------------------------------------------------
// Reveal

/**
 * Ranked songs, player totals and the guessing scores. Points a voter gave their own song (after a
 * rename) don't count, and neither do guesses on their own songs.
 */
function tally_(songs, players) {
  var checks = readTab_('Checks');
  var fam = familiarity_(songs, checks);
  var nameOf = {};
  players.forEach(function (p) { nameOf[p.key] = p.name; });
  var ballots = readTab_('Votes').map(function (v) {
    var b = parseJson_(decode_(v.ballot), { points: {} });
    return { name: decode_(v.name), key: v.name_key, points: b.points || {}, guesses: b.guesses || {} };
  });

  var rows = songs.map(function (s) {
    var pts = 0, voters = 0, dropped = 0;
    var otherVotes = [];
    var supporters = [];
    var guesses = [], rightBy = [], counts = {};
    ballots.forEach(function (b) {
      var p = Number(b.points[s.id] || 0);
      if (b.key !== s.name_key) otherVotes.push(p);
      if (p > 0) {
        if (b.key === s.name_key) dropped += p;
        else { pts += p; voters++; supporters.push({ name: b.name, points: p }); }
      }
      var g = b.guesses[s.id];
      if (g && nameOf[g] && b.key !== s.name_key) {
        guesses.push({ by: b.name, guess: nameOf[g] });
        counts[g] = (counts[g] || 0) + 1;
        if (g === s.name_key) rightBy.push(b.name);
      }
    });
    supporters.sort(function (a, b) { return b.points - a.points || (a.name < b.name ? -1 : 1); });
    var divisiveness = 0;
    if (otherVotes.length) {
      var mean = otherVotes.reduce(function (a, x) { return a + x; }, 0) / otherVotes.length;
      var variance = otherVotes.reduce(function (a, x) { var d = x - mean; return a + d * d; }, 0) / otherVotes.length;
      divisiveness = Math.round(Math.sqrt(variance) * 100) / 100;
    }
    otherVotes.sort(function (a, b) { return b - a; });
    var top = null;
    Object.keys(counts).forEach(function (k) {
      if (!top || counts[k] > top.count) top = { name: nameOf[k], count: counts[k], right: k === s.name_key };
    });
    return {
      id: s.id, n: s.n, key: s.name_key,
      title: s.title, artist: s.artist, url: s.url, video: s.video,
      swapped: !!s.swapped_at,
      orig: { title: s.orig_title, artist: s.orig_artist, url: s.orig_url, video: s.orig_video },
      submitter: decode_(s.name),
      points: pts, voters: voters, selfPointsDropped: dropped,
      supporters: supporters,
      divisiveness: divisiveness, votes: otherVotes,
      known: fam[s.id].count, knownBy: fam[s.id].names,
      guessers: guesses.length, guessedRight: rightBy.length, guessedRightBy: rightBy.sort(),
      topGuess: top, guesses: guesses
    };
  });

  // Each voter's guessing score: how many of the other players' songs they matched to the right person.
  var guessing = ballots.map(function (b) {
    var made = 0, right = 0, possible = 0;
    songs.forEach(function (s) {
      if (s.name_key === b.key) return;
      possible++;
      var g = b.guesses[s.id];
      if (g && nameOf[g]) { made++; if (g === s.name_key) right++; }
    });
    return { name: b.name, right: right, made: made, possible: possible };
  }).filter(function (g) { return g.made > 0; });
  guessing.sort(function (a, b) { return b.right - a.right || (a.name < b.name ? -1 : 1); });
  guessing.forEach(function (g) {
    g.rank = 1 + guessing.filter(function (o) { return o.right > g.right; }).length;
  });
  rows.sort(function (a, b) { return b.points - a.points || b.voters - a.voters || a.n - b.n; });
  rows.forEach(function (r) {
    r.rank = 1 + rows.filter(function (o) { return o.points > r.points; }).length;
  });

  var totals = players.map(function (p) {
    var theirs = rows.filter(function (r) { return r.key === p.key; });
    return {
      name: p.name,
      points: theirs.reduce(function (a, r) { return a + r.points; }, 0),
      songs: theirs.map(function (r) { return { title: r.title, points: r.points, rank: r.rank }; })
    };
  });
  totals.sort(function (a, b) { return b.points - a.points || (a.name < b.name ? -1 : 1); });
  totals.forEach(function (t) {
    t.rank = 1 + totals.filter(function (o) { return o.points > t.points; }).length;
  });
  var divisive = rows.filter(function (r) { return r.divisiveness > 0; }).map(function (r) {
    return {
      id: r.id, title: r.title, artist: r.artist, submitter: r.submitter,
      points: r.points, voters: r.voters, divisiveness: r.divisiveness, votes: r.votes
    };
  });
  divisive.sort(function (a, b) {
    return b.divisiveness - a.divisiveness || b.points - a.points || (a.title < b.title ? -1 : 1);
  });
  divisive.forEach(function (d) {
    d.rank = 1 + divisive.filter(function (o) { return o.divisiveness > d.divisiveness; }).length;
  });

  rows.forEach(function (r) { delete r.key; });

  return {
    songs: rows,
    players: totals,
    divisive: divisive,
    guessing: guessing,
    voters: ballots.map(function (b) { return b.name; }).sort(),
    checkers: checks.length
  };
}
