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
    }
  };

  function videoId(url) {
    var s = String(url || '').trim();
    if (/^[A-Za-z0-9_-]{11}$/.test(s)) return s;
    var m = s.match(/(?:youtube(?:-nocookie)?\.com\/(?:.*[?&]v=|(?:embed|shorts|live|v)\/)|youtu\.be\/)([A-Za-z0-9_-]{11})/);
    return m ? m[1] : '';
  }

  function thumb(video, href) {
    var style = video ? ' style="background-image:url(https://i.ytimg.com/vi/' + h(video) + '/mqdefault.jpg)"' : '';
    return '<a class="thumb" href="' + h(href || 'https://www.youtube.com/watch?v=' + video) +
      '" target="_blank" rel="noopener" aria-label="Open on YouTube"' + style + '></a>';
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

  function apiGet() {
    return fetch(API + (API.indexOf('?') >= 0 ? '&' : '?') + 'action=state', { redirect: 'follow' })
      .then(readJson);
  }

  function apiPost(body) {
    // A text/plain body keeps this a "simple" request, so the browser doesn't send a preflight
    // request, which Apps Script can't answer.
    return fetch(API, {
      method: 'POST',
      redirect: 'follow',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify(body)
    }).then(readJson);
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
  function findEntry(name) {
    var key = normName(name);
    if (!key) return Promise.resolve(null);
    if (!lookups[key]) {
      lookups[key] = apiPost({ action: 'lookup', name: name })
        .then(function (d) { return d.entry; })
        .catch(function () { delete lookups[key]; return null; });
    }
    return lookups[key];
  }

  /** The YouTube videos that match a title and artist, as [{video, title, channel}]. */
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

  /** Calls onEntry(entry or null, name) for the name that is already in the box, and again whenever it changes. */
  function watchName(input, onEntry) {
    var seq = 0;
    function run() {
      var mySeq = ++seq;
      var name = input.value.trim();
      findEntry(name).then(function (e) { if (mySeq === seq) onEntry(e, name); });
    }
    input.addEventListener('change', run);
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
  }

  function load() {
    if (!API) {
      app.innerHTML = '<div class="card"><h2>Almost ready</h2><p>This site is not connected to a backend yet. ' +
        'Put the Apps Script web app URL in <code>docs/config.js</code> (see the README).</p></div>';
      return;
    }
    lookups = {};
    apiGet().then(function (data) {
      state = data;
      lastLoad = Date.now();
      drawFrame();
      var views = { 1: viewSubmit, 2: viewFamiliarity, 3: viewSwap, 4: viewVote, 5: viewReveal };
      views[state.phase]();
    }).catch(function (err) {
      app.innerHTML = '<div class="card"><h2>Could not reach the contest</h2><p class="msg err">' +
        h(err.message) + '</p><button class="ghost" id="retry">Try again</button></div>';
      $('#retry').onclick = load;
    });
  }

  // When someone comes back to the tab, check whether the host has started a new phase or reveal step.
  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState !== 'visible' || !state || Date.now() - lastLoad < 30000) return;
    apiGet().then(function (data) {
      lastLoad = Date.now();
      if (data.phase !== state.phase || data.revealStep !== state.revealStep) load();
    }).catch(function () { /* keep showing the current page */ });
  });

  // ---- Shared pieces -------------------------------------------------------------------

  function listenBar(songs) {
    var ids = songs.map(function (s) { return s.video; }).filter(Boolean);
    var links = [];
    for (var i = 0; i < ids.length; i += 50) {
      var part = ids.length > 50 ? ' (' + (i + 1) + '–' + Math.min(i + 50, ids.length) + ')' : '';
      links.push('<a class="btn yt" target="_blank" rel="noopener" href="https://www.youtube.com/watch_videos?video_ids=' +
        ids.slice(i, i + 50).join(',') + '">▶ Play all on YouTube' + part + '</a>');
    }
    if (state.spotifyUrl) {
      links.push('<a class="btn sp" target="_blank" rel="noopener" href="' + h(state.spotifyUrl) + '">Spotify playlist</a>');
    } else {
      links.push('<span class="btn sp soon" aria-disabled="true">Spotify playlist coming soon</span>');
    }
    if (state.youtubePlaylistUrl) links.push('<a class="btn ytp" target="_blank" rel="noopener" href="' + h(state.youtubePlaylistUrl) + '">YouTube Music playlist</a>');
    return '<div class="listen">' + links.join('') + '</div>';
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
  // search YouTube and shows the top match, so that the player can check it. "Not this one"
  // shows the next match. "Paste a link instead" lets the player give the video themselves.

  function slotBlock(i, s, per) {
    s = s || {};
    return '<fieldset class="slot" data-slot="' + i + '">' + (per > 1 ? '<legend>Song ' + (i + 1) + '</legend>' : '') +
      '<div class="two"><label class="field"><span>Song title</span><input type="text" data-f="title" maxlength="120" value="' +
      h(s.title || '') + '"></label><label class="field"><span>Artist</span><input type="text" data-f="artist" maxlength="120" value="' +
      h(s.artist || '') + '"></label></div>' +
      '<input type="hidden" data-f="video" value="' + h(s.video || '') + '">' +
      '<div class="match" aria-live="polite"></div>' +
      '<label class="field link-field" hidden><span>YouTube link</span><input type="url" data-f="url" inputmode="url" ' +
      'placeholder="https://www.youtube.com/watch?v=…"><small>Paste the address of the video page.</small></label>' +
      '</fieldset>';
  }

  function readSlot(el) {
    var linkField = $('.link-field', el);
    return {
      title: $('[data-f=title]', el).value,
      artist: $('[data-f=artist]', el).value,
      video: linkField.hidden ? $('[data-f=video]', el).value : '',
      url: linkField.hidden ? '' : $('[data-f=url]', el).value
    };
  }

  function wireSlot(el) {
    var title = $('[data-f=title]', el);
    var artist = $('[data-f=artist]', el);
    var video = $('[data-f=video]', el);
    var url = $('[data-f=url]', el);
    var linkField = $('.link-field', el);
    var match = $('.match', el);
    var results = [];
    var index = 0;
    var lastQuery = '';
    var seq = 0;
    var LINK_BUTTON = '<button type="button" class="linkish small" data-link>Paste a link instead</button>';

    function queryKey() { return normName(title.value) + '|' + normName(artist.value); }

    function showPick() {
      var r = results[index];
      video.value = r.video;
      match.innerHTML = thumb(r.video) + '<div class="match-info"><div class="small"><b>' + h(r.title) + '</b></div>' +
        '<div class="tiny muted">' + h(r.channel) + (results.length > 1 ? ' · match ' + (index + 1) + ' of ' + results.length : '') + '</div>' +
        '<div class="match-actions">' + (results.length > 1 ? '<button type="button" class="linkish small" data-next>Not this one</button>' : '') +
        LINK_BUTTON + '</div></div>';
    }

    function search() {
      if (!linkField.hidden) return; // the player is giving a link instead
      var t = title.value.trim();
      var a = artist.value.trim();
      if (!t || !a) return;
      if (queryKey() === lastQuery) return;
      lastQuery = queryKey();
      var mySeq = ++seq;
      video.value = '';
      match.innerHTML = '<span class="small muted">Looking for this song on YouTube…</span>';
      findSong(t, a).then(function (list) {
        if (mySeq !== seq) return;
        results = list;
        index = 0;
        if (list.length) showPick();
        else match.innerHTML = '<span class="small msg err">We could not find this song on YouTube. Check the title and artist, or paste a link.</span> ' + LINK_BUTTON;
      }).catch(function (err) {
        if (mySeq !== seq) return;
        lastQuery = '';
        match.innerHTML = '<span class="small msg err">' + h(err.message) + '</span> ' + LINK_BUTTON;
      });
    }

    function useLink() {
      linkField.hidden = false;
      video.value = '';
      match.innerHTML = '<button type="button" class="linkish small" data-search>Search YouTube instead</button>';
      url.focus();
    }

    function useSearch() {
      linkField.hidden = true;
      url.value = '';
      lastQuery = '';
      match.innerHTML = '';
      search();
    }

    /** Shows the video for a pasted link, and fills in a blank title or artist from it. */
    var lastLinkId = '';
    function linkPreview() {
      var id = videoId(url.value);
      if (id === lastLinkId) return;
      lastLinkId = id;
      var back = '<div class="match-actions"><button type="button" class="linkish small" data-search>Search YouTube instead</button></div>';
      if (!id) {
        match.innerHTML = (url.value.trim() ? '<span class="small msg err">That doesn\'t look like a link to a YouTube video yet.</span>' : '') + back;
        return;
      }
      match.innerHTML = thumb(id) + '<div class="match-info"><div class="small muted">Checking the video…</div>' + back + '</div>';
      oembed(id).then(function (info) {
        if (id !== lastLinkId) return;
        var about = info ? '<div class="small"><b>' + h(info.title) + '</b></div><div class="tiny muted">' + h(info.author_name || '') + '</div>'
          : '<div class="small">The link looks right.</div>';
        match.innerHTML = thumb(id) + '<div class="match-info">' + about + back + '</div>';
        if (info) {
          var guess = guessSong(info);
          if (!title.value.trim() && guess.title) title.value = guess.title;
          if (!artist.value.trim() && guess.artist) artist.value = guess.artist;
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

    // When a saved song is being changed, show its current video instead of searching again.
    if (video.value) {
      lastQuery = queryKey();
      match.innerHTML = thumb(video.value) + '<div class="match-info"><div class="small">This is the video that is saved now.</div>' +
        '<div class="match-actions"><button type="button" class="linkish small" data-search>Search YouTube again</button>' + LINK_BUTTON + '</div></div>';
    }
  }

  function oembed(id) {
    var watch = encodeURIComponent('https://www.youtube.com/watch?v=' + id);
    function get(u) {
      return fetch(u).then(function (r) { return r.ok ? r.json() : null; }).then(function (j) {
        return j && j.title ? j : null;
      });
    }
    return get('https://www.youtube.com/oembed?format=json&url=' + watch)
      .catch(function () { return null; })
      .then(function (j) { return j || get('https://noembed.com/embed?url=' + watch).catch(function () { return null; }); });
  }

  /** Splits a video title such as "Artist - Song (Official Video)" into the artist and the song. */
  function guessSong(info) {
    var title = String(info.title || '');
    var channel = String(info.author_name || '').replace(/\s*-\s*Topic$/i, '').replace(/VEVO$/i, '').trim();
    title = title.replace(/\s*[\(\[][^\)\]]*(official|lyric|audio|video|visuali[sz]er|remaster|hd|4k|mv)[^\)\]]*[\)\]]/gi, '').trim();
    var parts = title.split(/\s+[-–—|]\s+/);
    if (parts.length >= 2) return { artist: parts[0].trim(), title: parts.slice(1).join(' - ').replace(/^["“]|["”]$/g, '').trim() };
    return { artist: channel, title: title.replace(/^["“]|["”]$/g, '') };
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
      input.addEventListener('input', check);
      check();
    }
    form.onsubmit = function (ev) {
      ev.preventDefault();
      onSubmit({ name: form.elements.player.value, songs: $$('.slot', form).map(readSlot) });
    };
  }

  function countText(count, per) {
    return count >= per ? (per > 1 ? 'All ' + per + ' of your songs are entered.' : 'Your song is entered.')
      : 'You have entered ' + count + ' of ' + per + ' songs.';
  }

  // ---- Phase 1: submit -------------------------------------------------------------------

  function viewSubmit() {
    var per = state.perPerson;
    var what = per > 1 ? per + ' songs' : 'song';
    var html = '<div class="card" id="submit-card"><h2>Pick ' + (per > 1 ? per + ' songs' : 'a song') +
      ' to share with the Westwood/Steinbrenner family!</h2><ul class="rules">' +
      '<li><b>Any song is welcome. It doesn\'t have to be a holiday song.</b></li>' +
      '<li>Type the title and artist' + (per > 1 ? ' of each one' : '') + '. The site finds the song on YouTube for you to check.</li>' +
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
    var subs = state.submitters || [];
    html += '<p class="muted small">' + (state.songCount ? plural(state.songCount, 'song') + ' from ' +
      plural(subs.length, 'player') + ' so far.' : 'No songs yet. Be the first!') + '</p>';
    html += namesList('Submitted so far', subs.map(function (s) {
      return { name: s.name, note: s.count < per ? s.count + ' of ' + per : '' };
    }));
    app.innerHTML = html;

    var form = $('#submit-card .entry-form');
    wireEntryForm(form, function (entry) {
      act($('button[type=submit]', form), formMsg(form), { action: 'submit', name: entry.name, songs: entry.songs }, function (data) {
        store.set('name', data.name);
        lookups = {};
        $('#submit-card').innerHTML = '<h2>Thanks, ' + h(data.name) + '!</h2><p>' + countText(data.count, data.per) + ' ' +
          (data.count >= data.per ? 'To change any of them before submissions close' : 'To add the rest before submissions close') +
          ', open <b>Change your ' + what + '</b> below and enter your nickname. Use the same nickname in the later rounds too.</p>' +
          '<button class="ghost" id="done">Done</button>';
        $('#done').onclick = load;
      });
    });

    $('#find-go').onclick = function () {
      openEditor($('#find-name').value.trim(), $('#edit-area'), $('#find-go'), $('#find-msg'));
    };
  }

  /** The phase 1 editor: finds a player's songs by name and lets them change the songs and the spelling of the name. */
  function openEditor(name, area, button, msgEl) {
    button.disabled = true;
    setMsg(msgEl, 'Looking it up…');
    lookups = {};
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
        act($('button[type=submit]', form), formMsg(form),
          { action: 'edit', name: entry.name, newName: edited.name, songs: edited.songs }, function (data) {
            entry.name = data.name;
            store.set('name', data.name);
            lookups = {};
            setMsg(formMsg(form), 'Your changes are saved. ' + countText(data.count, data.per), 'ok');
          });
      });
    }).then(function () { button.disabled = false; });
  }

  // ---- Phase 2: songs we know ------------------------------------------------------------

  function viewFamiliarity() {
    var ticked = store.get('known', []);
    var html = '<div class="card"><h2>Which of these songs do you already know?</h2>' +
      '<p>Listen to the list and tick every song that you already know. In the next round, each player will see how many ' +
      'people knew their songs, and they can swap a song that was too well known.</p>' + listenBar(state.songs) + '</div>';
    html += '<div class="card"><form id="known-form">' + nameField('who') +
      '<ul class="songs">' + state.songs.map(function (s) {
        return '<li data-id="' + h(s.id) + '"><label class="song check"><input type="checkbox" class="tick" value="' + h(s.id) + '"' +
          (ticked.indexOf(s.id) >= 0 ? ' checked' : '') + '>' +
          '<span class="n">' + s.n + '</span>' + thumb(s.video, s.url) + '<span>' + songInfo(s, MINE_TAG) + '</span></label></li>';
      }).join('') + '</ul>' +
      '<div class="row" style="margin-top:12px"><button class="primary" type="submit">Save my list</button>' +
      '<span class="muted small" id="known-count"></span></div><p class="msg"></p></form></div>';
    html += namesList('Players (' + state.checkedIn.length + ' of ' + state.players.length + ' have saved their list)',
      state.players, state.checkedIn);
    app.innerHTML = html;

    var form = $('#known-form');
    var bottomMsg = formMsg(form);
    function count() {
      var n = $$('.tick:checked', form).length;
      $('#known-count').textContent = plural(n, 'song') + ' ticked';
    }
    form.addEventListener('change', count);
    count();
    // A player's own songs can't be ticked, and a name that has no songs gets a warning.
    watchName($('#who'), function (entry, name) {
      var ids = idsOf(entry);
      tagMine(form, ids);
      $$('.tick', form).forEach(function (b) {
        b.disabled = ids.indexOf(b.value) >= 0;
        if (b.disabled) b.checked = false;
      });
      count();
      warnUnknownName($('#who-msg'), entry, name);
    });
    form.onsubmit = function (ev) {
      ev.preventDefault();
      var name = $('#who').value.trim();
      var known = $$('.tick:checked', form).map(function (b) { return b.value; });
      act($('button[type=submit]', form), bottomMsg, { action: 'check', name: name, known: known }, function (data) {
        store.set('name', name);
        store.set('known', known);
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
    var name = store.get('name', '');
    var html = '<div class="card"><h2>Swap a song <span class="muted">(optional)</span></h2>' +
      '<p>The list below shows how many players knew each song. If you are happy with your songs, you don\'t need to do ' +
      'anything. If one of your songs was better known than you hoped, you can swap it for a different song. Other players ' +
      'will see that a song was swapped, but not who swapped it.</p>' +
      '<label class="field"><span>Your nickname</span><span class="row">' +
      '<input type="text" id="find-name" autocomplete="nickname" style="max-width:260px" value="' + h(name) + '">' +
      '<button class="ghost" id="find-go" type="button">Show my songs</button></span></label>' +
      '<p class="msg" id="find-msg"></p></div>';
    html += '<div class="card"><h2>How well known was each song?</h2><p>' + plural(state.checkers, 'player') +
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

  /** If loud is true, say so when the name has no songs. (It is false when the page quietly tries the remembered name.) */
  function openSwap(name, loud) {
    var msg = $('#find-msg');
    if (loud) setMsg(msg, 'Looking it up…');
    lookups = {};
    findEntry(name).then(function (entry) {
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
    });
  }

  /** Draws the list of songs. entry is the player whose songs get highlighted and swap buttons, or null. */
  function drawFamList(entry) {
    var total = state.checkers;
    var mine = {};
    if (entry) entry.songs.forEach(function (s) { mine[s.id] = s; });
    var list = $('#fam-list');
    list.innerHTML = state.songs.map(function (s) {
      var own = mine[s.id];
      var shown = s.swapped ? s.orig : s;
      return '<li class="song' + (own ? ' is-mine' : '') + '" data-id="' + h(s.id) + '"><span class="n">' + s.n + '</span>' +
        thumb(shown.video, shown.url) + '<div>' +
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
      form.onsubmit = function (ev) {
        ev.preventDefault();
        var body = readSlot($('.slot', form));
        body.action = 'swap';
        body.name = entry.name;
        body.id = s.id;
        act($('button[type=submit]', form), msg, body, function () { load(); });
      };
      var undo = $('[data-undo]', li);
      if (undo) {
        undo.onclick = function () {
          form.hidden = false;
          act(undo, msg, { action: 'swap', name: entry.name, id: s.id, video: s.orig.video, title: s.orig.title, artist: s.orig.artist },
            function () { load(); });
        };
      }
    });
  }

  // ---- Phase 4: listen & vote ------------------------------------------------------------

  function viewVote() {
    var budget = state.budget, maxPer = state.maxPerSong;
    var saved = store.get('ballot', { points: {} });
    var pts = {};
    var guesses = {};
    var mineIds = [];
    var myName = '';
    var playerKeys = state.players.map(normName);
    state.songs.forEach(function (s) {
      pts[s.id] = Math.min(maxPer, (saved.points || {})[s.id] || 0);
      var g = (saved.guesses || {})[s.id];
      if (g && playerKeys.indexOf(normName(g)) >= 0) guesses[s.id] = g;
    });

    var html = '<div class="card"><h2>Listen &amp; vote</h2><ul class="rules">' +
      '<li>You have <b>' + plural(budget, 'point') + '</b> to give out, and you can give at most <b>' + maxPer + '</b> to any one song.</li>' +
      '<li>For each song, you can also guess who picked it. Each player picked ' + plural(state.perPerson, 'song') +
      '. At the reveal, we find out who guessed the most songs right.</li>' +
      '<li>If you vote again, your new votes and guesses replace the old ones.</li></ul>' + listenBar(state.songs) + '</div>';
    var options = '<option value="">Not sure</option>' + state.players.map(function (p) {
      return '<option value="' + h(p) + '">' + h(p) + '</option>';
    }).join('');
    html += '<form id="vote-form" class="card">' + nameField('who') +
      '<ul class="songs">' + state.songs.map(function (s) {
        return '<li class="song" data-id="' + h(s.id) + '"><span class="n">' + s.n + '</span>' + thumb(s.video, s.url) + '<div>' +
          songInfo(s, MINE_TAG) +
          '<div class="vote-tools"><span class="small muted own-note" hidden>This is your song, so you can\'t vote for it.</span>' +
          '<span class="stepper"><button type="button" data-d="-1" aria-label="One point less">−</button><output>0</output>' +
          '<button type="button" data-d="1" aria-label="One point more">+</button></span>' +
          '<label class="guess"><span>Who picked it?</span><select>' + options + '</select></label></div></div></li>';
      }).join('') + '</ul>' +
      '<div class="dock"><div class="grow"><div class="small"><b id="left"></b> <span class="muted" id="guessed"></span></div>' +
      '<div class="pips" id="pips"></div></div>' +
      '<button class="primary" type="submit">Save my votes</button><p class="msg" style="flex-basis:100%;margin:0"></p></div></form>';
    html += namesList('Players (' + state.voted.length + ' of ' + state.players.length + ' have voted)', state.players, state.voted);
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
      var id = b.closest('.song').getAttribute('data-id');
      pts[id] = Math.max(0, Math.min(maxPer, pts[id] + Number(b.getAttribute('data-d'))));
      if (used() > budget) pts[id]--;
      refresh();
    });
    form.addEventListener('change', function (ev) {
      if (!ev.target.matches('.guess select')) return;
      var id = ev.target.closest('.song').getAttribute('data-id');
      if (ev.target.value) guesses[id] = ev.target.value;
      else delete guesses[id];
      refresh();
    });
    refresh();

    // When a player types their name, the page locks their own songs (and removes any points
    // and guesses on them, and any guesses of their own name). A name that has no songs gets a
    // warning, because only players can vote.
    watchName($('#who'), function (entry, name) {
      mineIds = idsOf(entry);
      myName = entry ? entry.name : '';
      mineIds.forEach(function (id) { pts[id] = 0; delete guesses[id]; });
      Object.keys(guesses).forEach(function (id) {
        if (myName && normName(guesses[id]) === normName(myName)) delete guesses[id];
      });
      tagMine(form, mineIds);
      refresh();
      warnUnknownName($('#who-msg'), entry, name);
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
        store.set('name', name);
        store.set('ballot', { points: points, guesses: picks });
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
        lastLoad = Date.now();
        if (data.phase !== state.phase || data.revealStep !== currentStep) {
          state = data;
          drawFrame();
          var views = { 1: viewSubmit, 2: viewFamiliarity, 3: viewSwap, 4: viewVote, 5: viewReveal };
          views[state.phase]();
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

    var topList = songs.slice(0, Math.min(5, songs.length));
    var hasTop = topList.length > 0 && topList[0].points > 0;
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
      playerTotalsCard(players) + divisiveCard(divisive) + guessersCard(guessing);

    if (!hasTop) {
      app.innerHTML = restHtml;
      $('#csv').onclick = function () { downloadCsv(songs, players); };
      showCurtain(4);
      return;
    }

    // Visual stepped podium order (Olympic layout: 4, 2, 1, 3, 5 — filtered to topList.length)
    var podiumOrder = [3, 1, 0, 2, 4].filter(function (idx) { return idx < topList.length; });
    var revealedCount = 0; // counts up from 0..topList.length, revealing index topList.length - 1 down to 0

    function supportersHtml(s) {
      var list = s.supporters || [];
      if (!list.length) return '<div class="small muted">No votes yet.</div>';
      return '<div class="supporters"><span class="sup-label">Supported by</span>' +
        list.map(function (v) {
          return '<span class="sup-chip"><b>' + h(v.name) + '</b> <i>+' + v.points + '</i></span>';
        }).join('') + '</div>';
    }

    function podiumCardHtml(s, isNewest) {
      var isWinner = s.rank === 1;
      return '<article class="podium-entry' + (isWinner ? ' is-winner' : '') + (isNewest ? ' pop-in' : '') + '">' +
        '<div class="podium-entry-head">' +
          '<div class="rank r' + s.rank + '">' + (isWinner ? '🏆' : '#' + s.rank) + '</div>' +
          thumb(s.video, s.url) +
          '<div class="podium-entry-meta">' +
            '<div class="t">' + h(s.title) + '</div>' +
            '<div class="a">' + h(s.artist) + '</div>' +
            '<div class="who">picked by <b>' + h(s.submitter) + '</b></div>' +
          '</div>' +
          '<div class="pts"><b>' + s.points + '</b> <span>' + (s.points === 1 ? 'point' : 'points') +
            ' from ' + plural(s.voters, 'voter') + '</span></div>' +
        '</div>' +
        supportersHtml(s) +
      '</article>';
    }

    function renderPodium() {
      var done = revealedCount >= topList.length;
      var nextIdx = topList.length - 1 - revealedCount;
      var nextPos = nextIdx + 1;
      var headerTitle = done
        ? (topList.filter(function (s) { return s.rank === 1; }).length > 1 ? 'Winning songs!' : 'The Top ' + topList.length + ' Podium')
        : 'Top ' + topList.length + ' Countdown';

      var pedestals = '<div class="pedestals" aria-label="Top ' + topList.length + ' podium">' +
        podiumOrder.map(function (idx) {
          var s = topList[idx];
          var isRevealed = idx >= topList.length - revealedCount;
          var pos = idx + 1;
          var rankNum = isRevealed ? s.rank : pos;
          var cap = isRevealed
            ? '<div class="ped-cap">' +
                '<div class="ped-thumb" style="background-image:url(https://i.ytimg.com/vi/' + h(s.video) + '/mqdefault.jpg)"></div>' +
                '<div class="ped-title">' + h(s.title) + '</div>' +
                '<div class="ped-who">' + h(s.submitter) + ' · <b>' + s.points + '</b></div>' +
              '</div>'
            : '<div class="ped-cap locked"><span class="ped-q">?</span></div>';
          return '<div class="ped p' + pos + (isRevealed ? ' lit' : '') + '">' + cap +
            '<div class="ped-block"><span class="ped-num">' + (isRevealed && rankNum === 1 ? '🏆' : '#' + rankNum) + '</span></div></div>';
        }).join('') + '</div>';

      var controls = done
        ? (extras.length ? '<p class="podium-extras small muted">' + extras.join(' · ') + '</p>' : '')
        : '<div class="row podium-actions">' +
            '<button type="button" class="' + (nextPos === 1 ? 'btn-gold' : 'primary') + '" id="podium-next">' +
              (nextPos === 1 ? '🏆 Reveal #1 — Winning song!' : 'Reveal #' + nextPos) +
            '</button>' +
            '<button type="button" class="linkish small" id="podium-all">Reveal all</button>' +
          '</div>';

      var entries = [];
      for (var k = revealedCount - 1; k >= 0; k--) {
        var idx = topList.length - 1 - k;
        entries.push(podiumCardHtml(topList[idx], k === revealedCount - 1));
      }

      $('#podium-card').innerHTML =
        '<p class="podium-label">' + (done ? 'Main prize · Top ' + topList.length : 'Click to unveil #' + topList.length + ' to #1') + '</p>' +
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
          revealedCount = topList.length;
          renderPodium();
        };
      }
    }

    app.innerHTML = '<div class="card podium" id="podium-card"></div><div id="full-results" hidden>' + restHtml + '</div>';
    renderPodium();
    $('#csv').onclick = function () { downloadCsv(songs, players); };
    showCurtain(4);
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
    if (s.guessers) {
      var line = s.guessedRight + ' of ' + plural(s.guessers, 'player') + ' guessed that ' + h(s.submitter) + ' picked it' +
        (s.guessedRight ? ' (' + s.guessedRightBy.map(h).join(', ') + ')' : '') + '.';
      if (s.topGuess && !s.topGuess.right && s.topGuess.count > s.guessedRight) {
        line += ' The most common guess was ' + h(s.topGuess.name) + ' (' + s.topGuess.count + ').';
      }
      body += '<div class="muted">' + line + '</div>';
    }
    if (s.selfPointsDropped) {
      body += '<div class="muted tiny">' + plural(s.selfPointsDropped, 'point') + ' that the submitter gave to their own song did not count.</div>';
    }
    return '<div class="result"><div class="head"><div class="rank r' + s.rank + '">' + s.rank + '</div>' + thumb(s.video, s.url) +
      '<div>' + songInfo(s) + '<div class="who">picked by <b>' + h(s.submitter) + '</b></div></div>' +
      '<div class="pts"><b>' + s.points + '</b> <span>' + (s.points === 1 ? 'point' : 'points') + ' from ' + plural(s.voters, 'voter') + '</span></div></div>' +
      '<div class="body">' + body + '</div></div>';
  }

  function downloadCsv(songs, players) {
    var totals = {};
    players.forEach(function (p) { totals[p.name] = p; });
    var cols = ['rank', 'points', 'voters', 'supporters', 'divisiveness', 'vote_scores', 'song_number', 'title', 'artist', 'youtube_url', 'submitter',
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

  // ---- Explainer video toggle -------------------------------------------------------------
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
  })();

  load();
})();
