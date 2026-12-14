// Local preview: serves docs/ and runs the real apps-script/Code.gs as /api against a spreadsheet
// that is kept in memory, so that the whole contest can be tried out without Google.
//
//   node tools/dev-server.js            then open http://localhost:8787
//   node tools/dev-server.js --demo     starts with demo songs in phase 1
//
// Controls for the host (open these addresses in the browser):
//   /dev/phase/3      move to a phase (1-5)
//   /dev/reveal/2     set phase 5 and reveal_step (0-4: 0=wait, 1=guessers, 2=divisive, 3=totals, 4=full)
//   /dev/demo         start again with demo data: songs, ticks and votes for every phase
//   /dev/reset        start again with an empty contest
//   /dev/sheet        the raw data in the fake spreadsheet, as the host would see it
//
// Spotify searches use tools/spotify_search.py (reading credentials from env or ../ytmusic/.env).
// If that doesn't work, the preview makes up track ids instead.
'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { loadBackend, fakeSearch, fakeTrackId } = require('./fake-gas');

const PORT = Number(process.env.PORT || 8787);
const DOCS = path.join(__dirname, '..', 'docs');
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml; charset=utf-8',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.mp4': 'video/mp4',
  '.vtt': 'text/vtt; charset=utf-8',
};
const MYENV_PYTHON = path.join(process.env.USERPROFILE || '', 'micromamba', 'envs', 'myenv', 'python.exe');
const PYTHON = process.env.PYTHON || (fs.existsSync(MYENV_PYTHON) ? MYENV_PYTHON : 'python');
const SEARCH_SCRIPT = path.join(__dirname, 'spotify_search.py');

let searchWorks = true;

function runSpotifyHelper(mode, arg) {
  if (!searchWorks) return null;
  try {
    const out = execFileSync(PYTHON, ['-I', SEARCH_SCRIPT, mode, arg], { encoding: 'utf8', timeout: 20000, windowsHide: true });
    return JSON.parse(out);
  } catch (err) {
    searchWorks = false;
    console.warn(`Spotify search through ${PYTHON} failed, so the preview will make up track ids: ${err.message.split('\n')[0]}`);
    return null;
  }
}

/** A real Spotify search through Python, or made-up results if credentials/network are unavailable. */
function search(q) {
  const res = runSpotifyHelper('search', q);
  return res !== null ? res : fakeSearch(q);
}

function trackLookup(id) {
  const res = runSpotifyHelper('track', id);
  if (res !== null) return res;
  return {
    track: id,
    title: `Track ${id.slice(0, 6)}`,
    artist: 'Preview Artist',
    album: 'Preview Album',
    image: '',
  };
}

let backend;

function reset() {
  backend = loadBackend(undefined, { search, trackLookup });
  backend.get(); // creates the tabs, as the first real request would
  backend.setSetting('contest_title', '2026 Song Contest (local preview)');
}

const sp = (seed) => `https://open.spotify.com/track/${fakeTrackId(seed)}`;
const DEMO = {
  Ana: [['Fairytale of New York', 'The Pogues', sp('pogues-fairytale')], ['Father Christmas', 'The Kinks', sp('kinks-father')]],
  Ben: [['Christmas Wrapping', 'The Waitresses', sp('waitresses-wrapping')], ['Run Rudolph Run', 'Chuck Berry', sp('berry-rudolph')]],
  Cleo: [['Christmas Time Is Here', 'Vince Guaraldi Trio', sp('guaraldi-time')], ['December Will Be Magic Again', 'Kate Bush', sp('bush-december')]],
  Dev: [['River', 'Joni Mitchell', sp('mitchell-river')], ['Christmas Unicorn', 'Sufjan Stevens', sp('stevens-unicorn')]],
  Elle: [['2000 Miles', 'Pretenders', sp('pretenders-2000')], ['Merry Xmas Everybody', 'Slade', sp('slade-merry')]],
  Finn: [['Snoopy\'s Christmas', 'The Royal Guardsmen', sp('guardsmen-snoopy')]],
};

function must(r, what) {
  if (!r.ok) throw new Error(`demo ${what}: ${r.error}`);
  return r;
}

function loadDemo() {
  reset();
  const b = backend;
  for (const [name, list] of Object.entries(DEMO)) {
    must(b.post({ action: 'submit', name, songs: list.map(([title, artist, url]) => ({ title, artist, url })) }), `submit ${name}`);
  }
  const ids = Object.fromEntries(Object.keys(DEMO).map((n) => [n, b.post({ action: 'lookup', name: n }).entry.songs.map((s) => s.id)]));
  const pick = (spec) => spec.map(([n, i]) => ids[n][i]);
  b.setSetting('phase', 2);
  const knows = {
    Ana: [['Ben', 0], ['Dev', 0], ['Elle', 0], ['Dev', 1]], Ben: [['Ana', 0], ['Dev', 0], ['Ana', 1]],
    Cleo: [['Ana', 0], ['Dev', 0], ['Finn', 0], ['Dev', 1]], Dev: [['Ana', 0], ['Elle', 0], ['Finn', 0]],
    Elle: [['Ana', 0], ['Cleo', 0], ['Ben', 1]],
  };
  for (const [who, spec] of Object.entries(knows)) must(b.post({ action: 'check', name: who, known: pick(spec) }), `check ${who}`);
  b.setSetting('phase', 3);
  must(b.post({ action: 'swap', name: 'Ana', id: ids.Ana[0], title: 'Christmas Is Coming', artist: 'Vince Guaraldi Trio',
                url: sp('guaraldi-coming') }), 'swap');
  b.setSetting('phase', 4);
  const votes = {
    Ana: [[['Cleo', 1], 4], [['Finn', 0], 4], [['Cleo', 0], 2]],
    Ben: [[['Ana', 0], 5], [['Finn', 0], 5], [['Cleo', 0], 3]],
    Cleo: [[['Ana', 1], 2], [['Dev', 1], 4], [['Finn', 0], 5]],
    Dev: [[['Ben', 1], 5], [['Cleo', 1], 5], [['Cleo', 0], 3]],
    Elle: [[['Cleo', 0], 4], [['Ben', 1], 3], [['Ana', 0], 2]],
  };
  const names = Object.keys(DEMO);
  const guessesOf = (who, vi) => {
    const out = {};
    names.forEach((owner, oi) => {
      if (owner === who) return;
      ids[owner].forEach((id, si) => {
        if (who === 'Elle' && si === 1) return;
        const guess = names[(oi + ((vi + si) % 3 === 0 ? 1 : 0)) % names.length];
        if (guess !== who) out[id] = guess;
      });
    });
    return out;
  };
  for (const [who, spec] of Object.entries(votes)) {
    const points = Object.fromEntries(spec.map(([[n, i], p]) => [ids[n][i], p]));
    must(b.post({ action: 'vote', name: who, points, guesses: guessesOf(who, names.indexOf(who)) }), `vote ${who}`);
  }
  b.setSetting('phase', 1);
  return Object.keys(DEMO);
}

function send(res, status, body, type) {
  res.writeHead(status, { 'Content-Type': type || 'application/json; charset=utf-8', 'Access-Control-Allow-Origin': '*' });
  res.end(body);
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, `http://localhost:${PORT}`);
  const p = url.pathname;

  if (p === '/api' && req.method === 'GET') {
    return send(res, 200, JSON.stringify(backend.get(Object.fromEntries(url.searchParams))));
  }
  if (p === '/api' && req.method === 'POST') {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      let parsed = {};
      try { parsed = JSON.parse(body); } catch (e) { /* backend reports it */ }
      send(res, 200, JSON.stringify(backend.post(parsed)));
    });
    return;
  }
  if (p.startsWith('/dev/phase/')) {
    backend.setSetting('phase', p.split('/').pop());
    res.writeHead(302, { Location: '/' });
    return res.end();
  }
  if (p.startsWith('/dev/reveal/')) {
    backend.setSetting('phase', 5);
    backend.setSetting('reveal_step', p.split('/').pop());
    res.writeHead(302, { Location: '/' });
    return res.end();
  }
  if (p === '/dev/demo') {
    const players = loadDemo();
    return send(res, 200, JSON.stringify({ ok: true, phase: 1, players }, null, 2));
  }
  if (p === '/dev/reset') { reset(); return send(res, 200, '{"ok":true}'); }
  if (p === '/dev/sheet') return send(res, 200, JSON.stringify(backend.ss.toJSON(), null, 1));
  if (p === '/config.js') {
    return send(res, 200, 'window.CONTEST_CONFIG = { API_URL: "/api" };', 'text/javascript');
  }

  const file = path.normalize(path.join(DOCS, p === '/' ? 'index.html' : decodeURIComponent(p)));
  if (!file.startsWith(DOCS)) return send(res, 403, 'no', 'text/plain');
  fs.readFile(file, (err, data) => {
    if (err) return send(res, 404, 'not found', 'text/plain');
    const type = TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream';
    if (req.headers.range) {
      const m = req.headers.range.match(/bytes=(\d+)-(\d*)/);
      if (m) {
        const start = Number(m[1]);
        const end = m[2] ? Math.min(Number(m[2]), data.length - 1) : data.length - 1;
        res.writeHead(206, {
          'Content-Type': type,
          'Content-Range': `bytes ${start}-${end}/${data.length}`,
          'Accept-Ranges': 'bytes',
          'Content-Length': end - start + 1,
          'Access-Control-Allow-Origin': '*',
        });
        return res.end(data.subarray(start, end + 1));
      }
    }
    res.writeHead(200, {
      'Content-Type': type,
      'Content-Length': data.length,
      'Accept-Ranges': 'bytes',
      'Access-Control-Allow-Origin': '*',
    });
    res.end(data);
  });
});

reset();
if (process.argv.includes('--demo')) loadDemo();
server.listen(PORT, () => console.log(`Song contest preview on http://localhost:${PORT}  (host controls: /dev/phase/N, /dev/demo, /dev/reset, /dev/sheet)`));
