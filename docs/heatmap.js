/* "Who liked whose songs": a grid of the points each player gave to each other player's songs, used by
 * the reveal (app.js) and the "Previous years" page (past.js). It needs only the songs, each with
 * {title, submitter, supporters: [{name, points}]}, and the players' names in the order to show them. */
(function (root) {
  'use strict';

  function h(v) {
    return String(v === undefined || v === null ? '' : v)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }
  function points(n) { return n + (n === 1 ? ' point' : ' points'); }

  /** Names match when they differ only in capital letters, spaces, accents or punctuation (as in app.js). */
  function key(n) {
    return String(n || '').toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^\p{L}\p{N}]+/gu, '');
  }

  /**
   * cells[i][j] is what player i gave to player j's songs: {points, songs: [{title, points}]}.
   * fans: the biggest one-way totals. matches: the pairs whose smaller total is highest, then the
   * larger one. Both list every tie, and points that players gave their own songs never count.
   */
  function compute(songs, names) {
    var index = {};
    names.forEach(function (n, i) { index[key(n)] = i; });
    var cells = names.map(function () { return names.map(function () { return { points: 0, songs: [] }; }); });
    songs.forEach(function (s) {
      var j = index[key(s.submitter)];
      (s.supporters || []).forEach(function (v) {
        var i = index[key(v.name)];
        if (i === undefined || j === undefined || !(v.points > 0)) return;
        cells[i][j].points += v.points;
        cells[i][j].songs.push({ title: s.title, points: v.points });
      });
    });
    var max = 0, fans = [], matches = [], best = [0, 0];
    for (var i = 0; i < names.length; i++) {
      for (var j = 0; j < names.length; j++) {
        if (i === j) continue;
        cells[i][j].songs.sort(function (a, b) { return b.points - a.points; });
        var p = cells[i][j].points, back = cells[j][i].points;
        if (p > max) { max = p; fans = []; }
        if (p && p === max) fans.push({ from: names[i], to: names[j], points: p });
        // Look at each pair once, from the side of the player who gave more.
        if (p < back || (p === back && i > j) || !back) continue;
        if (back > best[0] || (back === best[0] && p > best[1])) { best = [back, p]; matches = []; }
        if (back === best[0] && p === best[1]) matches.push({ a: names[i], b: names[j], gave: p, got: back });
      }
    }
    return { names: names, cells: cells, max: max, fans: fans, matches: matches };
  }

  /** Lists up to 4 ties, and counts the others. */
  function tied(list, render) {
    return '<ul>' + list.slice(0, 4).map(function (x) { return '<li>' + render(x) + '</li>'; }).join('') +
      (list.length > 4 ? '<li class="muted">and ' + (list.length - 4) + ' more</li>' : '') + '</ul>';
  }

  var HINT = 'Tap or point at a square to see the songs.';

  function html(songs, names) {
    var m = compute(songs || [], names || []);
    if (m.names.length < 3 || !m.max) return '';
    var tiles = '<div class="hm-tile"><h3>Biggest fan' + (m.fans.length > 1 ? 's' : '') + '</h3>' +
      tied(m.fans, function (f) { return '<b>' + h(f.from) + '</b> gave <b>' + h(f.to) + '</b> ' + points(f.points); }) + '</div>';
    if (m.matches.length) {
      tiles += '<div class="hm-tile"><h3>Best match' + (m.matches.length > 1 ? 'es' : '') + '</h3>' +
        tied(m.matches, function (x) {
          return '<b>' + h(x.a) + '</b> &amp; <b>' + h(x.b) + '</b> gave each other ' + x.gave + ' and ' + x.got;
        }) + '</div>';
    }
    var first = true;
    var head = '<tr><td class="hm-corner"><span aria-hidden="true">Gave ↓<br>Got →</span></td>' + m.names.map(function (n) {
      return '<th scope="col" title="' + h(n) + '"><span>' + h(n) + '</span></th>';
    }).join('') + '</tr>';
    var rows = m.names.map(function (from, i) {
      return '<tr><th scope="row" title="' + h(from) + '">' + h(from) + '</th>' + m.names.map(function (to, j) {
        var c = m.cells[i][j], own = i === j;
        if (!c.points) return own ? '<td class="own"><span aria-label="own songs">–</span></td>' : '<td><span aria-label="0">·</span></td>';
        var text = own
          ? '<b>' + h(from) + '</b> gave ' + points(c.points) + ' to their own song'
          : '<b>' + h(from) + '</b> gave <b>' + h(to) + '</b> ' + points(c.points);
        text += ': ' + c.songs.map(function (s) { return h(s.title) + ' (' + s.points + ')'; }).join(', ') + '.';
        if (own) text += ' This isn\'t counted above.';
        else if (m.cells[j][i].points) text += ' ' + h(to) + ' gave back ' + m.cells[j][i].points + '.';
        var tab = first ? '0' : '-1';
        first = false;
        return '<td' + (own ? ' class="own"' : '') + '><button type="button" tabindex="' + tab + '"' +
          (own ? '' : ' class="s' + Math.ceil(c.points / m.max * 5) + '"') + ' data-text="' + h(text) + '" aria-label="' +
          h(from + ' gave ' + (own ? 'their own song' : to) + ' ' + points(c.points)) + '">' + c.points + '</button></td>';
      }).join('') + '</tr>';
    }).join('');
    return '<section class="card heatmap"><h2>Who liked whose songs</h2>' +
      '<p class="muted small">The points each player gave to each other player\'s songs. Everyone voted before the picks were revealed, so this shows shared taste.</p>' +
      '<div class="hm-tiles">' + tiles + '</div>' +
      '<table class="hm' + (m.names.length > 8 ? ' many' : '') + '"><thead>' + head + '</thead><tbody>' + rows + '</tbody></table>' +
      '<div class="hm-legend tiny muted" aria-hidden="true">Fewer points <i class="s1"></i><i class="s2"></i><i class="s3"></i><i class="s4"></i><i class="s5"></i> More points</div>' +
      '<p class="hm-detail small" aria-live="polite">' + HINT + '</p></section>';
  }

  /** Shows a square's songs on tap, hover or focus. The grid is one tab stop; the arrow keys move around it. */
  function wire(el) {
    var card = el.querySelector('.heatmap');
    if (!card) return;
    var detail = card.querySelector('.hm-detail');
    var on = null;
    function pick(ev) {
      var b = ev.target.closest('.hm button');
      if (!b || b === on) return;
      if (on) on.classList.remove('on');
      on = b;
      b.classList.add('on');
      detail.innerHTML = b.getAttribute('data-text');
    }
    ['click', 'mouseover', 'focusin'].forEach(function (type) { card.addEventListener(type, pick); });
    card.addEventListener('keydown', function (ev) {
      var step = { ArrowLeft: [0, -1], ArrowRight: [0, 1], ArrowUp: [-1, 0], ArrowDown: [1, 0] }[ev.key];
      var b = ev.target.closest('.hm button');
      if (!step || !b) return;
      ev.preventDefault();
      var rows = card.querySelectorAll('.hm tbody tr');
      var r = b.closest('tr').rowIndex - 1, c = b.closest('td').cellIndex;
      for (;;) { // skip the squares without points
        r += step[0]; c += step[1];
        if (!rows[r] || c < 1 || !rows[r].cells[c]) return;
        var next = rows[r].cells[c].querySelector('button');
        if (next) { b.tabIndex = -1; next.tabIndex = 0; next.focus(); return; }
      }
    });
  }

  var api = { compute: compute, html: html, wire: wire };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.LikedMap = api;
})(this);
