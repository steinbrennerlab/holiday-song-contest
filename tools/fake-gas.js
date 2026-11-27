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

/**
 * The default YouTube search for tests: a made-up but stable video id for each search, with
 * the search text as the video title. tools/dev-server.js passes a real search instead.
 */
function fakeSearch(q) {
  const id = crypto.createHash('sha256').update(q.toLowerCase()).digest('base64url').slice(0, 11);
  return [{ video: id, title: q, channel: 'Test channel' }];
}

function makeGlobals(ss, search) {
  const toSigned = (buf) => Array.from(buf, (b) => (b > 127 ? b - 256 : b));
  const cache = new Map();
  return {
    SpreadsheetApp: { getActiveSpreadsheet: () => ss },
    CacheService: { getScriptCache: () => ({ get: (k) => cache.get(k) || null, put: (k, v) => { cache.set(k, v); } }) },
    YouTube: {
      Search: {
        list: (part, opts) => ({
          items: search(opts.q).map((r) => ({ id: { videoId: r.video }, snippet: { title: r.title, channelTitle: r.channel } })),
        }),
      },
    },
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
    },
  };
}

/**
 * Loads apps-script/Code.gs into a sandbox backed by a fake spreadsheet.
 * options.search(query) can replace the made-up YouTube search; it returns [{video, title, channel}].
 */
function loadBackend(data, options = {}) {
  const ss = new FakeSpreadsheet(data);
  const context = vm.createContext({ ...makeGlobals(ss, options.search || fakeSearch), console });
  const code = fs.readFileSync(path.join(__dirname, '..', 'apps-script', 'Code.gs'), 'utf8');
  vm.runInContext(code, context, { filename: 'Code.gs' });
  const call = (fn, arg) => JSON.parse(context[fn](arg).getContent());
  return {
    ss,
    context,
    get: (params = {}) => call('doGet', { parameter: params }),
    post: (body) => call('doPost', { postData: { contents: JSON.stringify(body) } }),
    setSetting: (key, value) => context.setSetting_(key, value),
  };
}

module.exports = { loadBackend, FakeSpreadsheet, fakeSearch };
