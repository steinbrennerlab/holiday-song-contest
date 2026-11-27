/* The "Previous years" page: shows the results in past.json, which tools/build_past.py makes. */
(function () {
  'use strict';

  var app = document.getElementById('app');
  var tabs = document.getElementById('years');
  var years = [];

  function h(v) {
    return String(v === undefined || v === null ? '' : v)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }
  function plural(n, one, many) { return n + ' ' + (n === 1 ? one : (many || one + 's')); }

  function show(year) {
    var y = years.filter(function (x) { return String(x.year) === String(year); })[0] || years[0];
    tabs.innerHTML = years.map(function (x) {
      var on = x === y;
      return '<a role="tab" aria-selected="' + on + '" class="btn ' + (on ? 'primary' : 'ghost') + '" href="#' + x.year + '">' + x.year + '</a>';
    }).join('');

    var html = '';
    var winners = y.players.filter(function (p) { return p.rank === 1; });
    html += '<div class="card podium"><div class="crown" aria-hidden="true">🏆</div>' +
      '<h2>' + winners.map(function (p) { return h(p.name); }).join(' &amp; ') + '</h2>' +
      '<p class="muted">' + (winners.length > 1 ? 'tied for first place in ' : 'won ') + y.year + ' with ' +
      plural(winners[0].points, 'point') + ' in total for their songs</p>' +
      '<p class="small muted">' + h(y.how) + '</p></div>';

    html += '<div class="card"><h2>Player totals</h2><ol class="totals">' + y.players.map(function (p) {
      return '<li><span class="rank r' + p.rank + '">' + p.rank + '</span><div><b>' + h(p.name) + '</b><div class="small muted">' +
        p.songs.map(function (s) { return h(s.title) + ' (' + s.points + ')'; }).join(' · ') + '</div></div>' +
        '<span class="pts"><b>' + p.points + '</b></span></li>';
    }).join('') + '</ol></div>';

    if (y.guessing && y.guessing.length) {
      html += '<div class="card"><h2>Best guessers</h2><p class="muted small">How many of the other players\' songs each person matched to the right player.</p>' +
        '<ol class="totals">' + y.guessing.map(function (g) {
          return '<li><span class="rank r' + g.rank + '">' + g.rank + '</span><div><b>' + h(g.name) + '</b><div class="small muted">' +
            'guessed ' + g.made + ' of ' + plural(g.possible, 'song') + '</div></div>' +
            '<span class="pts"><b>' + g.right + '</b> <span>right</span></span></li>';
        }).join('') + '</ol></div>';
    }

    var listen = /^https:\/\/open\.spotify\.com\//.test(y.spotifyUrl || '')
      ? '<div class="listen"><a class="btn sp" target="_blank" rel="noopener" href="' + h(y.spotifyUrl) + '">Spotify playlist, in ranked order</a></div>'
      : '';
    html += '<div class="card"><h2>Song rankings</h2>' + listen + '<div style="margin-top:8px">' + y.songs.map(function (s) {
      var body = '';
      if (s.guessers !== undefined) {
        body = '<div class="body muted">' + s.guessedRight + ' of ' + plural(s.guessers, 'player') + ' guessed that ' + h(s.submitter) +
          ' picked it' + (s.guessedRight ? ' (' + s.guessedRightBy.map(h).join(', ') + ')' : '') + '.</div>';
      }
      return '<div class="result plain"><div class="head"><div class="rank r' + s.rank + '">' + s.rank + '</div>' +
        '<div><div class="t">' + h(s.title) + '</div>' + (s.artist ? '<div class="a">' + h(s.artist) + '</div>' : '') +
        '<div class="who">picked by <b>' + h(s.submitter) + '</b></div></div>' +
        '<div class="pts"><b>' + s.points + '</b> <span>' + (s.points === 1 ? 'point' : 'points') + ' from ' + plural(s.voters, 'voter') + '</span></div></div>' +
        body + '</div>';
    }).join('') + '</div></div>';

    if (y.notes && y.notes.length) {
      html += '<div class="card"><h3 class="small">Notes</h3><ul class="rules small muted">' +
        y.notes.map(function (n) { return '<li>' + h(n) + '</li>'; }).join('') + '</ul></div>';
    }
    app.innerHTML = html;
  }

  // ---- Unlocking ---------------------------------------------------------------------------
  // The results are encrypted (tools/build_past.py). The answer to the question, written as a
  // date in the form YYYY-MM-DD, is the password. The answer is remembered on this device.

  var MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
  var STORE_KEY = 'hsc:past:answer';

  /** Turns a typed date into YYYY-MM-DD, or null. tools/build_past.py has the same rules. */
  function normalizeDate(text) {
    var s = String(text || '').toLowerCase().replace(/(\d+)(st|nd|rd|th)\b/g, '$1');
    var month = null;
    var words = s.match(/[a-z]+/g) || [];
    for (var i = 0; i < words.length; i++) {
      if (words[i].length >= 3 && MONTHS.indexOf(words[i].slice(0, 3)) >= 0) { month = MONTHS.indexOf(words[i].slice(0, 3)) + 1; break; }
    }
    var nums = s.match(/\d+/g) || [];
    var year, day;
    if (month) {
      if (nums.length !== 2) return null;
      if (nums[0].length === 4) { year = nums[0]; day = nums[1]; } else { day = nums[0]; year = nums[1]; }
    } else {
      if (nums.length !== 3) return null;
      if (nums[0].length === 4) { year = nums[0]; month = nums[1]; day = nums[2]; } else { month = nums[0]; day = nums[1]; year = nums[2]; }
    }
    var y = Number(year), m = Number(month), d = Number(day);
    if (y < 100) y += 2000;
    if (!(m >= 1 && m <= 12 && d >= 1 && d <= 31 && y >= 1900 && y <= 2100)) return null;
    return y + '-' + (m < 10 ? '0' : '') + m + '-' + (d < 10 ? '0' : '') + d;
  }

  function fromB64(s) {
    var bin = atob(s), out = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  function decrypt(box, password) {
    var subtle = window.crypto && window.crypto.subtle;
    if (!subtle) return Promise.reject(new Error('no-crypto'));
    return subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveKey'])
      .then(function (base) {
        return subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt: fromB64(box.salt), iterations: box.iterations },
          base, { name: 'AES-GCM', length: 256 }, false, ['decrypt']);
      })
      .then(function (key) { return subtle.decrypt({ name: 'AES-GCM', iv: fromB64(box.iv) }, key, fromB64(box.data)); })
      .then(function (buf) { return JSON.parse(new TextDecoder().decode(buf)); });
  }

  function remember(answer) { try { localStorage.setItem(STORE_KEY, answer); } catch (e) { /* private mode */ } }
  function remembered() { try { return localStorage.getItem(STORE_KEY) || ''; } catch (e) { return ''; } }

  function open(data) {
    years = data.years || [];
    if (!years.length) { app.innerHTML = '<div class="card">There are no results from previous years yet.</div>'; return; }
    var pick = function () { show(location.hash.slice(1)); };
    window.addEventListener('hashchange', pick);
    pick();
  }

  function askQuestion(box) {
    app.innerHTML = '<form class="card" id="unlock"><h2>What is Thea\'s birthday?</h2>' +
      '<p class="muted small">The results from previous years are only for the family. Answer the question to see them.</p>' +
      '<div class="row"><input type="text" id="answer" class="grow" placeholder="Month, day and year" autocomplete="off" style="max-width:260px">' +
      '<button class="primary" type="submit">Show the results</button></div><p class="msg" id="unlock-msg"></p></form>';
    var form = document.getElementById('unlock');
    var msg = document.getElementById('unlock-msg');
    var button = form.querySelector('button');
    form.onsubmit = function (ev) {
      ev.preventDefault();
      var answer = normalizeDate(document.getElementById('answer').value);
      msg.className = 'msg';
      if (!answer) { msg.textContent = 'Type the date with the month, day and year, for example January 5, 2020.'; msg.className = 'msg err'; return; }
      button.disabled = true;
      msg.textContent = 'Checking…';
      decrypt(box, answer).then(function (data) {
        remember(answer);
        open(data);
      }).catch(function (err) {
        button.disabled = false;
        msg.className = 'msg err';
        msg.textContent = err && err.message === 'no-crypto'
          ? 'This browser cannot open the results. Try a recent version of Chrome, Safari or Firefox.'
          : 'That is not the right date. Try again.';
      });
    };
    document.getElementById('answer').focus();
  }

  fetch('past.data.json', { cache: 'no-cache' })
    .then(function (r) { if (!r.ok) throw new Error(r.status); return r.json(); })
    .then(function (box) {
      var saved = remembered();
      if (!saved) return askQuestion(box);
      return decrypt(box, saved).then(open, function () { askQuestion(box); });
    })
    .catch(function () {
      app.innerHTML = '<div class="card">The results from previous years did not load. Try reloading the page.</div>';
    });
})();
