// A small in-memory stand-in for the Apps Script services Code.gs uses, so the real backend
// code runs under Node for tests (tests/backend.test.js) and local preview (tools/dev-server.js).
// It copies two Sheets behaviours that matter here: text starting with "=" would turn into a
// formula (stored as "#FORMULA!" so tests catch it), and a leading apostrophe is swallowed.
'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

class FakeRange {
  constructor(sheet, row, col, nr, nc) { Object.assign(this, { sheet, row, col, nr, nc }); }
  getValues() {
    const out = [];
    for (let r = 0; r < this.nr; r++) {
      const src = this.sheet.rows[this.row - 1 + r] || [];
      const line = [];
      for (let c = 0; c < this.nc; c++) line.push(src[this.col - 1 + c] ?? '');
      out.push(line);
    }
    return out;
  }
  setValues(values) {
    values.forEach((line, r) => line.forEach((v, c) => this.sheet.put(this.row + r, this.col + c, v)));
    return this;
  }
  setValue(v) { this.sheet.put(this.row, this.col, v); return this; }
  setNumberFormat() { return this; }
  setFontWeight() { return this; }
}

class FakeSheet {
  constructor(name, rows) { this.name = name; this.rows = rows || []; this.frozen = 0; }
  getName() { return this.name; }
  setName(n) { this.name = n; return this; }
  copyTo(ss) {
    const copy = new FakeSheet(`Copy of ${this.name}`, this.rows.map((r) => r.slice()));
    copy.frozen = this.frozen;
    ss.sheets.push(copy);
    return copy;
  }
  put(row, col, v) {
    while (this.rows.length < row) this.rows.push([]);
    const line = this.rows[row - 1];
    while (line.length < col) line.push('');
    if (typeof v === 'string' && /^[=]/.test(v)) v = '#FORMULA!';
    else if (typeof v === 'string' && v.charAt(0) === "'") v = v.slice(1);
    else if (v instanceof Date) v = v.toISOString();
    line[col - 1] = v;
  }
  width() { return Math.max(0, ...this.rows.map((r) => r.length)); }
  getLastRow() { return this.rows.length; }
  getMaxRows() { return Math.max(1000, this.rows.length); }
  insertRowsAfter() { return this; }
  deleteRow(row) { this.rows.splice(row - 1, 1); return this; }
  getDataRange() { return new FakeRange(this, 1, 1, this.rows.length, this.width()); }
  getRange(row, col, nr = 1, nc = 1) { return new FakeRange(this, row, col, nr, nc); }
  appendRow(values) {
    const row = this.rows.length + 1;
    values.forEach((v, c) => this.put(row, c + 1, v));
    return this;
  }
  setFrozenRows(n) { this.frozen = n; return this; }
}

class FakeSpreadsheet {
  constructor(data) {
    this.sheets = Object.entries(data || {}).map(([name, rows]) => new FakeSheet(name, rows));
  }
  getSheetByName(name) { return this.sheets.find((s) => s.name === name) || null; }
  insertSheet(name) { const s = new FakeSheet(name); this.sheets.push(s); return s; }
  getSheets() { return this.sheets; }
  deleteSheet(s) { this.sheets = this.sheets.filter((x) => x !== s); }
  toJSON() { return Object.fromEntries(this.sheets.map((s) => [s.name, s.rows])); }
}

/** Deterministic 22-character alphanumeric Spotify-style id from any string. */
function fakeTrackId(seed) {
  const hex = crypto.createHash('sha256').update(String(seed).toLowerCase()).digest('hex');
  return hex.slice(0, 22);
}

/**
 * The default Spotify search for tests: a made-up but stable 22-char track id for each search.
 * tools/dev-server.js passes a real Spotify search instead when credentials are available.
 */
function fakeSearch(q) {
  const id = fakeTrackId(q);
  return [{
    track: id,
    title: q,
    artist: 'Test Artist',
    album: 'Test Album',
    image: `https://i.scdn.co/image/${id}`,
  }];
}

function toSpotifyItem(r) {
  if (!r) return null;
  const artists = Array.isArray(r.artists)
    ? r.artists.map((a) => (typeof a === 'string' ? { name: a } : a))
    : String(r.artist || 'Test Artist').split(',').map((name) => ({ name: name.trim() })).filter((a) => a.name);
  return {
    id: r.track || r.id,
    name: r.title || r.name || '',
    artists,
    album: {
      name: r.album || '',
      images: r.image ? [{ url: r.image, width: 300, height: 300 }] : [],
    },
  };
}

function makeResponse(code, body, headers = {}) {
  const text = typeof body === 'string' ? body : JSON.stringify(body);
  return {
    getResponseCode: () => code,
    getContentText: () => text,
    getHeaders: () => headers,
  };
}

function makeGlobals(ss, options) {
  const toSigned = (buf) => Array.from(buf, (b) => (b > 127 ? b - 256 : b));
  const cache = new Map();
  const logs = [];
  const props = new Map(Object.entries(options.props || {
    SPOTIFY_CLIENT_ID: 'test-client-id',
    SPOTIFY_CLIENT_SECRET: 'test-client-secret',
  }));
  const search = options.search || fakeSearch;
  const trackLookup = options.trackLookup || ((id) => ({
    track: id,
    title: `Track ${id.slice(0, 6)}`,
    artist: 'Test Artist',
    album: 'Test Album',
    image: `https://i.scdn.co/image/${id}`,
  }));
  const redirects = options.redirects || {};

  return {
    logs,
    globals: {
      SpreadsheetApp: { getActiveSpreadsheet: () => ss },
      PropertiesService: {
        getScriptProperties: () => ({
          getProperty: (k) => (props.has(k) ? props.get(k) : null),
          setProperty: (k, v) => { props.set(k, String(v)); },
        }),
      },
      CacheService: {
        getScriptCache: () => ({
          get: (k) => cache.get(k) || null,
          put: (k, v) => { cache.set(k, v); },
          remove: (k) => { cache.delete(k); },
        }),
      },
      UrlFetchApp: {
        fetch: (url) => {
          if (redirects[url]) return makeResponse(302, '', { Location: redirects[url] });
          if (url === 'https://accounts.spotify.com/api/token') {
            return makeResponse(200, { access_token: 'fake-spotify-token', expires_in: 3600 });
          }
          if (url.startsWith('https://api.spotify.com/v1/search?')) {
            const parsed = new URL(url);
            const q = parsed.searchParams.get('q') || '';
            const items = (search(q) || []).map(toSpotifyItem).filter(Boolean);
            return makeResponse(200, { tracks: { items } });
          }
          const trackMatch = url.match(/^https:\/\/api\.spotify\.com\/v1\/tracks\/([A-Za-z0-9]{22})/);
          if (trackMatch) {
            const found = trackLookup(trackMatch[1]);
            if (!found) return makeResponse(404, { error: { status: 404, message: 'Not found' } });
            return makeResponse(200, toSpotifyItem(found));
          }
          return makeResponse(404, { error: { status: 404, message: `Unhandled URL: ${url}` } });
        },
      },
      Logger: { log: (msg) => { logs.push(String(msg)); } },
      LockService: { getScriptLock: () => ({ waitLock() {}, releaseLock() {} }) },
      Session: { getScriptTimeZone: () => 'America/Los_Angeles' },
      ContentService: {
        MimeType: { JSON: 'application/json' },
        createTextOutput: (text) => ({ text, setMimeType() { return this; }, getContent() { return text; } }),
      },
      Utilities: {
        Charset: { UTF_8: 'utf8' },
        DigestAlgorithm: { SHA_256: 'sha256' },
        computeDigest: (alg, s) => toSigned(crypto.createHash(alg).update(String(s), 'utf8').digest()),
        base64Encode: (s) => Buffer.from(String(s), 'utf8').toString('base64'),
        base64Decode: (s) => toSigned(Buffer.from(s, 'base64')),
        newBlob: (bytes) => ({ getDataAsString: () => Buffer.from(bytes.map((b) => (b + 256) % 256)).toString('utf8') }),
        getUuid: () => crypto.randomUUID(),
        formatDate: (d) => d.toISOString().slice(0, 16).replace('T', ' ').replace(':', ''),
        sleep: () => {},
      },
    },
  };
}

/**
 * Loads apps-script/Code.gs into a sandbox backed by a fake spreadsheet.
 * options.search(query) can replace the made-up Spotify search; returns [{track, title, artist, album, image}].
 * options.trackLookup(id) can replace single-track lookup.
 * options.props can override Script Properties (e.g. {} to test unconfigured Spotify).
 */
function loadBackend(data, options = {}) {
  const ss = new FakeSpreadsheet(data);
  const { globals, logs } = makeGlobals(ss, options);
  const context = vm.createContext({ ...globals, console });
  const code = fs.readFileSync(path.join(__dirname, '..', 'apps-script', 'Code.gs'), 'utf8');
  vm.runInContext(code, context, { filename: 'Code.gs' });
  const call = (fn, arg) => JSON.parse(context[fn](arg).getContent());
  return {
    ss,
    context,
    logs,
    get: (params = {}) => call('doGet', { parameter: params }),
    post: (body) => call('doPost', { postData: { contents: JSON.stringify(body) } }),
    setSetting: (key, value) => context.setSetting_(key, value),
  };
}

module.exports = { loadBackend, FakeSpreadsheet, fakeSearch, fakeTrackId };
