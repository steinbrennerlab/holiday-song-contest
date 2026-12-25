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

  var PREVIEW = 3;

  function foldCard(opts) {
    var items = opts.items || [];
    if (!items.length) return '';
    var top = items.slice(0, PREVIEW);
    var rest = items.slice(PREVIEW);
    var openTag = opts.listTag === 'div' ? '<div style="margin-top:8px">' : '<ol class="totals">';
    var closeTag = opts.listTag === 'div' ? '</div>' : '</ol>';
    var head = rest.length
      ? '<button type="button" class="fold-head" aria-expanded="false">' +
          '<span><span class="fold-title">' + h(opts.title) + '</span>' + (opts.sub ? '<span class="sub">' + h(opts.sub) + '</span>' : '') + '</span>' +
          '<span class="fold-pill" data-closed="Show all ' + items.length + ' ▾" data-open="Show top ' + PREVIEW + ' ▴">Show all ' + items.length + ' ▾</span>' +
        '</button>'
      : '<h2>' + h(opts.title) + '</h2>' + (opts.sub ? '<p class="muted small">' + h(opts.sub) + '</p>' : '');
    return '<section class="card' + (rest.length ? ' fold' : '') + '">' + head +
      (opts.extra || '') +
      openTag + top.map(opts.render).join('') + closeTag +
      (rest.length ? '<div class="fold-rest" hidden>' + openTag + rest.map(opts.render).join('') + closeTag + '</div>' : '') +
      '</section>';
  }

  function wireFolds(root) {
    var cards = root.querySelectorAll('.card.fold');
    for (var i = 0; i < cards.length; i++) {
      (function (card) {
        var btn = card.querySelector('.fold-head');
        var rest = card.querySelector('.fold-rest');
        var pill = card.querySelector('.fold-pill');
        function setOpen(open) {
          rest.hidden = !open;
          card.classList.toggle('open', open);
          btn.setAttribute('aria-expanded', open ? 'true' : 'false');
          pill.textContent = pill.getAttribute(open ? 'data-open' : 'data-closed');
        }
        btn.onclick = function () { setOpen(rest.hidden); };
        card.addEventListener('click', function (ev) {
          if (!rest.hidden) return;
          if (ev.target.closest('a, button')) return;
          if (window.getSelection && String(window.getSelection())) return;
          setOpen(true);
        });
      })(cards[i]);
    }
  }

  function playerRow(p) {
    return '<li><span class="rank r' + p.rank + '">' + p.rank + '</span><div><b>' + h(p.name) + '</b><div class="small muted">' +
      p.songs.map(function (s) { return h(s.title) + ' (' + s.points + ')'; }).join(' · ') + '</div></div>' +
      '<span class="pts"><b>' + p.points + '</b></span></li>';
  }

  function divisiveRow(d) {
    return '<li><span class="rank r' + d.rank + '">' + d.rank + '</span><div><b>' + h(d.title) + '</b>' +
      '<div class="small muted">' + (d.artist ? h(d.artist) + ' · ' : '') + 'picked by ' + h(d.submitter) +
      (d.votes && d.votes.length ? ' · scores: ' + d.votes.join(', ') : '') + '</div></div>' +
      '<span class="pts"><b>' + Number(d.divisiveness).toFixed(2) + '</b> <span>spread</span></span></li>';
  }

  function guessRow(g) {
    return '<li><span class="rank r' + g.rank + '">' + g.rank + '</span><div><b>' + h(g.name) + '</b><div class="small muted">' +
      'guessed ' + g.made + ' of ' + plural(g.possible, 'song') + '</div></div>' +
      '<span class="pts"><b>' + g.right + '</b> <span>right</span></span></li>';
  }

  /** Everyone's guesses of who picked a song, right or wrong, grouped by the name they guessed (as in app.js). */
  function guessesHtml(s) {
    var list = s.guesses || [];
    if (!list.length) return '';
    var groups = [], byName = {};
    list.forEach(function (g) {
      if (!byName[g.guess]) {
        byName[g.guess] = { name: g.guess, right: g.guess === s.submitter, by: [] };
        groups.push(byName[g.guess]);
      }
      byName[g.guess].by.push(g.by);
    });
    groups.sort(function (a, b) {
      return b.by.length - a.by.length || b.right - a.right || (a.name < b.name ? -1 : 1);
    });
    return '<div class="guesses"><div class="sup-label">Who people thought picked it · ' + s.guessedRight + ' of ' + list.length + ' right</div>' +
      '<ul>' + groups.map(function (g) {
        return '<li' + (g.right ? ' class="right"' : '') + '><b>' + h(g.name) + (g.right ? ' <span aria-label="(correct)">✓</span>' : '') + '</b>' +
          '<span class="by">guessed by ' + g.by.slice().sort().map(h).join(', ') + '</span></li>';
      }).join('') + '</ul></div>';
  }

  function songRow(s) {
    var body = '';
    if (s.supporters && s.supporters.length) {
      body += '<div class="muted">Votes: ' + s.supporters.map(function (v) {
        return h(v.name) + ' (+' + v.points + (v.own ? ', own song' : '') + ')';
      }).join(', ') + '.</div>';
    }
    body += guessesHtml(s);
    if (body) body = '<div class="body">' + body + '</div>';
    return '<div class="result plain"><div class="head"><div class="rank r' + s.rank + '">' + s.rank + '</div>' +
      '<div><div class="t">' + h(s.title) + '</div>' + (s.artist ? '<div class="a">' + h(s.artist) + '</div>' : '') +
      '<div class="who">picked by <b>' + h(s.submitter) + '</b></div></div>' +
      '<div class="pts"><b>' + s.points + '</b> <span>' + (s.points === 1 ? 'point' : 'points') + ' from ' + plural(s.voters, 'voter') + '</span></div></div>' +
      body + '</div>';
  }

  function show(year) {
    var y = years.filter(function (x) { return String(x.year) === String(year); })[0] || years[0];
    tabs.innerHTML = years.map(function (x) {
      var on = x === y;
      return '<a role="tab" aria-selected="' + on + '" class="btn ' + (on ? 'primary' : 'ghost') + '" href="#' + x.year + '">' + x.year + '</a>';
    }).join('');

    var html = '';
    var winners = y.players.filter(function (p) { return p.rank === 1; });
    var extras = [];
    if (y.songs && y.songs[0] && y.songs[0].points > 0) {
      var topSongs = y.songs.filter(function (s) { return s.rank === 1; });
      extras.push('Top song: ' + topSongs.map(function (s) { return '<b>' + h(s.title) + '</b>'; }).join(' &amp; ') +
        ' (' + plural(y.songs[0].points, 'point') + ')');
    }
    if (y.divisive && y.divisive[0] && y.divisive[0].divisiveness > 0) {
      var topDivs = y.divisive.filter(function (d) { return d.rank === 1; });
      extras.push('Most divisive: ' + topDivs.map(function (d) { return '<b>' + h(d.title) + '</b>'; }).join(' &amp; ') +
        ' (' + Number(y.divisive[0].divisiveness).toFixed(2) + ')');
    }
    if (y.guessing && y.guessing[0] && y.guessing[0].right > 0) {
      var topGuessers = y.guessing.filter(function (g) { return g.rank === 1; });
      extras.push('Best guesser: <b>' + topGuessers.map(function (g) { return h(g.name); }).join(' &amp; ') +
        '</b> (' + y.guessing[0].right + ' right)');
    }
    html += '<div class="card podium"><div class="crown" aria-hidden="true">🏆</div>' +
      '<h2>' + winners.map(function (p) { return h(p.name); }).join(' &amp; ') + '</h2>' +
      '<p class="muted">' + (winners.length > 1 ? 'tied for first place in ' : 'won ') + y.year + ' with ' +
      plural(winners[0].points, 'point') + ' in total for their songs</p>' +
      '<p class="small muted">' + h(y.how) + '</p>' +
      (extras.length ? '<p class="podium-extras small muted">' + extras.join(' · ') + '</p>' : '') + '</div>';

    if (/^data:image\/(jpeg|png|webp);base64,/.test(y.photo || '')) {
      html += '<figure class="card year-photo"><img src="' + h(y.photo) + '" alt="' + h(y.year) + ' Song Contest photo"></figure>';
    }

    html += foldCard({ title: 'Player totals', items: y.players, render: playerRow });
    html += foldCard({
      title: 'Most divisive songs',
      sub: 'Songs that split the room — highest spread in points across voters (standard deviation).',
      items: y.divisive,
      render: divisiveRow
    });
    html += foldCard({
      title: 'Best guessers',
      sub: "How many of the other players' songs each person matched to the right player.",
      items: y.guessing,
      render: guessRow
    });

    var listen = /^https:\/\/open\.spotify\.com\//.test(y.spotifyUrl || '')
      ? '<div class="listen" style="margin-top:10px"><a class="btn sp" target="_blank" rel="noopener" href="' + h(y.spotifyUrl) + '">Spotify playlist, in ranked order</a></div>'
      : '';
    html += foldCard({ title: 'Song rankings', extra: listen, items: y.songs, render: songRow, listTag: 'div' });
    html += LikedMap.html(y.songs, y.players.map(function (p) { return p.name; }));

    if (y.notes && y.notes.length) {
      html += '<div class="card"><h3 class="small">Notes</h3><ul class="rules small muted">' +
        y.notes.map(function (n) { return '<li>' + h(n) + '</li>'; }).join('') + '</ul></div>';
    }
    app.innerHTML = html;
    wireFolds(app);
    LikedMap.wire(app);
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
