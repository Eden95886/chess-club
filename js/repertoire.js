/*
 * 체스 클럽 — opening repertoire memory
 * Local, per-level statistics of opening lines and of the player's first move.
 * No dependencies: browser global (window.ChessRepertoire) or require('../js/repertoire.js').
 *
 * Book shape:
 *   { v: 1, levels: { rookie|member|master: { games, lines, openings } } }
 *   lines[historyUci.join(' ') + '|' + uci] = { w, d, l }       (engine's record)
 *   openings[playerColor + ':' + uci] = { san, color, n, w, d, l }
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.ChessRepertoire = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var VERSION = 1;
  var LEVELS = ['rookie', 'member', 'master'];
  var OPENING_PLIES = 12;       // first six full moves
  var WIN_BONUS = 18;           // cp added to a line the engine has won
  var DRAW_BONUS = 5;           // cp added to a line the engine has drawn
  var LOSS_PENALTY = 45;        // cp subtracted for a line the engine has lost
  var BIAS_MAX = 24;
  var BIAS_MIN = -60;
  var MAX_OPENINGS = 3;
  var OUTCOMES = { w: 1, d: 1, l: 1 };
  var COLORS = { w: 1, b: 1 };
  var UCI_RE = /^[a-h][1-8][a-h][1-8][qrbn]?$/;

  function has(obj, key) { return Object.prototype.hasOwnProperty.call(obj, key); }
  function count(v) {
    v = Math.floor(Number(v));
    return isFinite(v) && v > 0 ? Math.min(v, 1e9) : 0;
  }
  function isObject(v) { return !!v && typeof v === 'object' && !Array.isArray(v); }

  function emptyLevel() { return { games: 0, lines: {}, openings: {} }; }
  function emptyBook() {
    var book = { v: VERSION, levels: {} };
    for (var i = 0; i < LEVELS.length; i++) book.levels[LEVELS[i]] = emptyLevel();
    return book;
  }

  function validLineKey(key) {
    if (typeof key !== 'string') return null;
    var parts = key.split('|');
    if (parts.length !== 2 || !UCI_RE.test(parts[1])) return null;
    if (parts[0] !== '') {
      var tokens = parts[0].split(' ');
      if (tokens.length > 64) return null;
      for (var i = 0; i < tokens.length; i++) if (!UCI_RE.test(tokens[i])) return null;
    }
    return key;
  }

  function validOpeningKey(key) {
    if (typeof key !== 'string') return null;
    var parts = key.split(':');
    if (parts.length !== 2 || !COLORS[parts[0]] || !UCI_RE.test(parts[1])) return null;
    return key;
  }

  function normLine(v) {
    if (!isObject(v)) return null;
    var w = count(v.w), d = count(v.d), l = count(v.l);
    if (w + d + l === 0) return null;
    return { w: w, d: d, l: l };
  }

  function normOpening(v) {
    if (!isObject(v)) return null;
    var n = count(v.n);
    if (n === 0) return null;
    return {
      san: typeof v.san === 'string' ? v.san.slice(0, 12) : '',
      color: v.color === 'b' ? 'b' : 'w',
      n: n, w: count(v.w), d: count(v.d), l: count(v.l)
    };
  }

  /* Accept anything that might come out of storage and return a fresh, valid book. */
  function normalize(raw) {
    var book = emptyBook();
    if (!isObject(raw) || !isObject(raw.levels)) return book;
    for (var li = 0; li < LEVELS.length; li++) {
      var id = LEVELS[li];
      var src = raw.levels[id], dst = book.levels[id];
      if (!isObject(src)) continue;
      dst.games = count(src.games);
      if (isObject(src.lines)) {
        for (var lk in src.lines) {
          if (!has(src.lines, lk)) continue;
          var vk = validLineKey(lk);
          var line = vk ? normLine(src.lines[lk]) : null;
          if (line) dst.lines[vk] = line;
        }
      }
      if (isObject(src.openings)) {
        for (var ok in src.openings) {
          if (!has(src.openings, ok)) continue;
          var vok = validOpeningKey(ok);
          var opening = vok ? normOpening(src.openings[ok]) : null;
          if (opening) dst.openings[vok] = opening;
        }
      }
    }
    return book;
  }

  function ensureLevel(book, levelId) {
    if (!isObject(book) || LEVELS.indexOf(levelId) === -1) return null;
    if (!isObject(book.levels)) { book.v = VERSION; book.levels = {}; }
    if (!isObject(book.levels[levelId])) book.levels[levelId] = emptyLevel();
    return book.levels[levelId];
  }

  function lineKey(historyUci, uci) { return historyUci.join(' ') + '|' + uci; }

  /*
   * Record one finished game. moves: [{uci, color, san}] in play order.
   * Returns a receipt used by revertGame(), or null when nothing was recorded
   * (invalid input, or the engine never moved inside the opening window).
   */
  function recordGame(book, levelId, moves, engineColor, outcome) {
    if (!isObject(book) || !OUTCOMES[outcome] || !COLORS[engineColor]) return null;
    var bucket = ensureLevel(book, levelId);
    if (!bucket || !Array.isArray(moves)) return null;

    var lineKeys = [], openingKey = null, opening = null;
    var history = [];
    var limit = Math.min(moves.length, OPENING_PLIES);
    for (var i = 0; i < limit; i++) {
      var m = moves[i];
      if (!m || !COLORS[m.color] || typeof m.uci !== 'string' || !UCI_RE.test(m.uci)) break;
      if (m.color === engineColor) {
        var key = lineKey(history, m.uci);
        var stats = bucket.lines[key] || (bucket.lines[key] = { w: 0, d: 0, l: 0 });
        stats[outcome]++;
        lineKeys.push(key);
      } else if (!opening) {
        opening = { key: m.color + ':' + m.uci, san: typeof m.san === 'string' ? m.san.slice(0, 12) : '', color: m.color };
      }
      history.push(m.uci);
    }

    // Nothing is written unless the engine actually moved inside the window.
    if (lineKeys.length === 0) return null;
    if (opening) {
      openingKey = opening.key;
      var op = bucket.openings[openingKey] || (bucket.openings[openingKey] = {
        san: opening.san, color: opening.color, n: 0, w: 0, d: 0, l: 0
      });
      op[outcome]++;
      op.n++;
    }
    bucket.games++;
    return { v: VERSION, level: levelId, outcome: outcome, lineKeys: lineKeys, openingKey: openingKey };
  }

  /* Undo exactly what recordGame() did. Returns true when the receipt was applied. */
  function revertGame(book, receipt) {
    if (!isObject(book) || !isObject(receipt) || !OUTCOMES[receipt.outcome]) return false;
    if (!isObject(book.levels) || !isObject(book.levels[receipt.level])) return false;
    var bucket = book.levels[receipt.level], outcome = receipt.outcome;
    var apply = function (entry) {
      if (!entry) return;
      entry[outcome] = Math.max(0, count(entry[outcome]) - 1);
      return entry;
    };
    if (Array.isArray(receipt.lineKeys)) {
      for (var i = 0; i < receipt.lineKeys.length; i++) {
        var lk = receipt.lineKeys[i];
        if (!has(bucket.lines, lk)) continue;
        var line = apply(bucket.lines[lk]);
        if (line.w + line.d + line.l === 0) delete bucket.lines[lk];
      }
    }
    if (typeof receipt.openingKey === 'string' && has(bucket.openings, receipt.openingKey)) {
      var op = apply(bucket.openings[receipt.openingKey]);
      op.n = Math.max(0, count(op.n) - 1);
      if (op.n === 0) delete bucket.openings[receipt.openingKey];
    }
    bucket.games = Math.max(0, count(bucket.games) - 1);
    return true;
  }

  /* Centipawn bias for one line, from the engine's win/draw/loss record. */
  function biasDelta(stats) {
    if (!isObject(stats)) return 0;
    var raw = WIN_BONUS * count(stats.w) + DRAW_BONUS * count(stats.d) - LOSS_PENALTY * count(stats.l);
    var delta = Math.round(raw);
    if (delta > BIAS_MAX) delta = BIAS_MAX;
    if (delta < BIAS_MIN) delta = BIAS_MIN;
    return delta;
  }

  function lineStats(book, levelId, historyUci, uci) {
    var bucket = (isObject(book) && isObject(book.levels)) ? book.levels[levelId] : null;
    if (!isObject(bucket) || !isObject(bucket.lines) || !Array.isArray(historyUci) || !UCI_RE.test(uci)) return null;
    var key = lineKey(historyUci, uci);
    if (!has(bucket.lines, key)) return null;
    var s = bucket.lines[key];
    return { w: count(s.w), d: count(s.d), l: count(s.l) };
  }

  /* { uci: delta } for every candidate whose line has a non-zero bias. */
  function biasMap(book, levelId, historyUci, ply, candidateUcis) {
    var out = {};
    if (!Array.isArray(candidateUcis) || ply >= OPENING_PLIES) return out;
    var bucket = (isObject(book) && isObject(book.levels)) ? book.levels[levelId] : null;
    if (!isObject(bucket) || !isObject(bucket.lines)) return out;
    var prefix = Array.isArray(historyUci) ? historyUci.join(' ') : '';
    for (var i = 0; i < candidateUcis.length; i++) {
      var uci = candidateUcis[i];
      if (typeof uci !== 'string') continue;
      var key = prefix + '|' + uci;
      if (!has(bucket.lines, key)) continue;
      var delta = biasDelta(bucket.lines[key]);
      if (delta !== 0) out[uci] = delta;
    }
    return out;
  }

  function openingLabel(entry) {
    return (entry && entry.color === 'b' ? '1... ' : '1. ') + ((entry && entry.san) || '');
  }

  /* Player's most frequent first moves with the engine's record against each. */
  function summarize(book, levelId, limit) {
    var bucket = (isObject(book) && isObject(book.levels)) ? book.levels[levelId] : null;
    var lim = (typeof limit === 'number' && limit >= 0) ? Math.floor(limit) : MAX_OPENINGS;
    if (!isObject(bucket)) return { games: 0, linesTracked: 0, shown: [], more: 0 };
    var list = [];
    for (var key in bucket.openings) {
      if (!has(bucket.openings, key)) continue;
      var o = normOpening(bucket.openings[key]);
      if (!o) continue;
      list.push({ key: key, san: o.san, color: o.color, n: o.n, w: o.w, d: o.d, l: o.l, label: openingLabel(o) });
    }
    list.sort(function (a, b) {
      if (b.n !== a.n) return b.n - a.n;
      if (b.w !== a.w) return b.w - a.w;
      return a.san < b.san ? -1 : (a.san > b.san ? 1 : 0);
    });
    return {
      games: count(bucket.games),
      linesTracked: isObject(bucket.lines) ? Object.keys(bucket.lines).length : 0,
      shown: list.slice(0, lim),
      more: Math.max(0, list.length - lim)
    };
  }

  function resetBook() { return emptyBook(); }

  return {
    VERSION: VERSION, LEVELS: LEVELS, OPENING_PLIES: OPENING_PLIES,
    WIN_BONUS: WIN_BONUS, DRAW_BONUS: DRAW_BONUS, LOSS_PENALTY: LOSS_PENALTY,
    BIAS_MAX: BIAS_MAX, BIAS_MIN: BIAS_MIN, MAX_OPENINGS: MAX_OPENINGS,
    emptyLevel: emptyLevel, emptyBook: emptyBook, normalize: normalize,
    recordGame: recordGame, revertGame: revertGame, biasDelta: biasDelta,
    lineStats: lineStats, biasMap: biasMap, summarize: summarize,
    openingLabel: openingLabel, resetBook: resetBook
  };
});
