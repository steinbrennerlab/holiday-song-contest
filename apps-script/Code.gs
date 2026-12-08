/**
 * 2026 Song Contest: the backend, which runs as a Google Apps Script web app.
 *
 * To set it up, paste this file into a Google Sheet under Extensions > Apps Script, add
 * SPOTIFY_CLIENT_ID and SPOTIFY_CLIENT_SECRET in Project Settings > Script Properties, and
 * choose Deploy > New deployment > Web app (Execute as: Me, Who has access: Anyone). The script
 * creates the tabs below the first time that the site loads. The README has the full steps.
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
          'title', 'artist', 'url', 'video', 'swapped_at',
          'orig_image', 'image'],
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
    ['shuffle_seed', randomToken_(10), 'Sets the shuffled song order. Change it to reshuffle for everyone.'],
    ['host_key', randomToken_(16), 'A secret that tools/playlists.py uses to save the playlist link above. ' +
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

function UserError(message) {
  this.name = 'UserError';
  this.message = String(message || '');
  this.userError = true;
}
UserError.prototype = Object.create(Error.prototype);
UserError.prototype.constructor = UserError;
UserError.prototype.toString = function () { return this.message; };

function fail_(message) { throw new UserError(message); }

function handle_(action, body) {
  var writes = {
    submit: function (b) { return saveEntry_(b, true); },
    edit: function (b) { return saveEntry_(b, false); },
    swap: swap_, check: check_, vote: vote_, setPlaylists: setPlaylists_
  };
  var reads = { state: publicState_, lookup: lookup_, find: find_, track: trackInfo_ };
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
    // If existing headers are an exact prefix of want (e.g. new columns appended at the end),
    // add the new headers in place without disturbing existing rows.
    var nonEmpty = headers.slice();
    while (nonEmpty.length && nonEmpty[nonEmpty.length - 1] === '') nonEmpty.pop();
    if (nonEmpty.length > 0 && nonEmpty.length < want.length &&
        want.slice(0, nonEmpty.length).join('|') === nonEmpty.join('|')) {
      sh.getRange(1, 1, 1, want.length).setValues([want]);
      sh.getRange(1, 1, 1, want.length).setFontWeight('bold');
      headers = want.slice();
    } else {
      // The tab has column names from an incompatible older version. If empty, replace them.
      if (hasData) fail_('The "' + name + '" tab has columns from an older version. Run resetContest() in the Apps Script editor.');
      var width = Math.max(headers.length, want.length);
      var row = want.slice();
      while (row.length < width) row.push('');
      sh.getRange(1, 1, 1, width).setValues([row]);
      return [];
    }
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

/** Pulls the 22-character Spotify track id out of any common Spotify track link or URI. */
function trackId_(url) {
  var s = String(url || '').trim();
  if (/^[A-Za-z0-9]{22}$/.test(s)) return s;
  var m = s.match(/(?:open\.spotify\.com\/(?:intl-[a-z-]+\/)?track\/|spotify:track:)([A-Za-z0-9]{22})/i);
  return m ? m[1] : '';
}

/** Like trackId_, but also follows spotify.link / spoti.fi short mobile share redirects. */
function resolveSpotifyUrl_(url) {
  var s = String(url || '').trim();
  var id = trackId_(s);
  if (id) return id;
  if (/^https?:\/\/(spotify\.link|spoti\.fi)\/\S+/i.test(s) && typeof UrlFetchApp !== 'undefined') {
    var cur = s;
    for (var hop = 0; hop < 3; hop++) {
      try {
        var res = UrlFetchApp.fetch(cur, { followRedirects: false, muteHttpExceptions: true });
        var hdrs = res.getHeaders() || {};
        var loc = hdrs.Location || hdrs.location || '';
        if (!loc) break;
        id = trackId_(loc);
        if (id) return id;
        if (!/^https?:\/\//i.test(loc)) break;
        cur = loc;
      } catch (e) { break; }
    }
  }
  return '';
}

function safeImageUrl_(url) {
  var s = String(url || '').trim();
  return /^https:\/\/[a-z0-9.-]+\.(scdn\.co|spotifycdn\.com)\//i.test(s) ? s : '';
}

/**
 * Checks one song and decides its Spotify track. The track comes from, in order: body.track
 * (the match that the player confirmed on the page), body.url (a Spotify link they pasted), or
 * a Spotify search for the title and artist. label is "" or a prefix such as "Song 2: ".
 */
function songFields_(body, label) {
  label = label || '';
  var title = String(body.title || '').replace(/\s+/g, ' ').trim();
  var artist = String(body.artist || '').replace(/\s+/g, ' ').trim();
  if (!title) fail_(label + 'Please fill in the song title.');
  if (!artist) fail_(label + 'Please fill in the artist.');
  if (title.length > LIMITS.title) fail_(label + 'The title is too long (max ' + LIMITS.title + ' characters).');
  if (artist.length > LIMITS.artist) fail_(label + 'The artist is too long (max ' + LIMITS.artist + ' characters).');

  var track = '';
  var image = safeImageUrl_(body.image);
  if (/^[A-Za-z0-9]{22}$/.test(String(body.track || ''))) {
    track = String(body.track);
  } else if (String(body.url || '').trim()) {
    track = resolveSpotifyUrl_(body.url);
    if (!track) fail_(label + "That doesn't look like a Spotify track link. Copy the link to the song in Spotify.");
  } else {
    var hits = findTracks_(artist + ' ' + title);
    if (!hits.length) {
      fail_(label + 'We could not find this song on Spotify. Check the title and artist, or paste a Spotify link.');
    }
    track = hits[0].track;
    image = hits[0].image || image;
  }
  if (track && !image) {
    try {
      var info = getTrack_(track);
      if (info && info.image) image = info.image;
    } catch (e) { /* allow saving pasted links even if Spotify API is momentarily unavailable */ }
  }
  return { title: title, artist: artist, url: 'https://open.spotify.com/track/' + track, track: track, image: image };
}

// ---------------------------------------------------------------------------------------------
// Spotify search (Client Credentials flow; SPOTIFY_CLIENT_ID and SPOTIFY_CLIENT_SECRET live in
// Apps Script Project Settings > Script Properties)

function spotifyToken_() {
  var cache = CacheService.getScriptCache();
  var cached = cache.get('sp:token');
  if (cached) return cached;
  var props = PropertiesService.getScriptProperties();
  var id = String(props.getProperty('SPOTIFY_CLIENT_ID') || '').trim();
  var secret = String(props.getProperty('SPOTIFY_CLIENT_SECRET') || '').trim();
  if (!id || !secret) {
    fail_('Finding songs on Spotify is not set up yet, so please paste a Spotify link. ' +
          '(Host: add SPOTIFY_CLIENT_ID and SPOTIFY_CLIENT_SECRET in Apps Script Project Settings > Script Properties.)');
  }
  var auth = Utilities.base64Encode(id + ':' + secret, Utilities.Charset.UTF_8);
  var res;
  try {
    res = UrlFetchApp.fetch('https://accounts.spotify.com/api/token', {
      method: 'post',
      headers: { Authorization: 'Basic ' + auth },
      payload: { grant_type: 'client_credentials' },
      muteHttpExceptions: true
    });
  } catch (err) {
    fail_('The Spotify search did not work right now, so please paste a Spotify link. (' +
          (err && err.message ? err.message : err) + ')');
  }
  var code = res.getResponseCode();
  var data = parseJson_(res.getContentText(), {});
  if (code !== 200 || !data.access_token) {
    var desc = data.error_description || data.error || ('HTTP ' + code);
    fail_('The Spotify search did not work right now, so please paste a Spotify link. (' + desc + ')');
  }
  var ttl = Math.max(60, Math.min(3000, Number(data.expires_in || 3600) - 300));
  cache.put('sp:token', data.access_token, ttl);
  return data.access_token;
}

function spotifyGet_(path) {
  var token = spotifyToken_();
  var opts = { method: 'get', headers: { Authorization: 'Bearer ' + token }, muteHttpExceptions: true };
  var res;
  try {
    res = UrlFetchApp.fetch('https://api.spotify.com/v1' + path, opts);
  } catch (err) {
    fail_('The Spotify search did not work right now, so please paste a Spotify link. (' +
          (err && err.message ? err.message : err) + ')');
  }
  var code = res.getResponseCode();
  if (code === 401) {
    CacheService.getScriptCache().remove('sp:token');
    opts.headers.Authorization = 'Bearer ' + spotifyToken_();
    res = UrlFetchApp.fetch('https://api.spotify.com/v1' + path, opts);
    code = res.getResponseCode();
  }
  if (code === 404) return null;
  var data = parseJson_(res.getContentText(), {});
  if (code !== 200) {
    var msg = (data.error && data.error.message) || ('HTTP ' + code);
    fail_('The Spotify search did not work right now, so please paste a Spotify link. (' + msg + ')');
  }
  return data;
}

function formatSpotifyTrack_(it) {
  if (!it || !it.id) return null;
  var artists = (it.artists || []).map(function (a) { return a && a.name; }).filter(Boolean).join(', ');
  var imgs = (it.album && it.album.images) || [];
  var image = '';
  for (var i = 0; i < imgs.length; i++) {
    if (imgs[i].url && imgs[i].width && imgs[i].width <= 350 && imgs[i].width >= 150) { image = imgs[i].url; break; }
  }
  if (!image && imgs.length) image = imgs[imgs.length > 1 ? 1 : 0].url || '';
  return {
    track: it.id,
    title: String(it.name || ''),
    artist: artists,
    album: String((it.album && it.album.name) || ''),
    image: image,
    url: 'https://open.spotify.com/track/' + it.id
  };
}

/** Up to 5 Spotify tracks for a search, as [{track, title, artist, album, image, url}]. Cached 6 hours. */
function findTracks_(query) {
  var q = String(query || '').replace(/\s+/g, ' ').trim().slice(0, 200);
  if (!q) return [];
  var cache = CacheService.getScriptCache();
  var key = 'sp:q:' + sha_(q.toLowerCase()).slice(0, 32);
  var hit = cache.get(key);
  if (hit) return JSON.parse(hit);
  var res = spotifyGet_('/search?q=' + encodeURIComponent(q) + '&type=track&limit=5');
  var items = (res && res.tracks && res.tracks.items) || [];
  var out = items.map(formatSpotifyTrack_).filter(Boolean);
  cache.put(key, JSON.stringify(out), 21600);
  return out;
}

/** Metadata for one Spotify track id, cached 6 hours. Returns null if not found. */
function getTrack_(id) {
  if (!/^[A-Za-z0-9]{22}$/.test(String(id || ''))) return null;
  var cache = CacheService.getScriptCache();
  var key = 'sp:t:' + id;
  var hit = cache.get(key);
  if (hit) return JSON.parse(hit);
  var res = spotifyGet_('/tracks/' + encodeURIComponent(id));
  var out = formatSpotifyTrack_(res);
  if (out) cache.put(key, JSON.stringify(out), 21600);
  return out;
}

/**
 * Run this from the Apps Script editor to grant UrlFetchApp permission and verify your
 * SPOTIFY_CLIENT_ID / SPOTIFY_CLIENT_SECRET Script Properties.
 */
function checkSpotify() {
  var hits = findTracks_('Wham Last Christmas');
  hits.slice(0, 3).forEach(function (t) {
    Logger.log(t.track + '  ' + t.title + ' — ' + t.artist + ' (' + t.album + ')');
  });
  Logger.log('The Spotify search works.');
}

/** Phases 1 and 3: Spotify tracks matching a title and artist, for the player to confirm. */
function find_(body) {
  var settings = settings_();
  requirePhase_(phaseOf_(settings), [1, 3], 'Looking up songs');
  var title = String(body.title || '').trim();
  var artist = String(body.artist || '').trim();
  if (!title || !artist) fail_('Fill in both the title and the artist.');
  return { ok: true, results: findTracks_(artist + ' ' + title) };
}

/** Phases 1 and 3: metadata for a pasted Spotify link (also resolves spotify.link short URLs). */
function trackInfo_(body) {
  var settings = settings_();
  requirePhase_(phaseOf_(settings), [1, 3], 'Looking up songs');
  var id = resolveSpotifyUrl_(body.url || body.track || '');
  if (!id) fail_("That doesn't look like a Spotify track link. Copy the link to the song in Spotify.");
  var info = null;
  try { info = getTrack_(id); } catch (e) { /* fall back to bare id */ }
  return { ok: true, track: id, result: info };
}

function requirePhase_(phase, allowed, what) {
  if (allowed.indexOf(phase) < 0) fail_(what + ' is closed right now (the contest is in phase ' + phase + ').');
}

function checkTrackUnused_(others, track, label) {
  if (!track) return;
  others.forEach(function (s) {
    if (trackId_(s.video) === track || trackId_(s.orig_video) === track) {
      fail_((label || '') + 'That song is already in the contest, so please pick a different one. ' +
            '(If it is a different song, "Not this one" will show other tracks.)');
    }
  });
}

// ---------------------------------------------------------------------------------------------
// One-time spoiler-free migration of existing YouTube rows in the Songs tab to Spotify

function normSongText_(s) {
  return String(s || '')
    .replace(/\s*[(\[][^)\]]*[)\]]/g, '')
    .replace(/\s+[-–—]\s+(remaster|live|radio|single|edit|version|feat|bonus).*$/i, '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '');
}

function matchSpotifyCandidate_(title, artist, candidates) {
  var t = normSongText_(title);
  var a = normSongText_(artist);
  if (!candidates || !candidates.length) return { status: 'no_match', pick: null };

  function titleMatches(cand) {
    var ct = normSongText_(cand.title);
    return !!(t && ct && (ct === t || ct.indexOf(t) === 0 || t.indexOf(ct) === 0));
  }
  function artistMatches(cand) {
    if (!a) return false;
    var parts = String(cand.artist || '').split(',').map(normSongText_).filter(Boolean);
    var full = normSongText_(cand.artist);
    return (full && (full.indexOf(a) >= 0 || a.indexOf(full) >= 0)) ||
      parts.some(function (ca) { return ca.indexOf(a) >= 0 || a.indexOf(ca) >= 0; });
  }

  for (var i = 0; i < candidates.length; i++) {
    if (titleMatches(candidates[i]) && artistMatches(candidates[i])) {
      return { status: 'exact', pick: candidates[i] };
    }
  }
  for (var j = 0; j < candidates.length; j++) {
    if (titleMatches(candidates[j]) || artistMatches(candidates[j])) {
      return { status: 'loose', pick: candidates[j] };
    }
  }
  return { status: 'no_match', pick: null };
}

function lookupSpotifyForMigration_(title, artist) {
  var hits = findTracks_(artist + ' ' + title);
  var res = matchSpotifyCandidate_(title, artist, hits);
  if (res.status !== 'exact') {
    var structured = findTracks_('track:' + title + ' artist:' + artist);
    var res2 = matchSpotifyCandidate_(title, artist, structured);
    if (res2.status === 'exact' || (res.status === 'no_match' && res2.status === 'loose')) {
      res = res2;
    }
  }
  return res;
}

/**
 * One-time, idempotent, spoiler-free migration of existing YouTube submissions in the Songs tab
 * to Spotify. Run from the Apps Script editor (signed in as the Sheet owner).
 *
 * - First creates a timestamped backup copy of the Songs tab.
 * - Preserves every song's id, player, slot, title, artist, and shuffle order.
 * - Never logs song titles, artists, or track URLs; only logs summary counts and, for any loose
 *   or missing match, the player's nickname and slot number so the host can ask them to verify.
 */
function migrateToSpotify() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sh = sheet_('Songs');
  var stamp = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd HHmm');
  var backupName = 'Songs backup ' + stamp;
  if (!ss.getSheetByName(backupName)) {
    var copy = sh.copyTo(ss);
    copy.setName(backupName);
  }
  var rows = readTab_('Songs'); // also appends orig_image & image headers if missing
  var counts = { exact: 0, loose: 0, no_match: 0, skipped: 0 };
  var followUp = [];

  rows.forEach(function (r) {
    var nick = decode_(r.name);
    var existingTrack = trackId_(r.video);
    if (existingTrack) {
      if (!r.image) {
        try {
          var info = getTrack_(existingTrack);
          if (info && info.image) {
            r.image = info.image;
            if (!r.swapped_at) r.orig_image = info.image;
            writeRow_('Songs', r, r._row);
          }
        } catch (e) { /* keep existing */ }
      }
      counts.skipped++;
      return;
    }

    var m = lookupSpotifyForMigration_(r.title, r.artist);
    if (m.pick) {
      r.video = m.pick.track;
      r.url = m.pick.url;
      r.image = m.pick.image || '';
      if (!r.swapped_at) {
        r.orig_video = m.pick.track;
        r.orig_url = m.pick.url;
        r.orig_image = m.pick.image || '';
      }
    } else {
      // Preserve title & artist, clear old YouTube values (backup tab retains them).
      r.video = '';
      r.url = '';
      r.image = '';
      if (!r.swapped_at) {
        r.orig_video = '';
        r.orig_url = '';
        r.orig_image = '';
      }
    }

    if (r.swapped_at && !trackId_(r.orig_video) && (r.orig_title || r.orig_artist)) {
      var om = lookupSpotifyForMigration_(r.orig_title, r.orig_artist);
      if (om.pick) {
        r.orig_video = om.pick.track;
        r.orig_url = om.pick.url;
        r.orig_image = om.pick.image || '';
      } else {
        r.orig_video = '';
        r.orig_url = '';
        r.orig_image = '';
      }
    }

    writeRow_('Songs', r, r._row);
    counts[m.status]++;
    if (m.status !== 'exact') {
      var reason = m.status === 'loose' ? 'loose match' : 'no match';
      followUp.push(nick + ', slot ' + r.slot + ' (' + reason + ')');
    }
    if (typeof Utilities !== 'undefined' && Utilities.sleep) Utilities.sleep(150);
  });

  var lines = [
    'Backup tab: ' + backupName,
    'Spotify migration complete (' + rows.length + ' songs checked):',
    '  - Exact match: ' + counts.exact,
    '  - Loose match (saved; ask player to verify): ' + counts.loose,
    '  - No match (title/artist preserved; needs player pick): ' + counts.no_match,
    '  - Already on Spotify (skipped): ' + counts.skipped
  ];
  if (followUp.length) {
    lines.push('Players to check in with (nickname & slot only — no spoilers):');
    followUp.forEach(function (item) { lines.push('  - ' + item); });
  } else {
    lines.push('Every song matched cleanly on Spotify!');
  }
  var summary = lines.join('\n');
  if (typeof Logger !== 'undefined' && Logger.log) Logger.log(summary);
  return { backup: backupName, total: rows.length, counts: counts, followUp: followUp };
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
    var tr = trackId_(s.video);
    var p = {
      id: s.id, n: s.n, title: s.title, artist: s.artist,
      url: tr ? 'https://open.spotify.com/track/' + tr : '',
      track: tr,
      image: String(s.image || '')
    };
    if (phase === 3 && s.swapped_at) {
      var otr = trackId_(s.orig_video);
      p.swapped = true;
      p.orig = {
        title: s.orig_title, artist: s.orig_artist,
        url: otr ? 'https://open.spotify.com/track/' + otr : '',
        track: otr,
        image: String(s.orig_image || '')
      };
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
  var tr = trackId_(s.video);
  var otr = trackId_(s.orig_video);
  var o = {
    id: s.id, slot: Number(s.slot), title: s.title, artist: s.artist,
    url: tr ? 'https://open.spotify.com/track/' + tr : '',
    track: tr,
    image: String(s.image || ''),
    swapped: !!s.swapped_at,
    orig: {
      title: s.orig_title, artist: s.orig_artist,
      url: otr ? 'https://open.spotify.com/track/' + otr : '',
      track: otr,
      image: String(s.orig_image || '')
    }
  };
  if (phase >= 2) o.n = s.n;
  if (fam) o.known = fam[s.id].count;
  return o;
}

/** A player's own songs, found by name (plus their saved checks in phase 2 and ballot in phase 4). */
function lookup_(body) {
  var settings = settings_();
  var phase = phaseOf_(settings);
  var all = ordered_(readTab_('Songs'), settings);
  var mine = songsOf_(all, playerName_(body.name));
  if (!mine.length) return { ok: true, phase: phase, entry: null };
  var fam = phase === 3 ? familiarity_(all, readTab_('Checks')) : null;
  var entry = {
    name: decode_(mine[0].name),
    per: perPerson_(settings),
    songs: mine.map(function (s) { return songOut_(s, phase, fam); })
  };
  if (phase === 2) {
    var checkRow = readTab_('Checks').filter(function (c) { return c.name_key === mine[0].name_key; })[0];
    entry.known = checkRow ? parseJson_(checkRow.known, []) : null;
  }
  if (phase === 4) {
    var voteRow = readTab_('Votes').filter(function (v) { return v.name_key === mine[0].name_key; })[0];
    if (voteRow) {
      var b = parseJson_(decode_(voteRow.ballot), { points: {}, guesses: {} });
      var nameOf = {};
      players_(all).forEach(function (p) { nameOf[p.key] = p.name; });
      var guesses = {};
      Object.keys(b.guesses || {}).forEach(function (id) {
        var n = nameOf[b.guesses[id]];
        if (n) guesses[id] = n;
      });
      entry.ballot = { points: b.points || {}, guesses: guesses };
    } else {
      entry.ballot = null;
    }
  }
  return { ok: true, phase: phase, entry: entry };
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
    if (seen[s.track]) fail_(label + 'You entered the same song twice.');
    seen[s.track] = true;
    checkTrackUnused_(others, s.track, label);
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
      row.orig_title = s.title; row.orig_artist = s.artist; row.orig_url = s.url; row.orig_video = s.track; row.orig_image = s.image;
      row.title = s.title; row.artist = s.artist; row.url = s.url; row.video = s.track; row.image = s.image; row.swapped_at = '';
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
  checkTrackUnused_(all.filter(function (o) { return o.id !== s.id; }), song.track, '');
  var now = new Date().toISOString();
  s.swapped_at = song.track === trackId_(s.orig_video) ? '' : now;
  s.title = song.title; s.artist = song.artist; s.url = song.url; s.video = song.track; s.image = song.image;
  s.updated = now;
  writeRow_('Songs', s, s._row);
  return { ok: true, song: songOut_(s, phase, null) };
}

/**
 * For tools/playlists.py: saves the link to the Spotify playlist in the Settings tab, so that
 * the host doesn't have to paste it. The request must include the host_key from the Settings tab.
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
    var tr = trackId_(s.video);
    var otr = trackId_(s.orig_video);
    return {
      id: s.id, n: s.n, key: s.name_key,
      title: s.title, artist: s.artist,
      url: tr ? 'https://open.spotify.com/track/' + tr : '',
      track: tr,
      image: String(s.image || ''),
      swapped: !!s.swapped_at,
      orig: {
        title: s.orig_title, artist: s.orig_artist,
        url: otr ? 'https://open.spotify.com/track/' + otr : '',
        track: otr,
        image: String(s.orig_image || '')
      },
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
