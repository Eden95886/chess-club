/*
 * 체스 클럽 — UI controller
 * Rules: js/core.js · Engine: js/ai.js (+ js/worker.js) · Art: js/pieces.js
 */
(function () {
  'use strict';

  var C = window.ChessCore, AI = window.ChessAI, P = window.ChessPieces, R = window.ChessRepertoire;
  if (!C || !AI || !P || !R) { console.error('체스 클럽: 스크립트를 불러오지 못했습니다.'); return; }
  P.inject();

  var STORAGE_KEY = 'chess-club:v1';
  var BOOK_KEY = 'chess-club:repertoire:v1';
  var FILES = 'abcdefgh';
  var AI_NAME = '클럽 엔진';
  var LEVEL_INFO = {
    rookie: { label: '초급', minThink: 520 },
    member: { label: '중급', minThink: 440 },
    master: { label: '고급', minThink: 380 }
  };
  var PIECE_KO = { 1: '폰', 2: '나이트', 3: '비숍', 4: '룩', 5: '퀸', 6: '킹' };
  var PIECE_VALUE = { 1: 1, 2: 3, 3: 3, 4: 5, 5: 9 };
  var PROMO_ORDER = [C.QUEEN, C.ROOK, C.BISHOP, C.KNIGHT];
  var LEVELS = AI.LEVELS;

  /* ---------- tiny helpers ---------- */
  function $(id) { return document.getElementById(id); }
  function now() { return (window.performance && performance.now) ? performance.now() : Date.now(); }
  function prefersReducedMotion() {
    return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  }
  function colorNum(c) { return c === 'w' ? 0 : 1; }
  function colorOfPiece(p) { return (p >> 3) === 0 ? 'w' : 'b'; }
  function colorName(c) { return c === 'w' ? '백' : '흑'; }
  function keyOf(st) { return C.toFEN(st).split(' ').slice(0, 4).join(' '); }
  function esc(s) { return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); }

  /* ---------- application state ---------- */
  var S = {
    state: C.initialState(),
    moves: [],            // [{uci, san, color, from, to, promo, flags, captured, capSq}]
    posCounts: {},        // repetition counts keyed by board+turn+castling+ep
    side: 'w',            // player's colour
    level: 'member',
    orientation: 'w',
    sound: true,
    gameNo: 1,
    finished: null,       // null | {type:'checkmate'|'draw'|'resign', winner, reason, resignedBy}
    thinking: false,
    selected: -1,         // 0x88 square
    legal: [],            // legal moves for the side to move
    playerLegal: [],      // legal moves for the player when it is their turn
    hints: {},            // target square -> 1 (move) | 2 (capture)
    pendingPromo: null,   // {from, to, options}
    focusSq: C.parseSquare('e2'),
    lastMove: null,
    evalInfo: null,       // {whiteScore, mate, depth}
    requestId: 0,
    thinkStart: 0,
    resignArmed: false,
    resignTimer: 0,
    book: null,           // opening repertoire memory (localStorage, separate key)
    receipt: null,        // what recordFinishedGame() added for this game, so undo can roll it back
    bookNote: null,       // {san, delta} when the last engine move used the memory
    bookArmed: false,
    bookTimer: 0,
    mode: 'play',         // 'play' (human vs engine) | 'watch' (engine vs engine)
    watchWhite: 'member', // level of the white engine in watch mode
    watchBlack: 'member', // level of the black engine in watch mode
    watchDelay: 700,      // ms pause between watch moves (0 | 700 | 1600)
    watchPaused: false,
    watchStepPending: false,
    watchTimer: 0
  };

  var els = {};
  function cacheEls() {
    [
      'board', 'board-wrap', 'ranks', 'files', 'rail-top', 'rail-bottom', 'caption',
      'promo', 'result', 'result-card', 'result-kicker', 'result-title', 'result-text',
      'result-again', 'result-setup', 'ticket-no', 'level-label', 'status', 'status-main',
      'status-sub', 'eval-meter', 'eval-white', 'eval-read', 'moves-list', 'btn-new',
      'btn-undo', 'btn-resign', 'game-no', 'today', 'sound-toggle', 'sound-icon',
      'new-dialog', 'new-form', 'dialog-close', 'dialog-cancel', 'dialog-start', 'announcer',
      'rep-games', 'rep-list', 'rep-reset', 'rep-note', 'repertoire', 'meta-lead', 'engine-name', 'level-wrap',
      'watchbar', 'watch-toggle', 'watch-step', 'field-side', 'field-level', 'field-watch', 'dialog-note'
    ].forEach(function (id) { els[id.replace(/-([a-z])/g, function (_, ch) { return ch.toUpperCase(); })] = $(id); });
  }

  function playerColorNum() { return colorNum(S.side); }
  function canPlayerAct() {
    return S.mode !== 'watch' && !S.finished && !S.thinking && !S.pendingPromo && S.state.turn === playerColorNum();
  }
  function setLegal() {
    S.legal = C.legalMoves(S.state);
    S.playerLegal = (S.mode !== 'watch' && !S.finished && S.state.turn === playerColorNum()) ? S.legal : [];
  }

  /* =====================================================================
   * Sound — small WebAudio synth, no audio files. Fails silently.
   * ===================================================================== */
  var Sound = (function () {
    var ctx = null;
    function ac() {
      if (!S.sound) return null;
      try {
        if (!ctx) {
          var AC = window.AudioContext || window.webkitAudioContext;
          if (!AC) return null;
          ctx = new AC();
        }
        if (ctx.state === 'suspended') ctx.resume();
        return ctx;
      } catch (err) { return null; }
    }
    function tone(c, o) {
      try {
        var t0 = c.currentTime + (o.t || 0);
        var osc = c.createOscillator(), g = c.createGain();
        osc.type = o.type || 'sine';
        osc.frequency.setValueAtTime(o.f, t0);
        if (o.f2) osc.frequency.exponentialRampToValueAtTime(o.f2, t0 + o.d);
        g.gain.setValueAtTime(0.0001, t0);
        g.gain.exponentialRampToValueAtTime(o.g, t0 + 0.008);
        g.gain.exponentialRampToValueAtTime(0.0001, t0 + o.d);
        osc.connect(g); g.connect(c.destination);
        osc.start(t0); osc.stop(t0 + o.d + 0.03);
      } catch (err) {}
    }
    function knock(c, o) {
      try {
        var t0 = c.currentTime + (o.t || 0);
        var len = Math.max(1, Math.floor(c.sampleRate * o.d));
        var buf = c.createBuffer(1, len, c.sampleRate), data = buf.getChannelData(0);
        for (var i = 0; i < len; i++) data[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 2.2);
        var src = c.createBufferSource(), f = c.createBiquadFilter(), g = c.createGain();
        src.buffer = buf; f.type = 'bandpass'; f.frequency.value = o.f || 1400; f.Q.value = o.q || 1.1;
        g.gain.value = o.g || 0.08;
        src.connect(f); f.connect(g); g.connect(c.destination);
        src.start(t0);
      } catch (err) {}
    }
    return {
      unlock: function () { ac(); },
      ui: function () { var c = ac(); if (c) tone(c, { f: 560, f2: 480, d: 0.05, type: 'sine', g: 0.035 }); },
      move: function () {
        var c = ac(); if (!c) return;
        knock(c, { f: 1500, d: 0.045, g: 0.1 });
        tone(c, { f: 205, f2: 140, d: 0.07, type: 'triangle', g: 0.075 });
      },
      capture: function () {
        var c = ac(); if (!c) return;
        knock(c, { f: 1050, d: 0.06, g: 0.13 });
        tone(c, { f: 160, f2: 85, d: 0.11, type: 'triangle', g: 0.11 });
        knock(c, { f: 1700, d: 0.04, g: 0.06, t: 0.055 });
      },
      castle: function () {
        var c = ac(); if (!c) return;
        knock(c, { f: 1500, d: 0.045, g: 0.09 });
        tone(c, { f: 200, f2: 140, d: 0.06, type: 'triangle', g: 0.07 });
        knock(c, { f: 1250, d: 0.045, g: 0.1, t: 0.085 });
        tone(c, { f: 180, f2: 120, d: 0.06, type: 'triangle', g: 0.075, t: 0.085 });
      },
      check: function () {
        var c = ac(); if (!c) return;
        knock(c, { f: 1500, d: 0.045, g: 0.1 });
        tone(c, { f: 210, f2: 140, d: 0.06, type: 'triangle', g: 0.075 });
        tone(c, { f: 740, d: 0.09, type: 'sine', g: 0.06, t: 0.07 });
        tone(c, { f: 988, d: 0.13, type: 'sine', g: 0.06, t: 0.15 });
      },
      win: function () {
        var c = ac(); if (!c) return;
        [523.25, 659.25, 783.99, 1046.5].forEach(function (f, i) { tone(c, { f: f, d: 0.22, type: 'triangle', g: 0.075, t: i * 0.11 }); });
      },
      lose: function () {
        var c = ac(); if (!c) return;
        [392, 329.63, 246.94].forEach(function (f, i) { tone(c, { f: f, d: 0.26, type: 'triangle', g: 0.075, t: i * 0.13 }); });
      },
      draw: function () {
        var c = ac(); if (!c) return;
        tone(c, { f: 392, d: 0.2, type: 'triangle', g: 0.07 });
        tone(c, { f: 392, d: 0.26, type: 'triangle', g: 0.07, t: 0.18 });
      }
    };
  })();

  function playMoveSound(entry, end) {
    if (end) {
      if (end.type === 'draw') { Sound.draw(); return; }
      if (end.type === 'checkmate') {
        if (S.mode === 'watch' || end.winner === S.side) Sound.win(); else Sound.lose();
        return;
      }
    }
    if (entry.flags === C.FLAG_CASTLE_K || entry.flags === C.FLAG_CASTLE_Q) Sound.castle();
    else if (entry.san.indexOf('+') >= 0 || entry.san.indexOf('#') >= 0) Sound.check();
    else if (entry.captured) Sound.capture();
    else Sound.move();
  }

  /* =====================================================================
   * Engine client — Web Worker when served over http(s), main-thread
   * fallback when the page is opened straight from disk (file://).
   * ===================================================================== */
  var Engine = (function () {
    var worker = null, workerBroken = false, pending = null, nextId = 1;

    function handle(msg) {
      if (!msg || !pending || msg.id !== pending.id) return;
      var p = pending; pending = null;
      if (msg.type === 'result') p.resolve(msg.result);
      else p.reject(new Error(msg.message || 'engine error'));
    }
    function ensureWorker() {
      if (worker || workerBroken) return worker;
      if (location.protocol === 'file:') { workerBroken = true; return null; }
      try {
        worker = new Worker('js/worker.js');
        worker.onmessage = function (e) { handle(e.data); };
        worker.onerror = function () {
          workerBroken = true; worker = null;
          if (pending) { var p = pending; pending = null; runLocal(p); }
        };
      } catch (err) { workerBroken = true; worker = null; }
      return worker;
    }
    function runLocal(p) {
      var run = function () {
        try { p.resolve(AI.think(p.fen, p.opts)); }
        catch (err) { p.reject(err); }
      };
      // let the browser paint the "thinking" state before the search blocks
      if (window.requestAnimationFrame) window.requestAnimationFrame(function () { window.setTimeout(run, 24); });
      else window.setTimeout(run, 40);
    }
    function search(fen, opts) {
      return new Promise(function (resolve, reject) {
        var w = ensureWorker();
        if (w) {
          var id = nextId++;
          pending = { id: id, resolve: resolve, reject: reject, fen: fen, opts: opts };
          w.postMessage({ type: 'think', id: id, fen: fen, opts: opts });
        } else {
          runLocal({ fen: fen, opts: opts, resolve: resolve, reject: reject });
        }
      });
    }
    return { search: search };
  })();

  /* =====================================================================
   * Opening repertoire memory — local, per level, rolled back on undo
   * ===================================================================== */
  function loadBook() {
    try {
      var raw = localStorage.getItem(BOOK_KEY);
      if (raw) return R.normalize(JSON.parse(raw));
    } catch (err) {}
    return R.emptyBook();
  }

  function saveBook() {
    try { localStorage.setItem(BOOK_KEY, JSON.stringify(S.book)); } catch (err) {}
  }

  function engColor() { return S.side === 'w' ? 'b' : 'w'; }

  function engineOutcome() {
    if (!S.finished) return null;
    if (S.finished.type === 'draw') return 'd';
    return S.finished.winner === engColor() ? 'w' : 'l';
  }

  function recordFinishedGame() {
    if (S.mode === 'watch' || !S.finished || S.receipt || !S.book) return;
    var outcome = engineOutcome();
    if (!outcome) return;
    var receipt = R.recordGame(S.book, S.level, S.moves, engColor(), outcome);
    if (!receipt) return;
    S.receipt = receipt;
    saveBook();
  }

  function revertRecordedGame() {
    if (!S.receipt || !S.book) { S.receipt = null; return; }
    R.revertGame(S.book, S.receipt);
    S.receipt = null;
    S.bookNote = null;
    saveBook();
  }

  function totalBookGames() {
    if (!S.book || !S.book.levels) return 0;
    var total = 0;
    for (var i = 0; i < R.LEVELS.length; i++) {
      var bucket = S.book.levels[R.LEVELS[i]];
      if (bucket && bucket.games) total += bucket.games;
    }
    return total;
  }

  function setBookArmed(on) {
    S.bookArmed = on;
    if (!els.repReset) return;
    els.repReset.classList.toggle('is-armed', on);
    els.repReset.textContent = on ? '정말 지울까요?' : '기억 지우기';
    if (S.bookTimer) { window.clearTimeout(S.bookTimer); S.bookTimer = 0; }
    if (on) S.bookTimer = window.setTimeout(function () { setBookArmed(false); }, 3600);
  }

  function onResetBook() {
    if (totalBookGames() === 0) return;
    if (!S.bookArmed) {
      setBookArmed(true);
      announce('한 번 더 누르면 모든 단계의 오프닝 기억을 지웁니다.');
      return;
    }
    setBookArmed(false);
    S.book = R.resetBook();
    S.receipt = null;
    S.bookNote = null;
    saveBook();
    save();
    Sound.ui();
    renderRepertoire();
    announce('오프닝 기억을 모두 지웠습니다.');
  }

  /* =====================================================================
   * Game flow
   * ===================================================================== */
  function evaluateEnd() {
    var st = S.state;
    if (S.legal.length === 0) {
      if (C.inCheck(st)) return { type: 'checkmate', winner: st.turn === 0 ? 'b' : 'w' };
      return { type: 'draw', reason: 'stalemate' };
    }
    if (st.halfmove >= 100) return { type: 'draw', reason: 'fifty' };
    if (C.insufficientMaterial(st)) return { type: 'draw', reason: 'material' };
    if ((S.posCounts[keyOf(st)] || 0) >= 3) return { type: 'draw', reason: 'repetition' };
    return null;
  }

  function resultSummary(f) {
    if (f.type === 'checkmate') {
      if (S.mode === 'watch') return '체크메이트 — ' + colorName(f.winner) + ' 엔진의 승리입니다.';
      var won = f.winner === S.side;
      return '체크메이트 — ' + (won ? '당신의 승리입니다.' : '클럽 엔진의 승리입니다.');
    }
    if (f.type === 'resign') return '기권 — 클럽 엔진의 승리입니다.';
    var map = { stalemate: '스테일메이트', fifty: '50수 규칙', material: '기물 부족', repetition: '같은 국면 세 번' };
    return '무승부 — ' + (map[f.reason] || '판이 비겼습니다.');
  }

  function resultInfo(f) {
    if (f.type === 'checkmate' && S.mode === 'watch') {
      var wWin = f.winner === 'w';
      var winLevel = LEVEL_INFO[wWin ? S.watchWhite : S.watchBlack].label;
      return {
        kicker: '체크메이트',
        title: wWin ? '백 승리' : '흑 승리',
        text: (wWin ? '백 엔진' : '흑 엔진') + '(' + winLevel + ')이 ' + (wWin ? '흑' : '백') + ' 엔진을 체크메이트로 꺾었습니다.'
      };
    }
    if (f.type === 'checkmate') {
      var won = f.winner === S.side;
      return {
        kicker: '체크메이트',
        title: won ? '승리' : '패배',
        text: won ? '킹이 움직일 곳을 잃었습니다. 오늘 한 판, 기분 좋게 가져갑니다.'
          : '클럽 엔진의 체크메이트에 걸렸습니다. 되돌리기로 한 번 돌아가도 좋습니다.'
      };
    }
    if (f.type === 'resign') return { kicker: '기권', title: '패배', text: '스스로 판을 접었습니다. 다음 판에 다시 겨뤄요.' };
    var map = {
      stalemate: ['스테일메이트', '둘 수 있는 수가 없지만 장군은 아닙니다. 판이 비겼습니다.'],
      fifty: ['50수 규칙', '50수 동안 기물을 잡거나 폰을 움직이지 않아 무승부입니다.'],
      material: ['기물 부족', '남은 기물만으로는 승부를 낼 수 없어 무승부입니다.'],
      repetition: ['같은 국면 세 번', '같은 국면이 세 번 나와 무승부입니다.']
    };
    var m = map[f.reason] || ['무승부', '판이 비겼습니다.'];
    return { kicker: m[0], title: '무승부', text: m[1], draw: true };
  }

  function applyMove(move) {
    var st = S.state;
    var color = st.turn === 0 ? 'w' : 'b';
    var from = C.moveFrom(move), to = C.moveTo(move), flags = C.moveFlags(move), promo = C.movePromo(move);
    var san = C.moveToSAN(st, move);
    C.makeMove(st, move);
    var entry = {
      uci: C.moveToUCI(move), san: san, color: color, from: from, to: to, promo: promo, flags: flags,
      captured: st.uCaptured[st.ply - 1], capSq: st.uCapSq[st.ply - 1]
    };
    S.moves.push(entry);
    var k = keyOf(st); S.posCounts[k] = (S.posCounts[k] || 0) + 1;
    S.lastMove = { from: from, to: to };
    S.selected = -1; S.hints = {}; S.focusSq = to; S.pendingPromo = null;
    S.legal = C.legalMoves(st);
    S.playerLegal = (S.mode !== 'watch' && !S.finished && st.turn === playerColorNum()) ? S.legal : [];
    var end = evaluateEnd();
    var justFinished = false;
    if (end) { S.finished = end; justFinished = true; S.playerLegal = []; recordFinishedGame(); }
    renderAll({ from: from, to: to, color: color, flags: flags }, { focusResult: justFinished });
    playMoveSound(entry, end);
    announceMove(entry, end);
    save();
  }

  function clearWatchTimer() {
    if (S.watchTimer) { window.clearTimeout(S.watchTimer); S.watchTimer = 0; }
  }

  function aiLevelForTurn() {
    if (S.mode === 'watch') return S.state.turn === 0 ? S.watchWhite : S.watchBlack;
    return S.level;
  }

  function afterMove() {
    if (S.finished) return;
    if (S.mode === 'watch') {
      if (S.watchPaused) { renderAll(); return; }
      scheduleNextWatch();
      return;
    }
    if (S.state.turn !== playerColorNum()) scheduleAI();
  }

  // One beat between two watch moves so the position can be read.
  function scheduleNextWatch() {
    clearWatchTimer();
    S.watchTimer = window.setTimeout(function () {
      S.watchTimer = 0;
      if (S.mode !== 'watch' || S.finished || S.watchPaused) return;
      scheduleAI();
    }, S.watchDelay);
  }

  function doPlayerMove(move) {
    if (!canPlayerAct()) return;
    closePromo();
    S.pendingPromo = null;
    applyMove(move);
    afterMove();
  }

  function scheduleAI() {
    if (S.finished || S.thinking) return;
    if (S.mode === 'watch') {
      if (S.watchPaused && !S.watchStepPending) return;
      S.watchStepPending = false;
      clearWatchTimer();
    } else if (S.state.turn === playerColorNum()) return;
    S.thinking = true;
    S.selected = -1; S.hints = {};
    closePromo();
    var id = ++S.requestId;
    S.thinkStart = now();
    renderAll();
    var fen = C.toFEN(S.state);
    var levelId = aiLevelForTurn();
    var opts = { level: levelId };
    // The opening memory only applies to games the player actually plays.
    if (S.mode === 'play' && S.book && S.state.ply < R.OPENING_PLIES) {
      var bias = R.biasMap(S.book, S.level, S.moves.map(function (m) { return m.uci; }), S.state.ply, S.legal.map(C.moveToUCI));
      for (var bk in bias) { if (Object.prototype.hasOwnProperty.call(bias, bk)) { opts.openingBias = bias; break; } }
    }
    Engine.search(fen, opts).then(function (res) {
      if (id !== S.requestId) return;
      var elapsed = now() - S.thinkStart;
      var wait = S.mode === 'watch' ? 0 : Math.max(0, LEVEL_INFO[levelId].minThink - elapsed);
      window.setTimeout(function () {
        if (id !== S.requestId || !S.thinking) return;
        finishAI(res);
      }, wait);
    }).catch(function (err) {
      if (id !== S.requestId) return;
      console.error('엔진 오류', err);
      var legal = C.legalMoves(S.state);
      finishAI({ move: legal.length ? legal[Math.floor(Math.random() * legal.length)] : 0, score: 0, mate: 0, depth: 0 });
    });
  }

  function finishAI(res) {
    S.thinking = false;
    if (S.finished) { renderAll(); return; }
    var legal = C.legalMoves(S.state);
    var move = res && res.move;
    if (!move || legal.indexOf(move) === -1) move = legal.length ? legal[0] : 0;
    if (!move) { S.legal = legal; S.playerLegal = []; renderAll(); return; }
    if (res && res.move === move) {
      S.evalInfo = { whiteScore: res.score || 0, mate: res.mate || 0, depth: res.depth || 0 };
      S.bookNote = (res.bookBias && res.bookBias !== 0) ? { san: C.moveToSAN(S.state, move), delta: res.bookBias } : null;
    } else {
      S.bookNote = null;
    }
    applyMove(move);
    if (S.mode === 'watch') afterMove();
  }

  function undo() {
    if (S.mode === 'watch' || S.moves.length === 0) return;
    closePromo();
    S.pendingPromo = null;
    S.requestId++;
    S.thinking = false;
    revertRecordedGame();
    S.finished = null;
    S.bookNote = null;
    setResignArmed(false);
    while (S.moves.length > 0) {
      var curKey = keyOf(S.state);
      S.posCounts[curKey] = Math.max(0, (S.posCounts[curKey] || 1) - 1);
      var e = S.moves.pop();
      C.unmakeMove(S.state);
      if (e.color === S.side) break;
    }
    S.selected = -1; S.hints = {};
    S.lastMove = S.moves.length ? { from: S.moves[S.moves.length - 1].from, to: S.moves[S.moves.length - 1].to } : null;
    S.focusSq = S.lastMove ? S.lastMove.to : (S.side === 'w' ? C.parseSquare('e2') : C.parseSquare('e7'));
    S.legal = C.legalMoves(S.state);
    S.playerLegal = S.state.turn === playerColorNum() ? S.legal : [];
    S.evalInfo = null;
    Sound.ui();
    announce('한 수 되돌렸습니다. ' + (S.state.turn === playerColorNum() ? '당신 차례입니다.' : '엔진이 다시 둡니다.'));
    renderAll();
    save();
    if (S.state.turn !== playerColorNum()) scheduleAI();
  }

  function onResign() {
    if (S.mode === 'watch' || S.finished) return;
    if (!S.resignArmed) {
      setResignArmed(true);
      announce('한 번 더 누르면 기권합니다.');
      return;
    }
    setResignArmed(false);
    S.requestId++;
    S.thinking = false;
    S.selected = -1; S.hints = {};
    closePromo(); S.pendingPromo = null;
    S.finished = { type: 'resign', winner: S.side === 'w' ? 'b' : 'w', resignedBy: S.side };
    S.playerLegal = [];
    recordFinishedGame();
    renderAll({}, { focusResult: true });
    Sound.lose();
    announce('기권했습니다. 클럽 엔진의 승리입니다.');
    save();
  }

  function setResignArmed(on) {
    S.resignArmed = on;
    els.btnResign.classList.toggle('is-armed', on);
    els.btnResign.textContent = on ? '정말 기권할까요?' : '기권';
    if (S.resignTimer) { window.clearTimeout(S.resignTimer); S.resignTimer = 0; }
    if (on) S.resignTimer = window.setTimeout(function () { setResignArmed(false); }, 3600);
  }

  function startWatchGame(white, black, opts) {
    opts = opts || {};
    S.requestId++;
    clearWatchTimer();
    S.mode = 'watch';
    S.watchWhite = LEVELS[white] ? white : 'member';
    S.watchBlack = LEVELS[black] ? black : 'member';
    S.watchPaused = false; S.watchStepPending = false;
    S.orientation = 'w';
    S.state = opts.fen ? C.fromFEN(opts.fen) : C.initialState();
    S.moves = []; S.posCounts = {};
    S.posCounts[keyOf(S.state)] = 1;
    S.finished = null; S.thinking = false; S.selected = -1; S.hints = {};
    S.pendingPromo = null; S.lastMove = null; S.evalInfo = null;
    S.receipt = null; S.bookNote = null;
    S.legal = C.legalMoves(S.state);
    S.playerLegal = [];
    S.focusSq = C.parseSquare('e2');
    if (opts.bumpNo) S.gameNo = (S.gameNo || 0) + 1;
    closePromo(); setResignArmed(false); setBookArmed(false);
    els.result.hidden = true;
    renderAll();
    scheduleAI();
  }

  function toggleWatchPause() {
    if (S.mode !== 'watch' || S.finished) return;
    S.watchPaused = !S.watchPaused;
    if (S.watchPaused) {
      clearWatchTimer();
      S.watchStepPending = false;
      renderAll();
      announce('관전을 일시정지했습니다.');
    } else {
      renderAll();
      announce('관전을 계속합니다.');
      if (!S.thinking) scheduleAI();
    }
  }

  // While paused, play exactly one engine move and then hold again.
  function watchStepOnce() {
    if (S.mode !== 'watch' || S.finished || S.thinking || !S.watchPaused) return;
    clearWatchTimer();
    S.watchStepPending = true;
    scheduleAI();
  }

  function setWatchSpeed(ms) {
    S.watchDelay = (ms === 0 || ms === 700 || ms === 1600) ? ms : 700;
    renderWatchbar();
    if (S.mode === 'watch' && !S.finished && !S.watchPaused && !S.thinking) scheduleNextWatch();
  }

  function startNewGame(side, level, opts) {
    opts = opts || {};
    S.requestId++;
    clearWatchTimer();
    S.mode = 'play';
    S.watchPaused = false; S.watchStepPending = false;
    S.side = side === 'b' ? 'b' : 'w';
    S.level = LEVELS[level] ? level : 'member';
    S.orientation = S.side;
    S.state = C.initialState();
    S.moves = []; S.posCounts = {};
    S.posCounts[keyOf(S.state)] = 1;
    S.finished = null; S.thinking = false; S.selected = -1; S.hints = {};
    S.pendingPromo = null; S.lastMove = null; S.evalInfo = null;
    S.receipt = null; S.bookNote = null;
    S.legal = C.legalMoves(S.state);
    S.playerLegal = S.state.turn === playerColorNum() ? S.legal : [];
    S.focusSq = S.side === 'w' ? C.parseSquare('e2') : C.parseSquare('e7');
    if (opts.bumpNo) S.gameNo = (S.gameNo || 0) + 1;
    closePromo(); setResignArmed(false); setBookArmed(false);
    els.result.hidden = true;
    renderAll();
    save();
    if (S.side === 'b') scheduleAI();
    if (opts.focusBoard) {
      var el = sqEl(S.focusSq);
      if (el) el.focus({ preventScroll: true });
    }
  }

  /* =====================================================================
   * Rendering
   * ===================================================================== */
  function visualPos(sq) {
    var flipped = S.orientation === 'b', c = sq & 7, r = sq >> 4;
    return { col: flipped ? 7 - c : c, row: flipped ? r : 7 - r };
  }
  function sqEl(sq) { return els.board.querySelector('.sq[data-sq="' + sq + '"]'); }

  function renderCoords() {
    var flipped = S.orientation === 'b', r = '', f = '';
    for (var i = 0; i < 8; i++) {
      r += '<span>' + (flipped ? i + 1 : 8 - i) + '</span>';
      f += '<span>' + FILES[flipped ? 7 - i : i] + '</span>';
    }
    els.ranks.innerHTML = r;
    els.files.innerHTML = f;
  }

  function slidePiece(fromSq, toSq) {
    var el = els.board.querySelector('.sq[data-sq="' + toSq + '"] .piece');
    if (!el) return;
    var a = visualPos(fromSq), b = visualPos(toSq);
    var dx = (a.col - b.col) * 100, dy = (a.row - b.row) * 100;
    el.style.transition = 'none';
    el.style.transform = 'translate(' + dx + '%, ' + dy + '%)';
    void el.getBoundingClientRect();
    window.requestAnimationFrame(function () {
      el.classList.add('is-sliding');
      el.style.transition = '';
      el.style.transform = '';
      window.setTimeout(function () { el.classList.remove('is-sliding'); }, 280);
    });
  }

  function squareLabel(sq, p, checkSq) {
    var parts = [C.squareName(sq)];
    parts.push(p ? (colorName(colorOfPiece(p)) + ' ' + PIECE_KO[p & 7]) : '빈 칸');
    if (S.hints[sq] === 2) parts.push('잡을 수 있음');
    else if (S.hints[sq] === 1) parts.push('이동 가능');
    if (S.selected === sq) parts.push('선택됨');
    if (checkSq === sq) parts.push('장군');
    return parts.join(', ');
  }

  function renderBoard(anim) {
    var st = S.state, flipped = S.orientation === 'b';
    var active = document.activeElement;
    var hadFocus = !!(active && active.closest && active.closest('#board'));
    var locked = !canPlayerAct();
    var checkSq = C.inCheck(st, st.turn) ? st.kings[st.turn] : -1;
    var html = '';
    for (var i = 0; i < 64; i++) {
      var row = i >> 3, col = i & 7;
      var rank = flipped ? row : 7 - row;
      var file = flipped ? 7 - col : col;
      var sq = (rank << 4) | file;
      var p = st.board[sq];
      var cls = 'sq ' + (((rank + file) & 1) === 0 ? 'sq--dark' : 'sq--light');
      if (S.lastMove && (S.lastMove.from === sq || S.lastMove.to === sq)) cls += ' sq--last';
      if (S.selected === sq) cls += ' sq--sel';
      if (checkSq === sq) cls += ' sq--check';
      if (S.hints[sq] === 1) cls += ' sq--hint';
      else if (S.hints[sq] === 2) cls += ' sq--hintcap';
      if (p && colorOfPiece(p) === S.side) cls += ' sq--own';
      var inner = p ? P.pieceSVG(p) : '';
      if (row === 7) inner += '<span class="coord coord--file" aria-hidden="true">' + FILES[file] + '</span>';
      if (col === 0) inner += '<span class="coord coord--rank" aria-hidden="true">' + (rank + 1) + '</span>';
      html += '<button type="button" class="' + cls + '" data-sq="' + sq + '" aria-label="' + esc(squareLabel(sq, p, checkSq)) + '"' +
        (sq === S.focusSq ? ' tabindex="0"' : ' tabindex="-1"') +
        (locked ? ' aria-disabled="true"' : '') + '>' + inner + '</button>';
    }
    els.board.innerHTML = html;
    els.board.dataset.locked = String(locked);

    if (anim && anim.from !== undefined && !prefersReducedMotion()) {
      slidePiece(anim.from, anim.to);
      if (anim.flags === C.FLAG_CASTLE_K || anim.flags === C.FLAG_CASTLE_Q) {
        var us = colorNum(anim.color), rf, rt;
        if (anim.flags === C.FLAG_CASTLE_K) { rf = us === 0 ? 7 : 119; rt = rf - 2; }
        else { rf = us === 0 ? 0 : 112; rt = rf + 3; }
        slidePiece(rf, rt);
      }
    }
    if (hadFocus) {
      var target = sqEl(S.focusSq);
      if (target) target.focus({ preventScroll: true });
    }
  }

  function materialDiff(color) {
    var w = 0, b = 0;
    for (var i = 0; i < S.moves.length; i++) {
      var m = S.moves[i];
      if (!m.captured) continue;
      var v = PIECE_VALUE[m.captured & 7] || 0;
      if (m.color === 'w') w += v; else b += v;
    }
    var d = w - b;
    return color === 'w' ? d : -d;
  }

  function renderRails() {
    var topColor = S.orientation === 'b' ? 'w' : 'b';
    var bottomColor = S.orientation === 'b' ? 'b' : 'w';
    var watch = S.mode === 'watch';
    [[els.railTop, topColor], [els.railBottom, bottomColor]].forEach(function (pair) {
      var el = pair[0], color = pair[1];
      var isPlayer = !watch && color === S.side;
      var isTurn = !S.finished && S.state.turn === colorNum(color);
      var note = '';
      if (watch) {
        var lvl = LEVEL_INFO[color === 'w' ? S.watchWhite : S.watchBlack].label;
        var turnNote = '';
        if (isTurn) turnNote = S.thinking ? ' · 생각 중' : (S.watchPaused ? ' · 정지' : ' · 차례');
        note = lvl + turnNote;
      } else if (!S.finished && isTurn) {
        note = (S.thinking && !isPlayer) ? '생각 중' : '차례';
      }
      var caps = [];
      for (var i = 0; i < S.moves.length; i++) {
        var m = S.moves[i];
        if (m.color === color && m.captured) caps.push(m.captured);
      }
      caps.sort(function (a, b) { return (PIECE_VALUE[b & 7] || 0) - (PIECE_VALUE[a & 7] || 0); });
      var capHtml = caps.map(function (cp) { return P.pieceSVG(cp); }).join('');
      var diff = materialDiff(color);
      el.className = 'rail' + (isTurn ? ' is-active' : '');
      el.innerHTML =
        '<div class="rail__who">' +
          '<span class="rail__badge">' + colorName(color) + '</span>' +
          '<span class="rail__name">' + (isPlayer ? '도전자' : AI_NAME) + '</span>' +
          (note ? '<span class="rail__note">' + note + '</span>' : '') +
        '</div>' +
        '<div class="rail__tray" aria-hidden="true">' +
          '<span class="captured">' + capHtml + '</span>' +
          (diff > 0 ? '<span class="rail__plus">+' + diff + '</span>' : '') +
        '</div>';
    });
  }

  function renderStatus() {
    var st = S.state;
    var watch = S.mode === 'watch';
    els.status.className = 'status';
    if (S.finished) {
      els.status.className = 'status status--over';
      els.statusMain.textContent = '판이 끝났습니다';
      els.statusSub.textContent = resultSummary(S.finished) + (watch ? ' 다시 두거나 설정을 바꿀 수 있습니다.' : ' 다시 두거나 되돌리기로 이어서 둘 수 있습니다.');
      return;
    }
    if (watch) {
      var turnName = colorName(st.turn === 0 ? 'w' : 'b');
      // While a watch game is running the status keeps one stable shape
      // (thinking + dots), including the short breath between two moves.
      if (!S.watchPaused) {
        els.statusMain.innerHTML = turnName + ' 엔진이 생각 중<span class="dots" aria-hidden="true"><i></i><i></i><i></i></span>';
        els.statusSub.textContent = '수를 읽는 중입니다.';
        return;
      }
      els.statusMain.textContent = '관전을 멈췄습니다';
      els.statusSub.textContent = '계속을 누르거나 한 수씩 넘겨 보세요.';
      return;
    }
    if (S.thinking) {
      els.statusMain.innerHTML = '엔진이 생각 중<span class="dots" aria-hidden="true"><i></i><i></i><i></i></span>';
      els.statusSub.textContent = '수를 읽는 중입니다. 조금만 기다려 주세요.';
      return;
    }
    if (st.turn === playerColorNum()) {
      if (C.inCheck(st, st.turn)) {
        els.status.className = 'status status--check';
        els.statusMain.textContent = '장군! 당신 차례';
        els.statusSub.textContent = '킹이 공격받고 있습니다. 피하거나, 막거나, 공격하는 기물을 잡으세요.';
      } else {
        els.statusMain.textContent = '당신 차례';
        if (S.moves.length === 0) els.statusSub.textContent = '백이 먼저 둡니다. 기물을 눌러 첫 수를 두세요.';
        else els.statusSub.textContent = '기물을 누른 뒤 이동할 칸을 고르세요. 막히면 되돌리기를 쓰세요.';
      }
    } else {
      els.statusMain.textContent = '엔진 차례';
      els.statusSub.textContent = '엔진이 수를 고르고 있습니다.';
    }
  }

  function renderEval() {
    var share = 50, read = '아직 평가가 없습니다', label = '형세: 아직 평가가 없습니다';
    var f = S.finished, e = S.evalInfo;
    if (f) {
      if (f.type === 'draw') { share = 50; read = '무승부'; label = '형세: 무승부'; }
      else if (f.winner === 'w') { share = 100; read = '백의 승리'; label = '형세: 백의 승리'; }
      else { share = 0; read = '흑의 승리'; label = '형세: 흑의 승리'; }
    } else if (e) {
      if (e.mate) {
        var m = Math.abs(e.mate), who = e.mate > 0 ? '백' : '흑';
        share = e.mate > 0 ? 97 : 3;
        read = who + '이 ' + m + '수 안에 체크메이트 (M' + m + ')';
        label = '형세: ' + who + '이 ' + m + '수 안에 체크메이트';
      } else {
        var cp = e.whiteScore / 100;
        share = 100 / (1 + Math.exp(-e.whiteScore / 320));
        share = Math.max(5, Math.min(95, share));
        if (Math.abs(e.whiteScore) <= 25) {
          read = '거의 호각입니다 · ' + e.depth + '수 앞';
          label = '형세: 거의 호각 (백 기준 ' + (cp >= 0 ? '+' : '') + cp.toFixed(1) + ')';
        } else {
          read = (e.whiteScore > 0 ? '백 +' : '흑 +') + Math.abs(cp).toFixed(1) + ' · ' + e.depth + '수 앞';
          label = '형세: ' + (e.whiteScore > 0 ? '백이 ' : '흑이 ') + Math.abs(cp).toFixed(1) + '점 앞섬';
        }
      }
    }
    els.evalWhite.style.width = share + '%';
    els.evalRead.textContent = read;
    els.evalMeter.setAttribute('aria-label', label);
  }

  function recordText(w, d, l) {
    var parts = [];
    if (w) parts.push(w + '승');
    if (d) parts.push(d + '무');
    if (l) parts.push(l + '패');
    return parts.join(' ') || '—';
  }

  function renderRepertoire() {
    if (!els.repList) return;
    var sum = R.summarize(S.book, S.level);
    els.repGames.textContent = '기억 ' + sum.games + '판';
    var html = '';
    if (sum.shown.length === 0) {
      html = '<li class="repertoire__empty">아직 기억이 없습니다. 끝난 판부터 한 줄씩 쌓입니다.</li>';
    } else {
      for (var i = 0; i < sum.shown.length; i++) {
        var o = sum.shown[i];
        html += '<li class="repertoire__row">' +
          '<span class="repertoire__moves">' + esc(o.label) + '</span>' +
          '<span class="repertoire__count">×' + o.n + '</span>' +
          '<span class="repertoire__record' + (o.l > 0 ? ' has-loss' : '') + '">' + recordText(o.w, o.d, o.l) + '</span>' +
          '</li>';
      }
    }
    els.repList.innerHTML = html;
    if (S.bookNote && !S.bookArmed) {
      var delta = S.bookNote.delta;
      els.repNote.textContent = '기억 반영 — ' + S.bookNote.san + ' (' + (delta > 0 ? '+' : '') + delta + ')';
      els.repNote.classList.add('is-active');
    } else {
      els.repNote.textContent = sum.more > 0
        ? '첫 6수까지만 반영합니다. 다른 오프닝 ' + sum.more + '가지.'
        : '첫 6수까지만 반영합니다.';
      els.repNote.classList.remove('is-active');
    }
    els.repReset.disabled = totalBookGames() === 0;
  }

  function renderMoves() {
    var list = els.movesList;
    if (S.moves.length === 0) {
      var msg;
      if (S.mode === 'watch') {
        if (S.thinking) msg = colorName(S.state.turn === 0 ? 'w' : 'b') + ' 엔진이 첫 수를 고르는 중입니다. 잠시만요.';
        else if (S.watchPaused) msg = '아직 둔 수가 없습니다. 계속을 누르면 관전을 시작합니다.';
        else msg = '아직 둔 수가 없습니다. 곧 첫 수를 둡니다.';
      } else {
        msg = S.thinking ? '엔진이 첫 수를 고르는 중입니다. 잠시만요.'
          : (S.side === 'w' ? '아직 둔 수가 없습니다. 백부터 시작합니다.' : '아직 둔 수가 없습니다.');
      }
      list.innerHTML = '<li class="moves__empty">' + msg + '</li>';
      return;
    }
    var html = '';
    for (var i = 0; i < S.moves.length; i += 2) {
      var w = S.moves[i], b = S.moves[i + 1];
      html += '<li class="moves__row">' +
        '<span class="moves__no">' + (i / 2 + 1) + '.</span>' +
        '<span class="moves__mv' + (i === S.moves.length - 1 ? ' is-last' : '') + '">' + w.san + '</span>' +
        (b ? '<span class="moves__mv' + (i + 1 === S.moves.length - 1 ? ' is-last' : '') + '">' + b.san + '</span>'
           : '<span class="moves__mv" aria-hidden="true"></span>') +
        '</li>';
    }
    list.innerHTML = html;
    list.scrollTop = list.scrollHeight;
  }

  function renderCaption() {
    var st = S.state, text;
    if (S.finished) text = '경기 종료';
    else {
      text = colorName(st.turn === 0 ? 'w' : 'b') + '의 차례';
      if (C.inCheck(st, st.turn)) text += ' (장군)';
    }
    els.caption.innerHTML = '<span class="caption__tick">그림 1.</span> <b>' + text + '</b> — ' + st.fullmove + '수째';
  }

  function renderButtons() {
    var watch = S.mode === 'watch';
    els.btnUndo.hidden = watch;
    els.btnResign.hidden = watch;
    els.btnUndo.disabled = watch || S.moves.length === 0;
    els.btnResign.disabled = watch || !!S.finished;
    if (S.finished && S.resignArmed) setResignArmed(false);
  }

  function renderWatchbar() {
    var watch = S.mode === 'watch';
    if (!els.watchbar) return; // tolerate a cached page without the watch controls
    els.watchbar.hidden = !watch;
    if (els.repertoire) els.repertoire.hidden = watch;
    if (!watch) return;
    els.watchToggle.textContent = S.watchPaused ? '계속' : '일시정지';
    els.watchToggle.setAttribute('aria-pressed', String(S.watchPaused));
    els.watchToggle.disabled = !!S.finished;
    els.watchStep.disabled = !!S.finished || S.thinking || !S.watchPaused;
    var btns = els.watchbar.querySelectorAll('.watchbar__speed');
    for (var i = 0; i < btns.length; i++) {
      var ms = parseInt(btns[i].getAttribute('data-speed'), 10);
      btns[i].setAttribute('aria-pressed', String(ms === S.watchDelay));
    }
  }

  function renderOverlay(focusIt) {
    var f = S.finished;
    if (!f) { els.result.hidden = true; return; }
    var r = resultInfo(f);
    els.resultKicker.textContent = r.kicker;
    els.resultTitle.textContent = r.title;
    els.resultText.textContent = r.text;
    els.resultCard.classList.toggle('result__card--draw', !!r.draw);
    if (!prefersReducedMotion()) {
      els.resultCard.style.animation = 'none';
      els.resultTitle.style.animation = 'none';
      void els.resultCard.offsetWidth;
      els.resultCard.style.animation = '';
      els.resultTitle.style.animation = '';
    }
    els.result.hidden = false;
    if (focusIt && !els.result.contains(document.activeElement)) {
      window.setTimeout(function () {
        if (S.finished) els.resultAgain.focus({ preventScroll: true });
      }, 40);
    }
  }

  function renderSoundButton() {
    els.soundToggle.setAttribute('aria-pressed', String(S.sound));
    els.soundToggle.setAttribute('aria-label', S.sound ? '소리 끄기' : '소리 켜기');
    els.soundToggle.title = S.sound ? '소리 끄기' : '소리 켜기';
    els.soundIcon.setAttribute('href', S.sound ? '#icon-soundOn' : '#icon-soundOff');
  }

  function renderChrome() {
    els.gameNo.textContent = S.gameNo;
    els.ticketNo.textContent = S.gameNo + '번째 판';
    if (S.mode === 'watch') {
      if (els.metaLead) els.metaLead.hidden = true;
      if (els.engineName) els.engineName.textContent = '관전 · 백 ' + LEVEL_INFO[S.watchWhite].label + ' · 흑 ' + LEVEL_INFO[S.watchBlack].label;
      if (els.levelWrap) els.levelWrap.hidden = true;
    } else {
      if (els.metaLead) { els.metaLead.hidden = false; els.metaLead.textContent = '상대'; }
      if (els.engineName) els.engineName.textContent = AI_NAME;
      if (els.levelWrap) els.levelWrap.hidden = false;
      els.levelLabel.textContent = LEVEL_INFO[S.level].label;
    }
    renderSoundButton();
    renderWatchbar();
  }

  function renderAll(anim, opts) {
    opts = opts || {};
    renderBoard(anim && anim.from !== undefined ? anim : null);
    renderCoords();
    renderRails();
    renderStatus();
    renderEval();
    renderRepertoire();
    renderMoves();
    renderCaption();
    renderButtons();
    renderOverlay(!!opts.focusResult);
    renderChrome();
  }

  /* =====================================================================
   * Selection, promotion picker, announcements
   * ===================================================================== */
  function refreshHints() {
    var hints = {};
    if (S.selected >= 0) {
      for (var i = 0; i < S.playerLegal.length; i++) {
        var m = S.playerLegal[i];
        if (C.moveFrom(m) !== S.selected) continue;
        var t = C.moveTo(m);
        hints[t] = (S.state.board[t] || C.moveFlags(m) === C.FLAG_EP) ? 2 : 1;
      }
    }
    S.hints = hints;
  }

  function setSelected(sq) {
    S.selected = sq;
    if (sq >= 0) S.focusSq = sq;
    refreshHints();
    renderBoard();
  }

  // True only after a real pointerdown on the picker itself. The tap that opens the
  // picker replaces the board's DOM, so its synthetic click can land on the newly
  // visible buttons; that click has no picker pointerdown and is ignored.
  var promoPointerArmed = false;

  function openPromo(from, to, options) {
    promoPointerArmed = false;
    S.pendingPromo = { from: from, to: to, options: options };
    S.focusSq = to;
    var vp = visualPos(to);
    els.promo.style.left = (vp.col * 12.5) + '%';
    els.promo.style.top = (vp.row <= 3 ? vp.row * 12.5 : (vp.row + 1) * 12.5 - 50) + '%';
    var html = '';
    PROMO_ORDER.forEach(function (type) {
      var move = options.filter(function (m) { return C.movePromo(m) === type; })[0];
      if (!move) return;
      html += '<button type="button" class="promo__btn" data-promo="' + type + '" aria-label="' + PIECE_KO[type] + '으로 승격">' +
        P.pieceSVG(type | (playerColorNum() << 3)) + '</button>';
    });
    els.promo.innerHTML = html;
    els.promo.hidden = false;
    renderBoard();
    announce('폰이 끝 줄에 닿았습니다. 승격할 기물을 고르세요.');
    // Defer focus so it lands after the browser's own pointer-down focus handling.
    window.setTimeout(function () {
      if (!S.pendingPromo) return;
      var first = els.promo.querySelector('.promo__btn');
      if (first) first.focus({ preventScroll: true });
    }, 0);
  }

  function cancelPromo() {
    if (!S.pendingPromo) return;
    promoPointerArmed = false;
    S.pendingPromo = null;
    els.promo.hidden = true;
    els.promo.innerHTML = '';
    renderBoard();
    var el = sqEl(S.selected >= 0 ? S.selected : S.focusSq);
    if (el) el.focus({ preventScroll: true });
    announce('승격을 취소했습니다.');
  }

  function closePromo() {
    promoPointerArmed = false;
    S.pendingPromo = null;
    els.promo.hidden = true;
    els.promo.innerHTML = '';
  }

  function announce(text) {
    els.announcer.textContent = '';
    window.setTimeout(function () { els.announcer.textContent = text; }, 40);
  }

  function announceMove(entry, end) {
    var watch = S.mode === 'watch';
    var who = watch ? (entry.color === 'w' ? '백 엔진' : '흑 엔진') : (entry.color === S.side ? '당신' : '엔진');
    var msg = who + ' ' + entry.san.replace(/=([A-Z])/g, ' $1').replace(/#/g, ' 체크메이트');
    if (end) msg += '. ' + resultSummary(end);
    else {
      if (C.inCheck(S.state, S.state.turn)) msg += '. 장군!';
      if (watch) msg += '. ' + colorName(S.state.turn === 0 ? 'w' : 'b') + ' 엔진 차례입니다.';
      else if (S.state.turn === playerColorNum()) msg += '. 당신 차례입니다.';
    }
    announce(msg);
  }

  /* =====================================================================
   * Pointer + keyboard input on the board
   * ===================================================================== */
  var drag = null;

  function eventSquare(target) {
    var el = target && target.closest ? target.closest('.sq') : null;
    return el ? parseInt(el.getAttribute('data-sq'), 10) : -1;
  }

  function squareAtPoint(x, y) {
    var r = els.board.getBoundingClientRect();
    var fx = (x - r.left) / r.width, fy = (y - r.top) / r.height;
    if (fx < 0 || fx >= 1 || fy < 0 || fy >= 1) return -1;
    var col = Math.floor(fx * 8), row = Math.floor(fy * 8);
    var flipped = S.orientation === 'b';
    return ((flipped ? row : 7 - row) << 4) | (flipped ? 7 - col : col);
  }

  function activateSquare(sq) {
    if (!canPlayerAct()) return;
    if (S.selected >= 0) {
      if (sq === S.selected) { setSelected(-1); Sound.ui(); return; }
      var options = S.playerLegal.filter(function (m) {
        return C.moveFrom(m) === S.selected && C.moveTo(m) === sq;
      });
      if (options.length > 0) {
        if (C.movePromo(options[0]) !== 0) { openPromo(S.selected, sq, options); return; }
        doPlayerMove(options[0]);
        return;
      }
    }
    var p = S.state.board[sq];
    if (p && colorOfPiece(p) === S.side) {
      if (S.selected !== sq) { setSelected(sq); Sound.ui(); }
    } else if (S.selected >= 0) {
      setSelected(-1);
    }
  }

  function startDrag(e) {
    drag.active = true;
    if (S.selected !== drag.sq) setSelected(drag.sq);
    else refreshHints();
    var src = sqEl(drag.sq);
    if (src) src.classList.add('sq--drag');
    var size = els.board.getBoundingClientRect().width / 8;
    var ghost = document.createElement('div');
    ghost.className = 'drag-ghost';
    ghost.setAttribute('aria-hidden', 'true');
    ghost.style.width = size + 'px';
    ghost.style.height = size + 'px';
    ghost.innerHTML = P.pieceSVG(drag.piece);
    document.body.appendChild(ghost);
    drag.ghost = ghost;
    drag.half = size / 2;
    ghost.style.transform = 'translate(' + (e.clientX - drag.half) + 'px,' + (e.clientY - drag.half) + 'px)';
  }

  function endDragCleanup(d) {
    if (d.ghost && d.ghost.parentNode) d.ghost.parentNode.removeChild(d.ghost);
    if (d.over >= 0) { var ov = sqEl(d.over); if (ov) ov.classList.remove('sq--over'); }
    var src = sqEl(d.sq);
    if (src) src.classList.remove('sq--drag');
  }

  function onPointerDown(e) {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    Sound.unlock();
    if (S.pendingPromo) {
      if (!e.target.closest || !e.target.closest('.promo')) {
        e.preventDefault();
        cancelPromo();
      }
      return;
    }
    var sq = eventSquare(e.target);
    if (sq < 0) return;
    S.focusSq = sq;
    if (!canPlayerAct()) return;
    var p = S.state.board[sq];
    if (p && colorOfPiece(p) === S.side) {
      drag = {
        sq: sq, pointerId: e.pointerId, x: e.clientX, y: e.clientY, active: false,
        ghost: null, half: 0, over: -1, wasSelected: S.selected === sq, piece: p
      };
      try { els.board.setPointerCapture(e.pointerId); } catch (err) {}
    } else {
      activateSquare(sq);
    }
  }

  function onPointerMove(e) {
    if (!drag || e.pointerId !== drag.pointerId) return;
    if (!drag.active) {
      var dx = e.clientX - drag.x, dy = e.clientY - drag.y;
      if (dx * dx + dy * dy < 36) return;
      startDrag(e);
    }
    if (!drag.active) return;
    drag.ghost.style.transform = 'translate(' + (e.clientX - drag.half) + 'px,' + (e.clientY - drag.half) + 'px)';
    var over = squareAtPoint(e.clientX, e.clientY);
    if (over !== drag.over) {
      if (drag.over >= 0) { var prev = sqEl(drag.over); if (prev) prev.classList.remove('sq--over'); }
      drag.over = over;
      if (over >= 0 && over !== drag.sq) { var cur = sqEl(over); if (cur) cur.classList.add('sq--over'); }
    }
  }

  function onPointerUp(e) {
    if (!drag || e.pointerId !== drag.pointerId) return;
    var d = drag; drag = null;
    try { els.board.releasePointerCapture(e.pointerId); } catch (err) {}
    endDragCleanup(d);
    if (d.active) {
      var target = squareAtPoint(e.clientX, e.clientY);
      if (target >= 0 && target !== d.sq) activateSquare(target);
      else if (target === d.sq && d.wasSelected) setSelected(-1);
    } else if (d.wasSelected) {
      setSelected(-1); Sound.ui();
    } else {
      setSelected(d.sq); Sound.ui();
    }
  }

  function onPointerCancel(e) {
    if (!drag || e.pointerId !== drag.pointerId) return;
    var d = drag; drag = null;
    endDragCleanup(d);
  }

  function onBoardKeydown(e) {
    if (!e.target.closest) return;
    var sq = eventSquare(e.target);
    if (sq < 0) return;
    if (e.key === 'Escape') {
      if (S.pendingPromo) { e.preventDefault(); cancelPromo(); }
      else if (S.selected >= 0) { e.preventDefault(); setSelected(-1); }
      return;
    }
    var dc = 0, dr = 0;
    if (e.key === 'ArrowUp') dr = -1;
    else if (e.key === 'ArrowDown') dr = 1;
    else if (e.key === 'ArrowLeft') dc = -1;
    else if (e.key === 'ArrowRight') dc = 1;
    else return;
    e.preventDefault();
    if (S.pendingPromo) return;
    var vp = visualPos(sq);
    var nc = Math.max(0, Math.min(7, vp.col + dc));
    var nr = Math.max(0, Math.min(7, vp.row + dr));
    var flipped = S.orientation === 'b';
    var nsq = ((flipped ? nr : 7 - nr) << 4) | (flipped ? 7 - nc : nc);
    S.focusSq = nsq;
    var prev = els.board.querySelector('.sq[tabindex="0"]');
    var next = sqEl(nsq);
    if (next) {
      if (prev && prev !== next) prev.setAttribute('tabindex', '-1');
      next.setAttribute('tabindex', '0');
      next.focus();
    }
  }

  function onBoardClick(e) {
    if (e.detail !== 0) return; // keyboard-triggered clicks only; pointer input is handled above
    var sq = eventSquare(e.target);
    if (sq < 0) return;
    Sound.unlock();
    activateSquare(sq);
  }

  /* =====================================================================
   * Dialog, persistence, wiring
   * ===================================================================== */
  function setRadio(name, value) {
    Array.prototype.forEach.call(els.newForm.querySelectorAll('input[name="' + name + '"]'), function (r) { r.checked = r.value === value; });
  }

  // Show only the fields that matter for the chosen mode (play vs watch).
  function syncDialog() {
    var modeEl = els.newForm.querySelector('input[name="mode"]:checked');
    var watch = !!(modeEl && modeEl.value === 'watch');
    if (els.fieldSide) els.fieldSide.hidden = watch;
    if (els.fieldLevel) els.fieldLevel.hidden = watch;
    if (els.fieldWatch) els.fieldWatch.hidden = !watch;
    if (els.dialogNote) {
      els.dialogNote.textContent = watch
        ? '관전은 저장되지 않고 오프닝 기억에도 남지 않습니다. 지금 두고 있는 판은 그대로 남아 있습니다.'
        : '새 판을 시작하면 지금 두고 있는 판은 저장되지 않습니다. 끝까지 둔 판의 오프닝은 이 기기의 레퍼토리에 한 줄씩 쌓입니다.';
    }
  }

  function openDialog() {
    if (els.newDialog.open) return;
    setRadio('mode', S.mode === 'watch' ? 'watch' : 'play');
    setRadio('side', S.side);
    setRadio('level', S.level);
    setRadio('watch-white', S.watchWhite);
    setRadio('watch-black', S.watchBlack);
    syncDialog();
    els.newDialog.showModal();
  }
  function closeDialog() { if (els.newDialog.open) els.newDialog.close(); }

  function save() {
    if (S.mode === 'watch') return; // watch games are never written to storage
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify({
        v: 1,
        moves: S.moves.map(function (m) { return m.uci; }),
        side: S.side, level: S.level, sound: S.sound, gameNo: S.gameNo,
        resign: (S.finished && S.finished.type === 'resign') ? S.finished.resignedBy : null,
        evalInfo: S.evalInfo,
        receipt: S.receipt,
        bookNote: S.bookNote,
        watchWhite: S.watchWhite, watchBlack: S.watchBlack, watchDelay: S.watchDelay
      }));
    } catch (err) {}
  }

  function restore() {
    var raw = null, d;
    try { raw = localStorage.getItem(STORAGE_KEY); } catch (err) { return false; }
    if (!raw) return false;
    try { d = JSON.parse(raw); } catch (err) { return false; }
    if (!d || d.v !== 1 || !Array.isArray(d.moves)) return false;
    S.mode = 'play';
    S.side = d.side === 'b' ? 'b' : 'w';
    S.level = LEVELS[d.level] ? d.level : 'member';
    S.watchWhite = LEVELS[d.watchWhite] ? d.watchWhite : 'member';
    S.watchBlack = LEVELS[d.watchBlack] ? d.watchBlack : 'member';
    S.watchDelay = (d.watchDelay === 0 || d.watchDelay === 700 || d.watchDelay === 1600) ? d.watchDelay : 700;
    S.orientation = S.side;
    S.sound = d.sound !== false;
    S.gameNo = Math.max(1, parseInt(d.gameNo, 10) || 1);
    S.state = C.initialState();
    S.moves = []; S.posCounts = {}; S.posCounts[keyOf(S.state)] = 1;
    for (var i = 0; i < d.moves.length; i++) {
      var move = C.uciToMove(S.state, String(d.moves[i]));
      if (!move) return false;
      var color = S.state.turn === 0 ? 'w' : 'b';
      var san = C.moveToSAN(S.state, move);
      C.makeMove(S.state, move);
      S.moves.push({
        uci: C.moveToUCI(move), san: san, color: color, from: C.moveFrom(move), to: C.moveTo(move),
        promo: C.movePromo(move), flags: C.moveFlags(move),
        captured: S.state.uCaptured[S.state.ply - 1], capSq: S.state.uCapSq[S.state.ply - 1]
      });
      var k = keyOf(S.state); S.posCounts[k] = (S.posCounts[k] || 0) + 1;
    }
    S.lastMove = S.moves.length ? { from: S.moves[S.moves.length - 1].from, to: S.moves[S.moves.length - 1].to } : null;
    S.legal = C.legalMoves(S.state);
    S.finished = null;
    if (d.resign === 'w' || d.resign === 'b') {
      S.finished = { type: 'resign', winner: d.resign === 'w' ? 'b' : 'w', resignedBy: d.resign };
    } else {
      S.finished = evaluateEnd();
    }
    S.evalInfo = (d.evalInfo && typeof d.evalInfo.whiteScore === 'number')
      ? { whiteScore: d.evalInfo.whiteScore, mate: d.evalInfo.mate || 0, depth: d.evalInfo.depth || 0 } : null;
    S.receipt = (d.receipt && typeof d.receipt === 'object' && typeof d.receipt.level === 'string' && Array.isArray(d.receipt.lineKeys))
      ? { v: 1, level: d.receipt.level, outcome: d.receipt.outcome, lineKeys: d.receipt.lineKeys, openingKey: d.receipt.openingKey || null }
      : null;
    S.bookNote = (d.bookNote && typeof d.bookNote === 'object' && typeof d.bookNote.san === 'string' && typeof d.bookNote.delta === 'number')
      ? { san: d.bookNote.san, delta: d.bookNote.delta } : null;
    S.playerLegal = (!S.finished && S.state.turn === playerColorNum()) ? S.legal : [];
    S.focusSq = S.lastMove ? S.lastMove.to : (S.side === 'w' ? C.parseSquare('e2') : C.parseSquare('e7'));
    return true;
  }

  function formatToday() {
    var d = new Date();
    function pad(n) { return n < 10 ? '0' + n : '' + n; }
    return d.getFullYear() + '. ' + pad(d.getMonth() + 1) + '. ' + pad(d.getDate()) + '.';
  }

  function bindEvents() {
    els.board.addEventListener('pointerdown', onPointerDown);
    els.board.addEventListener('pointermove', onPointerMove);
    els.board.addEventListener('pointerup', onPointerUp);
    els.board.addEventListener('pointercancel', onPointerCancel);
    els.board.addEventListener('keydown', onBoardKeydown);
    els.board.addEventListener('click', onBoardClick);

    // Pointer taps on the board are handled through pointer events only. A click
    // on the picker is accepted only when it comes from the keyboard (detail 0)
    // or when the same pointer went down on the picker first.
    els.promo.addEventListener('pointerdown', function () {
      if (S.pendingPromo) promoPointerArmed = true;
    });
    els.promo.addEventListener('click', function (e) {
      if (e.detail !== 0 && !promoPointerArmed) return;
      promoPointerArmed = false;
      var btn = e.target.closest ? e.target.closest('.promo__btn') : null;
      if (!btn || !S.pendingPromo) return;
      var type = parseInt(btn.getAttribute('data-promo'), 10);
      var move = S.pendingPromo.options.filter(function (m) { return C.movePromo(m) === type; })[0];
      if (!move) return;
      S.pendingPromo = null;
      els.promo.hidden = true;
      els.promo.innerHTML = '';
      doPlayerMove(move);
    });
    els.promo.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); cancelPromo(); }
    });

    els.soundToggle.addEventListener('click', function () {
      S.sound = !S.sound;
      renderSoundButton();
      Sound.unlock();
      if (S.sound) Sound.ui();
      save();
    });

    els.btnNew.addEventListener('click', function () { Sound.unlock(); openDialog(); });
    els.btnUndo.addEventListener('click', function () { Sound.unlock(); undo(); });
    els.btnResign.addEventListener('click', function () { Sound.unlock(); onResign(); });
    els.repReset.addEventListener('click', function () { Sound.unlock(); onResetBook(); });

    els.resultAgain.addEventListener('click', function () {
      Sound.unlock(); Sound.ui();
      if (S.mode === 'watch') startWatchGame(S.watchWhite, S.watchBlack, { bumpNo: true, focusBoard: true });
      else startNewGame(S.side, S.level, { bumpNo: true, focusBoard: true });
    });
    els.resultSetup.addEventListener('click', function () { Sound.unlock(); openDialog(); });

    if (els.watchToggle) els.watchToggle.addEventListener('click', function () { Sound.unlock(); Sound.ui(); toggleWatchPause(); });
    if (els.watchStep) els.watchStep.addEventListener('click', function () { Sound.unlock(); Sound.ui(); watchStepOnce(); });
    if (els.watchbar) els.watchbar.addEventListener('click', function (e) {
      var btn = e.target.closest ? e.target.closest('.watchbar__speed') : null;
      if (!btn) return;
      Sound.unlock(); Sound.ui();
      setWatchSpeed(parseInt(btn.getAttribute('data-speed'), 10));
    });

    els.dialogClose.addEventListener('click', closeDialog);
    els.dialogCancel.addEventListener('click', function () { Sound.ui(); closeDialog(); });
    els.newDialog.addEventListener('click', function (e) {
      if (e.target === els.newDialog) closeDialog(); // backdrop click
    });
    Array.prototype.forEach.call(els.newForm.querySelectorAll('input[name="mode"]'), function (r) {
      r.addEventListener('change', syncDialog);
    });
    els.newForm.addEventListener('submit', function (e) {
      e.preventDefault();
      var modeEl = els.newForm.querySelector('input[name="mode"]:checked');
      var side = els.newForm.querySelector('input[name="side"]:checked');
      var level = els.newForm.querySelector('input[name="level"]:checked');
      var ww = els.newForm.querySelector('input[name="watch-white"]:checked');
      var wb = els.newForm.querySelector('input[name="watch-black"]:checked');
      closeDialog();
      Sound.unlock(); Sound.ui();
      if (modeEl && modeEl.value === 'watch') {
        startWatchGame(ww ? ww.value : S.watchWhite, wb ? wb.value : S.watchBlack, { bumpNo: true, focusBoard: true });
      } else {
        startNewGame(side ? side.value : 'w', level ? level.value : 'member', { bumpNo: true, focusBoard: true });
      }
    });
  }

  function init() {
    cacheEls();
    var grain = document.createElement('div');
    grain.className = 'grain';
    grain.setAttribute('aria-hidden', 'true');
    document.body.appendChild(grain);
    els.today.textContent = formatToday();
    S.book = loadBook();
    bindEvents();
    if (!restore()) {
      S.side = 'w'; S.level = 'member'; S.orientation = 'w'; S.sound = true; S.gameNo = 1;
      S.state = C.initialState();
      S.moves = []; S.posCounts = {}; S.posCounts[keyOf(S.state)] = 1;
      S.finished = null; S.evalInfo = null; S.lastMove = null;
      S.legal = C.legalMoves(S.state); S.playerLegal = S.legal;
      S.focusSq = C.parseSquare('e2');
    }
    if (!S.finished) S.receipt = null;
    renderAll({}, { focusResult: !!S.finished });
    save();
    if (!S.finished && S.state.turn !== playerColorNum()) scheduleAI();
  }

  init();

  // Small debug / test surface (used by the automated UI checks).
  window.chessClub = {
    state: S, core: C,
    restart: function (side, level) { startNewGame(side, level, { bumpNo: false }); },
    watch: function (white, black, opts) { startWatchGame(white, black, opts || {}); },
    loadPosition: function (fen, opts) {
      opts = opts || {};
      S.requestId++; S.thinking = false; S.finished = null;
      clearWatchTimer(); S.mode = 'play'; S.watchPaused = false; S.watchStepPending = false;
      S.state = C.fromFEN(fen);
      S.moves = []; S.posCounts = {}; S.posCounts[keyOf(S.state)] = 1;
      S.side = opts.side || (S.state.turn === 0 ? 'w' : 'b');
      S.orientation = S.side;
      S.selected = -1; S.hints = {}; S.lastMove = null; S.evalInfo = null;
      S.receipt = null; S.bookNote = null;
      S.legal = C.legalMoves(S.state);
      S.playerLegal = S.state.turn === playerColorNum() ? S.legal : [];
      S.focusSq = S.side === 'w' ? C.parseSquare('e2') : C.parseSquare('e7');
      closePromo(); setResignArmed(false); setBookArmed(false); els.result.hidden = true;
      renderAll(); save();
      if (S.state.turn !== playerColorNum()) scheduleAI();
    },
    undo: undo, resign: onResign, activate: activateSquare
  };
})();
