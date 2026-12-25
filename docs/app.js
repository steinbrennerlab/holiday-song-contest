/* 2026 Song Contest: all of the front end.
 *
 * The backend (apps-script/Code.gs) decides the phase and the song order, and this page shows
 * what the backend sends. The backend does not send the names of who picked which song until
 * the reveal, so nobody can find them in the browser before then.
 *
 * A player's name is how the site finds their songs: to change or swap them, and to mark them
 * so that the player can't tick or vote for their own songs. This device remembers (in
 * localStorage, per backend URL) the player's name, their "songs I know" ticks and their last
 * ballot, so that the forms are filled in when they come back.
 */
(function () {
  'use strict';

  var params = new URLSearchParams(location.search);
  var API = params.get('api') || (window.CONTEST_CONFIG && window.CONTEST_CONFIG.API_URL) || '';
  var hintPhase = parseInt(params.get('round') || params.get('stage') || params.get('phase') || '', 10) || 0;
  var app = document.getElementById('app');

  var PHASES = [
    { n: 1, label: 'Submit' },
    { n: 2, label: 'Songs we know' },
    { n: 3, label: 'Swap' },
    { n: 4, label: 'Listen & vote' },
    { n: 5, label: 'Reveal' }
  ];

  var state = null;
  var lastLoad = 0;
  var currentSwapEntry = null;

  // ---- Small helpers -------------------------------------------------------------------

  function h(v) {
    return String(v === undefined || v === null ? '' : v).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function $(sel, root) { return (root || document).querySelector(sel); }
  function $$(sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); }

  var store = {
    key: function (k) { return 'hsc:' + API + ':' + k; },
    get: function (k, fallback) {
      try {
        var v = localStorage.getItem(store.key(k));
        return v === null ? fallback : JSON.parse(v);
      } catch (e) { return fallback; }
    },
    set: function (k, v) {
      try { localStorage.setItem(store.key(k), JSON.stringify(v)); } catch (e) { /* private mode */ }
    },
    remove: function (k) {
      try { localStorage.removeItem(store.key(k)); } catch (e) { /* private mode */ }
    }
  };

  function isFreshSongList(songs) {
    return !Array.isArray(songs) || songs.every(function (s) { return !s || !('video' in s); });
  }

  function getCachedState() {
    var c = store.get('state', null);
    if (!c || !c.ok || !(c.phase >= 1 && c.phase <= 5)) return null;
    if (!isFreshSongList(c.songs) || (c.results && !isFreshSongList(c.results.songs))) return null;
    return c;
  }

  function saveCachedState(data) {
    if (data && data.ok) store.set('state', data);
  }

  function getCachedEntry(name, phase) {
    var key = normName(name);
    if (!key) return null;
    var c = store.get('entry', null);
    if (!c || c.key !== key || c.phase !== phase || !c.entry || !isFreshSongList(c.entry.songs)) return null;
    return c.entry;
  }

  function saveCachedEntry(name, phase, entry) {
    var key = normName(name);
    if (!key || !entry) {
      var cur = store.get('entry', null);
      if (cur && (!key || cur.key === key)) store.remove('entry');
      return;
    }
    store.set('entry', { key: key, phase: phase, entry: entry });
  }

  function updateCachedEntry(name, patch) {
    var key = normName(name);
    if (!key) return;
    if (lookups[key]) {
      lookups[key] = lookups[key].then(function (e) {
        if (!e) return e;
        var copy = Object.assign({}, e, patch);
        if (state) saveCachedEntry(name, state.phase, copy);
        return copy;
      });
    } else if (state) {
      var c = getCachedEntry(name, state.phase);
      if (c) saveCachedEntry(name, state.phase, Object.assign({}, c, patch));
    }
  }

  function getStoredKnown(name) {
    var key = normName(name);
    if (!key) return null;
    var byPlayer = store.get('knownByPlayer', null);
    if (byPlayer && Array.isArray(byPlayer[key])) return byPlayer[key];
    if (normName(store.get('name', '')) === key) {
      var legacy = store.get('known', null);
      if (Array.isArray(legacy)) return legacy;
    }
    return null;
  }

  function saveStoredKnown(name, known) {
    var key = normName(name);
    if (!key || !Array.isArray(known)) return;
    var byPlayer = store.get('knownByPlayer', {});
    if (!byPlayer || typeof byPlayer !== 'object') byPlayer = {};
    byPlayer[key] = known.slice();
    store.set('knownByPlayer', byPlayer);
    store.set('known', known.slice());
  }

  function getStoredBallot(name) {
    var key = normName(name);
    if (!key) return null;
    var byPlayer = store.get('ballotByPlayer', null);
    if (byPlayer && byPlayer[key] && typeof byPlayer[key] === 'object') return byPlayer[key];
    if (normName(store.get('name', '')) === key) {
      var legacy = store.get('ballot', null);
      if (legacy && typeof legacy === 'object') return legacy;
    }
    return null;
  }

  function saveStoredBallot(name, ballot) {
    var key = normName(name);
    if (!key || !ballot || typeof ballot !== 'object') return;
    var byPlayer = store.get('ballotByPlayer', {});
    if (!byPlayer || typeof byPlayer !== 'object') byPlayer = {};
    byPlayer[key] = ballot;
    store.set('ballotByPlayer', byPlayer);
    store.set('ballot', ballot);
  }

  function trackId(url) {
    var s = String(url || '').trim();
    if (/^[A-Za-z0-9]{22}$/.test(s)) return s;
    var m = s.match(/(?:open\.spotify\.com\/(?:intl-[a-z-]+\/)?track\/|spotify:track:)([A-Za-z0-9]{22})/i);
    return m ? m[1] : '';
  }

  function isShortSpotifyUrl(url) {
    return /^https?:\/\/(spotify\.link|spoti\.fi)\/\S+/i.test(String(url || '').trim());
  }

  function bgImageStyle(image) {
    var s = String(image || '').trim();
    if (!/^https:\/\/[a-z0-9.-]+\.(scdn\.co|spotifycdn\.com)\/[^\s"'()<>]+$/i.test(s)) return '';
    return ' style="background-image:url(' + h(s) + ')"';
  }

  function thumb(song) {
    song = song || {};
    var id = trackId(song.track);
    var href = song.url || (id ? 'https://open.spotify.com/track/' + id : '');
    var style = bgImageStyle(song.image);
    var cls = 'thumb' + (style ? '' : ' no-art');
    if (!href) return '<span class="' + cls + '" aria-hidden="true"></span>';
    return '<a class="' + cls + '" href="' + h(href) +
      '" target="_blank" rel="noopener" aria-label="Open on Spotify"' + style + '></a>';
  }

  function plural(n, one, many) { return n + ' ' + (n === 1 ? one : (many || one + 's')); }

  /** The message line that belongs to a form (its direct-child .msg, not one inside a field). */
  function formMsg(form) { return form.querySelector(':scope > .msg'); }

  function setMsg(el, text, kind) {
    el.textContent = text || '';
    el.className = 'msg' + (kind ? ' ' + kind : '');
  }

  function normName(n) {
    return String(n || '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '')
      .replace(/[^\p{L}\p{N}]+/gu, '');
  }

  // ---- Backend -------------------------------------------------------------------------

  var prefetch = window.__CONTEST_PREFETCH;
  if (prefetch && prefetch.api !== API) prefetch = null;

  function apiGet() {
    if (prefetch && prefetch.state) {
      var p = prefetch.state;
      delete prefetch.state;
      return p.then(readJson);
    }
    return fetch(API + (API.indexOf('?') >= 0 ? '&' : '?') + 'action=state', { redirect: 'follow', cache: 'no-store' })
      .then(readJson);
  }

  function phaseFromError(msg) {
    var m = String(msg || '').match(/the contest is in phase ([1-5])\b/i);
    return m ? Number(m[1]) : 0;
  }

  function apiPost(body) {
    // A text/plain body keeps this a "simple" request, so the browser doesn't send a preflight
    // request, which Apps Script can't answer.
    return fetch(API, {
      method: 'POST',
      redirect: 'follow',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify(body)
    }).then(readJson).catch(function (err) {
      var serverPhase = phaseFromError(err && err.message);
      if (serverPhase && (!state || serverPhase !== state.phase)) {
        refreshState({ force: true, showStatus: true });
      }
      throw err;
    });
  }

  function readJson(res) {
    if (!res.ok) throw new Error('The server answered with error ' + res.status + '.');
    return res.json().then(function (data) {
      if (!data.ok) throw new Error(data.error || 'Something went wrong.');
      return data;
    });
  }

  /** Sends a form: disables its button while it waits, and shows any error in msgEl. */
  function act(button, msgEl, body, onOk) {
    button.disabled = true;
    setMsg(msgEl, 'Saving…');
    return apiPost(body).then(function (data) {
      setMsg(msgEl, '');
      onOk(data);
    }).catch(function (err) {
      setMsg(msgEl, err.message, 'err');
    }).then(function () { button.disabled = false; });
  }

  /** A player's entry ({name, per, songs}) for a name, or null if that name has no songs. */
  var lookups = {};
  if (prefetch && prefetch.lookup && prefetch.lookupName) {
    (function (name, req) {
      var pk = normName(name);
      delete prefetch.lookup;
      if (!pk) return;
      lookups[pk] = req.then(readJson).then(function (d) {
        saveCachedEntry(name, d.phase, d.entry);
        return d.entry;
      }).catch(function () { delete lookups[pk]; return null; });
    })(prefetch.lookupName, prefetch.lookup);
  }

  function findEntry(name) {
    var key = normName(name);
    if (!key) return Promise.resolve(null);
    if (!lookups[key]) {
      lookups[key] = apiPost({ action: 'lookup', name: name })
        .then(function (d) {
          saveCachedEntry(name, d.phase, d.entry);
          return d.entry;
        })
        .catch(function () { delete lookups[key]; return null; });
    }
    return lookups[key];
  }

  /** Spotify tracks that match a title and artist, as [{track, title, artist, album, image, url}]. */
  var searches = {};
  function findSong(title, artist) {
    var key = normName(title) + '|' + normName(artist);
    if (!searches[key]) {
      searches[key] = apiPost({ action: 'find', title: title, artist: artist })
        .then(function (d) { return d.results; })
        .catch(function (err) { delete searches[key]; throw err; });
    }
    return searches[key];
  }

  /** Metadata for a pasted Spotify link (also resolves spotify.link short URLs). */
  var trackLookups = {};
  function lookupTrack(url) {
    var key = String(url || '').trim();
    if (!trackLookups[key]) {
      trackLookups[key] = apiPost({ action: 'track', url: key })
        .catch(function (err) { delete trackLookups[key]; throw err; });
    }
    return trackLookups[key];
  }

  /** Calls onEntry(entry or null, name) for the name that is already in the box, and again whenever it changes. */
  function watchName(input, onEntry) {
    var seq = 0;
    var timer = null;
    var lastRanKey = null;
    function run() {
      clearTimeout(timer);
      var mySeq = ++seq;
      var name = input.value.trim();
      var key = normName(name);
      lastRanKey = key;
      var cached = state ? getCachedEntry(name, state.phase) : null;
      var cachedJson = cached ? JSON.stringify(cached) : null;
      if (cached) onEntry(cached, name);
      findEntry(name).then(function (e) {
        if (mySeq !== seq) return;
        if (cachedJson && e && JSON.stringify(e) === cachedJson) return;
        onEntry(e, name);
      });
    }
    input.addEventListener('change', function () {
      var key = normName(input.value.trim());
      if (key && key === lastRanKey) return;
      run();
    });
    input.addEventListener('input', function () {
      clearTimeout(timer);
      var name = input.value.trim();
      var key = normName(name);
      if (!key) {
        if (lastRanKey) run();
        return;
      }
      var players = (state && state.players) || [];
      if (players.some(function (p) { return normName(p) === key; })) {
        timer = setTimeout(run, 250);
      }
    });
    if (input.value.trim()) run();
  }

  /** Shows a warning under the name box when the name doesn't match anyone who submitted songs. */
  function warnUnknownName(msgEl, entry, name) {
    if (!entry && name) {
      setMsg(msgEl, 'No songs are entered under "' + name + '". Check the spelling against the list of players below.', 'err');
    } else {
      setMsg(msgEl, '');
    }
  }

  function idsOf(entry) { return entry ? entry.songs.map(function (s) { return s.id; }) : []; }

  var MINE_TAG = '<span class="tag mine" hidden>your song</span>';

  /** Shows the "your song" tag on the rows whose data-id is in ids. */
  function tagMine(root, ids) {
    $$('[data-id]', root).forEach(function (row) {
      var tag = $('.tag.mine', row);
      if (tag) tag.hidden = ids.indexOf(row.getAttribute('data-id')) < 0;
    });
  }

  // ---- Page frame ----------------------------------------------------------------------

  function drawFrame() {
    document.title = state.title;
    $('#title').textContent = state.title;
    var notice = $('#notice');
    notice.hidden = !state.notice;
    notice.textContent = state.notice;
    $('#steps').innerHTML = PHASES.map(function (p) {
      var cls = p.n < state.phase ? 'done' : p.n === state.phase ? 'now' : '';
      return '<li class="' + cls + '"' + (p.n === state.phase ? ' aria-current="step"' : '') + '>' +
        '<span class="num">' + p.n + '</span><span class="label">' + h(p.label) + '</span></li>';
    }).join('');
    syncIntroVideo();
  }

  function drawView() {
    drawFrame();
    var views = { 1: viewSubmit, 2: viewFamiliarity, 3: viewSwap, 4: viewVote, 5: viewReveal };
    views[state.phase]();
  }

  function phaseLabel(n) {
    var p = PHASES[n - 1];
    return p ? p.label : ('Phase ' + n);
  }

  function setSyncBar(kind, text, opts) {
    opts = opts || {};
    var wrap = $('#sync-wrap');
    var bar = $('#sync-bar');
    if (!wrap || !bar) return;
    bar.className = 'sync-bar' + (kind ? ' ' + kind : '');
    var btn = '';
    if (opts.retry) btn = '<button type="button" class="ghost" data-sync-retry>Try again</button>';
    else if (opts.dismiss) btn = '<button type="button" class="linkish small" data-sync-dismiss>Dismiss</button>';
    bar.innerHTML = '<span>' + h(text) + '</span>' + btn;
    wrap.hidden = false;
    var retryBtn = $('[data-sync-retry]', bar);
    if (retryBtn) retryBtn.onclick = function () { refreshState({ force: true, showStatus: true }); };
    var dismissBtn = $('[data-sync-dismiss]', bar);
    if (dismissBtn) dismissBtn.onclick = hideSyncBar;
  }

  function hideSyncBar() {
    var wrap = $('#sync-wrap');
    if (wrap) wrap.hidden = true;
  }

  function sameJson(a, b) {
    return JSON.stringify(a) === JSON.stringify(b);
  }

  function applyFreshState(data) {
    saveCachedState(data);
    lastLoad = Date.now();
    if (!state) {
      state = data;
      drawView();
      return;
    }
    if (sameJson(data, state)) return;
    var prev = state;
    state = data;
    if (prev.phase !== data.phase || prev.revealStep !== data.revealStep) {
      lookups = {};
      drawView();
      if (prev.phase !== data.phase) {
        setSyncBar('ok', 'Updated to Round ' + data.phase + ': ' + phaseLabel(data.phase) + '.', { dismiss: true });
        if (window.scrollY > 120) {
          try { window.scrollTo({ top: 0, behavior: 'smooth' }); } catch (e) { window.scrollTo(0, 0); }
        }
      }
      return;
    }
    drawFrame();
    if (data.phase === 1) {
      var rulesChanged = prev.perPerson !== data.perPerson || prev.budget !== data.budget || prev.maxPerSong !== data.maxPerSong;
      var activeForm = $('#submit-card .entry-form');
      var typing = activeForm && activeForm.contains(document.activeElement);
      var editorOpen = $('#change') && $('#change').open;
      if (rulesChanged && !typing && !editorOpen) {
        viewSubmit();
      } else {
        updateSubmitters();
      }
      return;
    }
    if (data.phase === 2) {
      if (sameJson(prev.songs, data.songs)) {
        var lw2 = $('#listen-wrap');
        if (lw2) lw2.innerHTML = listenBar(state.songs);
        var pw2 = $('#players-wrap');
        if (pw2) pw2.innerHTML = namesList('Players (' + state.checkedIn.length + ' of ' + state.players.length + ' have saved their list)',
          state.players, state.checkedIn);
      } else {
        viewFamiliarity();
      }
      return;
    }
    if (data.phase === 3) {
      if (!$('.swap-form:not([hidden])')) {
        var checkNote = $('#fam-checkers');
        if (checkNote) {
          checkNote.textContent = plural(state.checkers, 'player') +
            ' said which songs they knew. When players ticked their own songs, those ticks were not counted.';
        }
        drawFamList(currentSwapEntry);
      }
      return;
    }
    if (data.phase === 4) {
      if (sameJson(prev.songs, data.songs) && prev.budget === data.budget && prev.maxPerSong === data.maxPerSong &&
          sameJson(prev.players, data.players)) {
        var lw4 = $('#listen-wrap');
        if (lw4) lw4.innerHTML = listenBar(state.songs);
        var pw4 = $('#players-wrap');
        if (pw4) pw4.innerHTML = namesList('Players (' + state.voted.length + ' of ' + state.players.length + ' have voted)',
          state.players, state.voted);
      } else {
        viewVote();
      }
      return;
    }
    if (data.phase === 5 && data.revealStep === 0) {
      viewReveal();
    }
  }

  var refreshInFlight = null;

  function refreshState(opts) {
    opts = opts || {};
    if (!API || !state) return Promise.resolve();
    var minAge = opts.force ? 0 : (opts.minAge !== undefined ? opts.minAge : 15000);
    if (!opts.force && Date.now() - lastLoad < minAge) return Promise.resolve();
    if (refreshInFlight) return refreshInFlight;
    if (opts.showStatus) setSyncBar('info', 'Checking for updates…');
    refreshInFlight = apiGet().then(function (data) {
      refreshInFlight = null;
      var changedPhase = state && data.phase !== state.phase;
      applyFreshState(data);
      if (!changedPhase) hideSyncBar();
    }).catch(function () {
      refreshInFlight = null;
      if (opts.showStatus || lastLoad === 0) {
        setSyncBar('err', 'Showing a saved copy — could not check for updates.', { retry: true });
      }
    });
    return refreshInFlight;
  }

  function load(opts) {
    opts = opts || {};
    if (!API) {
      app.innerHTML = '<div class="card"><h2>Almost ready</h2><p>This site is not connected to a backend yet. ' +
        'Put the Apps Script web app URL in <code>docs/config.js</code> (see the README).</p></div>';
      return;
    }
    if (!opts.initial) lookups = {};
    var usedCache = false;
    var syncTimer = null;
    if (opts.initial) {
      var cached = getCachedState();
      if (cached && !(hintPhase > 0 && cached.phase < hintPhase)) {
        state = cached;
        drawView();
        usedCache = true;
        syncTimer = setTimeout(function () {
          setSyncBar('info', 'Checking for updates…');
        }, 250);
      }
    }
    apiGet().then(function (data) {
      clearTimeout(syncTimer);
      if (usedCache) {
        var changedPhase = state && data.phase !== state.phase;
        applyFreshState(data);
        if (!changedPhase) hideSyncBar();
      } else {
        hideSyncBar();
        saveCachedState(data);
        state = data;
        lastLoad = Date.now();
        drawView();
      }
    }).catch(function (err) {
      clearTimeout(syncTimer);
      if (usedCache) {
        setSyncBar('err', 'Showing a saved copy — could not check for updates.', { retry: true });
        return;
      }
      app.innerHTML = '<div class="card"><h2>Could not reach the contest</h2><p class="msg err">' +
        h(err.message) + '</p><button class="ghost" id="retry">Try again</button></div>';
      $('#retry').onclick = function () { load(); };
    });
  }

  // Keep open tabs up to date when the host advances the contest to a new phase or reveal step.
  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState !== 'visible') return;
    refreshState({ minAge: 15000 });
  });
  window.addEventListener('focus', function () {
    refreshState({ minAge: 15000 });
  });
  window.addEventListener('pageshow', function (ev) {
    if (ev.persisted) refreshState({ force: true });
  });
  window.addEventListener('online', function () {
    refreshState({ force: true });
  });
  setInterval(function () {
    if (document.visibilityState !== 'visible') return;
    if (state && state.phase === 5 && state.revealStep >= 4) return;
    refreshState({ minAge: 55000 });
  }, 60000);

  // ---- Shared pieces -------------------------------------------------------------------

  function listenBar() {
    var link = state.spotifyUrl
      ? '<a class="btn sp" target="_blank" rel="noopener" href="' + h(state.spotifyUrl) + '">▶ Open Spotify playlist</a>'
      : '<span class="btn sp soon" aria-disabled="true">Spotify playlist coming soon</span>';
    return '<div class="listen">' + link + '</div>';
  }

  function songInfo(s, tag) {
    return '<div class="t">' + h(s.title) + (tag || '') + '</div><div class="a">' + h(s.artist) + '</div>';
  }

  function nameField(id) {
    return '<label class="field"><span>Your nickname</span><input type="text" id="' + id +
      '" maxlength="40" autocomplete="nickname" value="' + h(store.get('name', '')) + '">' +
      '<span class="msg" id="' + id + '-msg"></span></label>';
  }

  /** names: strings, or {name, note} where the note is shown after the name. done: names to mark with a tick. */
  function namesList(title, names, done) {
    if (!names || !names.length) return '';
    var doneKeys = (done || []).map(normName);
    return '<div class="card"><h3 class="small">' + h(title) + '</h3><ul class="names">' +
      names.map(function (n) {
        var name = typeof n === 'string' ? n : n.name;
        var isDone = doneKeys.indexOf(normName(name)) >= 0;
        return '<li' + (isDone ? ' class="done"' : '') + '>' + (isDone ? '✓ ' : '') + h(name) +
          (n.note ? ' <span class="muted">' + h(n.note) + '</span>' : '') + '</li>';
      }).join('') + '</ul></div>';
  }

  // ---- Song slots (submit, change, swap) -------------------------------------------------
  //
  // A slot has a title and an artist. When both are filled in, the page asks the backend to
  // search Spotify and shows the top match, so that the player can check it. "Not this one"
  // shows the next match. "Paste a Spotify link instead" lets the player give the track themselves.

  function slotBlock(i, s, per) {
    s = s || {};
    return '<fieldset class="slot" data-slot="' + i + '">' + (per > 1 ? '<legend>Song ' + (i + 1) + '</legend>' : '') +
      '<div class="two"><label class="field"><span>Song title</span><input type="text" data-f="title" maxlength="120" value="' +
      h(s.title || '') + '"></label><label class="field"><span>Artist</span><input type="text" data-f="artist" maxlength="120" value="' +
      h(s.artist || '') + '"></label></div>' +
      '<input type="hidden" data-f="track" value="' + h(s.track || '') + '">' +
      '<input type="hidden" data-f="image" value="' + h(s.image || '') + '">' +
      '<div class="match" aria-live="polite"></div>' +
      '<label class="field link-field" hidden><span>Spotify link</span><input type="url" data-f="url" inputmode="url" ' +
      'placeholder="https://open.spotify.com/track/…"><small>In Spotify, choose Share → Copy Song Link and paste it here.</small></label>' +
      '</fieldset>';
  }

  function readSlot(el) {
    var linkField = $('.link-field', el);
    return {
      title: $('[data-f=title]', el).value,
      artist: $('[data-f=artist]', el).value,
      track: linkField.hidden ? $('[data-f=track]', el).value : '',
      image: $('[data-f=image]', el).value,
      url: linkField.hidden ? '' : $('[data-f=url]', el).value
    };
  }

  function wireSlot(el) {
    var title = $('[data-f=title]', el);
    var artist = $('[data-f=artist]', el);
    var track = $('[data-f=track]', el);
    var image = $('[data-f=image]', el);
    var url = $('[data-f=url]', el);
    var linkField = $('.link-field', el);
    var match = $('.match', el);
    var results = [];
    var index = 0;
    var lastQuery = '';
    var seq = 0;
    var LINK_BUTTON = '<button type="button" class="linkish small" data-link>Paste a Spotify link instead</button>';
    el._pendingSearch = null;

    function queryKey() { return normName(title.value) + '|' + normName(artist.value); }

    function showPick() {
      var r = results[index];
      track.value = r.track;
      image.value = r.image || '';
      var sub = [r.artist, r.album].filter(Boolean).join(' · ');
      match.innerHTML = thumb(r) + '<div class="match-info"><div class="small"><b>' + h(r.title) + '</b></div>' +
        '<div class="tiny muted">' + h(sub) + (results.length > 1 ? ' · match ' + (index + 1) + ' of ' + results.length : '') + '</div>' +
        '<div class="match-actions">' + (results.length > 1 ? '<button type="button" class="linkish small" data-next>Not this one</button>' : '') +
        LINK_BUTTON + '</div></div>';
    }

    el._syncBeforeSubmit = function () {
      if (!linkField.hidden || el._pendingSearch) return;
      if (queryKey() !== lastQuery) {
        track.value = '';
        image.value = '';
        lastQuery = '';
        match.innerHTML = '';
      }
    };

    function search() {
      if (!linkField.hidden) return; // the player is giving a link instead
      var t = title.value.trim();
      var a = artist.value.trim();
      if (!t || !a) return;
      if (queryKey() === lastQuery) return;
      var form = el.closest('form');
      if (form && form._submitting) {
        // The player clicked Save directly from this field: let the save request handle Spotify lookup once.
        track.value = '';
        image.value = '';
        lastQuery = '';
        match.innerHTML = '';
        return;
      }
      lastQuery = queryKey();
      var mySeq = ++seq;
      track.value = '';
      image.value = '';
      match.innerHTML = '<span class="small muted">Looking for this song on Spotify…</span>';
      var req = findSong(t, a).then(function (list) {
        if (mySeq !== seq) return;
        el._pendingSearch = null;
        results = list;
        index = 0;
        if (list.length) showPick();
        else match.innerHTML = '<span class="small msg err">We could not find this song on Spotify. Check the title and artist, or paste a Spotify link.</span> ' + LINK_BUTTON;
      }).catch(function (err) {
        if (mySeq !== seq) return;
        el._pendingSearch = null;
        lastQuery = '';
        match.innerHTML = '<span class="small msg err">' + h(err.message) + '</span> ' + LINK_BUTTON;
      });
      el._pendingSearch = req;
    }

    function useLink() {
      linkField.hidden = false;
      el._pendingSearch = null;
      track.value = '';
      image.value = '';
      match.innerHTML = '<button type="button" class="linkish small" data-search>Search Spotify instead</button>';
      url.focus();
    }

    function useSearch() {
      linkField.hidden = true;
      url.value = '';
      lastQuery = '';
      lastLinkVal = '';
      match.innerHTML = '';
      search();
    }

    /** Shows the track for a pasted Spotify link, and fills in a blank title or artist from it. */
    var lastLinkVal = '';
    function linkPreview() {
      var raw = url.value.trim();
      if (raw === lastLinkVal) return;
      lastLinkVal = raw;
      var back = '<div class="match-actions"><button type="button" class="linkish small" data-search>Search Spotify instead</button></div>';
      var id = trackId(raw);
      var isShort = !id && isShortSpotifyUrl(raw);
      image.value = '';
      if (!id && !isShort) {
        match.innerHTML = (raw ? '<span class="small msg err">That doesn\'t look like a Spotify track link yet.</span>' : '') + back;
        return;
      }
      match.innerHTML = thumb(id ? { track: id } : {}) + '<div class="match-info"><div class="small muted">Checking the track on Spotify…</div>' + back + '</div>';
      lookupTrack(raw).then(function (d) {
        if (raw !== lastLinkVal) return;
        var info = d.result;
        var shown = info || { track: d.track, url: 'https://open.spotify.com/track/' + d.track };
        image.value = (info && info.image) || '';
        var about = info
          ? '<div class="small"><b>' + h(info.title) + '</b></div><div class="tiny muted">' +
            h([info.artist, info.album].filter(Boolean).join(' · ')) + '</div>'
          : '<div class="small">The Spotify link looks right.</div>';
        match.innerHTML = thumb(shown) + '<div class="match-info">' + about + back + '</div>';
        if (info) {
          if (!title.value.trim() && info.title) title.value = info.title;
          if (!artist.value.trim() && info.artist) artist.value = info.artist;
        }
      }).catch(function (err) {
        if (raw !== lastLinkVal) return;
        if (id) {
          match.innerHTML = thumb({ track: id }) + '<div class="match-info"><div class="small">The Spotify link looks right.</div>' + back + '</div>';
        } else {
          match.innerHTML = '<span class="small msg err">' + h(err.message) + '</span>' + back;
        }
      });
    }

    match.addEventListener('click', function (ev) {
      var b = ev.target.closest('button');
      if (!b) return;
      if (b.hasAttribute('data-next')) { index = (index + 1) % results.length; showPick(); }
      if (b.hasAttribute('data-link')) useLink();
      if (b.hasAttribute('data-search')) useSearch();
    });
    title.addEventListener('change', search);
    artist.addEventListener('change', search);
    url.addEventListener('input', linkPreview);
    url.addEventListener('change', linkPreview);

    // When a saved song is being changed, show its current Spotify track instead of searching again.
    // If a migrated song has title & artist but no Spotify track yet, run a search right away so the player can confirm it.
    if (track.value) {
      lastQuery = queryKey();
      match.innerHTML = thumb({ track: track.value, image: image.value }) +
        '<div class="match-info"><div class="small">This is the Spotify track saved now.</div>' +
        '<div class="match-actions"><button type="button" class="linkish small" data-search>Search Spotify again</button>' + LINK_BUTTON + '</div></div>';
    } else if (title.value.trim() && artist.value.trim()) {
      search();
    }
  }

  /** Prevents blur-on-Save from firing a duplicate Spotify search, and waits for any search already in flight. */
  function wireSlotFormSubmit(form, btn, msgEl, onReady) {
    var timer = null;
    function markSubmitting() {
      form._submitting = true;
      clearTimeout(timer);
      timer = setTimeout(function () { form._submitting = false; }, 400);
    }
    if (btn) btn.addEventListener('pointerdown', markSubmitting);
    form.addEventListener('keydown', function (ev) {
      if (ev.key === 'Enter' && ev.target && ev.target.tagName === 'INPUT') markSubmitting();
    });
    form.onsubmit = function (ev) {
      ev.preventDefault();
      var slots = $$('.slot', form);
      var pending = slots.map(function (el) { return el._pendingSearch; }).filter(Boolean);
      function finish() {
        slots.forEach(function (el) { if (el._syncBeforeSubmit) el._syncBeforeSubmit(); });
        onReady();
      }
      if (!pending.length) {
        finish();
        return;
      }
      if (btn) btn.disabled = true;
      if (msgEl) setMsg(msgEl, 'Saving…');
      Promise.all(pending).then(finish, finish);
    };
  }

  /** A name box and one slot for each song. If entry is given, the form starts filled in with it. */
  function entryForm(opts) {
    var per = state.perPerson;
    var bySlot = {};
    if (opts.entry) opts.entry.songs.forEach(function (s) { bySlot[s.slot] = s; });
    var html = '<form class="entry-form" novalidate' + (opts.entry ? '' : ' data-new') + '><label class="field"><span>Your nickname</span>' +
      '<input type="text" name="player" maxlength="40" autocomplete="nickname" value="' +
      h(opts.entry ? opts.entry.name : store.get('name', '')) + '">' +
      '<small>Choose a nickname that nobody else in the family uses.</small><span class="msg name-msg"></span></label>';
    for (var i = 0; i < per; i++) html += slotBlock(i, bySlot[i + 1], per);
    return html + '<div class="row"><button class="primary" type="submit">' + h(opts.button) + '</button></div><p class="msg"></p></form>';
  }

  function wireEntryForm(form, onSubmit) {
    $$('.slot', form).forEach(wireSlot);
    // On a new entry, warn as soon as the nickname matches someone who has already submitted.
    if (form.hasAttribute('data-new')) {
      var input = form.elements.player;
      var nameMsg = $('.name-msg', form);
      var check = function () {
        var key = normName(input.value);
        var taken = key && (state.submitters || []).some(function (s) { return normName(s.name) === key; });
        setMsg(nameMsg, taken ? 'Someone has already entered songs as "' + input.value.trim() + '". If they are ' +
          'yours, use "Change your songs" below. If not, add your last initial or choose another nickname.' : '', 'err');
      };
      form._checkName = check;
      input.addEventListener('input', check);
      check();
    }
    wireSlotFormSubmit(form, $('button[type=submit]', form), formMsg(form), function () {
      onSubmit({ name: form.elements.player.value, songs: $$('.slot', form).map(readSlot) });
    });
  }

  function countText(count, per) {
    return count >= per ? (per > 1 ? 'All ' + per + ' of your songs are entered.' : 'Your song is entered.')
      : 'You have entered ' + count + ' of ' + per + ' songs.';
  }

  // ---- Phase 1: submit -------------------------------------------------------------------

  function submittersHtml() {
    var per = state.perPerson;
    var subs = state.submitters || [];
    return '<p class="muted small">' + (state.songCount ? plural(state.songCount, 'song') + ' from ' +
      plural(subs.length, 'player') + ' so far.' : 'No songs yet. Be the first!') + '</p>' +
      namesList('Submitted so far', subs.map(function (s) {
        return { name: s.name, note: s.count < per ? s.count + ' of ' + per : '' };
      }));
  }

  function updateSubmitters() {
    var wrap = $('#submitters-wrap');
    if (wrap) wrap.innerHTML = submittersHtml();
    var form = $('#submit-card .entry-form[data-new]');
    if (form && form._checkName) form._checkName();
  }

  function upsertSubmitterState(oldName, newName, newCount) {
    var subs = (state.submitters || []).slice();
    var oldKey = normName(oldName);
    var oldCount = 0;
    subs = subs.filter(function (s) {
      if (oldKey && normName(s.name) === oldKey) { oldCount = s.count; return false; }
      return true;
    });
    subs.push({ name: newName, count: newCount });
    subs.sort(function (a, b) { return a.name.toLowerCase() < b.name.toLowerCase() ? -1 : 1; });
    state.submitters = subs;
    state.songCount = Math.max(0, (state.songCount || 0) - oldCount + newCount);
    saveCachedState(state);
    updateSubmitters();
  }

  function viewSubmit() {
    var per = state.perPerson;
    var what = per > 1 ? per + ' songs' : 'song';
    var html = '<div class="card" id="submit-card"><h2>Pick ' + (per > 1 ? per + ' songs' : 'a song') +
      ' to share with the Westwood/Steinbrenner family!</h2><ul class="rules">' +
      '<li><b>Any song is welcome. It doesn\'t have to be a holiday song.</b></li>' +
      '<li>Type the title and artist' + (per > 1 ? ' of each one' : '') + '. The site finds the song on Spotify for you to check.</li>' +
      '</ul><h3 class="rules-head">How the contest works</h3><ol class="rules">' +
      '<li><b>Submit:</b> everyone picks ' + (per > 1 ? per + ' songs' : 'a song') + '.</li>' +
      '<li><b>Songs we know:</b> everyone ticks the songs that they already know.</li>' +
      '<li><b>Swap:</b> if many people already know one of your songs, you can swap it for another song. This is optional.</li>' +
      '<li><b>Listen &amp; vote:</b> everyone listens to the playlist and gives out ' + state.budget + ' points, up to ' +
      state.maxPerSong + ' for each song. You can also guess who picked each song.</li>' +
      '<li><b>Reveal:</b> we find out who picked each song — the main prize goes to the song with the most points' +
      (per > 1 ? ', with prizes too for most total points, most divisive song, and best guesser.' : ', with prizes too for most divisive song and best guesser.') + '</li>' +
      '</ol><p class="muted small">Nobody can see who picked a song until the reveal.</p>' +
      entryForm({ button: 'Submit my ' + what }) + '</div>';
    html += '<div class="card"><details class="more" id="change"><summary>Already submitted? Change your ' + what + '</summary>' +
      '<div class="row"><input type="text" id="find-name" class="grow" placeholder="Your nickname" autocomplete="nickname" style="max-width:260px" value="' +
      h(store.get('name', '')) + '"><button class="ghost" id="find-go">Find my ' + what + '</button></div>' +
      '<p class="msg" id="find-msg"></p><div id="edit-area"></div></details></div>';
    html += '<div id="submitters-wrap">' + submittersHtml() + '</div>';
    app.innerHTML = html;

    var form = $('#submit-card .entry-form');
    wireEntryForm(form, function (entry) {
      act($('button[type=submit]', form), formMsg(form), { action: 'submit', name: entry.name, songs: entry.songs }, function (data) {
        store.set('name', data.name);
        lookups = {};
        store.remove('entry');
        upsertSubmitterState('', data.name, data.count);
        var findInput = $('#find-name');
        if (findInput) findInput.value = data.name;
        $('#submit-card').innerHTML = '<h2>Thanks, ' + h(data.name) + '!</h2><p>' + countText(data.count, data.per) + ' ' +
          (data.count >= data.per ? 'To change any of them before submissions close' : 'To add the rest before submissions close') +
          ', open <b>Change your ' + what + '</b> below and enter your nickname. Use the same nickname in the later rounds too.</p>' +
          '<button class="ghost" id="done">Done</button>';
        $('#done').onclick = function () {
          viewSubmit();
          apiGet().then(applyFreshState).catch(function () {});
        };
      });
    });

    var changeDetails = $('#change');
    changeDetails.addEventListener('toggle', function () {
      if (!changeDetails.open) return;
      var n = $('#find-name').value.trim();
      if (n) findEntry(n);
    });

    $('#find-go').onclick = function () {
      openEditor($('#find-name').value.trim(), $('#edit-area'), $('#find-go'), $('#find-msg'));
    };
  }

  /** The phase 1 editor: finds a player's songs by name and lets them change the songs and the spelling of the name. */
  function openEditor(name, area, button, msgEl) {
    button.disabled = true;
    setMsg(msgEl, 'Looking it up…');
    findEntry(name).then(function (entry) {
      if (!entry) {
        area.innerHTML = '';
        setMsg(msgEl, name ? 'No songs are entered under "' + name + '". Use the nickname that you submitted with (the list is below).' : 'Enter your nickname.', 'err');
        return;
      }
      setMsg(msgEl, '');
      area.innerHTML = '<div style="margin-top:16px">' + entryForm({ entry: entry, button: 'Save changes' }) +
        (state.perPerson > 1 ? '<p class="muted small">To remove a song, clear its title and artist.</p>' : '') + '</div>';
      var form = $('.entry-form', area);
      wireEntryForm(form, function (edited) {
        var oldName = entry.name;
        act($('button[type=submit]', form), formMsg(form),
          { action: 'edit', name: oldName, newName: edited.name, songs: edited.songs }, function (data) {
            entry.name = data.name;
            store.set('name', data.name);
            lookups = {};
            store.remove('entry');
            upsertSubmitterState(oldName, data.name, data.count);
            setMsg(formMsg(form), 'Your changes are saved. ' + countText(data.count, data.per), 'ok');
          });
      });
    }).then(function () { button.disabled = false; });
  }

  // ---- Phase 2: songs we know ------------------------------------------------------------

  function markNameInList(list, name) {
    var key = normName(name);
    if (!key) return list;
    if (list.some(function (n) { return normName(n) === key; })) return list;
    return list.concat([name]).sort(function (a, b) { return a.toLowerCase() < b.toLowerCase() ? -1 : 1; });
  }

  function viewFamiliarity() {
    var initialName = store.get('name', '');
    var initialKey = normName(initialName);
    var initialKnown = initialKey ? getStoredKnown(initialName) : null;
    var ticked = initialKnown || [];
    var loadedKey = initialKnown ? initialKey : '';
    var dirty = false;
    var myCanonicalName = '';
    var html = '<div class="card"><h2>Which of these songs do you already know?</h2>' +
      '<p>Skim the list and tick every song that you already know. In the next round, each player will see how many ' +
      'people knew their songs, and they can swap a song that was too well known.</p><div id="listen-wrap">' + listenBar(state.songs) + '</div></div>';
    html += '<div class="card"><form id="known-form">' + nameField('who') +
      '<ul class="songs">' + state.songs.map(function (s) {
        return '<li data-id="' + h(s.id) + '"><label class="song check"><input type="checkbox" class="tick" value="' + h(s.id) + '"' +
          (ticked.indexOf(s.id) >= 0 ? ' checked' : '') + '>' +
          '<span class="n">' + s.n + '</span>' + thumb(s) + '<span>' + songInfo(s, MINE_TAG) + '</span></label></li>';
      }).join('') + '</ul>' +
      '<div class="row" style="margin-top:12px"><button class="primary" type="submit">Save my list</button>' +
      '<span class="muted small" id="known-count"></span></div><p class="msg"></p></form></div>';
    html += '<div id="players-wrap">' + namesList('Players (' + state.checkedIn.length + ' of ' + state.players.length + ' have saved their list)',
      state.players, state.checkedIn) + '</div>';
    app.innerHTML = html;

    var form = $('#known-form');
    var bottomMsg = formMsg(form);
    function count() {
      var n = $$('.tick:checked', form).length;
      $('#known-count').textContent = plural(n, 'song') + ' ticked';
    }
    function applyKnown(list, ownIds) {
      var set = list || [];
      $$('.tick', form).forEach(function (b) {
        var isOwn = ownIds.indexOf(b.value) >= 0;
        b.disabled = isOwn;
        b.checked = !isOwn && set.indexOf(b.value) >= 0;
      });
      count();
    }
    form.addEventListener('change', function (ev) {
      if (ev.target && ev.target.classList && ev.target.classList.contains('tick')) dirty = true;
      count();
    });
    count();
    // A player's own songs can't be ticked, their saved list populates automatically, and an unknown name gets a warning.
    watchName($('#who'), function (entry, name) {
      myCanonicalName = entry ? entry.name : '';
      var ids = idsOf(entry);
      var key = entry ? normName(entry.name) : '';
      var serverKnown = entry && Array.isArray(entry.known) ? entry.known : null;
      var savedKnown = serverKnown !== null ? serverKnown : (key ? getStoredKnown(entry.name) : null);
      if (serverKnown !== null && key) saveStoredKnown(entry.name, serverKnown);

      tagMine(form, ids);
      var whoMsg = $('#who-msg');
      var switchedPlayer = key !== loadedKey;

      if (savedKnown !== null && (!dirty || (loadedKey && switchedPlayer))) {
        applyKnown(savedKnown, ids);
        loadedKey = key;
        dirty = false;
        setMsg(whoMsg, 'Loaded your saved list (' + plural($$('.tick:checked', form).length, 'song') + ').', 'ok');
      } else if (savedKnown === null && loadedKey && switchedPlayer) {
        applyKnown([], ids);
        loadedKey = '';
        dirty = false;
        warnUnknownName(whoMsg, entry, name);
      } else {
        $$('.tick', form).forEach(function (b) {
          b.disabled = ids.indexOf(b.value) >= 0;
          if (b.disabled) b.checked = false;
        });
        count();
        if (savedKnown !== null && dirty && !loadedKey) {
          whoMsg.className = 'msg ok';
          whoMsg.innerHTML = 'You already have a saved list (' + plural(savedKnown.length, 'song') + '). ' +
            '<button type="button" class="linkish small" data-load-saved>Load saved list</button>';
          var loadBtn = $('[data-load-saved]', whoMsg);
          if (loadBtn) {
            loadBtn.onclick = function () {
              applyKnown(savedKnown, ids);
              loadedKey = key;
              dirty = false;
              setMsg(whoMsg, 'Loaded your saved list (' + plural($$('.tick:checked', form).length, 'song') + ').', 'ok');
            };
          }
        } else {
          warnUnknownName(whoMsg, entry, name);
        }
      }
    });
    form.onsubmit = function (ev) {
      ev.preventDefault();
      var name = $('#who').value.trim();
      var known = $$('.tick:checked', form).map(function (b) { return b.value; });
      act($('button[type=submit]', form), bottomMsg, { action: 'check', name: name, known: known }, function (data) {
        var displayName = myCanonicalName || name;
        store.set('name', displayName);
        saveStoredKnown(displayName, known);
        updateCachedEntry(displayName, { known: known.slice() });
        loadedKey = normName(displayName);
        dirty = false;
        state.checkedIn = markNameInList(state.checkedIn || [], displayName);
        saveCachedState(state);
        var pw = $('#players-wrap');
        if (pw) pw.innerHTML = namesList('Players (' + state.checkedIn.length + ' of ' + state.players.length + ' have saved their list)',
          state.players, state.checkedIn);
        setMsg(bottomMsg, 'Your list is saved (' + plural(data.count, 'song') + '). You can change it until the next round starts.', 'ok');
      });
    };
  }

  // ---- Phase 3: swap ---------------------------------------------------------------------

  function knownBar(count, total) {
    var pct = total ? Math.round(100 * count / total) : 0;
    return '<div class="small muted">Known by <b>' + count + '</b> of ' + total + '</div>' +
      '<div class="bar' + (pct >= 50 ? ' hot' : '') + '"><i style="width:' + pct + '%"></i></div>';
  }

  // The name box is at the top of the page. When a player enters their name, the page highlights
  // their songs in the list and puts the swap buttons on those songs.

  function viewSwap() {
    currentSwapEntry = null;
    var name = store.get('name', '');
    var html = '<div class="card"><h2>Swap a song <span class="muted">(optional)</span></h2>' +
      '<p>The list below shows how many players knew each song. If you are happy with your songs, you don\'t need to do ' +
      'anything. If one of your songs was better known than you hoped, you can swap it for a different song. Other players ' +
      'will see that a song was swapped, but not who swapped it.</p>' +
      '<label class="field"><span>Your nickname</span><span class="row">' +
      '<input type="text" id="find-name" autocomplete="nickname" style="max-width:260px" value="' + h(name) + '">' +
      '<button class="ghost" id="find-go" type="button">Show my songs</button></span></label>' +
      '<p class="msg" id="find-msg"></p></div>';
    html += '<div class="card"><h2>How well known was each song?</h2><p id="fam-checkers">' + plural(state.checkers, 'player') +
      ' said which songs they knew. When players ticked their own songs, those ticks were not counted.</p>' +
      '<ul class="songs" id="fam-list"></ul></div>';
    app.innerHTML = html;
    drawFamList(null);
    $('#find-go').onclick = function () { openSwap($('#find-name').value.trim(), true); };
    $('#find-name').addEventListener('keydown', function (ev) {
      if (ev.key === 'Enter') { ev.preventDefault(); openSwap($('#find-name').value.trim(), true); }
    });
    if (name) openSwap(name, false);
  }

  function applySwapEntry(entry, name, loud) {
    var msg = $('#find-msg');
    currentSwapEntry = entry;
    drawFamList(entry);
    if (!entry) {
      if (loud) setMsg(msg, name ? 'No songs are entered under "' + name + '". Use the nickname that you submitted with.' : 'Enter your nickname.', 'err');
      else setMsg(msg, '');
      return;
    }
    store.set('name', entry.name);
    var numbers = entry.songs.map(function (s) { return s.n; })
      .sort(function (a, b) { return a - b; })
      .map(function (n) { return '#' + n; });
    var list = numbers.length > 1 ? numbers.slice(0, -1).join(', ') + ' and ' + numbers[numbers.length - 1] : numbers[0];
    setMsg(msg, 'Your songs are highlighted in the list below: ' + list + '.', 'ok');
  }

  /** If loud is true, say so when the name has no songs. (It is false when the page quietly tries the remembered name.) */
  var swapSeq = 0;
  function openSwap(name, loud) {
    var mySeq = ++swapSeq;
    var msg = $('#find-msg');
    var cached = !loud && state ? getCachedEntry(name, state.phase) : null;
    var cachedJson = cached ? JSON.stringify(cached) : null;
    if (cached) applySwapEntry(cached, name, false);
    else if (loud) setMsg(msg, 'Looking it up…');
    findEntry(name).then(function (entry) {
      if (mySeq !== swapSeq) return;
      if (cachedJson && entry && JSON.stringify(entry) === cachedJson) return;
      if (cachedJson && $('.swap-form:not([hidden])')) {
        currentSwapEntry = entry;
        return;
      }
      applySwapEntry(entry, name, loud);
    });
  }

  function applySwappedSong(entry, swapped) {
    if (!swapped) { load(); return; }
    (state.songs || []).forEach(function (item) {
      if (item.id !== swapped.id) return;
      item.title = swapped.title;
      item.artist = swapped.artist;
      item.url = swapped.url;
      item.track = swapped.track;
      item.image = swapped.image;
      if (swapped.swapped) {
        item.swapped = true;
        item.orig = swapped.orig;
      } else {
        delete item.swapped;
        delete item.orig;
      }
    });
    if (entry && entry.songs) {
      entry.songs.forEach(function (item) {
        if (item.id !== swapped.id) return;
        item.title = swapped.title;
        item.artist = swapped.artist;
        item.url = swapped.url;
        item.track = swapped.track;
        item.image = swapped.image;
        item.swapped = !!swapped.swapped;
        item.orig = swapped.orig;
      });
      var key = normName(entry.name);
      lookups[key] = Promise.resolve(entry);
      saveCachedEntry(entry.name, state.phase, entry);
    }
    saveCachedState(state);
    currentSwapEntry = entry;
    drawFamList(entry);
  }

  /** Draws the list of songs. entry is the player whose songs get highlighted and swap buttons, or null. */
  function drawFamList(entry) {
    var total = state.checkers;
    var mine = {};
    if (entry) entry.songs.forEach(function (s) { mine[s.id] = s; });
    var list = $('#fam-list');
    if (!list) return;
    list.innerHTML = state.songs.map(function (s) {
      var own = mine[s.id];
      var shown = s.swapped ? s.orig : s;
      return '<li class="song' + (own ? ' is-mine' : '') + '" data-id="' + h(s.id) + '"><span class="n">' + s.n + '</span>' +
        thumb(shown) + '<div>' +
        '<div class="t' + (s.swapped ? ' was' : '') + '">' + h(shown.title) + (own ? '<span class="tag mine">your song</span>' : '') + '</div>' +
        '<div class="a">' + h(shown.artist) + '</div>' +
        (s.swapped ? '<div class="small"><span class="tag swap" style="margin-left:0">swapped</span> The new song is <b>' + h(s.title) + '</b> by ' + h(s.artist) + '.</div>' : '') +
        knownBar(s.known ? s.known.count : 0, total) +
        (own ? '<div class="row" style="margin-top:8px"><button class="ghost small" type="button" data-open>' +
          (own.swapped ? 'Swap it again' : 'Swap this song') + '</button>' +
          (own.swapped ? '<button class="linkish small" type="button" data-undo>Go back to the original song</button>' : '') + '</div>' : '') +
        '</div>' +
        (own ? '<form class="swap-form" hidden novalidate>' + slotBlock(0, null, 1) +
          '<div class="row"><button class="primary" type="submit">Swap to this song</button>' +
          '<button class="ghost" type="button" data-cancel>Cancel</button></div><p class="msg"></p></form>' : '') +
        '</li>';
    }).join('');

    $$('.song.is-mine', list).forEach(function (li) {
      var s = mine[li.getAttribute('data-id')];
      var form = $('.swap-form', li);
      var msg = formMsg(form);
      wireSlot($('.slot', form));
      $('[data-open]', li).onclick = function () { form.hidden = false; $('[data-f=title]', form).focus(); };
      $('[data-cancel]', li).onclick = function () { form.hidden = true; setMsg(msg, ''); };
      var submitBtn = $('button[type=submit]', form);
      wireSlotFormSubmit(form, submitBtn, msg, function () {
        var body = readSlot($('.slot', form));
        body.action = 'swap';
        body.name = entry.name;
        body.id = s.id;
        act(submitBtn, msg, body, function (data) { applySwappedSong(entry, data.song); });
      });
      var undo = $('[data-undo]', li);
      if (undo) {
        undo.onclick = function () {
          form.hidden = false;
          act(undo, msg, { action: 'swap', name: entry.name, id: s.id, track: s.orig.track, image: s.orig.image, title: s.orig.title, artist: s.orig.artist },
            function (data) { applySwappedSong(entry, data.song); });
        };
      }
    });
  }

  // ---- Phase 4: listen & vote ------------------------------------------------------------

  function viewVote() {
    var budget = state.budget, maxPer = state.maxPerSong;
    var initialName = store.get('name', '');
    var initialKey = normName(initialName);
    var initialBallot = initialKey ? getStoredBallot(initialName) : null;
    var pts = {};
    var guesses = {};
    var mineIds = [];
    var myName = '';
    var loadedKey = initialBallot ? initialKey : '';
    var dirty = false;
    var playerKeys = state.players.map(normName);

    function loadBallotIntoState(ballot) {
      var saved = ballot || { points: {}, guesses: {} };
      var remaining = budget;
      var me = normName(myName);
      pts = {};
      guesses = {};
      state.songs.forEach(function (s) {
        var own = mineIds.indexOf(s.id) >= 0;
        var p = own ? 0 : Math.max(0, Math.min(maxPer, remaining, Number((saved.points || {})[s.id] || 0)));
        pts[s.id] = p;
        remaining -= p;
        var g = !own && (saved.guesses || {})[s.id];
        if (g && playerKeys.indexOf(normName(g)) >= 0 && (!me || normName(g) !== me)) guesses[s.id] = g;
      });
    }
    loadBallotIntoState(initialBallot);

    var html = '<div class="card"><h2>Listen &amp; vote</h2><ul class="rules">' +
      '<li>You have <b>' + plural(budget, 'point') + '</b> to give out, and you can give at most ' +
      '<b>' + maxPer + '</b> to any one song.</li>' +
      '<li>For each song, you can also guess who picked it. Each player picked ' + plural(state.perPerson, 'song') +
      '. At the reveal, we find out who guessed the most songs right.</li>' +
      '<li>If you vote again, your new votes and guesses replace the old ones.</li></ul><div id="listen-wrap">' + listenBar(state.songs) + '</div></div>';
    var options = '<option value="">Not sure</option>' + state.players.map(function (p) {
      return '<option value="' + h(p) + '">' + h(p) + '</option>';
    }).join('');
    html += '<form id="vote-form" class="card">' + nameField('who') +
      '<ul class="songs">' + state.songs.map(function (s) {
        return '<li class="song" data-id="' + h(s.id) + '"><span class="n">' + s.n + '</span>' + thumb(s) + '<div>' +
          songInfo(s, MINE_TAG) +
          '<div class="vote-tools"><span class="small muted own-note" hidden>This is your song, so you can\'t vote for it.</span>' +
          '<span class="stepper"><button type="button" data-d="-1" aria-label="One point less">−</button><output>0</output>' +
          '<button type="button" data-d="1" aria-label="One point more">+</button></span>' +
          '<label class="guess"><span>Who picked it?</span><select>' + options + '</select></label></div></div></li>';
      }).join('') + '</ul>' +
      '<div class="dock"><div class="grow"><div class="small"><b id="left"></b> <span class="muted" id="guessed"></span></div>' +
      '<div class="pips" id="pips"></div></div>' +
      '<button class="primary" type="submit">Save my votes</button><p class="msg" style="flex-basis:100%;margin:0"></p></div></form>';
    html += '<div id="players-wrap">' + namesList('Players (' + state.voted.length + ' of ' + state.players.length + ' have voted)', state.players, state.voted) + '</div>';
    app.innerHTML = html;

    var form = $('#vote-form');
    function used() { return Object.keys(pts).reduce(function (a, k) { return a + pts[k]; }, 0); }
    function refresh() {
      var u = used();
      // How many songs each name is guessed for, shown in the menus to help spread the guesses out.
      var counts = {};
      Object.keys(guesses).forEach(function (id) { var k = normName(guesses[id]); counts[k] = (counts[k] || 0) + 1; });
      var me = normName(myName);
      $$('.song[data-id]', form).forEach(function (li) {
        var id = li.getAttribute('data-id');
        var own = mineIds.indexOf(id) >= 0;
        var st = $('.stepper', li);
        st.hidden = own;
        $('.own-note', li).hidden = !own;
        st.querySelector('output').textContent = pts[id];
        st.classList.toggle('on', pts[id] > 0);
        st.querySelector('[data-d="-1"]').disabled = pts[id] <= 0;
        st.querySelector('[data-d="1"]').disabled = pts[id] >= maxPer || u >= budget;
        var guess = $('.guess', li);
        guess.hidden = own;
        var sel = $('select', guess);
        $$('option', sel).forEach(function (o) {
          if (!o.value) return;
          var k = normName(o.value);
          o.disabled = !!me && k === me;
          o.textContent = o.value + (counts[k] ? ' (' + plural(counts[k], 'song') + ' so far)' : '');
        });
        sel.value = guesses[id] || '';
        sel.classList.toggle('on', !!guesses[id]);
      });
      var left = budget - u;
      var guessable = state.songs.length - mineIds.length;
      var nGuessed = Object.keys(guesses).length;
      $('#guessed').textContent = nGuessed ? '· ' + nGuessed + ' of ' + guessable + ' songs guessed' : '';
      $('#left').textContent = left === 0 ? 'You have given out all ' + budget + ' points.' : left + ' of ' + budget + ' points left';
      var pips = '';
      for (var i = 0; i < budget && budget <= 40; i++) pips += '<i' + (i < u ? '' : ' class="left"') + '></i>';
      $('#pips').innerHTML = pips;
    }
    form.addEventListener('click', function (ev) {
      var b = ev.target.closest('button[data-d]');
      if (!b) return;
      dirty = true;
      var id = b.closest('.song').getAttribute('data-id');
      pts[id] = Math.max(0, Math.min(maxPer, pts[id] + Number(b.getAttribute('data-d'))));
      if (used() > budget) pts[id]--;
      refresh();
    });
    form.addEventListener('change', function (ev) {
      if (!ev.target.matches('.guess select')) return;
      dirty = true;
      var id = ev.target.closest('.song').getAttribute('data-id');
      if (ev.target.value) guesses[id] = ev.target.value;
      else delete guesses[id];
      refresh();
    });
    refresh();

    // When a player types their name, lock their own songs and populate any previously saved votes/guesses.
    watchName($('#who'), function (entry, name) {
      mineIds = idsOf(entry);
      myName = entry ? entry.name : '';
      var key = entry ? normName(entry.name) : '';
      var serverBallot = entry && entry.ballot && typeof entry.ballot === 'object' ? entry.ballot : null;
      var savedBallot = serverBallot !== null ? serverBallot : (key ? getStoredBallot(entry.name) : null);
      if (serverBallot !== null && key) saveStoredBallot(entry.name, serverBallot);

      var whoMsg = $('#who-msg');
      var switchedPlayer = key !== loadedKey;
      tagMine(form, mineIds);

      if (savedBallot !== null && (!dirty || (loadedKey && switchedPlayer))) {
        loadBallotIntoState(savedBallot);
        loadedKey = key;
        dirty = false;
        refresh();
        setMsg(whoMsg, 'Loaded your saved votes (' + plural(used(), 'point') + ').', 'ok');
      } else if (savedBallot === null && loadedKey && switchedPlayer) {
        loadBallotIntoState(null);
        loadedKey = '';
        dirty = false;
        refresh();
        warnUnknownName(whoMsg, entry, name);
      } else {
        mineIds.forEach(function (id) { pts[id] = 0; delete guesses[id]; });
        Object.keys(guesses).forEach(function (id) {
          if (myName && normName(guesses[id]) === normName(myName)) delete guesses[id];
        });
        refresh();
        if (savedBallot !== null && dirty && !loadedKey) {
          whoMsg.className = 'msg ok';
          whoMsg.innerHTML = 'You already have saved votes. ' +
            '<button type="button" class="linkish small" data-load-saved>Load saved votes</button>';
          var loadBtn = $('[data-load-saved]', whoMsg);
          if (loadBtn) {
            loadBtn.onclick = function () {
              loadBallotIntoState(savedBallot);
              loadedKey = key;
              dirty = false;
              refresh();
              setMsg(whoMsg, 'Loaded your saved votes (' + plural(used(), 'point') + ').', 'ok');
            };
          }
        } else {
          warnUnknownName(whoMsg, entry, name);
        }
      }
    });

    form.onsubmit = function (ev) {
      ev.preventDefault();
      var name = $('#who').value.trim();
      var points = {};
      Object.keys(pts).forEach(function (k) { if (pts[k]) points[k] = pts[k]; });
      var picks = {};
      Object.keys(guesses).forEach(function (k) { picks[k] = guesses[k]; });
      var msg = $('.dock .msg', form);
      act($('button[type=submit]', form), msg, { action: 'vote', name: name, points: points, guesses: picks }, function (data) {
        var displayName = myName || name;
        var savedBallot = { points: points, guesses: picks };
        store.set('name', displayName);
        saveStoredBallot(displayName, savedBallot);
        updateCachedEntry(displayName, { ballot: savedBallot });
        loadedKey = normName(displayName);
        dirty = false;
        state.voted = markNameInList(state.voted || [], displayName);
        saveCachedState(state);
        var pw = $('#players-wrap');
        if (pw) pw.innerHTML = namesList('Players (' + state.voted.length + ' of ' + state.players.length + ' have voted)', state.players, state.voted);
        var left = budget - data.total;
        var unguessed = state.songs.length - mineIds.length - data.guessed;
        var todo = [];
        if (left) todo.push('You still have ' + plural(left, 'point') + ' left.');
        if (unguessed > 0) todo.push('You have not guessed who picked ' + plural(unguessed, 'song') + '.');
        setMsg(msg, 'Your votes are saved. ' + (todo.length ? todo.join(' ') + ' You can change your votes and save again.' : 'Thanks for voting!'), 'ok');
      });
    };
  }

  // ---- Phase 5: reveal -------------------------------------------------------------------

  function divisiveRow(d) {
    return '<li><span class="rank r' + d.rank + '">' + d.rank + '</span><div><b>' + h(d.title) + '</b>' +
      '<div class="small muted">' + (d.artist ? h(d.artist) + ' · ' : '') + 'picked by ' + h(d.submitter) +
      (d.votes && d.votes.length ? ' · scores: ' + d.votes.join(', ') : '') + '</div></div>' +
      '<span class="pts"><b>' + Number(d.divisiveness).toFixed(2) + '</b> <span>spread</span></span></li>';
  }

  function divisiveCard(list) {
    if (!list || !list.length) return '';
    var top = list.filter(function (d) { return d.rank <= 5; });
    if (top.length > 8) top = list.slice(0, 5);
    var rest = list.slice(top.length);
    return '<div class="card"><h2>Most divisive songs</h2>' +
      '<p class="muted small">Songs that split the room — highest spread in points across voters (standard deviation).</p>' +
      '<ol class="totals">' + top.map(divisiveRow).join('') + '</ol>' +
      (rest.length ? '<details class="more" style="margin-top:10px"><summary>Show all ' + list.length + ' songs</summary>' +
        '<ol class="totals">' + rest.map(divisiveRow).join('') + '</ol></details>' : '') + '</div>';
  }

  var REVEAL_TITLES = ['', 'Best guessers', 'Most divisive songs', 'Player totals', 'Winning song'];
  var REVEAL_SUBS = ['', 'Reveal 1 of 4', 'Reveal 2 of 4', 'Reveal 3 of 4', 'The grand finale'];

  function showCurtain(step) {
    var old = $('.curtain');
    if (old) old.remove();
    if (step < 1) return;
    var reduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    var el = document.createElement('div');
    el.className = 'curtain' + (step >= 4 ? ' grand' : '');
    el.setAttribute('role', 'dialog');
    el.setAttribute('aria-modal', 'true');
    el.setAttribute('aria-label', REVEAL_TITLES[step] || 'Reveal');
    el.innerHTML = '<div class="curtain-half curtain-l"></div><div class="curtain-half curtain-r"></div>' +
      '<div class="curtain-crest">' +
      '<div class="curtain-icon" aria-hidden="true">' + (step >= 4 ? '🏆' : '✦') + '</div>' +
      '<div class="curtain-sub">' + h(REVEAL_SUBS[step] || '') + '</div>' +
      '<div class="curtain-label">' + h(REVEAL_TITLES[step] || 'Reveal') + '</div>' +
      '<button type="button" class="curtain-btn">Open the curtain</button>' +
      '</div>';
    document.body.appendChild(el);
    var btn = $('.curtain-btn', el);
    btn.focus();
    function openCurtain() {
      if (el.classList.contains('open')) return;
      if (reduced) { el.remove(); return; }
      el.classList.add('open');
      setTimeout(function () { if (el.parentNode) el.remove(); }, 1150);
    }
    btn.onclick = openCurtain;
    el.onclick = function (ev) { if (ev.target !== btn) openCurtain(); };
  }

  function wireRevealCheck(btn, msgEl, currentStep) {
    if (!btn) return;
    btn.onclick = function () {
      btn.disabled = true;
      setMsg(msgEl, 'Checking…');
      apiGet().then(function (data) {
        saveCachedState(data);
        lastLoad = Date.now();
        if (data.phase !== state.phase || data.revealStep !== currentStep) {
          state = data;
          drawView();
        } else {
          setMsg(msgEl, currentStep === 0
            ? 'Not revealed yet — check again when the host starts the reveal.'
            : 'Next award is not unlocked yet — check again in a moment.');
          btn.disabled = false;
        }
      }).catch(function (err) {
        setMsg(msgEl, err.message, 'err');
        btn.disabled = false;
      });
    };
  }

  function playerTotalsCard(players) {
    if (!(state.perPerson > 1 && players.length)) return '';
    return '<div class="card"><h2>Player totals</h2>' +
      '<p class="muted small">Combined points across each player\'s songs.</p><ol class="totals">' + players.map(function (p) {
        var sub = p.songs ? '<div class="small muted">' +
          p.songs.map(function (s) { return h(s.title) + ' (' + s.points + ')'; }).join(' · ') + '</div>' : '';
        return '<li><span class="rank r' + p.rank + '">' + p.rank + '</span><div><b>' + h(p.name) + '</b>' + sub + '</div>' +
          '<span class="pts"><b>' + p.points + '</b></span></li>';
      }).join('') + '</ol></div>';
  }

  function guessersCard(guessing) {
    if (!guessing.length) return '';
    return '<div class="card"><h2>Best guessers</h2><p class="muted small">How many of the other players\' songs each person matched to the right player.</p>' +
      '<ol class="totals">' + guessing.map(function (g) {
        return '<li><span class="rank r' + g.rank + '">' + g.rank + '</span><div><b>' + h(g.name) + '</b><div class="small muted">' +
          'guessed ' + g.made + ' of ' + plural(g.possible, 'song') + '</div></div>' +
          '<span class="pts"><b>' + g.right + '</b> <span>right</span></span></li>';
      }).join('') + '</ol></div>';
  }

  /**
   * The podium's places, best first: every song ranked 1 to 5 that got points, grouped by rank.
   * Tied songs share a place, so a tie can put more than 5 songs on the podium.
   */
  function podiumPlaces(songs) {
    var places = [];
    songs.forEach(function (s) {
      if (s.rank > 5 || !(s.points > 0)) return;
      var last = places[places.length - 1];
      if (last && last.rank === s.rank) last.songs.push(s);
      else places.push({ rank: s.rank, songs: [s] });
    });
    return places;
  }

  function viewReveal() {
    var step = state.revealStep === undefined ? 4 : state.revealStep;
    if (step === 0) {
      showCurtain(0);
      var votersLine = state.votersCount !== undefined
        ? plural(state.votersCount, 'player') + ' voted. '
        : '';
      app.innerHTML = '<div class="card podium"><div class="crown" aria-hidden="true">🥁</div>' +
        '<p class="podium-label">Voting is closed</p>' +
        '<h2>Waiting for the live reveal</h2>' +
        '<p class="muted">' + votersLine + 'Results will unlock here as the host reveals them.</p>' +
        '<div class="row" style="justify-content:center;margin-top:16px">' +
        '<button class="primary" type="button" id="reveal-check">Check for reveal</button></div>' +
        '<p class="msg" id="reveal-msg"></p></div>';
      wireRevealCheck($('#reveal-check'), $('#reveal-msg'), 0);
      return;
    }

    var r = state.results || {};
    var songs = r.songs || [];
    var players = r.players || [];
    var divisive = r.divisive || [];
    var guessing = r.guessing || [];

    if (step < 4) {
      var stages = ['Best guessers', 'Most divisive', 'Player totals', 'Winning song'];
      var pills = '<ol class="reveal-steps">' + stages.map(function (label, i) {
        var n = i + 1;
        var cls = n < step ? 'done' : n === step ? 'now' : '';
        return '<li class="' + cls + '">' + (n <= step ? '✓ ' : '') + h(label) + '</li>';
      }).join('') + '</ol>';
      var html = '<div class="card podium"><p class="podium-label">Live reveal · ' + step + ' of 4 unlocked</p>' +
        '<h2>' + h(stages[step - 1]) + '</h2>' + pills +
        '<div class="row" style="justify-content:center;margin-top:14px">' +
        '<button class="primary" type="button" id="reveal-check">Reveal next award</button></div>' +
        '<p class="msg" id="reveal-msg"></p></div>';
      // Show newest unlocked award at the top so nobody has to scroll past earlier ones.
      if (step >= 3) html += playerTotalsCard(players);
      if (step >= 2) html += divisiveCard(divisive);
      html += guessersCard(guessing) || '<div class="card"><h2>Best guessers</h2><p class="muted small">Nobody entered guesses this round.</p></div>';
      app.innerHTML = html;
      wireRevealCheck($('#reveal-check'), $('#reveal-msg'), step);
      showCurtain(step);
      return;
    }

    var places = podiumPlaces(songs);
    var extras = [];
    var topPlayer = state.perPerson > 1 && players[0] && players[0].points > 0 ? players[0] : null;
    if (topPlayer) {
      var topPlayers = players.filter(function (p) { return p.rank === 1; });
      extras.push('Most total points: <b>' + topPlayers.map(function (p) { return h(p.name); }).join(' &amp; ') + '</b> (' + plural(topPlayer.points, 'point') + ')');
    }
    var topDiv = divisive[0] && divisive[0].divisiveness > 0 ? divisive[0] : null;
    if (topDiv) {
      var topDivs = divisive.filter(function (d) { return d.rank === 1; });
      extras.push('Most divisive: ' + topDivs.map(function (d) { return '<b>' + h(d.title) + '</b>'; }).join(' &amp; ') +
        ' (' + Number(topDiv.divisiveness).toFixed(2) + ')');
    }
    var topGuesser = guessing[0] && guessing[0].right > 0 ? guessing[0] : null;
    if (topGuesser) {
      var topGuessers = guessing.filter(function (g) { return g.rank === 1; });
      extras.push('Best guesser: <b>' + topGuessers.map(function (g) { return h(g.name); }).join(' &amp; ') + '</b> (' + topGuesser.right + ' right)');
    }

    var restHtml = '<div class="card"><div class="row" style="justify-content:space-between"><h2>Song rankings</h2>' +
      '<button class="ghost" id="csv">Download CSV</button></div>' +
      '<p class="muted small">' + plural(r.voters.length, 'player') + ' voted, and ' + plural(r.checkers, 'player') +
      ' said which songs they knew.</p>' + listenBar(songs) + '<div style="margin-top:12px">' +
      songs.map(resultRow).join('') + '</div></div>' +
      LikedMap.html(songs, players.map(function (p) { return p.name; })) +
      playerTotalsCard(players) + divisiveCard(divisive) + guessersCard(guessing);

    if (!places.length) {
      app.innerHTML = restHtml;
      LikedMap.wire(app);
      $('#csv').onclick = function () { downloadCsv(songs, players); };
      showCurtain(4);
      return;
    }

    // Visual stepped podium order (Olympic layout: 4th, 2nd, 1st, 3rd, 5th place — filtered to the places in use)
    var podiumOrder = [3, 1, 0, 2, 4].filter(function (idx) { return idx < places.length; });
    var topN = Math.min(5, places.reduce(function (n, p) { return n + p.songs.length; }, 0));
    var revealedCount = 0; // places revealed so far, from the last place up to the winner; tied songs appear together

    function supportersHtml(s) {
      var list = s.supporters || [];
      if (!list.length) return '<div class="small muted">No votes yet.</div>';
      return '<div class="supporters"><span class="sup-label">Supported by</span>' +
        list.map(function (v) {
          return '<span class="sup-chip"><b>' + h(v.name) + '</b> <i>+' + v.points + '</i></span>';
        }).join('') + '</div>';
    }

    function podiumCardHtml(s, isNewest, tied) {
      var isWinner = s.rank === 1;
      return '<article class="podium-entry' + (isWinner ? ' is-winner' : '') + (isNewest ? ' pop-in' : '') + '">' +
        '<div class="podium-entry-head">' +
          '<div class="rank r' + s.rank + '">' + (isWinner ? '🏆' : '#' + s.rank) + (tied ? '<span class="tie">tie</span>' : '') + '</div>' +
          thumb(s) +
          '<div class="podium-entry-meta">' +
            '<div class="t">' + h(s.title) + '</div>' +
            '<div class="a">' + h(s.artist) + '</div>' +
            '<div class="who">picked by <b>' + h(s.submitter) + '</b></div>' +
          '</div>' +
          '<div class="pts"><b>' + s.points + '</b> <span>' + (s.points === 1 ? 'point' : 'points') +
            ' from ' + plural(s.voters, 'voter') + '</span></div>' +
        '</div>' +
        supportersHtml(s) + guessesHtml(s) +
      '</article>';
    }

    function renderPodium() {
      var done = revealedCount >= places.length;
      var next = done ? null : places[places.length - 1 - revealedCount];
      var headerTitle = done
        ? (places[0].songs.length > 1 ? 'Winning songs!' : 'The Top ' + topN + ' Podium')
        : 'Top ' + topN + ' Countdown';

      // Each place is one block. Tied songs stand side by side on it, in rows of up to 3.
      var widths = podiumOrder.map(function (idx) { return Math.min(3, places[idx].songs.length); });
      var pedestals = '<div class="pedestals" aria-label="Top ' + topN + ' podium" style="grid-template-columns:' +
        widths.map(function (w) { return 'minmax(0,' + w + 'fr)'; }).join(' ') + '">' +
        podiumOrder.map(function (idx, i) {
          var place = places[idx];
          var tied = place.songs.length > 1;
          var isRevealed = idx >= places.length - revealedCount;
          var caps = place.songs.map(function (s) {
            if (!isRevealed) return '<div class="ped-cap locked"><span class="ped-q">?</span></div>';
            var pedBg = bgImageStyle(s.image);
            return '<div class="ped-cap">' +
                '<div class="ped-thumb' + (pedBg ? '' : ' no-art') + '"' + pedBg + '></div>' +
                '<div class="ped-title">' + h(s.title) + '</div>' +
                '<div class="ped-who">' + h(s.submitter) + ' · <b>' + s.points + '</b></div>' +
              '</div>';
          }).join('');
          return '<div class="ped p' + place.rank + (isRevealed ? ' lit' : '') + '">' +
            '<div class="ped-caps" style="grid-template-columns:repeat(' + widths[i] + ',minmax(0,1fr))">' + caps + '</div>' +
            '<div class="ped-block"><span class="ped-num">' + (isRevealed && place.rank === 1 ? '🏆' : '#' + place.rank) +
            (tied ? ' <span class="tie">tie</span>' : '') + '</span></div></div>';
        }).join('') + '</div>';

      var controls = done
        ? (extras.length ? '<p class="podium-extras small muted">' + extras.join(' · ') + '</p>' : '')
        : '<div class="row podium-actions">' +
            '<button type="button" class="' + (next.rank === 1 ? 'btn-gold' : 'primary') + '" id="podium-next">' +
              (next.rank === 1
                ? '🏆 Reveal #1 — Winning song' + (next.songs.length > 1 ? 's' : '') + '!'
                : 'Reveal #' + next.rank + (next.songs.length > 1 ? ' (' + next.songs.length + '-way tie)' : '')) +
            '</button>' +
            '<button type="button" class="linkish small" id="podium-all">Reveal all</button>' +
          '</div>';

      var newest = places.length - revealedCount;
      var entries = places.slice(newest).map(function (place, i) {
        return place.songs.map(function (s) { return podiumCardHtml(s, i === 0, place.songs.length > 1); }).join('');
      });

      $('#podium-card').innerHTML =
        '<p class="podium-label">' + (done ? 'Main prize · Top ' + topN : 'Click to unveil #' + places[places.length - 1].rank + ' to #1') + '</p>' +
        '<h2>' + h(headerTitle) + '</h2>' +
        pedestals + controls +
        (entries.length ? '<div class="podium-feed">' + entries.join('') + '</div>' : '');

      var fullWrap = $('#full-results');
      fullWrap.hidden = !done;

      var nextBtn = $('#podium-next');
      if (nextBtn) {
        nextBtn.onclick = function () {
          revealedCount++;
          renderPodium();
        };
      }
      var allBtn = $('#podium-all');
      if (allBtn) {
        allBtn.onclick = function () {
          revealedCount = places.length;
          renderPodium();
        };
      }
    }

    app.innerHTML = '<div class="card podium" id="podium-card"></div><div id="full-results" hidden>' + restHtml + '</div>';
    renderPodium();
    LikedMap.wire(app);
    $('#csv').onclick = function () { downloadCsv(songs, players); };
    showCurtain(4);
  }

  /** Everyone's "Who picked it?" guesses for one song, right or wrong, grouped by the name they guessed. */
  function guessesHtml(s) {
    var list = s.guesses || [];
    if (!list.length) return '';
    var groups = [], byName = {};
    list.forEach(function (g) {
      var k = normName(g.guess);
      if (!byName[k]) {
        byName[k] = { name: g.guess, right: k === normName(s.submitter), by: [] };
        groups.push(byName[k]);
      }
      byName[k].by.push(g.by);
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

  function resultRow(s) {
    var of = state.results.checkers;
    var body = '';
    if (s.supporters && s.supporters.length) {
      body += '<div class="muted">Votes: ' + s.supporters.map(function (v) {
        return h(v.name) + ' (+' + v.points + ')';
      }).join(', ') + '.</div>';
    }
    body += s.swapped
      ? '<div>This song was swapped in. The original song was <span class="was">' + h(s.orig.title) + ' by ' + h(s.orig.artist) +
        '</span>, which ' + s.known + ' of ' + of + ' players already knew.</div>'
      : '<div class="muted">Known by ' + s.known + ' of ' + of + ' players' +
        (s.knownBy && s.knownBy.length ? ' (' + s.knownBy.map(h).join(', ') + ')' : '') + '.</div>';
    if (s.selfPointsDropped) {
      body += '<div class="muted tiny">' + plural(s.selfPointsDropped, 'point') + ' that the submitter gave to their own song did not count.</div>';
    }
    body += guessesHtml(s);
    return '<div class="result"><div class="head"><div class="rank r' + s.rank + '">' + s.rank + '</div>' + thumb(s) +
      '<div>' + songInfo(s) + '<div class="who">picked by <b>' + h(s.submitter) + '</b></div></div>' +
      '<div class="pts"><b>' + s.points + '</b> <span>' + (s.points === 1 ? 'point' : 'points') + ' from ' + plural(s.voters, 'voter') + '</span></div></div>' +
      '<div class="body">' + body + '</div></div>';
  }

  function downloadCsv(songs, players) {
    var totals = {};
    players.forEach(function (p) { totals[p.name] = p; });
    var cols = ['rank', 'points', 'voters', 'supporters', 'divisiveness', 'vote_scores', 'song_number', 'title', 'artist', 'spotify_url', 'submitter',
      'submitter_total', 'submitter_rank', 'swapped', 'original_title', 'original_artist', 'original_url',
      'known_by_count', 'familiarity_checkers', 'known_by', 'self_points_dropped',
      'guessers', 'guessed_right', 'guessed_right_by', 'most_common_guess', 'all_guesses'];
    var rows = songs.map(function (s) {
      var t = totals[s.submitter] || {};
      var sup = (s.supporters || []).map(function (v) { return v.name + ': ' + v.points; }).join('; ');
      return [s.rank, s.points, s.voters, sup, s.divisiveness !== undefined ? s.divisiveness : '', (s.votes || []).join(' '), s.n, s.title, s.artist, s.url, s.submitter, t.points, t.rank,
        s.swapped ? 'yes' : 'no', s.orig.title, s.orig.artist, s.orig.url, s.known, state.results.checkers,
        (s.knownBy || []).join('; '), s.selfPointsDropped,
        s.guessers || 0, s.guessedRight || 0, (s.guessedRightBy || []).join('; '),
        s.topGuess ? s.topGuess.name + ' (' + s.topGuess.count + ')' : '',
        (s.guesses || []).map(function (g) { return g.by + ': ' + g.guess; }).join('; ')];
    });
    var csv = [cols].concat(rows).map(function (r) {
      return r.map(function (v) {
        var t = String(v === undefined || v === null ? '' : v);
        if (/^[=+\-@]/.test(t)) t = "'" + t; // stops spreadsheet programs from running the text as a formula
        return /[",\n\r]/.test(t) ? '"' + t.replace(/"/g, '""') + '"' : t;
      }).join(',');
    }).join('\r\n');
    var blob = new Blob(['﻿' + csv], { type: 'text/csv;charset=utf-8' });
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = (state.title || 'song-contest').replace(/[^\w\- ]+/g, '').trim().replace(/\s+/g, '_') + '_results.csv';
    document.body.appendChild(a);
    a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
  }

  // ---- Explainer / Reveal Intro video toggle ----------------------------------------------
  var introVideoMode = null;
  var introRevealStepSeen = null;

  function syncIntroVideo() {
    var openBtn = $('#intro-open');
    var player = $('#intro-player');
    var video = $('#intro-video');
    var source = $('#intro-source');
    var thumb = $('#intro-thumb');
    var titleEl = $('#intro-title');
    var subEl = $('#intro-sub');
    var capEl = $('#intro-caption');
    var dlEl = $('#intro-download');
    var heroHead = $('#intro-hero-head');
    if (!openBtn || !player || !video) return;

    var forceReveal = new URLSearchParams(location.search).get('revealIntro') === '1';
    var isReveal = forceReveal || (state && state.phase === 5);
    var step = state && state.phase === 5 ? (state.revealStep === undefined ? 4 : state.revealStep) : 0;
    var wantHero = forceReveal || (state && state.phase === 5 && step === 0);
    var mode = isReveal ? 'reveal' : 'explainer';

    if (introVideoMode !== mode) {
      introVideoMode = mode;
      var src = isReveal ? 'reveal-intro_v4.mp4' : 'intro.mp4';
      var poster = isReveal ? 'reveal-intro_v4-poster.jpg' : 'intro-poster.jpg';
      if (thumb) thumb.style.backgroundImage = 'url(' + poster + ')';
      if (titleEl) titleEl.textContent = isReveal ? 'Watch The Midnight Shift' : 'Watch Santa explain the contest';
      if (subEl) subEl.textContent = isReveal ? '2:14 · Santa introduces all four reveals' : '1-minute video · how the 5 rounds work';
      if (capEl) capEl.textContent = isReveal ? 'The Midnight Shift · 2026 Song Contest' : "Santa's 1-minute intro to the contest";
      if (dlEl) dlEl.href = src;
      openBtn.classList.toggle('is-reveal', isReveal);
      if (source && source.getAttribute('src') !== src) {
        video.pause();
        video.poster = poster;
        video.preload = wantHero ? 'metadata' : 'none';
        source.setAttribute('src', src);
        var captions = video.querySelector('track');
        if (isReveal && !captions) {
          captions = document.createElement('track');
          captions.kind = 'captions';
          captions.label = 'English';
          captions.srclang = 'en';
          captions.src = 'reveal-intro_v4.vtt';
          source.insertAdjacentElement('afterend', captions);
        } else if (!isReveal && captions) {
          captions.remove();
        }
        video.load();
      }
    }

    player.classList.toggle('is-reveal-hero', wantHero);
    if (heroHead) heroHead.hidden = !wantHero;

    var stepKey = mode + ':' + (wantHero ? 'hero' : 'teaser');
    if (introRevealStepSeen !== stepKey) {
      introRevealStepSeen = stepKey;
      if (wantHero) {
        openBtn.hidden = true;
        player.hidden = false;
      } else if (isReveal && video.paused) {
        player.hidden = true;
        openBtn.hidden = false;
      }
    }
  }

  (function wireIntroVideo() {
    var openBtn = $('#intro-open');
    var player = $('#intro-player');
    var video = $('#intro-video');
    var closeBtn = $('#intro-close');
    if (!openBtn || !player || !video) return;
    openBtn.onclick = function () {
      openBtn.hidden = true;
      player.hidden = false;
      video.play().catch(function () { /* user can press native play */ });
    };
    if (closeBtn) {
      closeBtn.onclick = function () {
        video.pause();
        player.hidden = true;
        openBtn.hidden = false;
      };
    }
    syncIntroVideo();
  })();

  load({ initial: true });
})();
